# Core logic for a batch image optimization CLI

Create `src/index.ts` (other files under `src/` are allowed) in TypeScript, using only the standard library. Export the six functions below. They are pure: they take values and return values, with no file, network, clock or randomness access, and they do not modify their arguments. The code must run under Node's built-in TypeScript type stripping (no `enum`, `namespace` or parameter properties; relative imports end in `.ts`).

## 1. `sniffImage(bytes: Uint8Array): { format: "png" | "gif" | "jpeg"; width: number; height: number } | null`

Reads the format and pixel size from the start of an image file. It never throws: anything unrecognised, truncated or malformed gives `null`, as does a width or height of 0. The input may be a view into a larger buffer.

- **PNG**: bytes 0–7 are `89 50 4E 47 0D 0A 1A 0A` and bytes 12–15 are ASCII `IHDR`. Width is the big-endian 32-bit unsigned integer at offset 16, height the one at offset 20. Nothing past offset 23 is needed.
- **GIF**: begins with ASCII `GIF87a` or `GIF89a`. Width and height are little-endian 16-bit integers at offsets 6 and 8. Nothing past offset 9 is needed.
- **JPEG**: begins with `FF D8`. From offset 2, read markers one after another. A marker is an `FF` byte, optionally followed by more `FF` fill bytes, then a marker code. If the byte where a marker should start is not `FF`, the result is `null`.
  - Codes `01` and `D0`–`D7` have no length or payload.
  - Codes `D9` and `DA` reached before a frame header give `null`.
  - Every other code is followed by a big-endian 16-bit length that counts itself and the payload; a length below 2 gives `null`.
  - Frame headers are codes `C0`–`CF` **except** `C4`, `C8` and `CC`. After the length come 1 precision byte, then height (16-bit), then width (16-bit), all big-endian. Nothing after the width is needed. The first frame header decides the result.

Examples:

- `47 49 46 38 39 61 40 01 F0 00` → `{ format: "gif", width: 320, height: 240 }`
- `FF D8 FF C0 00 11 08 00 64 00 C8` → `{ format: "jpeg", width: 200, height: 100 }`
- `00 01 02 03` → `null`

## 2. `selectFiles(paths: string[], include: string[], exclude: string[]): string[]`

Returns the paths that match at least one include pattern and no exclude pattern, in their original order, each listed once. With no include patterns the result is empty.

Paths are relative, use `/` between segments, and have no leading or trailing `/`. A pattern must match the whole path, case-sensitively.

- `*` matches zero or more characters other than `/`.
- `?` matches exactly one character other than `/`.
- `**` as a complete segment matches zero or more complete path segments, wherever it appears. So `a/**/b` matches `a/b`, and `a/**` matches `a` and `a/x/y`.
- `{x,y,z}` matches any one of the comma-separated alternatives. Alternatives may be empty and may contain `*` and `?`, but not `/`.
- Every other character is literal (including `.`, `(`, `+`, `[`). A comma outside braces is literal.
- **Hidden segments**: a path segment starting with `.` is matched only by a pattern segment whose first character is a literal `.`. Wildcards, braces and `**` never match it otherwise.

An `Error` is thrown if any include or exclude pattern (even when `paths` is empty) has `**` that is not a complete segment, an unmatched `{` or `}`, nested braces, or a `/` inside braces.

Examples:

- `selectFiles(["a.jpg", "img/b.png", "img/raw/c.jpg"], ["**/*.{jpg,png}"], ["**/raw/**"])` → `["a.jpg", "img/b.png"]`
- `selectFiles([".cache/a.png", "b1.png", "b12.png"], ["**/b?.png", "**/a.png"], [])` → `["b1.png"]`

## 3. `planVariants(source: { width: number; height: number }, widths: number[]): { width: number; height: number }[]`

Plans the sizes of responsive variants of one image. Images are never enlarged: requested widths larger than the source width are dropped, and if at least one was dropped, the source width is included in their place. Widths are unique and sorted ascending. Each height keeps the aspect ratio: `source.height * width / source.width`, rounded to the nearest integer (halves up), and at least 1. An empty `widths` gives an empty result.

A `RangeError` is thrown unless the source dimensions and every requested width are positive integers.

Examples:

- `planVariants({ width: 1000, height: 500 }, [800, 400, 1600, 2000, 400])` → `[{ width: 400, height: 200 }, { width: 800, height: 400 }, { width: 1000, height: 500 }]`
- `planVariants({ width: 400, height: 301 }, [200])` → `[{ width: 200, height: 151 }]`

## 4. `findQuality(sizeAt: (quality: number) => number, options: { maxBytes: number; minQuality: number; maxQuality: number }): { quality: number; bytes: number; withinBudget: boolean }`

Finds the highest integer quality from `minQuality` to `maxQuality` (inclusive) whose encoded size is at most `maxBytes`. `sizeAt(q)` returns the encoded size at quality `q`; it never decreases as `q` rises. Encoding is expensive: `sizeAt` must be called no more than 8 times per `findQuality` call, never twice with the same quality, and never outside the range.

