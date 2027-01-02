# Record editing and bulk updates for an admin panel

Implement the core logic behind editing business records in an internal admin panel: parsing form input, computing changes, checking role-based field access, merging concurrent edits, planning bulk updates and undoing them.

Create `src/index.ts` (TypeScript, standard library only; you may add other files under `src/`) and export the six functions below. All are pure: they must not mutate their arguments.

## Shared types

```ts
type Value = string | number | boolean | null;
type Values = { [field: string]: Value };
type FieldDef = {
  name: string;
  type: "text" | "integer" | "boolean" | "enum";
  required?: boolean;
  maxLength?: number;   // text only
  min?: number;         // integer only
  max?: number;         // integer only
  options?: string[];   // enum only
};
type Change = { field: string; from: Value; to: Value };
type Level = "none" | "read" | "write";
type Roles = { [role: string]: { inherits?: string[]; fields: { [field: string]: Level } } };
type Rec = { id: string; version: number; values: Values };
```

Wherever values are compared, comparison is strict (`1`, `"1"` and `true` are all different). When a field is looked up in a `Values` object and is absent, it counts as `null`. Wherever a list is "sorted by field", that means ascending by plain string comparison (UTF-16 code units, so `"B"` comes before `"a"`), not locale order.

## 1. `parseFieldValue(def: FieldDef, input: string)`

Turns the text typed into a form into a typed value. Returns `{ ok: true, value }` or `{ ok: false, error }`; it never throws.

- The input is first trimmed of leading and trailing whitespace. This applies to every type.
- If the result is empty: `error: "required"` when `def.required` is true, otherwise `value: null`.
- `text`: the value is the trimmed string. If `maxLength` is given and the string has more characters than that, `error: "too_long"`. Characters are counted as Unicode code points (an emoji such as `"😀"` counts as one).
- `integer`: only an optional leading `-` followed by one or more ASCII digits is accepted (no `+`, decimal point, exponent or thousands separator). Leading zeros are fine. Anything else, or a number outside the safe integer range, is `"not_integer"`. `-0` yields `0` (not negative zero). `min` and `max` are inclusive; outside them is `"out_of_range"`.
- `boolean`: `true`, `yes`, `1` give `true`; `false`, `no`, `0` give `false`; letter case is ignored. Anything else is `"not_boolean"`.
- `enum`: the input must equal one of `options`, ignoring letter case. The value is the option as spelled in `options`. Otherwise `"not_option"`.

Examples:

- `parseFieldValue({name:"qty", type:"integer", max:10}, " 007 ")` → `{ ok: true, value: 7 }`
- `parseFieldValue({name:"status", type:"enum", options:["Active","Closed"]}, "closed")` → `{ ok: true, value: "Closed" }`
- `parseFieldValue({name:"qty", type:"integer"}, "1.5")` → `{ ok: false, error: "not_integer" }`

## 2. `diffRecords(before: Values, after: Values): Change[]`

Lists what an edit changes. `after` may be partial: only the fields present in `after` are examined, so a field found only in `before` is not a change. Each field whose value differs gives `{ field, from, to }`. The result is sorted by field.

Examples:

- `diffRecords({name:"Ann", age:30}, {name:"Anne", age:30})` → `[{field:"name", from:"Ann", to:"Anne"}]`
- `diffRecords({b:1}, {b:"1", a:true, c:null})` → `[{field:"a", from:null, to:true}, {field:"b", from:1, to:"1"}]`

## 3. `resolveAccess(roles: Roles, userRoles: string[], field: string): Level`

Works out what a user may do with one field. Levels rank `none` < `read` < `write`.

- A role's **own rule** for a field is its `fields[field]` entry if there is one, otherwise its `fields["*"]` entry if there is one.
- If a role has an own rule, that is the role's level, and whatever it inherits is ignored (even if higher, and even if the own rule is `"*"` while a parent names the field exactly).
- Otherwise the role's level is the highest level among the roles listed in `inherits`, each worked out the same way (inheritance can be several steps deep).
- Role names that are not defined in `roles` contribute nothing. Inheritance may contain cycles: a role already on the current inheritance chain contributes nothing.
- The user's level is the highest level among `userRoles`. If nothing contributes, it is `"none"`.

Examples, with `roles = { viewer:{fields:{"*":"read"}}, editor:{inherits:["viewer"], fields:{name:"write"}} }`:

