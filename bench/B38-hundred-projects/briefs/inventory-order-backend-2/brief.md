# Warehouse operations core: lot picking, holds, backorders, reordering and stock counts

Implement six pure functions in TypeScript for an order and inventory backend. Create one file, `src/index.ts`, and export all six from it. Use only the language's standard library.

## General rules

- The functions do no I/O and read no clock. Dates and times are passed in.
- No function may modify its arguments (including the order of input arrays).
- "Throws" means throwing a `RangeError` (or a subclass). Only the invalid inputs listed for each function need to be detected; assume everything else is well formed.
- "Integer" means a whole number. "Positive" means greater than 0. "Non-negative" means 0 or greater.
- Where text is sorted "ascending", use plain JavaScript string comparison (`<`), not locale-aware comparison. So `"B"` sorts before `"a"`, and `"A10"` before `"A2"`.
- Returned objects have exactly the properties shown.
- Dates are `"YYYY-MM-DD"` strings.

## 1. `pickLots(lots, quantity, today)`

Chooses which lots to take stock from, first-expiring first.

```ts
type Lot = { lotId: string; quantity: number; expiresOn: string | null; receivedOn: string };
pickLots(lots: Lot[], quantity: number, today: string):
  { picks: { lotId: string; quantity: number }[]; shortfall: number }
```

- A lot is usable if its `quantity` is above 0 and it either never expires (`expiresOn: null`) or `expiresOn` is strictly later than `today`. A lot expiring today is not usable.
- Usable lots are taken in this order: earliest `expiresOn` first, with never-expiring lots after all dated ones; ties by earliest `receivedOn`; remaining ties by `lotId` ascending.
- Each lot gives as much as it can until the requested quantity is met. `picks` lists, in the order taken, only the lots that give something.
- `shortfall` is the part of `quantity` that could not be picked (0 if fully met).
- Throws if `quantity` is not a positive integer, if any lot's quantity is not a non-negative integer, or if two lots share a `lotId`. The lot checks apply to all lots, including unusable or unneeded ones.

Examples:

```
lots = [
  { lotId: "A", quantity: 5, expiresOn: null,         receivedOn: "2026-01-01" },
  { lotId: "B", quantity: 3, expiresOn: "2026-06-01", receivedOn: "2026-02-01" },
  { lotId: "C", quantity: 4, expiresOn: "2026-03-01", receivedOn: "2026-02-01" }
]
pickLots(lots, 5, "2026-02-15")
→ { picks: [{ lotId: "C", quantity: 4 }, { lotId: "B", quantity: 1 }], shortfall: 0 }

pickLots(lots, 10, "2026-03-01")
→ { picks: [{ lotId: "B", quantity: 3 }, { lotId: "A", quantity: 5 }], shortfall: 2 }
```

## 2. `releaseExpired(reservations, now)`

Drops reservation holds that have timed out.

```ts
type Reservation = { id: string; sku: string; quantity: number; status: "held" | "confirmed"; expiresAt: number };
releaseExpired(reservations: Reservation[], now: number):
  { active: Reservation[]; expiredIds: string[]; released: Record<string, number> }
```

- A reservation is expired if its status is `"held"` and `expiresAt <= now`. A `"confirmed"` reservation never expires, whatever its `expiresAt`.
- `active` holds the reservations that are not expired, and `expiredIds` the ids of the expired ones, both in input order.
- `released` maps each SKU to the total quantity of its expired reservations. SKUs with nothing expired have no key.
- This function never throws.

Examples:

```
releaseExpired([
  { id: "r1", sku: "X", quantity: 2, status: "held",      expiresAt: 100 },
  { id: "r2", sku: "X", quantity: 1, status: "confirmed", expiresAt: 50 },
  { id: "r3", sku: "X", quantity: 3, status: "held",      expiresAt: 90 }
], 100)
→ { active: [{ id: "r2", sku: "X", quantity: 1, status: "confirmed", expiresAt: 50 }],
    expiredIds: ["r1", "r3"],
    released: { X: 5 } }

releaseExpired([{ id: "r4", sku: "Y", quantity: 2, status: "held", expiresAt: 101 }], 100)
→ { active: [{ id: "r4", sku: "Y", quantity: 2, status: "held", expiresAt: 101 }],
    expiredIds: [],
    released: {} }
```

## 3. `fillBackorders(backorders, incoming)`

Shares newly arrived stock among waiting orders.

```ts
type Backorder = { orderId: string; sku: string; quantity: number; priority: number; placedAt: number };
fillBackorders(backorders: Backorder[], incoming: Record<string, number>):
  { fills: { orderId: string; sku: string; quantity: number }[];
    remaining: Backorder[];
    leftover: Record<string, number> }
```

- Backorders are served in this order: higher `priority` number first; ties by smaller `placedAt`; then `orderId` ascending; then `sku` ascending. No two entries share both `orderId` and `sku`.
- Each takes as much of its SKU's remaining stock as it needs, or whatever is left (partial fills are allowed). A SKU absent from `incoming` has no stock.
- `fills` lists, in serving order, each backorder that received more than 0, with the amount received.
- `remaining` lists, in serving order, each backorder not completely filled, with `quantity` replaced by the unfilled amount and the other fields unchanged.
- `leftover` has exactly the same keys as `incoming`, each with the unused stock (possibly 0).
- Throws if any backorder quantity is not a positive integer or any `incoming` value is not a non-negative integer.

Examples:

```
fillBackorders(
  [ { orderId: "o1", sku: "X", quantity: 4, priority: 1, placedAt: 10 },
    { orderId: "o2", sku: "X", quantity: 3, priority: 2, placedAt: 20 } ],
  { X: 5, Z: 2 })
→ { fills: [{ orderId: "o2", sku: "X", quantity: 3 }, { orderId: "o1", sku: "X", quantity: 2 }],
    remaining: [{ orderId: "o1", sku: "X", quantity: 2, priority: 1, placedAt: 10 }],
    leftover: { X: 0, Z: 2 } }

fillBackorders([{ orderId: "o3", sku: "Y", quantity: 1, priority: 0, placedAt: 5 }], {})
→ { fills: [],
    remaining: [{ orderId: "o3", sku: "Y", quantity: 1, priority: 0, placedAt: 5 }],
    leftover: {} }
```

## 4. `orderStatus(lines)`

Derives an order's fulfillment status from its line quantities.

```ts
type OrderLine = { ordered: number; shipped: number; cancelled: number; returned: number };
orderStatus(lines: OrderLine[]): "open" | "partially_shipped" | "fulfilled" | "returned" | "cancelled"
```

Add up each field across all lines. Then the first matching rule wins:

1. `"cancelled"`: total cancelled equals total ordered.
2. `"returned"`: something was shipped, everything shipped was returned, and shipped + cancelled equals ordered.
3. `"fulfilled"`: shipped + cancelled equals ordered.
4. `"partially_shipped"`: something was shipped.
5. `"open"`: otherwise.

Throws if `lines` is empty, or if any single line breaks any of these: all four fields are non-negative integers; `ordered` is at least 1; `shipped + cancelled <= ordered`; `returned <= shipped`.

Examples:

```
orderStatus([{ ordered: 3, shipped: 2, cancelled: 1, returned: 0 }])   → "fulfilled"
orderStatus([{ ordered: 2, shipped: 1, cancelled: 0, returned: 1 },
             { ordered: 1, shipped: 0, cancelled: 0, returned: 0 }])   → "partially_shipped"
```

## 5. `reorderPlan(items)`

Suggests purchase quantities for items running low.

```ts
type StockItem = { sku: string; onHand: number; reserved: number; incoming: number;
                   reorderPoint: number; targetLevel: number; packSize: number };
reorderPlan(items: StockItem[]): { sku: string; projected: number; orderQuantity: number }[]
```

- `projected = onHand - reserved + incoming`. It may be negative.
- An item needs reordering if `projected <= reorderPoint`.
- The order quantity is the smallest non-negative multiple of `packSize` that brings `projected` up to at least `targetLevel`.
- Items that do not need reordering, or whose order quantity would be 0, are left out.
- Results are sorted by `projected - reorderPoint` ascending (most urgent first), ties by `sku` ascending.
- Throws if any item (whether or not it needs reordering) has a `packSize` that is not a positive integer, or a `targetLevel` lower than its `reorderPoint`.

Examples:

```
reorderPlan([
  { sku: "A", onHand: 10, reserved: 4, incoming: 0, reorderPoint: 6, targetLevel: 20, packSize: 6 },
  { sku: "B", onHand: 2,  reserved: 5, incoming: 0, reorderPoint: 5, targetLevel: 10, packSize: 1 },
  { sku: "C", onHand: 50, reserved: 0, incoming: 0, reorderPoint: 5, targetLevel: 10, packSize: 1 }
])
→ [ { sku: "B", projected: -3, orderQuantity: 13 },
    { sku: "A", projected: 6,  orderQuantity: 18 } ]

reorderPlan([
  { sku: "D", onHand: 5, reserved: 0, incoming: 0, reorderPoint: 5, targetLevel: 5, packSize: 10 }
])
→ []
```

## 6. `reconcileCount(expected, scans, tolerance)`

Compares a physical stock count with the system's figures.

```ts
reconcileCount(
  expected: Record<string, number>,
  scans: { sku: string; quantity: number }[],
  tolerance: number
): { lines: { sku: string; expected: number; counted: number | null; variance: number | null;
              action: "match" | "adjust" | "recount" | "uncounted" }[];
     netVariance: number }
```

- There is one line for every SKU found in `expected`, in `scans`, or both, sorted by `sku` ascending.
- `counted` is the sum of that SKU's scan quantities. A scan quantity is an integer and may be negative (a correction) or zero.
- A SKU with no scans at all gets `counted: null`, `variance: null`, action `"uncounted"`. A SKU whose scans add up to 0 has been counted, as 0.
- A scanned SKU missing from `expected` has `expected: 0`.
- `variance = counted - expected`. Action is `"match"` if it is 0, otherwise `"adjust"` if its absolute value is at most `tolerance`, otherwise `"recount"`.
- `netVariance` is the sum of all non-null variances.
- Throws if `tolerance` is not a non-negative integer, or if any SKU's summed count is negative. (An intermediate running total may be negative.)

Examples:

```
reconcileCount({ A: 10, B: 4 }, [{ sku: "A", quantity: 6 }, { sku: "A", quantity: 3 }, { sku: "C", quantity: 5 }], 1)
→ { lines: [
      { sku: "A", expected: 10, counted: 9,    variance: -1,   action: "adjust" },
      { sku: "B", expected: 4,  counted: null, variance: null, action: "uncounted" },
      { sku: "C", expected: 0,  counted: 5,    variance: 5,    action: "recount" } ],
    netVariance: 4 }

reconcileCount({ D: 2 }, [{ sku: "D", quantity: 2 }], 0)
→ { lines: [{ sku: "D", expected: 2, counted: 2, variance: 0, action: "match" }], netVariance: 0 }
```
