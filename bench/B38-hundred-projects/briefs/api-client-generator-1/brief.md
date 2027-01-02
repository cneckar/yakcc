# Core logic for a TypeScript API client generator

Create `src/index.ts` (you may add other files under `src/`). Use only the TypeScript/JavaScript standard library. The code runs directly under Node 22 with type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or parameter properties) and write relative imports with the `.ts` extension.

The input is a parsed OpenAPI-style document (plain JavaScript values). The output is TypeScript source text. All functions are pure and must not modify their arguments. Output strings must match exactly, including spacing.

## Types

Export these types from `src/index.ts`:

- `Schema`: an object with these optional fields: `$ref` (string), `type` (`"string"`, `"number"`, `"integer"`, `"boolean"`, `"null"`, `"array"` or `"object"`), `format` (string), `description` (string), `nullable` (boolean), `enum` (array of strings, numbers, booleans or null), `properties` (record of name to `Schema`), `required` (array of property names), `items` (`Schema`), `additionalProperties` (boolean or `Schema`), `oneOf`, `anyOf`, `allOf` (arrays of `Schema`; when present they are never empty).
- `Parameter`: `{ name: string; in: "path" | "query" | "header" | "cookie"; required?: boolean; schema?: Schema }`.

A **valid identifier** below means a string matching `^[A-Za-z_$][A-Za-z0-9_$]*$`.

## 1. `toPascalCase(name: string): string` and `toCamelCase(name: string): string`

Split `name` into words:

- Every character that is not an ASCII letter or digit is a separator and is dropped.
- A new word also starts at an uppercase letter that follows a lowercase letter or a digit.
- A new word also starts at an uppercase letter that follows an uppercase letter and is itself followed by a lowercase letter (`HTTPServer` is `HTTP`, `Server`).
- There are no other breaks: digits stay attached to what precedes them.

In PascalCase each word has its first character uppercased and the rest lowercased, and the words are concatenated. camelCase is the same except that the first word is entirely lowercase.

Then, for both functions: if there are no words the result is `_`; if the result starts with a digit, prefix it with `_`. Finally, `toCamelCase` only: if the result is one of these reserved words, append `_`: `break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with`.

Examples:

- `toPascalCase("user_profile-list")` → `"UserProfileList"`
- `toPascalCase("HTTPServer error")` → `"HttpServerError"`
- `toCamelCase("Get-User2Name")` → `"getUser2Name"`
- `toCamelCase("delete")` → `"delete_"`

## 2. `resolveRef(document: unknown, ref: string): unknown`

Returns the value that a local reference points to. `ref` must start with `#/`. The rest is split on `/`; in each segment `~1` means `/` and then `~0` means `~` (so `~01` means the literal text `~1`). There is no percent-decoding. Each segment names an own property of the current object, or an index of the current array.

If the value found is itself an object with a string `$ref` property, follow that reference too (against the same document), repeating until reaching a value that is not such an object. Only the final target is treated this way; intermediate objects along a path are not followed.

Throw an `Error` whose message contains the `ref` argument if: `ref` (or any reference followed) does not start with `#/`; a segment does not exist (including when the current value is not an object or array); or the chain of references loops.

Examples, with `doc = { components: { schemas: { Pet: { type: "string" }, Alias: { $ref: "#/components/schemas/Pet" } } }, "a/b": [10, 20] }`:

- `resolveRef(doc, "#/components/schemas/Alias")` → `{ type: "string" }`
- `resolveRef(doc, "#/a~1b/1")` → `20`
- `resolveRef(doc, "#/components/nope")` → throws

## 3. `schemaToType(schema: Schema): string`

Returns a TypeScript type expression. Apply the **first** matching rule:

