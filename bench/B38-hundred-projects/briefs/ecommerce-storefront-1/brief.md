# Storefront core logic: catalog, cart and checkout

Implement the pure logic behind a small online shop in TypeScript. Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Use only the standard library. There is no UI, network, storage, clock or randomness: every function takes values and returns values.

## General rules

- All money amounts are integers in cents.
- No function may modify its arguments (arrays or objects).
- "Throws" means throwing an `Error` (a subclass is fine). The message is up to you.
- Arguments have the declared types. Only the invalid values named below need to be checked.

## Shared types

- `Product`: `{ id: string; name: string; description: string; category: string; price: number; stock: number }`. `price` and `stock` are non-negative integers.
- `CartLine`: `{ productId: string; quantity: number }`
- A cart is a `CartLine[]` with at most one line per product.

## 1. `formatPrice(cents: number): string`

Formats an amount as US dollars: a `$` sign, the dollars with a comma between each group of three digits, a dot, and exactly two digits of cents. A negative amount has a `-` before the `$`. Throws if `cents` is not an integer.

- `formatPrice(123456)` → `"$1,234.56"`
- `formatPrice(-5)` → `"-$0.05"`
- `formatPrice(100000000)` → `"$1,000,000.00"`

## 2. `searchProducts(products: Product[], query: { text?: string; category?: string; minPrice?: number; maxPrice?: number; inStockOnly?: boolean; sort?: "price-asc" | "price-desc" | "name" }): Product[]`

Returns the products that satisfy every filter given. An omitted filter does not restrict anything.

- `text` is split on whitespace into words. Each word must appear, as a case-insensitive substring, in the product's name or its description (different words may match in different fields). Empty or whitespace-only text matches everything.
- `category` must equal the product's category exactly (case-sensitive).
- `minPrice` and `maxPrice` are inclusive bounds.
- `inStockOnly: true` keeps only products with `stock` greater than 0.

Without `sort`, the input order is kept. `"price-asc"` and `"price-desc"` order by price. `"name"` orders by the lowercased name, ascending, using plain string comparison (`<`, not locale rules). In all three sorts, ties are broken by `id` ascending (plain string comparison), including under `"price-desc"`.

The examples use these products:

| id | name | description | category | price | stock |
|----|------|-------------|----------|-------|-------|
| `a` | `Red Mug` | `Ceramic cup` | `kitchen` | 1200 | 5 |
| `b` | `Blue Shirt` | `Soft cotton` | `apparel` | 2500 | 0 |
| `c` | `apron` | `Red cotton apron` | `kitchen` | 1200 | 2 |

With `products = [a, b, c]`, results shown as ids:

- `searchProducts(products, { text: "red cotton" })` → `c`
- `searchProducts(products, { category: "kitchen", sort: "name" })` → `c, a`
- `searchProducts(products, { sort: "price-desc", maxPrice: 2500 })` → `b, a, c`
- `searchProducts(products, { inStockOnly: true })` → `a, c`

## 3. `paginate<T>(items: T[], page: number, pageSize: number): { items: T[]; page: number; pageSize: number; totalItems: number; totalPages: number }`

Returns one page of `items`. Pages are numbered from 1. `totalPages` is at least 1, even when there are no items. A `page` below 1 is treated as 1 and a `page` above `totalPages` as `totalPages`; the returned `page` is the one actually used. Throws if `pageSize` is not a positive integer or `page` is not an integer.

- `paginate([1,2,3,4,5], 2, 2)` → `{ items: [3,4], page: 2, pageSize: 2, totalItems: 5, totalPages: 3 }`
- `paginate([1,2,3,4,5], 9, 2)` → `{ items: [5], page: 3, pageSize: 2, totalItems: 5, totalPages: 3 }`
- `paginate([], 0, 10)` → `{ items: [], page: 1, pageSize: 10, totalItems: 0, totalPages: 1 }`

## 4. `addToCart(cart: CartLine[], product: Product, quantity: number): CartLine[]`

Returns the cart with `quantity` more units of `product`. If the cart already has a line for it, the quantities are summed and the line keeps its position; otherwise a new line goes at the end. The resulting quantity is capped at `product.stock`. Throws if `quantity` is not a positive integer, or if `product.stock` is 0.

With `mug` = product `a` above (stock 5):

