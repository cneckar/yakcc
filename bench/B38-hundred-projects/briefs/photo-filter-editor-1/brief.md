# Browser photo editor: core image logic

Write the core logic of a photo editor in TypeScript. Create `src/index.ts` and export from it the entry points below (you may add other files under `src/`). Use only the standard language library. Everything is pure: no DOM, canvas, files or network.

## Shared rules

```
Image = { width: number; height: number; data: number[] }
```

`data` holds RGBA pixels row by row from the top-left, 4 integers (0–255) per pixel, so its length is `width * height * 4`. In the examples, `px(r,g,b,a)` means a `data` array of those four numbers, and `A`, `B`, ... stand for distinct pixels.

- You may assume input images are valid, with width and height of at least 1.
- No function modifies its arguments. Image functions return a new image with a plain array as `data`.
- "Round" means to the nearest integer, with halves going up. "Clamp" means limit to 0–255.
- The alpha channel is never changed by adjustments, filters or convolution. Cropping and orienting move whole pixels, alpha included.

## 1. `cropImage(image, rect): Image`

`rect` is `{ x, y, width, height }` in pixel units, and may be fractional (as from a mouse drag) or extend outside the image. First expand it outwards to whole pixels: left = floor(x), top = floor(y), right = ceil(x + width), bottom = ceil(y + height) (right and bottom are exclusive). Then limit it to the image bounds and return that region.

Throw `RangeError` if `rect.width <= 0` or `rect.height <= 0`, or if the region does not overlap the image at all.

Examples, for a 3×2 image with rows `A B C` / `D E F`:
- `{x:1, y:0, width:2, height:1}` → 2×1, `B C`
- `{x:-5, y:0.5, width:6.2, height:1}` → 2×2, `A B` / `D E` (left -5, right 2, top 0, bottom 2, then limited)

## 2. `orientImage(image, options): Image`

`options` is `{ rotate?: number; flipHorizontal?: boolean; flipVertical?: boolean }`. `rotate` is in degrees clockwise, default 0. Any multiple of 90 is allowed, including negative values and values of 360 or more; anything else throws `RangeError`. Rotation is applied first, then the horizontal flip (mirror left–right), then the vertical flip (mirror top–bottom). Quarter turns swap width and height.

Examples, for the same 3×2 image `A B C` / `D E F`:
- `{rotate: 90}` → 2×3, `D A` / `E B` / `F C`
- `{rotate: -90, flipHorizontal: true}` → 2×3, `F C` / `E B` / `D A`

## 3. `adjustImage(image, adjustments): Image`

`adjustments` is `{ brightness?: number; contrast?: number; saturation?: number }`, each from -100 to 100 inclusive, default 0. A value outside that range, or `NaN`, throws `RangeError`.

For each pixel apply, in this order:
1. Brightness: each of R, G, B becomes `v + brightness * 255 / 100`.
2. Contrast: each becomes `(v - 128) * (100 + contrast) / 100 + 128`.
3. Saturation: let `L = (299*R + 587*G + 114*B) / 1000`, using the values after step 2. Each becomes `L + (v - L) * (100 + saturation) / 100`.

Clamp after each step. Round only once, after the last step.

Examples, on a 1×1 image:
- `px(100,150,250,200)` with `{brightness: 10}` → `px(126,176,255,200)`
- `px(100,150,200,255)` with `{contrast: 50}` → `px(86,161,236,255)`
- `px(255,0,0,255)` with `{saturation: -100}` → `px(76,76,76,255)`

## 4. `applyFilter(image, name, intensity = 1): Image`

`name` is one of:
- `"grayscale"`: R, G and B all become `(299*R + 587*G + 114*B) / 1000`.
- `"sepia"`: R = `(393*R + 769*G + 189*B) / 1000`, G = `(349*R + 686*G + 168*B) / 1000`, B = `(272*R + 534*G + 131*B) / 1000`, all computed from the original values.
- `"invert"`: each becomes `255 - v`.

