# Expense chat bot core: dates, corrections, splits, budgets, recurrences, duplicates, export

Write the core logic in TypeScript. Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Use only the standard library. Everything is pure logic: no clock, randomness, network or files. Inputs must not be mutated.

## Conventions

- Money is an integer number of cents.
- A date is a string `YYYY-MM-DD` naming a real Gregorian calendar date (leap years apply), with exactly that zero-padded shape. Years are between 1900 and 2999. A "valid date" below means this; `2025-02-29` and `2025-3-1` are not valid.
- Where an error is required, throw a `RangeError`. Inputs not mentioned as errors need no checking.

## 1. `resolveDate(phrase: string, today: string): string | null`

Turns the date part of a chat message into a date. Before matching, the phrase is trimmed, runs of whitespace become one space, and letter case is ignored.

- `today` gives the `today` argument; `yesterday` gives the day before it.
- `N days ago` or `N day ago`, where N is one or more digits (either word is accepted with any N; `0 days ago` is today).
- A full English weekday name (`monday` … `sunday`): the most recent such day on or before `today` (today itself counts).
- `last <weekday>`: the most recent such day strictly before `today` (if today is that weekday, the answer is 7 days earlier).
- A valid date is returned as it is, even if it is after `today`.
- Anything else, including an invalid date such as `2025-02-30`, returns `null`.

An invalid `today` argument is an error.

Examples (2025-03-12 is a Wednesday):
- `resolveDate("  3   Days Ago ", "2025-03-12")` → `"2025-03-09"`
- `resolveDate("last wednesday", "2025-03-12")` → `"2025-03-05"`
- `resolveDate("friday", "2025-03-12")` → `"2025-03-07"`
- `resolveDate("next week", "2025-03-12")` → `null`

## 2. `applyCommands(commands: Command[]): Expense[]`

Replays a chat history of commands, in order, and returns the expenses that exist at the end.

```
Command =
  | { type: "add"; user: string; amountCents: number; category: string; date: string }
  | { type: "delete"; user: string; id: number }
  | { type: "recategorize"; user: string; id: number; category: string }
  | { type: "undo"; user: string }
Expense = { id: number; user: string; amountCents: number; category: string; date: string }
```

- Each `add` creates an expense with the next id: 1, 2, 3, … across all users. Ids are never reused, even after an undo.
- `delete` and `recategorize` only work on an existing (not deleted, not undone) expense belonging to the same user. Otherwise the command is ignored completely.
- `undo` reverses that user's most recent change that has not already been undone. A change is an `add`, or a `delete` or `recategorize` that was not ignored (recategorizing to the same category still counts). Undoing an add removes the expense; undoing a delete restores it with its old id and contents; undoing a recategorize restores the previous category.
- Repeated undos step further back. Undos cannot themselves be undone. With nothing left to undo, `undo` does nothing. One user's undo never reverses another user's changes.

The result is ordered by ascending id. Each item has exactly the five `Expense` fields.

Examples:
- `applyCommands([{type:"add",user:"ann",amountCents:500,category:"food",date:"2025-03-01"}, {type:"recategorize",user:"ann",id:1,category:"fun"}, {type:"undo",user:"ann"}])` → `[{id:1,user:"ann",amountCents:500,category:"food",date:"2025-03-01"}]`
- `applyCommands([{type:"add",user:"ann",amountCents:500,category:"food",date:"2025-03-01"}, {type:"undo",user:"ann"}, {type:"add",user:"ann",amountCents:700,category:"fun",date:"2025-03-02"}])` → `[{id:2,user:"ann",amountCents:700,category:"fun",date:"2025-03-02"}]`

## 3. `splitAmount(totalCents: number, participants: { name: string; weight?: number }[]): { name: string; cents: number }[]`

Splits a shared expense in proportion to the weights (a missing weight is 1). Each person first gets their exact share rounded down. The leftover cents are then handed out one each, to those whose exact share had the largest fractional part first; ties go to whoever comes earlier in the input. The shares always add up to `totalCents`. The result is in input order.

Errors: `totalCents` is not a non-negative integer; the list is empty; two participants have the same name (exact comparison); a weight is not a positive integer.

Examples:
- `splitAmount(1000, [{name:"a"},{name:"b"},{name:"c"}])` → `[{name:"a",cents:334},{name:"b",cents:333},{name:"c",cents:333}]`
- `splitAmount(100, [{name:"a",weight:1},{name:"b",weight:2}])` → `[{name:"a",cents:33},{name:"b",cents:67}]`

## 4. `budgetStatus(expenses: { amountCents: number; category: string; date: string }[], budgets: Record<string, number>, month: string): BudgetLine[]`

`BudgetLine = { category: string; spentCents: number; limitCents: number; remainingCents: number; percentUsed: number; status: "ok" | "warning" | "over" }`

Returns one line for every category in `budgets` (none for unbudgeted categories), sorted by category name in ascending plain string order (UTF-16 code units, so uppercase before lowercase).

