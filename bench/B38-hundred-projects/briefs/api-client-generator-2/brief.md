# Core logic for a typed API client generator

Create `src/index.ts` (you may add other files under `src/`) exporting the seven functions below. Use TypeScript and only the standard library. All functions are pure and must not modify their arguments.

## 1. `serializeQuery(params: QueryParam[]): string`

```
QueryParam = {
  name: string;
  value: Primitive | Primitive[] | Record<string, Primitive | null | undefined> | null | undefined;
  style?: "form" | "spaceDelimited" | "pipeDelimited" | "deepObject";
  explode?: boolean;
}
Primitive = string | number | boolean
```

Builds a query string, without a leading `?`. Pieces are joined with `&`, following the order of `params`, then array order or object key order.

- `style` defaults to `"form"`. `explode` defaults to `true` for `form` and `false` for every other style.
- Names, values and object keys are percent-encoded (UTF-8, uppercase hex): every character except `A-Z a-z 0-9 - _ . ~` is encoded. Delimiters and brackets added by the serializer are written as stated here.
- A parameter whose value is `undefined` or `null` is left out, as is an empty array. Object properties that are `undefined` or `null` are ignored; an object with no remaining properties is left out. An empty string is kept (`q=`).
- `form`, primitive: `name=value`.
- `form`, array: exploded gives `name=a&name=b`; not exploded gives `name=a,b`.
- `form`, object: exploded gives `k1=v1&k2=v2` (the parameter name is not used); not exploded gives `name=k1,v1,k2,v2`.
- `spaceDelimited` and `pipeDelimited`: a non-exploded array is joined with `%20` or a literal `|` respectively. Exploded arrays and primitives behave as in `form`. An object throws a `TypeError`.
- `deepObject`: an object gives `name[k1]=v1&name[k2]=v2`, whatever `explode` says. An array or primitive throws a `TypeError`.
- Values that are left out (see above) never cause a `TypeError`.

Examples:
- `[{name:"q",value:"a b!"},{name:"id",value:[1,2]}]` → `"q=a%20b%21&id=1&id=2"`
- `[{name:"f",value:{a:"x",b:true},style:"deepObject"},{name:"t",value:["x","y"],style:"pipeDelimited"}]` → `"f[a]=x&f[b]=true&t=x|y"`

## 2. `selectMediaType(types: string[]): { mediaType: string; kind: Kind } | null`

`Kind = "json" | "form" | "multipart" | "text" | "binary"`

Picks the media type the client will use. To classify an entry, take the part before any `;`, trim it and lowercase it:
- `application/json`, or anything ending in `+json`: `json`
- `application/x-www-form-urlencoded`: `form`
- starting with `multipart/`: `multipart`
- starting with `text/`: `text`
- anything else: `binary`

Preference, best first: `application/json`, other `+json` types, `form`, `multipart`, `text`, `binary`. Among equals the earlier entry wins. `mediaType` is the chosen entry exactly as given. An empty list returns `null`.

Examples:
- `["text/plain", "application/problem+json", "Application/JSON; charset=utf-8"]` → `{ mediaType: "Application/JSON; charset=utf-8", kind: "json" }`
- `["image/png", "multipart/form-data"]` → `{ mediaType: "multipart/form-data", kind: "multipart" }`

## 3. `classifyResponses(responses: Record<string, string | null>): { success: string; error: string }`

