// Règles d'Abalone : validation des coups (en ligne / de flanc, sumito, éjection) et fin de partie.
import {
    DIRECTIONS, MARBLES_PER_PLAYER, Player, WIN_EJECTED,
    hexKey, inBoard, parseKey, startBoard,
} from './board';

/** Durée d'un tour (secondes) avant exclusion AFK. */
export const TURN_DURATION = 90;

/** Un coup : 1 à 3 billes (clés "q,r") du joueur + une direction (index 0..5). */
export interface AbaloneMove {
    marbles: string[];
    dir: number;
}

export interface AbaloneState {
    board: Record<string, Player>;   // case occupée -> propriétaire
    currentTurn: Player;
    ejected: [number, number];       // billes perdues par joueur [j0, j1]
    status: 'playing' | 'finished';
    winner: Player | null;
    lastMove: AbaloneMove | null;
    moveCount: number;
}

export function initState(first: Player = 0): AbaloneState {
    return {
        board: startBoard(),
        currentTurn: first,
        ejected: [0, 0],
        status: 'playing',
        winner: null,
        lastMove: null,
        moveCount: 0,
    };
}

/**
 * Vérifie qu'un ensemble de billes appartenant à `player` forme un segment droit contigu (1 à 3).
 * Renvoie l'index d'axe (0, 1 ou 2) du segment, -1 pour une bille seule, ou null si invalide.
 */
function segmentAxis(board: Record<string, Player>, player: Player, keys: string[]): number | null {
    const n = keys.length;
    if (n < 1 || n > 3) return null;
    if (new Set(keys).size !== n) return null;
    for (const k of keys) if (board[k] !== player) return null;
    if (n === 1) return -1;

    const cells = keys.map(parseKey);
    for (let a = 0; a < 3; a++) {
        const [dq, dr] = DIRECTIONS[a];
        const sorted = [...cells].sort((p, q) => (p.q * dq + p.r * dr) - (q.q * dq + q.r * dr));
        let ok = true;
        for (let i = 1; i < sorted.length; i++) {
            if (sorted[i].q - sorted[i - 1].q !== dq || sorted[i].r - sorted[i - 1].r !== dr) { ok = false; break; }
        }
        if (ok) return a;
    }
    return null;
}

/**
 * Tente un coup. Renvoie le nouveau plateau + nb de billes adverses éjectées, ou null si illégal.
 */
