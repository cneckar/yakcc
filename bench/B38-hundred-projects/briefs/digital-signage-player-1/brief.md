# Digital signage player: core playback and sync logic

Write the core logic of a signage player that runs on unattended screens and keeps working offline. Create `src/index.ts` (other files under `src/` are allowed) and export the six functions below. Use TypeScript and only the standard library. All functions are pure: no network, disk, clock or randomness except what is passed in. They must not modify their arguments. Only type syntax that can be stripped at load time may be used (no `enum`, `namespace` or constructor parameter properties), and relative imports must include the `.ts` extension.

Inputs are well-formed unless a rule below says otherwise.

## Shared types

```
Schedule    { startDate?: string; endDate?: string; days?: number[]; startTime?: string; endTime?: string }
Item        { assetId: string; durationMs: number; schedule?: Schedule }
Playlist    { id: string; priority: number; schedule?: Schedule; items: Item[] }
Asset       { id: string; hash: string; size: number }
CachedAsset { id: string; hash: string; size: number; lastUsed: number }
```

Dates are `"YYYY-MM-DD"` and times of day are `"HH:MM"` (24-hour). `now` is the screen's local wall-clock time as `"YYYY-MM-DDTHH:MM"`. No time zone conversion ever applies, and results must not depend on the machine's time zone.

## 1. `isScheduled(schedule: Schedule, now: string): boolean`

Says whether a schedule is active at `now`. Every field is optional and an absent field does not restrict.

- `startDate` and `endDate` are both inclusive.
- `days` lists allowed weekdays, 0 = Sunday to 6 = Saturday. An empty array means never active.
- `startTime` is inclusive and `endTime` is exclusive. A missing `startTime` means the start of the day; a missing `endTime` means the end of the day (so 23:59 is included).
- If both times are given and are equal, the schedule is never active.
- If `startTime` is later than `endTime`, the window runs overnight, from `startTime` on one day to `endTime` on the next. The whole window belongs to the day on which it **started**: for the part after midnight, `days`, `startDate` and `endDate` are all checked against the previous calendar date.

Examples:

