# Core logic for a terminal notes and task manager

Create `src/index.ts` (TypeScript; other files under `src/` are allowed) and export the six functions below. Use only the standard library. Everything is pure: no file, network or clock access, and arguments must not be modified.

All dates are strings in `YYYY-MM-DD` form in the Gregorian calendar (leap years included). Date arithmetic is on calendar days and must not depend on the machine's time zone. Years are always between 1000 and 9999.

## 1. `parseDue(input: string, today: string): string | null`

Turns what a user typed as a due date into a date. `today` is always a valid date. Leading and trailing whitespace in `input` is ignored, and matching is case-insensitive. The accepted forms are:

- `today` and `tomorrow`.
- `+Nd` (N days from today) and `+Nw` (N weeks from today), where N is 1 to 3 digits. `+0d` is today.
- A weekday name, either full (`monday` … `sunday`) or its first three letters (`mon` … `sun`). It means the first such day strictly after today, so today's own weekday means seven days later.
- A `YYYY-MM-DD` date (exactly 4, 2 and 2 digits) that really exists. It is returned as is, even if it is in the past.

Anything else, including an impossible date such as `2025-02-30` and the empty string, returns `null`.

Examples (2025-03-14 is a Friday):

- `parseDue("  Fri ", "2025-03-14")` → `"2025-03-21"`
- `parseDue("+2w", "2025-03-14")` → `"2025-03-28"`
- `parseDue("next week", "2025-03-14")` → `null`

## 2. `nextDue(due: string, rule: { every: number; unit: "day" | "week" | "month" }, completedOn: string): string`

Gives the next due date of a repeating task. The candidates are `due` plus k × `every` units, for k = 1, 2, 3, …. The result is the first candidate **strictly after** `completedOn`. At least one step is always taken, even if the task was completed before it was due.

For `month`, each candidate is computed from the original `due`: move k × `every` months forward and keep the day of the month of `due`; if that month is too short, use its last day. A short month does not affect later candidates.

Both dates are always valid. If `every` is not a positive integer, throw a `RangeError`.

Examples:

- `nextDue("2025-01-31", { every: 1, unit: "month" }, "2025-03-01")` → `"2025-03-31"`
- `nextDue("2025-03-01", { every: 1, unit: "week" }, "2025-03-20")` → `"2025-03-22"`

## 3. `resolveId(ids: string[], ref: string): Resolution`

```
type Resolution =
  | { status: "found"; id: string }
  | { status: "ambiguous"; matches: string[] }
  | { status: "missing" }
```

Finds the item a user means when they type a shortened ID. `ids` contains no two entries that are equal ignoring case. Trim whitespace from `ref`, then remove one leading `#` if present. Comparison ignores case.

- If the remaining text is empty, the result is `missing`.
- If an ID equals it, that ID is `found`, even if other IDs also start with it.
- Otherwise look at the IDs that start with it: none gives `missing`, exactly one gives `found`, and several give `ambiguous`.

Returned IDs keep their original casing. `matches` is sorted in ascending order of the lowercased IDs (plain character-code order). Returned objects have only the properties shown.

Examples:

- `resolveId(["a1f", "a1", "b7"], "#A1")` → `{ status: "found", id: "a1" }`
- `resolveId(["c9b", "C9A", "d00"], "c9")` → `{ status: "ambiguous", matches: ["C9A", "c9b"] }`

## 4. `wrapText(text: string, width: number): string[]`

Wraps a note body for the terminal and returns the lines. If `width` is not a positive integer, throw a `RangeError`. The text contains only ASCII characters.

- The text is split into paragraphs at `\n` or `\r\n`, and each is wrapped on its own. A paragraph that is empty or only spaces and tabs produces one line, `""`. So `""` gives `[""]`, and a trailing newline gives a final `""`.
- Words are separated by runs of spaces and tabs. Lines are filled greedily: a word goes on the current line if the line, one space and the word fit within `width`. Words on a line are joined by one space. Lines have no leading or trailing whitespace, apart from the bullet indent below.
- A word longer than `width` starts on a new line and is cut into pieces of `width` characters (the last may be shorter), one per line. Following words may join the last piece if they fit.
- A bullet paragraph is one that starts with exactly `- ` (no whitespace before the hyphen) and has at least one word after it, when `width` is 3 or more. The words after the marker are wrapped by the rules above to `width - 2`; the first resulting line is prefixed with `- ` and the others with two spaces. Any other paragraph is ordinary, and a hyphen in it is treated like any other character.

Examples:

- `wrapText("ab abcdefgh ij", 6)` → `["ab", "abcdef", "gh ij"]`
- `wrapText("- buy milk and eggs\n\nsoon", 10)` → `["- buy milk", "  and eggs", "", "soon"]`

## 5. `highlight(text: string, terms: string[], open: string, close: string): string`

Marks search hits. Every occurrence of every term in `text` is found, ignoring case, including occurrences that overlap each other. Matched stretches that overlap or touch are merged into one, and each merged stretch is wrapped in `open` and `close`. The rest of the text, and the original casing, are unchanged. Terms are literal text (no pattern syntax), and empty terms are ignored. Text and terms are ASCII.

Examples:

- `highlight("Call Bob about the bobcat", ["bob"], "[", "]")` → `"Call [Bob] about the [bob]cat"`
- `highlight("Banana", ["ana"], "<", ">")` → `"B<anana>"`

## 6. `taskProgress(tasks: Task[]): Progress[]`

```
type Task = { id: string; parentId: string | null; done: boolean }
type Progress = { id: string; done: number; total: number; percent: number; complete: boolean }
```

Rolls up subtask completion. Return one entry per task, in input order. IDs are unique, and children may appear before their parents.

- A task with no children has `total` 1, and `done` is 1 if its `done` flag is set, otherwise 0.
- A task with children counts the childless tasks anywhere below it: `total` is how many there are and `done` how many of them are done. Its own `done` flag is ignored.
- `percent` is `100 * done / total` rounded down. `complete` is true when `done` equals `total`.
- A `parentId` that matches no task is treated like `null`.
- If the parent links form a cycle (including a task that is its own parent), throw an `Error`.

Examples:

- `taskProgress([{id:"a",parentId:null,done:true},{id:"b",parentId:"a",done:false}])` → `[{id:"a",done:0,total:1,percent:0,complete:false},{id:"b",done:0,total:1,percent:0,complete:false}]`
- `taskProgress([{id:"x",parentId:"gone",done:true}])` → `[{id:"x",done:1,total:1,percent:100,complete:true}]`
