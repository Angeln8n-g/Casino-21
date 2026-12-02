import { DefaultActionValidator, getValidSubsets, canPartitionIntoSum } from '../../server/src/application/action-validator';
import { DefaultGameEngine } from '../../server/src/application/game-engine';
import { createCard } from '../../server/src/domain/card';
import { GameState } from '../../server/src/domain/game-state';

describe('Server ActionValidator & GameEngine large-board regression (room 988CE2)', () => {
  const build35CardBoard = () => {
    const suits = ['spades', 'hearts', 'diamonds', 'clubs'] as const;
    const ranks = ['A', '2', '3', '4', '6', '7', '8', '9', 'J'] as const;
    const cards = [];
    for (const suit of suits) {
      for (const rank of ranks) {
        if (cards.length < 35) {
          cards.push(createCard(suit, rank));
        }
      }
    }
    return cards;
  };

  it('getValidSubsets should finish in milliseconds on a 35-card board', () => {
    const boardCards = build35CardBoard();
    const t0 = performance.now();
    const subsets = getValidSubsets(boardCards, 10);
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(200);
    expect(subsets.length).toBeGreaterThan(0);
    expect(subsets.length).toBeLessThanOrEqual(64);

    // Every returned subset must validly partition into target 10
    const cardMap = new Map(boardCards.map(c => [c.id, c]));
    for (const subset of subsets) {
      const vals = subset.map(id => cardMap.get(id)!.value);
      expect(canPartitionIntoSum(vals, 10)).toBe(true);
    }
  });

  it('getTimeoutAction and getValidActions should not freeze on 35 loose cards + pending formation', () => {
    const engine = new DefaultGameEngine();
    const validator = new DefaultActionValidator();
    const started = engine.startNewGame('1v1', ['Player1', 'Bot']);
    expect(started.success).toBe(true);
    if (!started.success) return;

    const p1 = started.value.players[0];
    const boardCards = build35CardBoard();
    const state: GameState = {
      ...started.value,
      currentTurnPlayerIndex: 0,
      players: [
        { ...p1, hand: [createCard('hearts', '10'), createCard('clubs', '7')] },
        started.value.players[1],
      ],
      board: {
        cards: boardCards,
        formations: [
          {
            id: 'wcagznm',
            cards: [createCard('diamonds', '5'), createCard('hearts', '5')],
            value: 10,
            createdBy: p1.id,
            createdAt: 35,
          },
        ],
        cantedCards: [],
      },
    };

    const t0 = performance.now();
    const timeoutAction = engine.getTimeoutAction(state, p1.id);
    const timeoutMs = performance.now() - t0;

    expect(timeoutMs).toBeLessThan(100);
    expect(timeoutAction.type).toBe('llevar');
    expect(validator.validate(state, timeoutAction).isValid).toBe(true);

    const t1 = performance.now();
    const validActions = engine.getValidActions(state, p1.id);
    const validActionsMs = performance.now() - t1;

    expect(validActionsMs).toBeLessThan(200);
    expect(validActions.length).toBeGreaterThan(0);

    for (const action of validActions) {
      if (action.type === 'llevar' || action.type === 'formar' || action.type === 'formarPar') {
        expect(validator.validate(state, action).isValid).toBe(true);
      }
    }
  });
});
