# Core logic for a vector drawing editor

Create `src/index.ts` (TypeScript, standard library only; other files under `src/` are allowed). Export the functions below from it. They are pure: they take values, return values and never modify their arguments.

## Shared types

```ts
type Point = { x: number; y: number };
type Bounds = { x: number; y: number; width: number; height: number };
type BoxShape = { id: string; type: "rect" | "ellipse"; x: number; y: number; width: number; height: number;
                  rotation?: number; fill?: string; stroke?: string };
type LineShape = { id: string; type: "line"; x1: number; y1: number; x2: number; y2: number;
                   fill?: string; stroke?: string };
type Shape = BoxShape | LineShape;
type Layer = { id: string; visible: boolean; locked: boolean; shapes: Shape[] };
```

Coordinates are screen coordinates (y grows downwards). For a rect or ellipse, `x, y, width, height` is its box before rotation (width and height are never negative). `rotation` is in degrees, clockwise on screen, about the centre of that box; missing means 0. So rotating the point (1, 0) by 90 about the origin gives (0, 1). Layers are listed bottom to top, as are the shapes in each layer. Computed coordinates may differ from the exact values by ordinary floating-point error (up to 1e-6), and such error must not turn an exact boundary contact into a miss.

## 1. `shapeBounds(shape: Shape): Bounds`

The smallest axis-aligned box containing the shape's actual geometry, rotation included. For a rotated ellipse this is the box of the ellipse itself, not of its rotated rectangle. A line's box spans its two endpoints.

- `shapeBounds({id:"a",type:"rect",x:0,y:0,width:10,height:4,rotation:90})` → `{x:3,y:-3,width:4,height:10}`
- `shapeBounds({id:"l",type:"line",x1:5,y1:1,x2:2,y2:7})` → `{x:2,y:1,width:3,height:6}`
- A 10×10 ellipse at (0,0) with rotation 45 → `{x:0,y:0,width:10,height:10}`

## 2. `selectionBounds(shapes: Shape[]): Bounds | null`

The smallest box containing the `shapeBounds` of every shape; `null` for an empty array.

- `selectionBounds([])` → `null`
- A 2×2 rect at (0,0) and a line from (5,5) to (8,3) → `{x:0,y:0,width:8,height:5}`

## 3. `hitTest(layers: Layer[], point: Point, tolerance?: number): string | null`

The id of the topmost shape hit by `point`, or `null`. Shapes on layers that are hidden (`visible: false`) or locked are ignored. `tolerance` defaults to 0; a negative value throws `RangeError`. Boundaries count as hits.

- rect: rotation is taken into account. In the rect's own unrotated frame, the box is grown by `tolerance` on each of its four sides (corners stay square) and the point must lie inside it. Interiors are hit regardless of `fill`.
- ellipse: in its own unrotated frame, the point must lie inside the ellipse whose radii are `width/2 + tolerance` and `height/2 + tolerance`. If either of those radii is 0, it is never hit.
- line: the distance from the point to the segment (not the infinite line) must be at most `tolerance`. A zero-length line is a single point.

Examples, with one visible unlocked layer holding rect `a` (x 0, y 0, 10×10) and, above it, ellipse `b` (x 0, y 0, 10×10):

- `hitTest(layers, {x:5,y:5})` → `"b"`
- `hitTest(layers, {x:0,y:0})` → `"a"` (the corner is outside the ellipse)
- `hitTest(layers, {x:11,y:11}, 1)` → `"a"`

## 4. `marqueeSelect(layers: Layer[], area: Bounds, mode: "contain" | "intersect"): string[]`

The ids of shapes selected by a drag rectangle, ordered bottom to top (layer order first, then shape order). `area.width` and `area.height` may be negative (dragging left or up); the rectangle is then the one spanned by the same two corners. Hidden and locked layers are ignored. Each shape is judged by its `shapeBounds` box:

- `"contain"`: the box lies entirely within the area (touching the edges is allowed).
- `"intersect"`: the box and the area overlap or touch.

With rect `a` (x 0, y 0, 10×10) and rect `b` (x 20, y 0, 10×10) on one layer:

- `marqueeSelect(layers, {x:0,y:0,width:25,height:10}, "contain")` → `["a"]`
- `marqueeSelect(layers, {x:25,y:10,width:-15,height:-10}, "intersect")` → `["a","b"]`

## 5. `clickSelect(selection: string[], hitId: string | null, shift: boolean): string[]`

The new selection after a click, as a new array.

- Without shift: clicking empty space (`null`) clears the selection; clicking an already selected shape keeps the selection as it is (so the group can be dragged); clicking any other shape selects only it.
- With shift: clicking empty space keeps the selection; clicking a selected shape removes it; clicking an unselected one appends it at the end.

- `clickSelect(["a","b"], "a", false)` → `["a","b"]`
- `clickSelect(["a","b"], "a", true)` → `["b"]`

## 6. `resizeBounds(bounds: Bounds, handle, dx: number, dy: number, keepAspect?: boolean)`

`handle` is one of `"nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w"`. Returns `{ x, y, width, height, flipX, flipY }`: the box after dragging that handle by (`dx`, `dy`).

The handle's edge (or two edges, for a corner) moves by the drag; the opposite edges stay fixed. Movement along an axis the handle does not control is ignored (e.g. `dx` for `"n"`). If a dragged edge crosses the fixed one, the result still has non-negative size (the box lies on the other side of the fixed edge) and the flip flag for that axis is `true`. A size of exactly 0 is not a flip.

