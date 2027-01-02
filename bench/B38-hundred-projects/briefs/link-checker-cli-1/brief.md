# Core logic for a Markdown documentation broken link checker

Implement the logic in `src/index.ts` (TypeScript; you may add other files under `src/`). Use only the standard library. Everything is pure: no file system, network or clock. A documentation folder is passed in as an object mapping file paths to file contents. Paths are relative to the folder root, use `/`, have no leading slash, and contain no `.` or `..` segments (for example `guide/intro.md`).

Export the seven functions below.

## 1. `extractLinks(markdown: string): { href: string; line: number }[]`

Returns every link in a Markdown document, ordered by position (line, then left to right). `line` is 1-based. Lines end with `\n` or `\r\n`.

Three forms count:

- Inline links `[text](dest)` and images `![alt](dest)`. `dest` may be followed by whitespace and a title in double quotes, as in `[a](b.md "Title")`; the title is not part of `href`. `[a]()` gives an `href` of `""`.
- Reference definitions: a line of the form `[label]: dest` (up to 3 leading spaces), optionally followed by a quoted title. The link is reported on the definition's line. Usages such as `[text][label]` are not reported.
- Autolinks `<http://...>` and `<https://...>`. Other text in angle brackets is not a link.

`href` is `dest` exactly as written. You may assume link text never contains square brackets, and `dest` never contains spaces, parentheses or angle brackets.

Nothing inside code is a link:

- **Fenced blocks.** A fence opens with a line of at least three backticks or at least three tildes (up to 3 leading spaces; any text may follow, such as a language name). It closes with a line of the same character, at least as many of them as the opening (also up to 3 leading spaces), with only whitespace after. An unclosed fence runs to the end of the document.
- **Inline code.** Text between a pair of single backticks on the same line. An unpaired backtick is ordinary text. You may assume runs of two or more backticks do not occur outside fenced blocks and fence lines.

Examples:

- ``extractLinks('See [a](a.md) and ![i](img/p.png "P").\n<https://x.dev>')`` → `[{href:"a.md",line:1},{href:"img/p.png",line:1},{href:"https://x.dev",line:2}]`
- ``extractLinks('`[no](no.md)`\n```\n[no](no.md)\n```\n[ref]: ../b.md')`` → `[{href:"../b.md",line:5}]`

## 2. `collectAnchors(markdown: string): string[]`

Returns the anchors a document defines, in document order. Anything inside fenced blocks or inline code does not create a heading or HTML anchor.

**Headings** are lines with up to 3 leading spaces, then 1 to 6 `#`, then at least one space, then the text. (`#Title` and seven `#` are not headings.) The anchor is built from the text as follows:

1. Trim it, remove a closing run of `#` that is preceded by a space (`## Title ##` is `Title`), then trim again.
2. Replace each inline link `[t](u)` with `t`.
3. Lowercase.
4. Remove every character that is not a Unicode letter, Unicode number, space, `-` or `_`. (Backticks are simply removed here; the text inside inline code in a heading is kept.)
5. Replace each space with `-`. Runs are not collapsed.

Duplicate heading anchors get a suffix: the second `setup` becomes `setup-1`, the next `setup-2`. If a suffixed name is already used by an earlier heading, try the next number.

**HTML anchors** `<a id="x">` or `<a name="x">` (that exact shape, double quotes) add `x` unchanged. They do not affect heading suffixes. You may assume they never appear on heading lines.

Examples:

- ``collectAnchors('# Getting Started\n## API & `run()`\n## Getting Started')`` → `["getting-started","api--run","getting-started-1"]`
- ``collectAnchors('<a id="Top"></a>\n### See [the docs](d.md) ###\n```\n# no\n```')`` → `["Top","see-the-docs"]`

## 3. `resolveLink(fromPath: string, href: string)`

Classifies the link `href` found in the file `fromPath`. Never throws. Leading and trailing whitespace of `href` is ignored. Returns one of:

- `{ kind: "invalid" }`
- `{ kind: "skipped" }`
- `{ kind: "external", url: string }`
- `{ kind: "internal", path: string, fragment: string | null }`

Rules:

- An empty `href` is invalid.
- If it starts with a scheme (a letter, then letters, digits, `+`, `.` or `-`, then `:`): `http` and `https` (any case) are external, with `url` being the href as written minus the first `#` and everything after it. Any other scheme (`mailto:`, `tel:`, ...) is skipped.
- If it starts with `//`, it is external with `url` equal to `https:` plus the href, again without the fragment.
- Otherwise it is internal. The fragment is what follows the first `#`; it is `null` if there is no `#` or nothing after it. From the part before `#`, drop the first `?` and everything after it. Then percent-decode the path and the fragment; a malformed escape makes the link invalid.
- An empty path means `fromPath` itself. A path starting with `/` is relative to the folder root; any other is relative to the directory of `fromPath`. Resolve `.` and `..` segments and ignore empty segments, so trailing slashes make no difference. Going above the root is invalid. The resulting `path` has no leading or trailing slash; the root itself is `""`.

