# Core logic for a bulk file renaming CLI

Create `src/index.ts` (TypeScript) and export the eight functions below from it. You may add other files under `src/`. Use only the standard library.

All functions are pure: they take values and return values. They never touch the file system or the clock, and they do not modify their arguments. "File name" means a bare name inside one directory, not a path.

Shared types (export them too):

```ts
type Rename = { from: string; to: string };
type Reason = "invalid-name" | "missing-source" | "duplicate-source" | "duplicate-target" | "target-exists";
type Conflict = { index: number; reason: Reason };
```

## 1. `splitName(name: string): { stem: string; ext: string }`

Splits a file name at its **last** dot. `ext` includes the dot. If there is no dot, or the last dot is the first character, `ext` is `""` and `stem` is the whole name.

- `splitName("archive.tar.gz")` → `{ stem: "archive.tar", ext: ".gz" }`
- `splitName(".env")` → `{ stem: ".env", ext: "" }`
- `splitName(".env.local")` → `{ stem: ".env", ext: ".local" }`
- `splitName("notes.")` → `{ stem: "notes", ext: "." }`

## 2. `matchGlob(pattern: string, name: string): boolean`

Tells whether the **whole** name matches the pattern, case-sensitively. `*` matches any run of characters, including none. `?` matches exactly one character. Every other character (including `.`, `[`, `(`, `+`) matches only itself; there is no escaping. One exception: if the name starts with a dot, it matches only if the pattern also starts with a literal dot.

- `matchGlob("*.jpg", "cat.jpg")` → `true`
- `matchGlob("*.jpg", "cat.JPG")` → `false`
- `matchGlob("img_?.png", "img_12.png")` → `false`
- `matchGlob("*", ".env")` → `false`
- `matchGlob(".*", ".env")` → `true`

## 3. `convertCase(text: string, style: "lower" | "upper" | "title" | "kebab" | "snake"): string`

`lower` and `upper` change the case of the whole text and nothing else.

The other three styles first break the text into words. Spaces, `_` and `-` separate words; runs of them count as one separator, and leading or trailing ones are ignored. A new word also starts where an ASCII lowercase letter or ASCII digit is immediately followed by an ASCII uppercase letter. There are no other boundaries. All other characters stay inside their word.

- `title`: each word has its first character uppercased and the rest lowercased; words are joined with one space.
- `kebab`: words lowercased, joined with `-`.
- `snake`: words lowercased, joined with `_`.

Examples:
- `convertCase("myHoliday_photo  01", "kebab")` → `"my-holiday-photo-01"`
- `convertCase("--XMLFile v2Final--", "snake")` → `"xmlfile_v2_final"`
- `convertCase("the QUICK-fox", "title")` → `"The Quick Fox"`
- `convertCase("My_File", "upper")` → `"MY_FILE"`

## 4. `expandTemplate(template: string, context: { filename: string; index: number; modified?: Date }): string`

Builds a new name from a template. `index` is a non-negative integer. Tokens:

| Token | Replaced by |
|---|---|
| `{name}` | the stem of `filename` (as in `splitName`) |
| `{ext}` | the extension of `filename` **without** the dot (may be empty) |
| `{n}` | `index` |
| `{n:W}` | `index` left-padded with zeros to width `W`, a single digit 1–9; longer numbers are not cut |
| `{date}` | `modified` as `YYYY-MM-DD` |
| `{year}`, `{month}`, `{day}` | the parts of `modified`: 4, 2 and 2 digits |

All date parts are taken in **UTC**. `{{` produces a literal `{` and `}}` a literal `}`. All other text is copied. Text inserted by a token is never expanded again.

Throw an `Error` for: any other token (including `{}`, `{n:0}`, `{n:10}`, `{Name}`); a `{` that is never closed; a single `}` outside a token; or a date token when `modified` is absent. A template without date tokens does not need `modified`.

- `expandTemplate("{name}-{n:3}.{ext}", { filename: "a.b.txt", index: 7 })` → `"a.b-007.txt"`
- `expandTemplate("{date}_{{{n:2}}}", { filename: "x", index: 123, modified: new Date("2024-03-05T23:30:00Z") })` → `"2024-03-05_{123}"`

## 5. `findConflicts(renames: Rename[], existing: string[], options?: { caseInsensitive?: boolean }): Conflict[]`

`existing` lists every file currently in the directory. Returns at most one conflict per rename, identified by its position in `renames`, in ascending index order. Renames without a problem are not listed. When several reasons apply, report the first in this order:

1. `invalid-name`: `to` is `""`, `"."` or `".."`, or contains `/` or the NUL character.
2. `missing-source`: `from` is not in `existing` (always an exact comparison).
3. `duplicate-source`: another rename has the same `from` (exact). All of them are reported.
4. `duplicate-target`: another rename has the same `to`. All of them are reported. Every rename counts here, including unchanged ones (`from === to`) and ones with other conflicts.
5. `target-exists`: some file in `existing`, other than this rename's own `from`, has the name `to`, and that file is not moving away. A file is "moving away" if it is the `from` of any rename with `from !== to` (even if that rename itself has a conflict). So swaps and chains are allowed.

With `caseInsensitive: true` (default `false`), `to` is compared ignoring case in rules 4 and 5. So renaming `a.txt` to `A.txt` is not a conflict by itself.

- `findConflicts([{from:"a",to:"b"},{from:"b",to:"a"}], ["a","b"])` → `[]`
- `findConflicts([{from:"a",to:"c"},{from:"b",to:"C"}], ["a","b"], {caseInsensitive:true})` → `[{index:0,reason:"duplicate-target"},{index:1,reason:"duplicate-target"}]`
- `findConflicts([{from:"a",to:"b"},{from:"z",to:"y"}], ["a","b"])` → `[{index:0,reason:"target-exists"},{index:1,reason:"missing-source"}]`

## 6. `orderRenames(renames: Rename[], existing: string[]): Rename[]`

Turns a conflict-free batch (you may assume `findConflicts` returns `[]`, case-sensitive) into a list of single steps which, performed one after another, never overwrite a file.

1. Renames with `from === to` are dropped. The rest are "pending", kept in input order.
2. A pending rename is **free** if its `to` is not the current `from` of any pending rename. Take the **first** free one in input order, emit it as a step, and remove it. Then look again from the start of the list.
3. If renames are pending but none is free (a cycle), take the first pending rename, emit a step moving its `from` to a temporary name, and make that temporary name its new `from`. It keeps its place in the list. Continue with rule 2.

The temporary name is the current `from` followed by `.tmpK`, where `K` is the smallest integer from 1 such that the result is not in `existing` and is not the `from` or `to` of any input rename.

- `orderRenames([{from:"a",to:"b"},{from:"b",to:"c"}], ["a","b"])` → `[{from:"b",to:"c"},{from:"a",to:"b"}]`
- `orderRenames([{from:"a",to:"b"},{from:"b",to:"a"}], ["a","b"])` → `[{from:"a",to:"a.tmp1"},{from:"b",to:"a"},{from:"a.tmp1",to:"b"}]`

## 7. `undoSteps(steps: Rename[], completed?: number): Rename[]`

Given the steps of a run and how many of them were carried out (the first `completed`; default all), returns the steps that restore the original state: those completed steps in reverse order, each with `from` and `to` swapped. Throw a `RangeError` if `completed` is not an integer from 0 to `steps.length`.

- `undoSteps([{from:"a",to:"b"},{from:"c",to:"d"}])` → `[{from:"d",to:"c"},{from:"b",to:"a"}]`
- `undoSteps([{from:"a",to:"b"},{from:"c",to:"d"}], 1)` → `[{from:"b",to:"a"}]`

## 8. `formatPreview(renames: Rename[], conflicts: Conflict[]): string`

Renders a preview. `conflicts` has the shape returned by `findConflicts` for these renames.

- One line per rename, in input order: `FROM -> TO`, where `FROM` is padded on the right with spaces to the length of the longest `from` **among the lines shown**.
- A conflicting rename's line ends with two spaces and the reason in square brackets.
- Unchanged renames (`from === to`) without a conflict get no line.
- The last line is `R to rename, U unchanged, C conflicting`: `C` counts renames with a conflict, `U` unchanged ones without a conflict, `R` all others.

Lines are joined with `\n`, with no trailing newline. If no rename gets a line, the result is just the summary line.

`formatPreview([{from:"a.txt",to:"b.txt"},{from:"long-name.txt",to:"long-name.txt"},{from:"cc.md",to:"b.txt"}], [{index:2,reason:"duplicate-target"}])` →

```
a.txt -> b.txt
cc.md -> b.txt  [duplicate-target]
1 to rename, 1 unchanged, 1 conflicting
```

`formatPreview([{from:"x",to:"x"}], [])` → `"0 to rename, 1 unchanged, 0 conflicting"`
