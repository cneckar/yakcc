# Tab session core: moving, closing, comparing, restoring, exporting and pruning

Implement the logic below in TypeScript in `src/index.ts`. Use only the standard library. Everything is pure: values in, values out. No function may modify its arguments. The code must run under Node's built-in TypeScript type stripping (no `enum`, no `namespace`, no parameter properties; relative imports include the `.ts` extension).

## Shared type

```ts
export interface Tab { id: string; url: string; title: string; pinned: boolean }
```

Ids are unique within a list. In examples, `P1`, `P2` are pinned tabs and `a`, `b`, `c`, `d` are unpinned tabs, named by their id.

## 1. Moving tabs

`moveTabs(tabs: Tab[], ids: string[], toIndex: number): Tab[]`

Moves the named tabs as a block and returns the new list. In the input, all pinned tabs come first, and the result must keep that true.

- Unknown ids are ignored, and a repeated id counts once. Moved tabs keep the relative order they had in `tabs`, not the order of `ids`.
- `toIndex` is a position in the list that remains after the moved tabs are taken out.
- Let `k` be the number of pinned tabs remaining and `n` the total number remaining. Moved pinned tabs are inserted at `toIndex` clamped to `0..k`. Moved unpinned tabs are inserted at `toIndex` clamped to `k..n`. Both positions refer to the remaining list. If they are the same position, the pinned ones go first.
- A `toIndex` that is not an integer throws `RangeError`. Negative integers are allowed and are clamped.

Examples (lists shown as ids):
- `moveTabs([P1,a,b,c], ["c","a"], 1)` → `[P1,a,c,b]`
- `moveTabs([P1,P2,a,b], ["P1","b"], 99)` → `[P2,P1,a,b]`
- `moveTabs([P1,P2,a,b], ["b","P2"], 0)` → `[P2,P1,b,a]`

## 2. Recently closed

```ts
export interface ClosedEntry { windowId: string; tabs: Tab[] }
pushClosed(stack: ClosedEntry[], windowId: string, tabs: Tab[], limit: number): ClosedEntry[]
reopenClosed(stack: ClosedEntry[], index?: number): { entry: ClosedEntry; stack: ClosedEntry[] } | null
```

The stack is ordered newest first. One call to `pushClosed` records one batch of closed tabs as one entry at the front, keeping their order.

- Tabs whose url is exactly `about:blank` or `about:newtab` are not recorded. If no tabs remain, no entry is added.
- `limit` caps the **total number of tabs** across all entries. Going from newest to oldest, keep whole entries while the running total stays `<= limit`. The first entry that does not fit is dropped, along with every older one, even if an older one would fit. Entries are never split. This applies even when no entry was added, and even if the newest entry alone is too big.
- A `limit` that is not a non-negative integer throws `RangeError`.

`reopenClosed` takes the entry at `index` (default `0`) and returns it together with the stack without it. If there is no entry at that index (including negative values), it returns `null`.

Examples:
- `pushClosed([{windowId:"w1",tabs:[a,b]}], "w2", [c], 3)` → `[{windowId:"w2",tabs:[c]}, {windowId:"w1",tabs:[a,b]}]`
- `pushClosed([{windowId:"w1",tabs:[a,b]}], "w2", [c], 2)` → `[{windowId:"w2",tabs:[c]}]`
- `reopenClosed([{windowId:"w2",tabs:[c]}, {windowId:"w1",tabs:[a]}], 1)` → `{entry:{windowId:"w1",tabs:[a]}, stack:[{windowId:"w2",tabs:[c]}]}`
- `reopenClosed([])` → `null`

## 3. Comparing two snapshots

`diffSessions(before: Tab[], after: Tab[]): { added: string[]; removed: string[]; updated: string[]; moved: string[] }`

Tabs are matched by id. All four arrays contain ids.

- `added`: only in `after`, in `after` order.
- `removed`: only in `before`, in `before` order.
- `updated`: in both, with a different `url`, `title` or `pinned`; in `after` order.
- `moved`: consider only the tabs present in both. A tab has moved if its position among those tabs in `before` differs from its position among them in `after`. Listed in `after` order. Additions and removals alone therefore never count as moves. A tab can be both updated and moved.

Examples:
- `diffSessions([a,b,c], [b,c,d])` → `{added:["d"], removed:["a"], updated:[], moved:[]}`
- `diffSessions([a,b,c], [c,b,a])`, where `b` has a new title in the second list → `{added:[], removed:[], updated:["b"], moved:["c","a"]}`

## 4. Planning a restore

```ts
export interface RestoreStep { id: string; url: string; pinned: boolean; active: boolean; suspended: boolean }
planRestore(saved: Tab[], openUrls: string[], options: { eagerLimit: number; activeId?: string }):
  { steps: RestoreStep[]; skipped: string[]; alreadyOpen: string[] }
```

Decides what to open when restoring a saved list.

