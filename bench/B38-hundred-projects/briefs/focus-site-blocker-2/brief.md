# Focus extension core: sessions, reports, breaks, snoozes and strict mode

Implement the logic below in TypeScript. Create `src/index.ts` and export the seven functions from it (you may add other files under `src/`). Use only the standard library. The code must run under Node's built-in TypeScript type stripping, so use no `enum`, `namespace` or constructor parameter properties, use `import type` for type-only imports, and include the `.ts` extension in relative imports.

All functions are pure: they never read the clock and never modify their arguments. Timestamps are milliseconds since the Unix epoch. `utcOffsetMinutes` is a fixed offset with local time = UTC + offset (so `60` means UTC+1); a "local day" runs from local midnight (inclusive) to the next local midnight (exclusive). Inputs are well typed, and only the errors named below need to be thrown.

## 1. `buildSessions(events, endAt): Session[]`

Turns browser events into time spent per site.

- `events`: array of `{ at: number, type: "activate" | "blur" | "focus" | "idle" | "active", site?: string | null }`.
- `Session` is `{ site: string, start: number, end: number }`.

State starts as: no current site, window focused, user not idle. `activate` sets the current site to `site` (`null` means a page that is not tracked). `blur` / `focus` set the window unfocused / focused. `idle` / `active` set the user idle / not idle. Time counts only while there is a current site, the window is focused and the user is not idle. Switching tabs while blurred or idle still changes the current site.

Events may arrive in any order: process them by `at`, keeping the input order for equal timestamps. Events with `at > endAt` are ignored. Time still counting at the end is closed at `endAt`. Return sessions in time order. Omit zero-length sessions, and merge consecutive sessions of the same site when one ends exactly where the next starts.

## 2. `dailyTotals(sessions, utcOffsetMinutes): DayTotal[]`

`DayTotal` is `{ day: string, site: string, ms: number }`, with `day` the local day as `YYYY-MM-DD`.

A session covers `start` (inclusive) to `end` (exclusive). One that crosses local midnight is split, each day getting its own part. Sum per day and site; overlapping sessions are simply added. Sessions with `end <= start` are ignored, and no zero rows are returned. Sort by `day` ascending, then `ms` descending, then `site` ascending (plain string comparison).

## 3. `parseBlockList(text): { entries: string[], errors: { line: number, text: string }[] }`

Parses a pasted block list, one item per line (lines end with `\n` or `\r\n`). For each line, in this order:

1. Trim it. Skip it if empty or starting with `#`.
2. Remove an inline comment (a `#` preceded by whitespace, and everything after it) and trim again.
3. Lowercase it.
4. A leading `!` marks an exception. Set it aside, apply steps 5–8 to the rest (without trimming), and put it back on the result.
5. Remove a leading `http://` or `https://`.
6. Cut at the first `/`, `?` or `#`.
7. Remove a trailing port (`:` followed by digits).
8. Remove one leading `www.`.

The result (without `!`) is valid if it has at least two dot-separated labels, each made of one or more of `a-z`, `0-9` and `-`, not starting or ending with `-`. So wildcards and trailing dots are invalid.

Valid results go in `entries` in input order, without duplicates (`a.com` and `!a.com` are different entries). Each invalid line adds an error with its 1-based line number (counting all lines) and `text` equal to the original line trimmed (comment and case preserved).

## 4. `focusPhase(startedAt, now, config)`

Tells where a pomodoro-style focus session is. `config` is `{ focusMinutes, shortBreakMinutes, longBreakMinutes, longBreakEvery, cycles }`. Returns `{ phase: "focus" | "shortBreak" | "longBreak" | "done", cycle: number, remainingMs: number, blocking: boolean }`.

There are `cycles` focus periods, numbered from 1. After focus period `k` comes a break, which is long if `k` is a multiple of `longBreakEvery` and short otherwise. There is no break after the last focus period. A break has the same `cycle` number as the focus period before it. Each phase includes its start instant and excludes its end instant. `remainingMs` is the time left in the current phase. `blocking` is true only during `focus`. When everything is over, return phase `done`, `cycle` equal to `cycles`, `remainingMs` 0.

Throw `RangeError` if any config value is not a positive integer, or if `now < startedAt`.

## 5. `requestSnooze(history, request, policy, utcOffsetMinutes)`

Decides whether a blocked site may be temporarily unblocked.

- `history`: earlier granted snoozes, `{ site: string, grantedAt: number, minutes: number }[]`, in any order. Ignore items with `grantedAt > request.at`.
- `request`: `{ site: string, minutes: number, at: number }`.
- `policy`: `{ maxPerDay: number, maxMinutes: number, cooldownMinutes: number }`.

Returns `{ granted: true, until: number }` or `{ granted: false, reason: "too-long" | "active" | "cooldown" | "quota", retryAt: number | null }`.

Throw `RangeError` if `request.minutes` is not a positive integer. Otherwise check these in order and report the first that applies. A snooze ends at `grantedAt` plus its `minutes`; sites are compared exactly.

