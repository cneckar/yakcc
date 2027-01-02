# Platformer rules: camera, moving platforms, patrols, contacts, scoring, jumping and animation

Create `src/index.ts` (TypeScript) exporting the functions below. Use only the language's standard library. All functions are pure: they return values and never modify their arguments.

Coordinates: `x` grows to the right and `y` grows **downwards**. Inputs have the stated types; only the errors listed below need to be checked. Every error is a `RangeError`.

## 1. Camera: `followCamera(cameraX, playerX, config): number`

`config` is `{ viewWidth, levelWidth, deadZoneLeft, deadZoneRight }`. Returns the new camera x (the level x shown at the left edge of the screen).

The player's screen position is `playerX - cameraX`. The dead zone is measured in screen coordinates.
- If the screen position is less than `deadZoneLeft`, the camera moves so the player is exactly at `deadZoneLeft`.
- If it is greater than `deadZoneRight`, the camera moves so the player is exactly at `deadZoneRight`.
- Otherwise (including exactly on either edge) the camera does not move.

The result is then always clamped to the range `0` to `levelWidth - viewWidth`, even if the camera did not move. If the level is narrower than the view, the result is `0`.

Errors: `viewWidth <= 0`, `levelWidth <= 0`, `deadZoneLeft < 0`, `deadZoneLeft > deadZoneRight`, or `deadZoneRight > viewWidth`.

With `c = { viewWidth: 320, levelWidth: 1000, deadZoneLeft: 100, deadZoneRight: 200 }`:
- `followCamera(0, 250, c)` → `50`
- `followCamera(300, 350, c)` → `250`

## 2. Moving platform: `platformPosition(platform, time): { x, y }`

`platform` is `{ from: {x, y}, to: {x, y}, travel, pause }`. A cycle starting at time 0 is:
1. wait at `from` for `pause`,
2. move in a straight line at constant speed to `to`, taking `travel`,
3. wait at `to` for `pause`,
4. move back to `from`, taking `travel`.

The cycle then repeats forever. `pause` may be 0.

Errors: `travel <= 0`, `pause < 0`, or `time < 0`.

With `p = { from: {x: 0, y: 100}, to: {x: 80, y: 60}, travel: 4, pause: 1 }`:
- `platformPosition(p, 2)` → `{ x: 20, y: 90 }`
- `platformPosition(p, 7)` → `{ x: 60, y: 70 }`

## 3. Enemy patrol: `patrol(grid, enemy, steps): { col, row, dir }`

`grid` is an array of equal-length strings; `grid[row][col]` is a tile, row 0 at the top. `#` is solid; every other character is empty. `enemy` is `{ col, row, dir }`, where `dir` is `1` (right) or `-1` (left), and it starts inside the grid.

Each step looks at the column ahead, `col + dir`. The enemy is blocked if any of these is true:
- that column is outside the grid,
- the tile ahead (same row) is solid,
- the tile below the tile ahead (`row + 1`) is not solid (anything below the bottom row counts as not solid).

If blocked, the enemy reverses `dir` and does **not** move during that step. Otherwise it moves one column ahead and keeps `dir`. An enemy blocked on both sides just reverses on every step.

Returns the enemy after `steps` steps. Errors: `steps` is negative or not an integer.

With `g = ["......", "....#.", "######"]`:
- `patrol(g, { col: 2, row: 1, dir: 1 }, 2)` → `{ col: 3, row: 1, dir: -1 }`
- `patrol(g, { col: 1, row: 1, dir: -1 }, 3)` → `{ col: 1, row: 1, dir: 1 }`

## 4. Enemy contact: `resolveContact(player, prevBottom, enemy): "none" | "stomp" | "hurt"`

`player` is `{ x, y, w, h, vy }` and `enemy` is `{ x, y, w, h }`: rectangles with top-left corner `(x, y)`. `vy` is the player's vertical velocity (positive means falling). `prevBottom` is the y of the player's bottom edge on the previous frame.

- `"none"` if the rectangles do not overlap with positive area (touching edges or corners is not overlap).
- Otherwise `"stomp"` if `vy > 0` **and** `prevBottom <= enemy.y`.
- Otherwise `"hurt"`.

With `e = { x: 0, y: 50, w: 20, h: 20 }`:
- `resolveContact({ x: 5, y: 35, w: 10, h: 20, vy: 3 }, 50, e)` → `"stomp"`
- `resolveContact({ x: 15, y: 50, w: 10, h: 20, vy: 0 }, 70, e)` → `"hurt"`

## 5. Score and lives: `applyEvents(state, events): state`

`state` is `{ score, coins, lives, combo, over }` (`over` is a boolean, the rest are numbers). `events` is an array of `"coin" | "stomp" | "land" | "death"`, applied in order. A given state has `lives >= 1` unless `over` is true.

- `coin`: `coins` +1 and `score` +10. When `coins` reaches 100 it resets to 0 and `lives` +1.
- `stomp`: `score` increases by `100 × 2^combo`, but by no more than 800; then `combo` +1 (`combo` itself is not capped).
- `land`: `combo` becomes 0.
- `death`: `lives` -1 and `combo` becomes 0. If `lives` is now 0, `over` becomes true.

Once `over` is true, all further events are ignored.

- `applyEvents({score: 0, coins: 99, lives: 3, combo: 0, over: false}, ["coin", "stomp", "stomp"])` → `{score: 310, coins: 0, lives: 4, combo: 2, over: false}`
- `applyEvents({score: 50, coins: 5, lives: 1, combo: 2, over: false}, ["death", "coin"])` → `{score: 50, coins: 5, lives: 0, combo: 0, over: true}`

## 6. Jump forgiveness: `jumpFrames(frames, config): number[]`

`frames` is an array of `{ grounded, jumpPressed }` booleans, one per game frame. `jumpPressed` is true only on the frame the button goes down. `config` is `{ coyoteFrames, bufferFrames }`. Returns, in increasing order, the indices of the frames on which a jump starts.

A jump starts on frame `i` when both hold:
- **A press is available:** there is a frame `p <= i` with `jumpPressed`, `i - p <= bufferFrames`, and `p` later than the previous jump's frame (if any).
- **Ground is available:** there is a frame `g <= i` with `grounded`, `i - g <= coyoteFrames`, and `g` later than the previous jump's frame (if any).

So one jump uses up all earlier presses and ground contact, including those on the jump frame itself.

Errors: `coyoteFrames` or `bufferFrames` is negative or not an integer.

In these examples each character is one frame: `G` = grounded only, `P` = pressed only, `B` = both, `-` = neither. With `c = { coyoteFrames: 2, bufferFrames: 2 }`:
- frames `G-P-P` → `[2]`
- frames `P-GB` → `[2, 3]`

## 7. Animation: `animationFrame(durations, elapsed, loop): number`

`durations[i]` is how long animation frame `i` is shown. Returns the index of the frame shown `elapsed` time units after the start. Frame 0 covers `0 <= elapsed < durations[0]`, frame 1 covers the next `durations[1]` units, and so on (a boundary belongs to the later frame).

Once the total duration has been reached (`elapsed >= total`): if `loop` is true the animation starts over; otherwise the last index is returned.

Errors: `durations` is empty, any duration is `<= 0`, or `elapsed < 0`.

- `animationFrame([100, 50, 100], 100, false)` → `1`
- `animationFrame([100, 50, 100], 260, true)` → `0`
