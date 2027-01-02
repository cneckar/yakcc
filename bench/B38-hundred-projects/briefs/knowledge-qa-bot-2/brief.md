# Knowledge base Q&A bot: chat-side core logic

Implement the logic a team-chat Q&A bot needs around retrieval and the model call. Create `src/index.ts` (other files under `src/` are allowed) and export the functions below from it. Use TypeScript and only the standard library.

Everything is pure: no network, files, database, clock or randomness. The current time is always passed in. Do not mutate arguments. All times are numbers in milliseconds. "Whitespace" means what the regular expression `\s` matches, and string length means JavaScript's `.length`.

## 1. Reading an incoming message

`parseMessage(message: { text: string; isDirect: boolean }, botId: string)` returns one of:

- `{ kind: "ignore" }`
- `{ kind: "question", question: string }`
- `{ kind: "command", name: string, args: string }`

A mention of a user is written `<@ID>`. The bot is addressed if the message is direct or its text contains the bot's own mention anywhere. Otherwise the result is `ignore`.

For an addressed message, clean the text: replace every mention of the bot with a space, collapse each run of whitespace (newlines included) into one space, and trim. Mentions of other users stay as they are.

- If nothing is left, the result is the command `help` with `args` `""`.
- If the cleaned text starts with `/` immediately followed by an ASCII letter, it is a command. `name` is everything after the `/` up to the first space, lowercased. `args` is the rest after that space (case preserved), or `""`.
- Anything else is a question, including text such as `/ hello` or `/123`.

Examples:

- `parseMessage({ text: "<@B1>  how do I\nbook leave? ", isDirect: false }, "B1")` → `{ kind: "question", question: "how do I book leave?" }`
- `parseMessage({ text: "/Search VPN Setup", isDirect: true }, "B1")` → `{ kind: "command", name: "search", args: "VPN Setup" }`
- `parseMessage({ text: "<@U2> lunch?", isDirect: false }, "B1")` → `{ kind: "ignore" }`

## 2. Document access

`filterAccessible(documents, user)` returns the documents the user may see, in their original order.

- A document is `{ id: string; visibility: "public" | "restricted"; allowedUsers: string[]; allowedGroups: string[]; archived: boolean }`.
- A user is `{ id: string; groups: string[]; isGuest: boolean }`.

Rules:

- Archived documents are never returned.
- A guest sees only documents whose `allowedUsers` contains their id. Neither public visibility nor group membership grants a guest anything.
- A non-guest sees every public document, and a restricted document if `allowedUsers` contains their id or they belong to at least one of its `allowedGroups`.

Examples, with `a = { id: "a", visibility: "public", allowedUsers: [], allowedGroups: [], archived: false }` and `b = { id: "b", visibility: "restricted", allowedUsers: ["g1"], allowedGroups: ["hr"], archived: false }`:

- `filterAccessible([a, b], { id: "u1", groups: ["hr"], isGuest: false })` → `[a, b]`
- `filterAccessible([a, b], { id: "g1", groups: [], isGuest: true })` → `[b]`

## 3. Rate limiting

`checkRateLimit(timestamps: number[], now: number, limit: number, windowMs: number)` returns `{ allowed: boolean; history: number[]; retryAfterMs: number }`.

`timestamps` are the times of a user's earlier accepted requests, in any order. One counts if `now - windowMs < t <= now`; all others (expired, or later than `now`) are discarded. The request is allowed if fewer than `limit` timestamps count.

- `history` is the counting timestamps in ascending order, with `now` appended only if the request is allowed. Duplicates are kept.
- `retryAfterMs` is `0` when allowed. Otherwise it is the smallest delay after which a request would be allowed, assuming no other requests happen. There may be more than `limit` counting timestamps (the limit may have been lowered).
- Throw a `RangeError` if `limit` is not a positive integer or `windowMs` is not greater than 0.

Examples:

- `checkRateLimit([500, 100], 1000, 3, 1000)` → `{ allowed: true, history: [100, 500, 1000], retryAfterMs: 0 }`
- `checkRateLimit([900, 200, 600], 1000, 2, 1000)` → `{ allowed: false, history: [200, 600, 900], retryAfterMs: 600 }`

## 4. Conversation history

`selectHistory(turns, now: number, options: { maxAgeMs: number; maxChars: number })` chooses which earlier turns of a thread to send to the model. A turn is `{ role: "user" | "bot"; text: string; at: number }`, and `turns` is ordered oldest first. Apply these steps in order:

1. A user turn whose trimmed text equals `/reset` (any letter case) is a reset. Discard the last reset and everything before it. A bot turn is never a reset.
2. Discard turns older than `maxAgeMs`, meaning `now - at > maxAgeMs`.
3. Discard turns whose text is empty or only whitespace.
4. Going from newest to oldest, keep turns while the total length of the kept texts is at most `maxChars`. Stop at the first turn that does not fit, even if an older, shorter one would. Turns are never truncated.
5. Discard bot turns from the start of what is left, so the result is empty or begins with a user turn.

Return the kept turns oldest first, unchanged.

Examples, with `u = { role: "user", text: "hello", at: 10 }`, `r = { role: "bot", text: "hi there", at: 20 }`, `v = { role: "user", text: "vpn?", at: 30 }`:

- `selectHistory([u, r, v], 40, { maxAgeMs: 100, maxChars: 100 })` → `[u, r, v]`
- `selectHistory([u, r, v], 40, { maxAgeMs: 100, maxChars: 12 })` → `[v]` (`r` and `v` fit, then the leading bot turn is dropped)

## 5. Answer cache

`cacheKey(question: string, documentIds: string[]): string` builds the key for a question asked against a set of accessible documents.

- Normalize the question: lowercase it, delete every character that is not a Unicode letter, Unicode number or whitespace (delete, do not replace with a space), collapse whitespace runs into one space, and trim.
- Take the document ids without duplicates, sorted in default string (code unit) order, joined with `,`.
- The key is the normalized question, then `|`, then the joined ids.

Examples:

- `cacheKey("  What's the  Wi-Fi password?! ", ["d2", "d1", "d2"])` → `"whats the wifi password|d1,d2"`
- `cacheKey("Où est le café ?", [])` → `"où est le café|"`

`findCached(entries, key: string, currentVersions: Record<string, number>, now: number, ttlMs: number): string | null`

An entry is `{ key: string; answer: string; createdAt: number; sources: { id: string; version: number }[] }`. An entry is usable if its key equals `key`, `now - createdAt < ttlMs`, and every one of its sources has exactly that version in `currentVersions` (a source missing from it makes the entry unusable). Return the answer of the usable entry with the greatest `createdAt` (on a tie, the one later in the array), or `null` if there is none.

Examples, with `e = { key: "q|d1", answer: "A", createdAt: 100, sources: [{ id: "d1", version: 2 }] }`:

- `findCached([e], "q|d1", { d1: 2 }, 150, 100)` → `"A"`
- `findCached([e], "q|d1", { d1: 3 }, 150, 100)` → `null`

## 6. Splitting long replies

`splitReply(text: string, maxLength: number): string[]` breaks an answer into chat messages of at most `maxLength` characters.

Trim the text first; if nothing is left, return `[]`. While the remaining text is longer than `maxLength`, choose a position `i`, with `1 <= i <= maxLength`, to break at:

1. the largest such `i` where a blank line (`"\n\n"`) starts at index `i`;
2. if there is none, the largest such `i` where a newline is;
3. if there is none, the largest such `i` where a space is;
4. if there is none, `i = maxLength` (cut mid-word).

The next message is the text before `i` with trailing whitespace removed, and the remaining text is what follows from `i` with leading whitespace removed. What remains at the end is the last message. A higher rule wins even if a lower one would give a longer message.

Throw a `RangeError` if `maxLength` is not a positive integer.

Examples:

- `splitReply("one two three", 8)` → `["one two", "three"]`
- `splitReply("ab\n\ncd ef gh", 8)` → `["ab", "cd ef gh"]`

## 7. Feedback summary

`summarizeFeedback(events, options: { minVotes: number; minUpRatio: number })` returns `{ answerId: string; up: number; down: number; needsReview: boolean }[]`.

An event is `{ answerId: string; userId: string; vote: "up" | "down" | "none"; at: number }`, in any order.

- For each user and answer, only the event with the greatest `at` counts (on a tie, the one later in the array). `"none"` withdraws the user's vote.
- Answers with no remaining up or down votes are left out.
- `needsReview` is true when `up + down >= minVotes` and `up / (up + down)` is strictly less than `minUpRatio`.
- Sort answers needing review first; within each group by `down`, highest first; then by `answerId` in ascending code unit order.

Examples, with options `{ minVotes: 2, minUpRatio: 0.5 }`:

- events `[{ answerId: "a", userId: "u1", vote: "up", at: 1 }, { answerId: "a", userId: "u1", vote: "down", at: 2 }, { answerId: "a", userId: "u2", vote: "down", at: 3 }]` → `[{ answerId: "a", up: 0, down: 2, needsReview: true }]`
- events `[{ answerId: "b", userId: "u1", vote: "up", at: 1 }, { answerId: "c", userId: "u1", vote: "up", at: 1 }, { answerId: "c", userId: "u1", vote: "none", at: 2 }]` → `[{ answerId: "b", up: 1, down: 0, needsReview: false }]`
