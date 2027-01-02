# Core logic for a release and changelog CLI

Implement the pure logic behind a tool that reads commit history, picks the next version, writes a changelog and tags a release. Reading git, reading or writing files and creating tags are out of scope: every function takes values and returns values.

Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Use only the TypeScript/JavaScript standard library. The code must run directly under Node 22's type stripping, so use no `enum`, `namespace` or constructor parameter properties, write relative imports with the `.ts` extension, and use `import type` for type-only imports.

Wherever this brief says a function throws, it throws an `Error`; the message is up to you. Returned objects have exactly the fields listed.

## Shared types

```ts
type Level = "major" | "minor" | "patch";

interface ParsedCommit {
  hash: string;
  type: string;
  scope: string | null;
  description: string;
  breaking: boolean;
  breakingNote: string | null;
}
```

## 1. `parseCommit(commit: { hash: string; message: string }): ParsedCommit | null`

Parses one commit message. Lines may end in `\n` or `\r\n`.

The first line is the header: `type(scope)!: description`.

- `type` is one or more ASCII letters. It is returned in lower case.
- `(scope)` is optional. The scope is one or more characters other than `(` and `)`, returned as written. Without it, `scope` is `null`.
- `!` is optional and comes after the scope (or after the type when there is no scope).
- Then a colon and at least one space. The description is the rest of the line with surrounding whitespace removed, and must not be empty.

If the first line does not match this form, return `null`, whatever the rest of the message says.

The commit is breaking if the header has `!`, or if any later line starts with exactly `BREAKING CHANGE:` or `BREAKING-CHANGE:` (upper case, no leading spaces). `breakingNote` is the text after the colon on the first such line that has non-blank text there, trimmed; following lines are not included. It is `null` if there is no such text.

`hash` is copied unchanged.

Examples:

```
parseCommit({ hash: "a1b2c3d4e5", message: "Feat(api): add search" })
→ { hash: "a1b2c3d4e5", type: "feat", scope: "api", description: "add search", breaking: false, breakingNote: null }

parseCommit({ hash: "ff00", message: "fix!: drop old flag\n\nBREAKING CHANGE: --old is gone" })
→ { hash: "ff00", type: "fix", scope: null, description: "drop old flag", breaking: true, breakingNote: "--old is gone" }

parseCommit({ hash: "01", message: "Merge branch 'main'" })
→ null
```

## 2. `findLatestTag(tags: string[], prefix: string): { tag: string; version: string } | null`

Finds the highest release among tag names. A release tag is exactly `prefix` followed by `X.Y.Z`, where each number is `0` or digits not starting with `0`. All other tags are ignored, including pre-releases such as `v2.0.0-rc.1`. The prefix is literal text and may be empty. Versions are compared numerically by major, then minor, then patch. `version` is the tag without the prefix. Returns `null` if there is no release tag.

```
findLatestTag(["v1.9.0", "v1.10.0", "v1.2.3"], "v")   → { tag: "v1.10.0", version: "1.10.0" }
findLatestTag(["app@0.1.0", "v3.0.0"], "app@")        → { tag: "app@0.1.0", version: "0.1.0" }
findLatestTag(["nightly", "v1.0"], "v")               → null
```

## 3. `determineBump(commits: ParsedCommit[], currentVersion: string): Level | null`

Decides how far to bump. `currentVersion` is a valid `X.Y.Z` string.

- Any breaking commit (of any type) gives `"major"`, except that while the current major number is `0` it gives `"minor"`.
- Otherwise any `feat` gives `"minor"` (also when the major number is `0`).
- Otherwise any `fix` or `perf` gives `"patch"`.
- Otherwise, including for an empty list, the result is `null`.

In these examples `<fix>` stands for a non-breaking `ParsedCommit` of type `fix`, and so on.

```
determineBump([<fix>, <feat>], "1.4.2")        → "minor"
determineBump([<breaking chore>], "0.3.0")     → "minor"
determineBump([<docs>], "1.0.0")               → null
```

## 4. `bumpVersion(version: string, level: Level): string`

Accepts `X.Y.Z` (numbers as in section 2), optionally preceded by a lower-case `v`, optionally followed by a pre-release (`-` and then one or more of ASCII letters, digits, `.` or `-`), then optionally build metadata (`+` and then one or more of the same characters). Anything else throws.

The result is a plain `X.Y.Z`: no `v`, pre-release or build metadata.

Without a pre-release, `major` gives `(X+1).0.0`, `minor` gives `X.(Y+1).0` and `patch` gives `X.Y.(Z+1)`. Build metadata alone does not change this.

With a pre-release, the base `X.Y.Z` has not been released yet, so it is returned unincremented if it already is a release of the requested level: always for `patch`; for `minor` when `Z` is 0; for `major` when both `Y` and `Z` are 0. Otherwise it is incremented as above.

