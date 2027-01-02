# Core logic for an order and inventory backend

Create `src/index.ts` (TypeScript) exporting the seven functions below. You may add other files under `src/`. Use only the standard library. Everything is pure logic: take values, return values, and never modify the arguments.

## Shared definitions

```ts
type Stock = Record<string, { onHand: number; reserved: number }>; // keyed by SKU
type Line = { sku: string; quantity: number };
```

- The units of a SKU **available** to promise are `onHand - reserved`.
- A line quantity must be a positive integer. Where a function says it rejects bad quantities, it throws a `RangeError` if any line has a quantity that is zero, negative or not an integer. This check comes before any other check.
- Several lines may name the same SKU. In sections 1, 2 and 5 they are treated as one line with the summed quantity, placed where that SKU first appears.
- Apart from the errors described here, you may assume inputs are well formed (stock counts are non-negative integers and `reserved <= onHand`).

## 1. `reserveStock(stock: Stock, lines: Line[])`

Reserves every line or nothing. Rejects bad quantities.

- If every SKU has enough available, returns `{ ok: true, stock }`, where `stock` is a new `Stock` containing all the original SKUs, with `reserved` increased for the ordered ones.
- Otherwise returns `{ ok: false, shortages }`, with one `{ sku, requested, available }` for each SKU that is short, in order of first appearance. `requested` is the summed quantity. A SKU not in `stock` has `available: 0`.
- Requesting exactly the available amount succeeds. Empty `lines` succeeds with unchanged stock.

```ts
reserveStock({ A: { onHand: 5, reserved: 1 } }, [{ sku: "A", quantity: 4 }])
// { ok: true, stock: { A: { onHand: 5, reserved: 5 } } }

reserveStock({ A: { onHand: 5, reserved: 1 } },
  [{ sku: "A", quantity: 3 }, { sku: "B", quantity: 1 }, { sku: "A", quantity: 2 }])
// { ok: false, shortages: [
//   { sku: "A", requested: 5, available: 4 },
//   { sku: "B", requested: 1, available: 0 } ] }
```

## 2. `settleReservation(stock: Stock, lines: Line[], action: "release" | "ship"): Stock`

Ends reserved units and returns the new `Stock` (all original SKUs included). Rejects bad quantities.

- `"release"` lowers `reserved` only.
- `"ship"` lowers both `reserved` and `onHand`.
- If any SKU is unknown, or its summed quantity exceeds its `reserved`, throws an `Error`.

```ts
settleReservation({ A: { onHand: 5, reserved: 3 } }, [{ sku: "A", quantity: 2 }], "release")
// { A: { onHand: 5, reserved: 1 } }

settleReservation({ A: { onHand: 5, reserved: 3 } }, [{ sku: "A", quantity: 3 }], "ship")
// { A: { onHand: 2, reserved: 0 } }
```

## 3. `transitionOrder(status: string, event: string)`

Returns `{ status, stockAction }`: the order's next status and what must happen to stock (`"reserve"`, `"release"`, `"ship"`, `"restock"` or `null`). Only these transitions exist:

| from | event | to | stockAction |
|---|---|---|---|
| pending | reserve | reserved | reserve |
| reserved | pay | paid | null |
| paid | pick | picking | null |
| picking | ship | shipped | ship |
| shipped | deliver | delivered | null |
| delivered | return | returned | restock |
| pending | cancel | cancelled | null |
| reserved | cancel | cancelled | release |
| paid | cancel | cancelled | release |
| picking | cancel | cancelled | release |

Any other combination, including unknown statuses or events, throws an `Error`.

```ts
transitionOrder("pending", "reserve") // { status: "reserved", stockAction: "reserve" }
transitionOrder("paid", "cancel")     // { status: "cancelled", stockAction: "release" }
```

## 4. `calculateOrderTotal(lines, options?)`

`lines` is `{ quantity: number; unitPriceCents: number }[]`. `options` is `{ discountBps?, taxRateBps?, shippingCents?, freeShippingThresholdCents? }`. Rates are in basis points (10000 = 100%). Returns `{ subtotalCents, discountCents, taxCents, shippingCents, totalCents }`.

- `subtotalCents` is the sum of `quantity * unitPriceCents`.
- `discountCents` is `discountBps` of the subtotal.
- `taxCents` is `taxRateBps` of the subtotal after discount. Shipping is not taxed.
- Discount and tax are each rounded to the nearest cent, halves rounding up.
- `shippingCents` is the `shippingCents` option, but 0 if there are no lines, or if a threshold is given and the subtotal after discount is greater than or equal to it.
- `totalCents` is subtotal − discount + tax + shipping.
- Omitted rates and shipping are 0; an omitted threshold means no free shipping.
- Throws a `RangeError` if a quantity is not a positive integer, a unit price, `taxRateBps` or `shippingCents` is not a non-negative integer, or `discountBps` is not an integer from 0 to 10000.

