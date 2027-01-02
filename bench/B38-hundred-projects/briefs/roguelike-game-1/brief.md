# Roguelike core: dungeon layout, sight, pathfinding, combat, inventory and turns

Create `src/index.ts` (TypeScript), exporting the functions below. You may add other files under `src/`. Use only the language's standard library. All functions are pure: they never modify their arguments, and they use no clock or randomness of their own.

## Shared types

```
Point = { x: number; y: number }
Room  = { x: number; y: number; w: number; h: number }
```

A **map** is a `string[]`: one string per row, all the same length, made of `#` (wall) and `.` (floor). The tile at `{x, y}` is character `x` of row `y`; `y` grows downwards. A room covers columns `x` to `x+w-1` and rows `y` to `y+h-1`. All coordinates and room sizes are integers.

A room **fits** a `width` × `height` map when `w >= 1`, `h >= 1` and it lies entirely inside the outer one-tile border: `x >= 1`, `y >= 1`, `x+w <= width-1`, `y+h <= height-1`.

## 1. `placeRooms(width, height, candidates: Room[], maxRooms): Room[]`

Goes through `candidates` in order and returns the accepted ones, in that order. A candidate is skipped if it does not fit the map, or if it overlaps or touches an already accepted room. Two rooms are acceptable only if at least one full column or at least one full row of tiles separates them; rooms that are edge-adjacent or only corner-adjacent count as touching. Skipped rooms do not affect later ones. Once `maxRooms` rooms have been accepted, the rest are ignored.

Throws `RangeError` if `width` or `height` is not an integer of at least 3, or if `maxRooms` is not a non-negative integer.

Examples:
- `placeRooms(12, 8, [{x:1,y:1,w:3,h:3}, {x:4,y:1,w:2,h:2}, {x:5,y:1,w:2,h:2}], 5)` → `[{x:1,y:1,w:3,h:3}, {x:5,y:1,w:2,h:2}]` (the second touches the first)
- `placeRooms(12, 8, [{x:0,y:1,w:2,h:2}, {x:1,y:1,w:2,h:2}, {x:6,y:1,w:2,h:2}], 1)` → `[{x:1,y:1,w:2,h:2}]`

## 2. `carveMap(width, height, rooms: Room[]): string[]`

Returns a map that starts as all walls. Every tile of every room becomes floor. Then each room after the first is joined to the room before it in the list by an L-shaped corridor of floor tiles between their centres: first horizontally, along the row of the **earlier** room's centre, until reaching the column of the later room's centre; then vertically along that column to the later centre. The centre of a room is `(x + floor((w-1)/2), y + floor((h-1)/2))`.

Throws `RangeError` if any room does not fit the map. Overlapping rooms are allowed here. `width` and `height` are always integers of at least 3.

Examples:
- `carveMap(7, 5, [{x:1,y:1,w:2,h:1}, {x:4,y:3,w:2,h:1}])` → `["#######", "#....##", "####.##", "####..#", "#######"]`
- `carveMap(5, 4, [])` → `["#####", "#####", "#####", "#####"]`

## 3. `findPath(map, start: Point, goal: Point): Point[] | null`

Returns a shortest path from `start` to `goal` over floor tiles, moving only up, right, down or left. The path includes both ends; if `start` equals `goal` (on floor) it is `[start]`. Returns `null` if either point is outside the map or on a wall, or if no path exists.

When several shortest paths exist, compare their moves from the beginning; at the first move where they differ, the path whose move comes first in the order **up, right, down, left** wins.

Examples:
- `findPath(["...", "...", "..."], {x:0,y:0}, {x:1,y:1})` → `[{x:0,y:0}, {x:1,y:0}, {x:1,y:1}]`
- `findPath([".#."], {x:0,y:0}, {x:2,y:0})` → `null`

## 4. `visibleTiles(map, origin: Point, radius): Point[]`

Returns every map tile (floor or wall) visible from `origin`, sorted by `y`, then by `x`. A tile is visible when both:

1. `dx² + dy² <= radius²`, where `(dx, dy)` is the tile minus the origin; and
2. no wall lies on the sight line strictly between the origin and the tile. Let `n = max(|dx|, |dy|)`. The in-between tiles of the sight line are, for each integer `i` from 1 to `n-1`, the origin offset by `(i*dx/n, i*dy/n)`, each component rounded to the nearest integer, with exact halves rounded away from zero.

The target tile itself may be a wall. The origin is always visible. Only the tiles named above are checked (a sight line may pass diagonally between two walls).

