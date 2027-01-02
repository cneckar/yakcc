# Digital signage player: cache, download and playback core

Implement the logic below in TypeScript. Create `src/index.ts` and export the seven functions from it (other files under `src/` are allowed). Use only the standard library. Everything is pure: no network, files, clock or randomness. Functions must not modify their arguments.

Unless a rule says otherwise, you may assume inputs are well formed: numbers are finite non-negative integers, and strings are non-empty. "Ascending id order" means plain string comparison with `<` (not locale-aware).

## 1. Sync planning

`planSync(manifest, cache)`

- `manifest`: `{ id: string; hash: string; size: number }[]`, the assets the server wants on the device.
- `cache`: `{ id: string; hash: string; size: number; complete: boolean }[]`, what is on the device (ids are unique).
- Returns `{ download: string[]; keep: string[]; remove: string[]; bytesToDownload: number }`.

A manifest asset is kept if the cache has an entry with the same id that is `complete` and has the same hash and size. Otherwise (missing, incomplete, different hash or different size) it is downloaded. `remove` lists the cached ids that do not appear in the manifest at all; an outdated entry whose id is still in the manifest is only in `download`, never in `remove`.

The manifest may repeat an id (the same asset used by several playlists). Repeats with the same hash and size count once. Repeats of an id with a different hash or size throw an `Error`.

`download` and `keep` are in the order of first appearance in the manifest; `remove` is in cache order. `bytesToDownload` is the sum of the full manifest sizes of the assets in `download`.

Examples:

- `planSync([{id:"a",hash:"1",size:10},{id:"b",hash:"2",size:20}], [{id:"a",hash:"1",size:10,complete:true},{id:"z",hash:"9",size:5,complete:true}])` → `{download:["b"], keep:["a"], remove:["z"], bytesToDownload:20}`
- `planSync([{id:"a",hash:"new",size:7},{id:"a",hash:"new",size:7}], [{id:"a",hash:"old",size:7,complete:true}])` → `{download:["a"], keep:[], remove:[], bytesToDownload:7}`

## 2. Cache eviction

`planEviction(entries, capacity, incoming)`

- `entries`: `{ id: string; size: number; lastUsed: number; pinned: boolean }[]` (ids are unique).
- `capacity`: total bytes available to the cache. `incoming`: bytes about to be added.
- Returns `string[] | null`: the ids to evict, in eviction order.

The goal is (total size of remaining entries) + `incoming` <= `capacity`. If this already holds, return `[]`. Otherwise evict unpinned entries one at a time, oldest (smallest) `lastUsed` first; ties go to the larger `size` first, then ascending id order. Stop as soon as the goal holds. Entries are taken strictly in this order, even if an earlier eviction (including one of size 0) turns out not to have been necessary. Pinned entries are never evicted but still take up space. If evicting every unpinned entry would not be enough, return `null`. A negative `capacity` or `incoming` throws a `RangeError`.

Examples:

- `planEviction([{id:"a",size:40,lastUsed:2,pinned:false},{id:"b",size:40,lastUsed:1,pinned:false}], 100, 30)` → `["b"]`
- `planEviction([{id:"a",size:60,lastUsed:1,pinned:true},{id:"b",size:30,lastUsed:2,pinned:false}], 100, 50)` → `null`

## 3. Retry delay

`retryDelay(attempt, options)`

- `attempt`: the number of failures so far, starting at 1. Anything that is not an integer >= 1 throws a `RangeError`.
- `options`: `{ baseMs: number; maxMs: number; retryAfterSeconds?: number }`.
- Returns a number of milliseconds.

The backoff is `baseMs` for attempt 1 and doubles with each further attempt, but is never more than `maxMs`. This must hold for very large attempt numbers (such as 5000) too, including when `baseMs` is 0 (the backoff is then 0). If `retryAfterSeconds` is given (the server asked us to wait), the result is the larger of the backoff and that wait converted to milliseconds; the server's wait may exceed `maxMs`.

Examples:

- `retryDelay(3, {baseMs:1000, maxMs:60000})` → `4000`
- `retryDelay(1, {baseMs:1000, maxMs:60000, retryAfterSeconds:120})` → `120000`

## 4. Resuming a download

`missingRanges(totalSize, received, maxChunk)`

- `totalSize`: file size in bytes.
- `received`: `{ start: number; end: number }[]`, byte ranges already on disk; `start` is included, `end` is excluded.
- `maxChunk`: largest range to request. Anything that is not an integer >= 1 throws a `RangeError`.
- Returns `{ start: number; end: number }[]`: the ranges still to request, in ascending order.

