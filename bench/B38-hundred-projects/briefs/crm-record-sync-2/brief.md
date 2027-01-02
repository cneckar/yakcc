# Contact sync plumbing: mapping, batching, echoes, pairing and retries

Implement the core logic of a service that keeps contacts consistent between a CRM and a mailing system ("the remote"). Create `src/index.ts`, exporting the functions below. Use only the TypeScript/JavaScript standard library. All functions are pure: they must not modify their arguments, and they read no clock or randomness.

"String order" below means ordinary comparison with `<` (by UTF-16 code units), not locale-aware comparison.

## 1. Field mapping

```
CrmContact    = { firstName: string, lastName: string, email: string, phone: string | null, subscribed: boolean }
RemoteContact = { fullName: string, emailAddress: string, phoneNumber?: string, status: "active" | "unsubscribed" }

toRemote(contact: CrmContact): RemoteContact
fromRemote(contact: RemoteContact): CrmContact
```

Rules for both directions:
- **Names:** leading and trailing whitespace is removed and every internal run of whitespace becomes one space.
- **Email:** trimmed and lowercased. After trimming it must contain exactly one `@`, with at least one character on each side, and no whitespace. Otherwise throw a `RangeError`.
- **Phone:** remove all whitespace, `-`, `.`, `(` and `)`. The result is valid if it is 7 to 15 digits, optionally preceded by a single `+`. A valid phone is output in this cleaned form.

`toRemote`: `fullName` is the cleaned first and last names joined by one space, leaving out an empty one (so it may be `""`). If the phone is `null` or invalid, the result has **no** `phoneNumber` key at all. `subscribed: true` maps to `"active"`, `false` to `"unsubscribed"`.

`fromRemote`: clean `fullName`; the first word is `firstName` and everything after it is `lastName` (`""` if there is none; both `""` for an empty name). A missing or invalid phone becomes `phone: null`. `subscribed` is `true` only for `"active"`.

Examples:
- `toRemote({firstName:" Ada ", lastName:"King  Lovelace", email:" Ada@Example.COM ", phone:"+44 (20) 7946-0958", subscribed:true})` → `{fullName:"Ada King Lovelace", emailAddress:"ada@example.com", phoneNumber:"+442079460958", status:"active"}`
- `toRemote({firstName:"", lastName:"Cher", email:"c@x.io", phone:"123", subscribed:false})` → `{fullName:"Cher", emailAddress:"c@x.io", status:"unsubscribed"}`
- `fromRemote({fullName:"  Grace  Brewster Hopper ", emailAddress:"G@navy.mil", phoneNumber:"555.010.9999", status:"active"})` → `{firstName:"Grace", lastName:"Brewster Hopper", email:"g@navy.mil", phone:"5550109999", subscribed:true}`
- `fromRemote({fullName:"Prince", emailAddress:"p@x.io", status:"unsubscribed"})` → `{firstName:"Prince", lastName:"", email:"p@x.io", phone:null, subscribed:false}`

## 2. Coalescing a change log

```
Change = { id: string, seq: number, op: "create" | "update" | "delete", fields: Record<string, string | null> }
coalesceChanges(changes: Change[]): Change[]
```

Reduce a log to at most one net change per record `id`. The input may be in any order; each record's changes are applied in ascending `seq`. Two entries with the same `id` and `seq` are a redelivery: only the one appearing first in the input counts.

Start each record with its first change, then combine the net change so far with each following change:

| so far | next | result |
|---|---|---|
| create | create or update | create, fields merged |
| create | delete | nothing |
| update | create or update | update, fields merged |
| update | delete | delete |
| delete | create | update, with only the new create's fields |
| delete | update or delete | delete (the next change is ignored) |
| nothing | create | create, with only the new create's fields |
| nothing | update or delete | nothing |

"Merged" means later values (including `null`) overwrite earlier ones and other keys are kept. A `delete` result always has `fields: {}`. Records whose net result is "nothing" are omitted. Each output change's `seq` is the highest `seq` seen for that record, even if that change was ignored. Output is sorted by `seq` ascending, then `id` in string order.

Examples:
- `coalesceChanges([{id:"a",seq:2,op:"update",fields:{city:"Oslo"}}, {id:"a",seq:1,op:"create",fields:{name:"Ann",city:"Rome"}}])` → `[{id:"a",seq:2,op:"create",fields:{name:"Ann",city:"Oslo"}}]`
- `coalesceChanges([{id:"b",seq:1,op:"create",fields:{}}, {id:"c",seq:2,op:"update",fields:{x:"1"}}, {id:"b",seq:3,op:"delete",fields:{}}, {id:"c",seq:4,op:"delete",fields:{}}])` → `[{id:"c",seq:4,op:"delete",fields:{}}]`

## 3. Incremental batching

```
Cursor = { updatedAt: number, id: string }
nextBatch(records: Cursor[], cursor: Cursor | null, limit: number, upperBound: number)
  : { batch: Cursor[], cursor: Cursor | null, hasMore: boolean }
```

Records are ordered by `updatedAt`, then by `id` in string order. A record is eligible if it comes strictly after `cursor` in that order (every record does when `cursor` is `null`) and its `updatedAt` is less than or equal to `upperBound`. `batch` is the first `limit` eligible records in order. The returned `cursor` is `{updatedAt, id}` of the last record in the batch, or the input cursor if the batch is empty. `hasMore` is `true` only if eligible records remain beyond the batch. Throw a `RangeError` unless `limit` is a positive integer.

