# Core logic for a side-scrolling 2D platformer

Implement the game logic below in TypeScript. Create `src/index.ts` and export the seven functions from it (other files under `src/` are allowed). Use only the standard library. The code is run directly by Node's TypeScript type stripping, so use only erasable syntax (no `enum`, `namespace` or parameter properties), write relative imports with the `.ts` extension, and use `import type` for type-only imports.

All functions are pure: they never modify their arguments. Except for `parseLevel`, inputs may be assumed valid and nothing throws.

## Conventions

- Positions and sizes are in pixels. `x` grows to the right and `y` grows **downwards**. Time is in seconds.
- A box is `{ x, y, w, h }`, where `(x, y)` is its top-left corner.
- A tile grid is `solid: boolean[][]`, indexed `solid[row][col]`, with all rows the same length. With tile size `ts`, tile `(col, row)` covers `x` from `col*ts` to `(col+1)*ts` and `y` from `row*ts` to `(row+1)*ts`.
- **Solidity outside the grid:** any column left of the grid or right of it is solid, in every row. Otherwise, rows above or below the grid are empty.
- Things that only touch along an edge or at a corner do **not** overlap.

## 1. `parseLevel(rows: string[])`

Turns a text map into a level. Each string is a row, top first; each character is a tile: `#` solid, `.` empty, `P` player start, `E` enemy, `C` coin. The tiles under `P`, `E` and `C` are empty.

Returns `{ width, height, solid, playerStart, enemies, coins }`: `width` and `height` in tiles, `solid` as above, `playerStart` as `{ col, row }`, and `enemies` and `coins` as arrays of `{ col, row }` ordered by row, then by column.

Throws an `Error` (any message) if there are no rows, a row is empty, rows differ in length, there is any other character, or the number of `P` characters is not exactly one.

```ts
parseLevel(["P.C", "###"])
// { width: 3, height: 2, solid: [[false,false,false],[true,true,true]],
//   playerStart: { col: 0, row: 0 }, enemies: [], coins: [{ col: 2, row: 0 }] }

parseLevel(["E.P", "C#E"])
// { width: 3, height: 2, solid: [[false,false,false],[false,true,false]],
//   playerStart: { col: 2, row: 0 }, enemies: [{ col: 0, row: 0 }, { col: 2, row: 1 }],
//   coins: [{ col: 0, row: 1 }] }
```

## 2. `stepVelocity(velocity, input, onGround, dt, config)`

- `velocity`: `{ vx, vy }`
- `input`: `{ left: boolean, right: boolean }`
- `config`: `{ accel, friction, gravity, maxRunSpeed, maxFallSpeed }`, all non-negative

Returns the new `{ vx, vy }` after `dt` seconds.

Horizontal: the direction is right (+1), left (-1), or none (neither or both pressed).
- With a direction, add `direction * accel * dt` to `vx`, then limit the result to the range `-maxRunSpeed` to `maxRunSpeed`.
- With no direction and `onGround`, move `vx` towards 0 by `friction * dt`, stopping at 0 rather than crossing it.
- With no direction in the air, `vx` is unchanged.

Vertical (whether or not on the ground): add `gravity * dt` to `vy`, then cap it at `maxFallSpeed`. Upward (negative) speed is not capped.

```ts
const config = { accel: 100, friction: 200, gravity: 400, maxRunSpeed: 120, maxFallSpeed: 300 };
stepVelocity({ vx: 0, vy: 0 }, { left: false, right: true }, true, 0.5, config)    // { vx: 50, vy: 200 }
stepVelocity({ vx: 40, vy: -500 }, { left: false, right: false }, true, 0.5, config) // { vx: 0, vy: -300 }
```

## 3. `updateJump(state, input, dt, config)`

Handles jumping with "coyote time" (jumping shortly after leaving a ledge) and "jump buffering" (pressing jump shortly before landing).

- `state`: `{ coyote, buffer }`, the seconds left in each grace window
- `input`: `{ onGround: boolean, jumpPressed: boolean }` (`jumpPressed` is true only on the frame the button goes down)
- `config`: `{ coyoteTime, bufferTime }`

Returns `{ state: { coyote, buffer }, jumped: boolean }`, applying these steps in order:

1. `coyote` becomes `coyoteTime` if on the ground; otherwise it decreases by `dt`, not below 0.
2. `buffer` becomes `bufferTime` if jump was pressed; otherwise it decreases by `dt`, not below 0.
3. A jump happens if (on the ground **or** the new `coyote` is above 0) **and** (jump was pressed **or** the new `buffer` is above 0). So a window of length 0 still allows an ordinary jump.
4. If a jump happens, both returned timers are 0.

```ts
const config = { coyoteTime: 0.5, bufferTime: 0.25 };
updateJump({ coyote: 0.5, buffer: 0 }, { onGround: false, jumpPressed: true }, 0.25, config)
// { state: { coyote: 0, buffer: 0 }, jumped: true }
updateJump({ coyote: 0.25, buffer: 0 }, { onGround: false, jumpPressed: true }, 0.25, config)
// { state: { coyote: 0, buffer: 0.25 }, jumped: false }
```

