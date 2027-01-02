# Storefront core: variants, cart upkeep, checkout checks and order status

Create `src/index.ts` (you may add other files under `src/`) and export the seven functions below from it. Use TypeScript with only the standard library. Everything is pure logic: functions take values and return values, and must not modify their arguments. The code is run directly by Node 22, which strips types, so use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties) and include the `.ts` extension in relative imports.

All money is in integer cents. Inputs have the stated types; you only need to detect the errors described here. "Throws `RangeError`" means an instance of `RangeError`. In results, a property described as omitted must not be present at all (not set to `undefined`).

## 1. `optionStates(variants, selection)`

- `variants`: `{ id: string; options: Record<string, string>; stock: number }[]`
- `selection`: `Record<string, string>` (option name to chosen value; may be partial or empty)
- returns `{ variantId: string | null; options: Record<string, { value: string; status: "available" | "soldOut" | "unavailable" }[]> }`

Drives a product page's size/colour pickers. All variants have the same set of option names, no two have identical options, and `stock` is a non-negative integer.

`options` has one entry per option name, listing each distinct value once, in order of first appearance in `variants`. To find the status of value `v` of option `N`, look at the variants whose `N` is `v` and which match every selected option **other than `N`**. If there are none, the status is `"unavailable"`; if at least one has stock above 0, `"available"`; otherwise `"soldOut"`.

`variantId` is the id of the variant matching the selection when the selection names every option (even if that variant has no stock); otherwise `null`.

A selection key that is not an option name throws `RangeError`. A value that no variant has is not an error; it simply matches nothing. With no variants, an empty selection gives `{ variantId: null, options: {} }`.

Examples, with `V = [{id:"a",options:{size:"S",color:"red"},stock:2}, {id:"b",options:{size:"M",color:"red"},stock:0}, {id:"c",options:{size:"M",color:"blue"},stock:1}]`:

- `optionStates(V, {color:"blue"})` → `{variantId:null, options:{size:[{value:"S",status:"unavailable"},{value:"M",status:"available"}], color:[{value:"red",status:"available"},{value:"blue",status:"available"}]}}`
- `optionStates(V, {size:"M",color:"red"})` → `{variantId:"b", options:{size:[{value:"S",status:"available"},{value:"M",status:"soldOut"}], color:[{value:"red",status:"soldOut"},{value:"blue",status:"available"}]}}`

## 2. `mergeCarts(saved, guest, stock)`

- `saved`, `guest`: `{ sku: string; quantity: number }[]`
- `stock`: `Record<string, number>` (non-negative integers)
- returns `{ lines: { sku: string; quantity: number }[]; adjustments: { sku: string; requested: number; granted: number }[] }`

Used when a guest logs in. The result has at most one line per SKU. A SKU's requested quantity is the sum over every line with that SKU in both carts (a cart may repeat a SKU). SKUs from `saved` come first, in order of first appearance, followed by SKUs found only in `guest`, in order of first appearance.

A SKU missing from `stock` has stock 0. If the requested quantity exceeds stock, grant the stock and record an adjustment (`granted` is the stock). If the granted quantity is 0, leave the line out of `lines` but still record the adjustment. Adjustments follow the same SKU order. Any input line whose quantity is not a positive integer throws `RangeError`.

- `mergeCarts([{sku:"A",quantity:2}], [{sku:"B",quantity:1},{sku:"A",quantity:3}], {A:4,B:9})` → `{lines:[{sku:"A",quantity:4},{sku:"B",quantity:1}], adjustments:[{sku:"A",requested:5,granted:4}]}`
- `mergeCarts([], [{sku:"Z",quantity:1},{sku:"Z",quantity:1}], {})` → `{lines:[], adjustments:[{sku:"Z",requested:2,granted:0}]}`

## 3. `revalidateCart(lines, catalog)`

