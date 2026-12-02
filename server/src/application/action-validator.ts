import { GameState } from '../domain/game-state';
import { ErrorCode } from '../domain/types';

export type ActionType = 'llevar' | 'formar' | 'formarPar' | 'cantar' | 'colocar' | 'aumentarFormacion' | 'botar';

export interface BaseAction {
  type: ActionType;
  playerId: string;
  cardId: string;
}

export interface BotarAction extends BaseAction {
  type: 'botar';
  cardId: string;
}

export interface AumentarFormacionAction extends BaseAction {
  type: 'aumentarFormacion';
  formationId: string;
}

export interface LlevarAction extends BaseAction {
  type: 'llevar';
  cardId: string;
  boardCardIds: string[];
  formationIds: string[];
}

export interface FormarAction extends BaseAction {
  type: 'formar';
  boardCardIds: string[];
}

export interface FormarParAction extends BaseAction {
  type: 'formarPar';
  formationId?: string;
  boardCardIds?: string[];
}

export interface CantarAction extends BaseAction {
  type: 'cantar';
  cardId: string;
}

export interface ColocarAction extends BaseAction {
  type: 'colocar';
  cardId: string;
}

export type Action = LlevarAction | FormarAction | FormarParAction | CantarAction | ColocarAction | AumentarFormacionAction | BotarAction;

export interface ValidationResult {
  isValid: boolean;
  error?: ErrorCode;
}

export interface ActionValidator {
  validate(state: GameState, action: Action): ValidationResult;
  getValidActions(state: GameState, playerId: string): Action[];
}

export function canPartitionIntoSum(numbers: number[], target: number, maxSteps = 50_000): boolean {
  if (numbers.length === 0) return true;
  if (target <= 0) return false;

  const sorted = [...numbers].sort((a, b) => b - a);
  if (sorted[0] > target || sorted[sorted.length - 1] <= 0) return false;

  const sum = sorted.reduce((a, b) => a + b, 0);
  if (sum % target !== 0) return false;

  const totalGroups = sum / target;
  const used = new Array(sorted.length).fill(false);
  let steps = 0;

  const backtrack = (startIndex: number, currentSum: number, groupsFormed: number): boolean => {
    if (++steps > maxSteps) return false;
    if (groupsFormed === totalGroups) return true;

    if (currentSum === target) {
      return backtrack(0, 0, groupsFormed + 1);
    }

    // Fijar el primer elemento libre al iniciar un nuevo grupo elimina g! permutaciones redundantes
    if (currentSum === 0) {
      const firstUnused = used.indexOf(false);
      if (firstUnused === -1) return false;
      used[firstUnused] = true;
      const ok = backtrack(firstUnused + 1, sorted[firstUnused], groupsFormed);
      used[firstUnused] = false;
      return ok;
    }

    for (let i = startIndex; i < sorted.length; i++) {
      if (used[i]) continue;
      if (currentSum + sorted[i] > target) continue;
      // Poda de duplicados en el mismo nivel
      if (i > startIndex && sorted[i] === sorted[i - 1] && !used[i - 1]) continue;

      used[i] = true;
      if (backtrack(i + 1, currentSum + sorted[i], groupsFormed)) return true;
      used[i] = false;

      if (steps > maxSteps) return false;
    }
    return false;
  };

  return backtrack(0, 0, 0);
}

export function getAllPossibleValues(cards: ReadonlyArray<{ rank: string; value: number }>): number[][] {
  if (cards.length === 0) return [[]];
  let combinations: number[][] = [[]];
  for (const card of cards) {
    const newCombinations: number[][] = [];
    const possibleValues = card.rank === 'A' ? [1, 14] : [card.value];
    for (const val of possibleValues) {
      for (const combo of combinations) {
        newCombinations.push([...combo, val]);
        if (newCombinations.length >= 64) break;
      }
      if (newCombinations.length >= 64) break;
    }
    combinations = newCombinations;
  }
  return combinations;
}

interface ElementaryGroup {
  mask: bigint;
  ids: string[];
  size: number;
}

/**
 * Encuentra subconjuntos válidos de cartas en mesa que se pueden particionar en grupos
 * que sumen `targetValue`. Construye primero grupos elementales con poda estricta
 * y luego combina grupos disjuntos con presupuesto acotado (O(ms) incluso con 35+ cartas).
 */
