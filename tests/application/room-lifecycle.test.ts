import { RoomLifecycleManager, getTurnToken } from '../../server/src/room-lifecycle';
import { startEventLoopWatchdog } from '../../server/src/watchdog';
import { DefaultGameEngine } from '../../server/src/application/game-engine';

describe('RoomLifecycleManager & Watchdog', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps turn, bot, scoring, and botDisconnect timers isolated without overwriting each other', () => {
    jest.useFakeTimers();
    const lifecycle = new RoomLifecycleManager();
    const fired: string[] = [];

    lifecycle.scheduleTimer('turn', 'ROOM1', 30_000, () => { fired.push('turn'); });
    lifecycle.scheduleTimer('bot', 'ROOM1', 1_500, () => { fired.push('bot'); });
    lifecycle.scheduleTimer('scoring', 'ROOM1', 60_000, () => { fired.push('scoring'); });
    lifecycle.scheduleTimer('botDisconnect', 'ROOM1', 90_000, () => { fired.push('botDisconnect'); });

    expect(lifecycle.getTimerCounts()).toEqual({
      turn: 1,
      bot: 1,
      scoring: 1,
      botDisconnect: 1,
    });

    // Advance 1.5s: ONLY bot timer fires, others remain intact
    jest.advanceTimersByTime(1_500);
    expect(fired).toEqual(['bot']);
    expect(lifecycle.getTimerCounts()).toEqual({
      turn: 1,
      bot: 0,
      scoring: 1,
      botDisconnect: 1,
    });

    // Clearing all timers cancels remaining 3
    lifecycle.clearAllTimers('ROOM1');
    expect(lifecycle.getTimerCounts()).toEqual({
      turn: 0,
      bot: 0,
      scoring: 0,
      botDisconnect: 0,
    });

    jest.advanceTimersByTime(120_000);
    expect(fired).toEqual(['bot']);
    lifecycle.destroy();
  });

  it('does not delete a newly scheduled replacement timer when an old callback finishes', () => {
    jest.useFakeTimers();
    const lifecycle = new RoomLifecycleManager();
    let secondFired = false;

    lifecycle.scheduleTimer('turn', 'ROOM2', 1_000, () => {
      lifecycle.scheduleTimer('turn', 'ROOM2', 2_000, () => {
        secondFired = true;
      });
    });

    jest.advanceTimersByTime(1_000);
    expect(lifecycle.hasTimer('turn', 'ROOM2')).toBe(true);

    jest.advanceTimersByTime(2_000);
    expect(secondFired).toBe(true);
    expect(lifecycle.hasTimer('turn', 'ROOM2')).toBe(false);
    lifecycle.destroy();
  });

  it('serializes concurrent room operations in strict FIFO order via withRoomLock', async () => {
    const lifecycle = new RoomLifecycleManager();
    const order: string[] = [];

    const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

    const p1 = lifecycle.withRoomLock('ROOM3', async () => {
      order.push('start-1');
      await delay(30);
      order.push('end-1');
      return 1;
    });

    const p2 = lifecycle.withRoomLock('ROOM3', async () => {
      order.push('start-2');
      await delay(10);
      order.push('end-2');
      return 2;
    });

    const p3 = lifecycle.withRoomLock('ROOM3', async () => {
      order.push('start-3');
      order.push('end-3');
      return 3;
    });

    const results = await Promise.all([p1, p2, p3]);
    expect(results).toEqual([1, 2, 3]);
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
    expect(lifecycle.getActiveLockCount()).toBe(0);
    lifecycle.destroy();
  });

  it('computes distinct turn tokens across turn/phase changes', () => {
    const engine = new DefaultGameEngine();
    const started = engine.startNewGame('1v1', ['A', 'B']);
    expect(started.success).toBe(true);
    if (!started.success) return;

    const s1 = started.value;
    const t1 = getTurnToken(s1);
    const current = s1.players[s1.currentTurnPlayerIndex];
    const play = engine.playCard(s1, { type: 'colocar', playerId: current.id, cardId: current.hand[0].id });
    expect(play.success).toBe(true);
    if (!play.success) return;

    const t2 = getTurnToken(play.value);
    expect(t1).not.toBe(t2);
    expect(getTurnToken(null)).toBe('none');
  });

  it('exposes valid event loop metrics and cleanly starts/stops worker_threads watchdog', async () => {
    const disabledController = startEventLoopWatchdog({ forceEnable: false });
    const metrics = disabledController.getMetrics();
    expect(typeof metrics.mean).toBe('number');
    expect(typeof metrics.p99).toBe('number');
    expect(typeof metrics.max).toBe('number');
    expect(metrics.watchdogActive).toBe(false); // Disabled in NODE_ENV=test unless forced
    await disabledController.stop();

    const activeController = startEventLoopWatchdog({
      forceEnable: true,
      heartbeatIntervalMs: 100,
      checkIntervalMs: 200,
      warnLagMs: 5_000,
      fatalLagMs: 10_000,
    });
    expect(activeController.getMetrics().watchdogActive).toBe(true);
    await activeController.stop();
  });
});
