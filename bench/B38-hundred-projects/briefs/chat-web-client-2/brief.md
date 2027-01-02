# Web chat client core: composing, sending and summarising messages

Implement the logic below in TypeScript. Create `src/index.ts` and export every entry point from it (you may add other files under `src/`). Use only the standard library. All functions are pure: they never modify their arguments and never read a clock or use randomness.

"Whitespace" means what the regular expression `\s` matches. A "name character" is an ASCII letter, digit or underscore. A position is "at a boundary" if it is the start of the string, or the character just before it is whitespace or `(`.

## 1. Splitting message text

`tokenizeMessage(text: string, usernames: string[]): Segment[]`

```ts
type Segment =
  | { type: "text"; text: string }
  | { type: "link"; url: string }
  | { type: "mention"; username: string };
```

Splits a message into segments, in order.

- **Link:** starts with `http://` or `https://` (lowercase only) at a boundary, and runs up to the next whitespace or the end. Then any trailing characters among `. , ! ? ; : )` are removed from it, repeatedly (even a `)` that has a matching `(` inside the URL). The removed characters are ordinary text. If nothing is left after `://`, it is not a link.
- **Mention:** an `@` at a boundary, followed by the longest run of name characters. It is a mention only if that whole run equals one of `usernames`, ignoring case. `username` is the spelling from `usernames`, without `@`.
- Everything else is text. Adjacent text is a single segment and there are no empty text segments. An empty string gives `[]`.

Examples:

- `tokenizeMessage("hi @Ana, see https://x.io/a.", ["ana"])` → `[{type:"text",text:"hi "},{type:"mention",username:"ana"},{type:"text",text:", see "},{type:"link",url:"https://x.io/a"},{type:"text",text:"."}]`
- `tokenizeMessage("mail bob@ana.com", ["ana"])` → `[{type:"text",text:"mail bob@ana.com"}]`

## 2. Finding the mention being typed

`findMentionQuery(text: string, cursor: number): { start: number; query: string } | null`

`cursor` is an index into `text` (0 to `text.length`); anything else, including a non-integer, throws `RangeError`. Take the longest run of name characters ending just before the cursor. If the character before that run is an `@` at a boundary, return the index of the `@` as `start` and the run as `query` (which may be empty). Otherwise return `null`. Text after the cursor is ignored.

Examples:

- `findMentionQuery("hey @an", 7)` → `{ start: 4, query: "an" }`
- `findMentionQuery("a@b", 3)` → `null`

## 3. Suggesting members

`suggestMentions(members: Member[], query: string, limit: number): Member[]`, where `type Member = { username: string; displayName: string }`.

A member matches if the username starts with `query`, or else if any whitespace-separated word of the display name starts with `query`. Matching ignores case. All username matches come before display-name-only matches. Within each of those two groups, order by lowercased username using plain code-unit comparison (not locale collation). An empty query matches everyone by username. Return at most `limit` members; `limit` must be a non-negative integer, otherwise throw `RangeError`.

Examples, with `m = [{username:"zed",displayName:"Sam Fox"},{username:"sara",displayName:"Sara Li"},{username:"bob",displayName:"Bob Stone"}]`:

- `suggestMentions(m, "s", 5)` → the members `sara`, `bob`, `zed`
- `suggestMentions(m, "FO", 5)` → the member `zed`

## 4. The outbox

`applyOutboxEvent(outbox: OutboxItem[], event: OutboxEvent): OutboxItem[]`

```ts
type OutboxItem = {
  clientId: string;
  text: string;
  status: "sending" | "queued" | "failed";
  attempts: number;
  retryAt: number | null; // milliseconds
};
type OutboxEvent =
  | { type: "send"; clientId: string; text: string }
  | { type: "ack"; clientId: string }
  | { type: "fail"; clientId: string; now: number }
  | { type: "retry"; clientId: string }
  | { type: "tick"; now: number };
```

Returns the new outbox. Items keep their relative order. An event that does not apply returns a list with the same contents.

- `send`: appends an item with the given id and text, `status: "sending"`, `attempts: 1`, `retryAt: null`. Ignored if the `clientId` is already present.
- `ack`: removes the item, whatever its status.
- `fail`: applies only to a `sending` item. If `attempts` is less than 5, it becomes `queued` with `retryAt = now + delay`, where the delay after attempts 1, 2, 3, 4 is 1000, 2000, 4000, 5000 ms. Otherwise it becomes `failed` with `retryAt: null`.
- `tick`: every `queued` item with `retryAt <= now` becomes `sending`, with `attempts` increased by 1 and `retryAt: null`.
- `retry`: applies only to a `failed` item, which becomes `sending` with `attempts: 1` and `retryAt: null`.