## 4. `moveBody(box, dx, dy, solid, tileSize)`

Moves a box through the tile grid, stopping at solid tiles. The box does not overlap a solid tile at the start; it may be larger than a tile.

The horizontal movement `dx` is resolved completely first, then the vertical movement `dy` from the resulting `x`. On each axis the box travels until it has covered the whole distance or its leading edge meets the first solid tile in its path, whichever comes first. However large the distance, it never passes through a solid tile.

Returns `{ x, y, hitLeft, hitRight, hitUp, hitDown }`. A flag is true only if movement in that direction was cut short. Ending exactly flush against a tile after covering the full distance is not a hit; trying to move further into a tile already being touched is. A zero movement sets no flag.

```ts
const solid = [
  [false, false, false, false],
  [false, false, false, true],
  [true,  true,  true,  true],
];
moveBody({ x: 10, y: 10, w: 10, h: 10 }, 50, 0, solid, 16)
// { x: 38, y: 10, hitLeft: false, hitRight: true, hitUp: false, hitDown: false }
moveBody({ x: 0, y: 0, w: 10, h: 10 }, -5, 100, solid, 16)
// { x: 0, y: 22, hitLeft: true, hitRight: false, hitUp: false, hitDown: true }
```

## 5. `updateWalker(walker, dt, solid, tileSize)`

Moves a patrolling enemy that turns around at walls and ledges.

`walker` is `{ x, y, w, h, dir, speed }`, with `dir` 1 (right) or -1 (left). It is standing on the ground (its bottom edge is on a tile boundary) and `speed * dt` is less than `tileSize`. Returns a new walker with the same fields; only `x` and `dir` can change.

1. Find the target `x`: move by `dir * speed * dt` horizontally, stopping at a wall exactly as `moveBody` does.
2. Ledge check: look at the row of tiles directly below the walker, in the column containing its leading edge (right edge when moving right, left edge when moving left) at the target. An edge lying exactly on a tile boundary belongs to the column the walker's body is in. The solidity rule above applies outside the grid. If that tile is not solid, keep the old `x` and reverse `dir`.
3. Otherwise use the target `x`, and reverse `dir` if a wall cut the movement short.

```ts
const solid = [
  [false, false, false, false],
  [true,  true,  true,  false],
];
updateWalker({ x: 10, y: 6, w: 10, h: 10, dir: 1, speed: 20 }, 0.5, solid, 16)
// { x: 20, y: 6, w: 10, h: 10, dir: 1, speed: 20 }
updateWalker({ x: 36, y: 6, w: 10, h: 10, dir: 1, speed: 20 }, 0.5, solid, 16)
// { x: 36, y: 6, w: 10, h: 10, dir: -1, speed: 20 }
```

## 6. `checkContact(player, previousBottom, enemy)`

`player` is a box with an extra `vy`; `previousBottom` is the player's bottom edge (`y + h`) on the previous frame; `enemy` is a box. Returns:

- `"none"` if the boxes do not overlap;
- `"stomp"` if they overlap, the player is falling (`vy > 0`) and `previousBottom` was at or above the enemy's top (`previousBottom <= enemy.y`);
- `"hurt"` for any other overlap.

```ts
checkContact({ x: 0, y: 5, w: 10, h: 10, vy: 50 }, 10, { x: 0, y: 12, w: 10, h: 10 })  // "stomp"
checkContact({ x: 5, y: 12, w: 10, h: 10, vy: 0 }, 22, { x: 0, y: 12, w: 10, h: 10 })  // "hurt"
```

## 7. `followCamera(camera, target, view, deadZone, world)`

Returns the new camera position `{ x, y }` (the top-left of the visible area).

`camera` is `{ x, y }`, `target` is a box, and `view`, `deadZone` and `world` are each `{ w, h }`. The dead zone is a rectangle centred in the view, no larger than it. Each axis is handled independently:

1. If the target's centre is before the dead zone (left or above), move the camera just enough to put the centre on that edge of the dead zone. Likewise if it is past the far edge. Otherwise do not move.
2. Then limit the camera to the range 0 to `world size - view size`. If the world is no larger than the view on that axis, the camera is 0 on that axis.

The limits in step 2 apply even if the camera did not move in step 1. Results are not rounded.

```ts
const view = { w: 100, h: 80 }, dead = { w: 20, h: 20 }, world = { w: 500, h: 80 };
followCamera({ x: 0, y: 0 }, { x: 195, y: 35, w: 10, h: 10 }, view, dead, world)   // { x: 140, y: 0 }
followCamera({ x: 140, y: 0 }, { x: 5, y: 35, w: 10, h: 10 }, view, dead, world)   // { x: 0, y: 0 }
```