Keys are a status code (`100`–`599`), a range (`1XX`–`5XX`, the X's in either case) or `default`. Any other key throws an `Error`. Values are a type name, or `null` for a response without a body, which counts as the type `void`.

- Codes and ranges starting with `2` are successes; all other codes and ranges are errors.
- `default` is an error if there is at least one `2xx` code or `2XX` range, and a success otherwise.
- Each result is the distinct type names of its group joined with ` | `. Order them by response key: codes ascending, then ranges ascending, then `default`; a repeated type stays at its first position.
- With no responses in a group, `success` is `"void"` and `error` is `"never"`.

Examples:
- `{ "200": "User", "204": null, "404": "Problem", default: "Problem" }` → `{ success: "User | void", error: "Problem" }`
- `{ default: "Pet" }` → `{ success: "Pet", error: "never" }`

## 4. `mergeAllOf(schemas: ObjectSchema[]): ObjectSchema`

```
ObjectSchema = {
  properties?: Record<string, { type: string; nullable?: boolean }>;
  required?: string[];
  additionalProperties?: boolean;
  allOf?: ObjectSchema[];
}
```

Flattens a list of `allOf` members into one schema. A member with its own `allOf` contributes those nested members first (recursively), then its own fields.

- The result always has `properties` and `required` (possibly empty) and never has `allOf`.
- Properties are ordered by first appearance. A property defined more than once must have the same `type` string each time, otherwise throw an `Error` whose message contains the property name.
- A merged property is nullable only if every definition has `nullable: true`. Include `nullable: true` then; otherwise omit the `nullable` key.
- `required` is the union in order of first appearance, without duplicates. Names with no property definition are kept.
- `additionalProperties` is `false` if any schema says `false`; otherwise `true` if any says `true`; otherwise the key is absent.

Examples:
- `[{properties:{id:{type:"string"}},required:["id"]},{properties:{age:{type:"number"}},additionalProperties:false}]` → `{properties:{id:{type:"string"},age:{type:"number"}},required:["id"],additionalProperties:false}`
- `[{allOf:[{properties:{a:{type:"string",nullable:true}}}],required:["a"]},{properties:{a:{type:"string"}}}]` → `{properties:{a:{type:"string"}},required:["a"]}`

## 5. `discriminatedUnion(input: { propertyName: string; variants: string[]; mapping?: Record<string, string> }): string`

Emits the TypeScript type for a discriminated `oneOf`. Entries of `variants` and values of `mapping` are schema names or references of the form `#/components/schemas/Name`; both forms mean schema `Name`. Schema names are valid identifiers.

- A variant's discriminator values are all the `mapping` keys pointing to it, in `Object.keys` order. A variant with none uses its schema name.
- Each variant, in input order, becomes `(Name & { prop: "v1" | "v2" })`; variants are joined with ` | `. Parentheses are used even for a single variant.
- String values are written as `JSON.stringify` writes them. The property name is written bare if it matches `^[A-Za-z_$][A-Za-z0-9_$]*$`, otherwise as `JSON.stringify` writes it.
- Throw an `Error` if a mapping value is not one of the variants, if a schema appears twice in `variants`, or if a variant that needs its schema name as its value finds that name already used as a mapping key (which then belongs to another variant).
- No variants (and no mapping) gives `"never"`.

Examples:
- `{propertyName:"kind",variants:["#/components/schemas/Cat","Dog"],mapping:{dog:"Dog",puppy:"#/components/schemas/Dog"}}` → `'(Cat & { kind: "Cat" }) | (Dog & { kind: "dog" | "puppy" })'`
- `{propertyName:"pet-type",variants:["Fish"]}` → `'(Fish & { "pet-type": "Fish" })'`

## 6. `orderSchemas(deps: Record<string, string[]>): { order: string[]; recursive: string[] }`

Each key is a schema name; its array lists the schemas it references (duplicates allowed). Decides the order of type declarations.

- A reference to a name that is not a key throws an `Error` whose message contains that name.
- Schemas that can reach each other through references form a group (a schema in no cycle is a group on its own). Each group is emitted contiguously, its members sorted.
- A group is ready when every other group it references has been emitted. Repeatedly emit, among the ready groups, the one whose smallest member is smallest.
- `recursive` lists, sorted, every schema that can reach itself, including through a direct self-reference.
- "Sorted" and "smallest" mean default JavaScript string order (so `"Z"` comes before `"a"`).

Examples:
- `{ User: ["Address"], Address: [], Admin: ["User"] }` → `{ order: ["Address","User","Admin"], recursive: [] }`
- `{ A: ["C"], C: ["B"], B: ["C"], D: ["D"] }` → `{ order: ["B","C","A","D"], recursive: ["B","C","D"] }`

## 7. `formatDocComment(doc: Doc, indent: number): string`

`Doc = { summary?: string; description?: string; deprecated?: boolean; params?: { name: string; description?: string }[] }`

Emits a JSDoc comment.

- `summary` and `description` are split into lines on `\r\n`, `\n` or `\r`. Trailing whitespace is removed from each line, then blank lines at the start and end of the text are removed. Inner blank lines and leading indentation of lines are kept.
- If the cleaned description equals the cleaned summary, it is dropped.
- Each param with a non-blank description becomes one line `@param name text`, where each run of whitespace (including newlines) in the description is collapsed to one space and the ends are trimmed. Other params are omitted. Params keep their order.
- `deprecated: true` adds the line `@deprecated` after the params.
- The content has up to three blocks (summary, description, tags). Non-empty blocks are separated by one blank line.
- Every `*/` in the content is written as `*\/`.
- No content gives `""`. Exactly one content line gives `/** line */`. Otherwise the output is `/**`, one ` * line` per content line (blank lines are just ` *`), then ` */`.
- Every output line is prefixed with `indent` spaces. Lines are joined with `\n`, with no trailing newline.

Examples:
- `({ summary: "Get a user." }, 2)` → `"  /** Get a user. */"`
- `({ summary: "List", description: "All of them.", params: [{name:"limit",description:"Max\n items"}], deprecated: true }, 0)` → `"/**\n * List\n *\n * All of them.\n *\n * @param limit Max items\n * @deprecated\n */"`
