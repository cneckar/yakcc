# Site rules and style resolution for a dark mode extension

Implement the logic that decides, for a given page address, whether dark mode is on, which theme settings apply, what CSS filter they produce and which user styles are injected. Create `src/index.ts` (TypeScript; you may add more files under `src/`). Use only the standard library. All functions are pure: they never modify their arguments and read no clock, storage or network.

## Shared definitions

**Web URL.** A string that parses as a URL with the `http:` or `https:` protocol, and whose parsed hostname consists of one or more non-empty labels of ASCII letters, digits and hyphens separated by dots. Anything else (unparseable text, `file:`, `about:`, IPv6 hosts, hostnames with a trailing dot or underscore, and so on) is not a web URL. Use the hostname and pathname as the standard URL parser reports them. Port, credentials, query and fragment never affect matching.

**Site pattern.** `host` or `host/path`.

- `host` follows the same label rule as above, optionally prefixed with `*.`.
- A plain host matches only that exact host (`example.com` does not match `www.example.com`).
- `*.example.com` matches any subdomain at any depth, but not `example.com` itself.
- Hosts compare case-insensitively.
- The optional path starts at the first `/`. It matches on whole segments and is case-sensitive: `/docs` matches `/docs`, `/docs/` and `/docs/a`, but not `/docsx` or `/Docs`.
- Trailing slashes on a pattern path are ignored, so `a.com/` equals `a.com` and `a.com/docs/` equals `a.com/docs`.
- The path is compared as written with the URL's pathname (no extra encoding or decoding).

A pattern is **invalid** if it is empty, contains whitespace, `?` or `#`, contains `://`, has a port, has a `*` anywhere other than the leading `*.`, or has a host that breaks the label rule.

## Entry points

### `matchesPattern(pattern: string, url: string): boolean`

Whether the pattern matches the URL. Throws an `Error` for an invalid pattern, whatever the URL is. For a valid pattern and a URL that is not a web URL, returns `false`.

- `matchesPattern("example.com/docs", "https://EXAMPLE.com:8080/docs/intro?x=1")` → `true`
- `matchesPattern("*.example.com", "https://example.com/")` → `false`

### `isDarkModeEnabled(config: SiteConfig, url: string): boolean`

```ts
interface SiteConfig {
  enabled: boolean;               // master switch
  mode: "all-except" | "only";
  sites: string[];                // site patterns, all valid
}
```

Returns `false` if `enabled` is false or the URL is not a web URL. Otherwise, in `"all-except"` mode the result is `true` unless some pattern in `sites` matches; in `"only"` mode it is `true` only if some pattern matches.

- `isDarkModeEnabled({enabled: true, mode: "all-except", sites: ["a.com"]}, "https://a.com/x")` → `false`
- `isDarkModeEnabled({enabled: true, mode: "only", sites: ["a.com"]}, "https://a.com/x")` → `true`

### `toggleSite(config: SiteConfig, url: string): SiteConfig`

The user's "toggle this site" button. Returns a new config. If any patterns in `sites` match the URL, all of them are removed (the rest keep their order). If none match, the URL's hostname (lowercase, no path) is appended. `enabled` and `mode` are unchanged, and toggling works even when `enabled` is false. For a non-web URL the result has the same contents as the input.

- `toggleSite({enabled: true, mode: "only", sites: ["b.com"]}, "https://A.com/page")` → `{enabled: true, mode: "only", sites: ["b.com", "a.com"]}`
- `toggleSite({enabled: true, mode: "only", sites: ["a.com", "b.com", "a.com/page"]}, "https://a.com/page")` → `{enabled: true, mode: "only", sites: ["b.com"]}`

### `resolveTheme(base: Theme, overrides: Override[], url: string): Theme`

```ts
interface Theme {
  invert: boolean;
  brightness: number;
  contrast: number;
  grayscale: number;
  sepia: number;
}
interface Override {
  pattern: string;          // a valid site pattern
  theme: Partial<Theme>;    // only the fields it changes
}
```

