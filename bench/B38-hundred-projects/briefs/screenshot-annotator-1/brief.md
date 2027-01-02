# Core logic for a screenshot and annotation extension

Write the pure logic behind a browser extension that captures pages and lets users mark them up. Create `src/index.ts` and export everything below from it. Use TypeScript that Node can run by stripping types (no `enum`, `namespace` or parameter properties) and only the standard library. No DOM, network, files, clock or randomness. No function may modify its arguments.

Shared shapes: a `Point` is `{ x, y }`; a `Rect` is `{ x, y, width, height }`. Coordinates grow rightwards (x) and downwards (y).

## 1. `planCapture(pageWidth, pageHeight, viewportWidth, viewportHeight): Tile[]`

Plans how to capture a full page by scrolling and stitching viewport screenshots. All arguments must be positive integers, otherwise throw `RangeError`.

A `Tile` is `{ scrollX, scrollY, srcX, srcY, destX, destY, width, height }`: scroll to (`scrollX`, `scrollY`), take the region of the screenshot starting at (`srcX`, `srcY`) of size `width`×`height`, and draw it at (`destX`, `destY`) on the output.

The output is a grid whose `destX` values are 0, `viewportWidth`, 2×`viewportWidth`, … while below `pageWidth` (likewise vertically). Tiles do not overlap in the output and together cover the page exactly, so the last column and row may be narrower or shorter. The browser cannot scroll past the end of the page: `scrollX` is `destX`, limited to at most `pageWidth - viewportWidth` and never below 0. `srcX` is `destX - scrollX`. The same applies vertically. Tiles are returned row by row, left to right.

Examples:
- `planCapture(100, 250, 100, 100)` → three tiles, all with `scrollX: 0, srcX: 0, destX: 0, width: 100`, and with (`scrollY`, `srcY`, `destY`, `height`) = (0, 0, 0, 100), (100, 0, 100, 100), (150, 50, 200, 50).
- `planCapture(80, 60, 100, 100)` → `[{ scrollX: 0, scrollY: 0, srcX: 0, srcY: 0, destX: 0, destY: 0, width: 80, height: 60 }]`

## 2. `selectionToPixels(start, end, viewport, devicePixelRatio): Rect | null`

Turns a drag from `start` to `end` (CSS pixels) into a crop rectangle in image pixels. `viewport` is `{ width, height }` in CSS pixels. The drag may go in any direction. First limit the selection to the viewport, then multiply each of the four edges (left, right, top, bottom) by the ratio and round each with `Math.round`; width and height are the differences of the rounded edges. Return `null` if the resulting width or height is 0. Throw `RangeError` if the ratio is not a finite number above 0.

Examples:
- `selectionToPixels({x:50,y:40}, {x:10,y:10}, {width:100,height:100}, 2)` → `{ x: 20, y: 20, width: 80, height: 60 }`
- `selectionToPixels({x:-20,y:90}, {x:11,y:130}, {width:100,height:100}, 1.5)` → `{ x: 0, y: 135, width: 17, height: 15 }`
- `selectionToPixels({x:5,y:5}, {x:5,y:50}, {width:100,height:100}, 1)` → `null`

## 3. `arrowHead(from, to, size): [Point, Point] | null`

Returns the two wing end points of an arrow head whose tip is at `to`. Each wing starts at the tip, has length `size`, and makes a 30° angle with the shaft (the direction from the tip back towards `from`). If `size` exceeds the shaft length, use the shaft length. For an arrow pointing right (+x), the first point is the upper wing (smaller y) and the second the lower; this order rotates with the arrow. Round each coordinate to 2 decimals (`Math.round(n * 100) / 100`), and return 0 rather than -0. Throw `RangeError` if `size` is not a finite number above 0 (checked first). Return `null` if `from` and `to` are the same point.

Examples:
- `arrowHead({x:0,y:0}, {x:100,y:0}, 10)` → `[{ x: 91.34, y: -5 }, { x: 91.34, y: 5 }]`
- `arrowHead({x:0,y:0}, {x:0,y:10}, 50)` → `[{ x: 5, y: 1.34 }, { x: -5, y: 1.34 }]`

## 4. `hitTest(shapes, point, tolerance): string | null`

Finds which annotation a click selects. `shapes` is in drawing order (later is on top); return the `id` of the topmost shape that is hit, or `null`. `tolerance` is a non-negative distance; a distance exactly equal to it counts as a hit. Distances are straight-line (Euclidean). Shapes are:

- `{ id, type: "rect", x, y, width, height, filled }` (width and height non-negative). Hit if the point is within `tolerance` of any of its four edges; a filled rectangle is also hit anywhere inside it. An unfilled one is not hit in its interior away from the edges.
- `{ id, type: "line", from, to }`. Hit if the distance to the segment (not the infinite line) is within `tolerance`.
- `{ id, type: "path", points }`, a freehand stroke. Hit if any segment between consecutive points is within `tolerance`. A single point is hit by distance to it; an empty path is never hit. The path is not closed.

