# Core logic for an expense tracking chat bot

Write the logic behind a bot that records expenses from chat messages, categorizes them and reports totals. Create `src/index.ts` (you may add other files under `src/`) and export the seven functions below from `src/index.ts`. Use TypeScript and only the standard library. It must run directly under Node 22's built-in type stripping, so use only erasable syntax (no `enum`, no parameter properties) and include the `.ts` extension in relative imports.

Everything is pure: no network, files, clock or randomness. Functions must not modify their arguments. None of them needs to throw; you may assume arguments have the stated types, and that dates passed in are valid `YYYY-MM-DD` strings. Money is always an integer number of cents.

## Shared types

- `Period`: `"today" | "yesterday" | "week" | "month"`
- `CategoryRule`: `{ category: string; keywords: string[] }`
- `Expense`: `{ id: number; userId: string; amountCents: number; category: string; date: string; description: string }`
- `Summary`: `{ totalCents: number; count: number; byCategory: { category: string; totalCents: number; count: number }[] }`

## 1. `parseAmount(text: string): number | null`

Reads one amount and returns it in cents, or `null` if the text is not a valid amount. Surrounding whitespace is ignored. A valid amount is, in order:

- an optional `$`, immediately followed by
- a whole part: either plain digits, or digits correctly grouped with commas (one to three digits, then one or more groups of a comma and exactly three digits), then
- optionally a `.` followed by one or two digits.

Nothing else is allowed: no sign, no spaces inside, no `.5` or `12.`. An amount equal to zero is invalid.

Examples: `"12.5"` → `1250`; `"$1,234.05"` → `123405`; `"1,23"` → `null`; `"0.00"` → `null`.

## 2. `categorize(description: string, rules: CategoryRule[]): string`

Lowercase the description and split it into words, where a word is a maximal run of the characters `a-z` and `0-9` (every other character separates words). A rule's score is the number of words in the description that equal one of its keywords, ignoring case. A word that appears twice counts twice. Only whole words match. Each keyword is a single word.

Return the category of the rule with the highest score. On a tie, the rule listed first wins. If no rule scores above zero, return `"other"`.

Examples, with rules `[{category:"food",keywords:["lunch","coffee"]},{category:"travel",keywords:["taxi","train"]}]`:
`"Lunch, then coffee; taxi home"` → `"food"`; `"taxis"` → `"other"`.

## 3. `parseMessage(text: string, today: string)`

Turns a chat message into a command. Split the trimmed message into tokens on runs of whitespace. It returns one of:

- `{ type: "help" }`: the message is exactly the one token `help`.
- `{ type: "undo" }`: the message is exactly the one token `undo`.
- `{ type: "report", period: Period }`: the message is `report` alone (period `"month"`), or `report` followed by exactly one period name.
- `{ type: "expense", amountCents: number, description: string, category: string | null, date: string }`
- `{ type: "unknown" }`

Command words and period names are case-insensitive. Any message that is not exactly one of the three commands above is read as an expense, by these rules:

- A token made of `#` followed by at least one character sets the category: the rest of the token, lowercased. It is removed from the description. Without such a token, `category` is `null`. A lone `#` is an ordinary word.
- A date token is either the word `yesterday` (case-insensitive), meaning the day before `today`, or a real calendar date written as `YYYY-MM-DD`. It sets `date` and is removed from the description. Without one, `date` is `today`. An impossible date such as `2026-02-30` is an ordinary word.
- If there are several category tokens, or several date tokens, the last one of each kind wins and all of them are removed.
- The amount is the first token that `parseAmount` accepts. If there is none, the result is `unknown`. Later tokens that look like amounts stay in the description.
- The description is the remaining tokens, in their original order and case, joined with single spaces. It may be empty.

Examples, with `today` = `"2026-03-01"`:
- `"Coffee  4.50 yesterday #Food"` → `{type:"expense", amountCents:450, description:"Coffee", category:"food", date:"2026-02-28"}`
- `"$20 taxi 2"` → `{type:"expense", amountCents:2000, description:"taxi 2", category:null, date:"2026-03-01"}`
- `"Report WEEK"` → `{type:"report", period:"week"}`

## 4. `periodRange(period: Period, today: string): { from: string; to: string }`

Returns the first and last day of the period, both inclusive, as `YYYY-MM-DD`.

- `today`: just `today`.
- `yesterday`: just the day before `today`.
- `week`: from the Monday of the week containing `today` up to `today` (weeks run Monday to Sunday).
- `month`: from the first day of `today`'s month up to `today`.

Examples: `("week", "2026-03-01")` (a Sunday) → `{from:"2026-02-23", to:"2026-03-01"}`; `("yesterday", "2026-01-01")` → `{from:"2025-12-31", to:"2025-12-31"}`.

## 5. `summarize(expenses: Expense[], userId: string, from: string, to: string): Summary`

Totals the expenses that belong to `userId` and have a date from `from` to `to`, inclusive. `byCategory` has one entry per category present among them, sorted by `totalCents` from largest to smallest; equal totals are sorted by category name in ascending code-unit order.

Examples: take expenses of user `"a"`: 500 in `food` on `2026-03-01`, 900 in `travel` on `2026-03-02` and 300 in `food` on `2026-03-03`.
- user `"a"`, from `2026-03-01` to `2026-03-03` → `{totalCents:1700, count:3, byCategory:[{category:"travel",totalCents:900,count:1},{category:"food",totalCents:800,count:2}]}`
- user `"a"`, from `2026-04-01` to `2026-04-30` → `{totalCents:0, count:0, byCategory:[]}`

## 6. `formatReport(title: string, summary: Summary): string`

Renders a summary as text, with lines joined by `\n` and no trailing newline.

- If `count` is 0, the result is `<title>: no expenses`.
- Otherwise the first line is `<title>: <money> (<count> expenses)`, using `expense` in place of `expenses` when the count is 1.
- Then one line per `byCategory` entry, in the order given: `- <category>: <money> (<p>%)`, where `p` is that category's share of `totalCents` as a whole percentage, with halves rounded up. Percentages are not adjusted to add up to 100.

`<money>` is `$`, the dollars with a comma between each group of three digits, a `.`, and exactly two cent digits, for example `$0.05` or `$1,234.50`.

Examples:
- `("March", {totalCents:0,count:0,byCategory:[]})` → `"March: no expenses"`
- `("March", {totalCents:123450,count:2,byCategory:[{category:"rent",totalCents:120000,count:1},{category:"food",totalCents:3450,count:1}]})` → `"March: $1,234.50 (2 expenses)\n- rent: $1,200.00 (97%)\n- food: $34.50 (3%)"`

## 7. `undoLast(expenses: Expense[], userId: string): { expenses: Expense[]; removed: Expense | null }`

Removes the user's most recently recorded expense, which is the one with the largest `id` among those with that `userId` (ids are unique; neither array order nor `date` matters). Returns a list of the other expenses in their original order, and the removed expense. If the user has no expenses, `removed` is `null` and the list has the same contents as the input.

Examples, with `e1 = {id:1,userId:"a",...}`, `e2 = {id:2,userId:"b",...}`, `e3 = {id:3,userId:"a",...}`:
- `([e3, e1, e2], "a")` → `{expenses:[e1, e2], removed:e3}`
- `([e1], "b")` → `{expenses:[e1], removed:null}`
