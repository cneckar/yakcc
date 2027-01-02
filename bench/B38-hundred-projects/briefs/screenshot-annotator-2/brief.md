# Screenshot annotator: naming, shortcuts, export sizing, labels and library cleanup

Implement the pure logic below in TypeScript. Create `src/index.ts` and export all seven functions from it. Use only the standard library. There is no UI, network, storage, clock or randomness: every function takes values and returns values, and none of them modifies its arguments.

## 1. `buildFilename(template: string, info: CaptureInfo, format: "png" | "jpeg" | "pdf", existing: string[]): string`

`CaptureInfo` is `{ title: string; url: string; timestamp: number; sequence: number }`. `timestamp` is milliseconds since the Unix epoch; `sequence` is a non-negative integer.

Placeholders in `template` (every occurrence is replaced):
- `{title}`: the title as given.
- `{host}`: the hostname of `url` (no port), with one leading `www.` removed. If the URL cannot be parsed or has no hostname, `page`.
- `{date}`: `YYYY-MM-DD` in UTC.
- `{time}`: `HH-MM-SS` (24-hour) in UTC.
- `{seq}`: the sequence number, zero-padded to at least 3 digits.

Any other text, including unknown placeholders such as `{foo}`, stays as it is. Text inserted by a placeholder is not scanned again for placeholders.

The substituted result is then cleaned, in this order:
1. Each run of whitespace (including tabs and newlines) becomes one space.
2. Each of `\ / : * ? " < > |` and each remaining control character (U+0000 to U+001F) becomes `-`.
3. Each run of two or more `-` becomes a single `-`.
4. Leading and trailing spaces and dots are removed.
5. The name is cut to at most 80 characters (Unicode code points), then trailing spaces and dots are removed again.
6. If nothing is left, the name is `screenshot`.

The extension is `.png`, `.jpg` (for `jpeg`) or `.pdf`. If name plus extension matches an entry of `existing` (ignoring case), add ` (2)` before the extension, then ` (3)`, and so on, using the first that does not match. The suffix does not count toward the 80 characters.

Examples:
- `buildFilename("{host}_{date}_{time}", { title: "x", url: "https://www.example.com:8080/a", timestamp: 0, sequence: 1 }, "png", [])` → `"example.com_1970-01-01_00-00-00.png"`
- `buildFilename("{seq} {title}", { title: "A/B:  test?", url: "", timestamp: 0, sequence: 7 }, "jpeg", ["007 a-b- test-.JPG"])` → `"007 A-B- test- (2).jpg"`

## 2. `normalizeShortcut(input: string, platform: "mac" | "other"): string`

Turns a user-typed keyboard shortcut into canonical form. The input is split on `+`; spaces around each part are ignored and matching is case-insensitive.

Modifiers and their aliases: `Ctrl` (`ctrl`, `control`), `Alt` (`alt`, `option`), `Shift` (`shift`), `Meta` (`meta`, `cmd`, `command`). `mod` means `Meta` on `mac` and `Ctrl` on `other`.

Keys: a single letter A–Z or digit 0–9 (output upper case); `F1`–`F12`; or `Space`, `Enter`, `Escape` (alias `esc`), `Delete` (alias `del`), `Up`, `Down`, `Left`, `Right` (output spelled as shown here).

The output lists modifiers in the order `Ctrl`, `Alt`, `Shift`, `Meta`, then the key, joined with `+`.

Throw an `Error` if: any part is empty or unrecognised; a modifier appears twice (after resolving aliases and `mod`); there is not exactly one key; the key is not the last part; or the key is not an F-key and none of `Ctrl`, `Alt`, `Meta` is present (`Shift` alone is not enough).

Examples:
- `normalizeShortcut("shift + mod + s", "mac")` → `"Shift+Meta+S"`
- `normalizeShortcut("Option+control+esc", "other")` → `"Ctrl+Alt+Escape"`

## 3. `fitExportSize(size: { width: number; height: number }, limits: { maxSide?: number; maxArea?: number }): { width: number; height: number; scale: number }`

Scales an image down, keeping its aspect ratio, so it fits the limits. `scale` is the largest number not above 1 such that neither scaled side exceeds `maxSide` and the scaled area does not exceed `maxArea`. An absent limit does not apply. The returned `width` and `height` are the original sides times `scale`, rounded down (a product within 0.000001 of a whole number counts as that whole number), and never less than 1. `scale` is returned unrounded.

Throw a `RangeError` if width, height or any given limit is not a positive integer.

Examples:
- `fitExportSize({ width: 4000, height: 2000 }, { maxSide: 1000 })` → `{ width: 1000, height: 500, scale: 0.25 }`
- `fitExportSize({ width: 300, height: 200 }, { maxSide: 1000, maxArea: 15000 })` → `{ width: 150, height: 100, scale: 0.5 }`

