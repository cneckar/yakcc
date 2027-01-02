# Core logic for an internal admin panel

Implement the logic behind a panel that lists, searches, edits and bulk-updates business records with role-based access.

Create `src/index.ts` (TypeScript) and export the six functions below from it. You may add other files under `src/`. Use only the language's standard library. Everything is pure logic: no function may modify any of its arguments.

## Shared types

- **Value**: a string, number, boolean or null.
- **Record**: an object with `id` (string), `ownerId` (string), `version` (number) and any number of other fields holding a Value. A field called `locked` with the value `true` marks the record as locked.
- **User**: `{ id: string, role: "viewer" | "editor" | "admin" }`.
- **Schema**: an object mapping an editable field name to a rule `{ type: "string" | "number" | "boolean", required?: boolean, maxLength?: number, min?: number, max?: number, adminOnly?: boolean }`.

Export names for these types are up to you.

## 1. `can(user, action, record): boolean`

`action` is `"read"`, `"update"` or `"delete"`.

- A viewer may only read.
- An editor may read any record, may update a record only if its `ownerId` equals the user's `id` and it is not locked, and may never delete.
- An admin may read and update any record (locked or not), and may delete any record that is not locked.
- Any other role value may do nothing.

Examples:
- `can({id:"u1",role:"editor"}, "update", {id:"r1",ownerId:"u1",version:1})` → `true`
- `can({id:"a",role:"admin"}, "delete", {id:"r1",ownerId:"u1",version:1,locked:true})` → `false`

## 2. `searchRecords(records, query, fields): Record[]`

Returns the records matching the query string, in their original order. `fields` is the list of field names that may be searched.

- The query is split on runs of whitespace into terms; leading and trailing whitespace is ignored. A record matches only if **every** term matches. Different terms may match different fields.
- A plain term matches if it is a substring of the text of at least one searchable field.
- A term containing a colon is split at its **first** colon into a name and a value. If the name is exactly (case-sensitively) one of `fields`, the term matches only if the value is a substring of that field's text. If the value is empty, such a term is ignored. If the name is not one of `fields`, the whole term, colon included, is a plain term.
- Matching of values and plain terms ignores case (compare lower-cased forms).
- The text of a number or boolean is its usual string form (`42`, `true`). A null or missing field matches nothing.
- A query with no terms (or only ignored terms) returns all records.

Examples, with `a = {id:"1",ownerId:"u",version:1,name:"Acme Corp",city:"Oslo"}` and `b = {id:"2",ownerId:"u",version:1,name:"Bolt",city:"Acme Town"}`:
- `searchRecords([a,b], "acme", ["name","city"])` → `[a, b]`
- `searchRecords([a,b], "name:ACME oslo", ["name","city"])` → `[a]`

## 3. `sortRecords(records, keys): Record[]`

Returns a new array sorted by `keys`, a list of `{ field: string, direction: "asc" | "desc" }`. The first key is the most significant; later keys break ties.

- Records whose field is null or missing come after all records that have a value, in **both** directions. Two such records tie on that key.
- Numbers compare numerically. `false` comes before `true`. Strings compare by their lower-cased forms using plain code-unit order (the order of the `<` operator, not locale collation); strings that are equal when lower-cased tie.
- If one field holds different types, ascending order is: all numbers, then all strings, then all booleans.
- `"desc"` reverses the order of non-null values.
- Records that tie on every key keep their original relative order. With no keys the order is unchanged.

Examples, with `p = {id:"p",ownerId:"u",version:1,n:2,s:"b"}`, `q = {id:"q",ownerId:"u",version:1,n:null,s:"a"}`, `r = {id:"r",ownerId:"u",version:1,n:10,s:"B"}`:
- `sortRecords([p,q,r], [{field:"n",direction:"desc"}])` → `[r, p, q]`
- `sortRecords([p,q,r], [{field:"s",direction:"asc"},{field:"n",direction:"desc"}])` → `[q, r, p]`

## 4. `paginate(items, page, pageSize)`

Returns `{ items, page, pageSize, totalItems, totalPages }` for an array of anything. Pages are numbered from 1.

- `pageSize` must be an integer from 1 to 100, and `page` must be an integer; otherwise throw a `RangeError`.
- `totalPages` is at least 1, even when there are no items.
- A `page` below 1 is treated as 1, and one above `totalPages` as `totalPages`. The returned `page` is the one actually used.