- `lines`: `{ sku: string; quantity: number; unitPriceCents: number }[]` (SKUs are unique, quantities positive)
- `catalog`: `Record<string, { priceCents: number; stock: number; active: boolean }>`
- returns `{ lines: <same shape as input lines>; issues: Issue[]; canCheckout: boolean }`

Run before checkout. Each `Issue` is one of `{sku, type:"removed"}`, `{sku, type:"outOfStock"}`, `{sku, type:"quantityReduced", from, to}`, `{sku, type:"priceChanged", from, to}`.

For each line in order:
1. If the SKU is not in the catalog or is not active: drop the line, issue `removed` only.
2. Otherwise, if stock is 0: drop the line, issue `outOfStock` only.
3. Otherwise keep it. If the quantity exceeds stock, lower it to the stock and issue `quantityReduced` (`from`/`to` are quantities). Then, if the catalog price differs (up or down), use the catalog price and issue `priceChanged` (`from`/`to` are unit prices). A line can get both, in that order.

`canCheckout` is `true` only when there are no issues and at least one line.

- `revalidateCart([{sku:"A",quantity:5,unitPriceCents:100}], {A:{priceCents:120,stock:3,active:true}})` → `{lines:[{sku:"A",quantity:3,unitPriceCents:120}], issues:[{sku:"A",type:"quantityReduced",from:5,to:3},{sku:"A",type:"priceChanged",from:100,to:120}], canCheckout:false}`
- `revalidateCart([{sku:"B",quantity:1,unitPriceCents:50}], {B:{priceCents:50,stock:1,active:true}})` → `{lines:[{sku:"B",quantity:1,unitPriceCents:50}], issues:[], canCheckout:true}`

## 4. `validateAddress(input)`

- `input`: object with optional string properties `name`, `line1`, `line2`, `city`, `region`, `postalCode`, `country`
- returns `{ ok: true; address: Record<string, string> }` or `{ ok: false; errors: Record<string, "required" | "invalid"> }`

First, in every field, trim the ends and turn each internal run of whitespace into one space. A missing field is the same as an empty one.

- `country` is upper-cased and must be `US`, `CA` or `GB`, else `invalid`.
- `name`, `line1`, `city`, `postalCode`, `country` are required. `region` is required for `US` and `CA`. `line2`, and `region` for `GB`, are optional.
- For `US` and `CA`, `region` is upper-cased and must be exactly two letters A–Z (no list of real states is checked). For `GB` its case is kept.
- `US` postal code: five digits, or nine digits with or without a hyphen after the fifth. Output as `12345` or `12345-6789`.
- `CA` postal code: letter digit letter digit letter digit, any case, with an optional space in the middle. Output upper-case with the space: `A1A 1A1`.
- `GB` postal code: ignoring spaces and case, 5 to 7 letters and digits, starting with a letter and ending with digit, letter, letter. Output upper-case with exactly one space before those last three.

Report every failing field at once, one code per field; an empty required field is `required`. If the country is missing or unsupported, do not check the format of `region` or `postalCode`, and do not require `region`.

On success `address` holds the normalised values; optional fields that are empty are omitted. On failure `errors` has only the failing fields.

- `validateAddress({name:" Ann  Lee ",line1:"1 Main St",city:"Austin",region:"tx",postalCode:"787011234",country:"us"})` → `{ok:true, address:{name:"Ann Lee",line1:"1 Main St",city:"Austin",region:"TX",postalCode:"78701-1234",country:"US"}}`
- `validateAddress({name:"Bo",city:"Leeds",postalCode:"123",country:"GB"})` → `{ok:false, errors:{line1:"required",postalCode:"invalid"}}`

## 5. `checkCard(number, expMonth, expYear, now)`

- `number: string`, `expMonth: number`, `expYear: number`, `now: { year: number; month: number }` (month 1–12)
- returns `{ brand: "visa" | "mastercard" | "amex" | "unknown"; valid: boolean; errors: ("number" | "expiryInvalid" | "expired")[] }`

