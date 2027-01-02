# Core logic for a notification delivery service

Write the core logic of a service that sends email, SMS and push messages from templates while honoring user preferences and rate limits. Create `src/index.ts` in TypeScript and export the seven functions below from it (you may add other files under `src/`). Use only the standard library. Everything is pure: no network, database, files, clock or randomness. Do not modify the arguments you are given. The code must run under Node's built-in TypeScript type stripping (so no `enum`, `namespace` or parameter properties; use `import type` for type-only imports, and include the `.ts` extension in relative imports).

Throughout, `type Channel = "email" | "sms" | "push"`, and times are numbers of milliseconds since the Unix epoch (UTC).

## 1. `renderTemplate(template: string, variables: Record<string, string | number>, channel: Channel): string`

Fills placeholders in a template. A placeholder is `{{`, optional spaces, a name, optional spaces, `}}`. A name starts with an ASCII letter or underscore and continues with ASCII letters, digits or underscores. Any other text, including things like `{{ first name }}`, `{{1x}}` or a single-braced `{name}`, is left exactly as it is.

- Each placeholder is replaced by the value of that name; numbers are converted with `String`. An empty string and `0` are valid values. Only the object's own properties count (so `{{toString}}` is missing unless supplied).
- Replacement happens in one pass: placeholders that appear inside a substituted value are not expanded.
- For `email` only, substituted values (not the template text) are HTML-escaped: `&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`, `"` → `&quot;`, `'` → `&#39;`.
- If any placeholder has no value, throw an `Error` whose message is `Missing variables: ` followed by every missing name, each listed once, in order of first appearance, joined by `, `.
- Unused variables are ignored.

Examples:
- `renderTemplate("Hi {{name}}, you owe {{ amount }}.", { name: "A&B", amount: 5 }, "email")` → `"Hi A&amp;B, you owe 5."`
- `renderTemplate("<b>{{x}}</b> {y}", { x: "<{{y}}>" }, "sms")` → `"<b><{{y}}></b> {y}"`
- `renderTemplate("{{b}} {{a}} {{b}}", {}, "push")` throws `Error("Missing variables: b, a")`

## 2. `smsInfo(text: string): { encoding: "GSM-7" | "UCS-2"; length: number; segments: number }`

Works out how an SMS body will be billed.