- `addToCart([], mug, 2)` → `[{ productId: "a", quantity: 2 }]`
- `addToCart([{ productId: "a", quantity: 4 }, { productId: "c", quantity: 1 }], mug, 3)` → `[{ productId: "a", quantity: 5 }, { productId: "c", quantity: 1 }]`

## 5. `setQuantity(cart: CartLine[], product: Product, quantity: number): CartLine[]`

Returns the cart with the quantity of `product` set to exactly `quantity`, capped at `product.stock`. An existing line keeps its position; if there is none, a new line goes at the end. A quantity of 0 removes the line (and changes nothing if there is no line), whatever the stock. Throws if `quantity` is not a non-negative integer, or if `quantity` is above 0 and `product.stock` is 0.

With `mug` = product `a`:

- `setQuantity([{ productId: "a", quantity: 4 }, { productId: "c", quantity: 1 }], mug, 1)` → `[{ productId: "a", quantity: 1 }, { productId: "c", quantity: 1 }]`
- `setQuantity([{ productId: "a", quantity: 4 }], mug, 0)` → `[]`
- `setQuantity([], mug, 8)` → `[{ productId: "a", quantity: 5 }]`

## 6. `calculateTotals(cart: CartLine[], products: Product[], options: Options): { subtotal: number; discount: number; shipping: number; tax: number; total: number }`

`Options` is `{ shippingFee: number; freeShippingThreshold?: number; taxRateBps: number; coupon?: Coupon }`, and `Coupon` is `{ type: "percent" | "fixed"; value: number; minSubtotal?: number }`. All numbers are non-negative integers. `taxRateBps` is in basis points (825 means 8.25%). A percent coupon's `value` is from 0 to 100; a fixed coupon's `value` is in cents.

- `subtotal`: the sum of price × quantity over the cart lines. Throws if a line's `productId` is not in `products`. Stock is not checked here.
- `discount`: 0 without a coupon, or if `subtotal` is below the coupon's `minSubtotal` (a subtotal equal to it qualifies). A percent coupon gives that percentage of the subtotal, rounded to the nearest cent with halves rounded up. A fixed coupon gives `value`, but never more than the subtotal.
- `shipping`: `shippingFee`, except that it is 0 if the cart is empty, or if `freeShippingThreshold` is given and `subtotal - discount` is greater than or equal to it.
- `tax`: the tax rate applied to `subtotal - discount` (shipping is not taxed), rounded to the nearest cent with halves rounded up.
- `total`: `subtotal - discount + shipping + tax`.

With the products above:

- `calculateTotals([{ productId: "a", quantity: 2 }, { productId: "b", quantity: 1 }], products, { shippingFee: 599, freeShippingThreshold: 5000, taxRateBps: 825, coupon: { type: "percent", value: 10 } })` → `{ subtotal: 4900, discount: 490, shipping: 599, tax: 364, total: 5373 }`
- `calculateTotals([{ productId: "a", quantity: 1 }], products, { shippingFee: 599, freeShippingThreshold: 1000, taxRateBps: 0, coupon: { type: "fixed", value: 200 } })` → `{ subtotal: 1200, discount: 200, shipping: 0, tax: 0, total: 1000 }`

## 7. `validateCheckout(form: { name: string; email: string; address: string; city: string; postalCode: string; country: string }): { valid: boolean; errors: Record<string, "required" | "invalid"> }`

Every field is trimmed of surrounding whitespace before checking. A field that is then empty gets `"required"`. Otherwise these rules give `"invalid"`:

- `email`: must contain no whitespace and exactly one `@`, with at least one character before it. The part after it must contain at least one dot, and none of its dot-separated pieces may be empty.
- `country`: must be `US` or `CA`, in any letter case.
- `postalCode`: for `US`, five digits, optionally followed by a hyphen and four digits. For `CA`, letter-digit-letter, an optional single space, then digit-letter-digit (ASCII letters, any case). If `country` is missing or invalid, the postal code is only checked for being non-empty.

`name`, `address` and `city` have no rule beyond being required. `errors` has a key only for each failing field, and `valid` is true exactly when `errors` is empty.

- `validateCheckout({ name: "Ann", email: "ann@example.com", address: "1 Main St", city: "Springfield", postalCode: "12345-6789", country: "us" })` → `{ valid: true, errors: {} }`
- `validateCheckout({ name: "  ", email: "ann@example", address: "1 Main St", city: "Toronto", postalCode: "12345", country: "CA" })` → `{ valid: false, errors: { name: "required", email: "invalid", postalCode: "invalid" } }`
