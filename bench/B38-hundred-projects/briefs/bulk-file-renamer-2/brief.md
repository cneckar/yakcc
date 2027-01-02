# Core logic for a bulk file renamer: sorting, selecting, cleaning, ordering and undoing

Implement seven pure functions in `src/index.ts`, exported by name. Use only the TypeScript/JavaScript standard library. Nothing touches the file system: file names are plain strings, and a "directory" is a list of the names in it. Names are compared case-sensitively unless a rule says otherwise. A "character" means one UTF-16 code unit.

## 1. `splitName(name: string): { stem: string; ext: string }`

Splits a file name (no path separators) at its **last** dot. `ext` does not include the dot. If there is no dot, or the last dot is the first character or the final character of the name, then `stem` is the whole name and `ext` is `""`.

- `splitName("archive.tar.gz")` → `{ stem: "archive.tar", ext: "gz" }`
- `splitName(".gitignore")` → `{ stem: ".gitignore", ext: "" }`
- `splitName("notes.")` → `{ stem: "notes.", ext: "" }`

## 2. `compareNatural(a: string, b: string): -1 | 0 | 1`

A "natural" order, usable as a sort comparator.

- Cut each string into maximal runs of ASCII digits and maximal runs of other characters.
- Compare the runs pairwise from the left. Two digit runs compare by numeric value (they may be longer than any safe integer). Two non-digit runs compare by their lowercased forms, in plain code-unit order (a proper prefix comes first). A digit run comes before a non-digit run.
- If all paired runs are equal, the string with fewer runs comes first.
- If they are still equal (they differ only in letter case or leading zeros), compare the original strings in plain code-unit order. `0` is returned only for identical strings.

Examples:
- `compareNatural("img2.png", "img10.png")` → `-1`
- `compareNatural("b1", "A1")` → `1`
- `compareNatural("a01", "a1")` → `-1`

## 3. `matchGlob(pattern: string, name: string): boolean`

Tests whether the pattern matches the **whole** name, case-sensitively.

- `*` matches any run of characters, including none. `?` matches exactly one character.
- `[...]` matches one character from a set. A `!` straight after `[` negates the set. The set needs at least one member, so a `]` in the first member position is an ordinary member, and the next `]` after it closes the set. `x-y` inside a set is an inclusive range by code unit; a `-` that is the first or last member is literal. A reversed range such as `z-a` contains nothing.
- A `[` with no closing `]` is a literal `[`, and what follows is read as normal pattern text.
- Every other character, including `\`, `{` and `}`, matches only itself.
- If the name starts with `.`, that first dot can only be matched by a literal `.` in the pattern, not by `*`, `?` or a set.

Examples:
- `matchGlob("IMG_??.[jp][pn]g", "IMG_07.jpg")` → `true`
- `matchGlob("*.txt", ".hidden.txt")` → `false`
- `matchGlob("file[!0-9]", "file7")` → `false`

## 4. `convertCase(stem: string, style: "lower" | "upper" | "title" | "kebab" | "snake" | "camel"): string`

`lower` and `upper` change the case of the whole string and leave everything else as it is.

The other styles first break the string into words:
- Spaces, `_`, `-` and `.` separate words. Runs of them, and leading or trailing ones, produce no empty words.
- A new word also starts at an ASCII uppercase letter that follows an ASCII lowercase letter or digit (`file2Name` → `file2`, `Name`).
- A new word also starts at an ASCII uppercase letter that follows another ASCII uppercase letter and is followed by an ASCII lowercase letter (`HTMLParser` → `HTML`, `Parser`).

Then:
- `kebab`: words lowercased, joined with `-`.
- `snake`: words lowercased, joined with `_`.
- `title`: each word gets an uppercase first character and lowercase rest, joined with a single space.
- `camel`: first word lowercased, later words capitalised as in `title`, joined with nothing.

If there are no words, the result is `""`. Any other `style` value throws an `Error`.

Examples:
- `convertCase("myHTMLParser_v2", "kebab")` → `"my-html-parser-v2"`
- `convertCase("  holiday--PHOTOS ", "title")` → `"Holiday Photos"`
- `convertCase("Big red.dog", "camel")` → `"bigRedDog"`
- `convertCase("My File", "upper")` → `"MY FILE"`

## 5. `sanitizeName(name: string, options?: { replacement?: string; maxLength?: number }): string`

Makes a name portable across operating systems. Defaults: `replacement` is `"_"`, `maxLength` is `255`.

Invalid options: a `maxLength` that is not a positive integer throws a `RangeError`. A `replacement` containing any forbidden character (step 1) throws an `Error`. An empty replacement is allowed.

Apply these steps in order, once each:
1. Replace every forbidden character with `replacement`, one replacement per character. Forbidden: `< > : " / \ | ? *` and the control characters U+0000 to U+001F.
2. Remove all trailing spaces and dots. Leading ones stay.
3. Look at the part before the first dot (the whole name if there is no dot). If it equals, ignoring case, `CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9` or `LPT1`–`LPT9`, insert `replacement` right after that part.
4. If the name is now empty, it becomes `"unnamed"`.
5. If the name is longer than `maxLength`: split it as `splitName` does. If there is an extension and `"." + ext` is shorter than `maxLength`, cut characters from the end of the stem so the total is exactly `maxLength`. Otherwise keep the first `maxLength` characters of the whole name.

