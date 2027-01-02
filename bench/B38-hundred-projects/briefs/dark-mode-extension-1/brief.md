# Core logic for a dark mode and page restyling extension

Implement the logic below in TypeScript, in `src/index.ts`, and export the eight functions and their types from it. Use only the standard library. All functions are pure and must not mutate their arguments.

```ts
type Rgba = { r: number; g: number; b: number; a: number }; // r,g,b: integers 0-255; a: 0-1
type Role = "background" | "text" | "border";
type Settings = { enabled: boolean; brightness: number; contrast: number };
type SiteRule = { pattern: string; settings: Partial<Settings> };
type UserStyle = { id: string; patterns: string[]; css: string; enabled: boolean };
```

## 1. `parseColor(input: string): Rgba | null`

Surrounding whitespace is ignored and matching is case-insensitive. Accepted forms:

- Hex: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`. In the short forms each digit is doubled. The alpha byte is divided by 255.
- `rgb(r, g, b)` (exactly three arguments) and `rgba(r, g, b, a)` (exactly four), comma separated, with optional whitespace around each argument and none between the name and `(`. `r`, `g`, `b` are unsigned integers 0-255. `a` is an unsigned decimal from 0 to 1 (such as `0`, `1`, `0.5`, `.5`).
- Keywords: `black` #000000, `white` #ffffff, `red` #ff0000, `green` #008000, `blue` #0000ff, `gray` #808080, and `transparent` (0, 0, 0 with alpha 0).

Without an alpha, `a` is 1. Anything else, including out-of-range values, returns `null`.

Examples:
- `parseColor("#0F8")` → `{ r: 0, g: 255, b: 136, a: 1 }`
- `parseColor("rgba(10, 20, 30, .5)")` → `{ r: 10, g: 20, b: 30, a: 0.5 }`
- `parseColor("rgb(256, 0, 0)")` → `null`

## 2. `transformColor(color: string, role: Role): string | null`

Converts a light-theme colour to its dark-theme equivalent. Returns `null` if `parseColor` would reject `color`.

Work in HSL. Hue and saturation are kept; only lightness L (0-1) changes:

- `background`: if L > 0.5, the new L is the larger of `1 - L` and `0.08`; otherwise unchanged.
- `text`: if L < 0.5, the new L is the smaller of `1 - L` and `0.88`; otherwise unchanged.
- `border`: the new L is always `1 - L`.

Convert back to RGB, rounding each channel to the nearest integer. Alpha is unchanged.

Output format: round alpha to 2 decimals. If the rounded alpha is 1, return lowercase `#rrggbb`. Otherwise return `rgba(r, g, b, a)` with a comma and one space between values and alpha written as the shortest form of the number (`0.5`, `0`).

Examples:
- `transformColor("white", "background")` → `"#141414"`
- `transformColor("#000080", "text")` → `"#7f7fff"`
- `transformColor("rgba(255, 204, 204, 0.5)", "background")` → `"rgba(51, 0, 0, 0.5)"`

## 3. `contrastRatio(a: string, b: string): number`

The WCAG 2.x contrast ratio of two colours, based on their relative luminance, rounded to 2 decimals. Argument order does not matter and alpha is ignored. Throws an `Error` if either colour cannot be parsed.

Examples:
- `contrastRatio("black", "white")` → `21`
- `contrastRatio("#fff", "#777")` → `4.48`

## 4. `rewriteDeclarations(css: string): string`

Rewrites the colours in a CSS declaration list (the inside of a rule, without braces). You may assume no value contains `;`.

- Split on `;`. Split each piece at its first `:` into property and value, and trim both. Drop pieces with no `:`, an empty property, or an empty value.
- Property names are output in lowercase.
- Roles by property (case-insensitive): `color` is `text`; `background` and `background-color` are `background`; `border-color`, `border-top-color`, `border-right-color`, `border-bottom-color`, `border-left-color` and `outline-color` are `border`.
- For those properties, if the whole value is a colour accepted by `parseColor`, optionally followed by `!important` (any case, whitespace before it optional), replace the colour with the `transformColor` result. A rewritten `!important` value is output as the colour, one space, `!important`.
- All other values (other properties, gradients, `var(...)`, shorthands with several parts) are kept as they were, trimmed.
- Join the results as `property: value` with `"; "`, with no trailing semicolon. No declarations gives `""`.

Examples:
- `rewriteDeclarations("Color: black; margin: 0;")` → `"color: #e0e0e0; margin: 0"`
- `rewriteDeclarations("background:#FFF!IMPORTANT; border: 1px solid red")` → `"background: #141414 !important; border: 1px solid red"`

## 5. `matchesPattern(pattern: string, url: string): boolean`

A pattern is `*`, or a host optionally followed by a path (`example.com`, `*.example.com/docs`).

- Only valid `http:` and `https:` URLs can match. Anything else returns `false`, even for `*`.
- `*` matches every such URL.
- `example.com` matches only that exact host. `*.example.com` matches `example.com` and any subdomain at any depth.
- Hosts compare case-insensitively. The URL's port, query and fragment are ignored.
- A pattern path matches whole segments, case-sensitively: `/docs` matches `/docs` and `/docs/a`, but not `/docsa`. A trailing `/` on the pattern path is ignored, and a path of just `/` matches every path.

Examples:
- `matchesPattern("*.example.com", "https://a.b.example.com/x")` → `true`
- `matchesPattern("example.com/docs", "https://example.com/docsa")` → `false`

## 6. `resolveSettings(url: string, defaults: Settings, rules: SiteRule[]): Settings`

Start from `defaults`, then apply every rule whose pattern matches `url` (as in section 5), from least to most specific. Each rule overrides only the keys it provides.

Specificity is compared in this order:
1. `*` is lowest, then `*.` wildcard hosts, then exact hosts.
2. Within the same kind, more host labels (dot-separated parts, not counting `*`) is more specific.
3. Then more non-empty path segments is more specific.

Equally specific rules apply in array order, so the later one wins. Finally, clamp `brightness` and `contrast` of the result to the range 50-150 (this also applies to values from `defaults`).

Examples, with `d = { enabled: true, brightness: 100, contrast: 100 }`:
- `resolveSettings("https://news.example.com/", d, [{ pattern: "news.example.com", settings: { enabled: false } }, { pattern: "*.example.com", settings: { enabled: true, contrast: 120 } }])` → `{ enabled: false, brightness: 100, contrast: 120 }`
- `resolveSettings("https://a.org/", d, [{ pattern: "*", settings: { brightness: 400 } }])` → `{ enabled: true, brightness: 150, contrast: 100 }`

## 7. `buildStylesheet(url: string, styles: UserStyle[]): string`

Builds the CSS to inject into a page. Include each style that is enabled, has at least one pattern matching `url`, and has `css` that is not blank. Keep array order. Each included style appears once, as `/* <id> */`, a newline, then its trimmed `css`. Separate blocks with one blank line (`"\n\n"`). If nothing is included, return `""`.

Examples:
- `buildStylesheet("https://a.org/", [{ id: "x", patterns: ["a.org"], css: " p{} ", enabled: true }])` → `"/* x */\np{}"`
- `buildStylesheet("https://a.org/", [{ id: "y", patterns: ["b.org"], css: "p{}", enabled: true }])` → `""`

## 8. `isScheduleActive(now: string, start: string, end: string): boolean`

Says whether automatic dark mode is on at time `now`. All three are 24-hour `HH:MM` strings, two digits each, from `00:00` to `23:59`; any other string throws a `RangeError`.

The window includes `start` and excludes `end`. If `start` is later than `end`, it runs past midnight. If they are equal, it is always active.

Examples:
- `isScheduleActive("23:30", "20:00", "07:00")` → `true`
- `isScheduleActive("07:00", "20:00", "07:00")` → `false`
