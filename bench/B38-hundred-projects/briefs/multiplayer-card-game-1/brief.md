# Crazy Eights: server-side game rules

Write the rules core that a game server would use to run an online card game of the Crazy Eights family and decide what each player is allowed to see.

Create `src/index.ts` (you may add other files under `src/`, importing them with their `.ts` extension). Use TypeScript and only the standard library. The code is run directly by Node's built-in type stripping, so avoid syntax that needs compiling (`enum`, `namespace`, constructor parameter properties) and use `import type` for type-only imports.

Everything is pure: no network, files, clock or built-in randomness. **No function may modify any of its arguments.** You may assume that arguments are well-formed values of the types below, except where an error is described.

## Types

- `Suit` is `"C" | "D" | "H" | "S"`.
- `Card` is a string: a rank (`A`, `2` to `10`, `J`, `Q`, `K`) followed by a suit, e.g. `"AC"`, `"10H"`, `"8S"`. All cards in a game are distinct.
- `GameState` is an object with exactly these fields:
  - `players: string[]`: 2 to 6 distinct player ids in seating order
  - `hands: Record<string, Card[]>`: one hand per player id
  - `drawPile: Card[]`: the **first** element is the top
  - `discardPile: Card[]`: never empty; the **last** element is the top
  - `activeSuit: Suit`: the suit that currently has to be followed
  - `turn: number`: index into `players` of whose turn it is
  - `direction: 1 | -1`
  - `pendingDraw: number`: penalty cards waiting to be drawn (0 if none)
  - `winner: string | null`
  - `version: number`: increases by 1 with every accepted move
- `Move` is `{ type: "play"; card: Card; suit?: Suit; version: number }` or `{ type: "draw"; version: number }`.

Export these types along with the functions below.

## 1. `createDeck(): Card[]`

Returns the 52 cards as a new array on every call, ordered by suit `C`, `D`, `H`, `S`, and within each suit `A, 2, 3, ..., 10, J, Q, K`.

- `createDeck().slice(0, 3)` → `["AC", "2C", "3C"]`
- `createDeck().slice(12, 14)` → `["KC", "AD"]`

## 2. `shuffle(cards: Card[], random: () => number): Card[]`

Returns a new, shuffled array. `random` returns numbers in `[0, 1)`. The procedure is fixed so that a game can be replayed: start with a copy of the cards; for each position `i`, going from the last index down to 1, call `random()` once, let `j = Math.floor(value * (i + 1))`, and swap the cards at positions `i` and `j`. So `random` is called exactly `length - 1` times, and not at all for 0 or 1 cards.

- `shuffle(["AC","2C","3C","4C"], () => 0)` → `["2C","3C","4C","AC"]`
- `shuffle(["AC","2C","3C","4C"], () => 0.5)` → `["AC","4C","2C","3C"]`

## 3. `deal(deck: Card[], playerCount: number, handSize: number): { hands: Card[][]; drawPile: Card[]; discardPile: Card[] }`

Deals from the front of `deck`, one card at a time in rotation: the first card to hand 0, the next to hand 1, and so on, until every hand has `handSize` cards. Then the starting discard is chosen: the first remaining card that is **not an eight** becomes the only card of `discardPile`. All other remaining cards, including any eights that were passed over, form `drawPile` in their original order.

Throws a `RangeError` if `playerCount` is not an integer from 2 to 6, if `handSize` is not an integer of at least 1, if the deck has too few cards to fill the hands, or if no non-eight card remains for the discard.

- `deal(["AC","2C","3C","4C","5C","6C"], 2, 2)` → `{ hands: [["AC","3C"],["2C","4C"]], discardPile: ["5C"], drawPile: ["6C"] }`
- `deal(["AC","2C","8D","9C","3H"], 2, 1)` → `{ hands: [["AC"],["2C"]], discardPile: ["9C"], drawPile: ["8D","3H"] }`

## 4. `canPlay(card: Card, topCard: Card, activeSuit: Suit, pendingDraw: number): boolean`

- If `pendingDraw` is greater than 0, only a card of rank `2` (any suit) may be played.
- Otherwise an eight may always be played, and any other card may be played if its suit equals `activeSuit` or its rank equals the rank of `topCard`. The suit of `topCard` itself does not matter (after an eight, `activeSuit` may differ from it).

Examples:

- `canPlay("5H", "5C", "C", 0)` → `true`
- `canPlay("3C", "8C", "H", 0)` → `false`
- `canPlay("8D", "2S", "S", 2)` → `false`

## 5. `applyMove(state: GameState, playerId: string, move: Move): { ok: true; state: GameState } | { ok: false; error: MoveError }`

Validates a move and, if it is accepted, returns the new state. It never throws for a rejected move. `MoveError` is a string. When several problems apply, report the first in this list:

1. `"game-over"`: `winner` is not null
2. `"unknown-player"`: `playerId` is not in `players`
3. `"stale-version"`: `move.version` differs from `state.version`
4. `"not-your-turn"`
5. `"card-not-in-hand"` (play only)
6. `"illegal-card"` (play only): `canPlay` is false for the current top card, active suit and pending draw
7. `"suit-required"`: an eight was played without `suit`
8. `"suit-not-allowed"`: a card other than an eight was played with `suit`

Every accepted move increases `version` by 1.

**Playing a card.** The card is removed from the hand (the others keep their order) and put on top of the discard pile. `activeSuit` becomes `move.suit` for an eight, otherwise the card's suit. Then the card takes effect:

- `2`: `pendingDraw` increases by 2 (twos stack), and the turn moves one seat.
- `Q`: `direction` is reversed, and the turn then moves one seat in the new direction. With exactly two players, the same player instead takes another turn (`direction` is still reversed).
- `J`: the next player is skipped (the turn moves two seats, so with two players the same player goes again).
- anything else: the turn moves one seat in `direction`.

Seats wrap around in both directions. If the play empties the hand, `winner` becomes that player and `turn` stays unchanged; the card's effect on `direction`, `pendingDraw` and `activeSuit` still applies.

**Drawing.** A player may draw even when holding a playable card. They draw `pendingDraw` cards if it is greater than 0, otherwise 1 card. Cards are taken one at a time from the top of the draw pile and added to the end of the hand. Whenever a card is needed and the draw pile is empty, all discards except the top one become the new draw pile, oldest discard on top (no shuffling), leaving only the top card in the discard pile. If there is still nothing to draw, drawing simply stops; the move is still accepted. Afterwards `pendingDraw` is 0 and the turn moves one seat in `direction`. `activeSuit` does not change.

Examples, starting from this state `s`:

```
{ players: ["a","b","c"], hands: { a: ["QH","8C"], b: ["4D"], c: ["9S"] },
  drawPile: ["KD","6S"], discardPile: ["5H"], activeSuit: "H",
  turn: 0, direction: 1, pendingDraw: 0, winner: null, version: 7 }
```

- `applyMove(s, "a", { type: "play", card: "QH", version: 7 })` → `ok: true` with `s` changed as follows: `hands.a` is `["8C"]`, `discardPile` is `["5H","QH"]`, `turn` is `2`, `direction` is `-1`, `version` is `8`.
- `applyMove(s, "a", { type: "draw", version: 7 })` → `ok: true` with `hands.a` `["QH","8C","KD"]`, `drawPile` `["6S"]`, `turn` `1`, `version` `8`.
- `applyMove(s, "b", { type: "draw", version: 7 })` → `{ ok: false, error: "not-your-turn" }`

## 6. `scoreRound(state: GameState): Record<string, number>`

Scores a finished round. Returns an entry for every player: the winner gets the total value of all cards left in the other players' hands, everyone else gets 0. An eight is worth 50; `10`, `J`, `Q`, `K` are worth 10; an ace is worth 1; other cards are worth their number. Throws an `Error` if `winner` is null.

- winner `"a"`, hands `{ a: [], b: ["8C","KD"], c: ["AS","7H"] }` → `{ a: 68, b: 0, c: 0 }`
- winner `"b"`, hands `{ a: ["10C","2D"], b: [] }` → `{ a: 0, b: 12 }`

## 7. `viewFor(state: GameState, playerId: string): PlayerView`

Builds what the server sends to one client. It must not reveal other players' cards or the order of the draw pile. The result has exactly these fields:

- `you`: `playerId` if it is in `players`, otherwise `null` (a spectator)
- `players`: `{ id: string; cardCount: number }[]` in seating order
- `hand`: a copy of the viewer's own cards in their current order; `[]` for a spectator
- `playable`: the cards of `hand`, in hand order, that `canPlay` allows right now; `[]` if it is not the viewer's turn or the game is over
- `topCard`: the top of the discard pile
- `drawCount`: number of cards in the draw pile
- `turnPlayerId`: id of the player whose turn it is, or `null` if the game is over
- `activeSuit`, `direction`, `pendingDraw`, `winner`, `version`: as in the state

Examples, using `s` from section 5:

- `viewFor(s, "a")` → `{ you: "a", players: [{id:"a",cardCount:2},{id:"b",cardCount:1},{id:"c",cardCount:1}], hand: ["QH","8C"], playable: ["QH","8C"], topCard: "5H", drawCount: 2, turnPlayerId: "a", activeSuit: "H", direction: 1, pendingDraw: 0, winner: null, version: 7 }`
- `viewFor(s, "zed")` → the same, except `you: null`, `hand: []`, `playable: []`.
