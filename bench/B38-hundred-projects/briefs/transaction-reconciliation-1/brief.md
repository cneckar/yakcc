# Bank statement reconciliation: core logic

Implement the core of a job that matches bank statement lines against ledger entries and flags discrepancies.

Create `src/index.ts` in TypeScript (you may add other files under `src/`). Use only the standard library. Export the six functions below. All are pure: they take values, return values, and must not modify their inputs.

## Shared type

Bank lines and ledger entries have the same shape. Export it as `Txn`:

- `id: string`, unique within its own list (a bank line and a ledger entry may share an id)
- `date: string`, in `YYYY-MM-DD` form
- `amountCents: number`, a signed integer
- `reference: string`, free text, possibly empty

## 1. `parseAmount(text: string): number`

Converts an amount as written on a statement into integer cents.

- Leading and trailing whitespace is ignored.
- The number is written either as plain digits (`1234`) or with comma thousands separators (`1,234`). With commas, the first group has 1 to 3 digits and every later group exactly 3.
- It may have a decimal point followed by 1 or 2 digits (`0.5` means 50 cents). At least one digit must come before the point, and a point must be followed by a digit.
- A negative amount is written with a leading `-` or by wrapping the number in parentheses. A leading `+` is allowed for positive amounts. At most one of these notations may be used, and there is no whitespace between the sign or parentheses and the number.
- Zero is always returned as `0`, never `-0`.
- Anything else (empty string, currency symbols, letters, three decimals, bad grouping) throws an `Error`.
- Inputs are small enough that the result is a safe integer.

| input | result |
|---|---|
| `"1,234.56"` | `123456` |
| `" (12.5) "` | `-1250` |
| `"-7"` | `-700` |

## 2. `daysBetween(from: string, to: string): number`

Returns the number of calendar days from `from` to `to`: positive if `to` is later, negative if earlier, `0` if equal.

Both must be exactly `YYYY-MM-DD` (four, two and two digits, no surrounding whitespace) and must be real Gregorian calendar dates, leap years included. Otherwise throw an `Error`. Years can be assumed to lie between 1900 and 2999.

| from, to | result |
|---|---|
| `"2024-02-28"`, `"2024-03-01"` | `2` |
| `"2025-01-01"`, `"2024-12-31"` | `-1` |

## 3. `normalizeReference(reference: string): string`

Puts a reference into a comparable form, in this order:

1. Remove every character that is not an ASCII letter or digit.
2. Uppercase what remains.
3. In each maximal run of consecutive digits, remove leading zeros. A run consisting only of zeros becomes a single `0`.

| input | result |
|---|---|
| `"inv-00123"` | `"INV123"` |
| `" Ref: 000 / ab 010"` | `"REF0AB10"` |

In the second example, removing the separators first gives `Ref000ab010`, so the digit runs are `000` and `010`.

## 4. `findDuplicates(txns: Txn[]): string[][]`

Finds likely double entries within one list. Transactions are duplicates of each other when they have the same `date`, the same `amountCents` and the same normalized reference. A transaction whose normalized reference is empty is never a duplicate.

Returns one array of ids for each group of two or more. Ids within a group are in input order, and groups are ordered by the position of their first member. With no duplicates, return `[]`.

Example 1: for

- `a`: 2025-03-01, 500, `"INV-1"`
- `b`: 2025-03-01, 900, `"X"`
- `c`: 2025-03-01, 500, `"inv 001"`

the result is `[["a","c"]]`.

Example 2: for two transactions `a` and `b`, both 2025-03-01, 500, `"--"`, the result is `[]`.

## 5. `matchTransactions(bank: Txn[], ledger: Txn[], options?: { dateWindowDays?: number }): MatchResult`

```
MatchResult = {
  matches: { bankId: string; ledgerId: string; type: "reference" | "amount-date" | "amount-mismatch" }[];
  unmatchedBank: string[];
  unmatchedLedger: string[];
}
```

Pairs bank lines with ledger entries one to one: once either side is matched it cannot be used again.

A pair is only ever eligible if the two dates are at most `dateWindowDays` days apart, in either direction (inclusive). The default is `3`. A value that is not a non-negative integer throws a `RangeError`. An invalid date (as defined for `daysBetween`) on any transaction in either list throws an `Error`.