export function getValidSubsets(
  cards: ReadonlyArray<{ id: string; value: number; rank: string }>,
  targetValue: number,
  maxSubsets = 64,
  allowMultiGroup = true
): string[][] {
  if (cards.length === 0 || targetValue <= 0) return [];

  // 1. Filtrar solo cartas que puedan aportar un valor <= targetValue
  const eligible: Array<{ id: string; values: number[]; minVal: number; bit: bigint }> = [];
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const possibleVals = (c.rank === 'A' ? [1, 14] : [c.value]).filter((v) => v <= targetValue);
    if (possibleVals.length > 0) {
      eligible.push({
        id: c.id,
        values: possibleVals,
        minVal: possibleVals[0],
        bit: 1n << BigInt(eligible.length),
      });
    }
  }

  if (eligible.length === 0) return [];

  // Ordenar por valor máximo descendente para podar más rápido y priorizar cartas altas
  eligible.sort((a, b) => b.values[b.values.length - 1] - a.values[a.values.length - 1]);
  // Reasignar bits tras ordenar
  for (let i = 0; i < eligible.length; i++) {
    eligible[i].bit = 1n << BigInt(i);
  }

  // 2. Encontrar grupos elementales (1..maxGroupSize cartas que suman exactamente targetValue)
  // usando profundización iterativa por tamaño para priorizar coincidencias directas y sumas limpias
  const MAX_ELEMENTARY_GROUPS = 64;
  const MAX_GROUP_STEPS = 4_000;
  const elementaryGroups: ElementaryGroup[] = [];
  const seenGroupMasks = new Set<bigint>();
  let groupSteps = 0;

  const maxGroupSize = Math.min(eligible.length, targetValue <= 14 ? 5 : 4);
  for (let targetLen = 1; targetLen <= maxGroupSize; targetLen++) {
    if (elementaryGroups.length >= MAX_ELEMENTARY_GROUPS || groupSteps >= MAX_GROUP_STEPS) break;

    const currentIds: string[] = [];
    const findGroupsOfLen = (startIdx: number, remainingLen: number, currentSum: number, mask: bigint) => {
      if (elementaryGroups.length >= MAX_ELEMENTARY_GROUPS || ++groupSteps > MAX_GROUP_STEPS) return;

      if (remainingLen === 0) {
        if (currentSum === targetValue && !seenGroupMasks.has(mask)) {
          seenGroupMasks.add(mask);
          elementaryGroups.push({
            mask,
            ids: [...currentIds],
            size: currentIds.length,
          });
        }
        return;
      }

      const remainingNeeded = targetValue - currentSum;
      // Cota inferior rápida: cada carta aporta al menos 1
      if (remainingNeeded < remainingLen) return;

      for (let i = startIdx; i <= eligible.length - remainingLen; i++) {
        const item = eligible[i];
        if (item.minVal > remainingNeeded) continue;

        for (const val of item.values) {
          if (currentSum + val > targetValue) continue;
          // Si queda 1 carta por elegir, el valor debe cuadrar exactamente
          if (remainingLen === 1 && currentSum + val !== targetValue) continue;

          currentIds.push(item.id);
          findGroupsOfLen(i + 1, remainingLen - 1, currentSum + val, mask | item.bit);
          currentIds.pop();

          if (elementaryGroups.length >= MAX_ELEMENTARY_GROUPS || groupSteps > MAX_GROUP_STEPS) return;
        }
      }
    };

    findGroupsOfLen(0, targetLen, 0, 0n);
  }

  if (elementaryGroups.length === 0) return [];

  if (!allowMultiGroup) {
    return elementaryGroups.slice(0, maxSubsets).map(g => [...g.ids]);
  }

  // 3. Combinar grupos elementales disjuntos (priorizando capturas múltiples / virados)
  const validSubsets: string[][] = [];
  const seenSubsetMasks = new Set<bigint>();

  const addSubset = (mask: bigint, ids: string[]) => {
    if (mask === 0n || seenSubsetMasks.has(mask) || validSubsets.length >= maxSubsets) return;
    seenSubsetMasks.add(mask);
    validSubsets.push(ids);
  };

  // 3a. Capturas maximales greedy (garantizan hallar capturas grandes y virados en mesas llenas)
  const tryGreedyUnion = (orderedGroups: ElementaryGroup[]) => {
    let mask = 0n;
    const ids: string[] = [];
    for (const g of orderedGroups) {
      if ((mask & g.mask) === 0n) {
        mask |= g.mask;
        ids.push(...g.ids);
      }
    }
    addSubset(mask, ids);
  };

  tryGreedyUnion(elementaryGroups);
  tryGreedyUnion([...elementaryGroups].sort((a, b) => b.size - a.size));
  for (let start = 0; start < Math.min(elementaryGroups.length, 8); start++) {
    const rotated = [...elementaryGroups.slice(start), ...elementaryGroups.slice(0, start)];
    tryGreedyUnion(rotated);
  }

  // 3b. Cada grupo elemental individual
  for (const g of elementaryGroups) {
    if (validSubsets.length >= maxSubsets) break;
    addSubset(g.mask, [...g.ids]);
  }

  // 3c. Combinaciones acotadas de 2+ grupos disjuntos
  let combineSteps = 0;
  const MAX_COMBINE_STEPS = 2_000;
  const combineDisjoint = (startIdx: number, usedMask: bigint, accIds: string[]) => {
    if (validSubsets.length >= maxSubsets || ++combineSteps > MAX_COMBINE_STEPS) return;

    for (let i = startIdx; i < elementaryGroups.length; i++) {
      const g = elementaryGroups[i];
      if ((usedMask & g.mask) !== 0n) continue;

      const nextMask = usedMask | g.mask;
      const nextIds = [...accIds, ...g.ids];
      addSubset(nextMask, nextIds);
      combineDisjoint(i + 1, nextMask, nextIds);

      if (validSubsets.length >= maxSubsets || combineSteps > MAX_COMBINE_STEPS) return;
    }
  };

  combineDisjoint(0, 0n, []);

  return validSubsets;
}