1. `$ref`: the last `/`-separated segment of the reference, with `~1`/`~0` decoded as above, passed through `toPascalCase`. The target is not looked up.
2. `enum`: a union of the literals in order. Strings are written as `JSON.stringify` writes them; numbers, booleans and null as `1`, `true`, `null`. An empty enum gives `never`.
3. `oneOf`, or if that is absent `anyOf`: a union of the members' types, joined with ` | `.
4. `allOf`: an intersection of the members' types, joined with ` & `.
5. `type` `"string"`: `string`, except `format: "binary"` gives `Blob`. `"number"` and `"integer"`: `number`. `"boolean"`: `boolean`. `"null"`: `null`.
6. `type` `"array"`: the item type followed by `[]`. Wrap the item type in parentheses if it is a union or intersection of two or more members. Without `items`: `unknown[]`.
7. `type` `"object"`, or no `type` but `properties` or `additionalProperties` is present:
   - With at least one property: `{ a: string; b?: number }` — one space inside the braces, members separated by `; `, no trailing `;`, in the object's key order. A property not listed in `required` gets `?`. A key that is not a valid identifier is written with `JSON.stringify`. `additionalProperties` is ignored.
   - With no properties (absent or `{}`): if `additionalProperties` is a schema, `Record<string, T>`; if `false`, `Record<string, never>`; if `true` or absent, `Record<string, unknown>`.
8. Anything else: `unknown`.

Unions and intersections:

- A union member that is itself a union is flattened into the outer one, and likewise for intersections inside intersections. Duplicate members (same text) are removed, keeping the first. If one member remains, the result is just that member.
- A union inside an intersection is wrapped in parentheses. An intersection inside a union is not.
- No other simplification is done.

`nullable: true` applies to the result of whichever rule matched: it adds `null` as a last union member, unless `null` is already a member or the result is exactly `unknown`.

Examples:

- `schemaToType({ type: "array", items: { type: "string", nullable: true } })` → `"(string | null)[]"`
- `schemaToType({ type: "object", properties: { id: { type: "integer" }, "x-tag": { enum: ["a", "b"] } }, required: ["id"] })` → `'{ id: number; "x-tag"?: "a" | "b" }'`
- `schemaToType({ allOf: [{ $ref: "#/components/schemas/pet_base" }, { oneOf: [{ type: "string" }, { type: "number" }] }] })` → `"PetBase & (string | number)"`

## 4. `emitDeclaration(name: string, schema: Schema): string`

Returns an exported declaration named `toPascalCase(name)`, with no trailing newline.

Emit an interface if all of these hold: the schema has at least one property; its `type` is `"object"` or absent; it has none of `$ref`, `enum`, `oneOf`, `anyOf`, `allOf`; and it is not `nullable: true`. The interface has one property per line, indented two spaces, each ending in `;`, using the same key and `?` rules as above and `schemaToType` for each property's type. Otherwise emit `export type Name = <schemaToType(schema)>;`.

Descriptions: a `description` on the schema produces a `/** text */` line directly above the declaration. In an interface, a property's `description` produces such a line, indented two spaces, above that property. In the text, each run of whitespace (including newlines) becomes one space, the ends are trimmed, and every `*/` becomes `*\/`. A description that is empty after this is omitted. Descriptions never appear inside inline type expressions.

Examples:

`emitDeclaration("pet", { type: "object", description: "A pet.", properties: { id: { type: "integer" }, nick: { type: "string", description: "Short\nname" } }, required: ["id"] })` →

```
/** A pet. */
export interface Pet {
  id: number;
  /** Short name */
  nick?: string;
}
```

`emitDeclaration("pet-id", { type: "string" })` → `"export type PetId = string;"`

## 5. `operationName(method: string, path: string, operationId?: string): string`

If `operationId` contains at least one ASCII letter or digit, return `toCamelCase(operationId)`. Otherwise build a phrase from the lowercased method followed by each non-empty `/`-separated segment of the path, where a segment of the form `{x}` contributes `by x`; join with spaces and return `toCamelCase` of that.

Examples:

- `operationName("GET", "/users/{userId}/posts")` → `"getUsersByUserIdPosts"`
- `operationName("post", "/users", "Create_User")` → `"createUser"`
- `operationName("DELETE", "/")` → `"delete_"`

## 6. `uniqueNames(names: string[]): string[]`

Returns a list of the same length and order with no duplicates. The first occurrence of a name is unchanged. Each later occurrence gets the smallest integer suffix, starting at 2, such that the result equals neither any name in the input nor any name already produced.

Examples:

- `uniqueNames(["get", "get", "get"])` → `["get", "get2", "get3"]`
- `uniqueNames(["a", "a", "a2"])` → `["a", "a3", "a2"]`

## 7. `buildPathExpression(path: string, pathParams: string[]): string`

Returns the source text of a template literal (including the surrounding backticks) that builds the URL path. Each `{name}` placeholder becomes `${encodeURIComponent(String(params.name))}`, or `${encodeURIComponent(String(params["name"]))}` (name written with `JSON.stringify`) when the name is not a valid identifier. In the literal text, each backslash and each backtick is preceded by a backslash. A placeholder may repeat; names in `pathParams` that the path does not use are ignored.

Throw an `Error` if a placeholder's name is not in `pathParams` (the message contains the name), if a placeholder is empty (`{}`), or if there is a `{` or `}` that is not part of a well-formed, non-nested `{name}`.

Examples:

- `buildPathExpression("/users/{id}", ["id"])` → `` "`/users/${encodeURIComponent(String(params.id))}`" ``
- `buildPathExpression("/f/{file-name}.json", ["file-name"])` → `` '`/f/${encodeURIComponent(String(params["file-name"]))}.json`' ``

## 8. `mergeParameters(pathLevel: Parameter[], operationLevel: Parameter[]): { name: string; in: Parameter["in"]; required: boolean; type: string }[]`

Combines the parameters declared on a path with those declared on one of its operations. Two parameters are the same if both `name` and `in` match (neither input list contains the same one twice). An operation-level parameter replaces the matching path-level one entirely, taking its place in the order; the others are appended after the path-level ones.

The result is then grouped by location in the order `path`, `query`, `header`, `cookie`, keeping the merged order within each group. `required` is always `true` for path parameters, and otherwise `true` only if the parameter says `required: true`. `type` is `schemaToType(schema)`, or `unknown` without a schema. Result objects have exactly these four fields.

Examples:

- `mergeParameters([{ name: "id", in: "path", schema: { type: "string" } }], [{ name: "q", in: "query" }])` → `[{ name: "id", in: "path", required: true, type: "string" }, { name: "q", in: "query", required: false, type: "unknown" }]`
- `mergeParameters([{ name: "v", in: "query", required: true }], [{ name: "v", in: "query", schema: { type: "integer" } }])` → `[{ name: "v", in: "query", required: false, type: "number" }]`

## 9. `orderSchemas(schemas: Record<string, Schema>): string[]`

Returns every key of `schemas` exactly once, ordered so that schemas come after the ones they depend on.

A schema depends on `X` if a `$ref` equal to `#/components/schemas/X` (with `X` encoded using `~0`/`~1`) appears on it or on any schema nested in it through `properties`, `items`, `additionalProperties`, `oneOf`, `anyOf` or `allOf`, at any depth. References to keys not in `schemas`, and other kinds of reference, are ignored.

The order is defined as follows. Take the keys in ascending order (the default JavaScript string sort). To place a key: if it is already placed, or is currently in the middle of being placed (a cycle), do nothing; otherwise first place each of its dependencies, in ascending order, then append the key itself.

Examples (writing `ref(X)` for `{ $ref: "#/components/schemas/X" }`):

- `orderSchemas({ A: { type: "array", items: ref("B") }, B: { type: "string" } })` → `["B", "A"]`
- `orderSchemas({ A: ref("B"), B: ref("A"), C: { type: "string" } })` → `["B", "A", "C"]`
