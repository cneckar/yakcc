# Application form: answers, review, submission and drafts

Implement the core logic behind a multi-step, branching application form. Create `src/index.ts` (other files under `src/` are allowed) and export the seven functions below from `src/index.ts`. Use TypeScript and only the standard library. There is no UI, storage, clock or randomness: every function takes values and returns values. No function may modify its arguments.

## Shared types

```ts
type Value = string | number | boolean | string[];
type Answers = Record<string, Value>;
type Condition = { field: string; equals: string | number | boolean };
type Field = {
  id: string;
  label: string;
  type: "text" | "number" | "boolean" | "choice" | "multi";
  required?: boolean;                              // absent means false
  options?: { value: string; label: string }[];    // present for "choice" and "multi"
  showIf?: Condition;
};
type Step = { id: string; title: string; fields: Field[]; showIf?: Condition };
```

"Definition order" means the order of the steps, then the order of the fields within each step. Field ids are unique across the whole form. A field's `showIf` refers to a field earlier in definition order; a step's `showIf` refers to a field in an earlier step.

A key that is absent from an `Answers` object means "not answered". `false` and `0` are real answers. Definitions and typed arguments are always well formed; none of these functions needs to throw.

## Visibility

Used by `buildSubmission` and `buildReview`.

- A step is visible if it has no `showIf`, or its condition is satisfied.
- A field is visible if its step is visible and the field either has no `showIf` or its condition is satisfied.
- A condition is satisfied only if the referenced field is itself visible, is answered, and its answer is strictly equal to `equals` (no type conversion). If the answer is an array, the condition is satisfied when the array contains `equals`.

So a stale answer to a hidden field never makes anything else visible.

## Entry points

### 1. `normalizeAnswers(steps: Step[], raw: Record<string, unknown>): Answers`

Turns raw input into clean answers. Each defined field is handled by its type. When a value is dropped, its key is absent from the result. Keys that match no field are dropped. Visibility is **not** applied.

- `text`: a string is trimmed; if the result is empty it is dropped. Non-strings are dropped.
- `number`: a finite number is kept. A string is trimmed and accepted only if it is an optional `-`, one or more digits, and optionally a `.` followed by one or more digits; it becomes that number. So `"1,000"`, `"1e3"`, `".5"`, `"5."`, `"+5"` and `""` are dropped, as are `NaN`, `Infinity` and other types.
- `boolean`: `true` and `false` are kept; the exact strings `"true"` and `"false"` become booleans. Everything else is dropped.
- `choice`: kept only if it is a string exactly equal to one of the option values.
- `multi`: must be an array (anything else is dropped). Keep only elements equal to an option value, remove duplicates, and order them as the options are ordered. If nothing remains, drop the field.

Examples, for one step with fields `name` (text), `age` (number), `ok` (boolean) and `langs` (multi with option values `ts`, `go`):

- `{ name: "  Ada ", age: "36", ok: "false", langs: ["go", "x", "ts", "go"], extra: 1 }` → `{ name: "Ada", age: 36, ok: false, langs: ["ts", "go"] }`
- `{ name: "   ", age: "1,000", ok: "yes", langs: [] }` → `{}`

### 2. `buildSubmission(steps: Step[], answers: Answers): { data: Answers; missing: string[] }`

`answers` is already normalized. `data` holds the answers of visible fields only (answers to hidden fields and unknown keys are left out). `missing` lists, in definition order, the ids of visible required fields that are not answered.

Examples, for step `s1` with field `kind` (choice: `person`, `company`; required) and step `s2`, with `showIf: { field: "kind", equals: "company" }`, containing `vat` (text, required):

- `{ kind: "person", vat: "X1" }` → `{ data: { kind: "person" }, missing: [] }`
- `{ kind: "company" }` → `{ data: { kind: "company" }, missing: ["vat"] }`

### 3. `buildReview(steps: Step[], answers: Answers): Section[]`

```ts
type Section = {
  stepId: string;
  title: string;
  items: { fieldId: string; label: string; display: string; missing: boolean }[];
};
```

`answers` is already normalized. One section per visible step, in order, with one item per visible field, in order, subject to:

- An answered field has `missing: false`. Its `display` is: the string itself for `text`; `String(n)` for `number`; `"Yes"` or `"No"` for `boolean`; the option's label for `choice`; for `multi`, the selected options' labels in option order, joined with `", "`.
- An unanswered required field appears with `display: "Not provided"` and `missing: true`.
- An unanswered optional field is left out.
- A step with no items is left out.

Examples, for one step `{ id: "s", title: "About" }` with fields `ok` (label `"Agree"`, boolean), `langs` (label `"Languages"`, multi: `ts`/`"TypeScript"`, `go`/`"Go"`) and `nick` (label `"Nickname"`, text, required):

