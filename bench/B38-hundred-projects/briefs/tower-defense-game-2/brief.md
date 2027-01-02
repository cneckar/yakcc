# Tower defense core: placement, coverage, spawning, effects, splash and wave payout

Implement the logic below in TypeScript in `src/index.ts`, exporting the six functions. Use only the standard library. All functions are pure: they take values, return values and never modify their arguments.

"Throws" means throwing a `RangeError`. Only the invalid inputs listed for each function need to be handled. A `Point` is `{ x: number; y: number }`, and distance is ordinary straight-line (Euclidean) distance. Non-integer numeric results are compared with a tolerance of 0.000001.

## 1. `checkPlacement(grid: string[], x: number, y: number, size: number): "ok" | "out-of-bounds" | "occupied" | "blocks-path"`

Decides whether a square tower may be built on a maze-style map. `grid[row][column]` is one cell: `.` is empty ground, `#` is a wall or existing tower, `S` is a spawn and `E` is an exit. There may be several spawns and exits. The tower covers `size` × `size` cells, and `(x, y)` is its top-left cell (`x` is the column, `y` is the row).

Checks apply in this order, and the first that matches is returned:

1. `"out-of-bounds"`: any covered cell lies outside the grid.
2. `"occupied"`: any covered cell is not `.` (towers cannot cover walls, spawns or exits).
3. `"blocks-path"`: with the tower's cells treated as `#`, at least one spawn cannot reach any exit. Movement is up, down, left and right only (no diagonals), through any cell that is not `#`. Each spawn only needs to reach one exit. This also applies if a spawn was already cut off before placing.
4. `"ok"` otherwise.

Throws if: `size` is not a positive integer; `x` or `y` is not an integer; the grid has no rows, has rows of different lengths, contains any other character, or has no `S` or no `E`.

Examples:
- `checkPlacement(["S..", "...", "..E"], 1, 1, 1)` → `"ok"`
- `checkPlacement(["S.E"], 1, 0, 1)` → `"blocks-path"`

## 2. `pathCoverage(path: Point[], center: Point, range: number): number`

Returns the total length of the enemy path that lies within a tower's range. The path is a chain of straight segments joining consecutive points. A part of a segment counts if its distance from `center` is at most `range`; partially covered segments count only their covered part. Each segment is measured on its own, so a path that goes over the same ground twice counts it twice. A path with fewer than two points, and a zero-length segment, contribute 0.

Throws if `range` is negative or not finite.

Examples:
- `pathCoverage([{x:0,y:0},{x:10,y:0}], {x:5,y:0}, 2)` → `4`
- `pathCoverage([{x:0,y:3},{x:10,y:3}], {x:0,y:0}, 5)` → `4`

## 3. `spawnSchedule(groups: { enemy: string; count: number; start: number; interval: number }[]): { time: number; enemy: string }[]`

Expands a wave definition into a list of individual spawns. Times are whole milliseconds. A group spawns `count` enemies at `start`, `start + interval`, `start + 2 * interval`, and so on. The result holds all spawns sorted by time. Spawns at the same time are ordered by the position of their group in the input (so spawns of one group stay together, for example when `interval` is 0). A group with `count` 0 produces nothing.

Throws if any group has a `count` that is not a non-negative integer, or a negative `start` or `interval`.

Examples:
- `spawnSchedule([{enemy:"orc",count:2,start:500,interval:500},{enemy:"bat",count:2,start:0,interval:1000}])` → `[{time:0,enemy:"bat"},{time:500,enemy:"orc"},{time:1000,enemy:"orc"},{time:1000,enemy:"bat"}]`
- `spawnSchedule([{enemy:"rat",count:2,start:100,interval:0}])` → `[{time:100,enemy:"rat"},{time:100,enemy:"rat"}]`

## 4. `tickEffects(hp: number, effects: Effect[], dt: number): { hp: number; speedMultiplier: number; effects: Effect[] }`

`Effect` is `{ kind: "slow"; factor: number; remaining: number }` or `{ kind: "poison"; dps: number; remaining: number }`. Advances one enemy's status effects by `dt` milliseconds. `remaining` is in milliseconds, `dps` is damage per second, and `factor` (0 to 1) is the fraction of normal speed. An effect is active for the first `remaining` milliseconds of the tick; one with `remaining` of 0 or less is inactive.

