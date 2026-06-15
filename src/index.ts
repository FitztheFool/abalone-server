import 'dotenv/config';
import { randomUUID, randomInt } from 'crypto';
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { setupSocketAuth, corsConfig, saveAttemptsAndEmit, connectToLobby } from '@kwizar/shared';

import { Room, Player } from './types';
import { Player as Side } from './board';
import { applyMove, legalMoves, AbaloneState } from './game';
import { pickBotMove } from './bot';
import { rooms, freshState, roomHasBot, clearTurnTimer, startTurnTimer } from './rooms';

const app = express();
app.get('/health', (_req, res) => { res.set('Access-Control-Allow-Origin', '*'); res.status(200).send('ok'); });

const server = http.createServer(app);
const io = new Server(server, { cors: corsConfig, maxHttpBufferSize: 1e5 });

const other = (s: Side): Side => (s === 0 ? 1 : 0);

function pushLog(room: Room, tone: string, text: string): void {
    room.log.push({ id: ++room.logSeq, tone, text });
    if (room.log.length > 80) room.log = room.log.slice(-80);
}

// ─── Vue publique (les coups légaux ne sont envoyés qu'au joueur actif) ─────────

function publicState(room: Room, viewerId: string | null) {
    const { state } = room;
    const g: AbaloneState = state.game;
    const board = Object.entries(g.board).map(([k, owner]) => {
        const [q, r] = k.split(',').map(Number);
        return { q, r, owner };
    });
    const currentPlayer = room.players[g.currentTurn];
    const isViewerTurn = viewerId !== null && currentPlayer?.userId === viewerId;
    const legal = state.phase === 'playing' && isViewerTurn ? legalMoves(g, g.currentTurn) : null;

    return {
        phase: state.phase,
        board,
        currentTurn: g.currentTurn,
        ejected: g.ejected,
        winner: g.winner,
        lastMove: g.lastMove,
        scores: state.scores,
        reason: state.reason,
        turnStartedAt: state.turnStartedAt,
        turnDuration: state.turnDuration,
        legal,
        log: room.log,
        players: room.players.map(p => ({ userId: p.userId, username: p.username, colorIndex: p.colorIndex })),
    };
}

function emitState(room: Room): void {
    for (const p of room.players) {
        if (p.socketId) io.to(p.socketId).emit('abalone:state', publicState(room, p.userId));
    }
}

function emitPlayers(room: Room): void {
    io.to(room.lobbyId).emit('abalone:players', room.players.map(p => ({
        userId: p.userId, username: p.username, colorIndex: p.colorIndex,
    })));
}

function finishGame(room: Room): void {
    const winner = room.state.game.winner;
    if (winner === null) return;
    const loser = other(winner);
    const wP = room.players[winner];
    const lP = room.players[loser];
    pushLog(room, 'coup', `${wP?.username ?? 'J' + (winner + 1)} gagne${room.state.reason === 'surrender' ? ' (abandon)' : room.state.reason === 'afk' ? ' (AFK)' : ''} !`);
    emitState(room);
    io.to(room.lobbyId).emit('abalone:finished', publicState(room, null));
    if (wP && lP) {
        saveAttemptsAndEmit(
            io, room.lobbyId, 'ABALONE', room.currentGameId ?? room.lobbyId,
            [
                { userId: wP.userId, username: wP.username, score: 1, placement: 1 },
                { userId: lP.userId, username: lP.username, score: 0, placement: 2, ...(room.state.reason ? { [room.state.reason === 'afk' ? 'afk' : 'abandon']: true } : {}) },
            ],
            roomHasBot(room),
        );
    }
}

/** Le joueur actif n'a pas joué à temps → l'adversaire gagne la manche. */
function onTurnTimeout(room: Room): void {
    if (room.state.phase !== 'playing') return;
    const afkSide = room.state.game.currentTurn;
    const winner = other(afkSide);
    room.state.phase = 'finished';
    room.state.game.status = 'finished';
    room.state.game.winner = winner;
    room.state.scores[winner]++;
    room.state.turnStartedAt = null;
    room.state.reason = 'afk';
    finishGame(room);
}