Examples:
- `sanitizeName("a<b>:c.txt")` → `"a_b__c.txt"`
- `sanitizeName("con.tar.gz")` → `"con_.tar.gz"`
- `sanitizeName("abcdefgh.jpg", { maxLength: 8 })` → `"abcd.jpg"`
- `sanitizeName("what?. ", { replacement: "" })` → `"what"`

## 6. `orderRenames(renames: { from: string; to: string }[], existing: string[]): { from: string; to: string }[]`

Turns a set of renames that are meant to happen "all at once" in one directory into a list of single steps that can be run one after another without ever overwriting a file. `existing` lists the names currently in the directory. The inputs must not be modified.

First, drop every entry where `from === to`. Then validate the remaining entries, throwing an `Error` whose message contains the given code:
- `duplicate-source`: two entries have the same `from`.
- `missing-source`: a `from` is not in `existing`.
- `duplicate-target`: two entries have the same `to`.
- `target-exists`: a `to` is in `existing` and is not the `from` of any remaining entry.

Then build the steps. Keep the pending renames in their input order and repeat until none remain:
- Take the first pending rename whose `to` is not currently occupied, emit it as a step, and remove it. Then start again from the first pending rename.
- If no pending rename can run, take the first pending one and emit a step that moves its `from` to a temporary name. That pending rename stays in the same position, now with the temporary name as its `from`.

The temporary name is `<from>.tmpN`, where `N` is the smallest positive integer for which the name is neither currently occupied nor the `to` of any entry.

"Currently occupied" means the directory contents after all steps emitted so far.

Examples:
- `orderRenames([{from:"a",to:"b"},{from:"b",to:"c"}], ["a","b"])` → `[{from:"b",to:"c"},{from:"a",to:"b"}]`
- `orderRenames([{from:"a",to:"b"},{from:"b",to:"a"}], ["a","b"])` → `[{from:"a",to:"a.tmp1"},{from:"b",to:"a"},{from:"a.tmp1",to:"b"}]`

## 7. `planUndo(journal: { from: string; to: string }[], existing: string[]): { steps: { from: string; to: string }[]; skipped: { from: string; to: string; reason: "missing" | "occupied" }[] }`

`journal` lists the rename steps that were carried out, oldest first (no entry has `from === to`). `existing` is what the directory contains now, which may have changed since. The inputs must not be modified.

Go through the journal from newest to oldest, keeping track of the directory contents as the undo steps so far would leave them. For each entry:
- if its `to` is not present, add the entry to `skipped` with reason `"missing"`;
- otherwise, if its `from` is present, add it to `skipped` with reason `"occupied"`;
- otherwise add the step `{ from: entry.to, to: entry.from }` to `steps`.

`skipped` entries keep the journal's own `from` and `to`. Both lists are in processing order (newest first). Skipping one entry does not stop the rest.

Examples:
- `planUndo([{from:"a",to:"b"},{from:"b",to:"c"}], ["c"])` → `{ steps: [{from:"c",to:"b"},{from:"b",to:"a"}], skipped: [] }`
- `planUndo([{from:"x",to:"y"},{from:"p",to:"q"}], ["y","x"])` → `{ steps: [], skipped: [{from:"p",to:"q",reason:"missing"},{from:"x",to:"y",reason:"occupied"}] }`