Examples, with `a = {id:"a",type:"rect",x:0,y:0,width:100,height:100,filled:true}` and `b = {id:"b",type:"line",from:{x:0,y:50},to:{x:100,y:50}}`:
- `hitTest([a, b], {x:50,y:52}, 3)` → `"b"`
- `hitTest([a, b], {x:50,y:20}, 3)` → `"a"`
- `hitTest([b], {x:110,y:50}, 3)` → `null`

## 5. Undo history: `createHistory`, `commit`, `undo`, `redo`

A history is `{ past, present, future, limit }`. `past` is ordered oldest first; `future` is ordered with the next state to redo first. States may be any values.

- `createHistory(initial, limit = 100)`: empty `past` and `future`. `limit` is the maximum length of `past` after a commit; it must be a non-negative integer, otherwise throw `RangeError`.
- `commit(history, next)`: if `next` is identical (`===`) to `present`, return the same history object. Otherwise `present` moves to the end of `past`, `next` becomes `present`, `future` is emptied, and the oldest entries are dropped so `past` is no longer than `limit`.
- `undo(history)`: the last of `past` becomes `present`, and the old `present` goes to the front of `future`. With an empty `past`, return the same object.
- `redo(history)`: the first of `future` becomes `present`, and the old `present` goes to the end of `past`. With an empty `future`, return the same object.

Examples:
- `createHistory("a")` → `{ past: [], present: "a", future: [], limit: 100 }`
- `createHistory(0, 5)` → `{ past: [], present: 0, future: [], limit: 5 }`
- `commit(createHistory("a"), "b")` → `{ past: ["a"], present: "b", future: [], limit: 100 }`
- `commit(commit(createHistory("a", 1), "b"), "c")` → `{ past: ["b"], present: "c", future: [], limit: 1 }`
- `undo(commit(createHistory("a"), "b"))` → `{ past: [], present: "a", future: ["b"], limit: 100 }`
- `undo(createHistory("a"))` → the same object that was passed in
- `redo(undo(commit(createHistory("a"), "b")))` → `{ past: ["a"], present: "b", future: [], limit: 100 }`
- `redo(createHistory("a"))` → the same object that was passed in

## 6. `pixelate(data, width, height, rect, blockSize): Uint8ClampedArray`

Redacts a region of an image. `data` is a `Uint8ClampedArray` of RGBA bytes, row by row, for a `width`×`height` image. Return a new array; pixels outside the region are unchanged. `rect` has integer values (non-negative width and height) and may extend beyond the image: only the overlapping part is processed. That overlapping part is divided into `blockSize`×`blockSize` blocks starting at its own top-left corner; blocks at its right and bottom may be smaller. Every pixel in a block gets the block's average, computed separately for each of the four channels and rounded with `Math.round`. Throw `RangeError` if `data.length` is not `width * height * 4`, or `blockSize` is not an integer of at least 1.

Examples (`data` is a 3×1 image with pixels `(0,0,0,255)`, `(11,20,30,255)`, `(100,100,100,255)`):
- `pixelate(data, 3, 1, {x:0,y:0,width:3,height:1}, 2)` → bytes `[6,10,15,255, 6,10,15,255, 100,100,100,255]`
- `pixelate(data, 3, 1, {x:1,y:0,width:10,height:10}, 5)` → bytes `[0,0,0,255, 56,60,65,255, 56,60,65,255]`

## 7. `buildFilename(template, info): string`

Builds the download name. `info` is `{ title, url, date, format }`, where `date` is a valid `Date` and `format` is `"png"` or `"jpeg"`. Apply these steps in order:

1. Replace every `{title}`, `{host}`, `{date}` and `{time}` in the template. `{host}` is the URL's hostname with one leading `www.` removed, or empty if the URL cannot be parsed. `{date}` is `YYYY-MM-DD` and `{time}` is `HH-MM-SS`, both in UTC. Other text, including unknown placeholders, stays. Inserted values are not expanded again.
2. Collapse each run of whitespace (including tabs and newlines) to one space.
3. Replace each of `\ / : * ? " < > |` and any remaining control character (codes 0–31 and 127) with `-`.
4. Collapse each run of `-` to one `-`.
5. Remove all spaces, dots and hyphens from both ends.
6. Keep at most the first 100 characters (Unicode code points), then repeat step 5.
7. If nothing is left, use `screenshot`.
8. Append `.png`, or `.jpg` for `"jpeg"`.

Examples, with `date = new Date("2026-03-05T07:08:09Z")`:
- `buildFilename("{host} {date} {time}", {title:"x", url:"https://www.example.com/a", date, format:"png"})` → `"example.com 2026-03-05 07-08-09.png"`
- `buildFilename("{title}", {title:"  A/B: test?  ", url:"nope", date, format:"jpeg"})` → `"A-B- test.jpg"`
