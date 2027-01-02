# Contact sync core: CRM ↔ second system

Implement the pure logic that keeps contacts consistent between a CRM (`crm`) and a second system (`other`), in TypeScript.

Create `src/index.ts` and export the six functions below from it (you may add other files under `src/`). Use only the standard library. No I/O, clock or randomness. No function may modify its arguments. The code must run under Node's built-in TypeScript type stripping (no `enum`, `namespace` or constructor parameter properties; relative imports include the `.ts` extension).

## Shared types

```ts
type FieldName = "email" | "firstName" | "lastName" | "phone" | "company";
type Fields = Record<FieldName, string | null>;   // all five keys always present
```

"Field order" means: `email, firstName, lastName, phone, company`. Returned objects have exactly the properties described (no extra keys, no keys set to `undefined`).

## 1. `normalizeContact(raw: Partial<Record<FieldName, string | null>>): Fields`

Returns all five fields. Properties other than the five are dropped.

- A missing, `null`, empty or whitespace-only value becomes `null`.
- Every value is trimmed.
- `firstName`, `lastName`, `company`: each internal run of whitespace becomes one space. Case is unchanged.
- `email`: lowercased. It becomes `null` unless it contains exactly one `@`, has at least one character on each side of it, and contains no whitespace (after trimming). No other validation.
- `phone`: remove every character that is not a digit `0-9`; if the trimmed input started with `+`, put `+` in front. If there are no digits, the result is `null`.

Examples:

```
normalizeContact({ email: "  Ann@Example.COM ", firstName: " Ann   Marie ", phone: "+1 (555) 010-2000" })
→ { email: "ann@example.com", firstName: "Ann Marie", lastName: null, phone: "+15550102000", company: null }

normalizeContact({ email: "a@@b.com", lastName: "   ", phone: "n/a", company: "Acme\t Inc" })
→ { email: null, firstName: null, lastName: null, phone: null, company: "Acme Inc" }
```

## 2. `selectChanges(records, cursor, limit)`

Picks the next page of an incremental sync.

- `records: { id: string; updatedAt: number }[]`, in any order, ids unique.
- `cursor: { updatedAt: number; id: string } | null`
- `limit: number`. If it is not a positive integer, throw a `RangeError`.
- Returns `{ batch, nextCursor, hasMore }`.

Records are ordered by `updatedAt` ascending, then by `id` ascending using plain string comparison (`<`, not locale-aware). Only records strictly after the cursor in this order are eligible (all are, if the cursor is `null`). `batch` holds the first `limit` eligible records (the record objects, including any other properties they have). `nextCursor` is `{ updatedAt, id }` of the last record in `batch`; if `batch` is empty it equals the given cursor (possibly `null`). `hasMore` is `true` only if eligible records remain beyond `batch`.

Examples:

```
selectChanges([{id:"b",updatedAt:5},{id:"a",updatedAt:5},{id:"c",updatedAt:3}], null, 2)
→ { batch: [{id:"c",updatedAt:3},{id:"a",updatedAt:5}], nextCursor: {updatedAt:5,id:"a"}, hasMore: true }

selectChanges([{id:"a",updatedAt:5},{id:"b",updatedAt:5}], {updatedAt:5,id:"b"}, 10)
→ { batch: [], nextCursor: {updatedAt:5,id:"b"}, hasMore: false }
```

## 3. `coalesceChanges(events)`

Collapses a change feed to at most one change per record.

An event is `{ id: string; type: "create" | "update" | "delete"; seq: number; fields?: Partial<Fields> }`. Events may arrive out of order and may be redelivered: if several have the same `id` and `seq`, only the first one in the input counts.

For each `id`, combine its events in ascending `seq` order:

| so far | next | result |
|---|---|---|
| create | update or create | create, fields merged |
| create | delete | nothing: the record drops out, and any later event for this id starts afresh |
| update | update or create | update, fields merged |
| update | delete | delete |
| delete | create | update, with only the create's fields |
| delete | update or delete | delete |

"Fields merged" means that keys from the later event override earlier ones (a `null` value overrides too).

Each result is `{ id, type, seq, fields }` for create and update (`fields` is `{}` if there are none) and `{ id, type, seq }` for delete. `seq` is the highest `seq` among the events combined into it, including an update that was ignored after a delete. Results are sorted by `seq` ascending, then by `id` (plain string comparison).

Examples:

```
coalesceChanges([
  {id:"1",type:"update",seq:3,fields:{phone:"2"}},
  {id:"1",type:"create",seq:1,fields:{phone:"1",company:"A"}},
])
→ [{id:"1",type:"create",seq:3,fields:{phone:"2",company:"A"}}]

coalesceChanges([
  {id:"x",type:"create",seq:1},
  {id:"y",type:"delete",seq:2},
  {id:"x",type:"delete",seq:3},
  {id:"y",type:"update",seq:4,fields:{company:"B"}},
])
→ [{id:"y",type:"delete",seq:4}]
```

## 4. `mergeContact(base, crm, other, policy?)`

Field-level three-way merge of one contact.

- `base: Fields | null`: the values at the last successful sync, or `null` if never synced.
- `crm`, `other`: `{ fields: Fields; updatedAt: number }`
- `policy: "newest" | "crm" | "other"`, default `"newest"`.
- Returns `{ fields: Fields; conflicts: FieldName[]; toCrm: Partial<Fields>; toOther: Partial<Fields> }`.

Values are compared exactly (no normalization). For each field:

