# File service core: naming, type detection, download headers and thumbnail planning

Implement six pure functions in TypeScript and export them from `src/index.ts` (you may add other files under `src/`). Use only the language's standard library. Nothing here touches the network, disk, clock or randomness: every function takes values and returns a value, and must not modify its arguments. Inputs have the stated types; only the errors described below need to be raised.

"Character" below means a Unicode code point.

## 1. `sanitizeFilename(name: string): string`

Turns a client-supplied filename into a safe one. Apply these steps in order:

1. Keep only the part after the last `/` or `\`.
2. Remove the control characters U+0000–U+001F and U+007F (this includes tab and newline; they are removed, not replaced).
3. Replace each of `<` `>` `:` `"` `|` `?` `*` with `_`.
4. Collapse each run of spaces (U+0020) into one space.
5. Remove all leading and trailing spaces and dots, in any mixture.
6. If nothing is left, the result is `file`.
7. Limit the result to 100 characters. The *extension* is the last `.` and everything after it, provided that dot is not the first character and the extension, dot included, is at most 10 characters. If the name is longer than 100 characters and has such an extension, keep the extension and cut the part before it so the total is 100. Otherwise keep the first 100 characters. In both cases remove any trailing spaces and dots from the part that was cut, before re-attaching the extension (so the result may be shorter than 100).

Examples:

- `sanitizeFilename("../../etc/pass?wd")` → `"pass_wd"`
- `sanitizeFilename("  ..my   photo.jpg. ")` → `"my photo.jpg"`
- `sanitizeFilename("docs/")` → `"file"`

## 2. `dedupeFilename(name: string, existing: readonly string[]): string`

Picks a name that does not clash with names already stored. Names clash if they are equal after `toLowerCase()`.

- If `name` clashes with nothing, return it unchanged.
- Otherwise split it into a stem and an extension. The extension starts at the last `.`, unless there is no dot or the only such dot is the first character, in which case the extension is empty. (There is no length limit on the extension here.)
- If the stem ends with a space followed by `(n)`, where `n` is a positive integer without leading zeros, remove that suffix and start counting at `n + 1`. Otherwise start counting at 1.
- Return the first of `stem (k)extension`, for k counting upwards, that clashes with nothing. The original letter case of the stem and extension is preserved.

Examples:

- `dedupeFilename("Report.pdf", ["report.pdf", "report (1).pdf"])` → `"Report (2).pdf"`
- `dedupeFilename("a (3).txt", ["a (3).txt"])` → `"a (4).txt"`
- `dedupeFilename(".env", [".env"])` → `".env (1)"`

## 3. `detectType(bytes: Uint8Array): string | null`

Identifies a file from its leading bytes. Return `null` if none of these match, including when there are too few bytes for a signature.

| Leading bytes | Result |
|---|---|
| `89 50 4E 47 0D 0A 1A 0A` | `image/png` |
| `FF D8 FF` | `image/jpeg` |
| ASCII `GIF87a` or `GIF89a` | `image/gif` |
| ASCII `RIFF`, any 4 bytes, ASCII `WEBP` | `image/webp` |
| ASCII `%PDF-` | `application/pdf` |
| `50 4B 03 04` | `application/zip` |
| any 4 bytes, ASCII `ftyp`, then a 4-byte brand | see below |

For `ftyp` files at least 12 bytes are required. Brand `avif` gives `image/avif`, brand `qt  ` (q, t, two spaces) gives `video/quicktime`, and any other brand gives `video/mp4`.

Examples:

- `detectType(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0]))` → `"image/jpeg"`
- `detectType(new TextEncoder().encode("hello"))` → `null`

## 4. `parseRange(header: string | null, size: number): RangeResult`

```
RangeResult = { status: 200 } | { status: 206, start: number, end: number } | { status: 416 }
```

Interprets the `Range` header of a download request for a file of `size` bytes (a non-negative integer). `start` and `end` are inclusive byte positions. Return objects with exactly the properties shown.

