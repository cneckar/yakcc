# Core logic for a shopping price tracker extension

Create `src/index.ts` (other files under `src/` are allowed) and export the seven functions below. Use only the TypeScript/JavaScript standard library. Everything is pure logic: no DOM, network, storage or clock. Functions must not modify their arguments.

## Shared types

- `Currency`: `"USD" | "EUR" | "GBP" | "JPY"`.
- Amounts are integers in **minor units**: cents for USD, EUR and GBP (`$12.50` is `1250`), whole yen for JPY (`¥500` is `500`).
- `Price`: `{ amount: number; currency: Currency }`.
- `Observation`: `{ time: number; amount: number; currency: Currency }`, where `time` is epoch milliseconds.
- A *history* is an `Observation[]` in ascending `time` order, with unique times and a single currency. Inputs called `history` can be assumed to satisfy this.

## 1. `parsePrice(text: string, defaultCurrency?: Currency): Price | null`

Reads a price from a piece of page text. It never throws; anything it cannot read gives `null`.

**Currency.** The markers are the symbols `$` (USD), `€` (EUR), `£` (GBP), `¥` (JPY) and the codes `USD`, `EUR`, `GBP`, `JPY` (uppercase only, and not directly preceded or followed by another letter). If the text contains markers for two different currencies, the result is `null`. Several markers for the same currency are fine. With no marker, use `defaultCurrency`; if that is absent, the result is `null`. A marker in the text overrides `defaultCurrency`.

**Number.** A number is a longest possible stretch that starts and ends with a digit and contains only digits, `.`, `,` and whitespace characters (including non-breaking spaces), where no two non-digits are adjacent. The text must contain exactly one number; none, or two or more, gives `null`. Other words around it are ignored.

**Separators.**
- If the last `.` or `,` in the number is followed by exactly 1 or 2 digits and then the number ends, it is the decimal separator (`12.5` means 12.50).
- Every other separator (`.`, `,` or whitespace) is a thousands separator. All thousands separators in one number must be the same kind (any whitespace counts as one kind) and must differ from the decimal separator. When there are thousands separators, the first group has 1 to 3 digits and each following group exactly 3. Without them, the integer part may have any length.
- A number breaking these rules gives `null`.
- A JPY number with a decimal part gives `null`.

**Negative values.** If a minus sign (`-` or `−` U+2212) comes before the number, with nothing between them except whitespace and currency markers, the result is `null`. A dash elsewhere (e.g. `Now - only: $5`) is ignored.

Examples:
- `parsePrice("$1,299.99")` → `{ amount: 129999, currency: "USD" }`
- `parsePrice("Price: 1.299,5 €")` → `{ amount: 129950, currency: "EUR" }`
- `parsePrice("1 299", "JPY")` → `{ amount: 1299, currency: "JPY" }`
- `parsePrice("Was $20, now $15")` → `null`

## 2. `selectPrice(candidates: Candidate[], defaultCurrency?: Currency): SelectedPrice | null`

A page offers several places a price may be read from. `Candidate` is `{ source: "jsonld" | "meta" | "microdata" | "selector"; text: string }`. `SelectedPrice` is `{ amount: number; currency: Currency; source: <the same four strings> }`.

Each candidate's text is read with `parsePrice` (passing `defaultCurrency`). Candidates that give `null` or an amount of 0 are discarded. Of the remaining ones, only those from the most trusted source present count; trust order is `jsonld`, `meta`, `microdata`, `selector`. Among them, the most frequent price (same amount and currency) wins; on a tie, the one appearing first in the input. Returns `null` if nothing remains.

Examples:
- `selectPrice([{source:"selector",text:"$9.00"},{source:"meta",text:"$8.00"}])` → `{ amount: 800, currency: "USD", source: "meta" }`
- `selectPrice([{source:"selector",text:"5"},{source:"selector",text:"7"},{source:"selector",text:"7.00"}], "GBP")` → `{ amount: 700, currency: "GBP", source: "selector" }`

## 3. `productKey(url: string): string`

Turns a product page URL into a stable identifier, so that visits to the same product match. The URL is parsed by the standard `URL` rules. Throws `TypeError` if the string is not a valid absolute URL or its protocol is not `http:` or `https:`.

