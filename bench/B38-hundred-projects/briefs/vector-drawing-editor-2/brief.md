# Vector editor core: arranging, snapping, resizing, stacking and marquee selection

Implement the pure logic below in `src/index.ts` (TypeScript), exporting the six functions. Use only the standard library.

## Shared conventions

```ts
type Point = { x: number; y: number };
type Box = { x: number; y: number; width: number; height: number };
type Item = { id: string; box: Box };
```

- `x` grows to the right and `y` grows downwards. `(x, y)` is a box's top-left corner. Input boxes have `width >= 0` and `height >= 0`. All inputs are finite numbers.
- A box's **x lines** are its left (`x`), centre (`x + width/2`) and right (`x + width`). Its **y lines** are its top, centre and bottom, defined the same way.
- No function may modify its arguments.
- Results are not rounded. `-0` and `0` are treated as the same value.

## 1. `alignBoxes(items: Item[], edge: "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom"): Item[]`

Aligns items to the bounding box of **all** the items passed in. `left` puts every item's left on the bounding box's left; `right` every right on its right; `hcenter` every horizontal centre on its horizontal centre. `top`, `bottom` and `vcenter` do the same vertically. Only the position on the relevant axis changes. The result has the same order, ids and sizes. With zero or one item, the result equals the input.

Examples, with items `a {x:0,y:0,width:10,height:10}` and `b {x:30,y:20,width:20,height:10}`:

- edge `"right"` → `[{id:"a",box:{x:40,y:0,width:10,height:10}}, {id:"b",box:{x:30,y:20,width:20,height:10}}]`
- edge `"vcenter"` → `[{id:"a",box:{x:0,y:10,width:10,height:10}}, {id:"b",box:{x:30,y:10,width:20,height:10}}]`

## 2. `distributeBoxes(items: Item[], axis: "x" | "y"): Item[]`

Makes the gaps between neighbouring items equal along one axis. Order the items by their starting coordinate on that axis (`x` or `y`), ties keeping input order. The first and last in that order do not move. The others are placed, in that order, so that every gap (next start minus previous end) is the same. The space shared out runs from the first item's start to the **last item's** end (even if some other item reaches further). The gap may be negative (overlap) or fractional. The result is in the **input** order. With fewer than three items, the result equals the input.

Examples:

- x axis, items (each `y:0,height:5`) `a {x:0,width:10}`, `b {x:12,width:10}`, `c {x:50,width:10}` → `[{id:"a",box:{x:0,y:0,width:10,height:5}}, {id:"b",box:{x:25,y:0,width:10,height:5}}, {id:"c",box:{x:50,y:0,width:10,height:5}}]`
- y axis, items (each `x:0,width:5`) given as `c {y:20,height:10}`, `a {y:0,height:10}`, `b {y:2,height:10}` → `[{id:"c",box:{x:0,y:20,width:5,height:10}}, {id:"a",box:{x:0,y:0,width:5,height:10}}, {id:"b",box:{x:0,y:10,width:5,height:10}}]`

## 3. `snapMove(moving: Box, others: Box[], threshold: number): { x: number; y: number; guidesX: number[]; guidesY: number[] }`

Snaps a box being dragged to the other boxes. The two axes are handled independently; the following describes x.

- Every pairing of one of the moving box's three x lines with one of the three x lines of any other box gives an offset `target - movingLine`. Only offsets with absolute value `<= threshold` count.
- The returned `x` is `moving.x` plus the counting offset with the smallest absolute value. If a negative and a positive offset tie, the negative one wins. If none count, `x` is `moving.x`.
- `guidesX` lists every distinct x-line value of the other boxes that exactly equals one of the three x lines of the moving box **at its snapped position**, in ascending order. If no offset counted, it is `[]`.

`y` and `guidesY` work the same way. A negative `threshold` throws a `RangeError`; a threshold of `0` is valid.

Examples:

- `snapMove({x:48,y:100,width:20,height:20}, [{x:0,y:0,width:50,height:10}], 5)` → `{x:50, y:100, guidesX:[50], guidesY:[]}`
- `snapMove({x:2,y:31,width:10,height:10}, [{x:0,y:0,width:10,height:30}], 3)` → `{x:0, y:30, guidesX:[0,5,10], guidesY:[30]}`