Examples:

- `applyOutboxEvent([], {type:"send",clientId:"a",text:"yo"})` → `[{clientId:"a",text:"yo",status:"sending",attempts:1,retryAt:null}]`
- `applyOutboxEvent(thatResult, {type:"fail",clientId:"a",now:500})` → `[{clientId:"a",text:"yo",status:"queued",attempts:1,retryAt:1500}]`

## 5. Checking selected attachments

`validateAttachments(files: FileInfo[], existing: FileInfo[], rules: Rules): { accepted: FileInfo[]; rejected: { name: string; reason: Reason }[] }`

```ts
type FileInfo = { name: string; size: number; type: string }; // type is a MIME type
type Rules = { maxFiles: number; maxFileBytes: number; maxTotalBytes: number; allowedTypes: string[] };
type Reason = "empty" | "type" | "too-large" | "duplicate" | "too-many" | "total-too-large";
```

`existing` holds files already attached. Check each of `files` in order. It is rejected with the first reason that applies:

1. `empty`: size is 0.
2. `type`: its type matches no entry of `allowedTypes`. An entry is an exact MIME type or a wildcard such as `image/*` (any subtype of `image`). Comparison ignores case.
3. `too-large`: size is greater than `maxFileBytes`.
4. `duplicate`: same name and size as an existing or already accepted file.
5. `too-many`: existing plus already accepted files already number `maxFiles` or more.
6. `total-too-large`: sizes of existing, already accepted and this file add up to more than `maxTotalBytes`.

Otherwise it is accepted. Rejected files count towards nothing, and later files are still checked. `accepted` holds only newly accepted files; both lists keep input order.

Examples, with `r = {maxFiles:2, maxFileBytes:100, maxTotalBytes:150, allowedTypes:["image/*"]}` and `p = {name:"p.png",size:90,type:"image/png"}`:

- `validateAttachments([p], [], r)` → `{ accepted: [p], rejected: [] }`
- `validateAttachments([{name:"d.pdf",size:10,type:"application/pdf"}], [], r)` → `{ accepted: [], rejected: [{name:"d.pdf",reason:"type"}] }`

## 6. Summarising reactions

`summarizeReactions(events: ReactionEvent[], currentUserId: string): { emoji: string; count: number; mine: boolean }[]`, where `type ReactionEvent = { userId: string; emoji: string; action: "add" | "remove" }`.

Replays the events on one message in order. A user can hold each emoji at most once: adding it again, or removing one they do not hold, does nothing. `count` is the number of users holding the emoji and `mine` says whether the current user is one. Emojis nobody holds are left out. Sort by `count`, highest first. Ties are ordered by when the emoji last went from no holders to one holder, earliest first.

Examples:

- `summarizeReactions([{userId:"u1",emoji:"👍",action:"add"},{userId:"u2",emoji:"🎉",action:"add"},{userId:"u2",emoji:"👍",action:"add"}], "u2")` → `[{emoji:"👍",count:2,mine:true},{emoji:"🎉",count:1,mine:true}]`
- `summarizeReactions([{userId:"u1",emoji:"👍",action:"add"},{userId:"u1",emoji:"👍",action:"remove"}], "u1")` → `[]`

## 7. Conversation list preview

`conversationPreview(message: LastMessage | null, currentUserId: string, maxLength: number): string`

```ts
type LastMessage = {
  senderId: string;
  senderName: string;
  text: string;
  attachments: { type: string }[];
  deleted?: boolean;
};
```

`maxLength` must be an integer of at least 1, otherwise throw `RangeError`. For `null` the preview is `No messages yet`. Otherwise it is the prefix followed by the body:

- The prefix is `You: ` if the current user sent it, else the first word of the trimmed `senderName` followed by `: ` (names are never blank).
- The body is `Message deleted` if `deleted` is true. Otherwise it is the text with each run of whitespace replaced by one space, then trimmed. If that is empty: one attachment whose type starts with `image/` gives `📷 Photo`; one other attachment gives `📎 File`; several give `📎 N attachments` (N is the number); none gives `(empty message)`.

Finally, length is counted in Unicode code points (so `📷` counts as 1). If the whole preview (including `No messages yet`) is longer than `maxLength`, keep its first `maxLength - 1` code points, remove any trailing whitespace from them, and append `…`.

Examples:

- `conversationPreview({senderId:"u2",senderName:"Ana Diaz",text:"see you\n soon",attachments:[]}, "u1", 40)` → `"Ana: see you soon"`
- `conversationPreview(null, "u1", 6)` → `"No me…"`