- Poison does not stack. At every instant only the active poison with the highest `dps` does damage. When it expires partway through the tick, the strongest still-active one takes over for the rest of its time.
- Slow does not stack either. `speedMultiplier` is the smallest `factor` among slows active at the start of the tick, or 1 if there are none. This holds even if that slow expires during the tick, and also when `dt` is 0.
- The returned `hp` is the old `hp` minus the poison damage, never below 0, and not rounded.
- The returned `effects` have `remaining` reduced by `dt`; those at 0 or less are removed, and the others keep their input order. Weaker effects that did nothing still count down and are kept. If the returned `hp` is 0, the returned `effects` is empty.

Throws if `dt` is negative.

Examples:
- `tickEffects(100, [{kind:"poison",dps:10,remaining:1000},{kind:"poison",dps:4,remaining:3000}], 2000)` → `{hp:86, speedMultiplier:1, effects:[{kind:"poison",dps:4,remaining:1000}]}`
- `tickEffects(50, [{kind:"slow",factor:0.5,remaining:100},{kind:"slow",factor:0.8,remaining:900}], 500)` → `{hp:50, speedMultiplier:0.5, effects:[{kind:"slow",factor:0.8,remaining:400}]}`

## 5. `splashDamage(enemies: Enemy[], impact: Point, splash: { damage: number; radius: number; edgeFraction: number }): { id: string; damage: number; hp: number; killed: boolean }[]`

`Enemy` is `{ id: string; x: number; y: number; hp: number; armor: number }`, where `hp` and `armor` are integers. Resolves one explosion. An enemy is hit if its `hp` is above 0 and its distance `d` from `impact` is at most `radius`. The result has one entry per hit enemy, in input order; other enemies are omitted.

Damage falls off linearly from `damage` at the centre to `damage * edgeFraction` at distance `radius`. With `radius` 0, only enemies exactly at `impact` are hit, at full damage. From that fallen-off value subtract the enemy's `armor`, then round down. Every hit does at least 1 damage. Finally, damage cannot exceed the enemy's current `hp`. The entry's `damage` is the amount actually dealt, `hp` is what is left, and `killed` is true when that is 0.

Throws if `damage` is not above 0, `radius` is negative, or `edgeFraction` is outside 0 to 1.

Examples:
- `splashDamage([{id:"a",x:0,y:0,hp:200,armor:10},{id:"b",x:5,y:0,hp:60,armor:0},{id:"c",x:11,y:0,hp:60,armor:0}], {x:0,y:0}, {damage:100,radius:10,edgeFraction:0.5})` → `[{id:"a",damage:90,hp:110,killed:false},{id:"b",damage:60,hp:0,killed:true}]`
- `splashDamage([{id:"t",x:3,y:4,hp:20,armor:99}], {x:0,y:0}, {damage:10,radius:5,edgeFraction:0})` → `[{id:"t",damage:1,hp:19,killed:false}]`

## 6. `settleWave(state: { gold: number; lives: number; leaked: number[]; waveBonus: number; interestPercent: number; interestCap: number }): { gold: number; lives: number; interest: number; bonus: number; gameOver: boolean }`

Settles the economy at the end of a wave. `leaked` has one entry per enemy that reached the exit, giving the lives it costs. The returned `lives` is `lives` minus their sum, never below 0.

- If the returned `lives` is 0, `gameOver` is true, `interest` and `bonus` are 0 and `gold` is unchanged.
- Otherwise `gameOver` is false, and `interest` is `interestPercent` percent of the incoming `gold` (before any bonus), rounded down, and at most `interestCap`.
- `bonus` is `waveBonus`. If `leaked` is empty (a perfect wave), it is increased by half of `waveBonus`, rounded down. An entry of 0 still counts as a leak.
- The returned `gold` is `gold + interest + bonus`.

Throws if any of the numbers, including any entry of `leaked`, is negative or not an integer.

Examples:
- `settleWave({gold:250,lives:20,leaked:[],waveBonus:25,interestPercent:10,interestCap:50})` → `{gold:312,lives:20,interest:25,bonus:37,gameOver:false}`
- `settleWave({gold:90,lives:3,leaked:[1,5],waveBonus:25,interestPercent:10,interestCap:50})` → `{gold:90,lives:0,interest:0,bonus:0,gameOver:true}`
