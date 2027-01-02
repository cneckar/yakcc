# Core logic for a tab and session manager

Implement the pure logic behind a browser tab and session manager: normalising URLs, finding duplicates, grouping, searching, choosing tabs to suspend, and saving and restoring sessions.

Create `src/index.ts`, exporting the functions below (other files under `src/` are allowed; import them with their `.ts` extension). Use only the TypeScript/JavaScript standard library, including the global `URL` class. The code must run under Node's built-in type stripping, so do not use enums, namespaces or constructor parameter properties. No function may modify its arguments.

## Shared definitions

```ts
interface Tab {
  id: number;          // unique
  windowId: number;
  index: number;       // position within its window
  url: string;
  title: string;
  pinned: boolean;
  active: boolean;
  audible: boolean;
  suspended: boolean;
  lastAccessed: number; // milliseconds
}
```

A **web URL** is a string that the standard `URL` class parses with protocol `http:` or `https:`. Anything else, including unparseable text, is not a web URL. "Host" means the parsed `hostname`. String ordering means plain code-unit order (not locale-aware).

In the examples, `tab(id, {...})` stands for a `Tab` with that id and the defaults `windowId: 1, index: 0, url: "https://example.com/", title: "", pinned: false, active: false, audible: false, suspended: false, lastAccessed: 0`, overridden by the given fields.

## 1. `normalizeUrl(url: string): string`

Produces the key used to decide whether two URLs are the same page. Leading and trailing whitespace is ignored. If the remaining text is not a web URL, return the trimmed text unchanged.

For a web URL, build `protocol//host[:port]path[?query]` from the parsed URL (so scheme and host are lower case and default ports disappear), where:
- user name, password and fragment are dropped;
- one leading `www.` is removed from the host;
- all trailing `/` characters are removed from the path (the root path becomes empty);
- the query is split on `&` and empty pieces are discarded. A piece's name is the text before its first `=` (the whole piece if there is none). Pieces whose name starts with `utm_`, or equals `fbclid` or `gclid`, are removed (these checks ignore case). The rest are ordered by name; pieces with equal names keep their original order. Pieces are kept as the parsed URL writes them, with no further decoding or encoding. If none remain, there is no `?`.

`http` and `https` URLs stay different.

Examples:
- `normalizeUrl("HTTPS://WWW.Example.com:443/Docs/?utm_source=x&b=2&a=1#top")` → `"https://example.com/Docs?a=1&b=2"`
- `normalizeUrl("http://example.com:8080/?fbclid=abc")` → `"http://example.com:8080"`
- `normalizeUrl("  chrome://settings/  ")` → `"chrome://settings/"`

## 2. `findDuplicates(tabs: Tab[]): { url: string; keepId: number; closeIds: number[] }[]`

Tabs are duplicates when their `normalizeUrl` results are equal, across all windows. In each set of duplicates one tab is kept, chosen by these criteria in turn: pinned over unpinned; active over inactive; larger `lastAccessed`; smaller `id`. `closeIds` lists the other tabs of the set in input order, except that pinned tabs are never listed. Sets with nothing to close are omitted. `url` is the normalised URL. Results are ordered by where each set's first tab appears in the input.

Examples:
- `findDuplicates([tab(1, {url: "https://a.com/x", lastAccessed: 5}), tab(2, {url: "https://www.a.com/x/", lastAccessed: 9})])` → `[{url: "https://a.com/x", keepId: 2, closeIds: [1]}]`
- `findDuplicates([tab(1, {url: "https://a.com", pinned: true}), tab(2, {url: "https://a.com", pinned: true})])` → `[]`

## 3. `groupByDomain(tabs: Tab[]): { domain: string; tabIds: number[] }[]`

A web URL's domain is its host with one leading `www.` removed; other subdomains stay distinct. All non-web tabs go in the group `"other"`. Within a group, ids are ordered by `windowId`, then `index`. Groups are ordered by number of tabs, largest first, then by domain name; `"other"` is always last, whatever its size.

Examples:
- `groupByDomain([tab(1, {url: "https://b.com/"}), tab(2, {url: "https://www.a.com/", index: 2}), tab(3, {url: "https://a.com/q", index: 1})])` → `[{domain: "a.com", tabIds: [3, 2]}, {domain: "b.com", tabIds: [1]}]`
- `groupByDomain([tab(1, {url: "about:blank"}), tab(2, {url: "about:config", index: 1}), tab(3, {url: "https://z.org"})])` → `[{domain: "z.org", tabIds: [3]}, {domain: "other", tabIds: [1, 2]}]`

## 4. `searchTabs(tabs: Tab[], query: string, limit?: number): Tab[]`

The query is split on whitespace into terms; all matching ignores case and is by substring against `title` and the raw `url`.
- A term starting with `-` excludes every tab whose title or URL contains the rest of the term. A lone `-` is ignored.
- Every other term must be found in the title or the URL. Each scores, once, the best of: 3 if some occurrence in the title starts a word (it is at the start of the title, or the preceding character is not an ASCII letter or digit); 2 if it occurs elsewhere in the title; 1 if it occurs only in the URL.