The **extended** characters are these ten: `^`, `{`, `}`, `\`, `[`, `~`, `]`, `|`, `€`, and form feed (U+000C).

The **basic** characters are: line feed, carriage return, every printable ASCII character from space (U+0020) to `~` (U+007E) except the backtick and except the extended characters, and these: `£¥èéùìòÇØøÅåΔΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà`.

- If every character is basic or extended, the encoding is `GSM-7`. A basic character has length 1 and an extended one length 2. A message of total length up to 160 is one segment; a longer one is split into segments holding at most 153 each.
- Otherwise the encoding is `UCS-2` and length is counted in UTF-16 code units (the string's `length`). Up to 70 is one segment; longer messages are split into segments of at most 67 each.
- When splitting, fill segments in order. A two-unit item (an extended character in GSM-7, a surrogate pair in UCS-2) is never divided between segments: if it does not fit, it starts the next one. This can make the segment count higher than length divided by capacity.
- `length` is the total length of the message, not counting any unused space in segments.
- The empty string is `GSM-7`, length 0, 0 segments.

Examples:
- `smsInfo("Hi {you}")` → `{ encoding: "GSM-7", length: 10, segments: 1 }`
- `smsInfo("a".repeat(161))` → `{ encoding: "GSM-7", length: 161, segments: 2 }`
- `smsInfo("héllo 👋")` → `{ encoding: "UCS-2", length: 8, segments: 1 }`

## 3. `normalizeRecipient(channel: Channel, raw: string): string | null`

Validates and normalizes a destination. Returns `null` if it is invalid; never throws. Leading and trailing whitespace is removed first, for every channel.

- `email`: at most 254 characters, with exactly one `@`. The part before it has 1 to 64 characters and no whitespace. The part after it is two or more labels separated by `.`; each label is non-empty, contains only ASCII letters, digits and hyphens, and does not start or end with a hyphen. The result keeps the part before `@` as written and lowercases the part after it.
- `sms`: remove all spaces, hyphens, dots and parentheses. Then, if the text starts with `00`, replace that prefix with `+`. The result must be `+` followed by 8 to 15 digits, the first of which is not `0`.
- `push`: a device token of 16 to 255 characters, each an ASCII letter, digit, `_`, `-` or `:`. It is returned with its case unchanged.

Examples:
- `normalizeRecipient("email", "  Jo.Doe@Example.COM ")` → `"Jo.Doe@example.com"`
- `normalizeRecipient("sms", "00 44 (20) 7946-0958")` → `"+442079460958"`
- `normalizeRecipient("sms", "020 7946 0958")` → `null`
- `normalizeRecipient("push", "short")` → `null`

## 4. `selectChannels(preferences: Preferences, notification: { category: string; channels: Channel[]; critical?: boolean }): Channel[]`

`Preferences` is:

```ts
{
  channels: Partial<Record<Channel, boolean>>;
  categories?: Record<string, Partial<Record<Channel, boolean>>>;
  unsubscribedAll?: boolean;
}
```

Returns which of the requested channels may be used, in the requested order, each at most once (at the position of its first occurrence).

For a non-critical notification:
- If `unsubscribedAll` is true, the result is empty.
- Otherwise, for each channel, the setting for this category and channel decides, if present (it can both enable and disable). If absent, the global setting in `channels` decides. If that is absent too, the default is: email on, push on, sms off.

For a critical notification, `unsubscribedAll`, category settings and defaults are ignored: every requested channel is allowed unless its global setting in `channels` is explicitly `false`.

Examples:
- `selectChannels({ channels: { email: false }, categories: { billing: { email: true } } }, { category: "billing", channels: ["sms", "email", "push", "email"] })` → `["email", "push"]`
- `selectChannels({ channels: { push: false }, unsubscribedAll: true }, { category: "security", channels: ["push", "sms", "email"], critical: true })` → `["sms", "email"]`

## 5. `deferForQuietHours(now: number, quietHours: { start: string; end: string; utcOffsetMinutes: number } | null, critical: boolean): number`

Returns the earliest time, not before `now`, at which the message may be sent.

- `start` and `end` are local wall-clock times in the form `HH:MM` (exactly two digits each, hours `00`–`23`, minutes `00`–`59`). Local time is UTC plus `utcOffsetMinutes` (an integer, possibly negative).
- The quiet period begins at `start` (inclusive) and finishes at `end` (exclusive), every day. If `start` is later than `end`, it spans midnight. If they are equal, there is no quiet period.
- If `now` falls in the quiet period and the message is not critical, return the time of the next occurrence of `end` local time (at exactly 0 seconds and 0 milliseconds), as UTC epoch milliseconds. Otherwise return `now`.
- `quietHours` of `null` returns `now`.
- A malformed `start` or `end` throws a `RangeError`, even if the message is critical.

Examples (`T(s)` means `Date.parse(s)`):
- `deferForQuietHours(T("2024-03-10T23:30:15Z"), { start: "22:00", end: "07:00", utcOffsetMinutes: 0 }, false)` → `T("2024-03-11T07:00:00Z")`
- `deferForQuietHours(T("2024-03-10T12:00:00Z"), { start: "13:00", end: "14:00", utcOffsetMinutes: 120 }, false)` → `T("2024-03-10T12:00:00Z")` (local time is 14:00, which is already outside)

## 6. `checkRateLimit(sentAt: number[], now: number, limits: { max: number; windowMs: number }[]): { allowed: boolean; retryAt: number | null }`

Decides whether one more message may be sent now, given the times of earlier sends (in any order, possibly with repeats).

- For a limit, a send at time `t` counts if `now - windowMs < t <= now`. So a send exactly `windowMs` ago no longer counts. Sends later than `now` are ignored altogether.
- A limit blocks if the number of counted sends is at least `max`. The message is allowed only if no limit blocks; then `retryAt` is `null`. An empty list of limits always allows.
- When blocked, `retryAt` is the earliest time at which every limit would allow the message, assuming nothing else is sent in the meantime. (The history may already hold more than `max` sends in a window.)
- If any limit has `max` or `windowMs` that is not a positive integer, throw a `RangeError`.

Examples:
- `checkRateLimit([1000, 5000], 6000, [{ max: 2, windowMs: 10000 }])` → `{ allowed: false, retryAt: 11000 }`
- `checkRateLimit([1000, 5000], 11000, [{ max: 2, windowMs: 10000 }])` → `{ allowed: true, retryAt: null }`

## 7. `nextAttempt(failure: { attempt: number; status: number | null; retryAfterMs?: number }, policy: { maxAttempts: number; baseDelayMs: number; maxDelayMs: number }): { retry: true; delayMs: number } | { retry: false; reason: "permanent" | "exhausted" }`

Decides what to do after a failed delivery. `attempt` is the number of attempts made so far (the first failure has `attempt` 1). `status` is the provider's HTTP status, or `null` for a network error.

- If `attempt` is not a positive integer, throw a `RangeError`.
- Retryable failures are `null`, 408, 429 and 500–599. Any other status gives reason `"permanent"`, even if attempts are also used up.
- Otherwise, if `attempt >= maxAttempts`, the reason is `"exhausted"`.
- Otherwise retry. The delay is `baseDelayMs × 2^(attempt − 1)`, capped at `maxDelayMs`. If `retryAfterMs` is given and larger than that, use `retryAfterMs` instead, even if it exceeds `maxDelayMs`.

Examples, with `p = { maxAttempts: 5, baseDelayMs: 1000, maxDelayMs: 5000 }`:
- `nextAttempt({ attempt: 3, status: 503 }, p)` → `{ retry: true, delayMs: 4000 }`
- `nextAttempt({ attempt: 1, status: 400 }, p)` → `{ retry: false, reason: "permanent" }`
- `nextAttempt({ attempt: 5, status: null }, p)` → `{ retry: false, reason: "exhausted" }`