function maybeBotMove(room: Room): void {
    if (room.state.phase !== 'playing') return;
    const side = room.state.game.currentTurn;
    const p = room.players[side];
    if (!p || !p.userId.startsWith('bot-')) return;
    setTimeout(() => {
        if (room.state.phase !== 'playing' || room.state.game.currentTurn !== side) return;
        const mv = pickBotMove(room.state.game, side);
        if (mv) handleMove(room, side, mv.marbles, mv.dir);
    }, 600);
}

function handleMove(room: Room, side: Side, marbles: string[], dir: number): void {
    const { state } = room;
    if (state.phase !== 'playing') return;
    if (state.game.currentTurn !== side) return;

    clearTurnTimer(room);
    const ejBefore = state.game.ejected[0] + state.game.ejected[1];
    const res = applyMove(state.game, { marbles, dir });
    if (!res.ok) {
        // coup illégal : on relance simplement le tour du joueur
        startTurnTimer(room, onTurnTimeout, true);
        emitState(room);
        return;
    }

    const mover = room.players[side]?.username ?? `J${side + 1}`;
    const ejAfter = state.game.ejected[0] + state.game.ejected[1];
    if (ejAfter > ejBefore) pushLog(room, 'attack', `${mover} éjecte une bille adverse (${state.game.ejected[other(side)]}/6)`);
    else pushLog(room, 'move', `${mover} déplace ${marbles.length} bille${marbles.length > 1 ? 's' : ''}`);

    if (state.game.status === 'finished') {
        state.phase = 'finished';
        state.scores[state.game.winner as Side]++;
        state.turnStartedAt = null;
        finishGame(room);
        return;
    }

    startTurnTimer(room, onTurnTimeout);
    emitState(room);
    maybeBotMove(room);
}

setupSocketAuth(io, new TextEncoder().encode((process.env.SOCKET_USER_SECRET ?? process.env.INTERNAL_API_KEY)!));

const lobbySocket = connectToLobby('abalone-server', 'abalone');

lobbySocket.on('abalone:configure', ({ lobbyId, botName, fresh, turnSeconds }: { lobbyId: string; botName?: string; fresh?: boolean; turnSeconds?: number | null }, ack?: () => void) => {
    if (!lobbyId) return;
    const existing = rooms.get(lobbyId);
    if (!existing || existing.state.phase === 'finished' || fresh) {
        if (existing?.turnTimer) clearTimeout(existing.turnTimer);
        const players: Player[] = botName
            ? [{ userId: `bot-abalone-${randomUUID()}`, username: botName, socketId: null, colorIndex: 0 }]
            : [];
        const state = freshState();
        if (turnSeconds != null) state.turnDuration = turnSeconds;
        rooms.set(lobbyId, { lobbyId, players, state, turnTimer: null, disconnectTimers: new Map(), log: [], logSeq: 0 });
    }
    if (typeof ack === 'function') ack();
});

// ─── Socket events ──────────────────────────────────────────────────────────────