export class DefaultActionValidator implements ActionValidator {
  validate(state: GameState, action: Action): ValidationResult {
    // Basic turn validation
    const currentPlayer = state.players[state.currentTurnPlayerIndex];
    if (currentPlayer.id !== action.playerId) {
      return { isValid: false, error: ErrorCode.NOT_YOUR_TURN };
    }

    const player = state.players.find(p => p.id === action.playerId);
    if (!player) {
      return { isValid: false, error: ErrorCode.INVALID_STATE };
    }

    // Hand check for actions requiring a card from hand
    if (action.type !== 'cantar') { // cantar uses cardId too
      const handCard = player.hand.find(c => c.id === action.cardId);
      if (!handCard) {
        return { isValid: false, error: ErrorCode.CARD_NOT_IN_HAND };
      }
    }

    // Obligatory take formation check (Rule 5)
    // If player formed in their previous turn, they MUST take a formation if they can't form again or do something else valid
    // We will enforce this partially in the engine or by rejecting 'colocar' if they have a pending formation they created
    // Actually, rule says: "Sí el jugador 1 hace una formación con una carta de su mazo, en su próximo turno sí no tiene otra jugada para formar o llevar, es obligatorio que se lleve la formación previa."
    // We'll enforce that in validateColocar: you cannot 'colocar' if you have a formation you created and could take.

    switch (action.type) {
      case 'llevar':
        return this.validateLlevar(state, action);
      case 'formar':
        return this.validateFormar(state, action);
      case 'formarPar':
        return this.validateFormarPar(state, action);
      case 'aumentarFormacion':
        return this.validateAumentarFormacion(state, action);
      case 'cantar':
        return this.validateCantar(state, action);
      case 'colocar':
      case 'botar':
        return this.validateColocar(state, action);
      default:
        return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }
  }