`keepAspect` (default `false`) applies only to corner handles, and only when the original width and height are both non-zero; otherwise it is ignored. The free resize gives a scale factor on each axis (new signed size ÷ original size). Both axes then use the larger of the two absolute values, each keeping its own sign (a factor of 0 counts as positive). The corner opposite the handle stays fixed.

- `resizeBounds({x:0,y:0,width:10,height:10}, "e", -15, 99)` → `{x:-5,y:0,width:5,height:10,flipX:true,flipY:false}`
- `resizeBounds({x:0,y:0,width:10,height:20}, "nw", -10, -5, true)` → `{x:-10,y:-20,width:20,height:40,flipX:false,flipY:false}`

## 7. `rotateShapes(shapes: Shape[], degrees: number, pivot?: Point): Shape[]`

Rotates a group as one rigid body, clockwise on screen, about `pivot`. The default pivot is the centre of `selectionBounds(shapes)`. An empty array gives an empty array. Order and all other properties are preserved.

- rect and ellipse: the centre is rotated about the pivot, size is unchanged, and `degrees` is added to `rotation`. The resulting `rotation` is always present and normalised to the range [0, 360).
- line: both endpoints are rotated about the pivot; no `rotation` is added.

- `rotateShapes([{id:"a",type:"rect",x:0,y:0,width:2,height:2}], -90, {x:0,y:0})` → `[{id:"a",type:"rect",x:0,y:-2,width:2,height:2,rotation:270}]`
- `rotateShapes([{id:"l",type:"line",x1:0,y1:0,x2:10,y2:0}], 90)` → `[{id:"l",type:"line",x1:5,y1:-5,x2:5,y2:5}]`

## 8. `reorder(order: string[], selected: string[], op: "front" | "back" | "forward" | "backward"): string[]`

Changes stacking order. `order` lists unique ids bottom to top; ids in `selected` that are not in `order` are ignored, and the order of `selected` does not matter. Selected items always keep their order relative to each other.

- `"front"` / `"back"`: all selected items move to the top / bottom.
- `"forward"` / `"backward"`: each contiguous block of selected items moves one step up / down, swapping places with the unselected neighbour. A block already at that end stays there, while other blocks still move.

- `reorder(["a","b","c","d"], ["a","b"], "forward")` → `["c","a","b","d"]`
- `reorder(["a","b","c","d"], ["d","b"], "back")` → `["b","d","a","c"]`

## 9. Undo history: `createHistory`, `commit`, `undo`, `redo`

```ts
type History<T> = { past: T[]; present: T; future: T[]; limit: number };
createHistory<T>(initial: T, limit?: number): History<T>
commit<T>(history: History<T>, state: T): History<T>
undo<T>(history: History<T>): History<T>
redo<T>(history: History<T>): History<T>
```

`past` is ordered oldest first; `future` is ordered next-redo first. `limit` (default 100) is the maximum length of `past`; `createHistory` throws `RangeError` unless it is a positive integer.

- `commit` moves `present` to the end of `past`, dropping the oldest entries beyond `limit`, sets the new present and empties `future`. If `state` is identical (`Object.is`) to `present`, it returns the given history object itself.
- `undo` / `redo` step one state back / forward. With nothing to step to, they return the given history object itself.

Examples:

- `createHistory(1)` → `{past:[],present:1,future:[],limit:100}`
- `createHistory("a", 5)` → `{past:[],present:"a",future:[],limit:5}`
- `commit(createHistory(1), 2)` → `{past:[1],present:2,future:[],limit:100}`
- `commit(commit(createHistory(1, 1), 2), 3)` → `{past:[2],present:3,future:[],limit:1}`
- `undo(commit(createHistory(1), 2))` → `{past:[],present:1,future:[2],limit:100}`
- `undo(createHistory(1))` → the same object
- `redo(undo(commit(createHistory(1), 2)))` → `{past:[1],present:2,future:[],limit:100}`
- `redo(createHistory(1))` → the same object

## 10. `exportSvg(layers: Layer[], width: number, height: number): string`

Produces SVG text: lines joined by `\n`, with no indentation and no trailing newline.

1. `<svg xmlns="http://www.w3.org/2000/svg" width="W" height="H" viewBox="0 0 W H">`
2. For each visible layer (locked ones included), bottom to top: `<g id="LAYERID">`, one line per shape, then `</g>`. An empty layer still has both tags. Hidden layers are omitted.
3. `</svg>`

Shape lines, with attributes in exactly this order:

- `<rect id="" x="" y="" width="" height="" fill="" stroke=""/>`
- `<ellipse id="" cx="" cy="" rx="" ry="" fill="" stroke=""/>`
- `<line id="" x1="" y1="" x2="" y2="" stroke=""/>` (never a `fill`)

Missing `fill` is `none`; missing `stroke` is `#000000`. A rect or ellipse whose rotation, formatted as a number, is not `0` gets a final attribute `transform="rotate(R CX CY)"` (CX, CY: the box centre).

All numbers are rounded to the nearest thousandth and written without trailing zeros (`2`, `2.5`, `0.333`); negative zero is written `0`. In ids, fills and strokes, escape `&`, `<`, `>` and `"` as `&amp;`, `&lt;`, `&gt;`, `&quot;`.

`exportSvg([], 100, 50)` →

```
<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" viewBox="0 0 100 50">
</svg>
```

With one visible layer `L` holding rect `a` (x 0, y 0, 10×4, rotation 90, fill `red`), `exportSvg(layers, 20, 20)` →

```
<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">
<g id="L">
<rect id="a" x="0" y="0" width="10" height="4" fill="red" stroke="#000000" transform="rotate(90 5 2)"/>
</g>
</svg>
```
