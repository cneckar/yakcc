# Core logic for a batch image optimization CLI

Implement the pure logic behind a tool that resizes, converts and compresses folders of images according to a config. Nothing here reads files or touches image data: every function takes values and returns values.

Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Use only the TypeScript/JavaScript standard library. The code must run directly under Node 22 type stripping (no enums, namespaces or parameter properties; use `import type` for type-only imports and `.ts` extensions in relative imports).

## Shared definitions

- **Supported extensions:** `jpg`, `jpeg`, `png`, `webp`, `avif`, matched case-insensitively. The extension is the text after the last `.` of the file name.
- **Formats:** `"jpeg" | "png" | "webp" | "avif"`. Wherever a format is given by a user, it is case-insensitive and `jpg` means `jpeg`; the normalised value is lower case.
- **Paths** are relative, use `/` as separator, and have no leading `./`.
- All errors are thrown as `Error` (or a subclass).

## 1. `parseArgs(argv: string[])`

`argv` holds only the user's arguments. Returns `{ input, output?, config?, width?, height?, format?, quality?, dryRun }`.

| Long | Short | Value |
|---|---|---|
| `--out` | `-o` | string, returned as `output` |
| `--config` | `-c` | string |
| `--width` | `-w` | positive integer |
| `--height` | `-h` | positive integer |
| `--format` | `-f` | a format, or `keep` (also case-insensitive) |
| `--quality` | `-q` | integer 1 to 100 |
| `--dry-run` | none | flag, takes no value |

- Exactly one positional argument is required: `input`. Zero or more than one is an error. Options and the positional may come in any order.
- A value follows as the next argument. Long options also accept `--name=value`. The value is missing (an error) if there is no next argument, the next argument starts with `-`, or the text after `=` is empty.
- After a `--` argument, everything is positional.
- Integers are written with digits only (`1.5`, `1e3`, `abc` are errors).
- A repeated option takes its last value.
- Unknown options, and `--dry-run=anything`, are errors.
- Keys for options that were not given are absent from the result. `dryRun` is always present.

Examples:

- `parseArgs(["photos"])` → `{ input: "photos", dryRun: false }`
- `parseArgs(["-w", "800", "photos", "--format=JPG", "--dry-run"])` → `{ input: "photos", width: 800, format: "jpeg", dryRun: true }`

## 2. `resolveConfig(raw: unknown, overrides?: object)`

Turns parsed config file content into a complete config. Returns an object with exactly these keys:

| Key | Default | Valid values |
|---|---|---|
| `width` | `null` | positive integer or `null` |
| `height` | `null` | positive integer or `null` |
| `fit` | `"contain"` | `"contain"`, `"cover"`, `"fill"` |
| `format` | `"keep"` | a format or `"keep"` (case-insensitive, `jpg` → `jpeg`) |
| `quality` | `80` | integer 1 to 100 |
| `allowUpscale` | `false` | boolean |
| `include` | `["**/*"]` | non-empty array of non-empty strings |
| `exclude` | `[]` | array of non-empty strings (may be empty) |
| `name` | `"{name}.{ext}"` | non-empty string without `/` |

- `raw` may be `undefined` or `null` (all defaults). Otherwise it must be a plain object; arrays and primitives are errors.
- A key whose value is `undefined` counts as absent. Arrays replace the default, they are not merged.
- `overrides` may contain `width`, `height`, `format`, `quality`. Defined values take priority over `raw` and are validated the same way. Other keys in `overrides` are ignored, so the result of `parseArgs` can be passed directly.
- An unknown key in `raw` or an invalid value is an error whose message contains the key name. Invalid values in `raw` are errors even if overridden.
- Changing the returned arrays must not affect later calls.

Examples:

- `resolveConfig(undefined)` → `{ width: null, height: null, fit: "contain", format: "keep", quality: 80, allowUpscale: false, include: ["**/*"], exclude: [], name: "{name}.{ext}" }`
- `resolveConfig({ width: 600, format: "WebP" }, { width: 300 })` → the defaults above with `width: 300` and `format: "webp"`

## 3. `computeResize(source, options)`

`source` is `{ width, height }`; `options` is `{ width: number | null, height: number | null, fit, allowUpscale }` (already valid). Returns `{ resize: { width, height }, crop: null | { x, y, width, height } }`: the size to scale the image to, then the rectangle to cut out of the scaled image.

- A source dimension that is not a positive integer throws `RangeError`.
- Neither target given: `resize` is the source size.
- One target given: that side gets the target and the other keeps the aspect ratio. `fit` is ignored.
- Both given, `contain`: the largest size with the source's aspect ratio that fits inside the box.
- Both given, `fill`: exactly the target size, ignoring aspect ratio.
- Both given, `cover`: scale, keeping aspect ratio, to the smallest size that covers the box, then crop centrally to the box.
- When `allowUpscale` is false: for one target, `contain` and `cover`, the scale factor is limited to 1. For `fill`, each side is limited separately to the source's side.
- Computed sides are rounded to the nearest integer as if computed exactly (halves up), and are at least 1.
- For `cover`, each side of the crop is the smaller of the target and the scaled side. `x` and `y` are half the leftover, rounded down. `crop` is `null` if the crop size equals the scaled size. In every other mode `crop` is `null`.