Examples:

- `resolveLink("guide/intro.md", "../api/My%20File.md?v=2#Use")` → `{kind:"internal",path:"api/My File.md",fragment:"Use"}`
- `resolveLink("guide/intro.md", "#setup")` → `{kind:"internal",path:"guide/intro.md",fragment:"setup"}`
- `resolveLink("a.md", "//cdn.dev/x#y")` → `{kind:"external",url:"https://cdn.dev/x"}`
- `resolveLink("a.md", "../x.md")` → `{kind:"invalid"}`

## 4. `matchesIgnore(href: string, patterns: string[]): boolean`

True if any pattern matches the whole of `href`. In a pattern, `*` matches any run of characters, including none and including `/`. Every other character is literal. Matching is case-sensitive.

- `matchesIgnore("http://localhost:3000/a", ["http://localhost*"])` → `true`
- `matchesIgnore("docs/a.md", ["a.md", "*.png"])` → `false`

## 5. `findBrokenLinks(files: Record<string, string>, ignore?: string[])`

Returns `{ file: string; line: number; href: string; reason: "invalid" | "missing-file" | "missing-anchor" }[]`.

- Only files whose path ends in `.md` are scanned for links. Other files can still be link targets.
- Links are found as in `extractLinks` and classified as in `resolveLink`. External and skipped links are never reported. Links whose `href` (as written) matches `ignore` (as in `matchesIgnore`) are never reported.
- An invalid link has reason `invalid`.
- An internal path refers to the file with exactly that path; failing that, to `<path>/index.md`; failing that, to `<path>/README.md` (for the root: `index.md`, then `README.md`). If none exists, the reason is `missing-file`.
- If there is a fragment and the target file ends in `.md`, the fragment must equal, case-sensitively, one of the target's anchors (as in `collectAnchors`), otherwise the reason is `missing-anchor`. Fragments on other files are not checked.
- Results are ordered by file path (plain string comparison, not locale-aware), then by position in the file. Every occurrence is reported.

Examples:

- `findBrokenLinks({"a.md":"[b](b.md#nope)\n[c](c.md)","b.md":"# Yes"})` → `[{file:"a.md",line:1,href:"b.md#nope",reason:"missing-anchor"},{file:"a.md",line:2,href:"c.md",reason:"missing-file"}]`
- `findBrokenLinks({"README.md":"[g](guide/) [x](tmp/x.md) [u](../u)","guide/index.md":""}, ["tmp/*"])` → `[{file:"README.md",line:1,href:"../u",reason:"invalid"}]`

## 6. `judgeResponse(status: number | null, attempt: number, maxRetries: number, retryAfterSeconds?: number)`

Decides what to do after requesting an external URL. `status` is the HTTP status, or `null` for a network failure or timeout. `attempt` is the number of requests made so far (1 after the first). Returns `{ verdict: "ok" }`, `{ verdict: "broken" }` or `{ verdict: "retry", delayMs: number }`, with no other properties.

- 200–399, 401 and 403 are ok (the page exists).
- `null`, 429 and 500–599 are temporary: retry if `attempt <= maxRetries`, otherwise broken.
- Every other status is broken.
- The retry delay is 1000 ms after attempt 1, doubling with each further attempt. For status 429 or 503, if `retryAfterSeconds` is given, the delay is that many seconds instead. Either way the delay is at most 30000 ms.

Examples:

- `judgeResponse(503, 3, 3)` → `{verdict:"retry",delayMs:4000}`
- `judgeResponse(404, 1, 3)` → `{verdict:"broken"}`

## 7. `formatReport(broken): string`

Takes an array shaped like the result of `findBrokenLinks`, in any order, and returns a text report with no trailing newline.

- For an empty array: `No broken links found.`
- Otherwise, one block per file, files in plain string order. A block is the file path on its own line, then one line per link: two spaces, the line number, `: `, the href, a space, and the reason in parentheses written as `invalid link`, `missing file` or `missing anchor`. Links are ordered by line number; links on the same line keep their input order. An empty href is shown as `""` (two quote characters).
- Blocks are separated by one empty line. After the last block come an empty line and a summary `N broken link(s) in M file(s)`, using `link`/`file` when the count is 1 and `links`/`files` otherwise.

Examples:

- `formatReport([])` → `"No broken links found."`
- `formatReport([{file:"b.md",line:2,href:"x",reason:"missing-file"},{file:"a.md",line:7,href:"",reason:"invalid"}])` → `"a.md\n  7: \"\" (invalid link)\n\nb.md\n  2: x (missing file)\n\n2 broken links in 2 files"`