Matching happens in three passes. Each pass goes through all still-unmatched bank lines, in input order, before the next pass starts.

1. `"reference"`: same amount, and same non-empty normalized reference.
2. `"amount-date"`: same amount; references are ignored.
3. `"amount-mismatch"`: same non-empty normalized reference, different amount.

When a bank line has several eligible ledger entries in a pass, take the one with the closest date; if still tied, the one earliest in the ledger list.

`matches` is ordered by the bank lines' input order (not by pass). `unmatchedBank` and `unmatchedLedger` hold the leftover ids in their input order.

Example 1: with default options,

- bank: `b1` (2025-03-10, 1000, `""`), `b2` (2025-03-10, 1000, `"INV-7"`)
- ledger: `l1` (2025-03-10, 1000, `"inv007"`), `l2` (2025-03-12, 1000, `""`)

the result is

```json
{"matches":[{"bankId":"b1","ledgerId":"l2","type":"amount-date"},{"bankId":"b2","ledgerId":"l1","type":"reference"}],"unmatchedBank":[],"unmatchedLedger":[]}
```

Example 2: with `{ dateWindowDays: 0 }`,

- bank: `b1` (2025-03-10, 1000, `"A1"`), `b2` (2025-03-10, 300, `"Z"`)
- ledger: `l1` (2025-03-10, 1200, `"a-1"`), `l2` (2025-03-11, 300, `"Z"`)

the result is

```json
{"matches":[{"bankId":"b1","ledgerId":"l1","type":"amount-mismatch"}],"unmatchedBank":["b2"],"unmatchedLedger":["l2"]}
```

## 6. `buildReport(bank: Txn[], ledger: Txn[], result: MatchResult): Report`

Turns a match result for these two lists into a report. The result can be assumed consistent with the lists (every id exists, and the unmatched arrays are correct).

```
Report = {
  matchedCount: number;      // matches of type "reference" or "amount-date"
  bankTotalCents: number;    // sum of all bank amounts
  ledgerTotalCents: number;  // sum of all ledger amounts
  differenceCents: number;   // bankTotalCents - ledgerTotalCents
  discrepancies: Discrepancy[];
}
```

Each discrepancy has exactly the properties shown for its kind:

- `{ kind: "amount-mismatch", bankId, ledgerId, differenceCents }`: for each match of that type; `differenceCents` is bank amount minus ledger amount. No separate date discrepancy is reported for such a match, even if the dates differ.
- `{ kind: "date-mismatch", bankId, ledgerId, days }`: for each `"reference"` or `"amount-date"` match whose dates differ; `days` is `daysBetween(ledgerDate, bankDate)`, so it is positive when the bank date is later.
- `{ kind: "missing-in-ledger", bankId, amountCents }`: for each unmatched bank line.
- `{ kind: "missing-in-bank", ledgerId, amountCents }`: for each unmatched ledger entry.

Order: first the amount and date mismatches together, in the order of `result.matches`; then all `missing-in-ledger` in the order of `unmatchedBank`; then all `missing-in-bank` in the order of `unmatchedLedger`.

Example 1: bank `b1` (2025-03-11, 1000), `b2` (2025-03-10, 500); ledger `l1` (2025-03-10, 1000); matches `b1`–`l1` as `"reference"`, `unmatchedBank: ["b2"]`, `unmatchedLedger: []`:

```json
{"matchedCount":1,"bankTotalCents":1500,"ledgerTotalCents":1000,"differenceCents":500,"discrepancies":[{"kind":"date-mismatch","bankId":"b1","ledgerId":"l1","days":1},{"kind":"missing-in-ledger","bankId":"b2","amountCents":500}]}
```

Example 2: bank `b1` (2025-03-10, -900); ledger `l1` (2025-03-12, -1000), `l2` (2025-03-10, 250); matches `b1`–`l1` as `"amount-mismatch"`, `unmatchedBank: []`, `unmatchedLedger: ["l2"]`:

```json
{"matchedCount":0,"bankTotalCents":-900,"ledgerTotalCents":-750,"differenceCents":-150,"discrepancies":[{"kind":"amount-mismatch","bankId":"b1","ledgerId":"l1","differenceCents":100},{"kind":"missing-in-bank","ledgerId":"l2","amountCents":250}]}
```