  private validateLlevar(state: GameState, action: LlevarAction): ValidationResult {
    const player = state.players.find(p => p.id === action.playerId)!;
    const handCard = player.hand.find(c => c.id === action.cardId)!;

    if (action.boardCardIds.length === 0 && action.formationIds.length === 0) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    // Aces can be 1 or 14
    const targetValues = handCard.rank === 'A' ? [1, 14] : [handCard.value];

    // Rule: Every formation selected MUST exactly match the target value.
    // In strict mode, formations cannot be combined with loose cards to form a larger sum.
    for (const formationId of action.formationIds) {
      const formation = state.board.formations.find(f => f.id === formationId);
      if (!formation) {
        return { isValid: false, error: ErrorCode.FORMATION_NOT_FOUND };
      }
      
      if (!targetValues.includes(formation.value)) {
        return { isValid: false, error: ErrorCode.INVALID_ACTION };
      }
    }

    // Rule: If the player has a pending formation of the target value, they MUST take it
    // if they are taking anything of that value.
    const myPendingFormations = state.board.formations.filter(f => 
      f.createdBy === player.id && targetValues.includes(f.value)
    );

    if (myPendingFormations.length > 0) {
      const isTakingOwnFormation = myPendingFormations.some(f => action.formationIds.includes(f.id));
      if (!isTakingOwnFormation) {
        return { isValid: false, error: ErrorCode.INVALID_ACTION };
      }
    }

    // Check protection
    // According to new rules, canted cards can only be taken by an Ace (value 1 or 14).
    // So if any board card is canted, handCard MUST be an Ace.
    for (const boardCardId of action.boardCardIds) {
      const isCanted = state.board.cantedCards.some(c => c.card.id === boardCardId);
      if (isCanted && handCard.rank !== 'A') {
        return { isValid: false, error: ErrorCode.CARD_PROTECTED };
      }
    }

    // Gather board cards
    const boardCards = action.boardCardIds.map(id => {
      let card = state.board.cards.find(c => c.id === id);
      if (!card) {
        const canted = state.board.cantedCards.find(c => c.card.id === id);
        if (canted) {
          card = canted.card;
        }
      }
      return card;
    });

    if (boardCards.some(c => !c)) {
      return { isValid: false, error: ErrorCode.INVALID_STATE };
    }

    // If there are no loose cards, but we had valid formations, the action is valid
    if (boardCards.length === 0) {
      return { isValid: true };
    }

    let partitionSuccessful = false;

    if (boardCards.length > 0) {
      const possibleBoardValues = getAllPossibleValues(boardCards as any);
      
      partitionSuccessful = targetValues.some(tv => {
        // Special case for Aces taking canted Aces:
        // A canted Ace can be taken by another Ace directly (1 takes 1, or 14 takes 14).
        // If ALL selected board cards are Aces, no formations, and hand card is Ace.
        if (handCard.rank === 'A' && action.formationIds.length === 0 && boardCards.every(c => c!.rank === 'A')) {
          return canPartitionIntoSum(boardCards.map(() => 1), 1);
        }
        
        return possibleBoardValues.some(vals => canPartitionIntoSum(vals, tv));
      });
      
      if (!partitionSuccessful) {
        return { isValid: false, error: ErrorCode.INVALID_ACTION };
      }
    }

    return { isValid: true };
  }

  private hasTakeCardForPendingFormations(state: GameState, playerId: string, hand: ReadonlyArray<{ id: string; value: number; rank: string }>, usedCardId: string): boolean { 
    const pendingFormations = state.board.formations.filter(f => f.createdBy === playerId); 
    if (pendingFormations.length === 0) { 
      return true; 
    } 

    const remainingHand = hand.filter(c => c.id !== usedCardId); 
    return pendingFormations.every(formation => 
      remainingHand.some(c => c.value === formation.value || (c.rank === 'A' && formation.value === 14)) 
    ); 
  }

