# Price tracker extension: the logic behind the watchlist

Implement the pure logic of a shopping price tracker in TypeScript, in `src/index.ts` (create that file), exporting the six functions below. Use only the standard library. No function may read the clock, use randomness, touch the network or disk, or mutate its arguments.

Money is in integer cents. Timestamps are integer milliseconds since the Unix epoch. "Hour" and "day" mean exactly 3,600,000 ms and 86,400,000 ms.

## 1. `canonicalizeProductUrl(url: string): string`

Turns a product page address into a stable key, so the same product is not tracked twice.

- Throw `TypeError` if `url` is not a parseable absolute URL, or its scheme is not `http` or `https`.
- Parse it as the standard `URL` class does. The result always uses `https://`.
- The host is lowercase, and one leading `www.` is removed.
- Any username, password and fragment (`#...`) are removed. Ports 80 and 443 are removed; other ports are kept.
- All trailing slashes are removed from the path, and an empty result is written as `/`. Otherwise the path is unchanged, including its letter case.
- Split the query on `&` and discard empty pieces. A piece's name is the text before its first `=` (the whole piece if there is none). Discard pieces whose name, ignoring case, starts with `utm_` or is exactly `gclid`, `fbclid`, `ref`, `mc_cid` or `mc_eid`.
- Sort the remaining pieces by name (plain code-unit order, not locale order). Pieces with equal names keep their original order. Each piece is kept as written (no decoding or re-encoding). Join with `&`; if nothing remains there is no `?`.

Examples:
- `"http://WWW.Shop.com/Item/42/?utm_source=x&size=M&color=red#reviews"` → `"https://shop.com/Item/42?color=red&size=M"`
- `"https://www.shop.com:443/?gclid=abc"` → `"https://shop.com/"`

## 2. `extractOffer(data: unknown): { priceCents: number; currency: string; available: boolean } | null`

Reads the price out of a store page's already-parsed JSON-LD structured data. Never throws for JSON data; returns `null` if there is no usable offer.

**Finding products.** Search in document order. For an array, search each element in turn. An object is a product if its `"@type"` is `"Product"` or an array containing `"Product"`. For an object that is not a product, search its `"@graph"` property if it has one. No other properties are searched. The result comes from the first product that has at least one valid offer.

**Offers.** A product's `offers` is one offer object or an array of them. If an offer's `"@type"` is `"AggregateOffer"`, its price is `lowPrice`; otherwise it is `price`. An offer is valid only if both:
- the price is a finite number above 0, or a string which, after trimming, is digits optionally followed by `.` and one or two digits, with a value above 0 (so `"1,299.00"` and `"$5"` are invalid). It is converted to cents, rounding to the nearest cent;
- `priceCurrency` is a string of exactly three ASCII letters. It is returned uppercased.

**Availability.** An offer is unavailable if its `availability` is a string ending in `OutOfStock`, `SoldOut` or `Discontinued`. Anything else, including a missing value, counts as available.

**Choosing.** Within the chosen product, only valid offers in the same currency (ignoring case) as its first valid offer are considered. If any of those are available, pick the cheapest available one; otherwise pick the cheapest. Ties go to the earliest.

Examples:
- `{"@type":"Product","offers":{"price":"19.99","priceCurrency":"usd"}}` → `{ priceCents: 1999, currency: "USD", available: true }`
- `{"@graph":[{"@type":"WebPage"},{"@type":"Product","offers":[{"price":5,"priceCurrency":"EUR","availability":"https://schema.org/OutOfStock"},{"price":7.5,"priceCurrency":"EUR","availability":"https://schema.org/InStock"}]}]}` → `{ priceCents: 750, currency: "EUR", available: true }`

## 3. `unitPrice(title: string, priceCents: number): { unit: "g" | "ml" | "count"; quantity: number; centsPer: number } | null`

Reads the pack size from a product title so that different sizes can be compared.

Throw `RangeError` if `priceCents` is not a positive integer.

All matching ignores case. A number or word that starts a match must not be immediately preceded by a letter, a digit or `.`. A unit, word or number that ends a match must not be immediately followed by a letter or digit.

- A **measure** is a number (digits, optionally `.` and more digits), an optional single space, then `g`, `kg`, `ml` or `l`. It may have a **multiplier** directly before it: a whole number, then `x` or `×`, with optional spaces on either side of the sign (`6x330ml`, `6 × 330 ml`). When there is a multiplier, the start rule applies to the multiplier.
- A **pack expression** is either a whole number, an optional single space or hyphen, then `pack`, `count` or `ct` (`12-pack`, `40 ct`); or `pack of ` followed by a whole number.

