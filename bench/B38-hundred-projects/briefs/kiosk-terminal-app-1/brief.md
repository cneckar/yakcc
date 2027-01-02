# Core logic for a self-service kiosk terminal

Implement the pure logic behind a full-screen kiosk that sells items, reads a payment card and prints a receipt.

Create `src/index.ts` (TypeScript) exporting the six functions below. You may add other files under `src/`. Use only the standard library. The functions take values and return values: no input/output, no clock, no randomness, and no mutation of arguments.

All money amounts are integers in cents.

## 1. `formatMoney(cents: number): string`

Formats an amount as dollars: `$`, the whole dollars with `,` between groups of three digits, `.`, and exactly two cent digits. Negative amounts have `-` before the `$`. Zero (including `-0`) is `$0.00`. Throws `RangeError` if `cents` is not a safe integer.

- `formatMoney(123456789)` → `"$1,234,567.89"`
- `formatMoney(-5)` → `"-$0.05"`

## 2. `computeTotals(lines, discountBp?: number)`

`lines` is an array of `{ unitPrice: number; quantity: number; taxRateBp: number }`. Rates are in basis points (10000 = 100%). `discountBp` defaults to 0. Returns `{ subtotal, discount, tax, total }`.

- `subtotal` is the sum of `unitPrice × quantity` over all lines.
- Discount and tax are worked out per **tax group**: all lines with the same `taxRateBp` form one group, whose gross is the sum of its `unitPrice × quantity`.
- A group's discount is `gross × discountBp / 10000`, rounded to the nearest cent with halves rounded up.
- A group's tax is `(gross − group discount) × taxRateBp / 10000`, rounded the same way.
- `discount` and `tax` are the sums of the group values. `total = subtotal − discount + tax`.
- No lines gives all zeros.

Throws `RangeError` if any `unitPrice` is not a non-negative integer, any `quantity` is not a positive integer, any `taxRateBp` is not a non-negative integer, or `discountBp` is not an integer from 0 to 10000.

Examples:

- `computeTotals([{unitPrice: 250, quantity: 2, taxRateBp: 1000}, {unitPrice: 199, quantity: 1, taxRateBp: 0}])` → `{ subtotal: 699, discount: 0, tax: 50, total: 749 }`
- `computeTotals([{unitPrice: 105, quantity: 1, taxRateBp: 1000}], 1000)` → `{ subtotal: 105, discount: 11, tax: 9, total: 103 }`

## 3. `renderReceipt(receipt, width: number): string[]`

`receipt` is:

```
{
  header: string[];
  items: { name: string; quantity: number; amount: number }[];   // amount is the line total
  totals: { subtotal: number; discount: number; tax: number; total: number };
}
```

Returns the printed lines for a printer `width` characters wide. Throws `RangeError` if `width` is not an integer of at least 20. Text is plain ASCII, names are not blank, and quantities are positive integers. No returned line has trailing spaces. Money is formatted as by `formatMoney`.

The lines are, in order:

1. **Header.** One line for each header string: trim it, cut it to its first `width` characters if longer (then remove any trailing spaces), and centre it by adding `floor((width − length) / 2)` spaces on the left. A blank header string gives an empty line.
2. A separator: `-` repeated `width` times.
3. **Items**, in the given order. The label is the name when the quantity is 1, otherwise `<quantity> x <name>`. The label is wrapped into a column of `width − (length of the formatted amount) − 1` characters:
   - Words are separated by runs of whitespace. Each line takes as many words as fit, joined by single spaces.
   - A word longer than the column always starts on a new line and is cut into pieces of exactly the column width (the last piece may be shorter). Following words may join the last piece if they fit.
   - The first line of the item carries the amount, right-aligned so the line is exactly `width` long. Later lines contain only the label text, not indented.
4. A separator.
5. **Totals**, each with the label at the left edge and the amount right-aligned so the line is exactly `width` long: `Subtotal`; then `Discount`, only when the discount is above 0, with the amount shown negated; then `Tax`; then `TOTAL`. (You may assume these fit.)

Example A:

```
renderReceipt({
  header: ["  CAFE  "],
  items: [{ name: "Tea", quantity: 1, amount: 200 }, { name: "Blueberry muffin", quantity: 2, amount: 700 }],
  totals: { subtotal: 900, discount: 0, tax: 90, total: 990 },
}, 20)
```

returns

```
[
  "        CAFE",
  "--------------------",
  "Tea            $2.00",
  "2 x Blueberry  $7.00",
  "muffin",
  "--------------------",
  "Subtotal       $9.00",
  "Tax            $0.90",
  "TOTAL          $9.90",
]
```

Example B (the item column is 14 wide):

