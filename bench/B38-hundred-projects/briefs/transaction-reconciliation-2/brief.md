# Transaction reconciliation: statement checks and exception analysis

Implement the core logic used around a bank reconciliation: checking a statement, spotting duplicates and split payments, explaining differences, ageing open items and proving the balances agree.

Create `src/index.ts` (TypeScript), exporting the six functions below. You may add other files under `src/`. Use only the language's standard library.

## Conventions

- All money values are whole numbers of cents (safe integers). Positive is money in, negative is money out.
- All dates are valid `YYYY-MM-DD` calendar dates. Differences between dates are counted in whole calendar days.
- Functions do not modify their arguments.
- Where an error is specified, throw a `RangeError`. No other input validation is required.

## 1. `checkRunningBalance(openingCents, lines)`

- `lines`: `{ id: string; amountCents: number; balanceCents: number }[]`, in statement order. `balanceCents` is the balance the bank reports after that line.
- Returns `{ breaks: { id: string; expectedCents: number; actualCents: number }[]; closingCents: number }`.

For each line the expected balance is the previous line's **reported** balance (the opening balance for the first line) plus this line's amount. If the reported balance differs, record a break with the expected and reported (`actualCents`) values. Because each line is checked against the previous reported balance, a single error is not carried forward as an expected value. Breaks are in statement order. `closingCents` is the last line's reported balance, or `openingCents` if there are no lines.

`checkRunningBalance(1000, [{id:"a",amountCents:500,balanceCents:1500},{id:"b",amountCents:-200,balanceCents:1300}])`
→ `{ breaks: [], closingCents: 1300 }`

`checkRunningBalance(1000, [{id:"a",amountCents:500,balanceCents:1600},{id:"b",amountCents:-200,balanceCents:1400}])`
→ `{ breaks: [{id:"a",expectedCents:1500,actualCents:1600}], closingCents: 1400 }`

## 2. `findDuplicates(lines, windowDays)`

- `lines`: `{ id: string; date: string; amountCents: number; description: string }[]`, in any order.
- Returns `string[][]`: groups of ids of probable duplicates.
- Throws `RangeError` if `windowDays` is not an integer of 0 or more.

Two lines are comparable if they have the same amount and the same normalised description. To normalise a description, ignore letter case, ignore leading and trailing whitespace, and treat each run of whitespace as one space.

Take comparable lines in date order (equal dates keep their input order). A line joins the current group if it is at most `windowDays` days after the **immediately preceding** comparable line; otherwise it starts a new group. A group can therefore span more than `windowDays` in total. Only groups of two or more are returned. Ids within a group are in the order just described. Groups are ordered by the date of their first member, ties broken by that member's input position.

`findDuplicates([{id:"1",date:"2024-03-05",amountCents:-999,description:"ACME  Ltd"},{id:"2",date:"2024-03-04",amountCents:-999,description:" acme ltd "},{id:"3",date:"2024-03-05",amountCents:-998,description:"acme ltd"}], 1)`
→ `[["2","1"]]`

`findDuplicates([{id:"a",date:"2024-01-01",amountCents:50,description:"fee"},{id:"b",date:"2024-01-03",amountCents:50,description:"fee"},{id:"c",date:"2024-01-05",amountCents:50,description:"fee"},{id:"d",date:"2024-01-08",amountCents:50,description:"fee"}], 2)`
→ `[["a","b","c"]]`

## 3. `findSplitMatch(targetCents, candidates, maxParts)`

Finds several ledger entries that together make up one bank amount.

- `candidates`: `{ id: string; amountCents: number }[]`, at most 20 of them.
- Returns `string[] | null`.
- Throws `RangeError` if `maxParts` is not an integer of 2 or more.

A solution is a set of at least 2 and at most `maxParts` distinct candidates (by position) whose amounts sum exactly to `targetCents`. Only candidates that are non-zero and have the same sign as the target may be used. A target of 0 never has a solution. A single candidate equal to the target is not a solution on its own.

If there are several solutions, choose the one with the fewest parts. Among those, compare their lists of input positions in ascending order and choose the lexicographically smallest (so positions 0,3 beat 1,2). Return its ids in input order, or `null` if there is no solution.