- `resolveAccess(roles, ["editor"], "name")` → `"write"`
- `resolveAccess(roles, ["editor"], "salary")` → `"read"`
- `resolveAccess(roles, ["ghost"], "name")` → `"none"`

## 4. `mergeEdit(base: Values, current: Values, draft: Values)`

Saves a form that was opened on `base` when the stored record may since have become `current`. `draft` holds the submitted fields and may be partial. Returns `{ merged, applied, conflicts }`.

For each field in `draft`, with "mine" the draft value:

1. If mine equals the base value, the user did not change it: nothing happens.
2. Otherwise, if the current value already equals mine: nothing happens.
3. Otherwise, if the current value equals the base value: the change is applied.
4. Otherwise it is a conflict, and the current value is kept.

`merged` is a new object: all of `current` with the applied changes made. `applied` is a list of `Change` (`from` is the current value, `to` is mine). `conflicts` is a list of `{ field, base, theirs, mine }`, where `theirs` is the current value. Both lists are sorted by field. Non-conflicting changes are applied even when other fields conflict.

Examples:

- `mergeEdit({a:1,b:2}, {a:1,b:5}, {a:9,b:2})` → `{ merged:{a:9,b:5}, applied:[{field:"a",from:1,to:9}], conflicts:[] }`
- `mergeEdit({a:1}, {a:2}, {a:3})` → `{ merged:{a:2}, applied:[], conflicts:[{field:"a",base:1,theirs:2,mine:3}] }`

## 5. `planBulkUpdate(request)`

`request` is `{ records: Rec[]; ids: string[]; patch: Values; roles: Roles; userRoles: string[]; expectedVersions?: { [id: string]: number } }`. It plans setting the `patch` fields on the selected records and returns `{ updates, skipped }`.

Checks on the whole request, in this order, before any record is looked at (they apply even if `ids` is empty):

- If `patch` has no fields, throw a `RangeError`.
- If the user's level (as in `resolveAccess`) is not `"write"` for every patch field, throw an `Error` whose `name` is `"ForbiddenError"` and whose `fields` property is the array of all the offending field names, sorted.

Then each id is handled in the order given; repeated ids are handled only once, at their first position. An id goes to `skipped` as `{ id, reason }` with the first reason that applies:

- `"not_found"`: no record has that id.
- `"stale"`: `expectedVersions` has an entry for the id and it differs from the record's `version`.
- `"unchanged"`: the patch would change nothing on the record.

Otherwise it goes to `updates` as `{ id, version, changes }`, where `version` is the record's version plus 1 and `changes` is the `Change[]` as `diffRecords(record.values, patch)` would give it.

Examples, with `roles = { admin:{fields:{"*":"write"}} }`:

- `planBulkUpdate({records:[{id:"1",version:3,values:{status:"open"}},{id:"2",version:1,values:{status:"done"}}], ids:["2","1","9"], patch:{status:"done"}, roles, userRoles:["admin"]})` → `{ updates:[{id:"1",version:4,changes:[{field:"status",from:"open",to:"done"}]}], skipped:[{id:"2",reason:"unchanged"},{id:"9",reason:"not_found"}] }`
- `planBulkUpdate({records:[{id:"1",version:3,values:{status:"open"}}], ids:["1"], patch:{status:"done"}, roles, userRoles:["admin"], expectedVersions:{"1":2}})` → `{ updates:[], skipped:[{id:"1",reason:"stale"}] }`

## 6. `buildUndo(records: Rec[], updates)`

`records` is the present state and `updates` is an `updates` array as returned by `planBulkUpdate`. Returns `{ updates, skipped }` of the same shapes, describing how to reverse them. Updates are handled in the order given.

- If no record has the id: skipped with `"not_found"`.
- If any field listed in the update's `changes` no longer has the value `to` in the record: skipped with `"modified"` (the whole record is left alone). Other fields, and the version number, may have changed freely.
- Otherwise the undo entry is `{ id, version, changes }`, with `version` equal to the record's **present** version plus 1 and each change having `from` and `to` swapped, in the same order.

Examples, with `u = [{id:"1",version:4,changes:[{field:"status",from:"open",to:"done"}]}]`:

- `buildUndo([{id:"1",version:6,values:{status:"done",note:"x"}}], u)` → `{ updates:[{id:"1",version:7,changes:[{field:"status",from:"done",to:"open"}]}], skipped:[] }`
- `buildUndo([{id:"1",version:5,values:{status:"held"}}], u)` → `{ updates:[], skipped:[{id:"1",reason:"modified"}] }`