Received ranges may be unsorted, overlapping, nested or touching. Ranges with `end <= start` are ignored, and any part at or beyond `totalSize` is ignored. Each contiguous gap is cut into pieces of `maxChunk` bytes starting at the beginning of the gap; the last piece of a gap may be shorter. Pieces never span two gaps. If nothing is missing (including when `totalSize` is 0), return `[]`.

Examples:

- `missingRanges(100, [{start:50,end:60},{start:0,end:20}], 25)` → `[{start:20,end:45},{start:45,end:50},{start:60,end:85},{start:85,end:100}]`
- `missingRanges(10, [{start:0,end:6},{start:4,end:15}], 4)` → `[]`

## 5. Fitting media to the screen

`fitMedia(media, screen, mode)`

- `media`, `screen`: `{ width: number; height: number }`. Any width or height that is not greater than 0 throws a `RangeError`.
- `mode`: `"contain" | "cover" | "stretch" | "none"`.
- Returns `{ x: number; y: number; width: number; height: number }`: where to draw the media, relative to the screen's top-left corner.

Drawn size: `contain` is the largest size with the media's aspect ratio that fits inside the screen; `cover` is the smallest size with that aspect ratio that covers the whole screen; both may scale up or down. `stretch` is exactly the screen size. `none` is the media's own size. Width and height are rounded to the nearest integer (halves up). Then `x` is `(screen width - rounded width) / 2` rounded down (toward negative infinity), and `y` likewise. Offsets are negative when the media overflows the screen. A zero offset may be returned as plain `0` (not `-0`).

Examples:

- `fitMedia({width:1920,height:1080}, {width:1000,height:1000}, "contain")` → `{x:0, y:218, width:1000, height:563}`
- `fitMedia({width:200,height:100}, {width:100,height:100}, "cover")` → `{x:-50, y:0, width:200, height:100}`

## 6. Proof-of-play summary

`summarizePlays(events, from, to)`

- `events`: `{ assetId: string; startedAt: number; endedAt: number; completed: boolean }[]` (times in ms).
- `from`, `to`: the reporting window, including `from` and excluding `to`. `to <= from` throws a `RangeError`.
- Returns `{ assetId: string; plays: number; completed: number; totalMs: number }[]`.

Apply these steps in order:

1. Log uploads can be repeated. Events with the same `assetId` and `startedAt` are one play: keep only the one with the greatest `endedAt`; if several tie for the greatest, the play is completed if any of those is.
2. A play counts only if some positive amount of time between `startedAt` and `endedAt` lies inside the window. Events with `endedAt <= startedAt` therefore never count.
3. For each asset, `plays` is the number of counted plays, `totalMs` is the sum of their time inside the window, and `completed` is the number of counted plays that are completed and have `endedAt <= to`.

Assets with no counted plays are omitted. Sort by `totalMs` descending, then by `assetId` in ascending id order.

Examples:

- `summarizePlays([{assetId:"a",startedAt:0,endedAt:10,completed:true},{assetId:"b",startedAt:10,endedAt:40,completed:false}], 0, 100)` → `[{assetId:"b",plays:1,completed:0,totalMs:30},{assetId:"a",plays:1,completed:1,totalMs:10}]`
- `summarizePlays([{assetId:"a",startedAt:90,endedAt:120,completed:true},{assetId:"a",startedAt:90,endedAt:120,completed:true}], 0, 100)` → `[{assetId:"a",plays:1,completed:0,totalMs:10}]`

## 7. Choosing what can be played

`selectPlayable(items, cachedIds, options)`

- `items`: `{ assetId: string; type: "image" | "video" | "web"; durationMs: number }[]`, the playlist.
- `cachedIds`: `string[]`, assets fully downloaded.
- `options`: `{ online: boolean; supportedTypes: ("image" | "video" | "web")[]; fallback: Item | null }`, where `Item` has the same shape as a playlist item.
- Returns a new array of items.

An item is playable if its type is in `supportedTypes`, its `durationMs` is greater than 0, and: for `web`, the device is online (the cache is irrelevant); for `image` and `video`, its `assetId` is in `cachedIds` (whether online or not). Return the playable items in playlist order, keeping repeats. If there are none, return `[fallback]` when `fallback` is not `null` (without applying any of the checks to it), otherwise `[]`.

Examples:

- With `items = [{assetId:"v",type:"video",durationMs:5000},{assetId:"w",type:"web",durationMs:5000}]`: `selectPlayable(items, ["v"], {online:false, supportedTypes:["video","web"], fallback:null})` → `[{assetId:"v",type:"video",durationMs:5000}]`
- `selectPlayable([], [], {online:true, supportedTypes:["image"], fallback:{assetId:"logo",type:"image",durationMs:1000}})` → `[{assetId:"logo",type:"image",durationMs:1000}]`