Examples:
- `paginate([1,2,3,4,5], 2, 2)` → `{items:[3,4], page:2, pageSize:2, totalItems:5, totalPages:3}`
- `paginate([], 7, 10)` → `{items:[], page:1, pageSize:10, totalItems:0, totalPages:1}`

## 5. `applyEdit(user, record, patch, schema, expectedVersion)`

`patch` is an object mapping field names to new Values. The result is one of:

- `{ ok: true, record, changes }`
- `{ ok: false, error: "forbidden" }`
- `{ ok: false, error: "conflict" }`
- `{ ok: false, error: "invalid", fieldErrors }`

Failures contain exactly the properties shown. The checks run in this order:

1. If the user may not update the record (as defined by `can`): `"forbidden"`.
2. If `expectedVersion` differs from `record.version`: `"conflict"`.
3. Every field in the patch is validated, even if its value would not change. If any fails: `"invalid"`, with `fieldErrors` mapping each failing field name to one code.

Each field gets the **first** code that applies, in this order:

- `"readonly"`: the field is `id`, `ownerId` or `version`.
- `"unknown"`: the field is not in the schema.
- `"forbidden"`: the rule is `adminOnly` and the user is not an admin.
- `"required"`: the rule is `required` and the value is null.
- `"type"`: the value is not null and not of the rule's type. `NaN` and infinities are not valid numbers. No conversion between types is done.
- `"tooLong"`: a string longer than `maxLength`.
- `"tooSmall"` / `"tooLarge"`: a number below `min` / above `max`. The limits themselves are allowed.

Before any of the value checks (and before storing), a string value is trimmed of surrounding whitespace, and a string that is then empty becomes null.

A null value that passes is stored as null. Only patched fields are validated: a `required` field that is not in the patch is not checked.

On success, `changes` lists `{ field, from, to }` for each patched field whose new (trimmed) value differs from the current one, sorted by field name in code-unit order. A field missing from the record counts as null, both for the comparison and as `from`. If there is at least one change, the returned record has those changes and `version` increased by 1. If there are none, `changes` is `[]` and the returned record is equal to the original (same version, no fields added).

Examples, with `u = {id:"u1",role:"editor"}`, `rec = {id:"r1",ownerId:"u1",version:3,name:"Old",qty:1}`, `schema = {name:{type:"string",required:true,maxLength:5}, qty:{type:"number",min:0}}`:
- `applyEdit(u, rec, {name:"  New ",qty:1}, schema, 3)` → `{ok:true, record:{id:"r1",ownerId:"u1",version:4,name:"New",qty:1}, changes:[{field:"name",from:"Old",to:"New"}]}`
- `applyEdit(u, rec, {name:"   ",qty:-1}, schema, 3)` → `{ok:false, error:"invalid", fieldErrors:{name:"required",qty:"tooSmall"}}`

## 6. `bulkUpdate(user, records, ids, patch, schema)`

Applies the same patch to the records named by `ids` and returns `{ records, updated, unchanged, failed }`.

- Ids are processed in the order given; a repeated id is processed only once, at its first occurrence. Record ids in `records` are unique.
- Each record follows the permission, validation and change rules of `applyEdit`. There is no version check.
- `updated`: ids of records that changed. `unchanged`: ids of records that passed but had no changes.
- `failed`: entries `{ id, error: "notFound" }`, `{ id, error: "forbidden" }` or `{ id, error: "invalid", fieldErrors }`, with exactly those properties.
- All three lists follow the processing order.
- One failure does not stop the others.
- `records` in the result is the whole input list in its original order, with changed records replaced by their new versions (version increased by 1).

Examples, with `u`, `schema` as above, `x = {id:"x",ownerId:"u1",version:1,qty:1}`, `y = {id:"y",ownerId:"other",version:1,qty:1}`:
- `bulkUpdate(u, [x,y], ["y","x","z","x"], {qty:2}, schema)` → `{records:[{id:"x",ownerId:"u1",version:2,qty:2}, y], updated:["x"], unchanged:[], failed:[{id:"y",error:"forbidden"},{id:"z",error:"notFound"}]}`
- `bulkUpdate(u, [x,y], ["x"], {qty:1}, schema)` → `{records:[x,y], updated:[], unchanged:["x"], failed:[]}`
