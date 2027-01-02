# Core logic for a team-chat knowledge base Q&A bot

Create `src/index.ts` (you may add other files under `src/`) and export the six functions below from `src/index.ts`. Use only the TypeScript/JavaScript standard library. Everything is pure logic: no network, files, clock or randomness. No function may modify its arguments. "Length" and "characters" always mean JavaScript string length.

## Shared shapes

```
Doc    { id: string; title: string; text: string; allowedGroups: string[] }
Chunk  { docId: string; title: string; index: number; text: string; allowedGroups: string[] }
Result { chunk: Chunk; score: number }
```

## 1. `parseMessage(event, botId)`

`event` is `{ text: string; channelType: "dm" | "channel"; senderIsBot: boolean }`, `botId` is a string. Returns `{ kind: "ignore" }`, `{ kind: "help" }` or `{ kind: "question", question: string }`, with no other properties.

- Messages sent by bots are ignored.
- A mention of the bot is the exact text `<@BOTID>`, with `BOTID` replaced by `botId`. In a `channel`, a message without such a mention (anywhere in the text) is ignored. In a `dm`, no mention is needed.
- Replace every mention of the bot with a space, then collapse every run of whitespace (including newlines) to one space and trim. Mentions of other users stay as they are.
- If nothing is left, or what is left equals `help` ignoring case, the result is `help`. Otherwise it is a `question` with that cleaned text.

Examples (`botId` = `"U1"`):

- `{ text: "<@U1>  what is\nthe VPN? ", channelType: "channel", senderIsBot: false }` → `{ kind: "question", question: "what is the VPN?" }`
- `{ text: "what is the VPN?", channelType: "channel", senderIsBot: false }` → `{ kind: "ignore" }`
- `{ text: "HELP", channelType: "dm", senderIsBot: false }` → `{ kind: "help" }`

## 2. `chunkDocument(doc, maxChars)`

Returns `Chunk[]`. Throws `RangeError` if `maxChars` is not a positive integer.

1. Turn every `\r\n` into `\n`.
2. Split the text into paragraphs. Paragraphs are separated by one or more blank lines (lines that are empty or contain only whitespace). Trim each paragraph and drop empty ones. Single newlines inside a paragraph are kept.
3. A paragraph longer than `maxChars` is broken into pieces: split it into words on whitespace and fill each piece greedily with as many words as fit, joined by single spaces. A word that is itself longer than `maxChars` first ends the current piece, then is cut into consecutive slices of `maxChars` characters; its last (possibly shorter) slice starts a new piece that following words may join.
4. Treating short paragraphs and pieces alike, in order, pack them greedily into chunks: add the next one to the current chunk, separated by `"\n\n"`, if the result is at most `maxChars` long; otherwise start a new chunk.

Each chunk has `docId` = `doc.id`, the document's `title` and `allowedGroups`, and `index` counting from 0. A text with no paragraphs gives `[]`.

Examples (for a doc with `id: "d"`, `title: "T"`, `allowedGroups: []`):

- text `"aaa\n\nbbb\n\ncccccc"`, `maxChars` 8 → `[{docId:"d", title:"T", index:0, text:"aaa\n\nbbb", allowedGroups:[]}, {docId:"d", title:"T", index:1, text:"cccccc", allowedGroups:[]}]`
- text `"one two three"`, `maxChars` 7 → chunks with texts `"one two"` (index 0) and `"three"` (index 1)
- text `"abcdefghij kl"`, `maxChars` 4 → chunk texts `"abcd"`, `"efgh"`, `"ij"`, `"kl"` (`"ij kl"` would be too long)

## 3. `searchChunks(chunks, query, userGroups, limit)`

`chunks` is `Chunk[]`, `query` is a string, `userGroups` is `string[]`. Returns `Result[]`. Throws `RangeError` if `limit` is not a non-negative integer.

- **Access:** a chunk is visible if its `allowedGroups` is empty, or shares at least one group with `userGroups`. Invisible chunks are never returned.
- **Words:** lowercase the string; words are the maximal runs of `a`–`z` and `0`–`9`. Every other character separates words.
- **Query terms:** the distinct words of the query, excluding these stop words: `a an and are do does how i in is of on or the to what`.
- **Score:** for each query term, add the number of times it occurs as a whole word in the chunk's `text`, counting at most 3, and add a further 5 if it occurs as a word in the chunk's `title` (once per term, however often it appears there). The chunk's score is the total.
- Return only chunks with a score above 0, highest score first. Ties are ordered by `docId` ascending (plain `<` string comparison), then by `index` ascending. Return at most `limit` results. Each `chunk` is the input chunk.

