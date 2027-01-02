# Core logic for a multi-step, branching application form

Implement the pure logic behind a form wizard with conditional steps, validation, saved drafts and a review step. Create `src/index.ts` (TypeScript; you may add other files under `src/`) and export the seven functions below from it. Use only the language's standard library. Nothing here reads the clock, touches storage or renders UI, and no function may modify its arguments.

## Data model

Export these types too if you like; the shapes are:

- **Form**: `{ version: number, steps: Step[] }`
- **Step**: `{ id: string, title: string, fields: Field[], showIf?: Condition }`
- **Field**: `{ id: string, label: string, type: "text" | "number" | "choice" | "multi" | "checkbox", required?: boolean, min?: number, max?: number, options?: { value: string, label: string }[], showIf?: Condition }` (`options` is present for `choice` and `multi`)
- **Condition**: exactly one of `{ field: string, equals: string | number | boolean }`, `{ field: string, includes: string }`, `{ all: Condition[] }`, `{ any: Condition[] }`, `{ not: Condition }`
- **Answers**: an object mapping field id to any value (`unknown`)

You may assume forms are well formed: step ids and field ids are unique, a condition on a field or step only refers to fields that come earlier in the form, and at least one step is always visible.

## Rules

### Empty values
A value is **empty** if it is `undefined` (including a missing key), `null`, a string that is empty or only whitespace, or an empty array. `false` and `0` are not empty.

### Field validation
The result for a field is `null` (valid) or one error code: `"required"`, `"type"`, `"option"`, `"min"` or `"max"`.

- An empty value (whatever the field type) gives `"required"` if the field is required, otherwise `null`. No other check applies to it.
- `text`: must be a string, else `"type"`. `min`/`max` limit the length (`.length`) of the trimmed string.
- `number`: must be a finite number, or a string which after trimming is an optional `-`, one or more digits, and optionally a `.` followed by one or more digits. Anything else is `"type"` (so `"1e3"`, `"+5"`, `".5"` and `NaN` are all `"type"`). `min`/`max` limit the numeric value.
- `choice`: must be a string, else `"type"`; it must exactly equal one of the option values (no trimming), else `"option"`.
- `multi`: must be an array of strings, else `"type"`; every entry must be an option value and no entry may repeat, else `"option"`. `min`/`max` limit the number of selected entries.
- `checkbox`: must be a boolean, else `"type"`. A required checkbox that is `false` gives `"required"`.

All `min`/`max` limits are inclusive: below `min` gives `"min"`, above `max` gives `"max"`.

### Normalised values
A non-empty value that does not produce `"type"` or `"option"` is **usable**. Its normalised form is: `text`, the trimmed string; `number`, a number; `multi`, a new array ordered as the field's `options` are; `choice` and `checkbox`, unchanged. A value that only breaks `min`/`max`, or is an unticked required checkbox, is still usable.

### Visibility and conditions
A step whose `showIf` is false is hidden, along with all its fields. A field in a shown step is hidden if its own `showIf` is false. A step that has fields, all of which are hidden, is hidden too. A step defined with no fields at all is visible whenever its `showIf` allows. A missing `showIf` means true.

Conditions look at the normalised value of the referenced field. If that field is hidden, or its value is empty or not usable, the field counts as having no value, even if `answers` holds something for it. So hiding one field can in turn hide others that depend on it.

- `equals`: true if the value is strictly equal (`===`) to the given one.
- `includes`: true if the value is an array containing the given string.
- With no value, `equals` and `includes` are false.
- `all`: true if every child is true (true for an empty list). `any`: true if at least one child is true (false for an empty list). `not`: the opposite of its child.

## Entry points

### 1. `validateField(field: Field, value: unknown): "required" | "type" | "option" | "min" | "max" | null`
Applies the field validation rules. Ignores `showIf`.

Examples:
- `validateField({ id: "age", label: "Age", type: "number", min: 18 }, " 17 ")` → `"min"`
- `validateField({ id: "name", label: "Name", type: "text", required: true }, "   ")` → `"required"`

### Example form used below

```json
{ "version": 2, "steps": [
  { "id": "who", "title": "About you", "fields": [
    { "id": "name", "label": "Name", "type": "text", "required": true },
    { "id": "employed", "label": "Employed?", "type": "checkbox" } ] },
  { "id": "job", "title": "Your job", "showIf": { "field": "employed", "equals": true }, "fields": [
    { "id": "salary", "label": "Salary", "type": "number", "required": true, "min": 0 } ] },
  { "id": "extras", "title": "Extras", "fields": [
    { "id": "perks", "label": "Perks", "type": "multi",
      "options": [ { "value": "car", "label": "Car" }, { "value": "gym", "label": "Gym" } ] } ] }
] }
```

### 2. `getVisibleSteps(form: Form, answers: Answers): { stepId: string, fieldIds: string[] }[]`
The visible steps in form order, each with its visible field ids in order.

Examples:
- `getVisibleSteps(form, {})` → `[{ stepId: "who", fieldIds: ["name", "employed"] }, { stepId: "extras", fieldIds: ["perks"] }]`
- `getVisibleSteps(form, { employed: true })` → `[{ stepId: "who", fieldIds: ["name", "employed"] }, { stepId: "job", fieldIds: ["salary"] }, { stepId: "extras", fieldIds: ["perks"] }]`

### 3. `validateForm(form: Form, answers: Answers): { stepId: string, fieldId: string, code: string }[]`
One entry for every visible field that fails validation, in form order. Hidden fields are never reported.