```ts
calculateOrderTotal([{ quantity: 3, unitPriceCents: 335 }],
  { discountBps: 1000, taxRateBps: 825, shippingCents: 500, freeShippingThresholdCents: 5000 })
// { subtotalCents: 1005, discountCents: 101, taxCents: 75, shippingCents: 500, totalCents: 1479 }

calculateOrderTotal([{ quantity: 2, unitPriceCents: 2500 }],
  { shippingCents: 500, freeShippingThresholdCents: 5000 })
// { subtotalCents: 5000, discountCents: 0, taxCents: 0, shippingCents: 0, totalCents: 5000 }
```

## 5. `allocateShipment(warehouses, lines: Line[])`

`warehouses` is `{ id: string; priority: number; available: Record<string, number> }[]` with unique ids; a SKU missing from `available` means 0. Decides which warehouse ships what. Rejects bad quantities.

- Warehouses are ranked by `priority` (lower number first), then by `id` in ascending code-unit order.
- If at least one warehouse can supply the whole order alone, the highest-ranked such warehouse supplies all of it.
- Otherwise each SKU is taken from warehouses in rank order, as much as each has, until the quantity is met.
- Returns `{ allocations, unfilled }`. `allocations` is `{ warehouseId, lines: Line[] }[]` in rank order, only for warehouses supplying something; their lines follow the SKUs' first appearance in the order and have no zero quantities. `unfilled` is a `Line[]` of the quantities nobody can supply, in the same SKU order.
- Empty `lines` gives `{ allocations: [], unfilled: [] }`.

```ts
const w = [
  { id: "east", priority: 1, available: { A: 2 } },
  { id: "west", priority: 2, available: { A: 5, B: 1 } },
];
allocateShipment(w, [{ sku: "A", quantity: 2 }, { sku: "B", quantity: 1 }])
// { allocations: [ { warehouseId: "west", lines: [{ sku: "A", quantity: 2 }, { sku: "B", quantity: 1 }] } ],
//   unfilled: [] }

allocateShipment(w, [{ sku: "A", quantity: 8 }])
// { allocations: [ { warehouseId: "east", lines: [{ sku: "A", quantity: 2 }] },
//                  { warehouseId: "west", lines: [{ sku: "A", quantity: 5 }] } ],
//   unfilled: [{ sku: "A", quantity: 1 }] }
```

## 6. `reorderSuggestions(items)`

`items` is `{ sku, onHand, reserved, incoming, reorderPoint, targetLevel, packSize }[]` with unique SKUs (`sku` is a string, the rest are numbers). Returns `{ sku, quantity }[]` of what to buy.

- The projected level is `onHand - reserved + incoming`.
- An item is suggested when its projected level is less than or equal to `reorderPoint` **and** below `targetLevel`.
- The quantity is the smallest multiple of `packSize` that brings the projected level to at least `targetLevel`.
- Results are ordered by `projected - reorderPoint`, ascending (most urgent first), then by `sku` in ascending code-unit order.
- Throws a `RangeError` if any item's `packSize` is not a positive integer, whether or not that item needs reordering.

```ts
reorderSuggestions([{ sku: "A", onHand: 5, reserved: 2, incoming: 0,
  reorderPoint: 3, targetLevel: 20, packSize: 6 }])
// [{ sku: "A", quantity: 18 }]

reorderSuggestions([{ sku: "B", onHand: 10, reserved: 0, incoming: 0,
  reorderPoint: 3, targetLevel: 20, packSize: 1 }])
// []
```

## 7. `expireReservations(reservations, now: number)`

`reservations` is `{ id: string; sku: string; quantity: number; expiresAt: number }[]`. Returns `{ active, expired, released }`.

- A reservation is expired when `expiresAt <= now`.
- `active` and `expired` hold the reservations (all fields) in their input order.
- `released` is a `Record<string, number>` giving the total expired quantity per SKU. SKUs with nothing expired are absent.

```ts
expireReservations([{ id: "r1", sku: "A", quantity: 2, expiresAt: 100 }], 100)
// { active: [], expired: [{ id: "r1", sku: "A", quantity: 2, expiresAt: 100 }], released: { A: 2 } }

expireReservations([{ id: "r2", sku: "A", quantity: 1, expiresAt: 101 }], 100)
// { active: [{ id: "r2", sku: "A", quantity: 1, expiresAt: 101 }], expired: [], released: {} }
```