1. `too-long`: `request.minutes > maxMinutes`. `retryAt` is `null`.
2. `active`: a snooze for this site has not ended (`at` is before its end). `retryAt` is the latest end for this site.
3. `cooldown`: `at` is before (latest end for this site + `cooldownMinutes`). `retryAt` is that instant.
4. `quota`: the number of snoozes, across all sites, granted in the same local day as `at` is at least `maxPerDay`. `retryAt` is the next local midnight.

If none applies, `until` is `at` plus `request.minutes`.

## 6. `findWeakenings(before, after): string[]`

Strict mode needs to know whether a settings change loosens the rules. Settings are `{ blocked: string[], limits: Record<string, number>, windows: { days: number[], start: number, end: number }[] }`. `limits` maps a site to its daily minutes. Windows are the times blocking is on: `days` are 0–6 (the days the window starts), `start` and `end` are minutes after midnight (0–1440), start inclusive, end exclusive. If `end < start` the window runs past midnight into the following day (day 6 into day 0). If `end === start` it covers nothing.

Return, in this order:

1. `unblocked:<site>` for each site in `before.blocked` but not in `after.blocked` (exact strings, each once), sorted by site.
2. For each site with a limit in `before`, sorted by site: `limit-removed:<site>` if it has none in `after`, or `limit-raised:<site>` if the number is larger. New or lowered limits are not weakenings.
3. `schedule-reduced` (once) if any minute of the week covered by `before.windows` is not covered by `after.windows`. Only coverage matters, not how it is split into windows.

## 7. `formatBadge(remainingMs): string`

Short text for the toolbar icon. Throw `RangeError` if the value is not finite. If it is `<= 0` return `"0"`; if under one minute return `"<1m"`. Otherwise round **up** to whole minutes, then:

- under 60 minutes: `"45m"`
- under 10 hours: `"2h"` when there are no leftover minutes, else hours and two-digit minutes, `"2h05"`
- 10 hours or more: whole hours only, rounded down, `"12h"`

## Examples

Here `M = 60000` and `H = 3600000`.

**buildSessions**

- `buildSessions([{at:0,type:"activate",site:"a.com"},{at:100,type:"blur"},{at:150,type:"focus"},{at:200,type:"activate",site:"b.com"}], 300)` → `[{site:"a.com",start:0,end:100},{site:"a.com",start:150,end:200},{site:"b.com",start:200,end:300}]`
- `buildSessions([{at:50,type:"idle"},{at:10,type:"activate",site:"a.com"}], 90)` → `[{site:"a.com",start:10,end:50}]`

**dailyTotals** (`D = Date.UTC(2026,0,2)`)

- `dailyTotals([{site:"a.com",start:D-M,end:D+2*M}], 0)` → `[{day:"2026-01-01",site:"a.com",ms:M},{day:"2026-01-02",site:"a.com",ms:2*M}]`
- `dailyTotals([{site:"a.com",start:D-M,end:D},{site:"b.com",start:D-3*M,end:D-M}], 60)` → `[{day:"2026-01-02",site:"b.com",ms:2*M},{day:"2026-01-02",site:"a.com",ms:M}]`

**parseBlockList**

- `parseBlockList("https://www.Reddit.com/r/x\n# note\n!old.reddit.com:443 # ok\nreddit.com")` → `{entries:["reddit.com","!old.reddit.com"],errors:[]}`
- `parseBlockList("localhost\r\n\r\n*.a.com")` → `{entries:[],errors:[{line:1,text:"localhost"},{line:3,text:"*.a.com"}]}`

**focusPhase** (`c = {focusMinutes:25,shortBreakMinutes:5,longBreakMinutes:15,longBreakEvery:2,cycles:3}`)

- `focusPhase(0, 26*M, c)` → `{phase:"shortBreak",cycle:1,remainingMs:4*M,blocking:false}`
- `focusPhase(0, 55*M, c)` → `{phase:"longBreak",cycle:2,remainingMs:15*M,blocking:false}`

**requestSnooze** (`p = {maxPerDay:2,maxMinutes:10,cooldownMinutes:30}`)

- `requestSnooze([], {site:"a.com",minutes:5,at:H}, p, 0)` → `{granted:true,until:H+5*M}`
- `requestSnooze([{site:"a.com",grantedAt:H,minutes:5}], {site:"a.com",minutes:5,at:H+10*M}, p, 0)` → `{granted:false,reason:"cooldown",retryAt:H+35*M}`

**findWeakenings**

- `findWeakenings({blocked:["b.com","a.com"],limits:{"c.com":10},windows:[]}, {blocked:[],limits:{"c.com":20},windows:[]})` → `["unblocked:a.com","unblocked:b.com","limit-raised:c.com"]`
- `findWeakenings({blocked:[],limits:{},windows:[{days:[1],start:540,end:1020}]}, {blocked:[],limits:{},windows:[{days:[1],start:600,end:1020}]})` → `["schedule-reduced"]`

**formatBadge**

- `formatBadge(61000)` → `"2m"`
- `formatBadge(125*M)` → `"2h05"`
