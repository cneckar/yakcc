# Core rules engine for a grid-based tactics game

Create `src/index.ts` (TypeScript; you may add other files under `src/`). Use only the standard library. Everything is pure logic: no function may modify its arguments, and there is no randomness, clock, I/O or UI. Export the six functions below (and, if you like, the types). Inputs are well-formed except where an error is described; "throws" means throws an `Error` (any message).

## Shared definitions

```ts
type Pos = { x: number; y: number };            // x = column, y = row, both from 0; y grows downwards
type Unit = {
  id: string; owner: string; x: number; y: number;
  hp: number; maxHp: number; attack: number; defense: number;
  move: number; minRange: number; maxRange: number;
  moved: boolean; acted: boolean;
};
type State = { map: string[]; units: Unit[]; turnOrder: string[]; current: string; turn: number };
type Action =
  | { type: "move"; unitId: string; to: Pos }
  | { type: "attack"; unitId: string; targetId: string }
  | { type: "endTurn" };
```

A map is an array of equal-length strings, one per row; `map[y][x]` is a tile:

| char | terrain | movement cost to enter | defense bonus |
|---|---|---|---|
| `.` | plain | 1 | 0 |
| `F` | forest | 2 | 1 |
| `M` | mountain | 3 | 2 |
| `~` | water | impassable | 0 |

At most one unit stands on a tile, and every unit in a list is alive (`hp >= 1`). Units with the same `owner` are allies; all others are enemies. Distance is Manhattan distance (`|dx| + |dy|`). "Id order" means ascending order by ordinary JavaScript string comparison.

In the examples, `U(id, owner, x, y, extra)` is shorthand (not something to export) for a unit with `hp: 10, maxHp: 10, attack: 5, defense: 2, move: 3, minRange: 1, maxRange: 1, moved: false, acted: false`, with the fields in `extra` overriding these.

## 1. `reachableTiles(map: string[], units: Unit[], unitId: string): { x: number; y: number; cost: number }[]`

Every tile where the unit could end a move, with the cheapest cost of getting there, sorted by `y`, then `x`.

- Movement is in orthogonal steps. The cost of a path is the sum of the entry costs of the tiles entered (the starting tile costs nothing) and may not exceed `move`.
- The unit cannot leave the map, enter water, or enter a tile holding an enemy.
- It may pass through allies but cannot end on one.
- Zone of control: a tile orthogonally adjacent to any enemy may be entered, but the move cannot continue from it (even if an ally stands there). This does not apply to the starting tile: a unit that begins next to an enemy may leave it freely, subject to the same rule for every tile it then enters.
- The starting tile is always included, with cost 0.
- The function ignores `moved` and `acted`. It throws if no unit has id `unitId`.

Examples:
- `reachableTiles(["..F."], [U("a","p1",0,0)], "a")` → `[{x:0,y:0,cost:0},{x:1,y:0,cost:1},{x:2,y:0,cost:3}]`
- `reachableTiles(["....", "...."], [U("a","p1",0,0), U("e","p2",2,0)], "a")` → `[{x:0,y:0,cost:0},{x:1,y:0,cost:1},{x:0,y:1,cost:1},{x:1,y:1,cost:2},{x:2,y:1,cost:3}]`

## 2. `findPath(map: string[], units: Unit[], unitId: string, target: Pos): Pos[] | null`

The path the unit takes to `target`, as a list of `{x, y}` from the starting tile to the target, both included. Movement rules are those of `reachableTiles`.

- Returns `null` if `target` is not one of the reachable tiles. If `target` is the starting tile, returns just that one position.
- The path has the minimum cost. Among several minimum-cost legal paths, compare them step by step from the start and, at the first step where they differ, prefer the direction that comes first in: up (y−1), right (x+1), down (y+1), left (x−1).
- Throws if no unit has id `unitId`.

Examples:
- `findPath(["..", ".."], [U("a","p1",0,0)], "a", {x:1,y:1})` → `[{x:0,y:0},{x:1,y:0},{x:1,y:1}]` (right before down)
- `findPath([".~."], [U("a","p1",0,0)], "a", {x:2,y:0})` → `null`

## 3. `attackableTargets(units: Unit[], attackerId: string, from?: Pos): string[]`

Ids of the enemies whose distance from the attacker is between `minRange` and `maxRange` inclusive. If `from` is given, measure from there instead of the attacker's position. Sort by current `hp` ascending, then id order. Terrain and intervening units do not block attacks, and `moved`/`acted` are ignored. Throws if no unit has id `attackerId`.