Examples, with `A = {docId:"a", title:"VPN Guide", index:0, text:"Connect to the vpn. VPN needs a token.", allowedGroups:[]}` and `B = {docId:"b", title:"Payroll", index:0, text:"Token token token token", allowedGroups:["hr"]}`:

- `searchChunks([B, A], "What is the VPN token?", ["hr"], 5)` → `[{chunk:A, score:8}, {chunk:B, score:3}]`
- `searchChunks([B, A], "token", [], 5)` → `[{chunk:A, score:1}]`

## 4. `buildPrompt(question, chunks, maxChars)`

`chunks` is a `Chunk[]` in priority order. Returns `{ prompt: string; sources: Chunk[] }`.

The prompt is these three parts joined by `"\n\n"`:

1. The line `Answer using only the sources below. Cite them like [1]. If they do not contain the answer, say you don't know.`
2. The source blocks, joined by `"\n\n"`. Each block is `[n] TITLE\nTEXT` (the chunk's title and text), numbered from 1 in the order included. If no chunk is included, this part is `(no sources found)`.
3. `Question: ` followed by the question.

The whole prompt must be at most `maxChars` long. Consider the chunks in order and include each one if the prompt containing it and all previously included chunks still fits; otherwise skip it and go on to the next. `sources` lists the included chunks in number order. If no chunk is included and the `(no sources found)` prompt is longer than `maxChars`, throw `RangeError`.

Below, `H` stands for the instruction line of part 1.

Examples:

- `buildPrompt("Q?", [c], 1000)`, where `c` has title `"T"` and text `"body"` → `{ prompt: H + "\n\n[1] T\nbody\n\nQuestion: Q?", sources: [c] }`
- `buildPrompt("Q?", [], 1000)` → `{ prompt: H + "\n\n(no sources found)\n\nQuestion: Q?", sources: [] }`

## 5. `formatReply(answer, sources)`

Turns the language model's answer (a string) into the chat reply (a string). `sources` is the `Chunk[]` that was numbered in the prompt, so `[1]` refers to `sources[0]`.

- A citation is `[` followed by one or more digits and `]`. It is valid if its number is between 1 and `sources.length`. Other bracketed text is left alone.
- Remove each invalid citation together with any spaces or tabs directly before it.
- Renumber valid citations by document (`docId`), in order of first appearance in the answer: the first document cited becomes 1, the next new one 2, and so on. Chunks of the same document share a number.
- After renumbering, a run of identical citations with nothing between them (such as `[1][1]`) becomes a single one. Citations separated by anything, even a space, are both kept.
- Trim the result. If there was at least one valid citation, append `"\n\nSources:\n"` and one line `n. TITLE` per cited document, in number order, joined by `"\n"`.

Examples, with `sources` = chunks of documents `a` (title `Alpha`), `b` (title `Beta`), `a` (title `Alpha`):

- `formatReply("Use it [2]. Then [1][3] [7].", sources)` → `"Use it [1]. Then [2].\n\nSources:\n1. Beta\n2. Alpha"`
- `formatReply("  I don't know [4]. ", sources)` → `"I don't know."`

## 6. `checkRateLimit(timestamps, now, limit, windowMs)`

Per-user sliding-window limit. `timestamps` (`number[]`, in any order, none later than `now`) are the times of the user's earlier accepted requests, in milliseconds. Returns `{ allowed: boolean; timestamps: number[]; retryAfterMs: number }`. Throws `RangeError` if `limit` or `windowMs` is not a positive integer.

- An earlier request still counts if `now - t < windowMs`; others are dropped.
- If fewer than `limit` still count, the request is allowed: the returned `timestamps` are those that count plus `now`, and `retryAfterMs` is 0.
- Otherwise it is rejected: the returned `timestamps` are only those that count (`now` is not added), and `retryAfterMs` is the smallest wait after which a new request would be allowed. More than `limit` may count (for example after the limit was lowered).
- Returned `timestamps` are in ascending order.

Examples:

- `checkRateLimit([500, 0], 1000, 3, 1000)` → `{ allowed: true, timestamps: [500, 1000], retryAfterMs: 0 }`
- `checkRateLimit([900, 500], 1000, 2, 1000)` → `{ allowed: false, timestamps: [500, 900], retryAfterMs: 500 }`
