# Web clipper: preparing a clip for the notes service

Implement the logic that turns a captured page into a note. Create `src/index.ts` (TypeScript), exporting the six functions below. Use only the language's standard library (including the built-in WHATWG `URL`). All functions are pure and must not modify their arguments.

In this document, "whitespace" means what `\s` matches in a JavaScript regular expression.

## 1. `canonicalizeUrl(url: string): string`

Returns the address stored with the note.

- Parse `url` as an absolute URL by the WHATWG standard. If it cannot be parsed, or its scheme is not `http` or `https`, throw a `TypeError`.
- The result uses the standard's serialisation (lower-case scheme and host, default port dropped, an empty path becomes `/`, and so on).
- Remove any username and password, and remove the fragment (`#...`).
- Remove tracking query parameters. A parameter's name is the text of its `&`-separated segment before the first `=` (the whole segment if there is no `=`). It is tracking if, ignoring case, the name starts with `utm_` or equals `fbclid`, `gclid`, `mc_cid` or `mc_eid`.
- Other parameters keep their order and their text as serialised by the parser (do not re-encode them). Empty segments (as in `a=1&&b=2`) are dropped. If no parameters remain, there is no `?`.
- The path, including any trailing slash, is otherwise left alone.

Examples:

- `"HTTPS://User:pw@Example.COM:443/a/?utm_source=x&id=7&FBCLID=abc#top"` → `"https://example.com/a/?id=7"`
- `"http://example.com?gclid=1"` → `"http://example.com/"`
- `"https://example.com/s?q=a%20b&&flag&ref=utm_x"` → `"https://example.com/s?q=a%20b&flag&ref=utm_x"`

## 2. `cleanTitle(title: string, siteName: string, url: string): string`

Returns the note's title.

1. In both `title` and `siteName`, replace each run of whitespace with one space and trim.
2. If `siteName` is not empty and the title ends with a separator followed by the site name (compared ignoring case), remove that separator and site name. The separators are exactly ` | `, ` - `, ` – ` (en dash), ` — ` (em dash) and ` · ` (middle dot), each with one space on both sides. Remove at most one such suffix. A title that merely equals the site name, or has it at the start, is not changed.
3. If the title is now empty, use the host name of `url` with one leading `www.` removed. If `url` cannot be parsed or has no host name, use `Untitled`.
4. If the result is longer than 100 characters (Unicode code points), keep the first 99, trim trailing whitespace, and append `…` (U+2026).

Examples:

- `("  How to  bake - Food Blog ", "food blog", "https://food.example/x")` → `"How to bake"`
- `("A | Site | Site", "Site", "https://site.example/")` → `"A | Site"`
- `("   ", "Site", "https://www.example.org/page")` → `"example.org"`
- `("", "", "not a url")` → `"Untitled"`

## 3. `normalizeTags(input: string): string[]`

Turns what the user typed in the tag box into a list of tags.

- Tags are separated by commas or newlines.
- For each piece: trim it, remove all leading `#` characters, trim again, convert to lower case, and replace each run of whitespace with one `-`.
- Drop empty tags. Drop repeats, keeping the first occurrence.
- Return at most the first 10 tags that remain.

Examples:

- `"#Web Dev, reading,, web  dev\n##TS"` → `["web-dev", "reading", "ts"]`
- `" , # ,"` → `[]`
- `"c#, # a"` → `["c#", "a"]`

## 4. `renderTemplate(template: string, values: Record<string, string>): string`

Fills in the user's note template.

- A placeholder is `{{name}}` or `{{name|fallback}}`. `name` is one or more ASCII letters, digits or underscores, and may have whitespace around it inside the braces. `fallback` is any (possibly empty) run of characters other than `{` and `}`.
- A placeholder is replaced by `values[name]` if `values` has that name as its own property and the value is not the empty string. Otherwise it is replaced by the fallback, exactly as written (not trimmed), or by nothing if there is no fallback.
- Names are case-sensitive.
- Inserted values and fallbacks are not processed again.
- Any other text, including malformed placeholders, is left unchanged.

Examples:

- `("# {{title}}\n{{ url }}", {title: "Hi", url: "https://a.example/"})` → `"# Hi\nhttps://a.example/"`
- `("by {{author| unknown }}{{missing}}.", {author: ""})` → `"by  unknown ."`
- `("{{a}} {{bad name}} {x}", {a: "{{b}}", b: "no"})` → `"{{b}} {{bad name}} {x}"`

## 5. `splitNote(body: string, maxLength: number): string[]`

The notes service limits note size, so long bodies are split into parts.

- Throw a `RangeError` if `maxLength` is not an integer of at least 1.
- All lengths are counted in Unicode code points, and a code point is never cut in half.
- First turn every `\r\n` into `\n`. Paragraphs are separated by one or more blank lines (lines that are empty or hold only whitespace). Trim each paragraph and drop empty ones. A single newline stays inside its paragraph.
- Fill parts in order: add the next paragraph to the current part, joined by `\n\n`, if the part stays within `maxLength`; otherwise finish the current part and start a new one.
- A paragraph longer than `maxLength` never joins the current part: finish that part first. Then cut pieces off the paragraph while what is left is longer than `maxLength`. Cut at the last whitespace character that leaves a piece of at most `maxLength` characters before it; trim the end of the piece and the start of the rest. If there is no such whitespace, cut after exactly `maxLength` characters. What is left at the end becomes the current part, so following paragraphs may join it.
- A body with no paragraphs gives `[]`.

Examples:

- `("aaa\n\nbbb\n \n\ncccccc", 8)` → `["aaa\n\nbbb", "cccccc"]`
- `("hello big world\n\nok", 9)` → `["hello big", "world\n\nok"]`
- `("abcdefgh", 3)` → `["abc", "def", "gh"]`

## 6. `mergeHighlights(text: string, highlights: Highlight[]): Passage[]`

Combines the user's selections on a page into the passages to quote. Export both types:

- `Highlight` is `{ start: number; end: number; note?: string }`
- `Passage` is `{ start: number; end: number; text: string; notes: string[] }`

Rules:

- `start` and `end` are integer string indices into `text`; `end` is exclusive.
- Clamp both to the range 0 to `text.length`. Then discard any highlight with `start >= end` (its note is discarded too).
- Order the rest by `start`, then `end`, then their original order.
- Merge a highlight into the preceding passage if it overlaps it, touches it, or only whitespace lies between them. The passage covers everything from its first start to its furthest end.
- A passage's `text` is that slice of `text`. Its `notes` are the notes of its highlights in the order above, each trimmed, without empty ones or repeats.
- Passages are returned in page order.

Examples:

- `("The quick brown fox", [{start: 10, end: 15, note: "colour"}, {start: 4, end: 9, note: " speed "}])` → `[{start: 4, end: 15, text: "quick brown", notes: ["speed", "colour"]}]`
- `("abcdef", [{start: 4, end: 99}, {start: -5, end: 2}, {start: 3, end: 3, note: "x"}])` → `[{start: 0, end: 2, text: "ab", notes: []}, {start: 4, end: 6, text: "ef", notes: []}]`
