# Billing core: tiered usage, discounts, credits, dunning, webhooks and invoice numbers

Create `src/index.ts` (TypeScript) and export the six functions below from it. You may add other files under `src/`. Use only the language's standard library.

General rules: all logic is pure (no clock, network or files). Functions must not mutate their arguments. Money is an integer number of minor units (cents). Timestamps are integer Unix seconds, and a day is exactly 86400 seconds. Where an error is specified, throw a `RangeError`. Inputs not mentioned as errors may be assumed valid.

## 1. Tiered usage pricing

`priceUsage(quantity: number, tiers: Tier[], mode: "graduated" | "volume"): { total: number; breakdown: { tier: number; quantity: number; amount: number }[] }`

`Tier = { upTo: number | null; unitAmount: number; flatAmount: number }`

Tiers are listed in order. `upTo` is the **inclusive** upper bound of the tier in total units; `null` means unbounded. The first tier starts at unit 1, and each later tier starts just after the previous `upTo`.

- `graduated`: each unit is priced at the tier it falls in. Every tier that receives at least one unit adds `units in that tier × unitAmount + flatAmount`.
- `volume`: the single tier containing `quantity` prices **all** units: `quantity × unitAmount + flatAmount`.

`breakdown` has one entry per tier that was charged, in order, with `tier` the zero-based index, `quantity` the units priced there and `amount` including the flat amount. `total` is the sum of the amounts. A quantity of 0 gives `{ total: 0, breakdown: [] }` in both modes (no flat amount).

Errors: `quantity` is not a non-negative integer; `tiers` is empty; the last tier's `upTo` is not `null`; any other tier's `upTo` is `null`; the non-null `upTo` values are not strictly increasing positive integers. These apply even when `quantity` is 0.

Examples, with `T = [{upTo:10,unitAmount:100,flatAmount:0},{upTo:null,unitAmount:50,flatAmount:200}]`:
- `priceUsage(15, T, "graduated")` → `{ total: 1450, breakdown: [{tier:0,quantity:10,amount:1000},{tier:1,quantity:5,amount:450}] }`
- `priceUsage(15, T, "volume")` → `{ total: 950, breakdown: [{tier:1,quantity:15,amount:950}] }`
- `priceUsage(10, T, "volume")` → `{ total: 1000, breakdown: [{tier:0,quantity:10,amount:1000}] }`

## 2. Stacked discounts

`applyDiscounts(lines: number[], coupons: Coupon[]): { lines: number[]; couponAmounts: number[]; total: number }`

`Coupon = { type: "percent"; percent: number } | { type: "fixed"; amount: number }`

Coupons apply one after another in the given order, each to what is left after the earlier ones. For each coupon, let the current subtotal be the sum of the current line amounts:

- `percent`: the coupon is worth `subtotal × percent / 100`, rounded to the nearest integer with halves rounding up. This is computed once on the subtotal, not per line.
- `fixed`: the coupon is worth `amount`, but no more than the subtotal.

That value is then split across the lines in proportion to their current amounts. Each line first gets its exact share rounded down. The units still left over are handed out one per line, to the lines whose discarded fraction was largest; ties go to the earlier line. If the subtotal is 0 the coupon is worth 0.

The result's `lines` are the line amounts after all coupons, `couponAmounts[i]` is what coupon `i` actually took off, and `total` is the sum of the resulting lines.

Errors: any line is not a non-negative integer; a `percent` is not an integer from 1 to 100; a fixed `amount` is not a positive integer.

Examples:
- `applyDiscounts([1000,1000,1000], [{type:"fixed",amount:100}])` → `{ lines: [966,967,967], couponAmounts: [100], total: 2900 }`
- `applyDiscounts([999], [{type:"percent",percent:50},{type:"fixed",amount:1000}])` → `{ lines: [0], couponAmounts: [500,499], total: 0 }`

## 3. Credit balance

`applyCredit(amountDue: number, grants: Grant[], at: number): { amountDue: number; applied: { id: string; amount: number }[]; grants: Grant[] }`

`Grant = { id: string; remaining: number; expiresAt: number | null; createdAt: number }`

A grant is usable if `remaining > 0` and either `expiresAt` is `null` or `at < expiresAt` (at the expiry instant it is already expired). Usable grants are consumed in this order: earliest `expiresAt` first, with never-expiring grants last; then earliest `createdAt`; then `id` in ascending string order. Each gives as much as it can until nothing is due.

The result holds the amount still due; `applied`, listing only grants that gave more than 0, in consumption order; and `grants`, all the input grants in their **original** order with `remaining` updated.

Errors: `amountDue` is not a non-negative integer.

