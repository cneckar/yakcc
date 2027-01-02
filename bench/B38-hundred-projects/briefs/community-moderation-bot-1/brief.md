# Community moderation bot: core logic

Create `src/index.ts` (you may add other files under `src/`), exporting the functions below. Use only the standard library. Everything is pure: no network, database, files, clock or randomness; the current time is always passed in. Inputs have the stated types; you only need to handle the invalid cases described. Functions must not modify their arguments.

"Whitespace" means whatever `\s` matches. A "token" is a maximal run of non-whitespace characters.

## 1. Durations

`parseDuration(text: string): number | null` returns a number of seconds. The text is one or more `<integer><unit>` parts with nothing between or around them. Units are `w` (7 days), `d`, `h`, `m`, `s`, in either case. Units must appear in that order, largest first, each at most once. Integers may have leading zeros and are not limited by the next unit up (`90m` is fine). Anything else returns `null`, as does a total of zero.

- `parseDuration("1h30m")` → `5400`
- `parseDuration("2W")` → `1209600`
- `parseDuration("30m1h")` → `null`

`formatDuration(seconds: number): string` writes a duration using the same units in lower case, largest first, using as much of each larger unit as possible and leaving out zero parts. Throws `RangeError` unless `seconds` is a positive integer.

- `formatDuration(5400)` → `"1h30m"`
- `formatDuration(694861)` → `"1w1d1h1m1s"`

## 2. Moderator commands

`parseCommand(message: string, prefix: string): ParseResult | null`

```ts
type ParseResult =
  | { ok: true; command: "warn" | "mute" | "ban" | "unban"; targetId: string; durationSeconds: number | null; reason: string }
  | { ok: false; error: "missing-target" | "invalid-target" | "missing-duration" };
```

The message is trimmed first. It is a command only if it then starts with `prefix` (matched exactly), immediately followed (no whitespace) by a token that is one of `warn`, `mute`, `ban`, `unban` in any case (returned in lower case). Otherwise return `null`.

The next token is the target: either digits only, or a mention `<@digits>`. `targetId` is the digits. No such token gives `missing-target`; any other form gives `invalid-target`.

For `mute` and `ban`, the token after the target is the duration if `parseDuration` accepts it. `mute` requires one (otherwise `missing-duration`). For `ban` it is optional; if the token is not a valid duration it is the start of the reason. `warn` and `unban` never take a duration, so such a token is part of the reason. `durationSeconds` is `null` when there is no duration.

The reason is all remaining tokens joined by single spaces, or `""`.

- `parseCommand("!mute <@42> 10m  being   rude", "!")` → `{ ok: true, command: "mute", targetId: "42", durationSeconds: 600, reason: "being rude" }`
- `parseCommand("!mute 42 rude", "!")` → `{ ok: false, error: "missing-duration" }`
- `parseCommand("hello", "!")` → `null`

## 3. Banned words

`findBannedWords(message: string, banned: string[]): string[]`

A word is a maximal run of ASCII letters, digits, `@` and `$`; every other character separates words. Before comparing, both words and banned entries are lower-cased and these substitutions applied: `0`→`o`, `1`→`i`, `3`→`e`, `4`→`a`, `5`→`s`, `7`→`t`, `@`→`a`, `$`→`s`. Only whole words match. Each banned entry is a single word. Return the banned entries that occur, spelled as given, in the order of the `banned` list, without repeating identical strings.

- `findBannedWords("You are a N00B, noob!", ["scam", "noob"])` → `["noob"]`
- `findBannedWords("classic $C4M", ["ass", "Scam"])` → `["Scam"]`

## 4. Link filter

`findBlockedLinks(message: string, allowedDomains: string[]): string[]`

A link is a token that starts with `http://`, `https://` or `www.` (any case). Tokens that merely contain these later are ignored. To get a link's host:

1. remove the `http://` or `https://` if present;
2. cut at the first `/`, `?` or `#`;
3. remove everything up to and including the last `@`;
4. remove any trailing characters from the set `. , ! ? ; : )`;
5. remove a port (`:` followed by digits at the end), then any trailing dots again;
6. lower-case it.

Links with an empty host are ignored. A host is allowed if it equals an allowed domain or is a subdomain of one (ends with `.` plus the domain), ignoring case. Return the hosts that are not allowed, in order of first appearance, without duplicates.

- `findBlockedLinks("see https://docs.example.com/a and http://Evil.io:8080/x.", ["example.com"])` → `["evil.io"]`
- `findBlockedLinks("www.bad.net, https://example.com@bad.org", ["example.com"])` → `["www.bad.net", "bad.org"]`

## 5. Spam detection

`detectSpam(history: ChatMessage[], incoming: ChatMessage, limits: SpamLimits): "duplicate" | "rate" | null`