  private validateFormar(state: GameState, action: FormarAction): ValidationResult {
    const player = state.players.find(p => p.id === action.playerId)!;
    const handCard = player.hand.find(c => c.id === action.cardId)!;

    if (action.boardCardIds.length === 0) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    const boardCards = action.boardCardIds.map(id => state.board.cards.find(c => c.id === id));
    if (boardCards.some(c => !c)) {
      const hasCanted = action.boardCardIds.some(id => state.board.cantedCards.some(cc => cc.card.id === id));
      if (hasCanted) return { isValid: false, error: ErrorCode.CARD_PROTECTED };
      return { isValid: false, error: ErrorCode.INVALID_STATE };
    }

    const possibleAces = handCard.rank === 'A' ? [1, 14] : [handCard.value];

    // The target value must be the value of another card in the player's hand
    // or if the hand card itself can form multiple groups of its own value (which is covered by FormarPar, but we can allow it here too).
    // We look for a target value X such that ALL selected cards (hand + board) can be partitioned into sets of X.
    // AND one of the sets MUST include the handCard. (Since allValues includes handCard, a valid partition implies handCard is in one of the sets summing to X).
    // AND the player MUST have a card of value X in hand (other than the handCard used, unless they used one and have another).
    
    // Find all potential target values from the remaining cards in hand
    const potentialTargets = new Set<number>();
    for (const c of player.hand) {
      if (c.id !== action.cardId) {
        if (c.rank === 'A') {
          potentialTargets.add(1);
          potentialTargets.add(14);
        } else {
          potentialTargets.add(c.value);
        }
      }
    }

    let validTargetFound = false;
    const possibleBoardValues = getAllPossibleValues(boardCards as any);

    // We must test each possible value of the hand card (if it's an Ace, 1 or 14)
    for (const handVal of possibleAces) {
      for (const boardVals of possibleBoardValues) {
        const valuesToPartition = [handVal, ...boardVals];
        
        for (const target of potentialTargets) {
          if (target > 14) continue;
          if (canPartitionIntoSum(valuesToPartition, target)) {
            validTargetFound = true;
            break;
          }
        }
        if (validTargetFound) break;
      }
      if (validTargetFound) break;
    }

    if (!validTargetFound) {
      return { isValid: false, error: ErrorCode.INVALID_FORMATION_SUM };
    }

    // Rule: if player already has a formation of this target value, they are effectively grouping them.
    // They still need another card to take it, which was validated above because potentialTargets requires a different card in hand.
    
    if (!this.hasTakeCardForPendingFormations(state, player.id, player.hand, action.cardId)) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    return { isValid: true };
  }

  private validateFormarPar(state: GameState, action: FormarParAction): ValidationResult {
    const player = state.players.find(p => p.id === action.playerId)!;
    const handCard = player.hand.find(c => c.id === action.cardId)!;

    if (!action.formationId && (!action.boardCardIds || action.boardCardIds.length === 0)) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    let targetValue = 0;

    // Case 1: Forming par with an existing formation
    if (action.formationId) {
      const formation = state.board.formations.find(f => f.id === action.formationId);
      if (!formation) {
        return { isValid: false, error: ErrorCode.FORMATION_NOT_FOUND };
      }
      targetValue = formation.value;
      if (handCard.value !== targetValue && !(handCard.rank === 'A' && targetValue === 14)) {
        return { isValid: false, error: ErrorCode.INVALID_ACTION };
      }
    } 
    
    // Case 2: Forming par by combining loose cards
    if (action.boardCardIds && action.boardCardIds.length > 0) {
      const boardCards = action.boardCardIds.map(id => state.board.cards.find(c => c.id === id));
      if (boardCards.some(c => !c)) {
        return { isValid: false, error: ErrorCode.INVALID_STATE };
      }
      
      const possibleBoardValues = getAllPossibleValues(boardCards as any);
      const possibleTargets = handCard.rank === 'A' ? [1, 14] : [handCard.value];
      
      let validTarget = 0;
      for (const tv of possibleTargets) {
        if (possibleBoardValues.some(vals => canPartitionIntoSum(vals, tv))) {
          validTarget = tv;
          break;
        }
      }
      
      if (!validTarget) {
        return { isValid: false, error: ErrorCode.INVALID_ACTION };
      }
      
      if (targetValue !== 0 && targetValue !== validTarget) {
        return { isValid: false, error: ErrorCode.INVALID_ACTION };
      }
      targetValue = validTarget;
    }

    // Must have another card in hand to eventually take this par
    const hasCardToTake = player.hand.some(c => c.id !== action.cardId && (c.value === targetValue || (c.rank === 'A' && targetValue === 14)));
    if (!hasCardToTake) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    if (!this.hasTakeCardForPendingFormations(state, player.id, player.hand, action.cardId)) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    return { isValid: true };
  }