Remove all spaces and hyphens from `number`. If what remains is empty or has any non-digit, the brand is `unknown` and the number is bad. Otherwise the brand comes from the prefix: `4` is visa; `51`–`55` or `2221`–`2720` is mastercard; `34` or `37` is amex; anything else is unknown. The brand is reported even when the number is bad.

Allowed lengths: visa 13, 16 or 19; mastercard 16; amex 15; unknown 12 to 19. The digits must also pass the usual card check digit test: counting from the rightmost digit, double every second digit (the second, fourth, and so on), subtract 9 from any doubled result above 9, and the total of all digits must be divisible by 10. A failure of any of these gives the single error `"number"`.

`expYear` from 0 to 99 means 2000 plus that value. If `expMonth` is not an integer from 1 to 12, or `expYear` is not an integer, the error is `"expiryInvalid"`. Otherwise, if the expiry month is before `now`'s month, the error is `"expired"` (a card is good through the whole of its expiry month).

`errors` lists `"number"` before any expiry error. `valid` is `true` when `errors` is empty.

- `checkCard("4242 4242 4242 4242", 3, 27, {year:2027,month:3})` → `{brand:"visa",valid:true,errors:[]}`
- `checkCard("3782-822463-10006", 12, 2026, {year:2027,month:1})` → `{brand:"amex",valid:false,errors:["number","expired"]}`

## 6. `allocateDiscount(lineTotals, discountCents)`

- `lineTotals: number[]`, `discountCents: number`
- returns `number[]`, the discount share of each line, in the same order

Splits an order-level discount across lines (needed for refunds and tax). All values must be non-negative integers, else `RangeError`; each is at most 10,000,000 and there are at most 100 lines. A discount larger than the sum of the lines is reduced to that sum. Each line first gets its proportional share rounded down. The cents left over go one each to the lines whose exact shares had the largest fractional parts; ties go to the earlier line. The result therefore adds up to the (possibly reduced) discount. If the lines sum to 0 (including no lines), every share is 0.

- `allocateDiscount([1000, 1000, 1000], 100)` → `[34, 33, 33]`
- `allocateDiscount([100, 200], 100)` → `[33, 67]`

## 7. `applyOrderEvent(order, event)`

- `order`: `{ status: "pending"|"paid"|"shipped"|"delivered"|"cancelled"|"refunded"; totalCents: number; paidCents: number; refundedCents: number }`
- `event`: `{type:"pay", amountCents}`, `{type:"ship"}`, `{type:"deliver"}`, `{type:"cancel"}` or `{type:"refund", amountCents}`
- returns a new order of the same shape

| event | allowed from | effect |
|---|---|---|
| pay | pending | adds to `paidCents`; becomes `paid` once `paidCents` equals `totalCents`, else stays `pending` |
| ship | paid | becomes `shipped` |
| deliver | shipped | becomes `delivered` |
| cancel | pending, paid | becomes `cancelled`; `refundedCents` is set to `paidCents` |
| refund | paid, shipped, delivered | adds to `refundedCents`; becomes `refunded` if `refundedCents` now equals `paidCents`, else status is unchanged |

An event not allowed from the current status throws an `Error` whose `name` is `"InvalidTransitionError"`; this is checked before the amount. For `pay` and `refund`, an amount that is not a positive integer throws `RangeError`, as does a payment taking `paidCents` above `totalCents`, or a refund taking `refundedCents` above `paidCents`.

- `applyOrderEvent({status:"pending",totalCents:500,paidCents:200,refundedCents:0}, {type:"pay",amountCents:300})` → `{status:"paid",totalCents:500,paidCents:500,refundedCents:0}`
- `applyOrderEvent({status:"shipped",totalCents:500,paidCents:500,refundedCents:0}, {type:"refund",amountCents:100})` → `{status:"shipped",totalCents:500,paidCents:500,refundedCents:100}`