Examples:

- `computeResize({ width: 4000, height: 3000 }, { width: 800, height: null, fit: "contain", allowUpscale: false })` → `{ resize: { width: 800, height: 600 }, crop: null }`
- `computeResize({ width: 4000, height: 3000 }, { width: 500, height: 500, fit: "cover", allowUpscale: false })` → `{ resize: { width: 667, height: 500 }, crop: { x: 83, y: 0, width: 500, height: 500 } }`

## 4. `filterFiles(paths: string[], include: string[], exclude: string[])`

Returns the paths to process.

- Only files with a supported extension are kept.
- Any path with a segment (folder or file name) starting with `.` is dropped.
- A path is kept if it matches at least one `include` pattern and no `exclude` pattern.
- In patterns, `*` matches any run of characters (possibly empty) other than `/`; `?` matches exactly one character other than `/`; a whole segment `**` matches zero or more whole segments (`**` only appears as a whole segment). Every other character is literal. Matching is case-sensitive and must cover the whole string.
- A pattern without `/` is matched against the file name only; a pattern with `/` against the whole path.
- The result has no duplicates and is sorted in ascending code unit order (the default `sort()`).

Examples:

- `filterFiles(["b.png", "a.JPG", "notes.txt", ".cache/x.png"], ["**/*"], [])` → `["a.JPG", "b.png"]`
- `filterFiles(["raw/a.jpg", "web/b.jpg", "web/deep/c.jpg"], ["web/**/*.jpg"], ["c.*"])` → `["web/b.jpg"]`

## 5. `planOutputs(files, config)`

`files` is an array of `{ path, width, height }`; `config` is a complete config as returned by `resolveConfig`. Returns, in the same order, one `{ input, output, format, resize, crop }` per file.

- `resize` and `crop` are as for `computeResize`.
- `format` is the config's format, or with `"keep"` the format matching the input's extension.
- `output` is the input's folder (if any) followed by the expanded `config.name` template. Tokens: `{name}` is the input file name without its last extension; `{ext}` is `jpg`, `png`, `webp` or `avif` according to the output format; `{width}` and `{height}` are the final image size (the crop size if there is a crop, otherwise the resize size). A token may appear several times. Any other `{...}` in the template is an error.
- A file with an unsupported extension is an error.
- Outputs must be unique, comparing case-insensitively. When a candidate is already taken by an earlier file, insert `-2` before its last `.` (append it if the file name has no `.`); if that is taken too, try `-3`, and so on.

Examples (`cfg = resolveConfig({ format: "webp" })`):

- `planOutputs([{ path: "a/cat.png", width: 10, height: 20 }], cfg)` → `[{ input: "a/cat.png", output: "a/cat.webp", format: "webp", resize: { width: 10, height: 20 }, crop: null }]`
- For inputs `dog.jpg` then `dog.png` (same config) the outputs are `dog.webp` and `dog-2.webp`.

## 6. `formatBytes(bytes: number)`

`bytes` is an integer; a non-finite number throws `RangeError`.

- Below 1024: `"<n> B"`.
- Otherwise use `KB`, `MB` or `GB` (steps of 1024) with exactly one decimal, halves rounded up.
- If rounding would show `1024.0` in KB or MB, use the next unit. `GB` is the largest unit.
- Negative values are the formatted absolute value with a leading `-`.

Examples: `formatBytes(512)` → `"512 B"`; `formatBytes(1536)` → `"1.5 KB"`.

## 7. `summarize(results)`

`results` is an array of `{ inputBytes: number, outputBytes: number, error?: string }`. An entry is failed if `error` is not `undefined`. Returns `{ processed, failed, inputBytes, outputBytes, savedBytes, savedPercent, line }`.

- `processed` counts successful entries, `failed` the failed ones. Byte totals include successful entries only.
- `savedBytes` is `inputBytes - outputBytes` (may be negative).
- `savedPercent` is `savedBytes / inputBytes * 100` rounded to one decimal, halves away from zero; `0` when `inputBytes` is 0.
- `line` is `"<processed> processed, <failed> failed, <in> -> <out> (<p>% saved)"`, with sizes from `formatBytes` and `<p>` with one decimal. If `savedPercent` is negative, it ends `(<absolute p>% larger)` instead.

Examples:

- `summarize([{ inputBytes: 2048, outputBytes: 1024 }, { inputBytes: 99, outputBytes: 0, error: "corrupt" }])` → `{ processed: 1, failed: 1, inputBytes: 2048, outputBytes: 1024, savedBytes: 1024, savedPercent: 50, line: "1 processed, 1 failed, 2.0 KB -> 1.0 KB (50.0% saved)" }`
- `summarize([])` → `{ processed: 0, failed: 0, inputBytes: 0, outputBytes: 0, savedBytes: 0, savedPercent: 0, line: "0 processed, 0 failed, 0 B -> 0 B (0.0% saved)" }`