1. A tab can be restored only if the text before the first `:` in its url is `http`, `https` or `file`, ignoring letter case. Others (including urls with no `:`) go to `skipped`.
2. Of the rest, going in `saved` order, each string in `openUrls` can account for one saved tab with exactly the same url. Such tabs go to `alreadyOpen`. Two saved copies of a url that is open once give one `alreadyOpen` (the earlier copy) and one step.
3. The remaining tabs become `steps`: pinned first, then unpinned, each keeping `saved` order. `id`, `url` and `pinned` are copied unchanged.

Exactly one step is `active` (if there are any steps): the one whose id is `activeId`, or the first step if `activeId` is absent or is not among the steps.

`suspended: false` means the tab loads at once. The active step always loads and uses up one of the `eagerLimit` slots. The other slots go to the other steps in step order. All remaining steps are `suspended: true`. With `eagerLimit` 0 the active step still loads. An `eagerLimit` that is not a non-negative integer throws `RangeError`.

`skipped` and `alreadyOpen` hold ids in `saved` order.

Examples (all urls are `https://x/<id>` unless stated):
- `planRestore([a,b,P1], [], {eagerLimit:2, activeId:"b"})` → steps in the order `P1` (not active, not suspended), `a` (not active, suspended), `b` (active, not suspended); `skipped: []`, `alreadyOpen: []`.
- `planRestore([a,b,c], ["https://x/a"], {eagerLimit:0})`, where `c.url` is `chrome://settings` → `{steps:[{id:"b",url:"https://x/b",pinned:false,active:true,suspended:false}], skipped:["c"], alreadyOpen:["a"]}`

## 5. Text export and import

```ts
export interface Group { name: string; tabs: { url: string; title: string }[] }
exportText(groups: Group[]): string
importText(text: string): Group[]
```

The format is a header line `# <name>` for each group, followed by one line per tab: `<url> | <title>`.

**Export**
- In names and titles, each line break (`\r\n`, `\r` or `\n`) becomes one space, then the value is trimmed. Urls are written as given (they contain no whitespace).
- A name that ends up empty is written as `Untitled`.
- If the title ends up empty or equal to the url, the line is just the url.
- Groups with no tabs are left out. Groups are separated by one empty line. Lines are joined with `\n`, with no trailing newline. If there is nothing to write, the result is `""`.

**Import**
- Lines end with `\n` or `\r\n`. Each line is trimmed, and empty lines are ignored (they do not end a group).
- A line starting with `#` starts a new group, named by the rest of the line after that first `#`, trimmed; if empty, `Untitled`. Groups with the same name are not merged.
- Any other line is a tab. It is split at the first occurrence of ` | ` (space, bar, space); both parts are trimmed. Without that separator the whole line is the url. A missing title becomes the url.
- Tab lines before the first header go into a group named `Untitled`.
- If the url part contains whitespace or has no `:`, throw `SyntaxError` whose message contains `line N`, where `N` is the 1-based number of that line in the input, counting empty lines.
- Groups that end up with no tabs are not returned.

Examples:
- `exportText([{name:"Work",tabs:[{url:"https://a.io",title:"A"},{url:"https://b.io",title:""}]},{name:"",tabs:[{url:"https://c.io",title:"C\nsee"}]}])` → `"# Work\nhttps://a.io | A\nhttps://b.io\n\n# Untitled\nhttps://c.io | C see"`
- `exportText([{name:"Empty",tabs:[]}])` → `""`
- `importText("https://a.io | A | B\r\n\r\n# Work\r\nhttps://b.io")` → `[{name:"Untitled",tabs:[{url:"https://a.io",title:"A | B"}]},{name:"Work",tabs:[{url:"https://b.io",title:"https://b.io"}]}]`
- `importText("# X\n\nnot a url")` → throws `SyntaxError` mentioning `line 3`

## 6. Pruning backups

```ts
export interface Backup { id: string; createdAt: number }  // epoch milliseconds
pruneBackups(backups: Backup[], now: number, policy: { keepLast: number; daily: number; weekly: number }):
  { keep: string[]; drop: string[] }
```

The input is in any order. "Newer" means larger `createdAt`; on a tie, the id that compares greater as a string is newer.

Backups with `createdAt > now` are always kept and are ignored by all three rules below (they use up no slots). Among the others, a backup is kept if **any** rule selects it:

- `keepLast`: it is one of the `keepLast` newest.
- `daily`: it is the newest backup of its UTC calendar day, and that day is one of the `daily` calendar days ending with the day of `now`. Days without backups still count towards that span.
- `weekly`: the same, with weeks running Monday to Sunday (UTC), for the `weekly` weeks ending with the week of `now`.

`keep` and `drop` together contain every id exactly once, each ordered newest first. Any policy value that is not a non-negative integer throws `RangeError`.

Examples. Times are written in UTC and stand for their epoch milliseconds. `now` is 2027-01-06T12:00, a Wednesday. The backups are: `m` 2027-01-06T09:00, `n` 2027-01-06T08:00, `o` 2027-01-04T10:00, `p` 2027-01-03T10:00, `q` 2026-12-28T10:00.
- `pruneBackups(all, now, {keepLast:0, daily:3, weekly:0})` → `{keep:["m","o"], drop:["n","p","q"]}`
- `pruneBackups(all, now, {keepLast:2, daily:0, weekly:2})` → `{keep:["m","n","p"], drop:["o","q"]}`