The result is host + path + optional query, with no scheme, credentials or fragment:
- The host is lowercased and one leading `www.` is removed. A non-default port is kept (`:8080`); a default port is not.
- The path keeps its letter case. All trailing slashes are removed, except that an empty path is `/`.
- The query is split on `&`; empty pieces are dropped. A parameter's name is the text before its first `=` (or the whole piece). Parameters named `gclid`, `fbclid` or `ref`, or whose name starts with `utm_`, are removed (name matching ignores case). The rest are kept as written, sorted by name in plain code-unit order; parameters with equal names keep their relative order. If none remain, there is no `?`.

Examples:
- `productKey("https://WWW.Shop.com/Item/42/?utm_source=x&b=2&a=1#reviews")` → `"shop.com/Item/42?a=1&b=2"`
- `productKey("http://shop.com:8080?ref=home")` → `"shop.com:8080/"`

## 4. `addObservation(history: Observation[], observation: Observation): Observation[]`

Returns a new history that includes the observation, placed in time order. An existing entry with the same `time` is replaced. The result is then compacted: in every run of consecutive entries with the same amount, only the first and last are kept (the whole history is compacted, not just the area around the new entry).

Throws `RangeError` if the new observation's amount is not a non-negative integer. Throws `Error` if the history is non-empty and the new observation's currency differs from it.

Examples (all USD, written as `time:amount`):
- history `[1:500, 2:500]`, adding `3:500` → `[1:500, 3:500]`
- history `[1:500, 5:400]`, adding `3:450` → `[1:500, 3:450, 5:400]`

## 5. `historyStats(history: Observation[], now: number, windowDays: number): Stats | null`

`Stats` is `{ current: number; lowest: number; highest: number; average: number; changePercent: number }`.

Only observations with `now - windowDays * 86_400_000 <= time <= now` are considered (both ends included). If there are none, returns `null`. Throws `RangeError` if `windowDays` is not greater than 0.

- `current`: amount of the latest considered observation.
- `lowest`, `highest`: extreme amounts.
- `average`: plain mean of the considered amounts (not weighted by time), rounded to an integer, halves up.
- `changePercent`: change from the earliest considered amount to `current`, as a percentage of the earliest, rounded to one decimal with halves away from zero. It is `0` if the earliest amount is 0.

Examples, with `D` = 86400000 and `s` = USD observations at times `0`, `D`, `2*D` with amounts `1000`, `800`, `901`:
- `historyStats(s, 2*D, 30)` → `{ current: 901, lowest: 800, highest: 1000, average: 900, changePercent: -9.9 }`
- `historyStats(s, 2*D, 1)` → `{ current: 901, lowest: 800, highest: 901, average: 851, changePercent: 12.6 }`

## 6. `checkAlerts(history: Observation[], rule: AlertRule): AlertReason[]`

`AlertRule` is `{ targetPrice?: number; dropPercent?: number; lowestEver?: boolean }`. `AlertReason` is `"target" | "drop" | "lowest"`.

Judges the latest observation (the last entry) against what came before. "Previous" means the entry just before it. Reasons are returned in the order `target`, `drop`, `lowest`; an empty history gives `[]`.

- `target`: `targetPrice` is set, the latest amount is at or below it, and either there is no previous entry or the previous amount was above it.
- `drop`: `dropPercent` (a number greater than 0) is set, there is a previous entry, and the fall from the previous amount to the latest is greater than zero and at least `dropPercent` percent of the previous amount.
- `lowest`: `lowestEver` is true, there is at least one earlier entry, and the latest amount is strictly below every earlier amount.

Examples (amounts in time order):
- amounts `[1000, 900]`, rule `{ targetPrice: 900, dropPercent: 10, lowestEver: true }` → `["target", "drop", "lowest"]`
- amounts `[800, 1000, 900]`, rule `{ dropPercent: 15, lowestEver: true }` → `[]`

## 7. `formatPrice(price: Price): string`

Formats a price as symbol followed by the number, with `,` as thousands separator and `.` as decimal separator. USD, EUR and GBP always show two decimals; JPY shows none. A negative amount has `-` before the symbol. Throws `RangeError` if the amount is not an integer.

Examples:
- `formatPrice({ amount: 129999, currency: "USD" })` → `"$1,299.99"`
- `formatPrice({ amount: -5, currency: "EUR" })` → `"-€0.05"`
- `formatPrice({ amount: 1500000, currency: "JPY" })` → `"¥1,500,000"`
