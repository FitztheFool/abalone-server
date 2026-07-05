import { Room, RoomState } from './types';
import { initState, TURN_DURATION } from './game';
import { Player } from './board';

export const rooms = new Map<string, Room>();

export function freshState(scores: [number, number] = [0, 0], first: Player = 0): RoomState {
    return {
        phase: 'waiting',
        game: initState(first),
        scores,
        turnStartedAt: null,
        turnDuration: TURN_DURATION,
    };
}

export function roomHasBot(room: Room): boolean {
    return room.players.some(p => p.userId.startsWith('bot-'));
}

// Timers de tour : implémentation partagée (forme TurnTimerHost).
export { startTurnTimer, clearTurnTimer } from '@kwizar/shared';