Examples, with `units = [U("a","p1",0,0), U("c","p2",1,0), U("b","p2",0,1,{hp:4}), U("d","p2",2,0)]`:
- `attackableTargets(units, "a")` → `["b","c"]`
- `attackableTargets(units, "a", {x:2,y:1})` → `["d"]`

## 4. `resolveCombat(map: string[], attacker: Unit, defender: Unit): { attackerHp: number; defenderHp: number; damageDealt: number; damageTaken: number }`

One attack and the possible counter-attack, using the units' own positions.

- A strike does `max(1, floor(striker.attack * striker.hp / striker.maxHp) - (target.defense + bonus))` damage, where `bonus` is the defense bonus of the terrain the target stands on. HP never drops below 0.
- The attacker strikes first. The defender counter-attacks only if it still has HP above 0 and the distance between them is within the defender's own `minRange`..`maxRange`. The counter-attack uses the defender's reduced HP.
- `damageDealt` is the HP the defender actually lost and `damageTaken` the HP the attacker actually lost (so overkill is not counted; `damageTaken` is 0 with no counter-attack).
- Throws if the two have the same owner, or the distance is outside the attacker's range.

Examples:
- `resolveCombat([".."], U("a","p1",0,0,{attack:8}), U("d","p2",1,0))` → `{attackerHp:9, defenderHp:4, damageDealt:6, damageTaken:1}` (the counter is `floor(5*4/10) - 2 = 0`, raised to 1)
- `resolveCombat([".F"], U("a","p1",0,0,{attack:8}), U("d","p2",1,0,{hp:3}))` → `{attackerHp:10, defenderHp:0, damageDealt:3, damageTaken:0}`

## 5. `applyAction(state: State, action: Action): State`

Returns the new state after an action by the player `state.current`. Anything not mentioned is unchanged, including the relative order of `units`. Illegal actions throw.

- `move`: the unit must exist, belong to `current`, and have both `moved` and `acted` false; `to` must be one of its reachable tiles (the starting tile is allowed). The unit is placed at `to` and gets `moved: true`.
- `attack`: the unit must exist, belong to `current` and have `acted` false (it may have moved); the target must exist, be an enemy and be in range. Combat is resolved as in `resolveCombat`. Both HPs are updated, units at 0 HP are removed, and the attacker (if it survives) gets `acted: true`. The counter-attack does not change the defender's flags.
- `endTurn`: `current` becomes the next player after it in `turnOrder`, wrapping around, who has at least one unit (if no other player has any, it stays the same). `turn` increases by 1 if this wrapped past the end of `turnOrder` (including coming back to the same player). All units of the new current player get `moved: false` and `acted: false`.

Examples, with `s = {map:["..."], units:[U("a","p1",0,0), U("e","p2",2,0)], turnOrder:["p1","p2"], current:"p1", turn:1}`:
- `applyAction(s, {type:"move", unitId:"a", to:{x:1,y:0}})` → `s` with unit `a` at `x:1` and `moved:true`
- `applyAction(s, {type:"endTurn"})` → `s` with `current:"p2"` (`turn` stays 1)

## 6. `chooseAiAction(state: State): Action`

The computer opponent: returns the single next action for `state.current`. It is meant to be called repeatedly, applying each result, until it returns `endTurn`.

**Step 1: attacks.** Consider every unit of the current player with `acted` false; every position it can attack from (its current tile if `moved` is true, otherwise any of its reachable tiles); and every target in range from that position. Score each option by resolving the combat with the attacker at that position: `damageDealt - damageTaken`, plus 100 if the defender dies. Discard options with a negative score. If any remain, take the highest score; break ties by attacker id order, then lower movement cost to the position (the current tile costs 0), then lower `y`, then lower `x`, then target id order. If the chosen position is the unit's current tile, return the `attack`; otherwise return the `move` to that position.

**Step 2: advance.** Otherwise, go through the current player's units with `moved` and `acted` both false, in id order. For each, find the reachable tile with the smallest distance to the nearest enemy (distance as defined above, ignoring terrain and obstacles); break ties by lower movement cost, then lower `y`, then lower `x`. Return a `move` there for the first unit for which that distance is strictly smaller than from its current tile.

**Step 3.** Otherwise return `{type:"endTurn"}`.

Examples, with `turnOrder:["p1","p2"], current:"p1", turn:1`:
- `map:["...."]`, `units:[U("a","p1",0,0), U("e","p2",3,0)]` → `{type:"move", unitId:"a", to:{x:2,y:0}}`
- `map:["..."]`, `units:[U("a","p1",0,0), U("e","p2",1,0)]` → `{type:"attack", unitId:"a", targetId:"e"}`