If there is a measure (use the leftmost), the unit is `g` (for g and kg) or `ml` (for ml and l), and `quantity` is the measure converted to that unit (1 kg = 1000 g, 1 l = 1000 ml) times a factor. The factor is the measure's own multiplier if it has one; otherwise the number from the leftmost pack expression anywhere in the title; otherwise 1.

If there is no measure but there is a pack expression (use the leftmost), the unit is `count` and `quantity` is its number.

Round `quantity` to 3 decimals. Return `null` if there is neither a measure nor a pack expression, or if the quantity is 0.

`centsPer` is the price per 100 g, per 100 ml, or per 1 item, rounded to 2 decimals (halves round up).

Examples:
- `("Sparkling Water 6 x 330ml", 450)` → `{ unit: "ml", quantity: 1980, centsPer: 22.73 }`
- `("AA Batteries, pack of 12", 999)` → `{ unit: "count", quantity: 12, centsPer: 83.25 }`

## 4. `compactHistory(points: { at: number; priceCents: number }[], now: number): { at: number; priceCents: number }[]`

Thins an item's price history to save extension storage. Returns points sorted by `at`, ascending.

First, if several input points have the same `at`, only the one appearing last in the input exists. Then, by age (`now - at`):

- Younger than 7 days (including points in the future): all are kept.
- At least 7 days but younger than 90 days: for each UTC calendar day, keep the lowest-priced point and the highest-priced point (only one point, the earliest, if all prices in that group are equal).
- 90 days or older: for each bucket `Math.floor(at / (7 days))`, keep only the lowest-priced point.

"Lowest" and "highest" pick the earliest point among equal prices. A group contains only the points of its own age tier.

In addition, these are always kept: the oldest point, the newest point, and the lowest-priced point of the whole history (the earliest, if tied).

Examples (D = 86,400,000; `now` = 100·D):
- `[{at:80*D,priceCents:500},{at:80*D+1,priceCents:300},{at:80*D+2,priceCents:400},{at:80*D+3,priceCents:900},{at:99*D,priceCents:600}]` → the points at `80*D` (500, oldest), `80*D+1` (300), `80*D+3` (900) and `99*D` (600)
- `[{at:99*D+5,priceCents:200},{at:99*D,priceCents:100},{at:99*D+5,priceCents:250}]` → `[{at:99*D,priceCents:100},{at:99*D+5,priceCents:250}]`

## 5. `nextCheckTime(item: { lastCheckedAt: number | null; lastChangedAt: number | null; consecutiveFailures: number }, now: number): number`

Decides when an item's page should next be fetched.

- Throw `RangeError` if `consecutiveFailures` is not a non-negative integer.
- If `lastCheckedAt` is `null`, return `now`.
- Otherwise the result is `lastCheckedAt + interval`, but never earlier than `now`.
- With failures, the interval is 15 minutes after the first, doubling with each further failure, capped at 24 hours.
- With no failures, it depends on `lastCheckedAt - lastChangedAt` (how long before the last check the price changed): under 24 hours → 1 hour; otherwise under 7 days → 6 hours; otherwise, or if `lastChangedAt` is `null` → 24 hours.

Examples (H = 3,600,000):
- `({lastCheckedAt: 100*H, lastChangedAt: 99*H, consecutiveFailures: 0}, 100*H)` → `101*H`
- `({lastCheckedAt: 100*H, lastChangedAt: null, consecutiveFailures: 3}, 100*H)` → `101*H`

## 6. `mergeWatchlists(local: Entry[], remote: Entry[], now: number): Entry[]`

where `Entry = { id: string; title: string; targetCents: number | null; addedAt: number; updatedAt: number; deleted: boolean }`. Export the `Entry` type too. Merges the watchlists of two synced browsers.

- The result has one entry per `id` found in either list.
- Between two entries with the same `id`, the greater `updatedAt` wins. If equal, a deleted entry beats a non-deleted one. If still tied, the local one wins. All fields come from the winner, except `addedAt`, which is the smallest `addedAt` of all entries with that `id`.
- A list may itself repeat an `id`; the same rules apply, with the earlier entry in a list treated like "local" against a later one.
- Deleted entries stay in the result (so the deletion can sync on), unless the winning entry is deleted and `now - updatedAt` is more than 30 days, in which case that `id` is omitted.
- Sort by `addedAt` ascending, then by `id` in plain code-unit order.

Examples (entries written as `id/title/targetCents/addedAt/updatedAt/deleted`):
- local `[a/"Lamp"/null/10/20/false]`, remote `[a/"Lamp"/500/15/30/false]`, now `100` → `[a/"Lamp"/500/10/30/false]`
- local `[b/"Mug"/null/5/9/false]`, remote `[b/"Mug"/null/5/9/true, c/"Pan"/null/1/2/false]`, now `100` → `[c/"Pan"/null/1/2/false, b/"Mug"/null/5/9/true]`
