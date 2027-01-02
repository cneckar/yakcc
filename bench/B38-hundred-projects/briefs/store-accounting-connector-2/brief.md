# Core logic for a store-to-accounting sync

Create `src/index.ts` (TypeScript; you may add more files under `src/`). Use only the standard library. Export the six functions below. Everything is pure: values in, values out. Do not modify the arguments.

General rules:
- Money is an integer number of **minor units** (e.g. cents).
- `decimals` values are integers from 0 to 4 and need no validation.
- A zero result is always `0`, never `-0`.
- Where an error is required, throw a `RangeError`.
- Inputs have the declared types. Only the invalid values listed here need to be rejected.

## 1. `parseAmount(text: string, decimals: number): number`

Turns a store's decimal string into minor units, where `decimals` is the number of minor-unit digits of the currency.

- Valid text is an optional `-`, one or more digits, and optionally a `.` followed by one or more digits. Nothing else: no `+`, spaces, thousands separators, exponents, `.5` or `5.`.
- Extra fraction digits beyond `decimals` are allowed only if they are all `0`.
- Throw for invalid text, for non-zero extra digits, or if the result is not a safe integer.

Examples:
- `parseAmount("19.9", 2)` → `1990`
- `parseAmount("-5.2500", 2)` → `-525`
- `parseAmount("1200", 0)` → `1200`

## 2. `allocate(total: number, weights: number[]): number[]`

Splits an amount (for example an order-level discount or a partial refund) across lines in proportion to their weights. The result has one share per weight and sums exactly to `total`.

- `total` may be negative. Split its absolute value, then give every share the sign of `total`.
- Each share first gets its exact proportional part rounded down. The units left over go one each to the shares with the largest discarded fractions; on a tie, the earlier position wins.
- A weight of 0 gets 0.
- Results must be exact even when `total × weight` exceeds the safe integer range.
- Throw if `total` is not a safe integer, if `weights` is empty, if any weight is not a non-negative safe integer, or if all weights are 0 (even when `total` is 0).

Examples:
- `allocate(100, [1, 1, 1])` → `[34, 33, 33]`
- `allocate(-1000, [1, 2, 0])` → `[-333, -667, 0]`

## 3. `convertAmount(amount: number, rate: string, fromDecimals: number, toDecimals: number): number`

Converts minor units of one currency into minor units of another. `rate` is how many major units of the target currency one major unit of the source currency buys.

- `rate` is one or more digits, optionally followed by `.` and one or more digits, and must be greater than zero. No sign, spaces or exponent.
- The result is rounded to the nearest minor unit, with exact halves rounded away from zero. The calculation must be exact: no floating-point error may affect the rounding.
- Throw if `amount` is not a safe integer, if `rate` is invalid, or if the result is not a safe integer.

Examples:
- `convertAmount(1000, "0.9215", 2, 2)` → `922` (921.5 rounds up)
- `convertAmount(-1000, "0.9215", 2, 2)` → `-922`
- `convertAmount(1050, "150", 2, 0)` → `1575`

## 4. `resolveAccount(item: Item, rules: Rule[], fallback: string): string`

```
Item = { sku: string | null; category: string | null }
Rule = { account: string; sku?: string; category?: string }
```

Picks the ledger account for an order line.

- A rule matches when every condition it has (`sku`, `category`) holds. A rule with no conditions matches every item.
- A rule's `sku` is either an exact SKU or, if it ends in `*`, a prefix (the part before the `*`; a lone `*` is the empty prefix). `category` is always exact. All comparisons ignore letter case.
- A `null` sku or category never satisfies a condition on that field.
- Among matching rules, the best is chosen by, in order:
  1. exact `sku` beats prefix `sku`, which beats no `sku` condition;
  2. between two prefix rules, the longer prefix wins;
  3. a rule with a `category` condition beats one without;
  4. the rule listed first wins.
- Return the winner's `account`, or `fallback` if no rule matches.

Examples, with `rules = [{account:"400", category:"books"}, {account:"410", sku:"BK-*"}, {account:"420", sku:"BK-001"}]`:
- `resolveAccount({sku:"bk-001", category:"Books"}, rules, "499")` → `"420"`
- `resolveAccount({sku:"BK-002", category:"books"}, rules, "499")` → `"410"`
- `resolveAccount({sku:null, category:"toys"}, rules, "499")` → `"499"`

## 5. `bookingDate(instant: string, offsetMinutes: number, lockedThrough: string | null): { date: string; shifted: boolean }`

Decides which accounting date an event is booked on.

- `instant` has the form `YYYY-MM-DDTHH:MM:SS`, optionally followed by `.` and exactly three digits, followed by `Z` or `+HH:MM` / `-HH:MM`. Years are 1000–9999.
- Throw if the form is wrong, the calendar date does not exist, or a time or offset part is out of range (hours 00–23, minutes and seconds 00–59).
- `offsetMinutes` is the bookkeeping time zone's offset from UTC (east is positive; an integer, no validation needed). `date` is the calendar date (`YYYY-MM-DD`) of the instant in that zone.
- `lockedThrough` is the last day of the closed accounting period (`YYYY-MM-DD`, assumed valid) or `null`. If `date` is on or before it, return the day after `lockedThrough` and `shifted: true`. Otherwise `shifted` is `false`.

Examples:
- `bookingDate("2026-03-31T23:30:00Z", 60, null)` → `{date:"2026-04-01", shifted:false}`
- `bookingDate("2026-01-15T12:00:00+02:00", 0, "2026-01-31")` → `{date:"2026-02-01", shifted:true}`

## 6. `planSync(records: StoreRecord[], ledger: LedgerEntry[]): Action[]`

```
StoreRecord = { id: string; version: number; status: "paid" | "pending" | "cancelled"; amount: number }
LedgerEntry = { sourceId: string; version: number; amount: number; voided: boolean }
Action = { id: string; action: "create" | "update" | "void" }
       | { id: string; action: "skip"; reason: "stale" | "unchanged" | "not-paid" }
```

Decides what to do in the accounting system so that repeated or out-of-order store deliveries never book twice.

- `records` may contain the same `id` several times. Only the one with the highest `version` counts; among equal highest versions, the last in the array.
- Return exactly one action per distinct `id`, ordered by each id's first appearance in `records`.
- `ledger` has at most one entry per `sourceId`. Entries with no matching record are ignored.
- Apply the first rule that fits:
  1. There is an entry (voided or not) and the record's `version` is less than or equal to the entry's: skip, `stale`.
  2. There is no entry, or it is voided: `create` if the record is paid, otherwise skip, `not-paid`.
  3. There is a live (not voided) entry: `cancelled` gives `void`; `pending` gives skip, `not-paid`; `paid` gives `update` if the amount differs, otherwise skip, `unchanged`.
- `skip` actions have exactly the keys `id`, `action`, `reason`; the others exactly `id`, `action`.

Examples:
- `planSync([{id:"A",version:1,status:"paid",amount:500}], [])` → `[{id:"A",action:"create"}]`
- `planSync([{id:"B",version:3,status:"cancelled",amount:500},{id:"C",version:1,status:"pending",amount:200}], [{sourceId:"B",version:2,amount:500,voided:false}])` → `[{id:"B",action:"void"},{id:"C",action:"skip",reason:"not-paid"}]`
