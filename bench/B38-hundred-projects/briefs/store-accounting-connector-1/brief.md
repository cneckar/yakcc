# Store-to-accounting connector: core logic

Implement the pure logic that turns online store orders and refunds into accounting journal entries.

Create `src/index.ts` and export the six functions below from it (other files under `src/` are allowed). Use TypeScript and only the standard library. The functions must not use the network, files, the clock or randomness, and must not modify their arguments.

## General rules

- Money is an integer number of **minor units** (for example, cents). A result of zero is always `0`, never `-0`.
- "Round half away from zero" means 82.5 becomes 83 and -82.5 becomes -83.
- Tax rates are in **basis points** (825 means 8.25%).
- Timestamps are ISO 8601 strings with `Z` or a numeric offset, such as `2026-03-31T23:30:00-02:00`.
- The **books date** of a timestamp is the calendar date (`YYYY-MM-DD`) of that instant in the accounting books' time zone, given as `utcOffsetMinutes` east of UTC (`-60` means UTC-01:00). The offset written in the timestamp only identifies the instant.
- Unless stated otherwise, inputs are well formed and amounts are small enough that arithmetic on them stays exact.

## Types

```ts
type TaxMode = "inclusive" | "exclusive";
interface Order {
  number: string;
  createdAt: string;            // timestamp
  currency: string;
  pricesIncludeTax: boolean;
  gateway: string;              // payment provider
  lines: { sku: string; quantity: number; unitPrice: number; taxRateBps: number }[];
  discount: number;             // order-level discount, in the same tax mode as the prices
  shipping: { amount: number; taxRateBps: number } | null;
}
interface Settings {
  utcOffsetMinutes: number;
  salesAccount: string;
  salesAccountsBySkuPrefix: Record<string, string>;
  shippingAccount: string;
  taxAccount: string;
  clearingAccounts: Record<string, string>;   // gateway -> account
}
interface EntryLine { account: string; debit: number; credit: number }
interface JournalEntry { reference: string; date: string; currency: string; lines: EntryLine[] }
interface Refund { id: string; createdAt: string; amount: number }
interface StoreEvent { key: string; updatedAt: string; status: "pending" | "paid" | "cancelled" }
interface SyncRecord { updatedAt: string; voided: boolean }
```

"Ordered by account code" below means ascending plain string comparison (so `"1000"` < `"200"`).

## 1. `parseAmount(text: string, decimals: number): number`

Converts a decimal string from the store into minor units. `decimals` (0 to 3) is the number of minor-unit digits of the currency.

- Accepted form: an optional `-`, one or more digits, then optionally `.` followed by one or more digits. Nothing else: no spaces, `+`, thousands separators or exponents.
- Fewer fraction digits than `decimals` are padded with zeros. Extra fraction digits are allowed only if they are all zeros.
- Anything else throws a `RangeError`.
- The result must be exact (no floating-point drift).

Examples:
- `parseAmount("19.99", 2)` → `1999`
- `parseAmount("-5.5", 2)` → `-550`
- `parseAmount("1200.00", 0)` → `1200`
- `parseAmount("1.005", 2)` → throws `RangeError`

## 2. `allocate(total: number, weights: number[]): number[]`

Splits `total` into integer shares proportional to `weights`, with the shares adding up to exactly `total`.

- Work with the absolute value of `total`. Each share first gets its exact proportional amount rounded down. The units left over go one each to the shares whose discarded fractions are largest; ties go to the earlier position.
- If `total` is negative, every share is then negated.
- A zero weight always gets `0`.
- Throws `RangeError` if `total` is not an integer, `weights` is empty, any weight is negative or not an integer, or all weights are zero (even when `total` is 0).

Examples:
- `allocate(100, [1, 1, 1])` → `[34, 33, 33]`
- `allocate(-100, [1, 2])` → `[-33, -67]`
- `allocate(5, [0, 1, 1])` → `[0, 3, 2]`

## 3. `splitTax(amount: number, rateBps: number, mode: TaxMode): { net: number; tax: number; gross: number }`