- `isScheduled({ days: [1], startTime: "09:00", endTime: "17:00" }, "2026-03-02T09:00")` → `true` (2 March 2026 is a Monday)
- `isScheduled({ days: [1], startTime: "09:00", endTime: "17:00" }, "2026-03-02T17:00")` → `false`
- `isScheduled({ days: [5], startTime: "22:00", endTime: "02:00" }, "2026-03-07T01:00")` → `true` (Saturday 01:00 belongs to Friday's window)

## 2. `selectPlaylist(playlists: Playlist[], now: string): Playlist | null`

Chooses which playlist should be on screen. A playlist is a candidate if it has at least one item and it either has no `schedule` or its schedule is active at `now`. Item schedules and caching are not considered here. Return the candidate with the highest `priority`; among equal priorities, the one whose `id` is smallest by ordinary string comparison (`<`). Return `null` if there is no candidate.

Examples, with `item = { assetId: "a", durationMs: 1000 }`:

- `selectPlaylist([{ id: "base", priority: 0, items: [item] }, { id: "promo", priority: 5, schedule: { startDate: "2026-03-01" }, items: [item] }], "2026-03-02T12:00")` → the `promo` playlist
- The same call with `now = "2026-02-28T12:00"` → the `base` playlist

## 3. `playableItems(items: Item[], cachedAssetIds: string[], now: string): Item[]`

Returns the items that can be shown right now without a network, in their original order. An item is kept only if its `assetId` is in `cachedAssetIds`, its `durationMs` is greater than 0, and it has no `schedule` or its schedule is active at `now`. The same asset may appear in several items; each item is judged separately.

Examples:

- `playableItems([{ assetId: "a", durationMs: 5000 }, { assetId: "b", durationMs: 5000 }], ["b"], "2026-03-02T12:00")` → `[{ assetId: "b", durationMs: 5000 }]`
- `playableItems([{ assetId: "a", durationMs: 0 }, { assetId: "a", durationMs: 10, schedule: { days: [0] } }], ["a"], "2026-03-02T12:00")` → `[]`

## 4. `positionAt(items: Item[], elapsedMs: number): { index: number; offsetMs: number; remainingMs: number } | null`

The items play in order in an endless loop that began at elapsed time 0. Returns which item is on screen at `elapsedMs` (an integer), how far into it playback is, and how long it has left. `index` is the position in the array passed in.

- An item occupies its start instant but not its end instant: at the exact end of one item, the next is showing with `offsetMs` 0.
- Items with `durationMs` of 0 or less take no time and are never returned.
- A negative `elapsedMs` (for example after the clock is corrected) continues the same loop backwards: `-1` is the last millisecond of the loop.
- Schedules are ignored.
- Returns `null` if no item has a positive duration, including for an empty array.

Examples, with `items = [{ assetId: "a", durationMs: 1000 }, { assetId: "b", durationMs: 2000 }]`:

- `positionAt(items, 1000)` → `{ index: 1, offsetMs: 0, remainingMs: 2000 }`
- `positionAt(items, 3500)` → `{ index: 0, offsetMs: 500, remainingMs: 500 }`

## 5. `planSync(manifest: Asset[], cached: CachedAsset[], capacityBytes: number): { download: string[]; remove: string[] }`

Plans how to bring the local cache up to date with the latest manifest. Ids in `cached` are unique. If an id appears more than once in `manifest`, only its first occurrence counts. Throws a `RangeError` if `capacityBytes` is negative.

- A cached asset whose id is in the manifest with the same hash is **current**. It is never removed or downloaded again, even if current assets alone exceed the capacity.
- A cached asset whose id is in the manifest with a different hash is **stale**. It is always removed, whether or not the new version can be downloaded.
- A cached asset whose id is not in the manifest is **unused**. It stays in the cache for as long as there is room.
- Every manifest asset that is not current is considered for download, in manifest order. The free space is the capacity minus the sizes (as recorded in `cached`) of all current assets, minus the sizes of downloads already accepted. Unused and stale assets do not count against it. An asset is accepted if its size is less than or equal to the free space; otherwise it is skipped, and later, smaller assets can still be accepted.
- Then unused assets are removed, least recently used first (smallest `lastUsed`; ties by smallest `id` using `<`), only until current assets, accepted downloads and remaining unused assets together are no larger than the capacity.

`download` holds the accepted ids in manifest order. `remove` holds first the stale ids, in the order they appear in `cached`, then the evicted unused ids, in eviction order.

Examples:

- `planSync([{ id: "a", hash: "2", size: 40 }, { id: "b", hash: "1", size: 50 }], [{ id: "a", hash: "1", size: 40, lastUsed: 1 }, { id: "old", hash: "x", size: 30, lastUsed: 2 }], 100)` → `{ download: ["a", "b"], remove: ["a", "old"] }`
- `planSync([{ id: "big", hash: "1", size: 200 }, { id: "s", hash: "1", size: 10 }], [{ id: "old", hash: "x", size: 30, lastUsed: 2 }], 100)` → `{ download: ["s"], remove: [] }`

## 6. `retryDelay(attempt: number, options: { baseMs: number; maxMs: number }, random: number): number`

How long to wait before retrying a failed download. `attempt` counts from 1. The ceiling is `baseMs` doubled once for each attempt after the first, limited to `maxMs`. The result is half the ceiling plus `random` times half the ceiling, rounded down to an integer (round only the final result). `baseMs` and `maxMs` are positive integers.

Throws a `RangeError` if `attempt` is not an integer of at least 1, or if `random` is not in the range 0 (inclusive) to 1 (exclusive). Very large attempt numbers simply give a ceiling of `maxMs`.

Examples:

- `retryDelay(1, { baseMs: 1000, maxMs: 60000 }, 0)` → `500`
- `retryDelay(3, { baseMs: 1000, maxMs: 60000 }, 0.5)` → `3000`
