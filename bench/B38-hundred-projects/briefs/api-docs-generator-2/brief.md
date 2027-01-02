# API docs generator core: linking, inheritance, navigation and search

Implement the pure logic that turns already-extracted symbol information into browsable reference pages. Create `src/index.ts` (you may add other files under `src/`) and export the six functions below from it. Use only the TypeScript/JavaScript standard library. Everything is pure: no files, network or clock, and inputs must not be modified.

"Code unit order" below means the order given by the `<` operator on strings (not locale-aware).

## 1. `assignAnchors(names: string[]): string[]`

Returns one page anchor per name, in the same order.

- The base slug of a name: lowercase it, replace every maximal run of characters other than `a-z` and `0-9` with a single `-` (non-ASCII letters count as "other"), then remove leading and trailing `-`. If nothing is left, the base slug is `symbol`.
- Anchors are unique. Processing names in order, each gets its base slug if no earlier name was given that anchor; otherwise the first of `base-2`, `base-3`, … that no earlier name was given.

Examples:
- `["Foo.bar", "foo bar", "$$"]` → `["foo-bar", "foo-bar-2", "symbol"]`
- `["a", "a", "a-2"]` → `["a", "a-2", "a-2-2"]`

## 2. `resolveReference(target: string, scope: string, symbols: string[]): string | null`

`symbols` holds fully qualified dotted names (`"http.Client.get"`). `scope` is the dotted name where the reference appears, or `""` for the top level.

- Trim `target`, then remove one trailing `()` if present. If the result is empty, return `null`.
- Look from the innermost scope outwards: for scope `a.b`, try `a.b.<target>`, then `a.<target>`, then `<target>`. Return the first that is in `symbols` (exact, case-sensitive), or `null` if none is.

Examples, with `symbols = ["get", "http.Client", "http.Client.get"]`:
- `resolveReference("get()", "http.Client", symbols)` → `"http.Client.get"`
- `resolveReference("get", "http", symbols)` → `"get"`
- `resolveReference("Get", "", symbols)` → `null`

## 3. `renderLinks(text: string, scope: string, symbols: string[]): { text: string; broken: string[] }`

Replaces inline link tags in a doc comment with Markdown.

- A tag is `{@link` or `{@linkcode`, then at least one whitespace character, then content containing no `}`, then `}`. Tags are processed wherever they appear (also inside backticks). All other text is unchanged.
- Trim the content. If it contains `|`, the target is the part before the first `|` and the label the part after it. Otherwise the target is everything up to the first whitespace and the label is the rest. Trim both. An empty label means the label is the target as written (including any `()`).
- If the target is empty (including when the whole content is empty), leave the tag exactly as it was.
- `{@linkcode}` wraps the label in backticks.
- A target starting with `http://` or `https://` becomes `[label](target)`.
- Any other target is resolved as in `resolveReference` with the given `scope`. If found, output `[label](#anchor)`, where the anchor is the one `assignAnchors(symbols)` gives that symbol. If not found, output just the label (still backticked for `linkcode`) and append the target, as written, to `broken`.
- `broken` is in order of appearance and keeps duplicates. No escaping of labels is done.

Examples:
- `renderLinks("See {@link get()} or {@linkcode Client|the client}.", "http.Client", ["http.Client", "http.Client.get"])` → `{ text: "See [get()](#http-client-get) or [`the client`](#http-client).", broken: [] }`
- `renderLinks("{@linkcode nope} and {@link https://x.dev  the site}", "", [])` → ``{ text: "`nope` and [the site](https://x.dev)", broken: ["nope"] }``

## 4. `listMembers(types: TypeDecl[], typeName: string): Member[]`

```ts
type TypeDecl = { name: string; extends?: string; members: { name: string; doc?: string }[] };
type Member = { name: string; doc: string; declaredIn: string; overrides: string | null };
```

Lists every member visible on a type, including inherited ones. Type names are unique.

- If no type is called `typeName`, throw an `Error`.
- Follow the `extends` chain. Stop at a parent that is not in `types`, or at a type already visited (cycles are not an error).
- Order: the type's own members in declaration order, then the parent's members not already listed, in its declaration order, and so on up the chain.
- If one type declares a name more than once, only the first declaration counts.
- `declaredIn` is the nearest type in the chain declaring the member. `overrides` is the next type further up the chain that also declares it, or `null`.
- `doc` is taken from the nearest declaration in the chain whose doc is not missing or whitespace-only, copied unchanged. If there is none, it is `""`.

Examples, with `types = [{name:"Base",members:[{name:"id",doc:"Identifier."},{name:"save"}]}, {name:"User",extends:"Base",members:[{name:"name"},{name:"id",doc:"  "}]}]`:
- `listMembers(types, "User")` → `[{name:"name",doc:"",declaredIn:"User",overrides:null}, {name:"id",doc:"Identifier.",declaredIn:"User",overrides:"Base"}, {name:"save",doc:"",declaredIn:"Base",overrides:null}]`
- `listMembers(types, "Base")` → `[{name:"id",doc:"Identifier.",declaredIn:"Base",overrides:null}, {name:"save",doc:"",declaredIn:"Base",overrides:null}]`

## 5. `buildSidebar(symbols: SidebarSymbol[]): { title: string; items: string[] }[]`

```ts
type SidebarSymbol = { name: string; kind: "class" | "interface" | "function" | "type" | "variable"; deprecated?: boolean };
```

- Groups by kind, in this order and with these titles: `Classes`, `Interfaces`, `Functions`, `Types`, `Variables`. Empty groups are omitted.
- A name appears once per group, even if listed several times (overloads). The same name under different kinds appears in each group.
- A name counts as deprecated in a group only if every entry with that name and kind has `deprecated: true`.
- Within a group, non-deprecated names come first, then deprecated ones. Each part is sorted by the lowercased name in code unit order, ties broken by the original name in code unit order.

Examples:
- `buildSidebar([{name:"run",kind:"function"},{name:"Box",kind:"class"},{name:"Add",kind:"function",deprecated:true},{name:"run",kind:"function",deprecated:true}])` → `[{title:"Classes",items:["Box"]},{title:"Functions",items:["run","Add"]}]`
- `buildSidebar([{name:"b",kind:"type"},{name:"a",kind:"type"},{name:"A",kind:"type"}])` → `[{title:"Types",items:["A","a","b"]}]`

## 6. `searchSymbols(names: string[], query: string, limit?: number): string[]`

Returns the best-matching qualified names. `limit` defaults to 10.

- If `limit` is not a non-negative integer, throw a `RangeError` (even if the query is empty).
- Trim the query. An empty query returns `[]`.
- All matching ignores case. The "short name" is the part after the last `.` (the whole name if there is none). Its "initials" are its first character followed by every later character that is `A-Z` in the original (`getHTTPClient` → `gHTTPC`).
- Each name gets the first rank below that applies; names with none are left out:
  1. short name equals the query
  2. short name starts with the query
  3. initials start with the query
  4. full qualified name contains the query
- Sort by rank, then shorter full name first, then code unit order of the full name. Remove duplicate names, then return at most `limit`.

Examples:
- `searchSymbols(["a.getClient", "a.gc", "gcHelper", "x.magc", "none"], "GC")` → `["a.gc", "gcHelper", "a.getClient", "x.magc"]`
- `searchSymbols(["http.Client", "http.Server", "http.Client"], "http.", 1)` → `["http.Client"]`