```
renderReceipt({
  header: [""],
  items: [{ name: "Supercalifragilistic bar", quantity: 1, amount: 100 }],
  totals: { subtotal: 100, discount: 10, tax: 0, total: 90 },
}, 20)
```

returns

```
[
  "",
  "--------------------",
  "Supercalifragi $1.00",
  "listic bar",
  "--------------------",
  "Subtotal       $1.00",
  "Discount      -$0.10",
  "Tax            $0.00",
  "TOTAL          $0.90",
]
```

## 4. `parseTrack2(track: string, now: { year: number; month: number })`

Parses what the card reader sends. `now` is the current date, with `month` from 1 to 12. Leading and trailing whitespace in `track` is ignored. What remains must be exactly these parts, with nothing between them:

1. `;`
2. the card number: 12 to 19 digits
3. `=`
4. the expiry as `YYMM`: 4 digits
5. the service code: 3 digits
6. any number of further digits, possibly none
7. `?`

The expiry month must be `01`–`12`; the expiry year is `2000 + YY`. A card is valid through the end of its expiry month.

The card number must pass the standard check-digit test: counting from the rightmost digit, double every second digit (the second, fourth, and so on), subtract 9 from any doubled value above 9, and the sum of all the resulting digits must be divisible by 10.

Returns `{ ok: true, maskedPan, last4, expiryMonth, expiryYear }`, where `maskedPan` has the same length as the card number with every character except the last four replaced by `*`, `last4` is a string, and the expiry fields are numbers.

Otherwise returns `{ ok: false, error }` (no other properties) and never throws. The checks apply in this order, and the first failure wins: `"format"` (including a bad expiry month), `"luhn"` (check-digit test failed), `"expired"`.

- `parseTrack2(";4111111111111111=2812101123?\n", {year: 2027, month: 1})` → `{ ok: true, maskedPan: "************1111", last4: "1111", expiryMonth: 12, expiryYear: 2028 }`
- `parseTrack2(";4111111111111111=2612101?", {year: 2027, month: 1})` → `{ ok: false, error: "expired" }`

## 5. `stepSession(state, event)`

The kiosk's screen flow. `state` is `{ screen, items, lastActivity }`, where `screen` is `"idle" | "cart" | "payment" | "printing" | "done"`, `items` is the number of items in the cart and `lastActivity` is a time in milliseconds. `event` is `{ type: string; at: number }`, with `at` in milliseconds. Returns the next state.

| screen | event type | result |
|---|---|---|
| idle | `start` | `cart`, with 0 items |
| cart | `add` | items + 1 |
| cart | `remove` (items above 0) | items − 1 |
| cart | `checkout` (items above 0) | `payment` |
| cart | `cancel` | `idle` |
| payment | `paymentApproved` | `printing` |
| payment | `paymentDeclined` or `cancel` | `cart` |
| printing | `printed` | `done` |

Every transition in the table sets `lastActivity` to `at`. Entering `idle` sets `items` to 0; otherwise items are kept unless the table says differently.

A `tick` event applies inactivity timeouts. A timeout fires when `at − lastActivity` is greater than or equal to the limit of the current screen:

- `cart`: 60000 ms, goes to `idle`
- `payment`: 120000 ms, goes to `cart`
- `done`: 10000 ms, goes to `idle`
- `idle` and `printing` never time out

A timeout that fires also sets `lastActivity` to `at`. Any other event or tick leaves the state unchanged, including `lastActivity`. Only `tick` events check timeouts.

- `stepSession({screen: "idle", items: 0, lastActivity: 0}, {type: "start", at: 500})` → `{ screen: "cart", items: 0, lastActivity: 500 }`
- `stepSession({screen: "payment", items: 2, lastActivity: 1000}, {type: "tick", at: 121000})` → `{ screen: "cart", items: 2, lastActivity: 121000 }`

## 6. `decodePrinterStatus(status: number)`

Decodes the receipt printer's status byte into `{ canPrint: boolean; problems: string[] }`. Throws `RangeError` if `status` is not an integer from 0 to 255.

Bits: `0x01` `"offline"`, `0x02` `"coverOpen"`, `0x04` `"paperOut"`, `0x08` `"paperLow"`, `0x10` `"cutterError"`, `0x20` `"overheated"`. Bits `0x40` and `0x80` are reserved and ignored.

`problems` lists the names of the set bits in this order of severity, regardless of bit position: `paperOut`, `coverOpen`, `cutterError`, `overheated`, `offline`, `paperLow`. `canPrint` is `false` if any problem other than `paperLow` is present, otherwise `true`.

- `decodePrinterStatus(0x08)` → `{ canPrint: true, problems: ["paperLow"] }`
- `decodePrinterStatus(0x05)` → `{ canPrint: false, problems: ["paperOut", "offline"] }`
