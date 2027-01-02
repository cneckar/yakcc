# Turn-based strategy core: sight, areas, statuses, initiative, capture and victory

Implement the pure logic below in TypeScript. Create `src/index.ts` and export the eight functions from it (you may add other files under `src/`). Use only the standard library. No function may mutate its arguments. All numbers given are integers, and inputs are well formed unless an error is described.

## Common definitions

```ts
type Pos = { x: number; y: number };
type GameMap = string[];          // map[y][x]; "#" is a wall, "." is floor; all rows have equal length
type Team = "red" | "blue";
```

`x` grows to the right and `y` grows downward, both from 0. Where a position "outside the map" is an error, throw a `RangeError`.

## 1. Line of sight

`hasLineOfSight(map: GameMap, from: Pos, to: Pos): boolean`

Picture each cell as a unit square and draw a straight segment from the centre of `from` to the centre of `to`.

- Sight is blocked if the segment passes through the interior of any wall cell other than the `from` and `to` cells. Walls at the endpoints never block.
- When the segment passes exactly through a corner point shared by four cells, moving diagonally from one to the opposite one, merely touching the other two cells at that corner blocks only if **both** of those two are walls. One wall there does not block.
- A cell always sees itself.
- Throws `RangeError` if `from` or `to` is outside the map.

Examples:
- `hasLineOfSight(["...", ".#.", "..."], {x:0,y:1}, {x:2,y:1})` → `false`
- `hasLineOfSight([".#", ".."], {x:0,y:0}, {x:1,y:1})` → `true`
- `hasLineOfSight([".#", "#."], {x:0,y:0}, {x:1,y:1})` → `false`

## 2. Team vision

`visibleTiles(map: GameMap, viewers: { x: number; y: number; sight: number }[]): Pos[]`

A cell is visible if, for at least one viewer, its Manhattan distance (|dx| + |dy|) from the viewer is at most that viewer's `sight` (0 or more) and the viewer has line of sight to it (as in section 1). Wall cells can therefore be visible. Return each visible cell once, ordered by `y`, then by `x`. No viewers gives `[]`. A viewer outside the map throws `RangeError`.

Examples:
- `visibleTiles([".#."], [{x:0,y:0,sight:5}])` → `[{x:0,y:0},{x:1,y:0}]`
- `visibleTiles(["...", "..."], [{x:0,y:0,sight:1}])` → `[{x:0,y:0},{x:1,y:0},{x:0,y:1}]`

## 3. Area of effect

`areaTiles(map: GameMap, origin: Pos, target: Pos, shape: Shape): Pos[]`

```ts
type Shape =
  | { kind: "diamond"; radius: number }
  | { kind: "square"; radius: number }
  | { kind: "line"; length: number };
```

- `diamond`: cells whose Manhattan distance from `target` is at most `radius`.
- `square`: cells where both |dx| and |dy| from `target` are at most `radius`.
- For both, leave out walls and cells outside the map. Line of sight is not considered, and `origin` does not affect the result. Order by `y`, then `x`. The result may be empty.
- `line`: `target` only gives a direction. It must share a row or a column with `origin` and differ from it. Starting one step from `origin` toward `target`, take up to `length` consecutive cells, stopping before the first wall or the map edge. The line may extend past `target` or end short of it. Order from nearest to farthest.
- Throws `RangeError` if `origin` or `target` is outside the map (for any shape), if `radius` is negative, if `length` is less than 1, or if a `line` target is not aligned with, or equals, the origin.

Examples:
- `areaTiles(["...", "...", "..."], {x:0,y:0}, {x:1,y:1}, {kind:"diamond",radius:1})` → `[{x:1,y:0},{x:0,y:1},{x:1,y:1},{x:2,y:1},{x:1,y:2}]`
- `areaTiles(["....#."], {x:0,y:0}, {x:1,y:0}, {kind:"line",length:5})` → `[{x:1,y:0},{x:2,y:0},{x:3,y:0}]`

## 4. Applying a status

`applyStatus(statuses: Status[], incoming: Status): Status[]`

```ts
type Status = { kind: "poison" | "regen" | "stun"; turns: number; power: number }; // turns >= 1, power >= 0
```

A unit holds at most one status of each kind. If `incoming.kind` is not present, append it to the end. If it is present, replace that entry, in the same position, with one whose `turns` is the larger of the two and whose `power` is the larger of the two (each chosen independently).

Examples:
- `applyStatus([], {kind:"stun",turns:1,power:0})` → `[{kind:"stun",turns:1,power:0}]`
- `applyStatus([{kind:"poison",turns:3,power:2}], {kind:"poison",turns:1,power:5})` → `[{kind:"poison",turns:3,power:5}]`

## 5. End of a unit's turn

`endTurnStatuses(unit: { hp: number; maxHp: number; statuses: Status[] }): { hp: number; statuses: Status[]; died: boolean }`