```
bumpVersion("v1.4.2", "minor")        → "1.5.0"
bumpVersion("2.0.0-rc.1", "major")    → "2.0.0"
bumpVersion("1.2.3-beta", "minor")    → "1.3.0"
```

## 5. `renderRelease(commits: ParsedCommit[], options: { version: string; date: string; repoUrl?: string }): string`

Renders the Markdown section for one release. `version` and `date` are inserted as given.

The first line is `## <version> (<date>)`. Then come these sections, in this order, each only if it has entries:

1. `### Breaking Changes`: every breaking commit of any type. The entry text is `breakingNote`, or the description if the note is `null`.
2. `### Features`: type `feat`.
3. `### Bug Fixes`: type `fix`.
4. `### Performance`: type `perf`.

In sections 2–4 the entry text is the description. A breaking `feat`, `fix` or `perf` appears both under Breaking Changes and in its type's section. Other types appear only if breaking.

Within a section, entries without a scope come first, followed by scoped entries ordered by scope using plain string comparison (so `Z` sorts before `a`). Ties keep input order.

An entry is `- <text> (<ref>)`, or `- **<scope>:** <text> (<ref>)` with a scope. `<ref>` is the first 7 characters of the hash (all of it if shorter). If `repoUrl` is given and not empty, `<ref>` is instead the link `[<short>](<repoUrl>/commit/<full hash>)`, where `<short>` is those same characters, with any trailing `/` removed from `repoUrl` first.

Layout: one blank line between the title and the first section, between a section heading and its first entry, and between sections. Entries in a section are on consecutive lines. Lines are joined with `\n` and there is no trailing newline. If there are no sections, the body is the single line `No notable changes.` (after the title and a blank line).

```
renderRelease(
  [
    { hash: "1111111aaa", type: "fix", scope: null, description: "handle empty log", breaking: false, breakingNote: null },
    { hash: "2222222bbb", type: "feat", scope: "cli", description: "add --dry-run", breaking: false, breakingNote: null },
  ],
  { version: "1.3.0", date: "2027-01-02" },
)
→ "## 1.3.0 (2027-01-02)\n\n### Features\n\n- **cli:** add --dry-run (2222222)\n\n### Bug Fixes\n\n- handle empty log (1111111)"

renderRelease([], { version: "1.0.1", date: "2027-02-01" })
→ "## 1.0.1 (2027-02-01)\n\nNo notable changes."
```

## 6. `updateChangelog(existing: string, section: string, version: string): string`

Returns the new changelog text with `section` (a rendered release) added as the newest release.

- Convert `\r\n` to `\n` in `existing`, and remove trailing whitespace from `section`.
- If `existing` is empty or only whitespace, the result is `# Changelog`, a blank line, the section and a final newline.
- If `existing` already has a line that is `## <version>` or starts with `## <version> ` (with a space after the version), throw. So `1.2.1` does not clash with `1.2.10`.
- Otherwise the section goes immediately before the first line starting with `## `. The text before that line (the preamble), the section, and the text from that line onwards are separated by exactly one blank line each. Trailing whitespace is removed from the preamble and from the older releases. If the preamble is empty, the result starts with the section.
- If there is no line starting with `## `, the section goes at the end, one blank line after the existing text (trailing whitespace removed).
- The result always ends with exactly one newline.

```
updateChangelog("", "## 1.0.0 (d)\n\n- a", "1.0.0")
→ "# Changelog\n\n## 1.0.0 (d)\n\n- a\n"

updateChangelog("# Log\n## 1.0.0 (d)\n\n- a\n", "## 1.1.0 (e)\n\n- b", "1.1.0")
→ "# Log\n\n## 1.1.0 (e)\n\n- b\n\n## 1.0.0 (d)\n\n- a\n"
```

## 7. `parseArgs(argv: string[]): { releaseAs: Level | null; dryRun: boolean; tag: boolean; tagPrefix: string }`

Parses the command-line arguments (without the node and script paths).

| Argument | Effect | Default |
|---|---|---|
| `--release-as <level>` or `--release-as=<level>` | sets `releaseAs` | `null` |
| `--dry-run` or `-n` | `dryRun: true` | `false` |
| `--no-tag` | `tag: false` | `true` |
| `--tag-prefix <text>` or `--tag-prefix=<text>` | sets `tagPrefix` | `"v"` |

A repeated option takes its last value. In the two-argument form the next argument is the value; it is an error if there is none or if it starts with `-`. An empty value is allowed for the tag prefix. The function throws for a missing value, a level other than `major`, `minor` or `patch`, and any other argument (including positional arguments and `--dry-run=true`).

```
parseArgs([])
→ { releaseAs: null, dryRun: false, tag: true, tagPrefix: "v" }

parseArgs(["-n", "--release-as", "minor", "--tag-prefix="])
→ { releaseAs: "minor", dryRun: true, tag: true, tagPrefix: "" }
```