- `{ ok: false, langs: ["go", "ts"] }` → `[{ stepId: "s", title: "About", items: [{ fieldId: "ok", label: "Agree", display: "No", missing: false }, { fieldId: "langs", label: "Languages", display: "TypeScript, Go", missing: false }, { fieldId: "nick", label: "Nickname", display: "Not provided", missing: true }] }]`
- `{ nick: "Ace" }` → `[{ stepId: "s", title: "About", items: [{ fieldId: "nick", label: "Nickname", display: "Ace", missing: false }] }]`

### Value equality

Used by `diffAnswers` and `mergeDrafts`. Two arrays are equal if they contain the same elements, in any order (arrays never contain duplicates). Other values are equal if strictly equal. "Not answered" equals only "not answered".

### 4. `diffAnswers(steps: Step[], before: Answers, after: Answers): { fieldId: string; kind: "added" | "removed" | "changed" }[]`

Lists the defined fields whose answers differ, in definition order. `added`: answered only in `after`. `removed`: answered only in `before`. `changed`: answered in both with unequal values. Keys that match no field are ignored. Visibility is not applied.

Examples, for fields `a` (text), `b` (number), `c` (multi) in that order:

- before `{ b: 1, c: ["x", "y"] }`, after `{ a: "hi", b: 2, c: ["y", "x"] }` → `[{ fieldId: "a", kind: "added" }, { fieldId: "b", kind: "changed" }]`
- before `{ a: "hi" }`, after `{}` → `[{ fieldId: "a", kind: "removed" }]`

### 5. `mergeDrafts(base: Answers, local: Answers, remote: Answers): { merged: Answers; conflicts: string[] }`

A three-way merge of two drafts edited from the same `base`, applied to every key found in any of the three. "Not answered" is treated like any other value, so removing an answer is an edit.

- If `local` equals `base`, take `remote`.
- Otherwise, if `remote` equals `base`, take `local`.
- Otherwise, if `local` equals `remote`, take `local`.
- Otherwise it is a conflict: take `local` and list the key in `conflicts`.

Taking "not answered" means the key is absent from `merged`. `conflicts` is sorted in ascending default string order.

Examples:

- base `{ a: "1", b: "1" }`, local `{ a: "2", b: "1" }`, remote `{ a: "1" }` → `{ merged: { a: "2" }, conflicts: [] }`
- base `{ n: 1 }`, local `{ n: 2 }`, remote `{ n: 3 }` → `{ merged: { n: 2 }, conflicts: ["n"] }`

### 6. `restoreDraft(json: string, options: Options): Result`

```ts
type Options = {
  currentVersion: number;
  now: number;        // milliseconds
  maxAgeMs: number;
  migrations: Record<number, (answers: Record<string, unknown>) => Record<string, unknown>>;
};
type Result =
  | { ok: true; answers: Record<string, unknown>; savedAt: number }
  | { ok: false; reason: "corrupt" | "future-version" | "expired" | "no-migration" };
```

A saved draft is the JSON text of `{ "version": ..., "savedAt": ..., "answers": ... }`. The function never throws for any string input. Check in this order and report the first failure:

1. `corrupt`: the text is not valid JSON, or is not an object with an integer `version` of at least 1, a finite number `savedAt`, and an `answers` that is an object (not `null`, not an array).
2. `future-version`: `version` is greater than `currentVersion`.
3. `expired`: `now - savedAt` is greater than `maxAgeMs` (exactly `maxAgeMs` is still valid).
4. `no-migration`: a needed migration is absent. `migrations[v]` upgrades answers from version `v` to `v + 1`; those needed are `version` up to `currentVersion - 1`.

On success, apply the needed migrations in ascending order, each to the previous one's result, and return the final answers with the draft's original `savedAt`. The answer values themselves are not validated. Migrations supplied by the caller do not throw.

Examples, with `currentVersion: 2`, `now: 5000`, `maxAgeMs: 1000`, `migrations: { 1: a => ({ fullName: a.name }) }`:

- `'{"version":1,"savedAt":4500,"answers":{"name":"Ada"}}'` → `{ ok: true, answers: { fullName: "Ada" }, savedAt: 4500 }`
- `'{"version":2,"savedAt":100,"answers":{}}'` → `{ ok: false, reason: "expired" }`

### 7. `planAutosave(state: { dirtySince: number | null; lastEditAt: number | null }, now: number, config: { debounceMs: number; maxWaitMs: number }): { save: boolean; waitMs: number | null }`

`dirtySince` is the time of the first unsaved edit and `lastEditAt` the time of the latest one. Both are `null` when there is nothing to save; otherwise both are numbers.

- Nothing to save: `{ save: false, waitMs: null }`.
- Otherwise the save is due at the earlier of `lastEditAt + debounceMs` and `dirtySince + maxWaitMs`. If `now` is at or past that time: `{ save: true, waitMs: 0 }`. If not: `{ save: false, waitMs: <due time - now> }`.

Examples, with `{ debounceMs: 500, maxWaitMs: 2000 }`:

- `{ dirtySince: 1000, lastEditAt: 1200 }`, now `1300` → `{ save: false, waitMs: 400 }`
- `{ dirtySince: 1000, lastEditAt: 2900 }`, now `3000` → `{ save: true, waitMs: 0 }`