`findSplitMatch(1000, [{id:"a",amountCents:200},{id:"b",amountCents:300},{id:"c",amountCents:500},{id:"d",amountCents:700},{id:"e",amountCents:800}], 3)`
→ `["a","e"]`

`findSplitMatch(-600, [{id:"x",amountCents:-100},{id:"y",amountCents:-200},{id:"z",amountCents:-300}], 2)`
→ `null`

## 4. `classifyDifference(bankCents, ledgerCents, toleranceCents)`

- Returns `"match" | "sign-flipped" | "decimal-shift" | "transposed" | "small-difference" | "mismatch"`.
- Throws `RangeError` if `toleranceCents` is negative.

Return the first that applies, in this order:

1. `"match"`: the two amounts are equal.
2. `"sign-flipped"`: one is the negation of the other.
3. `"decimal-shift"`: both are non-zero with the same sign, and the absolute value of one is exactly 10 or 100 times that of the other.
4. `"transposed"`: both have the same sign, their absolute values written in cents as decimal integers have the same number of digits, and swapping exactly one pair of **adjacent** digits in one gives the other.
5. `"small-difference"`: the absolute difference is at most `toleranceCents`.
6. `"mismatch"`: anything else.

`classifyDifference(12345, 12354, 0)` → `"transposed"`

`classifyDifference(-500, -50000, 0)` → `"decimal-shift"`

`classifyDifference(1000, 1003, 5)` → `"small-difference"`

## 5. `ageOutstanding(items, asOf, bounds)`

- `items`: `{ id: string; date: string; amountCents: number }[]`.
- `asOf`: a date.
- `bounds`: upper age limits in days, e.g. `[30, 60]`.
- Returns `{ label: string; count: number; totalCents: number }[]`.
- Throws `RangeError` if `bounds` is empty, contains anything other than integers of 0 or more, or is not strictly ascending.

An item's age is the number of days from its date to `asOf`; an item dated after `asOf` has age 0. There is one bucket per bound plus a final open-ended one, all always returned, in ascending age order, including empty ones. Each bound is inclusive. The first bucket starts at 0 and each later one starts one day after the previous bound. Labels are `"<start>-<end>"` (even if start equals end), and `"<start>+"` for the last. `totalCents` is the signed sum of the bucket's amounts.

`ageOutstanding([{id:"a",date:"2024-03-01",amountCents:100},{id:"b",date:"2024-01-31",amountCents:-40},{id:"c",date:"2024-01-01",amountCents:7}], "2024-03-01", [30,60])`
→ `[{label:"0-30",count:2,totalCents:60},{label:"31-60",count:1,totalCents:7},{label:"61+",count:0,totalCents:0}]`

(The ages are 0, 30 and 60 days; 2024 is a leap year.)

`ageOutstanding([{id:"f",date:"2024-05-09",amountCents:5},{id:"g",date:"2024-05-01",amountCents:9}], "2024-05-02", [0])`
→ `[{label:"0-0",count:1,totalCents:5},{label:"1+",count:1,totalCents:9}]`

## 6. `buildBridge(input)`

- `input`: `{ statementClosingCents: number; ledgerClosingCents: number; unmatchedBank: { amountCents: number }[]; unmatchedLedger: { amountCents: number }[] }`.
- Returns `{ adjustedBankCents: number; adjustedLedgerCents: number; differenceCents: number; reconciled: boolean }`.

Items recorded in the ledger but not yet on the statement are added to the bank side: `adjustedBankCents` = statement closing + sum of `unmatchedLedger` amounts. Items on the statement but not yet in the ledger are added to the ledger side: `adjustedLedgerCents` = ledger closing + sum of `unmatchedBank` amounts. `differenceCents` = adjusted bank − adjusted ledger. `reconciled` is true only when the difference is exactly 0.

`buildBridge({statementClosingCents:10000, ledgerClosingCents:9000, unmatchedBank:[{amountCents:-25}], unmatchedLedger:[{amountCents:-1025}]})`
→ `{adjustedBankCents:8975, adjustedLedgerCents:8975, differenceCents:0, reconciled:true}`

`buildBridge({statementClosingCents:500, ledgerClosingCents:700, unmatchedBank:[], unmatchedLedger:[{amountCents:100}]})`
→ `{adjustedBankCents:600, adjustedLedgerCents:700, differenceCents:-100, reconciled:false}`
