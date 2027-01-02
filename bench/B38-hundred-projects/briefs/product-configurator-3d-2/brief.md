# Core logic for a 3D product configurator: framing, picking, hotspots, view transitions, materials and history

Write this in TypeScript in `src/index.ts` (you may add other files under `src/`). Use only the standard library. All functions are pure: they must not modify their arguments. No rendering or UI is needed. Everything listed below must be exported from `src/index.ts`.

## Shared definitions

```
Vec3     = [x, y, z]                       (numbers; +Y is up)
Box      = { min: Vec3, max: Vec3 }        (axis-aligned, min <= max on every axis)
Part     = { id: string, box: Box, position?: Vec3, scale?: number, visible?: boolean }
```

A part's `box` is in its own local space. Its **world box** has `min = position + box.min * scale` and `max = position + box.max * scale`. `position` defaults to `[0,0,0]`, `scale` to `1`, and `visible` to `true`. A part with `visible: false` is ignored completely (it is not even validated). A visible part whose `scale` is not a finite number greater than 0 is an error.

All errors described below are thrown as `RangeError`. Angles are in degrees. Numeric results are compared with a small tolerance, so do not round them. Inputs are well-formed unless an error is described here.

## 1. `computeBounds(parts: Part[]): Box | null`

Returns the smallest box containing the world boxes of all visible parts, or `null` if there are no visible parts. Throws for an invalid scale.

Examples:
- `computeBounds([{id:"a", box:{min:[0,0,0],max:[1,1,1]}}, {id:"b", box:{min:[-1,0,0],max:[1,1,1]}, position:[3,0,0], scale:2}])` → `{min:[0,0,0], max:[5,2,2]}`
- `computeBounds([{id:"a", box:{min:[0,0,0],max:[1,1,1]}, visible:false}])` → `null`

## 2. `fitDistance(box: Box, fovY: number, aspect: number, padding?: number): number`

How far the camera must be from the box centre so the whole model fits. Use the box's bounding sphere: its radius `r` is half the length of the box diagonal. `fovY` is the full vertical field of view; `aspect` is width / height. The vertical half-angle is `v = fovY / 2` and the horizontal half-angle is `h = atan(tan(v) * aspect)`. With `a` the smaller of `v` and `h`, the result is `r * padding / sin(a)`. `padding` defaults to 1. A box of zero size gives 0.

Throws if `fovY` is not strictly between 0 and 180, if `aspect` is not greater than 0, if `padding` is less than 1, or if any of these three is not finite.

Examples:
- `fitDistance({min:[-1,-2,-2],max:[1,2,2]}, 60, 1)` → `6` (r = 3)
- `fitDistance({min:[-1,-2,-2],max:[1,2,2]}, 90, 2, 1.5)` → `6.363961030678928` (the vertical angle is the limit)

## 3. `pickPart(parts: Part[], origin: Vec3, direction: Vec3): { id: string, distance: number, point: Vec3 } | null`

Casts a ray from `origin` along `direction` against the world boxes of the visible parts and returns the nearest hit, or `null` if none.

- `direction` need not have length 1. A zero direction throws. An invalid scale on a visible part throws.
- Touching a face, edge or corner counts as a hit. Boxes entirely behind the origin are not hit.
- `point` is the first point of the ray that lies in the box, and `distance` is its straight-line distance from `origin` in world units.
- If the origin is inside a box or on its surface, that part is hit with distance 0 and `point` equal to the origin.
- If two hits have distances within 1e-9 of each other, the part that comes first in `parts` wins.

Examples, with `cube = {id:"cube", box:{min:[-1,-1,-1],max:[1,1,1]}}`:
- `pickPart([cube], [0,0,5], [0,0,-10])` → `{id:"cube", distance:4, point:[0,0,1]}`
- `pickPart([cube], [0,0,5], [0,0,1])` → `null`

## 4. `projectPoint(point: Vec3, camera: { position: Vec3, target: Vec3, fovY: number }, viewport: { width: number, height: number }): { x: number, y: number, depth: number, inView: boolean } | null`

Places a hotspot label: projects a world point to screen pixels with a perspective camera that looks from `position` towards `target`, has no roll, and keeps world +Y as up. Screen `(0,0)` is the top-left corner, x grows right and y grows down. `fovY` is the full vertical field of view, and the aspect ratio is `width / height`.

- `depth` is the distance of the point from the camera measured along the viewing direction (not the straight-line distance).
- If `depth <= 0` (beside or behind the camera) the result is `null`.
- Otherwise `x` and `y` are returned even when off screen (they are not clamped). `inView` is true when the point falls within the viewport; points within 1e-9 pixels of an edge may be treated either way.
- Throws if `position` equals `target`, if the viewing direction is straight up or straight down, if `width` or `height` is not greater than 0, or if `fovY` is not strictly between 0 and 180.

