# Chat client core: messages, unread counts, typing and attachments

Implement the core logic of a web chat client in TypeScript, in the single file `src/index.ts`. Use only the standard library. Everything is pure: no UI, network, storage, clock or randomness. No function may modify its arguments.

All times are integers in milliseconds since the Unix epoch. "Code unit order" means the order given by comparing strings with `<` (not locale-aware).

## Shared types

Export these types:

```ts
type Attachment = { name: string; size: number; mimeType: string };
type Message = {
  id: string;
  clientId?: string;
  senderId: string;
  text: string;
  sentAt: number;
  status: "pending" | "sent" | "failed";
  attachments?: Attachment[];
};
```

In the examples, fields that do not matter are left out.

## 1. Merging messages

`mergeMessages(existing: Message[], incoming: Message[]): Message[]`

Combines the messages already held with newly arrived ones (server echoes of optimistic sends, redeliveries, history).

- Two messages are the same message if they have equal `id`, or if both have a `clientId` and those are equal.
- Incoming messages are applied one at a time, in order. One that matches a held message (including one added earlier from the same `incoming` array) replaces it completely, with no field-by-field merging. The exception: if the held message is `"sent"` and the incoming one is not, the held one is kept unchanged.
- One that matches nothing is added.
- `existing` contains no duplicates, and an incoming message never matches more than one held message.
- The result is sorted by `sentAt` ascending, ties by `id` in code unit order. This applies to all statuses, and also when `incoming` is empty.

Examples:
- existing `[{id:"tmp1", clientId:"c1", sentAt:100, status:"pending"}]`, incoming `[{id:"m1", clientId:"c1", sentAt:105, status:"sent"}]` → `[{id:"m1", clientId:"c1", sentAt:105, status:"sent"}]`
- existing `[{id:"b", sentAt:200, status:"sent"}]`, incoming `[{id:"a", sentAt:200, status:"sent"}, {id:"b", sentAt:200, status:"failed"}]` → `[{id:"a", sentAt:200, status:"sent"}, {id:"b", sentAt:200, status:"sent"}]`

## 2. Unread count

`unreadInfo(messages: Message[], currentUserId: string, lastReadAt: number | null): { count: number; firstUnreadId: string | null }`

A message is unread if its sender is not the current user, its status is `"sent"`, and its `sentAt` is strictly greater than `lastReadAt`. A `lastReadAt` of `null` means nothing has been read. `firstUnreadId` is the id of the earliest unread message (smallest `sentAt`, ties by `id` in code unit order), or `null` if there are none. The input may be in any order.

Examples, with messages `[{id:"y", senderId:"bo", sentAt:300}, {id:"x", senderId:"bo", sentAt:200}, {id:"z", senderId:"me", sentAt:400}]`, all `"sent"`, and current user `"me"`:
- `lastReadAt = 200` → `{count:1, firstUnreadId:"y"}`
- `lastReadAt = null` → `{count:2, firstUnreadId:"x"}`

## 3. Unread badge

`formatBadge(count: number): string`

Returns `""` for 0, the number as a string for 1 to 99, and `"99+"` above 99. Throws `RangeError` if `count` is negative or not an integer.

Examples: `formatBadge(7)` → `"7"`; `formatBadge(100)` → `"99+"`.

## 4. Typing indicator

`typingLabel(events: { userId: string; isTyping: boolean; at: number }[], now: number, currentUserId: string, names: Record<string, string>): string`

- Only each user's latest event (greatest `at`; on equal `at`, the one later in the array) counts.
- A user is typing if that event has `isTyping: true` and `now - at < 5000`.
- The current user is never shown.
- A user's display name is `names[userId]`, or `"Someone"` if there is no entry.
- Typing users are listed by display name in code unit order.

The result is `""` for nobody, `"A is typing…"`, `"A and B are typing…"`, `"A, B and C are typing…"`, or `"Several people are typing…"` for four or more. `…` is the single character U+2026.

Examples, with names `{u1:"Ann", u2:"Bo"}` and current user `"me"`:
- events `[{userId:"u2", isTyping:true, at:9000}, {userId:"u1", isTyping:true, at:8000}]`, now `10000` → `"Ann and Bo are typing…"`
- events `[{userId:"u1", isTyping:true, at:1000}]`, now `6000` → `""`

## 5. Message grouping

`groupMessages(messages: Message[], utcOffsetMinutes: number): { day: string; senderId: string; messageIds: string[] }[]`

