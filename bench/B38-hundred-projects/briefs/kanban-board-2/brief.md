# Kanban board core: quick add, drop targets, live sync and card timing

Implement six pieces of pure logic in TypeScript. Create `src/index.ts` and export the six functions below from it (you may add other files under `src/`). Use only the standard library. None of the functions may read the clock or modify their arguments.

A **valid date** is a string of exactly the form `YYYY-MM-DD` (four, two and two digits) that names a real day in the Gregorian calendar, leap years included.

## 1. `parseQuickAdd(input: string): QuickCard`

`QuickCard` is `{ title: string; labels: string[]; assignees: string[]; priority: "low" | "medium" | "high" | null; due: string | null }`.

Turns one line of typed text into a card. The input is split into tokens on runs of whitespace; leading and trailing whitespace is ignored. Each whole token is classified:

- `#name` is a label and `@name` an assignee, where `name` is one or more of ASCII letters, digits, `_` or `-`. Names are lowercased, duplicates (after lowercasing) are dropped, and order of first appearance is kept. The `#`/`@` is not part of the name.
- `!low`, `!medium`, `!high` (any letter case) set the priority, reported in lowercase.
- `due:` (any letter case) followed by a valid date sets the due date.
- Anything else is a title word, kept unchanged. This includes a lone `#`, `C#`, `#a.b`, `!urgent` and `due:2026-02-30`.

If priority or due appears more than once, the last one wins; none of them go into the title. The title is the title words joined by single spaces. If the title would be empty, throw an `Error`. Missing priority and due are `null`.

Examples:

- `"Fix login #Bug @ana !high due:2026-03-01"` → `{ title: "Fix login", labels: ["bug"], assignees: ["ana"], priority: "high", due: "2026-03-01" }`
- `"  Learn   C# #x #X !low !MEDIUM "` → `{ title: "Learn C#", labels: ["x"], assignees: [], priority: "medium", due: null }`

## 2. `dropTarget(cards: Rect[], pointerY: number, draggedId: string): { index: number; changed: boolean }`

`Rect` is `{ id: string; top: number; height: number }`. `cards` are the cards of the column under the pointer, listed top to bottom. The dragged card may or may not be among them.

`index` is the position the dragged card would take in the column, counted with the dragged card itself left out of the list. It equals the number of other cards whose vertical midpoint (`top + height / 2`) is strictly less than `pointerY`. (A pointer exactly on a midpoint therefore drops before that card.) The other cards' coordinates are used as given.

`changed` is `false` only when the dragged card is in `cards` and `index` equals its current position in `cards`; otherwise it is `true`.

Examples, with `cards = [{id:"a",top:0,height:40},{id:"b",top:50,height:40},{id:"c",top:100,height:40}]`:

- `dropTarget(cards, 75, "a")` → `{ index: 1, changed: true }`
- `dropTarget(cards, 70, "b")` → `{ index: 1, changed: false }`

## 3. `applyEvents(state: SyncState, events: BoardEvent[]): SyncState`

Applies live updates that may arrive late, out of order or more than once.

`SyncState` is `{ seq: number; cards: Record<string, { title: string; column: string }>; pending: BoardEvent[] }`, where `seq` is the number of the last applied event. A `BoardEvent` is one of:

- `{ seq, type: "add", id, title, column }`
- `{ seq, type: "move", id, column }`
- `{ seq, type: "rename", id, title }`
- `{ seq, type: "remove", id }`

Rules:

- Consider `state.pending` followed by `events`. Drop every event whose `seq` is less than or equal to `state.seq`. If several share a `seq`, only the first of them in that order counts.
- Apply events numbered `state.seq + 1`, `+2`, and so on, for as long as the next number is available. The returned `seq` is the last one applied.
- Events beyond a gap are returned unchanged in `pending`, sorted by `seq` ascending.
- `add` creates the card, replacing any card with the same id. `move` changes only the column, `rename` only the title, and `remove` deletes the card. `move`, `rename` and `remove` for an unknown id change no card, but still count as applied.

Examples:

- `applyEvents({seq:0,cards:{},pending:[]}, [{seq:2,type:"move",id:"a",column:"done"},{seq:1,type:"add",id:"a",title:"T",column:"todo"}])` → `{ seq: 2, cards: { a: { title: "T", column: "done" } }, pending: [] }`
- `applyEvents({seq:5,cards:{},pending:[]}, [{seq:7,type:"remove",id:"z"},{seq:5,type:"remove",id:"q"}])` → `{ seq: 5, cards: {}, pending: [{seq:7,type:"remove",id:"z"}] }`

## 4. `timeInColumns(history: { column: string; at: number }[], now: number): Record<string, number>`

Each history entry says that a card entered `column` at time `at` (milliseconds). Entries may be in any order; order them by `at`, keeping the input order for equal times. Entries with `at` greater than `now` are ignored. Each remaining entry lasts until the next one's `at`, and the last lasts until `now`. Return the total per column, summing repeat visits. A column with a remaining entry appears even if its total is `0`. With no remaining entries, return `{}`.

Examples:

- `timeInColumns([{column:"todo",at:0},{column:"doing",at:10},{column:"todo",at:30}], 35)` → `{ todo: 15, doing: 20 }`
- `timeInColumns([{column:"b",at:5},{column:"a",at:0},{column:"c",at:99}], 5)` → `{ a: 5, b: 0 }`

## 5. `dueStatus(due: string | null, today: string, done: boolean): "none" | "done" | "overdue" | "today" | "soon" | "later"`

Throw a `RangeError` if `today` is not a valid date, or if `due` is neither `null` nor a valid date. This check comes first, whatever the other arguments are. Then the first matching rule wins:

1. `due` is `null` → `"none"`
2. `done` is true → `"done"`
3. `due` is before `today` → `"overdue"`
4. `due` equals `today` → `"today"`
5. `due` is 1, 2 or 3 calendar days after `today` → `"soon"`
6. otherwise → `"later"`

Examples:

- `dueStatus("2028-03-01", "2028-02-27", false)` → `"soon"` (3 days, 2028 is a leap year)
- `dueStatus("2026-01-01", "2026-06-01", true)` → `"done"`

## 6. `groupActivity(moves: Move[], windowMs: number): Group[]`

Condenses the activity feed. `Move` is `{ actor: string; cardId: string; from: string; to: string; at: number }`, and `moves` is already in chronological order. `Group` is `{ actor: string; cardId: string; from: string; to: string; start: number; end: number; count: number }`.

A move joins the group immediately before it when it has the same `actor` and `cardId` and its `at` minus that group's `end` is at most `windowMs`. Otherwise it starts a new group. A group takes `from` and `start` from its first move, `to` and `end` from its last, and `count` is its number of moves.

After all grouping is finished, remove every group whose `from` equals its `to` (including a single move of that kind). Removing a group never causes its neighbours to merge.

Examples:

- `groupActivity([{actor:"u",cardId:"1",from:"a",to:"b",at:0},{actor:"u",cardId:"1",from:"b",to:"c",at:100}], 100)` → `[{ actor: "u", cardId: "1", from: "a", to: "c", start: 0, end: 100, count: 2 }]`
- `groupActivity([{actor:"u",cardId:"1",from:"a",to:"b",at:0},{actor:"u",cardId:"1",from:"b",to:"a",at:1}], 10)` → `[]`