Examples, with `cam = {position:[0,0,10], target:[0,0,0], fovY:90}` and `vp = {width:800, height:400}`:
- `projectPoint([0,0,0], cam, vp)` → `{x:400, y:200, depth:10, inView:true}`
- `projectPoint([10,5,0], cam, vp)` → `{x:600, y:100, depth:10, inView:true}`

## 5. `interpolateView(from: View, to: View, t: number): View` where `View = { yaw: number, pitch: number, distance: number }`

The camera state at progress `t` of an animated transition between two preset views.

- `t` is clamped to [0, 1]; `NaN` throws. The eased progress is `e = t*t*(3 - 2*t)`.
- `yaw` turns the shortest way round the circle; if both ways are exactly 180, it turns in the increasing direction. Input yaws may be any finite number (including negative or above 360). The returned yaw is always in [0, 360).
- `pitch` is linear in `e`.
- `distance` zooms geometrically: `from.distance * (to.distance / from.distance) ^ e`. Throws if either distance is not greater than 0.

Examples:
- `interpolateView({yaw:350,pitch:0,distance:2}, {yaw:10,pitch:40,distance:8}, 0.5)` → `{yaw:0, pitch:20, distance:4}`
- `interpolateView({yaw:0,pitch:0,distance:1}, {yaw:90,pitch:32,distance:1}, 0.25)` → `{yaw:14.0625, pitch:5, distance:1}`

## 6. `resolveMaterials(defaults: Record<string, Material>, layers: Layer[]): Record<string, Resolved>`

```
Material = { color: string, roughness: number, metalness: number }
Layer    = { target: string, color?: string, roughness?: number, metalness?: number }
Resolved = { color: [r, g, b], roughness: number, metalness: number }
```

`defaults` maps each part id to its base material. The result has exactly the same ids.

- A layer's `target` is either an exact part id, or text ending in `*` that matches every id beginning with the text before the `*` (so `"*"` matches all). Matching is case-sensitive. Layers matching nothing have no effect.
- For each part, matching layers are applied from least to most specific: wildcard targets first, shorter prefixes before longer ones, then exact ids. Between equally specific layers, the later one in the array wins.
- A layer only overrides the properties it actually has.
- Colours are `#rgb` or `#rrggbb`, case-insensitive (`#f80` means `#ff8800`). Any other colour string anywhere in `defaults` or `layers` throws, even if it would not end up being used.
- The returned colour is in linear space, each channel 0 to 1. For each channel take `c = byte / 255`; the result is `c / 12.92` if `c <= 0.04045`, otherwise `((c + 0.055) / 1.055) ^ 2.4`.
- The returned `roughness` and `metalness` are clamped to [0, 1].

Examples:
- `resolveMaterials({leg:{color:"#000",roughness:0.5,metalness:0}}, [{target:"leg",color:"#fff"},{target:"*",color:"#000",metalness:2}])` → `{leg:{color:[1,1,1], roughness:0.5, metalness:1}}`
- `resolveMaterials({seat:{color:"#0A0000",roughness:-1,metalness:0.2}}, [])` → `{seat:{color:[0.003035269835488375,0,0], roughness:0, metalness:0.2}}`

## 7. `updateHistory(history: History, action: Action, limit?: number): History`

```
Selection = Record<string, string>      (option name -> chosen value)
History   = { past: Selection[], present: Selection, future: Selection[] }
Action    = { type: "set", option: string, value: string } | { type: "undo" } | { type: "redo" }
```

Undo/redo for option changes. `past` is ordered oldest first (the next undo is its last element); `future` is ordered so the next redo is its first element.

- `set`: if `present[option]` already equals `value`, return the very same `history` object. Otherwise the old `present` is appended to `past`, the new `present` is a copy with that option changed or added, and `future` is emptied.
- `undo`: the last element of `past` becomes `present`, and the old `present` goes to the front of `future`. With an empty `past`, return the very same object.
- `redo`: the first element of `future` becomes `present`, and the old `present` is appended to `past`. With an empty `future`, return the very same object.
- `limit` (default 50) is the maximum length of `past`. Whenever `set` or `redo` appends to `past`, drop the oldest entries beyond the limit. A limit of 0 keeps `past` empty. Throws if `limit` is not a non-negative integer.

Examples:
- `updateHistory({past:[],present:{color:"red"},future:[]}, {type:"set",option:"color",value:"blue"})` → `{past:[{color:"red"}], present:{color:"blue"}, future:[]}`
- `updateHistory({past:[{color:"red"}],present:{color:"blue"},future:[]}, {type:"undo"})` → `{past:[], present:{color:"red"}, future:[{color:"blue"}]}`