Clamp the filtered value, then blend it with the original: `original + (filtered - original) * intensity`, and round the result (do not round before blending).

Throw `Error` for any other name, and `RangeError` if `intensity` is `NaN` or outside 0–1.

Examples, on a 1×1 image:
- `px(100,150,200,9)`, `"sepia"` → `px(192,171,134,9)`
- `px(0,100,255,255)`, `"invert"`, `0.5` → `px(128,128,128,255)`

## 5. `convolve(image, kernel, divisor?): Image`

Used for blur, sharpen and edge effects. `kernel` is a `number[][]` (rows) that must be square with an odd side length (1, 3, 5, ...), otherwise throw `RangeError`. For each pixel and each of R, G, B separately, multiply each kernel entry by the source value at the matching offset from the pixel (the top-left kernel entry matches the neighbour above and to the left; the kernel is **not** flipped), sum, divide by the divisor, clamp and round. Neighbours outside the image take the value of the nearest edge pixel. All reads come from the original image.

If `divisor` is omitted it is the sum of the kernel entries, or 1 if that sum is 0. An explicit divisor of 0 throws `RangeError`.

Examples, on a 3×1 image whose pixels are greys 30, 60, 120 (R=G=B, alpha 255):
- `[[0,0,0],[1,1,1],[0,0,0]]` → greys 40, 70, 100
- `[[0,0,0],[-1,0,1],[0,0,0]]` → greys 30, 90, 60

## 6. `fitDimensions(width, height, limits): { width: number; height: number }`

Computes the export size. `limits` is `{ maxWidth?: number; maxHeight?: number }`; a missing limit means unlimited. Keep the aspect ratio and never enlarge. If the size already fits, return it unchanged. Otherwise the side needing the greater reduction becomes exactly its limit, and the other side is `round(otherSide * limit / thatSide)`, but at least 1.

`width`, `height` and any given limit must be positive integers, otherwise throw `RangeError`.

Examples:
- `fitDimensions(4000, 3000, {maxWidth: 1000, maxHeight: 1000})` → `{width: 1000, height: 750}`
- `fitDimensions(1000, 333, {maxHeight: 100})` → `{width: 300, height: 100}`

## 7. Undo history: `createHistory`, `pushEdit`, `undoEdit`, `redoEdit`

A history is `{ past: T[]; present: T; future: T[]; limit: number }`. `past` is ordered oldest first; `future` is ordered with the next state to redo first.

- `createHistory(initial, limit = 50)` returns a history with empty `past` and `future`. `limit` is the maximum number of entries `pushEdit` keeps in `past`; it must be an integer of 0 or more, otherwise throw `RangeError`.
- `pushEdit(history, state)`: the old present is appended to `past`, `state` becomes present and `future` is emptied. If `past` then exceeds `limit`, drop the oldest entries. If `state` is identical (`Object.is`) to the present, return an equal history (redo entries are kept).
- `undoEdit(history)`: the last entry of `past` becomes present and the old present goes to the front of `future`. With empty `past`, return an equal history.
- `redoEdit(history)`: the first entry of `future` becomes present and the old present is appended to `past`. With empty `future`, return an equal history.

Examples:
- `createHistory("a")` → `{past: [], present: "a", future: [], limit: 50}`
- `createHistory(0, 2)` → `{past: [], present: 0, future: [], limit: 2}`
- With `h = createHistory(0, 2)`, pushing 1, 2, 3 in turn gives `past: [1, 2], present: 3, future: []`
- Pushing `"b"` onto `createHistory("a")` gives `past: ["a"], present: "b", future: []`
- Undoing that last result gives `past: [], present: "a", future: ["b"]`; undoing the `0,1,2,3` result gives `past: [1], present: 2, future: [3]`
- Redoing either of those two undone results restores the history from before the undo
