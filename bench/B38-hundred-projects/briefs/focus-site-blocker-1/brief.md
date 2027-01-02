# Core logic for a focus and time-limit browser extension

Create pure TypeScript logic in `src/index.ts` (you may add other files under `src/`), exporting the seven functions below. Use only the standard library. No UI, storage, network, clock or randomness: everything is passed in as arguments, and no function may modify its arguments. The code must run under Node's built-in TypeScript type stripping (no `enum`, no `namespace`, no parameter properties; import types with `import type`; relative imports include the `.ts` extension).

All returned objects are plain objects. Durations and timestamps are in milliseconds (timestamps count from the Unix epoch, UTC).

## 1. `parseSite(input: string): string | null`

Turns a URL or typed site name into a canonical host name, or `null` if it is not a countable website.

- Surrounding whitespace is ignored; the result is lower case.
- A scheme is present only if the input *starts* with a letter, then any letters, digits, `+`, `-` or `.`, then `://`. With a scheme, only `http` and `https` (any case) are accepted; others give `null`. A scheme is optional.
- The host part (after the scheme, if any) ends at the first `/`, `?` or `#`.
- In that part, anything up to and including the last `@` is removed, then a port (`:` followed by one or more digits at the end) is removed.
- Then one trailing dot is removed, and then one leading `www.`.
- What remains must be at least two dot-separated labels, each 1 to 63 characters of letters `a-z`, digits or `-`, not starting or ending with `-`. Otherwise the result is `null`.

Examples:
- `parseSite("  HTTPS://user@WWW.Example.com:8080/a?b#c ")` → `"example.com"`
- `parseSite("news.bbc.co.uk./sport")` → `"news.bbc.co.uk"`
- `parseSite("chrome://extensions")` → `null`
- `parseSite("localhost:3000")` → `null`

## 2. `matchSite(url: string, patterns: string[]): string | null`

Decides which block-list pattern, if any, applies to a URL. It returns the pattern string exactly as given, or `null`.

- A pattern is a site with an optional path, such as `reddit.com` or `reddit.com/r/games`. A leading `!` makes it an *allow* pattern (an exception). The rest is read by the same rules as a URL: its host as in `parseSite`, so a scheme or `www.` is harmless.
- The path of a URL or pattern is what follows the host part, up to the first `?` or `#`. Query and fragment never matter.
- A pattern's host matches the same host and any subdomain of it (`reddit.com` matches `old.reddit.com`, not `notreddit.com`).
- A pattern's path matches on whole segments, case-sensitively: `/r` matches `/r` and `/r/x`, not `/rx` or `/R`. Trailing slashes on a pattern path are ignored; a path of just `/` means any path.
- Among all matching patterns the most specific wins: first the host with more labels, then the longer path (after removing trailing slashes). If still equal, an allow pattern beats a block pattern; between two of the same kind, the earlier one wins.
- The result is `null` if nothing matches, if the winner is an allow pattern, or if `parseSite(url)` is `null`. Patterns whose host is invalid are ignored.

Examples:
- `matchSite("https://old.reddit.com/r/all", ["reddit.com"])` → `"reddit.com"`
- `matchSite("https://reddit.com/r/programming/top", ["reddit.com", "!reddit.com/r/programming"])` → `null`
- `matchSite("https://m.youtube.com/shorts/abc", ["!youtube.com", "m.youtube.com/shorts/"])` → `"m.youtube.com/shorts/"`

## 3. `isScheduleActive(windows: Window[], at: Moment): boolean`

`Window` is `{ days: number[]; start: string; end: string }` and `Moment` is `{ day: number; time: string }`. Days are integers 0 (Sunday) to 6 (Saturday). Times are `"HH:MM"` with exactly two digits each, `00:00` to `23:59`; a window's `end` (only) may also be `"24:00"`.

- The result is `true` if any window covers the moment. No windows means `false`.
- A window includes its `start` and excludes its `end`.
- If `end` is later than `start`, it covers that range on each listed day.
- If `end` is earlier than `start`, it runs overnight: it starts on each listed day at `start` and finishes at `end` on the following day (Saturday is followed by Sunday).
- If `start` equals `end`, the window covers nothing.
- Throw `RangeError` if the moment, or any window (even one after a matching window), has a malformed or out-of-range day or time.

Examples:
- `isScheduleActive([{days:[1], start:"09:00", end:"17:00"}], {day:1, time:"09:00"})` → `true`
- `isScheduleActive([{days:[5], start:"22:00", end:"02:00"}], {day:6, time:"01:59"})` → `true`
- `isScheduleActive([{days:[5], start:"22:00", end:"02:00"}], {day:5, time:"01:00"})` → `false`

## 4. `buildSessions(events: TabEvent[], endAt: number, maxGapMs: number): Session[]`

`TabEvent` is `{ at: number; url: string | null }` and `Session` is `{ site: string; start: number; end: number }`. An event says what the user is looking at from time `at` (`null` means idle or away).