The unit starts with `hp` from 1 to `maxHp`. Resolve statuses one at a time in list order: `poison` subtracts `power` from hp; `regen` adds `power`, never going above `maxHp`; `stun` changes no hp. If hp drops to 0 or below, stop immediately and return `{ hp: 0, statuses: [], died: true }`. Otherwise reduce every status's `turns` by 1, remove those that reach 0, keep the order of the rest, and return `died: false`.

Examples:
- `endTurnStatuses({hp:3,maxHp:10,statuses:[{kind:"regen",turns:2,power:5},{kind:"poison",turns:1,power:6}]})` → `{hp:2,statuses:[{kind:"regen",turns:1,power:5}],died:false}`
- `endTurnStatuses({hp:3,maxHp:10,statuses:[{kind:"poison",turns:1,power:6},{kind:"regen",turns:2,power:5}]})` → `{hp:0,statuses:[],died:true}`

## 6. Initiative

`nextActivation(units: Actor[]): { activeId: string | null; ticks: number; units: Actor[] }`

```ts
type Actor = { id: string; speed: number; charge: number; alive: boolean }; // speed >= 0, charge >= 0
```

- A living unit is ready when its `charge` is 100 or more.
- If no living unit is ready, time advances in ticks. On each tick every living unit adds its `speed` to its charge. Stop after the first tick on which at least one living unit is ready. `ticks` is the number of ticks advanced (0 if someone was ready at the start).
- Among ready units, the one with the highest charge acts; ties go to higher `speed`, then to the one earlier in the array.
- The acting unit's charge is reduced by 100 (any excess is kept).
- Dead units never act and their charge does not change.
- Return all units, in the original order.
- If no living unit is ready and none can ever become ready (no living unit has `speed` above 0, including when there are no living units), return `activeId: null`, `ticks: 0` and the units unchanged.

Examples:
- `nextActivation([{id:"a",speed:30,charge:0,alive:true},{id:"b",speed:45,charge:0,alive:true}])` → `{activeId:"b",ticks:3,units:[{id:"a",speed:30,charge:90,alive:true},{id:"b",speed:45,charge:35,alive:true}]}`
- `nextActivation([{id:"a",speed:10,charge:120,alive:true}])` → `{activeId:"a",ticks:0,units:[{id:"a",speed:10,charge:20,alive:true}]}`

## 7. Capture points

`updateCapture(point: CapturePoint, occupants: Team[], required: number): { point: CapturePoint; captured: boolean }`

```ts
type CapturePoint = { owner: Team | null; capturer: Team | null; progress: number };
```

Called once per round; `occupants` has one entry per unit standing on the point.

- Both teams present: the point is contested and nothing changes.
- Nobody present, or only units of the current owner: `capturer` becomes `null` and `progress` 0. The owner is kept.
- Only units of one team that is not the owner: if that team is already the `capturer`, add the number of its units to `progress`; otherwise it becomes the `capturer` and `progress` is set to the number of its units.
- If `progress` then reaches `required` or more, that team becomes `owner`, `capturer` becomes `null`, `progress` becomes 0 and `captured` is `true`. In all other cases `captured` is `false`.
- Throws `RangeError` if `required` is less than 1.

Examples:
- `updateCapture({owner:null,capturer:null,progress:0}, ["red"], 3)` → `{point:{owner:null,capturer:"red",progress:1},captured:false}`
- `updateCapture({owner:"blue",capturer:"red",progress:2}, ["red","red"], 3)` → `{point:{owner:"red",capturer:null,progress:0},captured:true}`

## 8. Victory

`gameOutcome(state: GameState): Outcome`

```ts
type GameState = {
  units: { team: Team; alive: boolean; commander: boolean }[];
  points: { owner: Team | null }[];
  turn: number;
  turnLimit: number;
};
type Outcome =
  | { status: "ongoing" }
  | { status: "draw" }
  | { status: "won"; winner: Team; reason: "elimination" | "commander" | "domination" | "points" | "units" };
```

Apply the first rule that decides the game:

1. Elimination: a team with no living units loses. If both have none, it is a draw.
2. Commander: a team that has at least one commander in `units` but no living commander loses. If both do, it is a draw. A team that never had a commander cannot lose this way.
3. Domination: if there is at least one point and one team owns every point, that team wins.
4. Turn limit: if `turn >= turnLimit`, the team owning more points wins (`"points"`); if equal, the team with more living units wins (`"units"`); if still equal, it is a draw.
5. Otherwise the game is ongoing.

Examples:
- `gameOutcome({units:[{team:"red",alive:true,commander:false},{team:"blue",alive:false,commander:false}],points:[],turn:1,turnLimit:10})` → `{status:"won",winner:"red",reason:"elimination"}`
- `gameOutcome({units:[{team:"red",alive:true,commander:false},{team:"blue",alive:true,commander:false}],points:[],turn:10,turnLimit:10})` → `{status:"draw"}`