  private validateAumentarFormacion(state: GameState, action: AumentarFormacionAction): ValidationResult {
    const player = state.players.find(p => p.id === action.playerId)!;
    const handCard = player.hand.find(c => c.id === action.cardId)!;

    const formation = state.board.formations.find(f => f.id === action.formationId);
    if (!formation) {
      return { isValid: false, error: ErrorCode.FORMATION_NOT_FOUND };
    }

    if (formation.isGroup) {
      return { isValid: false, error: ErrorCode.CANNOT_INCREASE_GROUP };
    }

    if (formation.createdBy === action.playerId) {
      // Player cannot increase their own formation (usually not allowed, or if allowed, must have a card)
      // Standard casino rules say you can increase opponent's formation, but some say you can increase yours too.
      // We will allow it as long as they have the new sum.
    }

    const newSum = formation.value + handCard.value;
    if (newSum > 14) {
      return { isValid: false, error: ErrorCode.INVALID_FORMATION_SUM };
    }

    const hasCardToTake = player.hand.some(c => c.id !== action.cardId && (c.value === newSum || (c.rank === 'A' && newSum === 14)));
    if (!hasCardToTake) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    if (!this.hasTakeCardForPendingFormations(state, player.id, player.hand, action.cardId)) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    return { isValid: true };
  }