A tab's score is the sum over those terms. Results are ordered by score (high first), then `lastAccessed` (newest first), then `id` (smallest first). With no terms at all, every tab scores 0. `limit`, if given, keeps only the first `limit` results; it must be a non-negative integer, otherwise throw a `RangeError`.

Examples (result ids shown), with `t = [tab(1, {title: "Concatenate", url: "https://x.com"}), tab(2, {title: "Cat pictures", url: "https://y.com"}), tab(3, {title: "Dogs", url: "https://cat.com"})]`:
- `searchTabs(t, "CAT")` → tabs `2, 1, 3`
- `searchTabs(t, "cat -pictures", 1)` → tabs `1`

## 5. `selectTabsToSuspend(tabs: Tab[], options: { now: number; idleMs: number; whitelist?: string[] }): number[]`

Returns the ids of tabs that should be suspended. A tab qualifies only if it is not suspended, not active, not pinned, not audible, has a web URL, is not whitelisted, and `now - lastAccessed >= idleMs`. Each whitelist entry is a domain: trim it and ignore case; empty entries are ignored. It protects a tab whose host equals the entry or ends with `.` followed by the entry. Ids are ordered by `lastAccessed` (oldest first), then `id`. Throw a `RangeError` if `idleMs` is negative or not a finite number.

Examples:
- `selectTabsToSuspend([tab(1, {lastAccessed: 400}), tab(2, {lastAccessed: 100}), tab(3, {lastAccessed: 900})], {now: 1000, idleMs: 600})` → `[2, 1]`
- `selectTabsToSuspend([tab(1, {url: "https://mail.site.com"}), tab(2, {url: "https://notsite.com"})], {now: 1000, idleMs: 0, whitelist: ["Site.com"]})` → `[2]`

## 6. Saving sessions

```ts
interface SessionTab { url: string; title: string; pinned: boolean }
interface Session { version: 1; name: string; savedAt: number; windows: { tabs: SessionTab[] }[] }
```

### `serializeSession(name: string, tabs: Tab[], savedAt: number): string`

Returns the JSON text of a `Session`. The name is trimmed; if it is then empty, throw an `Error`. There is one window per distinct `windowId`, in ascending `windowId` order, with its tabs in `index` order. Only the properties shown above are written. With no tabs, `windows` is `[]`. Whitespace and key order in the JSON are free.

Examples (shown as the parsed JSON):
- `serializeSession(" Work ", [tab(1, {windowId: 7, title: "B"}), tab(2, {windowId: 3, title: "A", pinned: true})], 50)` → `{version: 1, name: "Work", savedAt: 50, windows: [{tabs: [{url: "https://example.com/", title: "A", pinned: true}]}, {tabs: [{url: "https://example.com/", title: "B", pinned: false}]}]}`
- `serializeSession("Empty", [], 0)` → `{version: 1, name: "Empty", savedAt: 0, windows: []}`

### `parseSession(text: string): Session`

Reads and validates such JSON, throwing an `Error` if any of this fails: the text is valid JSON; the top value is an object; `version` is the number `1`; `name` is a string that is non-empty after trimming; `savedAt` is a finite number; `windows` is an array of objects each with a `tabs` array; each tab is an object with a non-empty string `url`; `title`, if present, is a string; `pinned`, if present, is a boolean.

The returned name is trimmed. A missing `title` becomes the tab's `url`; a missing `pinned` becomes `false`. Unknown properties are dropped. Empty windows are kept.

Examples:
- `parseSession('{"version":1,"name":" R ","savedAt":5,"extra":true,"windows":[{"tabs":[{"url":"https://a.com"}]}]}')` → `{version: 1, name: "R", savedAt: 5, windows: [{tabs: [{url: "https://a.com", title: "https://a.com", pinned: false}]}]}`
- `parseSession('{"version":2,"name":"R","savedAt":5,"windows":[]}')` → throws `Error`

## 7. `planRestore(session: Session, openUrls: string[], options?: { skipOpen?: boolean })`

Returns `{ windows: { tabs: { url, title, pinned, active, suspended }[] }[]; skipped: number }`, describing the tabs to create.

If `skipOpen` is true (default `false`), leave out every session tab whose `normalizeUrl` equals that of any entry in `openUrls`; `skipped` counts the tabs left out. Repeats within the session itself are not removed. In each window, pinned tabs come first; otherwise order is preserved. Windows with no tabs are omitted. The first tab of each window has `active: true, suspended: false`. Every other tab has `active: false`, and `suspended: true` only if its URL is a web URL. `url` and `title` are copied unchanged.

Examples, with `s = {version: 1, name: "S", savedAt: 0, windows: [{tabs: [{url: "https://a.com", title: "A", pinned: false}, {url: "https://b.com", title: "B", pinned: true}]}]}`:
- `planRestore(s, [])` → `{windows: [{tabs: [{url: "https://b.com", title: "B", pinned: true, active: true, suspended: false}, {url: "https://a.com", title: "A", pinned: false, active: false, suspended: true}]}], skipped: 0}`
- `planRestore(s, ["https://www.b.com/"], {skipOpen: true})` → `{windows: [{tabs: [{url: "https://a.com", title: "A", pinned: false, active: true, suspended: false}]}], skipped: 1}`
