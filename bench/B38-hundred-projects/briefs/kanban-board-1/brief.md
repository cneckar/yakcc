# Kanban board core logic

Create `src/index.ts` (TypeScript), exporting the seven functions below. Use only the language's standard library. All functions are pure: they never modify their arguments (arrays or the objects inside them).

## Shared types

Export this type:

```ts
type Card = { id: string; columnId: string; position: number; title: string;
              assignee: string | null; labels: string[]; version: number };
```

Card ids are unique within a card list. The order of cards in a list has no bearing on their order on the board; board order within a column is defined by `sortColumn`.

The examples use `c(id, columnId, position, version)` as shorthand for a card with those values, `title: id`, `assignee: null` and `labels: []`.

## 1. `sortColumn(cards: Card[], columnId: string): Card[]`

Returns a new array holding the cards of that column, ordered by `position` ascending. Equal positions are ordered by `id` ascending, comparing plain string code units (so `"B"` comes before `"a"`). A column with no cards gives `[]`.

- `sortColumn([c("b","todo",20,1), c("x","done",1,1), c("a","todo",10,1)], "todo")` → `[c("a","todo",10,1), c("b","todo",20,1)]`
- `sortColumn([c("a","todo",5,1), c("B","todo",5,1)], "todo")` → `[c("B","todo",5,1), c("a","todo",5,1)]`

## 2. `positionForIndex(positions: number[], index: number): number | null`

`positions` holds the positions of a column's cards in ascending order. The result is the position for a new card that is to end up at `index`.

- `index` must be an integer from 0 to `positions.length` inclusive; otherwise throw a `RangeError`.
- Empty list: `1024`.
- Index 0 of a non-empty list: the first position minus `1024`.
- Index equal to the length of a non-empty list: the last position plus `1024`.
- Otherwise: the arithmetic mean of the two neighbours (not rounded). If that number is not strictly greater than the lower neighbour and strictly less than the upper one (there is no room left), return `null`.

Examples:
- `positionForIndex([1024, 2048], 1)` → `1536`
- `positionForIndex([1024, 2048], 0)` → `0`
- `positionForIndex([5, 5], 1)` → `null`

## 3. `moveCard(cards: Card[], cardId: string, toColumnId: string, toIndex: number): Card[]`

Moves one card, as after a drag and drop, and returns the new card list. The list keeps the same order as the input; only card contents change.

- An unknown `cardId` throws an `Error`.
- `toIndex` must be a non-negative integer, otherwise throw a `RangeError`.
- `toIndex` is the index the card should have in the destination column (in `sortColumn` order) after the move; that is, it counts the destination column's cards **without** the moved card. A value past the end means the end.
- If the destination is the card's current column and the (clamped) index is the card's current index, nothing changes: no position or version is altered.
- Otherwise the moved card gets `columnId = toColumnId`, its `version` increases by 1, and its position is what `positionForIndex` gives for the destination positions (without the moved card) at that index.
- If there is no room (`null`), renumber the whole destination column, including the moved card at its new index, as `1024, 2048, 3072, …`. Only the moved card's version increases; the other renumbered cards keep theirs. Cards in other columns are untouched.

Examples:
- `moveCard([c("a","todo",1024,1), c("b","done",1024,1)], "a", "done", 1)` → `[c("a","done",2048,2), c("b","done",1024,1)]`
- `moveCard([c("a","t",5,1), c("b","t",5,1), c("m","u",9,3)], "m", "t", 1)` → `[c("a","t",1024,1), c("b","t",3072,1), c("m","t",2048,4)]`

## 4. `dropIndex(rects: { id: string; top: number; height: number }[], pointerY: number, draggedId: string): number`

Works out where a dragged card would land. `rects` are the on-screen boxes of the cards in the target column, listed top to bottom; y grows downwards. The entry whose id is `draggedId`, if present, is ignored. The result is the number of remaining boxes whose vertical midpoint (`top + height / 2`) is strictly above (less than) `pointerY`. So a pointer exactly on a midpoint inserts before that card. An empty column gives `0`.

With `r = [{id:"a",top:0,height:100}, {id:"b",top:100,height:50}]`:
- `dropIndex(r, 60, "z")` → `1`
- `dropIndex(r, 200, "a")` → `1`

## 5. `applyEvents(cards: Card[], events: BoardEvent[]): Card[]`

Applies live updates from the server, one at a time in the given order, and returns the resulting list. Events may be duplicated or arrive late, so versions decide what is applied. Export the type:

```ts
type BoardEvent =
  | { type: "created"; card: Card }
  | { type: "updated"; id: string; version: number;
      changes: Partial<Pick<Card, "columnId" | "position" | "title" | "assignee" | "labels">> }
  | { type: "deleted"; id: string; version: number };
```

- `created`: if no card has that id, append it at the end of the list. If one does, replace it in place only when the event's card has a strictly greater version; otherwise ignore the event.
- `updated`: ignore it if the card is unknown or the event's version is not strictly greater than the card's. Otherwise overwrite the fields present in `changes` (a `labels` array replaces the old one; `assignee: null` unassigns) and set the card's version to the event's version. The card keeps its place in the list.
- `deleted`: ignore it if the card is unknown or the event's version is not strictly greater than the card's. Otherwise remove the card.
- Deletions are not remembered: a later `created` for a removed id appends it again.

Examples:
- `applyEvents([c("a","todo",1,2)], [{type:"updated",id:"a",version:3,changes:{columnId:"done"}}, {type:"updated",id:"a",version:3,changes:{columnId:"todo"}}])` → `[c("a","done",1,3)]`
- `applyEvents([c("a","todo",1,2)], [{type:"deleted",id:"a",version:3}, {type:"created",card:c("b","todo",2,1)}])` → `[c("b","todo",2,1)]`

## 6. `filterCards(cards: Card[], query: { text?: string; assignee?: string | null; labels?: string[] }): Card[]`

Returns the cards matching every given criterion, in their input order.

- `text`: split on whitespace into terms; every term must occur as a substring of the title, ignoring case. Missing, empty or all-whitespace text matches everything.
- `assignee`: a string matches cards with exactly that assignee; `null` matches only unassigned cards; if missing (or `undefined`), any assignee matches.
- `labels`: the card must have every listed label (exact, case-sensitive). Missing or empty matches everything.

With `x = {...c("x","t",1,1), title:"Fix login bug", assignee:"ann", labels:["bug","ui"]}` and `y = {...c("y","t",2,1), title:"Write docs"}`:
- `filterCards([x, y], {text:"BUG  fix"})` → `[x]`
- `filterCards([x, y], {assignee:null})` → `[y]`

## 7. `columnSummaries(columns: { id: string; limit: number | null }[], cards: Card[])`

Reports each column's work-in-progress state. Returns one `{ columnId: string; count: number; limit: number | null; status: "ok" | "full" | "over" }` per entry of `columns`, in that order. `count` is the number of cards in the column. `status` is `"ok"` if the limit is `null` or the count is below it, `"full"` if the count equals the limit, and `"over"` if it exceeds it. A limit of `0` is a real limit. Cards whose column is not listed are ignored.

Examples:
- `columnSummaries([{id:"todo",limit:1}, {id:"done",limit:null}], [c("a","todo",1,1)])` → `[{columnId:"todo",count:1,limit:1,status:"full"}, {columnId:"done",count:0,limit:null,status:"ok"}]`
- `columnSummaries([{id:"doing",limit:0}], [c("a","doing",1,1)])` → `[{columnId:"doing",count:1,limit:0,status:"over"}]`
