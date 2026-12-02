import { DefaultGameEngine } from '../../server/src/application/game-engine';
import { DefaultActionValidator } from '../../server/src/application/action-validator';
import { getBotAction, type BotDifficulty } from '../../server/src/bot/bot-player';
import { createCard } from '../../server/src/domain/card';
import type { GameState } from '../../server/src/domain/game-state';

describe('Bot Resilience & Anti-Freeze Guarantees', () => {
  const engine = new DefaultGameEngine();
  const validator = new DefaultActionValidator();

  it('Bot Fácil performs simple 1-to-1 direct loose-card captures instead of dumping every card', () => {
    const started = engine.startNewGame('1v1', ['Human', 'Bot Fácil']);
    expect(started.success).toBe(true);
    if (!started.success) return;

    const bot = started.value.players[1];
    const state: GameState = {
      ...started.value,
      currentTurnPlayerIndex: 1,
      players: [
        started.value.players[0],
        { ...bot, hand: [createCard('spades', '7'), createCard('hearts', '3')] },
      ],
      board: {
        cards: [createCard('diamonds', '7'), createCard('clubs', '4'), createCard('spades', '3')],
        formations: [],
        cantedCards: [],
      },
    };

    const action = getBotAction(engine, state, bot.id, 'easy');
    expect(action.type).toBe('llevar');
    if (action.type === 'llevar') {
      expect(action.cardId).toBe('7-spades');
      expect(action.boardCardIds).toEqual(['7-diamonds']);
      expect(action.formationIds).toEqual([]);
    }
    expect(engine.playCard(state, action).success).toBe(true);
  });

  it('Bot Fácil prioritizes taking its own pending formation before 1-to-1 loose captures', () => {
    const started = engine.startNewGame('1v1', ['Human', 'Bot Fácil']);
    expect(started.success).toBe(true);
    if (!started.success) return;

    const bot = started.value.players[1];
    const state: GameState = {
      ...started.value,
      currentTurnPlayerIndex: 1,
      players: [
        started.value.players[0],
        { ...bot, hand: [createCard('spades', '9'), createCard('hearts', '4')] },
      ],
      board: {
        cards: [createCard('diamonds', '4')],
        formations: [
          {
            id: 'bot-form-9',
            cards: [createCard('clubs', '5'), createCard('hearts', '4')],
            value: 9,
            createdBy: bot.id,
            createdAt: 2,
          },
        ],
        cantedCards: [],
      },
    };

    const action = getBotAction(engine, state, bot.id, 'easy');
    expect(action.type).toBe('llevar');
    if (action.type === 'llevar') {
      expect(action.cardId).toBe('9-spades');
      expect(action.formationIds).toContain('bot-form-9');
    }
    expect(engine.playCard(state, action).success).toBe(true);
  });

  it('getValidActions omits illegal colocar when player has pending formation or pending canted Ace', () => {
    const started = engine.startNewGame('1v1', ['P1', 'P2']);
    expect(started.success).toBe(true);
    if (!started.success) return;

    const p1 = started.value.players[0];
    const stateWithFormation: GameState = {
      ...started.value,
      currentTurnPlayerIndex: 0,
      players: [
        { ...p1, hand: [createCard('spades', '10'), createCard('clubs', '3')] },
        started.value.players[1],
      ],
      board: {
        cards: [createCard('hearts', '6')],
        formations: [
          {
            id: 'f-10',
            cards: [createCard('diamonds', '5'), createCard('clubs', '5')],
            value: 10,
            createdBy: p1.id,
            createdAt: 1,
          },
        ],
        cantedCards: [],
      },
    };

    const actions = validator.getValidActions(stateWithFormation, p1.id);
    expect(actions.some(a => a.type === 'colocar')).toBe(false);
    expect(actions.some(a => a.type === 'llevar')).toBe(true);

    const stateWithCanted: GameState = {
      ...started.value,
      currentTurnPlayerIndex: 0,
      players: [
        { ...p1, hand: [createCard('hearts', 'A'), createCard('clubs', '3')] },
        started.value.players[1],
      ],
      board: {
        cards: [],
        formations: [],
        cantedCards: [{ card: createCard('spades', 'A'), playerId: p1.id }],
      },
    };

    const cantedActions = validator.getValidActions(stateWithCanted, p1.id);
    expect(cantedActions.some(a => a.type === 'colocar')).toBe(false);
    expect(cantedActions.some(a => a.type === 'llevar')).toBe(true);
  });

  it('getTimeoutAction recovers safely on anomalous pending-formation state when another valid action exists', () => {
    const started = engine.startNewGame('1v1', ['P1', 'P2']);
    expect(started.success).toBe(true);
    if (!started.success) return;

    const p1 = started.value.players[0];
    // Anomalous state: P1 owns formation of 10, has no 10 in hand, but has 7 + loose 7 on board
    const anomalous: GameState = {
      ...started.value,
      currentTurnPlayerIndex: 0,
      players: [
        { ...p1, hand: [createCard('spades', '7')] },
        started.value.players[1],
      ],
      board: {
        cards: [createCard('hearts', '7')],
        formations: [
          {
            id: 'f-anom',
            cards: [createCard('diamonds', '5'), createCard('clubs', '5')],
            value: 10,
            createdBy: p1.id,
            createdAt: 1,
          },
        ],
        cantedCards: [],
      },
    };

    const fallback = engine.getTimeoutAction(anomalous, p1.id);
    expect(fallback.type).toBe('llevar');
    expect(engine.playCard(anomalous, fallback).success).toBe(true);
  });

  it.each<BotDifficulty>(['easy', 'medium', 'hard', 'expert'])(
    'simulates complete games without hangs, invalid moves, or slow turns for difficulty=%s',
    (difficulty) => {
      const gamesToSimulate = 5;
      let maxDecisionMs = 0;
      let totalTurns = 0;

      for (let g = 0; g < gamesToSimulate; g++) {
        const started = engine.startNewGame('1v1', ['PassiveHuman', `Bot-${difficulty}`]);
        expect(started.success).toBe(true);
        if (!started.success) return;

        let state = started.value;
        const humanId = state.players[0].id;
        const botId = state.players[1].id;
        let safetyCounter = 0;

        while (state.phase !== 'completed' && safetyCounter < 500) {
          safetyCounter++;
          if (state.phase === 'scoring') {
            const r1 = engine.markPlayerReady(state, humanId);
            expect(r1.success).toBe(true);
            if (!r1.success) return;
            state = r1.value;
            if (state.phase === 'scoring') {
              const r2 = engine.markPlayerReady(state, botId);
              expect(r2.success).toBe(true);
              if (!r2.success) return;
              state = r2.value;
            }
            continue;
          }

          const currentPlayer = state.players[state.currentTurnPlayerIndex];
          const t0 = performance.now();
          const action =
            currentPlayer.id === botId
              ? getBotAction(engine, state, botId, difficulty)
              : engine.getTimeoutAction(state, humanId);
          const elapsed = performance.now() - t0;
          if (elapsed > maxDecisionMs) maxDecisionMs = elapsed;

          const playRes = engine.playCard(state, action);
          expect(playRes.success).toBe(true);
          if (!playRes.success) return;
          state = playRes.value;
          totalTurns++;
        }

        expect(state.phase).toBe('completed');
      }

      expect(totalTurns).toBeGreaterThan(0);
      expect(maxDecisionMs).toBeLessThan(150);
    }
  );
});