- `"exclusive"`: `amount` is the net. `tax` is `amount × rateBps / 10000`, rounded half away from zero; `gross = net + tax`.
- `"inclusive"`: `amount` is the gross. `tax` is `amount × rateBps / (10000 + rateBps)`, rounded half away from zero; `net = gross - tax`.
- `amount` may be negative. Throws `RangeError` if `amount` is not an integer, or `rateBps` is not a non-negative integer.

Examples:
- `splitTax(1000, 825, "exclusive")` → `{ net: 1000, tax: 83, gross: 1083 }`
- `splitTax(1200, 2000, "inclusive")` → `{ net: 1000, tax: 200, gross: 1200 }`

## 4. `buildOrderEntry(order: Order, settings: Settings): JournalEntry`

Builds the balanced journal entry for a sale.

- A line's amount is `quantity × unitPrice`. The order discount is split across the product lines (never shipping) with the rules of `allocate`, weighted by line amount, and subtracted from each line. A discount of 0 changes nothing (even if every line amount is 0).
- Throws `RangeError` if the discount is negative or greater than the sum of the line amounts.
- Tax is calculated with `splitTax` separately for each discounted line and for shipping, using mode `"inclusive"` if `pricesIncludeTax` and `"exclusive"` otherwise.
- A line's net is credited to the account of the **longest** key in `salesAccountsBySkuPrefix` that its SKU starts with (case-sensitive), or to `salesAccount` if none matches. Shipping net is credited to `shippingAccount`, and all tax to `taxAccount`.
- The total gross is debited to the clearing account of `order.gateway`. If that gateway has no entry in `clearingAccounts`, throw an `Error` whose message contains the gateway name.
- `lines`: the debit line first, then the credit lines, with exactly one line per distinct credit account (amounts for the same account are summed), ordered by account code. Lines whose amount is 0 are omitted, so a free order has `lines: []`. The unused side of each line is `0`.
- `reference` is `"ORDER-"` followed by the order number, `date` is the books date of `createdAt`, and `currency` is copied from the order.

Settings used in the examples:

```json
{ "utcOffsetMinutes": 0, "salesAccount": "4000", "salesAccountsBySkuPrefix": { "BK-": "4100" },
  "shippingAccount": "4200", "taxAccount": "2200", "clearingAccounts": { "stripe": "1100", "paypal": "1110" } }
```

Example A input:

```json
{ "number": "1001", "createdAt": "2026-03-31T23:30:00-02:00", "currency": "USD",
  "pricesIncludeTax": false, "gateway": "stripe",
  "lines": [ { "sku": "BK-1", "quantity": 2, "unitPrice": 1000, "taxRateBps": 1000 },
             { "sku": "TOY-9", "quantity": 1, "unitPrice": 500, "taxRateBps": 0 } ],
  "discount": 250, "shipping": { "amount": 300, "taxRateBps": 1000 } }
```

Output:

```json
{ "reference": "ORDER-1001", "date": "2026-04-01", "currency": "USD", "lines": [
  { "account": "1100", "debit": 2760, "credit": 0 },
  { "account": "2200", "debit": 0, "credit": 210 },
  { "account": "4000", "debit": 0, "credit": 450 },
  { "account": "4100", "debit": 0, "credit": 1800 },
  { "account": "4200", "debit": 0, "credit": 300 } ] }
```

Example B input, with `utcOffsetMinutes` changed to `-60`:

```json
{ "number": "1002", "createdAt": "2026-01-01T00:30:00Z", "currency": "EUR",
  "pricesIncludeTax": true, "gateway": "paypal",
  "lines": [ { "sku": "MUG", "quantity": 3, "unitPrice": 400, "taxRateBps": 2000 } ],
  "discount": 0, "shipping": null }
```

Output:

```json
{ "reference": "ORDER-1002", "date": "2025-12-31", "currency": "EUR", "lines": [
  { "account": "1110", "debit": 1200, "credit": 0 },
  { "account": "2200", "debit": 0, "credit": 200 },
  { "account": "4000", "debit": 0, "credit": 1000 } ] }
```

