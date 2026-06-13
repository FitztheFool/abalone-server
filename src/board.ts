// Plateau hexagonal d'Abalone — coordonnées axiales (q, r), centre (0,0), rayon 4 = 61 cases.
// 2 joueurs, 14 billes chacun. Éjecter 6 billes adverses pour gagner.

export type Player = 0 | 1;
export interface Hex { q: number; r: number; }

export const BOARD_RADIUS = 4;
export const MARBLES_PER_PLAYER = 14;
export const WIN_EJECTED = 6;

// 6 directions hexagonales. opposite(d) = (d + 3) % 6.
export const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
    [1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1],
];
export const opposite = (d: number): number => (d + 3) % 6;

export const hexKey = (q: number, r: number): string => `${q},${r}`;
export const parseKey = (k: string): Hex => {
    const [q, r] = k.split(',').map(Number);
    return { q, r };
};

export function inBoard(q: number, r: number): boolean {
    return (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2 <= BOARD_RADIUS;
}

/** Les 61 cases du plateau. */
export function boardCells(): Hex[] {
    const cells: Hex[] = [];
    for (let q = -BOARD_RADIUS; q <= BOARD_RADIUS; q++) {
        for (let r = -BOARD_RADIUS; r <= BOARD_RADIUS; r++) {
            if (inBoard(q, r)) cells.push({ q, r });
        }
    }
    return cells;
}

/** Position de départ standard : 14 billes par joueur (5-6-3 en miroir). */
export function startBoard(): Record<string, Player> {
    const b: Record<string, Player> = {};
    const set = (q: number, r: number, p: Player) => { b[hexKey(q, r)] = p; };
    // Joueur 0 (haut) : r=-4 (5), r=-3 (6), centre de r=-2 (3)
    for (let q = 0; q <= 4; q++) set(q, -4, 0);
    for (let q = -1; q <= 4; q++) set(q, -3, 0);
    for (let q = 0; q <= 2; q++) set(q, -2, 0);
    // Joueur 1 (bas) : miroir — r=4 (5), r=3 (6), centre de r=2 (3)
    for (let q = -4; q <= 0; q++) set(q, 4, 1);
    for (let q = -4; q <= 1; q++) set(q, 3, 1);
    for (let q = -2; q <= 0; q++) set(q, 2, 1);
    return b;
}