io.on('connection', (socket) => {
    socket.on('abalone:join', ({ lobbyId }: { lobbyId: string }) => {
        const { userId, username } = socket.data;
        socket.data.lobbyId = lobbyId;
        socket.join(lobbyId);

        const room = rooms.get(lobbyId);
        if (!room) { socket.emit('notFound'); return; }

        const existing = room.players.find(p => p.userId === userId);
        if (existing) {
            existing.socketId = socket.id;
            const t = room.disconnectTimers.get(userId);
            if (t) { clearTimeout(t); room.disconnectTimers.delete(userId); io.to(lobbyId).emit('abalone:playerReconnected', { userId }); }
        } else if (room.players.length < 2) {
            room.players.push({ userId, username, socketId: socket.id, colorIndex: room.players.length as 0 | 1 });
        }

        const connected = room.players.filter(p => p.socketId !== null).length;
        const hasPreBot = room.players.some(p => p.userId.startsWith('bot-') && p.socketId === null);
        const humanConnected = room.players.filter(p => p.socketId !== null && !p.userId.startsWith('bot-')).length;
        const isFirstGame = !room.currentGameId;
        const shouldStart = (connected === 2 || (humanConnected >= 1 && hasPreBot)) && room.state.phase === 'waiting';

        if (shouldStart) {
            room.state.phase = 'playing';
            if (isFirstGame) {
                room.currentGameId = randomUUID();
                room.state.game.currentTurn = randomInt(0, 2) as Side;
                startTurnTimer(room, onTurnTimeout);
            } else {
                startTurnTimer(room, onTurnTimeout, true);
            }
        }

        emitPlayers(room);
        emitState(room);

        if (shouldStart && isFirstGame) maybeBotMove(room);
    });

    socket.on('abalone:move', ({ marbles, dir }: { marbles: string[]; dir: number }) => {
        const { lobbyId, userId } = socket.data ?? {};
        if (!lobbyId || !userId || !Array.isArray(marbles)) return;
        const room = rooms.get(lobbyId);
        if (!room) return;
        const player = room.players.find(p => p.userId === userId);
        if (!player) return;
        handleMove(room, player.colorIndex, marbles, dir);
    });

    socket.on('abalone:rematch', () => {
        const { lobbyId } = socket.data ?? {};
        if (!lobbyId) return;
        const room = rooms.get(lobbyId);
        if (!room) return;
        clearTurnTimer(room);
        const [s0, s1] = room.state.scores;
        const first: Side = s0 <= s1 ? 0 : 1; // le perdant de la série commence
        room.state = freshState([s0, s1], first);
        room.state.phase = 'playing';
        room.currentGameId = randomUUID();
        room.log = []; room.logSeq = 0;
        startTurnTimer(room, onTurnTimeout);
        emitState(room);
        maybeBotMove(room);
    });

    socket.on('abalone:surrender', () => {
        const { lobbyId, userId } = socket.data ?? {};
        if (!lobbyId || !userId) return;
        const room = rooms.get(lobbyId);
        if (!room || room.state.phase !== 'playing') return;
        const idx = room.players.findIndex(p => p.userId === userId);
        if (idx === -1) return;
        clearTurnTimer(room);
        const winner = other(idx as Side);
        room.state.phase = 'finished';
        room.state.game.status = 'finished';
        room.state.game.winner = winner;
        room.state.scores[winner]++;
        room.state.turnStartedAt = null;
        room.state.reason = 'surrender';
        finishGame(room);
    });

    socket.on('disconnect', () => {
        const { lobbyId, userId } = socket.data ?? {};
        if (!lobbyId || !userId) return;
        const room = rooms.get(lobbyId);
        if (!room) return;
        const player = room.players.find(p => p.userId === userId);
        if (!player || player.socketId !== socket.id) return;
        player.socketId = null;
        const connected = room.players.filter(p => p.socketId !== null).length;

        if (room.state.phase === 'playing') {
            const winnerSide = other(player.colorIndex);
            const opponent = room.players[winnerSide];
            io.to(lobbyId).emit('abalone:inactivityWarning', { userId, username: player.username, secondsLeft: 60 });
            const existing = room.disconnectTimers.get(userId);
            if (existing) clearTimeout(existing);
            const timer = setTimeout(() => {
                room.disconnectTimers.delete(userId);
                if (room.state.phase !== 'playing') return;
                clearTurnTimer(room);
                room.state.phase = 'finished';
                room.state.game.status = 'finished';
                room.state.game.winner = winnerSide;
                room.state.scores[winnerSide]++;
                room.state.turnStartedAt = null;
                room.state.reason = 'afk';
                io.to(lobbyId).emit('abalone:playerKicked', { userId, username: player.username, reason: 'disconnect' });
                if (opponent) finishGame(room);
            }, 60_000);
            room.disconnectTimers.set(userId, timer);
        } else if (connected === 0) {
            clearTurnTimer(room);
            rooms.delete(lobbyId);
        }
    });
});

const PORT = process.env.PORT ?? 10017;
server.listen(PORT, () => console.log('[ABALONE] listening on port', PORT));

const shutdown = () => {
    io.close(() => server.close(() => process.exit(0)));
    setTimeout(() => process.exit(1), 3000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