## 4. `labelTextColor(background: string): "#000000" | "#ffffff"`

Chooses black or white text for a coloured label. `background` is `#rgb`, `#rrggbb` or `#rrggbbaa` (hex digits in either case; in `#rgb` each digit is doubled). With alpha, the colour is first blended over white: each channel becomes `round(c * a/255 + 255 * (1 - a/255))`.

Relative luminance: for each channel let `s = c/255`; the linear value is `s/12.92` if `s <= 0.04045`, otherwise `((s + 0.055)/1.055) ^ 2.4`. `L = 0.2126 R + 0.7152 G + 0.0722 B`. The contrast with black is `(L + 0.05)/0.05` and with white `1.05/(L + 0.05)`. Return the colour with the higher contrast.

Any other input throws a `TypeError`.

Examples:
- `labelTextColor("#ff0")` → `"#000000"`
- `labelTextColor("#000080")` → `"#ffffff"`

## 5. `wrapLabel(text: string, maxChars: number, maxLines?: number): string[]`

Wraps annotation text into lines of at most `maxChars` characters (Unicode code points).

- `\n` (or `\r\n`) is a forced break. Each resulting paragraph is wrapped on its own; a paragraph with no words gives one empty line (so `""` gives `[""]`).
- Words are separated by runs of spaces or tabs. Lines are filled greedily, words joined by one space, with no leading or trailing spaces.
- A word longer than `maxChars` starts on a new line and is cut into pieces of `maxChars`; following words may share the line of its last piece if they fit.
- If `maxLines` is given and there are more lines, keep the first `maxLines` and mark the last kept one with `…` (one character): if that line is shorter than `maxChars`, append it; otherwise cut the line to `maxChars - 1` characters, remove trailing spaces, and append it.

Throw a `RangeError` if `maxChars`, or a given `maxLines`, is not a positive integer.

Examples:
- `wrapLabel("the quick brown fox", 10)` → `["the quick", "brown fox"]`
- `wrapLabel("abcdefgh ij", 3, 2)` → `["abc", "de…"]`

## 6. `numberSteps(markers: StepMarker[]): { id: string; label: string }[]`

`StepMarker` is `{ id: string; createdAt: number; style: "number" | "letter"; restart?: boolean }`.

Labels the step markers on a screenshot. Markers are processed, and returned, in order of `createdAt`, ties broken by `id` (plain string comparison with `<`). One counter, shared by both styles, starts at 1 and goes up by one per marker. A marker with `restart: true` resets the counter so that it gets 1 itself. `number` style shows the counter in decimal; `letter` style shows `A`–`Z`, then `AA`, `AB`, … `AZ`, `BA`, … (as spreadsheet columns).

Examples:
- `numberSteps([{ id: "b", createdAt: 2, style: "letter" }, { id: "a", createdAt: 1, style: "number" }])` → `[{ id: "a", label: "1" }, { id: "b", label: "B" }]`
- `numberSteps([{ id: "x", createdAt: 1, style: "number" }, { id: "y", createdAt: 2, style: "letter", restart: true }])` → `[{ id: "x", label: "1" }, { id: "y", label: "A" }]`

## 7. `pruneLibrary(captures: StoredCapture[], limits: { maxCount?: number; maxBytes?: number; maxAgeMs?: number }, now: number): { keep: string[]; remove: string[] }`

`StoredCapture` is `{ id: string; bytes: number; capturedAt: number; pinned: boolean }`; ids are unique.

Decides which saved screenshots to delete. Pinned captures are never removed, but they count toward the count and byte limits. An absent limit does not apply.

1. Remove every unpinned capture whose age `now - capturedAt` is greater than `maxAgeMs`.
2. Then, while the remaining captures number more than `maxCount` or total more than `maxBytes`, remove the oldest unpinned one. Stop if only pinned captures remain.

"Oldest" means smallest `capturedAt`, ties broken by smaller `id` (plain string comparison). `remove` lists all removed ids oldest first; `keep` lists the remaining ids in exactly the reverse of that ordering (newest first).

Examples, with `c = [{id:"a",bytes:50,capturedAt:1,pinned:false},{id:"b",bytes:50,capturedAt:2,pinned:true},{id:"c",bytes:50,capturedAt:3,pinned:false}]`:
- `pruneLibrary(c, { maxCount: 2 }, 10)` → `{ keep: ["c", "b"], remove: ["a"] }`
- `pruneLibrary(c, { maxBytes: 10 }, 10)` → `{ keep: ["b"], remove: ["a", "c"] }`