- Events may arrive unsorted; process them in time order. Of several events with the same `at`, the one latest in the input array wins.
- Each event lasts until the next event, or until `endAt` for the last one, but never longer than `maxGapMs`. Events at or after `endAt` are ignored.
- The site is `parseSite(url)`. `null` urls and uncountable urls produce no session but still end the previous event.
- Zero-length sessions are dropped. Consecutive sessions of the same site where one ends exactly when the next starts are merged (the cap applies to each event before merging).
- Sessions are returned in time order. Throw `RangeError` if `maxGapMs` is not greater than 0.

Examples:
- `buildSessions([{at:0,url:"https://a.com/x"},{at:10,url:"https://www.a.com/y"},{at:30,url:null}], 100, 60)` → `[{site:"a.com",start:0,end:30}]`
- `buildSessions([{at:500,url:"b.com"},{at:0,url:"a.com"}], 1000, 200)` → `[{site:"a.com",start:0,end:200},{site:"b.com",start:500,end:700}]`

## 5. `dailyTotals(sessions: Session[], utcOffsetMinutes: number): Record<string, Record<string, number>>`

Adds up time per local calendar date and site: `{ "YYYY-MM-DD": { site: ms } }`.

- Local time is UTC plus `utcOffsetMinutes` (positive east of Greenwich), a fixed offset.
- A session crossing local midnight (once or several times) is split between the dates. `end` is exclusive, so a session ending exactly at midnight adds nothing to the new date.
- Sessions with `end <= start` are ignored. Overlapping sessions are simply both counted. Dates and sites with no time do not appear.

Examples (`1772323200000` is 2026-03-01T00:00:00Z):
- `dailyTotals([{site:"a.com",start:1772323140000,end:1772323320000}], 0)` → `{"2026-02-28":{"a.com":60000},"2026-03-01":{"a.com":120000}}`
- `dailyTotals([{site:"a.com",start:1772323140000,end:1772323320000}], 60)` → `{"2026-03-01":{"a.com":180000}}`

## 6. `checkAccess(request: AccessRequest): AccessResult`

`AccessRequest` is `{ url: string; now: Moment; blockList: string[]; schedule: Window[]; limits: Record<string, number>; usedToday: Record<string, number> }`. `limits` maps a site to its allowed **minutes** per day; `usedToday` maps a site to **milliseconds** used today. The keys of both are already in `parseSite` form.

`AccessResult` is one of:
- `{ blocked: true, reason: "schedule", rule: string }`
- `{ blocked: true, reason: "limit", rule: string }`
- `{ blocked: false, remainingMs: number | null }`

Rules, in order:
1. If `parseSite(url)` is `null`: not blocked, `remainingMs: null`.
2. If the schedule is active now and `matchSite(url, blockList)` returns a pattern: blocked for `"schedule"`, with that pattern as `rule`.
3. A limit applies if its site is the URL's host or a parent domain of it. Its usage is the total of all `usedToday` entries for the limit's site and its subdomains. It is exhausted when usage is at least the limit (so a limit of 0 always blocks). If any applicable limit is exhausted: blocked for `"limit"`, with `rule` the limit's site; if several are, the one with the most labels.
4. Otherwise not blocked; `remainingMs` is the smallest time left over the applicable limits, or `null` if none applies.

Allow patterns affect only schedule blocking, never limits.

Examples, with `base = { now:{day:1,time:"10:00"}, blockList:["x.com"], schedule:[{days:[1],start:"09:00",end:"17:00"}], limits:{"youtube.com":30}, usedToday:{"youtube.com":600000,"m.youtube.com":300000} }`:
- `checkAccess({...base, url:"https://x.com/home"})` → `{blocked:true, reason:"schedule", rule:"x.com"}`
- `checkAccess({...base, url:"https://www.youtube.com/"})` → `{blocked:false, remainingMs:900000}`

## 7. `topSites(usage: Record<string, number>, count: number): { site: string; ms: number; label: string }[]`

Builds the rows of a usage summary from a site → milliseconds map.

- Entries with 0 ms or less are left out. The rest are sorted by `ms`, largest first; ties by site name ascending (plain code-unit order).
- At most `count` sites are listed. If more remain, their total is added as one extra final row with site `"other"` (it stays last however large it is).
- `label` is the row's duration in words, with partial units rounded down: under one minute `"42s"` (under one second is `"0s"`); under one hour `"5m"`; otherwise `"2h 5m"`, or just `"2h"` when the whole minutes left over are 0. Hours are not turned into days.
- Throw `RangeError` if `count` is not a positive integer.

Examples:
- `topSites({"a.com":59999,"b.com":3900000,"c.com":0}, 5)` → `[{site:"b.com",ms:3900000,label:"1h 5m"},{site:"a.com",ms:59999,label:"59s"}]`
- `topSites({"c.com":120000,"a.com":120000,"b.com":7200000,"d.com":1000}, 2)` → `[{site:"b.com",ms:7200000,label:"2h"},{site:"a.com",ms:120000,label:"2m"},{site:"other",ms:121000,label:"2m"}]`