- `month` is `YYYY-MM`. Only expenses dated in that month count; category names must match exactly. Negative amounts (refunds) reduce the total.
- `remainingCents` is limit minus spent (may be negative).
- `percentUsed` is spent × 100 / limit, rounded down (toward negative infinity).
- `status` is `over` when spent is greater than the limit; otherwise `warning` when spent is at least 80% of the limit (including exactly 100%); otherwise `ok`.

Errors: `month` is not four digits, a hyphen and a month `01`–`12`; any budget limit is not a positive integer.

Examples:
- `budgetStatus([{amountCents:850,category:"food",date:"2025-03-02"},{amountCents:900,category:"food",date:"2025-04-01"}], {food:1000}, "2025-03")` → `[{category:"food",spentCents:850,limitCents:1000,remainingCents:150,percentUsed:85,status:"warning"}]`
- `budgetStatus([{amountCents:301,category:"fun",date:"2025-03-31"}], {fun:300, Bills:100}, "2025-03")` → `[{category:"Bills",spentCents:0,limitCents:100,remainingCents:100,percentUsed:0,status:"ok"},{category:"fun",spentCents:301,limitCents:300,remainingCents:-1,percentUsed:100,status:"over"}]`

## 5. `expandRecurring(rule: Rule, from: string, to: string): { amountCents: number; category: string; date: string }[]`

`Rule = { amountCents: number; category: string; frequency: "weekly" | "monthly"; startDate: string; endDate?: string }`

Lists the occurrences of a recurring expense dated from `from` to `to`, both inclusive, oldest first.

- The first occurrence is `startDate`; there are none before it. If `endDate` is given, there are none after it (an occurrence on `endDate` counts).
- `weekly`: every 7 days from `startDate`.
- `monthly`: once per month on the day-of-month of `startDate`. In a month too short for that day, use the month's last day; later months go back to the original day.
- If `from` is after `to`, the result is empty.

Errors: `startDate`, `endDate` (when given), `from` or `to` is not a valid date.

Examples:
- `expandRecurring({amountCents:999,category:"subs",frequency:"monthly",startDate:"2025-01-31"}, "2025-02-01", "2025-04-30")` → `[{amountCents:999,category:"subs",date:"2025-02-28"},{amountCents:999,category:"subs",date:"2025-03-31"},{amountCents:999,category:"subs",date:"2025-04-30"}]`
- `expandRecurring({amountCents:50,category:"bus",frequency:"weekly",startDate:"2025-03-03",endDate:"2025-03-10"}, "2025-03-01", "2025-03-31")` → `[{amountCents:50,category:"bus",date:"2025-03-03"},{amountCents:50,category:"bus",date:"2025-03-10"}]`

## 6. `findDuplicates(messages: { id: string; user: string; text: string; timestamp: number }[], windowMs: number): string[]`

Chat platforms redeliver messages and people double-send. Returns the ids of the messages to skip, in input order. Messages are given in non-decreasing `timestamp` order (milliseconds).

Two messages match when they have the same `user` and the same text after trimming, collapsing runs of whitespace to one space and ignoring case. A message is a duplicate when it matches an earlier non-duplicate ("original") and its timestamp is at most `windowMs` after that original's. Duplicates do not extend the window. A matching message later than the window is not a duplicate and becomes the new original.

Errors: `windowMs` is negative.

Examples:
- `findDuplicates([{id:"1",user:"ann",text:"Lunch 12",timestamp:0},{id:"2",user:"ann",text:" lunch   12 ",timestamp:60},{id:"3",user:"ann",text:"lunch 12",timestamp:120}], 100)` → `["2"]`
- `findDuplicates([{id:"1",user:"ann",text:"taxi 9",timestamp:0},{id:"2",user:"bob",text:"taxi 9",timestamp:1}], 100)` → `[]`

## 7. `toCsv(expenses: { id: number; date: string; category: string; amountCents: number; note: string }[]): string`

Exports expenses as CSV text.

- The first line is `id,date,category,amount,note`. Rows follow, sorted by date, then by numeric id. Lines are joined with `\n`, with no trailing newline. An empty list gives just the header.
- `amount` is the cents as a decimal with exactly two places and no thousands separators, with a leading `-` if negative (`5` → `0.05`, `-1250` → `-12.50`).
- Spreadsheet safety: if `category` or `note` starts with `=`, `+`, `-` or `@`, put a single quote `'` in front of it. This does not apply to `amount`.
- Then, if a `category` or `note` value contains a comma, a double quote, `\r` or `\n`, or starts or ends with a space, wrap it in double quotes and double every double quote inside. Otherwise write it as it is.

Examples:
- `toCsv([{id:2,date:"2025-03-02",category:"food",amountCents:5,note:"a, b"},{id:1,date:"2025-03-02",category:"fun",amountCents:-1250,note:""}])` → `"id,date,category,amount,note\n1,2025-03-02,fun,-12.50,\n2,2025-03-02,food,0.05,\"a, b\""`
- `toCsv([{id:1,date:"2025-01-01",category:"misc",amountCents:100,note:"=SUM(A1)"}])` → `"id,date,category,amount,note\n1,2025-01-01,misc,1.00,'=SUM(A1)"`
