// Bot Abalone — greedy : priorise les éjections, puis la cohésion/contrôle du centre.
import { Player, parseKey } from './board';
import { AbaloneMove, AbaloneState, legalMoves, tryMove } from './game';

const centerDist = (q: number, r: number) => (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;

function avgCenterDist(board: Record<string, Player>, player: Player): number {
    const own = Object.keys(board).filter(k => board[k] === player).map(parseKey);
    if (own.length === 0) return 0;
    return own.reduce((s, c) => s + centerDist(c.q, c.r), 0) / own.length;
}

export function pickBotMove(state: AbaloneState, player: Player): AbaloneMove | null {
    const moves = legalMoves(state, player);
    if (moves.length === 0) return null;

    let best = moves[0];
    let bestScore = -Infinity;
    for (const mv of moves) {
        const res = tryMove(state.board, player, mv.marbles, mv.dir);
        if (!res) continue;
        let score = res.ejected * 1000;          // éjection = priorité absolue
        score -= avgCenterDist(res.board, player) * 3; // garder le contrôle du centre
        score += mv.marbles.length * 0.5;        // privilégier les groupes
        score += Math.random() * 0.5;            // départage
        if (score > bestScore) { bestScore = score; best = mv; }
    }
    return best;
}
