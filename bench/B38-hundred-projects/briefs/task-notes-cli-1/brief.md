# Core logic for a terminal notes and task manager

Implement the logic behind a command-line tool that keeps tasks and notes. It is pure logic: no file access, no terminal I/O, no reading the clock. Values go in and values come out.

Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Use TypeScript and only the standard library. The code is run directly by Node's built-in type stripping, so use only erasable TypeScript syntax (no `enum`, no namespaces, no parameter properties) and write the `.ts` extension in relative imports.

## Shared types

```ts
export type Kind = "task" | "note";
export type Priority = "high" | "medium" | "low";
export interface Item {
  id: number;               // positive integer, unique in a list
  kind: Kind;
  title: string;
  tags: string[];           // lowercase, no "#", no duplicates
  priority: Priority | null;
  due: string | null;       // "YYYY-MM-DD"
  created: string;          // "YYYY-MM-DD"
  completed: string | null; // "YYYY-MM-DD"; null for open tasks and for all notes
}
```

An **open task** is a task whose `completed` is `null`; a **done task** is a task whose `completed` is not `null`.

A **tag name** is one or more of the ASCII letters, digits, `_` and `-`. Tags are case-insensitive and stored in lowercase.

All errors are thrown as `Error` (messages are up to you). No function may modify the arrays or objects passed to it. The `today` arguments and the items passed in are always valid.

## 1. `parseEntry(text: string): { title: string; tags: string[]; priority: Priority | null; due: string | null }`

Parses the quick-entry line a user types. The text is split into words on runs of whitespace; leading and trailing whitespace is ignored. Each word is handled as follows:

- **Tag:** `#` followed by a tag name, and nothing else. Tags are lowercased and de-duplicated, keeping the order of first appearance. Words such as `#`, `C#` or `#v1.2` are not tags; they are ordinary title words.
- **Priority:** exactly `!high`, `!medium` or `!low`, in any letter case. If several appear, the last wins. Any other word starting with `!` is an ordinary title word.
- **Due date:** any word starting with `due:` (lowercase). The rest of the word must be a real calendar date written as `YYYY-MM-DD` (four, two and two digits; Gregorian leap-year rules), otherwise throw. If several appear, each must be valid and the last wins.
- **Anything else** is a title word.

The title is the title words, in order, joined by single spaces, with their case preserved. If there are no title words, throw.

```ts
parseEntry("  Buy   milk #Home !HIGH due:2025-03-01 #home ")
// { title: "Buy milk", tags: ["home"], priority: "high", due: "2025-03-01" }

parseEntry("Learn C# !soon #dev !low !medium")
// { title: "Learn C# !soon", tags: ["dev"], priority: "medium", due: null }
```

## 2. `addItem(items: Item[], kind: Kind, text: string, today: string): { items: Item[]; item: Item }`

Parses `text` with the rules of `parseEntry` (including its errors) and creates a new item. Its `id` is one more than the largest `id` in `items`, or `1` if `items` is empty (gaps are not filled). `created` is `today` and `completed` is `null`. A note cannot have a priority or a due date: if `kind` is `"note"` and the text supplies either, throw. The returned `items` is a new array: the old items followed by the new one.

```ts
addItem([], "task", "Pay rent due:2025-02-01", "2025-01-15").item
// { id: 1, kind: "task", title: "Pay rent", tags: [], priority: null,
//   due: "2025-02-01", created: "2025-01-15", completed: null }

// where `list` holds items with ids 7 and 2
addItem(list, "note", "Wifi code is 1234 #home", "2025-01-15").item
// { id: 8, kind: "note", title: "Wifi code is 1234", tags: ["home"], priority: null,
//   due: null, created: "2025-01-15", completed: null }
```

## 3. `completeItem(items: Item[], id: number, today: string): Item[]`

Returns a new list, in the same order, in which the task with that `id` has `completed` set to `today`. Throw if no item has that `id`, if the item is a note, or if the task is already done.

```ts
// items: [task 1 (open), task 2 (open)]
completeItem(items, 2, "2025-01-20")  // [task 1 unchanged, task 2 with completed: "2025-01-20"]
completeItem(items, 9, "2025-01-20")  // throws
```

## 4. `editTags(items: Item[], id: number, changes: string[]): Item[]`

Returns a new list, in the same order, with the tags of the item with that `id` (task or note) changed. Each change is `+` or `-` followed by a tag name. Changes apply in the order given. `+` appends the tag to the end unless the item already has it (then nothing moves). `-` removes the tag if present and otherwise does nothing. Throw if no item has that `id`, or if any change is not of this form (for example `work`, `+`, `+#work` or `+two words`).

```ts
// item 1 has tags ["home", "urgent"]
editTags(items, 1, ["+Work", "-HOME"])    // item 1 tags: ["urgent", "work"]
editTags(items, 1, ["+home", "-nothing"]) // item 1 tags: ["home", "urgent"]
```

## 5. `searchItems(items: Item[], query: string): Item[]`

Returns the items that match **every** term of the query, in their original order. Terms are separated by whitespace. A query with no terms matches everything.

- `#name` (where `name` is a tag name) matches items that have exactly that tag, ignoring case.
- `is:open` matches open tasks, `is:done` done tasks, `is:task` all tasks, `is:note` notes. These are case-insensitive. Any other term starting with `is:` (in any case) throws, even if the list is empty.
- Any other term matches items whose **title** contains it, ignoring case. This includes `#` alone and `#v1.2`.
- A term of two or more characters starting with `-` is negated: it matches the items that the rest of the term (read by the rules above) does not match. A lone `-` is an ordinary title term.

```ts
// items: 1 = open task "Fix bike" [home], 2 = done task "Fix report" [work], 3 = note "Bike lock code" [homework]
searchItems(items, "BIKE")          // items 1 and 3
searchItems(items, "fix -is:done")  // item 1
```

## 6. `sortItems(items: Item[]): Item[]`

Returns a new array in display order: all open tasks, then all notes, then all done tasks.

- Open tasks: by `due` ascending, with no due date last; ties by priority (`high`, `medium`, `low`, none); then by `id` ascending.
- Notes: by `id` descending.
- Done tasks: by `completed` descending (most recent first); ties by `id` ascending.

```ts
// 1 open task (no due, high), 2 note, 3 open task (due 2025-02-01), 4 done task, 5 note
sortItems(items)  // ids in order: 3, 1, 5, 2, 4

// open tasks all due 2025-02-01: 1 (no priority), 2 (low), 3 (high)
sortItems(items)  // ids in order: 3, 2, 1
```

## 7. `formatList(items: Item[], today: string): string`

Renders one line per item, in the order given, joined with `\n` and with no trailing newline. An empty list renders as `No items.`

Each line is made of these parts joined by single spaces, omitting the parts that do not apply:

1. the `id`, right-aligned with spaces to the width of the longest `id` in the list;
2. a three-character marker: `[ ]` open task, `[x]` done task, ` - ` (space, hyphen, space) note;
3. the title;
4. `!high`, `!medium` or `!low` if the item has a priority;
5. `due:YYYY-MM-DD` if the item has a due date;
6. for open tasks only: `(overdue)` if the due date is before `today`, or `(today)` if it equals `today`;
7. each tag as `#tag`, in stored order.

```ts
formatList([
  /* 3: open task "Pay rent", high, due 2025-01-10, tags home, money */
  /* 12: note "Wifi code", tag home */
], "2025-01-15")
// " 3 [ ] Pay rent !high due:2025-01-10 (overdue) #home #money\n12  -  Wifi code #home"

formatList([], "2025-01-15")  // "No items."
```