## 5. `buildRefundEntry(orderEntry: JournalEntry, refund: Refund, previousRefunds: JournalEntry[], utcOffsetMinutes: number): JournalEntry`

Builds the entry for a full or partial money refund. `orderEntry` is a result of `buildOrderEntry`; `previousRefunds` are the entries this function returned for earlier refunds of the same order.

- The **remaining** amount of each credit account of the order entry is its original credit minus everything already debited to it in `previousRefunds`.
- `refund.amount` is split across those accounts with the rules of `allocate`, weighted by remaining amount, with accounts ordered by account code.
- Throws `RangeError` if `refund.amount` is not a positive integer or exceeds the total remaining.
- `lines`: one debit line per account with a non-zero share, ordered by account code, then one credit line of `refund.amount` to the order entry's clearing account (the account of its debit line).
- `reference` is `"REFUND-"` followed by `refund.id`, `date` is the books date of `refund.createdAt`, and `currency` is copied from the order entry.

Example 1: with the output of example A, `refund = { id: "r1", createdAt: "2026-04-05T12:00:00Z", amount: 1000 }`, no previous refunds, offset `0`:

```json
{ "reference": "REFUND-r1", "date": "2026-04-05", "currency": "USD", "lines": [
  { "account": "2200", "debit": 76, "credit": 0 },
  { "account": "4000", "debit": 163, "credit": 0 },
  { "account": "4100", "debit": 652, "credit": 0 },
  { "account": "4200", "debit": 109, "credit": 0 },
  { "account": "1100", "debit": 0, "credit": 1000 } ] }
```

Example 2: then `refund = { id: "r2", createdAt: "2026-04-06T23:00:00Z", amount: 1760 }`, previous refunds `[entry from example 1]`, offset `120`:

```json
{ "reference": "REFUND-r2", "date": "2026-04-07", "currency": "USD", "lines": [
  { "account": "2200", "debit": 134, "credit": 0 },
  { "account": "4000", "debit": 287, "credit": 0 },
  { "account": "4100", "debit": 1148, "credit": 0 },
  { "account": "4200", "debit": 191, "credit": 0 },
  { "account": "1100", "debit": 0, "credit": 1760 } ] }
```

## 6. `planSync(events: StoreEvent[], synced: Record<string, SyncRecord>): { create: string[]; update: string[]; void: string[]; skip: string[] }`

Decides what to do with a batch of store events, given what is already in the books (`synced`, by key).

- A key may appear several times. Only its event with the latest `updatedAt` counts (compare instants, not strings); among equal instants, the one later in the array wins.
- For that event:
  - If the key has a record with `voided: true`: `skip`.
  - `pending`: `skip`.
  - `cancelled`: `void` if the key has a record, otherwise `skip`.
  - `paid`: `create` if there is no record; `update` if the event's instant is strictly later than the record's `updatedAt`; otherwise `skip`.
- Each distinct key appears in exactly one of the four lists. Within a list, keys are in the order of their first appearance in `events`.

Examples:

```ts
planSync(
  [ { key: "a", updatedAt: "2026-05-01T10:00:00Z", status: "paid" },
    { key: "b", updatedAt: "2026-05-01T10:00:00Z", status: "cancelled" } ],
  { b: { updatedAt: "2026-04-01T00:00:00Z", voided: false } },
)
// → { create: ["a"], update: [], void: ["b"], skip: [] }

planSync(
  [ { key: "c", updatedAt: "2026-05-01T12:00:00+02:00", status: "paid" },
    { key: "d", updatedAt: "2026-05-02T00:00:00Z", status: "paid" },
    { key: "e", updatedAt: "2026-05-02T00:00:00Z", status: "pending" } ],
  { c: { updatedAt: "2026-05-01T10:00:00Z", voided: false },
    d: { updatedAt: "2026-05-01T00:00:00Z", voided: false } },
)
// → { create: [], update: ["d"], void: [], skip: ["c", "e"] }
```