Throws `RangeError` if `radius` is not a non-negative integer, or if `origin` is outside the map.

Examples:
- `visibleTiles(["..#.."], {x:0,y:0}, 4)` → `[{x:0,y:0}, {x:1,y:0}, {x:2,y:0}]`
- `visibleTiles(["...", "...", "..."], {x:1,y:1}, 1)` → `[{x:1,y:0}, {x:0,y:1}, {x:1,y:1}, {x:2,y:1}, {x:1,y:2}]`

## 5. `resolveAttack(attacker: {attack}, defender: {hp, defense}, roll): {damage, hp, killed, critical}`

`roll` is a number in `[0, 1)` deciding the outcome:
- `roll < 0.1`: a miss, `damage` is 0;
- `roll >= 0.9`: a critical hit, `damage = max(1, attack*2 - defense)`;
- otherwise: `damage = max(1, attack - defense)`.

The returned `hp` is the defender's hp minus the damage, never below 0. `killed` is true when that is 0. `critical` is true only for a critical hit.

Throws `RangeError` if `roll` is not in `[0, 1)`. Throws `Error` if the defender's `hp` is already 0 or less.

Examples:
- `resolveAttack({attack:5}, {hp:10, defense:2}, 0.5)` → `{damage:3, hp:7, killed:false, critical:false}`
- `resolveAttack({attack:5}, {hp:6, defense:2}, 0.95)` → `{damage:8, hp:0, killed:true, critical:true}`

## 6. `addItem(inventory: Stack[], item: Stack, capacity, maxStack): {inventory: Stack[], leftover: number}`

`Stack = { id: string; quantity: number }`. The inventory is a list of slots, each holding one stack. The item's quantity first tops up existing stacks with the same `id`, in list order, up to `maxStack` each. What remains goes into new stacks of at most `maxStack`, appended at the end, while the inventory has fewer than `capacity` slots. `leftover` is the quantity that did not fit (0 if all did). Existing stacks keep their positions. The given inventory is already valid for `capacity` and `maxStack`.

Throws `RangeError` if `item.quantity` or `maxStack` is not a positive integer, or `capacity` is not a non-negative integer.

Examples:
- `addItem([{id:"potion",quantity:4}], {id:"potion",quantity:8}, 3, 5)` → `{inventory:[{id:"potion",quantity:5}, {id:"potion",quantity:5}, {id:"potion",quantity:2}], leftover:0}`
- `addItem([{id:"key",quantity:1}], {id:"gem",quantity:3}, 1, 10)` → `{inventory:[{id:"key",quantity:1}], leftover:3}`

## 7. `takeTurn(state: GameState, action: Action, rolls: number[]): GameState`

```
Actor     = { x, y, hp, attack, defense }          // all numbers
Monster   = Actor & { id: string }
GameState = { map: string[]; player: Actor; monsters: Monster[]; turn: number; status: "playing" | "dead" }
Action    = { type: "wait" } | { type: "move"; dir: "up" | "right" | "down" | "left" }
```

Returns the state after one player action.

- **Permadeath:** if `status` is `"dead"`, the result equals the input state, whatever the action.
- A move into a wall or off the map does nothing at all: the result equals the input, no turn passes and monsters do not act.
- A move into a monster's tile attacks that monster; the player stays put. A killed monster is removed from the list; a survivor keeps its reduced hp.
- Any other move puts the player on the target tile. `wait` changes nothing by itself.
- Then each remaining monster that is orthogonally adjacent to the player (one step up, right, down or left; not diagonal) attacks the player, one at a time in list order. Monsters never move. If the player's hp reaches 0, `status` becomes `"dead"` and no further monsters attack.
- `turn` increases by 1, including on the turn the player dies.

Every attack follows the rules of `resolveAttack` (misses and criticals included). Each attack uses the next unused value of `rolls`, starting with the first; unused values are ignored. Throws `RangeError` if an attack needs a roll and none is left, or the roll is not in `[0, 1)`. In the input state, monsters, and the player while `"playing"`, have hp above 0.

Examples, with `S = { map:["....."], player:{x:1,y:0,hp:10,attack:4,defense:1}, monsters:[{id:"rat",x:3,y:0,hp:3,attack:3,defense:0}], turn:0, status:"playing" }`:
- `takeTurn(S, {type:"move",dir:"right"}, [0.5])` → `S` with the player at `x:2` with `hp:8`, and `turn:1` (the rat attacked after the move)
- `takeTurn(S, {type:"move",dir:"up"}, [])` → a state equal to `S`