Splits a conversation, already sorted oldest first, into consecutive visual groups. A message starts a new group if it is the first, if its sender differs from the previous message's, if its local day differs from the previous message's, or if it was sent more than 5 minutes after the previous message (exactly 5 minutes stays in the group). The gap is measured from the immediately previous message, not the first of the group.

The local day is the calendar date, formatted `YYYY-MM-DD`, at `sentAt` shifted by `utcOffsetMinutes` (positive means ahead of UTC). It does not depend on the machine's time zone.

Examples:
- `[{id:"1", senderId:"a", sentAt:0}, {id:"2", senderId:"a", sentAt:60000}]`, offset `0` → `[{day:"1970-01-01", senderId:"a", messageIds:["1","2"]}]`
- the same messages, offset `-1` → `[{day:"1969-12-31", senderId:"a", messageIds:["1"]}, {day:"1970-01-01", senderId:"a", messageIds:["2"]}]`

## 6. File sizes

`formatFileSize(bytes: number): string`

Below 1024 the result is `"<n> B"`. Otherwise use `KB`, `MB` or `GB` (factors of 1024), taking the largest unit in which the value is at least 1. Round to one decimal place, halves up, and omit a trailing `.0`. If rounding gives 1024 in `KB` or `MB`, use the next unit instead. `GB` is the largest unit. Throws `RangeError` if `bytes` is negative or not an integer.

Examples: `formatFileSize(512)` → `"512 B"`; `formatFileSize(1536)` → `"1.5 KB"`.

## 7. Attachment validation

`validateAttachments(files: Attachment[], limits: { maxFiles: number; maxSizeBytes: number; allowedTypes: string[] }): { accepted: Attachment[]; rejected: { name: string; reason: "type" | "empty" | "size" | "count" }[] }`

Files are examined in order. Each is rejected with the first reason that applies, otherwise accepted:

1. `"type"`: its `mimeType` matches no entry of `allowedTypes`. An entry is either an exact type (`"application/pdf"`) or a whole family (`"image/*"`, matching any type that starts with `image/`). Matching ignores letter case. An empty list allows nothing.
2. `"empty"`: its size is 0.
3. `"size"`: its size is greater than `maxSizeBytes`.
4. `"count"`: `maxFiles` files have already been accepted. Rejected files do not use up a place.

Both result lists keep input order.

Examples, with limits `{maxFiles:1, maxSizeBytes:1000, allowedTypes:["image/*"]}`:
- `[{name:"a.png", size:1000, mimeType:"image/png"}, {name:"b.png", size:5, mimeType:"image/png"}]` → `{accepted:[{name:"a.png", size:1000, mimeType:"image/png"}], rejected:[{name:"b.png", reason:"count"}]}`
- `[{name:"c.txt", size:0, mimeType:"text/plain"}]` → `{accepted:[], rejected:[{name:"c.txt", reason:"type"}]}`

## 8. Conversation list

`summarizeConversations(conversations: { id: string; title: string; pinned: boolean; messages: Message[] }[]): { id: string; preview: string; lastActivityAt: number | null }[]`

Returns one summary per conversation, in display order.

- The last message is the one with the greatest `sentAt` (ties: greatest `id` in code unit order), whatever its status. Messages may be in any order. `lastActivityAt` is its `sentAt`, or `null` if there are no messages.
- The preview is the last message's `text` with every run of whitespace (including newlines) turned into one space and the ends trimmed. If that is empty and the message has one attachment, the preview is `"📎 <name>"`; if it has several, `"📎 <n> attachments"`. Otherwise, and when there are no messages, it is `""`.
- A preview longer than 40 characters is cut to its first 39 characters followed by `…` (U+2026). This applies to attachment previews too. Characters are counted as Unicode code points, so an emoji such as 📎 or 😀 counts as one and is never split.
- Order: pinned conversations first; within pinned and within unpinned, newest `lastActivityAt` first, with conversations without messages last; remaining ties by `title`, then `id`, both in code unit order.

Examples:
- `[{id:"1", title:"A", pinned:false, messages:[{id:"m", text:" hi\n there ", sentAt:50}]}, {id:"2", title:"B", pinned:true, messages:[]}]` → `[{id:"2", preview:"", lastActivityAt:null}, {id:"1", preview:"hi there", lastActivityAt:50}]`
- `[{id:"3", title:"C", pinned:false, messages:[{id:"n", text:"", sentAt:10, attachments:[{name:"cat.jpg"}]}]}]` → `[{id:"3", preview:"📎 cat.jpg", lastActivityAt:10}]`