Examples:
- `validateForm(form, { employed: true })` → `[{ stepId: "who", fieldId: "name", code: "required" }, { stepId: "job", fieldId: "salary", code: "required" }]`
- `validateForm(form, { name: "Ann", salary: "abc" })` → `[]`

### 4. `getNavigation(form: Form, answers: Answers, currentStepId: string)`
Returns `{ stepId: string, index: number, total: number, previousStepId: string | null, nextStepId: string | null, canAdvance: boolean, furthestStepId: string, percentComplete: number }`.

- Throws a `RangeError` if `currentStepId` is not the id of any step in the form.
- **Resolving the current step:** if the step exists but is hidden, use the nearest visible step before it in form order, or the first visible step if there is none. `stepId` is the resolved step.
- `index` is its 0-based position among visible steps and `total` is the number of visible steps. `previousStepId`/`nextStepId` are the neighbouring visible steps, or `null` at either end.
- A step is complete if none of its visible fields fails validation (a step with no fields is always complete). `canAdvance` says whether the resolved step is complete.
- `furthestStepId` is the first visible step that is not complete, or the last visible step if all are complete.
- `percentComplete` is the share of visible steps that are complete, as a percentage rounded down.

Examples:
- `getNavigation(form, {}, "who")` → `{ stepId: "who", index: 0, total: 2, previousStepId: null, nextStepId: "extras", canAdvance: false, furthestStepId: "who", percentComplete: 50 }`
- `getNavigation(form, { name: "Ann" }, "job")` → `{ stepId: "who", index: 0, total: 2, previousStepId: null, nextStepId: "extras", canAdvance: true, furthestStepId: "extras", percentComplete: 100 }`

### 5. `saveDraft(form: Form, answers: Answers, currentStepId: string, savedAt: number): string`
Returns a JSON string of the object `{ version, savedAt, currentStepId, answers }`, where `version` is the form's version. `answers` keeps the raw (not normalised) values of every key that is a field id of the form, **including hidden fields**; other keys and keys whose value is `undefined` are left out. `currentStepId` is stored as given, even if hidden. Throws a `RangeError` if it is not a step of the form. You may assume answer values are JSON-compatible or `undefined`.

Examples (shown as the parsed result):
- `saveDraft(form, { name: " Ann ", junk: 1 }, "who", 1000)` → `{ version: 2, savedAt: 1000, currentStepId: "who", answers: { name: " Ann " } }`
- `saveDraft(form, { employed: false, salary: "5" }, "job", 5)` → `{ version: 2, savedAt: 5, currentStepId: "job", answers: { employed: false, salary: "5" } }`

### 6. `loadDraft(form: Form, text: string, now: number, maxAgeMs: number)`
Returns `{ ok: true, answers, currentStepId, savedAt }` or `{ ok: false, reason: "corrupt" | "version" | "expired" }`. It never throws for any `text`. Checks happen in this order:

1. `"corrupt"`: not valid JSON; or not a plain object (arrays and `null` are not); or `version` or `savedAt` is not a finite number; or `currentStepId` is not a string; or `answers` is not a plain object.
2. `"version"`: `version` differs from the form's version.
3. `"expired"`: `now - savedAt` is greater than `maxAgeMs`.

On success, `answers` keeps only keys that are field ids of the form. The returned `currentStepId` is resolved against those answers as in `getNavigation`, except that an id which is not a step of the form resolves to the first visible step.

Examples:
- `loadDraft(form, '{"version":2,"savedAt":1000,"currentStepId":"job","answers":{"name":"Ann","old":1}}', 1500, 500)` → `{ ok: true, answers: { name: "Ann" }, currentStepId: "who", savedAt: 1000 }`
- `loadDraft(form, '{"version":1,"savedAt":0,"currentStepId":"who","answers":{}}', 9999, 10)` → `{ ok: false, reason: "version" }`

### 7. `buildReview(form: Form, answers: Answers)`
Returns `{ sections: { stepId, title, items: { fieldId, label, display }[] }[], canSubmit: boolean, data: Record<string, unknown> }`.

- `sections`: one per visible step that has at least one field (field-less steps are left out), with an item for each visible field, in order.
- `display` is a string: `"Not provided"` for an empty value; `"Invalid"` for a value giving `"type"` or `"option"`; otherwise, from the normalised value: text as is, numbers via `String()`, `choice` the option's label, `multi` the option labels joined with `", "`, checkbox `"Yes"` or `"No"`.
- `canSubmit` is true exactly when `validateForm` would return no errors.
- `data` maps field id to normalised value for every visible field whose value is usable. All other keys are absent.

Examples:
- `buildReview(form, { name: " Ann ", perks: ["gym", "car"], salary: 10 })` →
  `{ sections: [{ stepId: "who", title: "About you", items: [{ fieldId: "name", label: "Name", display: "Ann" }, { fieldId: "employed", label: "Employed?", display: "Not provided" }] }, { stepId: "extras", title: "Extras", items: [{ fieldId: "perks", label: "Perks", display: "Car, Gym" }] }], canSubmit: true, data: { name: "Ann", perks: ["car", "gym"] } }`
- `buildReview(form, { employed: true, salary: "007", perks: ["bus"] })` →
  `{ sections: [{ stepId: "who", title: "About you", items: [{ fieldId: "name", label: "Name", display: "Not provided" }, { fieldId: "employed", label: "Employed?", display: "Yes" }] }, { stepId: "job", title: "Your job", items: [{ fieldId: "salary", label: "Salary", display: "7" }] }, { stepId: "extras", title: "Extras", items: [{ fieldId: "perks", label: "Perks", display: "Invalid" }] }], canSubmit: false, data: { employed: true, salary: 7 } }`