  private validateCantar(state: GameState, action: CantarAction): ValidationResult {
    const player = state.players.find(p => p.id === action.playerId)!;
    const handCard = player.hand.find(c => c.id === action.cardId);
    
    if (!handCard) {
      return { isValid: false, error: ErrorCode.CARD_NOT_IN_HAND };
    }

    if (handCard.rank !== 'A') {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    const acesInHand = player.hand.filter(c => c.rank === 'A').length;
    // To sing an Ace, you must have at least 2 Aces in hand OR 
    // it's the last card and you want to just put it down? 
    // Actually, rule usually says: to sing you must have another one to pick it up later.
    if (acesInHand < 2) {
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    return { isValid: true };
  }

  private validateColocar(state: GameState, action: ColocarAction | BotarAction): ValidationResult {
    const player = state.players.find(p => p.id === action.playerId)!;

    // Check if player has a pending formation they created
    const hasPendingFormation = state.board.formations.some(f => f.createdBy === player.id);
    if (hasPendingFormation) {
      // If they have a pending formation, they MUST take it or form again. They cannot 'colocar'.
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    // Check if player has a canted card they created
    // Rule: if they canted an Ace and no one took it, they MUST take it.
    const hasPendingCanted = state.board.cantedCards.some(c => c.playerId === player.id);
    if (hasPendingCanted) {
      // Must take it or do something with it, cannot just 'colocar' a different card.
      // (Unless they are placing a card but still have an Ace to take it later? The rule usually says "in their next turn they must take it").
      // For strict enforcement, we prevent 'colocar' if they have a canted card.
      return { isValid: false, error: ErrorCode.INVALID_ACTION };
    }

    return { isValid: true };
  }

  getValidActions(state: GameState, playerId: string): Action[] {
    const player = state.players.find(p => p.id === playerId);
    if (!player || state.players[state.currentTurnPlayerIndex].id !== playerId) {
      return [];
    }

    const validActions: Action[] = [];

    // Colocar (solo si no tiene formaciones ni cartas cantadas pendientes)
    const hasPendingFormation = state.board.formations.some(f => f.createdBy === playerId);
    const hasPendingCanted = state.board.cantedCards.some(cc => cc.playerId === playerId);
    if (!hasPendingFormation && !hasPendingCanted) {
      for (const card of player.hand) {
        validActions.push({
          type: 'colocar',
          playerId,
          cardId: card.id
        });
      }
    }

    // Aumentar Formacion
    for (const card of player.hand) {
      for (const formation of state.board.formations) {
        if (formation.isGroup) continue;

        const newSum = formation.value + card.value;
        if (newSum <= 14 && player.hand.some(c => c.id !== card.id && (c.value === newSum || (c.rank === 'A' && newSum === 14)))) {
          validActions.push({
            type: 'aumentarFormacion',
            playerId,
            cardId: card.id,
            formationId: formation.id
          });
        }
      }
    }

    // Llevar
    for (const card of player.hand) {
      const targetValues = card.rank === 'A' ? [1, 14] : [card.value];
      
      for (const tv of targetValues) {
        const matchingFormations = state.board.formations.filter(f => f.value === tv);
        const matchingCantedCards = card.rank === 'A'
          ? state.board.cantedCards.filter(cc => cc.card.value === tv || cc.card.rank === 'A').map(cc => cc.card)
          : [];
        
        const validSubsets = getValidSubsets(state.board.cards, tv);

        if (validSubsets.length === 0) {
          if (matchingFormations.length > 0 || matchingCantedCards.length > 0) {
            validActions.push({
              type: 'llevar',
              playerId,
              cardId: card.id,
              boardCardIds: matchingCantedCards.map(c => c.id),
              formationIds: matchingFormations.map(f => f.id)
            });
          }
        } else {
          for (const subset of validSubsets) {
            validActions.push({
              type: 'llevar',
              playerId,
              cardId: card.id,
              boardCardIds: [...subset, ...matchingCantedCards.map(c => c.id)],
              formationIds: matchingFormations.map(f => f.id)
            });
          }
        }
      }
    }

    // Formar (Subsets of board cards + hand card → formation, podado por suma objetivo)
    const availableCardsForFormar = state.board.cards.filter(c =>
      !state.board.cantedCards.some(cc => cc.card.id === c.id && cc.playerId !== playerId)
    );

    for (const card of player.hand) {
      const possibleHandVals = card.rank === 'A' ? [1, 14] : [card.value];

      const potentialTargets = new Set<number>();
      for (const c of player.hand) {
        if (c.id !== card.id) {
          if (c.rank === 'A') {
            potentialTargets.add(1);
            potentialTargets.add(14);
          } else {
            potentialTargets.add(c.value);
          }
        }
      }

      if (potentialTargets.size === 0 || availableCardsForFormar.length === 0) continue;

      const seenFormarKeys = new Set<string>();
      const MAX_FORMAR_PER_CARD = 24;
      let formarCount = 0;

      for (const hv of possibleHandVals) {
        for (const target of potentialTargets) {
          if (target > 14 || hv >= target) continue;
          const remainder = target - hv;
          const subsetIdsList = getValidSubsets(availableCardsForFormar, remainder, 12, false);

          for (const subsetIds of subsetIdsList) {
            if (formarCount >= MAX_FORMAR_PER_CARD) break;
            const key = subsetIds.slice().sort().join(',');
            if (seenFormarKeys.has(key)) continue;
            seenFormarKeys.add(key);

            const candidate: FormarAction = {
              type: 'formar',
              playerId,
              cardId: card.id,
              boardCardIds: subsetIds,
            };
            if (this.validateFormar(state, candidate).isValid) {
              validActions.push(candidate);
              formarCount++;
            }
          }
          if (formarCount >= MAX_FORMAR_PER_CARD) break;
        }
        if (formarCount >= MAX_FORMAR_PER_CARD) break;
      }
    }

    // Formar Par (with another formation)
    for (const card of player.hand) {
      for (const formation of state.board.formations) {
        if (card.value === formation.value || (card.rank === 'A' && formation.value === 14)) {
          const hasTakeCard = player.hand.some(
            c => c.id !== card.id && (c.value === formation.value || (c.rank === 'A' && formation.value === 14))
          );
          if (hasTakeCard) {
            validActions.push({
              type: 'formarPar',
              playerId,
              cardId: card.id,
              formationId: formation.id
            });
          }
        }
      }
    }

    // Formar Par (with loose cards — solo si el jugador tiene otra carta para llevarlo luego)
    for (const card of player.hand) {
      const targetValues = card.rank === 'A' ? [1, 14] : [card.value];
      for (const tv of targetValues) {
        const hasTakeCard = player.hand.some(
          c => c.id !== card.id && (c.value === tv || (c.rank === 'A' && tv === 14))
        );
        if (!hasTakeCard) continue;

        const validSubsets = getValidSubsets(state.board.cards, tv, 16);
        for (const subset of validSubsets) {
          validActions.push({
            type: 'formarPar',
            playerId,
            cardId: card.id,
            boardCardIds: subset
          });
        }
      }
    }

    // Cantar
    const aces = player.hand.filter(c => c.rank === 'A');
    if (aces.length >= 2) {
      for (const ace of aces) {
        validActions.push({
          type: 'cantar',
          playerId,
          cardId: ace.id
        });
      }
    }

    return validActions;
  }
}