Returns a new theme: `base` with every matching override applied. Overrides are applied from least to most specific, each replacing only the fields it contains, so the most specific override wins for each field. Specificity is decided in this order:

1. A plain host is more specific than a `*.` host.
2. Then, a host with more labels (not counting `*`) is more specific.
3. Then, a path with more segments is more specific (no path has zero).
4. If still tied, the one later in the array is more specific.

For a non-web URL the result equals `base`.

With `base = {invert: true, brightness: 100, contrast: 100, grayscale: 0, sepia: 0}`:

- `resolveTheme(base, [{pattern: "a.com", theme: {brightness: 80}}, {pattern: "*.a.com", theme: {brightness: 50}}], "https://a.com/")` → `{invert: true, brightness: 80, contrast: 100, grayscale: 0, sepia: 0}`
- `resolveTheme(base, [{pattern: "a.com/x", theme: {sepia: 30}}, {pattern: "a.com", theme: {sepia: 10, contrast: 90}}], "https://a.com/x/y")` → `{invert: true, brightness: 100, contrast: 90, grayscale: 0, sepia: 30}`

### `buildFilter(theme: Theme): string`

Builds a CSS `filter` value. The parts, separated by single spaces and in this order, are:

1. `invert(100%) hue-rotate(180deg)` if `invert` is true
2. `brightness(N%)`
3. `contrast(N%)`
4. `grayscale(N%)`
5. `sepia(N%)`

`brightness` and `contrast` are clamped to 0–200; `grayscale` and `sepia` to 0–100. Each is then rounded to the nearest integer (halves round up). A part is omitted if its resulting value is the neutral one: 100 for brightness and contrast, 0 for grayscale and sepia. If no parts remain, return `"none"`. If any of the four numbers is `NaN` or infinite, throw a `RangeError`.

- `buildFilter({invert: true, brightness: 90, contrast: 100, grayscale: 0, sepia: 10})` → `"invert(100%) hue-rotate(180deg) brightness(90%) sepia(10%)"`
- `buildFilter({invert: false, brightness: 250, contrast: 99.5, grayscale: -5, sepia: 0})` → `"brightness(200%)"`

### `isScheduleActive(schedule: {start: string; end: string}, minuteOfDay: number): boolean`

Whether automatic dark mode is active at `minuteOfDay` (minutes since midnight). `start` and `end` are 24-hour times written exactly as `HH:MM` (`00:00`–`23:59`). The start minute is included and the end minute excluded. If `start` is later than `end`, the period wraps past midnight. If they are equal, the schedule is never active. Throws an `Error` for a badly formed time, and a `RangeError` if `minuteOfDay` is not an integer from 0 to 1439.

- `isScheduleActive({start: "20:00", end: "07:00"}, 60)` → `true`
- `isScheduleActive({start: "09:00", end: "17:00"}, 1020)` → `false`

### `composeUserCss(styles: UserStyle[], url: string): string`

```ts
interface UserStyle {
  id: string;
  patterns: string[];    // valid site patterns; empty means every web URL
  css: string;
  enabled: boolean;
  priority?: number;     // default 0
}
```

Selects the enabled styles that apply to the URL (any one pattern matching is enough; each style appears at most once) and whose `css` is not empty after trimming whitespace. They are ordered by ascending `priority`, keeping array order among equals, so higher priority comes later and wins in the cascade. Each becomes `/* ID */` (where `ID` is the style's `id`), a newline, then the trimmed CSS. Blocks are joined by one blank line, with no trailing newline. Returns `""` if nothing applies or the URL is not a web URL.

- `composeUserCss([{id: "b", patterns: [], css: " p{} ", enabled: true, priority: 5}, {id: "a", patterns: ["x.com"], css: "a{}", enabled: true}], "https://x.com")` → `"/* a */\na{}\n\n/* b */\np{}"`
- `composeUserCss([{id: "a", patterns: ["x.com"], css: "a{}", enabled: false}], "https://x.com")` → `""`
