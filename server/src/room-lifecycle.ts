import type { GameState } from './domain/game-state';

export type TimerKind = 'turn' | 'bot' | 'scoring' | 'botDisconnect';

export interface TimerCounts {
  turn: number;
  bot: number;
  scoring: number;
  botDisconnect: number;
}

/**
 * Generates an immutable token representing the exact round/turn/phase snapshot of a match.
 * Used by delayed timers (bot think delay, turn timeout, scoring timeout) to discard stale callbacks.
 */
export function getTurnToken(state: GameState | null | undefined): string {
  if (!state) return 'none';
  return `${state.roundCount}:${state.turnCount}:${state.phase}:${state.currentTurnPlayerIndex}`;
}

/**
 * Manages isolated timer maps and per-room FIFO async locks so turn timers,
 * bot think timers, scoring timers, and disconnect grace timers never overwrite
 * each other or race on async Redis persistence.
 */
export class RoomLifecycleManager {
  private readonly timers: Record<TimerKind, Map<string, NodeJS.Timeout>> = {
    turn: new Map(),
    bot: new Map(),
    scoring: new Map(),
    botDisconnect: new Map(),
  };

  private readonly locks = new Map<string, Promise<void>>();

  scheduleTimer(
    kind: TimerKind,
    roomId: string,
    delayMs: number,
    callback: () => void | Promise<void>
  ): NodeJS.Timeout {
    const map = this.timers[kind];
    const existing = map.get(roomId);
    if (existing) {
      clearTimeout(existing);
    }

    const handle = setTimeout(() => {
      // Only remove our own handle (a newer timer may already have replaced it)
      if (map.get(roomId) === handle) {
        map.delete(roomId);
      }
      try {
        const result = callback();
        if (result && typeof (result as Promise<void>).catch === 'function') {
          (result as Promise<void>).catch((err) => {
            console.error(`[RoomLifecycle] Unhandled error in ${kind} timer for room ${roomId}:`, err);
          });
        }
      } catch (err) {
        console.error(`[RoomLifecycle] Unhandled error in ${kind} timer for room ${roomId}:`, err);
      }
    }, delayMs);

    map.set(roomId, handle);
    return handle;
  }

  clearTimer(kind: TimerKind, roomId: string): void {
    const map = this.timers[kind];
    const existing = map.get(roomId);
    if (existing) {
      clearTimeout(existing);
      map.delete(roomId);
    }
  }

  clearAllTimers(roomId: string): void {
    this.clearTimer('turn', roomId);
    this.clearTimer('bot', roomId);
    this.clearTimer('scoring', roomId);
    this.clearTimer('botDisconnect', roomId);
  }

  hasTimer(kind: TimerKind, roomId: string): boolean {
    return this.timers[kind].has(roomId);
  }

  getTimerCounts(): TimerCounts {
    return {
      turn: this.timers.turn.size,
      bot: this.timers.bot.size,
      scoring: this.timers.scoring.size,
      botDisconnect: this.timers.botDisconnect.size,
    };
  }

  /**
   * Serializes asynchronous operations targeting the same roomId in strict FIFO order.
   */
  async withRoomLock<T>(roomId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });

    const tail = prev.then(() => current);
    this.locks.set(roomId, tail);

    await prev;
    try {
      return await task();
    } finally {
      release();
      if (this.locks.get(roomId) === tail) {
        this.locks.delete(roomId);
      }
    }
  }

  getActiveLockCount(): number {
    return this.locks.size;
  }

  destroy(): void {
    for (const kind of Object.keys(this.timers) as TimerKind[]) {
      for (const handle of this.timers[kind].values()) {
        clearTimeout(handle);
      }
      this.timers[kind].clear();
    }
    this.locks.clear();
  }
}