Examples, with `G = [{id:"a",remaining:500,expiresAt:null,createdAt:1},{id:"b",remaining:300,expiresAt:100,createdAt:2}]`:
- `applyCredit(400, G, 50)` → `{ amountDue: 0, applied: [{id:"b",amount:300},{id:"a",amount:100}], grants: [{id:"a",remaining:400,expiresAt:null,createdAt:1},{id:"b",remaining:0,expiresAt:100,createdAt:2}] }`
- `applyCredit(700, G, 100)` → `{ amountDue: 200, applied: [{id:"a",amount:500}], grants: [{id:"a",remaining:0,expiresAt:null,createdAt:1},{id:"b",remaining:300,expiresAt:100,createdAt:2}] }`

## 4. Failed-payment retries (dunning)

`dunningStatus(failedAt: number, retryDays: number[], graceDays: number, attempts: { at: number; succeeded: boolean }[], now: number): { status: "retrying" | "recovered" | "exhausted"; attemptsUsed: number; nextRetryAt: number | null; accessAllowed: boolean }`

`failedAt` is when the original charge failed. `retryDays` gives, for each scheduled retry, its offset in days from `failedAt`. `attempts` are the retries made so far, in any order; the original failure is not among them. Attempts with `at > now` are ignored (`at === now` counts). `attemptsUsed` is the number of counted attempts.

- If any counted attempt succeeded: `recovered`.
- Otherwise, if `attemptsUsed >= retryDays.length`: `exhausted` (so an empty schedule is exhausted at once).
- Otherwise: `retrying`, and `nextRetryAt` is `failedAt + retryDays[attemptsUsed] × 86400`, even if that time has already passed.

`nextRetryAt` is `null` unless retrying. `accessAllowed` is true when recovered, false when exhausted, and while retrying is true only if `now < failedAt + graceDays × 86400`.

Errors: `retryDays` is not strictly increasing positive integers; `graceDays` is not a non-negative integer.

Examples:
- `dunningStatus(1000, [1,3], 2, [], 1000)` → `{ status:"retrying", attemptsUsed:0, nextRetryAt:87400, accessAllowed:true }`
- `dunningStatus(1000, [1,3], 2, [{at:87400,succeeded:false},{at:260200,succeeded:false}], 300000)` → `{ status:"exhausted", attemptsUsed:2, nextRetryAt:null, accessAllowed:false }`

## 5. Payment provider webhooks

`applyWebhookEvents(record: SubRecord, events: { id: string; type: string; createdAt: number }[]): { record: SubRecord; outcomes: { id: string; outcome: "applied" | "duplicate" | "unknown" | "terminal" | "stale" }[] }`

`SubRecord = { status: "active" | "past_due" | "canceled"; updatedAt: number; seenEventIds: string[] }`

Events are handled one at a time in the **given** order (do not sort them). Known types: `payment.succeeded` → `active`, `payment.failed` → `past_due`, `subscription.canceled` → `canceled`. For each event the first matching rule wins:

1. Its `id` is in `seenEventIds` (including ids added earlier in this call): `duplicate`.
2. Otherwise the id is appended to `seenEventIds`, whatever happens next. If the type is not known: `unknown`.
3. If the current status is `canceled`: `terminal` (canceled is final).
4. If `createdAt < updatedAt`: `stale`.
5. Otherwise `applied`: set the status from the type and set `updatedAt` to `createdAt`. An equal timestamp applies, and so does an event that leaves the status unchanged.

Only rule 5 changes `status` or `updatedAt`. `outcomes` has one entry per input event, in order.

Examples, with `R = {status:"active",updatedAt:10,seenEventIds:[]}`:
- `applyWebhookEvents(R, [{id:"e1",type:"payment.failed",createdAt:20},{id:"e1",type:"payment.failed",createdAt:20}])` → `{ record: {status:"past_due",updatedAt:20,seenEventIds:["e1"]}, outcomes: [{id:"e1",outcome:"applied"},{id:"e1",outcome:"duplicate"}] }`
- `applyWebhookEvents(R, [{id:"e2",type:"payment.failed",createdAt:5}])` → `{ record: {status:"active",updatedAt:10,seenEventIds:["e2"]}, outcomes: [{id:"e2",outcome:"stale"}] }`

## 6. Invoice numbers

`nextInvoiceNumber(last: string | null, prefix: string, year: number): string`

A number looks like `PREFIX-YEAR-SEQ`, for example `INV-2026-0007`. `SEQ` is zero-padded to at least 4 digits and simply grows longer past 9999.

- If `last` is `null`, or its year is earlier than `year`, the sequence restarts at 1.
- If its year equals `year`, the sequence is the previous one plus 1.

Errors: `prefix` is not one or more letters `A`–`Z`; `year` is not an integer from 1000 to 9999; `last` is not `null` and is not of the form above (the prefix, `-`, 4 digits, `-`, at least 4 digits, with nothing else); `last` has a different prefix; `last` has a later year than `year`.

Examples:
- `nextInvoiceNumber("INV-2026-0007", "INV", 2026)` → `"INV-2026-0008"`
- `nextInvoiceNumber("INV-2026-9999", "INV", 2026)` → `"INV-2026-10000"`
- `nextInvoiceNumber("INV-2026-0042", "INV", 2027)` → `"INV-2027-0001"`