export function tryMove(
    board: Record<string, Player>,
    player: Player,
    keys: string[],
    dir: number,
): { board: Record<string, Player>; ejected: number } | null {
    if (dir < 0 || dir > 5) return null;
    const axis = segmentAxis(board, player, keys);
    if (axis === null) return null;

    const opp: Player = player === 0 ? 1 : 0;
    const [dq, dr] = DIRECTIONS[dir];
    const cells = keys.map(parseKey);
    const inLine = axis === -1 || dir === axis || dir === axis + 3;
    const next = { ...board };

    // ── Coup de flanc (broadside) : toutes les billes d'un cran, cases vides & sur plateau ──
    if (!inLine) {
        for (const c of cells) {
            if (!inBoard(c.q + dq, c.r + dr)) return null;
            if (next[hexKey(c.q + dq, c.r + dr)] !== undefined) return null;
        }
        for (const c of cells) delete next[hexKey(c.q, c.r)];
        for (const c of cells) next[hexKey(c.q + dq, c.r + dr)] = player;
        return { board: next, ejected: 0 };
    }

    // ── Coup en ligne : bille de tête (projection max dans le sens du coup) ──
    const front = cells.reduce((best, c) =>
        (c.q * dq + c.r * dr) > (best.q * dq + best.r * dr) ? c : best, cells[0]);
    const aQ = front.q + dq, aR = front.r + dr;
    if (!inBoard(aQ, aR)) return null;           // ne peut pas pousser sa propre bille hors plateau
    const aheadOcc = board[hexKey(aQ, aR)];

    if (aheadOcc === undefined) {
        // déplacement simple
        for (const c of cells) delete next[hexKey(c.q, c.r)];
        for (const c of cells) next[hexKey(c.q + dq, c.r + dr)] = player;
        return { board: next, ejected: 0 };
    }
    if (aheadOcc === player) return null;        // bille à soi devant

    // ── Sumito : compter les billes adverses contiguës devant ──
    let m = 0, cq = aQ, cr = aR;
    while (inBoard(cq, cr) && board[hexKey(cq, cr)] === opp) { m++; cq += dq; cr += dr; }
    const n = cells.length;
    if (m >= n) return null;                     // pas de supériorité numérique
    // (m < n <= 3 ⇒ m ≤ 2, on ne pousse jamais plus de 2 billes)

    const behindIn = inBoard(cq, cr);
    let ejected = 0;
    if (behindIn) {
        if (board[hexKey(cq, cr)] !== undefined) return null;   // bloqué derrière
        for (let i = 0; i < m; i++) delete next[hexKey(aQ + i * dq, aR + i * dr)];
        for (let i = 0; i < m; i++) next[hexKey(aQ + (i + 1) * dq, aR + (i + 1) * dr)] = opp;
    } else {
        ejected = 1;                              // la bille de queue adverse sort du plateau
        for (let i = 0; i < m; i++) delete next[hexKey(aQ + i * dq, aR + i * dr)];
        for (let i = 0; i < m - 1; i++) next[hexKey(aQ + (i + 1) * dq, aR + (i + 1) * dr)] = opp;
    }
    for (const c of cells) delete next[hexKey(c.q, c.r)];
    for (const c of cells) next[hexKey(c.q + dq, c.r + dr)] = player;
    return { board: next, ejected };
}

/** Applique un coup à l'état (mutation). Renvoie { ok } ou { ok:false, error }. */
export function applyMove(state: AbaloneState, move: AbaloneMove): { ok: boolean; error?: string } {
    if (state.status !== 'playing') return { ok: false, error: 'finished' };
    const res = tryMove(state.board, state.currentTurn, move.marbles, move.dir);
    if (!res) return { ok: false, error: 'illegal' };

    const opp: Player = state.currentTurn === 0 ? 1 : 0;
    state.board = res.board;
    state.ejected[opp] += res.ejected;
    state.lastMove = move;
    state.moveCount++;

    if (state.ejected[opp] >= WIN_EJECTED) {
        state.status = 'finished';
        state.winner = state.currentTurn;
    } else {
        state.currentTurn = opp;
    }
    return { ok: true };
}

/** Tous les coups légaux du joueur (billes seules + lignes de 2 et 3 × 6 directions). */
export function legalMoves(state: AbaloneState, player: Player): AbaloneMove[] {
    const board = state.board;
    const own = Object.keys(board).filter(k => board[k] === player).map(parseKey);
    const ownSet = new Set(own.map(c => hexKey(c.q, c.r)));

    const lines: string[][] = [];
    for (const c of own) lines.push([hexKey(c.q, c.r)]);
    for (const c of own) {
        for (let a = 0; a < 3; a++) {
            const [dq, dr] = DIRECTIONS[a];
            const k1 = hexKey(c.q + dq, c.r + dr);
            if (!ownSet.has(k1)) continue;
            lines.push([hexKey(c.q, c.r), k1]);
            const k2 = hexKey(c.q + 2 * dq, c.r + 2 * dr);
            if (ownSet.has(k2)) lines.push([hexKey(c.q, c.r), k1, k2]);
        }
    }

    const out: AbaloneMove[] = [];
    for (const line of lines) {
        for (let dir = 0; dir < 6; dir++) {
            if (tryMove(board, player, line, dir)) out.push({ marbles: line, dir });
        }
    }
    return out;
}

/** Nombre de billes restantes du joueur sur le plateau. */
export function marbleCount(state: AbaloneState, player: Player): number {
    return MARBLES_PER_PLAYER - state.ejected[player];
}