1. If both sides are equal, use that value.
2. Otherwise, if `base` is not `null`: if one side equals the base value, use the other side's value (even if it is `null`); if neither does, it is a conflict.
3. Otherwise (`base` is `null`): if one side is `null`, use the non-null one; if neither is, it is a conflict.

A conflict takes the value (which may be `null`) from the side named by `policy`. With `"newest"`, that is the side with the larger `updatedAt`, and `crm` on a tie. `conflicts` lists the conflicting fields in field order. `toCrm` holds only the fields whose merged value differs from `crm`'s, with the merged value; `toOther` likewise for `other`.

Examples (writing `F(x)` for a `Fields` object that has the values in `x` and `null` elsewhere):

```
mergeContact(F({phone:"1",company:"A"}),
  {fields:F({phone:"2",company:"A"}),updatedAt:10},
  {fields:F({phone:"3"}),updatedAt:20})
→ { fields: F({phone:"3"}), conflicts: ["phone"], toCrm: {phone:"3",company:null}, toOther: {} }

mergeContact(null,
  {fields:F({firstName:"Al"}),updatedAt:1},
  {fields:F({firstName:"Alan",company:"A"}),updatedAt:9}, "crm")
→ { fields: F({firstName:"Al",company:"A"}), conflicts: ["firstName"], toCrm: {company:"A"}, toOther: {firstName:"Al"} }
```

## 5. `matchContacts(crm, other, links)`

Decides which records on the two sides are the same contact.

- `crm`, `other`: `{ id: string; email: string | null }[]`, ids unique within each side.
- `links: { crmId: string; otherId: string }[]`: known pairs. No id appears in more than one link on the same side.
- Returns `{ pairs, unmatchedCrm, unmatchedOther, ambiguousEmails }`.

First, every link whose two records both exist becomes a pair `{ crmId, otherId, via: "link" }`. A link with a missing record is ignored, so a record on its other end is still available for email matching.

Then the remaining records are matched by email, compared after trimming and lowercasing; `null` or blank emails never match. If an email belongs to exactly one remaining record on each side, they become `{ crmId, otherId, via: "email" }`. If it occurs on both sides but more than once on either, none of those records is paired and the trimmed, lowercased email is listed in `ambiguousEmails`.

`pairs` lists link pairs in `links` order, then email pairs in `crm` input order. `unmatchedCrm` and `unmatchedOther` are the ids of all unpaired records, in input order. `ambiguousEmails` has no duplicates and is sorted by plain string comparison.

Examples:

```
matchContacts(
  [{id:"c1",email:"a@x.io"},{id:"c2",email:"B@x.io"}],
  [{id:"o1",email:"b@x.io "},{id:"o2",email:"z@x.io"}],
  [{crmId:"c1",otherId:"o2"}])
→ { pairs: [{crmId:"c1",otherId:"o2",via:"link"},{crmId:"c2",otherId:"o1",via:"email"}],
    unmatchedCrm: [], unmatchedOther: [], ambiguousEmails: [] }

matchContacts(
  [{id:"c1",email:"d@x.io"},{id:"c2",email:"D@x.io"},{id:"c3",email:null}],
  [{id:"o1",email:"d@x.io"}],
  [])
→ { pairs: [], unmatchedCrm: ["c1","c2","c3"], unmatchedOther: ["o1"], ambiguousEmails: ["d@x.io"] }
```

## 6. `planSync(crm, other, links, policy?)`

Produces the write operations that bring both systems into agreement.

- `crm`, `other`: full snapshots, `{ id: string; fields: Fields; updatedAt: number; deleted?: boolean }[]`, ids unique within each side.
- `links: { crmId: string; otherId: string; base: Fields }[]`: no id appears in more than one link on the same side.
- `policy`: as in `mergeContact`, same default.

Returns an array of operations, where `system` (`"crm"` or `"other"`) is the system to be written to:

- `{ system, type: "create", sourceId, fields }`: `sourceId` is the id of the record being copied from the opposite system; `fields` is all five fields.
- `{ system, type: "update", id, fields }`: `fields` holds only the changed fields.
- `{ system, type: "delete", id }`

A record is *gone* if it is absent from its snapshot or has `deleted: true`. For each link:

- Both gone: nothing.
- One gone, and the survivor's fields all equal `base`: delete the survivor.
- One gone, and the survivor differs from `base` in any field: the edit wins over the deletion. Create the record again in the system where it is gone, copying the survivor.
- Neither gone: merge as `mergeContact` does with the link's `base`. Emit an update for each side that has at least one field to change.

Every record that is not gone and appears in no link is created in the opposite system. (No email matching happens here.) Unlinked gone records produce nothing.

Order: operations from links first, in `links` order (a `crm` write before an `other` write for the same link); then creates for unlinked `crm` records in input order; then creates for unlinked `other` records in input order.

Examples (`F` as above):

```
planSync(
  [{id:"c1",fields:F({phone:"2"}),updatedAt:5}],
  [{id:"o1",fields:F({phone:"1",company:"A"}),updatedAt:6}],
  [{crmId:"c1",otherId:"o1",base:F({phone:"1"})}])
→ [{system:"crm",type:"update",id:"c1",fields:{company:"A"}},
   {system:"other",type:"update",id:"o1",fields:{phone:"2"}}]

planSync(
  [{id:"c1",fields:F({phone:"1"}),updatedAt:5},{id:"c2",fields:F({email:"n@x.io"}),updatedAt:5}],
  [],
  [{crmId:"c1",otherId:"o1",base:F({phone:"1"})}])
→ [{system:"crm",type:"delete",id:"c1"},
   {system:"other",type:"create",sourceId:"c2",fields:F({email:"n@x.io"})}]
```