```ts
type ChatMessage = { userId: string; content: string; timestamp: number }; // milliseconds
type SpamLimits = { windowMs: number; maxMessages: number; maxDuplicates: number };
```

`history` holds earlier messages (not including `incoming`), from any users, in any order. The counted messages are `incoming` itself plus those in `history` by the same user whose age `incoming.timestamp - timestamp` is at least 0 and strictly less than `windowMs`. Return `"duplicate"` if more than `maxDuplicates` of the counted messages have the same content as the incoming one; content is compared after trimming, lower-casing and collapsing each whitespace run to one space. Otherwise return `"rate"` if more than `maxMessages` messages are counted. Otherwise `null`.

With `limits = { windowMs: 10000, maxMessages: 5, maxDuplicates: 1 }` and `history = [{ userId: "a", content: "Buy  NOW", timestamp: 1000 }]`:

- `detectSpam(history, { userId: "a", content: "buy now", timestamp: 2000 }, limits)` → `"duplicate"`
- `detectSpam(history, { userId: "a", content: "buy now", timestamp: 11000 }, limits)` → `null`

## 6. Warning escalation

`nextSanction(warnings: Warning[], now: number, policy: Policy): Sanction` decides what happens when a user receives one more warning at time `now`.

```ts
type Warning = { issuedAt: number; revoked?: boolean };
type Step = { count: number; action: "mute" | "kick" | "ban"; durationSeconds?: number };
type Policy = { expiryMs: number; steps: Step[] };
type Sanction = { activeCount: number; action: "none" | "mute" | "kick" | "ban"; durationSeconds: number | null };
```

An existing warning is active if it is not revoked and `now - issuedAt` is strictly less than `expiryMs`. `activeCount` is the number of active warnings plus 1 for the new one. The step applied is the one with the highest `count` that is less than or equal to `activeCount` (steps may be listed in any order and have distinct counts). With no such step the action is `"none"`. `durationSeconds` is the step's value, or `null` if it has none or no step applies.

With `policy = { expiryMs: 1000, steps: [{ count: 4, action: "ban" }, { count: 2, action: "mute", durationSeconds: 600 }] }`:

- `nextSanction([{ issuedAt: 4500 }], 5000, policy)` → `{ activeCount: 2, action: "mute", durationSeconds: 600 }`
- `nextSanction([{ issuedAt: 4000 }], 5000, policy)` → `{ activeCount: 1, action: "none", durationSeconds: null }`

## 7. Permissions

`checkPermission(actor: Member, target: Member, action: "warn" | "mute" | "kick" | "ban" | "unban"): "ok" | "self" | "insufficient-role" | "target-protected"`

`type Member = { id: string; role: "member" | "moderator" | "admin" | "owner" }`, with roles listed from lowest to highest. Check in this order:

1. same `id` → `"self"`;
2. actor's role is too low → `"insufficient-role"` (`warn`, `mute`, `kick` need at least moderator; `ban`, `unban` need at least admin);
3. target's role is equal to or higher than the actor's → `"target-protected"`;
4. otherwise `"ok"`.

- `checkPermission({ id: "1", role: "moderator" }, { id: "2", role: "member" }, "mute")` → `"ok"`
- `checkPermission({ id: "1", role: "admin" }, { id: "2", role: "admin" }, "ban")` → `"target-protected"`

## 8. Moderator log

`formatLogEntry(entry: LogEntry): string`

`type LogEntry = { timestamp: number; action: "warn" | "mute" | "kick" | "ban" | "unban"; moderatorId: string; targetId: string; durationSeconds: number | null; reason: string }`

The result is one line: `[TIME] ACTION target=<@TARGET> by=<@MODERATOR> duration=DURATION reason: REASON`

- `TIME` is `timestamp` (milliseconds since the Unix epoch) in UTC as `YYYY-MM-DDTHH:MM:SSZ`, dropping milliseconds.
- `ACTION` is in upper case.
- `DURATION` is written as by `formatDuration`. When `durationSeconds` is `null`, the whole `duration=DURATION ` part (including its trailing space) is omitted. Otherwise it is a positive integer.
- `REASON` has whitespace runs (including newlines) collapsed to one space and is trimmed. If empty, it is `no reason given`. If longer than 100 characters, it is its first 97 characters followed by `...`.

Examples:

- `formatLogEntry({ timestamp: 0, action: "mute", moderatorId: "1", targetId: "2", durationSeconds: 3600, reason: "spam" })` → `"[1970-01-01T00:00:00Z] MUTE target=<@2> by=<@1> duration=1h reason: spam"`
- `formatLogEntry({ timestamp: 86400999, action: "warn", moderatorId: "9", targetId: "8", durationSeconds: null, reason: "  " })` → `"[1970-01-02T00:00:00Z] WARN target=<@8> by=<@9> reason: no reason given"`