If a quality fits, return it with its size and `withinBudget: true`. If none fits, return `minQuality`, its size and `withinBudget: false`.

A `RangeError` is thrown, without calling `sizeAt`, unless `minQuality` and `maxQuality` are integers with `1 <= minQuality <= maxQuality <= 100` and `maxBytes` is a finite number `>= 0`.

Examples:

- `findQuality(q => q * 100, { maxBytes: 7550, minQuality: 1, maxQuality: 100 })` → `{ quality: 75, bytes: 7500, withinBudget: true }`
- `findQuality(q => q * 100, { maxBytes: 10, minQuality: 40, maxQuality: 90 })` → `{ quality: 40, bytes: 4000, withinBudget: false }`

## 5. `planIncremental(sources, manifest, configKey, existingOutputs)`

```ts
sources: { path: string; hash: string }[]
manifest: Record<string, { hash: string; configKey: string; outputs: string[] }>  // keyed by source path
configKey: string
existingOutputs: string[]
returns: {
  process: { path: string; reason: "new" | "changed" | "config" | "missing-output" }[];
  skip: string[];
  remove: string[];
}
```

Decides what an incremental run must do. Each source goes into `process` or `skip`, in `sources` order. It is processed for the first of these reasons that applies:

1. `new`: the manifest has no entry (own key) for its path;
2. `changed`: the entry's hash differs;
3. `config`: the entry's `configKey` differs from the current one;
4. `missing-output`: any of the entry's outputs is not in `existingOutputs`.

Otherwise its path goes into `skip`.

`remove` lists stale files: outputs of manifest entries whose path is no longer among the sources, limited to those present in `existingOutputs`, and excluding any output that is also listed by the entry of a current source. It has no duplicates and is sorted in ascending UTF-16 code unit order (the default string sort).

An `Error` is thrown if two sources have the same path.

Examples:

- `planIncremental([{ path: "a.png", hash: "1" }, { path: "b.png", hash: "2" }], { "a.png": { hash: "1", configKey: "k", outputs: ["a.webp"] }, "old.png": { hash: "9", configKey: "k", outputs: ["old.webp"] } }, "k", ["a.webp", "old.webp"])` → `{ process: [{ path: "b.png", reason: "new" }], skip: ["a.png"], remove: ["old.webp"] }`
- `planIncremental([{ path: "a.png", hash: "2" }], { "a.png": { hash: "1", configKey: "old", outputs: ["a.webp"] } }, "k", [])` → `{ process: [{ path: "a.png", reason: "changed" }], skip: [], remove: [] }`

## 6. `scheduleBatch(jobs, options)`

```ts
jobs: { id: string; memoryMb: number; durationMs: number }[]
options: { workers: number; memoryLimitMb: number }
returns: {
  timeline: { id: string; worker: number; start: number; end: number }[];
  makespanMs: number;
}
```

Simulates running the jobs on `workers` parallel workers (numbered from 0) under a shared memory limit.

- Time starts at 0. At time 0, and again each time one or more jobs finish, first release the workers and memory of **all** jobs ending at that instant, then start new jobs.
- To start jobs, go through the waiting jobs in input order and start each one that can start now. A job that cannot start does not block later ones.
- A job can start if a worker is free and the memory of the running jobs plus its own is at most `memoryLimitMb`. It takes the lowest-numbered free worker.
- A job whose `memoryMb` alone exceeds the limit can start only when nothing is running, and nothing else may start while it runs.
- `end` is `start + durationMs`.

`timeline` lists jobs in the order they were started. `makespanMs` is the largest `end`, or 0 with no jobs.

A `RangeError` is thrown unless `workers` is a positive integer, `memoryLimitMb` is a finite number above 0, every `memoryMb` is a finite number `>= 0`, and every `durationMs` is a positive integer. An `Error` is thrown for duplicate ids.

Examples:

- `scheduleBatch([{ id: "a", memoryMb: 60, durationMs: 10 }, { id: "b", memoryMb: 60, durationMs: 5 }, { id: "c", memoryMb: 30, durationMs: 4 }], { workers: 2, memoryLimitMb: 100 })` → `{ timeline: [{ id: "a", worker: 0, start: 0, end: 10 }, { id: "c", worker: 1, start: 0, end: 4 }, { id: "b", worker: 0, start: 10, end: 15 }], makespanMs: 15 }`
- `scheduleBatch([{ id: "x", memoryMb: 500, durationMs: 3 }, { id: "y", memoryMb: 1, durationMs: 2 }], { workers: 4, memoryLimitMb: 100 })` → `{ timeline: [{ id: "x", worker: 0, start: 0, end: 3 }, { id: "y", worker: 0, start: 3, end: 5 }], makespanMs: 5 }`