Examples (`R = [{id:"b",updatedAt:10},{id:"a",updatedAt:10},{id:"c",updatedAt:20}]`):
- `nextBatch(R, null, 1, 100)` → `{batch:[{id:"a",updatedAt:10}], cursor:{updatedAt:10,id:"a"}, hasMore:true}`
- `nextBatch(R, {updatedAt:10,id:"a"}, 5, 15)` → `{batch:[{id:"b",updatedAt:10}], cursor:{updatedAt:10,id:"b"}, hasMore:false}`

## 4. Echo suppression

When we write to a system, it later reports that write back as a change. Those echoes must be dropped.

```
Incoming = { id: string, fields: Record<string, string | null> }
Pending  = { id: string, fields: Record<string, string | null>, writtenAt: number }
filterEchoes(incoming: Incoming[], pending: Pending[], now: number, ttlMs: number)
  : { changes: Incoming[], pending: Pending[] }
```

A pending write is expired if `now - writtenAt > ttlMs`; expired ones never match and are not returned. Incoming changes are processed in order. A change is an echo of a pending write if the ids are equal, the change has at least one field, and every field of the change is present in the write's fields with an identical value (the write may have extra fields). An echo is dropped and uses up that one pending write. If several writes match, use the one with the smallest `writtenAt` (on a tie, the one earlier in `pending`). Any other change is kept whole and unaltered. Return the kept changes and the unused, unexpired writes, both in their original order.

Examples:
- `filterEchoes([{id:"1",fields:{a:"x"}}, {id:"1",fields:{a:"x"}}], [{id:"1",fields:{a:"x",b:"y"},writtenAt:100}], 150, 1000)` → `{changes:[{id:"1",fields:{a:"x"}}], pending:[]}`
- `filterEchoes([{id:"1",fields:{a:"z"}}], [{id:"1",fields:{a:"x"},writtenAt:100}, {id:"2",fields:{a:"z"},writtenAt:0}], 150, 100)` → `{changes:[{id:"1",fields:{a:"z"}}], pending:[{id:"1",fields:{a:"x"},writtenAt:100}]}`

## 5. Pairing records

```
pairRecords(
  crm: { id: string, email: string | null, remoteId: string | null }[],
  remote: { id: string, email: string | null }[]
): { pairs: { crmId: string, remoteId: string, via: "link" | "email" }[],
     unmatchedCrm: string[], unmatchedRemote: string[], ambiguous: string[] }
```

Ids are unique within each list. Each record is paired at most once.

1. **Links first.** A CRM record whose `remoteId` is the id of a remote record is paired with it (`via: "link"`), whatever the emails are. If several CRM records name the same remote record, the first in input order gets it. The others, and records whose `remoteId` names no remote record, continue to step 2 as unlinked.
2. **Then email**, among the records still unpaired. Emails are compared after trimming and lowercasing; `null` or blank emails never match. If an email belongs to exactly one unpaired CRM record and exactly one unpaired remote record, pair them (`via: "email"`). If it appears on both sides but more than once on either, pair none of them: add the normalised email to `ambiguous`, and list those records in neither unmatched list.

All other unpaired records (including duplicates of an email that exists on only one side) are unmatched. `pairs` is in CRM input order, the unmatched lists hold ids in their input order, and `ambiguous` lists each email once, in string order.

Examples:
- `pairRecords([{id:"c1",email:"A@x.io ",remoteId:null},{id:"c2",email:null,remoteId:"r2"}], [{id:"r1",email:"a@x.io"},{id:"r2",email:"z@x.io"},{id:"r3",email:null}])` → `{pairs:[{crmId:"c1",remoteId:"r1",via:"email"},{crmId:"c2",remoteId:"r2",via:"link"}], unmatchedCrm:[], unmatchedRemote:["r3"], ambiguous:[]}`
- `pairRecords([{id:"c1",email:"d@x.io",remoteId:null},{id:"c2",email:"d@x.io",remoteId:"gone"}], [{id:"r1",email:"D@x.io"}])` → `{pairs:[], unmatchedCrm:[], unmatchedRemote:[], ambiguous:["d@x.io"]}`

## 6. Retry planning

```
planRetry(
  failure: { status: number, retryAfterSeconds?: number },
  attempt: number,
  config: { baseMs: number, maxMs: number, maxAttempts: number },
  jitter: number
): { action: "retry", delayMs: number } | { action: "refetch" } | { action: "fail", reason: "permanent" | "exhausted" }
```

`attempt` is the number of the attempt that just failed, starting at 1. Throw a `RangeError` if it is not an integer of at least 1, or if `jitter` is outside `0 <= jitter < 1`.

Apply in this order:
1. Retryable statuses are `0` (network error), `408`, `409`, `412`, `429` and `500`–`599` except `501`. Any other status → fail, `"permanent"`.
2. If `attempt >= maxAttempts` → fail, `"exhausted"`.
3. Status `409` or `412` (version conflict) → `refetch`.
4. Otherwise retry. Let `d = min(maxMs, baseMs × 2^(attempt−1))`; the delay is `floor(d/2 + jitter × d/2)`. For status `429` or `503` only, if `retryAfterSeconds` is given, the delay is the larger of that computed value and `retryAfterSeconds × 1000` (which may exceed `maxMs`).

Examples (`C = {baseMs:1000, maxMs:5000, maxAttempts:6}`):
- `planRetry({status:500}, 3, C, 0.5)` → `{action:"retry", delayMs:3000}`
- `planRetry({status:429, retryAfterSeconds:30}, 1, C, 0)` → `{action:"retry", delayMs:30000}`
- `planRetry({status:412}, 1, C, 0)` → `{action:"refetch"}`
- `planRetry({status:404}, 1, C, 0)` → `{action:"fail", reason:"permanent"}`