The only understood forms are `bytes=a-b`, `bytes=a-` and `bytes=-n`, where `a`, `b`, `n` are one or more decimal digits. The match is exact and case-sensitive, with no spaces anywhere. A `null` header, or any other text (another unit, several comma-separated ranges, and so on), is ignored: status 200. So is `a-b` with `b < a`, whatever the size.

- `a-b`: 416 if `a >= size`; otherwise 206 from `a` to the smaller of `b` and `size - 1`.
- `a-`: 416 if `a >= size`; otherwise 206 from `a` to `size - 1`.
- `-n` (the last `n` bytes): 416 if `n` is 0 or `size` is 0; otherwise 206 ending at `size - 1` and starting at `size - n`, or at 0 if `n` exceeds `size`.

Examples:

- `parseRange("bytes=0-499", 1000)` → `{ status: 206, start: 0, end: 499 }`
- `parseRange("bytes=1000-", 1000)` → `{ status: 416 }`
- `parseRange("bytes=0-1,4-5", 1000)` → `{ status: 200 }`

## 5. `contentDisposition(filename: string, type: "inline" | "attachment"): string`

Builds the `Content-Disposition` header value for a download. `filename` is well-formed Unicode.

The *fallback name* is `filename` with every character outside U+0020–U+007E, and also every `"` and `\`, replaced by one `_` each (a character such as an emoji becomes a single `_`). The value is `<type>; filename="<fallback>"`.

If the fallback differs from `filename`, append `; filename*=UTF-8''<encoded>`, where `<encoded>` is the original filename as UTF-8 bytes. Bytes that are ASCII letters, digits, or one of ``! # $ & + - . ^ _ ` | ~`` are written as themselves; every other byte is written as `%` and two uppercase hex digits.

Examples:

- `contentDisposition("my file.txt", "attachment")` → `attachment; filename="my file.txt"`
- `contentDisposition("résumé (1).pdf", "inline")` → `inline; filename="r_sum_ (1).pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%281%29.pdf`

## 6. `planThumbnail(source, box): ThumbnailPlan`

```
source: { width: number, height: number, orientation: number }   // stored pixel size and EXIF orientation
box:    { width: number, height: number }                        // wanted thumbnail size
ThumbnailPlan = {
  rotate: 0 | 90 | 180 | 270,
  flip: boolean,
  crop: { x: number, y: number, width: number, height: number },
  output: { width: number, height: number }
}
```

Plans a thumbnail that fills the box, cropping the excess equally from both sides.

Throw a `RangeError` if any of the four widths and heights is not a positive integer, or if `orientation` is not an integer from 1 to 8.

`flip` (mirror horizontally, applied first) and `rotate` (degrees clockwise, applied second) turn the stored image upright:

| orientation | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| rotate | 0 | 0 | 180 | 180 | 270 | 90 | 90 | 270 |
| flip | false | true | false | true | true | false | true | false |

For orientations 5–8 the upright image's width and height are the stored ones swapped. Everything below refers to the upright image, of size W × H, and a box of size bw × bh.

- If the image is relatively wider than the box (`W * bh > H * bw`), the crop keeps the full height H, and its width is `H * bw / bh` rounded to the nearest integer (halves up), at least 1.
- Otherwise the crop keeps the full width W, and its height is `W * bh / bw`, rounded the same way, at least 1.
- `x` is `(W - crop width) / 2` rounded down; `y` is `(H - crop height) / 2` rounded down.
- `output` is the box size if the crop is at least as large as the box in both dimensions. Otherwise, to avoid enlarging, `output` is the crop's size.

Examples:

- `planThumbnail({ width: 4000, height: 3000, orientation: 1 }, { width: 200, height: 200 })` → `{ rotate: 0, flip: false, crop: { x: 500, y: 0, width: 3000, height: 3000 }, output: { width: 200, height: 200 } }`
- `planThumbnail({ width: 100, height: 60, orientation: 6 }, { width: 200, height: 100 })` → `{ rotate: 90, flip: false, crop: { x: 0, y: 35, width: 60, height: 30 }, output: { width: 60, height: 30 } }`
