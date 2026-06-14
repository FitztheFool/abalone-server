import type { AbaloneState } from './game';

export interface Player {
    userId: string;
    username: string;
    socketId: string | null;
    colorIndex: 0 | 1;     // 0 = premier joueur, 1 = second
}

export interface RoomState {
    phase: 'waiting' | 'playing' | 'finished';
    game: AbaloneState;             // état du moteur (plateau, tour, billes éjectées, vainqueur)
    scores: [number, number];       // victoires de série (revanche)
    turnStartedAt: number | null;
    turnDuration: number;
    reason?: 'afk' | 'surrender';
}

export interface Room {
    lobbyId: string;
    players: Player[];
    state: RoomState;
    turnTimer: ReturnType<typeof setTimeout> | null;
    currentGameId?: string;
    disconnectTimers: Map<string, ReturnType<typeof setTimeout>>;
    log: { id: number; tone: string; text: string }[];
    logSeq: number;
}
