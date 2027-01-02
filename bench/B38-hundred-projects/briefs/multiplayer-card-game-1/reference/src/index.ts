export type Suit = "C" | "D" | "H" | "S";
export type Card = string;
export interface GameState {
  players: string[];
  hands: Record<string, Card[]>;
  drawPile: Card[];
  discardPile: Card[];
  activeSuit: Suit;
  turn: number;
  direction: 1 | -1;
  pendingDraw: number;
  winner: string | null;
  version: number;
}
export type Move =
  | { type: "play"; card: Card; suit?: Suit; version: number }
  | { type: "draw"; version: number };
export type MoveError =
  | "game-over" | "unknown-player" | "stale-version" | "not-your-turn"
  | "card-not-in-hand" | "illegal-card" | "suit-required" | "suit-not-allowed";
export interface PlayerView {
  you: string | null;
  players: { id: string; cardCount: number }[];
  hand: Card[];
  playable: Card[];
  topCard: Card;
  drawCount: number;
  turnPlayerId: string | null;
  activeSuit: Suit;
  direction: 1 | -1;
  pendingDraw: number;
  winner: string | null;
  version: number;
}

const rank = (c: Card) => c.slice(0, -1);
const suitOf = (c: Card) => c.slice(-1) as Suit;

export function createDeck(): Card[] {
  const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  return ["C", "D", "H", "S"].flatMap((s) => ranks.map((r) => r + s));
}

export function shuffle(cards: Card[], random: () => number): Card[] {
  const out = [...cards];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function deal(deck: Card[], playerCount: number, handSize: number) {
  if (!Number.isInteger(playerCount) || playerCount < 2 || playerCount > 6) throw new RangeError("playerCount");
  if (!Number.isInteger(handSize) || handSize < 1) throw new RangeError("handSize");
  const dealt = playerCount * handSize;
  if (deck.length < dealt) throw new RangeError("deck too small");
  const hands: Card[][] = Array.from({ length: playerCount }, () => []);
  for (let i = 0; i < dealt; i++) hands[i % playerCount].push(deck[i]);
  const drawPile = deck.slice(dealt);
  const start = drawPile.findIndex((c) => rank(c) !== "8");
  if (start < 0) throw new RangeError("no starter");
  const discardPile = drawPile.splice(start, 1);
  return { hands, drawPile, discardPile };
}

export function canPlay(card: Card, topCard: Card, activeSuit: Suit, pendingDraw: number): boolean {
  if (pendingDraw > 0) return rank(card) === "2";
  return rank(card) === "8" || suitOf(card) === activeSuit || rank(card) === rank(topCard);
}

export function applyMove(
  state: GameState, playerId: string, move: Move,
): { ok: true; state: GameState } | { ok: false; error: MoveError } {
  const fail = (error: MoveError) => ({ ok: false as const, error });
  if (state.winner !== null) return fail("game-over");
  if (!state.players.includes(playerId)) return fail("unknown-player");
  if (move.version !== state.version) return fail("stale-version");
  if (state.players[state.turn] !== playerId) return fail("not-your-turn");
  const next = structuredClone(state);
  next.version++;
  const hand = next.hands[playerId];
  const advance = (steps: number) => {
    const n = next.players.length;
    next.turn = (((next.turn + steps * next.direction) % n) + n) % n;
  };
  if (move.type === "draw") {
    for (let left = next.pendingDraw || 1; left > 0; left--) {
      if (next.drawPile.length === 0) next.drawPile = next.discardPile.splice(0, next.discardPile.length - 1);
      const card = next.drawPile.shift();
      if (card === undefined) break;
      hand.push(card);
    }
    next.pendingDraw = 0;
    advance(1);
    return { ok: true, state: next };
  }
  const { card, suit } = move;
  const at = hand.indexOf(card);
  if (at < 0) return fail("card-not-in-hand");
  if (!canPlay(card, state.discardPile.at(-1)!, state.activeSuit, state.pendingDraw)) return fail("illegal-card");
  const eight = rank(card) === "8";
  if (eight && suit === undefined) return fail("suit-required");
  if (!eight && suit !== undefined) return fail("suit-not-allowed");
  hand.splice(at, 1);
  next.discardPile.push(card);
  next.activeSuit = suit ?? suitOf(card);
  let steps = 1;
  if (rank(card) === "2") next.pendingDraw += 2;
  if (rank(card) === "J") steps = 2;
  if (rank(card) === "Q") {
    next.direction = next.direction === 1 ? -1 : 1;
    if (next.players.length === 2) steps = 2;
  }
  if (hand.length === 0) next.winner = playerId;
  else advance(steps);
  return { ok: true, state: next };
}

export function scoreRound(state: GameState): Record<string, number> {
  const { winner } = state;
  if (winner === null) throw new Error("round not finished");
  const value = (c: Card) => {
    const r = rank(c);
    if (r === "8") return 50;
    if (r === "J" || r === "Q" || r === "K") return 10;
    return r === "A" ? 1 : Number(r);
  };
  const total = state.players
    .filter((p) => p !== winner)
    .flatMap((p) => state.hands[p])
    .reduce((sum, c) => sum + value(c), 0);
  return Object.fromEntries(state.players.map((p) => [p, p === winner ? total : 0]));
}

export function viewFor(state: GameState, playerId: string): PlayerView {
  const you = state.players.includes(playerId) ? playerId : null;
  const hand = you === null ? [] : [...state.hands[you]];
  const topCard = state.discardPile.at(-1)!;
  const turnPlayerId = state.winner === null ? state.players[state.turn] : null;
  return {
    you,
    players: state.players.map((id) => ({ id, cardCount: state.hands[id].length })),
    hand,
    playable: you !== null && you === turnPlayerId
      ? hand.filter((c) => canPlay(c, topCard, state.activeSuit, state.pendingDraw))
      : [],
    topCard,
    drawCount: state.drawPile.length,
    turnPlayerId,
    activeSuit: state.activeSuit,
    direction: state.direction,
    pendingDraw: state.pendingDraw,
    winner: state.winner,
    version: state.version,
  };
}