## 4. `resizeBox(box: Box, handle: "n"|"s"|"e"|"w"|"ne"|"nw"|"se"|"sw", dx: number, dy: number, options?: { keepAspect?: boolean; fromCenter?: boolean }): Box`

Resizes a box by dragging a handle by `(dx, dy)`. Both options default to `false`.

- The handle's letters name the dragged edges: `e`/`w` move the right/left edge by `dx`; `s`/`n` move the bottom/top edge by `dy`. A movement component with no matching edge is ignored.
- With `fromCenter`, the opposite edge moves by the same amount in the opposite direction, so the centre stays put.
- A dragged edge may cross the opposite side. The box then flips, and the result is always given with non-negative `width` and `height` and `(x, y)` at its top-left.

With `keepAspect`, the original width/height ratio is preserved. If the original `width` or `height` is `0`, throw a `RangeError`. First find each dragged axis's signed scale: (new signed size, after the rules above) / (original size), which is negative when flipped.

- **Corner handle:** the scale magnitude for both axes is the larger of the two absolute scales. Each axis keeps its own flip direction (a scale of exactly `0` counts as not flipped). The fixed point is the opposite corner of the original box, or its centre with `fromCenter`.
- **Edge handle:** the magnitude is the dragged axis's absolute scale. The dragged axis behaves as without `keepAspect`. The other axis gets size (original size × magnitude), centred on the original box's centre on that axis, and is never flipped.

Examples, with `box = {x:10,y:10,width:40,height:20}`:

- `resizeBox(box, "se", 10, 5)` → `{x:10,y:10,width:50,height:25}`
- `resizeBox(box, "w", 60, 99)` → `{x:50,y:10,width:20,height:20}`
- `resizeBox(box, "se", 40, 0, {keepAspect:true})` → `{x:10,y:10,width:80,height:40}`
- `resizeBox(box, "e", 40, 0, {keepAspect:true})` → `{x:10,y:0,width:80,height:40}`

## 5. `reorder(order: string[], selected: string[], op: "front" | "back" | "forward" | "backward"): string[]`

`order` lists unique shape ids from bottom (index 0) to top. Returns the new order. Ids in `selected` that are not in `order`, and repeats in `selected`, are ignored. The order of `selected` does not matter.

- `front` / `back`: all selected ids move to the top / bottom, keeping their relative order from `order`. Unselected ids keep theirs.
- `forward`: each unbroken run of adjacent selected ids (as found in the original `order`) moves up past the one unselected id directly above it. A run already at the top stays. Runs separated by a single unselected id each still move one step, and may end up adjacent to each other.
- `backward`: the mirror image, moving down.

Examples:

- `reorder(["a","b","c","d"], ["b","a"], "forward")` → `["c","a","b","d"]`
- `reorder(["a","b","c","d"], ["a","c"], "forward")` → `["b","a","d","c"]`
- `reorder(["a","b","c","d"], ["c","a"], "front")` → `["b","d","a","c"]`

## 6. `marqueeSelect(shapes: Shape[], layers: Layer[], start: Point, end: Point, previous?: string[]): string[]`

```ts
type Shape = { id: string; layerId: string; box: Box };
type Layer = { id: string; visible: boolean; locked: boolean };
```

Returns the ids selected by dragging a rectangle from `start` to `end`. The two points are opposite corners, in any direction.

- A shape is **eligible** only if its layer exists in `layers`, is visible and is not locked. Only eligible shapes can be hit.
- If `end.x >= start.x` (left-to-right), a shape is hit only if its box lies entirely inside the rectangle; edges may coincide.
- If `end.x < start.x` (right-to-left), a shape is hit if its box overlaps or merely touches the rectangle (edge or corner).
- Without `previous`, the result is the hit ids.
- With `previous` (the current selection), hits toggle it: a hit id already in `previous` is removed, a hit id not in it is added, and other previous ids stay. Ids in `previous` that do not belong to an eligible shape are dropped.
- The result is always in the order of `shapes`.

Examples, with `layers = [{id:"L",visible:true,locked:false}]` and `shapes` being `a {x:0,y:0,width:10,height:10}` then `b {x:20,y:0,width:10,height:10}`, both on `L`:

- `marqueeSelect(shapes, layers, {x:-1,y:-1}, {x:25,y:15})` → `["a"]`
- `marqueeSelect(shapes, layers, {x:25,y:15}, {x:-1,y:-1}, ["a"])` → `["b"]`
