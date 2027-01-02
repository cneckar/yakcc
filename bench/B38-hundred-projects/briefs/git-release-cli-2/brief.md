# Release CLI core: log parsing, reverts, versions, changelog and manifest updates

Implement the pure logic behind a release tool, in TypeScript, in `src/index.ts`. Use only the standard library. Every function takes values and returns values: no file, network, git or clock access, and no mutation of arguments. "Throws" means throwing an `Error` (or a subclass); messages are not specified.

## Shared definitions

A **version** is `MAJOR.MINOR.PATCH`, optionally followed by `-CHANNEL.N` (a **prerelease**; without it the version is **stable**).
- `MAJOR`, `MINOR`, `PATCH` are non-negative integers without leading zeros (`0` itself is fine).
- `CHANNEL` is one or more lowercase letters `a`–`z`.
- `N` is a positive integer (1 or more) without leading zeros.

Nothing else is a version: no `v` prefix, no build metadata, no surrounding spaces.

**Precedence:** compare major, then minor, then patch, as numbers. With equal numbers, a stable version is higher than any prerelease. Two prereleases compare by channel name alphabetically (`alpha` < `beta` < `rc`), then by `N` as a number.

```ts
export interface Commit { hash: string; subject: string; body: string }
```

## 1. `parseLog(raw: string): Commit[]`

Parses git log output in which each record is `hash US subject US body RS`, where `US` is `\x1f` and `RS` is `\x1e`.
- Split the input on `RS`. Pieces that are empty or only whitespace are ignored. The last record need not end in `RS`.
- Remove any line breaks (`\r`, `\n`) at the start of a piece (git adds them between records).
- The first two `US` characters separate the fields; any further `US` belongs to the body. A piece with fewer than two `US` throws.
- `hash` must be 7 to 40 characters from `0-9a-f`, otherwise throw.
- `subject` is trimmed.
- `body` has every `\r\n` replaced by `\n`, then is trimmed. It may be empty.
- Record order is preserved.

```ts
parseLog("abc1234\x1ffix: a\x1f\x1e\ndef5678\x1f feat: b \x1fline 1\r\nline 2\n\x1e\n")
// [{ hash: "abc1234", subject: "fix: a", body: "" },
//  { hash: "def5678", subject: "feat: b", body: "line 1\nline 2" }]

parseLog("0123456\x1fs\x1fx\x1fy")
// [{ hash: "0123456", subject: "s", body: "x\x1fy" }]
```

## 2. `cancelReverts(commits: Commit[]): Commit[]`

Removes commits that were reverted within the same range. `commits` is ordered **newest first**.
- A commit is a revert if its body has one or more lines that, after trimming the line, are exactly `This reverts commit <ref>.`, where `<ref>` is 7 to 40 characters from `0-9a-f`. The subject plays no part.
- The target of a `<ref>` is the first commit that is older than the revert (later in the array), has not been removed, and whose hash starts with `<ref>`.
- Process commits from newest to oldest. A commit that has already been removed has no effect as a revert.
- If **every** ref in a revert has a target, remove the revert and all its targets. Otherwise that revert removes nothing. Several refs resolving to the same commit are fine.
- The remaining commits are returned in their original order.

So reverting a revert brings the original commit back into the release.

```ts
const a  = { hash: "aaaaaaa111", subject: "feat: x", body: "" };
const r1 = { hash: "bbbbbbb222", subject: 'Revert "feat: x"', body: "This reverts commit aaaaaaa111." };
const r2 = { hash: "ccccccc333", subject: 'Reapply "feat: x"', body: "This reverts commit bbbbbbb222." };

cancelReverts([r1, a])      // []
cancelReverts([r2, r1, a])  // [a]
```

## 3. `latestRelease(tags: string[], options: { prefix: string; includePrereleases?: boolean }): { tag: string; version: string } | null`

Finds the highest release among tag names, which come in no particular order.
- A tag counts only if it starts with `prefix` (case-sensitive; may be empty) and everything after the prefix is a version. Other tags are ignored.
- Prereleases are ignored unless `includePrereleases` is `true` (default `false`).
- Return the tag with the highest precedence, with `version` being the tag minus the prefix, or `null` if no tag counts.

```ts
latestRelease(["v1.9.0", "v1.10.0", "v2.0.0-rc.1", "nightly"], { prefix: "v" })
// { tag: "v1.10.0", version: "1.10.0" }
latestRelease(["v1.9.0", "v1.10.0", "v2.0.0-rc.1"], { prefix: "v", includePrereleases: true })
// { tag: "v2.0.0-rc.1", version: "2.0.0-rc.1" }
latestRelease(["api@1.0.0"], { prefix: "web@" })  // null
```

## 4. `nextVersion(current: string | null, level: "major" | "minor" | "patch", channel?: string): string`

Computes the version to release. Passing `channel` asks for a prerelease on that channel; omitting it asks for a stable release. Throws if `current` is neither `null` nor a version, or if `channel` is given and is not a valid channel name.

**Bumping** `X.Y.Z`: `major` gives `(X+1).0.0`, `minor` gives `X.(Y+1).0`, `patch` gives `X.Y.(Z+1)`.

- `current` is `null` (first release): the numbers are `0.1.0` whatever the level. With a channel, append `-channel.1`.
- `current` is stable: bump it. With a channel, append `-channel.1`.
- `current` is a prerelease `X.Y.Z-c.N`: its numbers are a pending release, which may already be big enough for `level`. It is big enough for `patch` always, for `minor` if `Z` is 0, and for `major` if `Y` and `Z` are both 0. If big enough, keep `X.Y.Z`; otherwise bump `X.Y.Z` by `level`. Then:
  - no channel: return the numbers alone;
  - numbers kept and `channel` equals `c`: `X.Y.Z-c.(N+1)`;
  - numbers kept and `channel` is alphabetically before `c`: throw (the version would go backwards);
  - otherwise: the numbers followed by `-channel.1`.

```ts
nextVersion("1.4.2", "minor")                // "1.5.0"
nextVersion("1.4.2", "major", "beta")        // "2.0.0-beta.1"
nextVersion("1.5.0-beta.2", "patch", "beta") // "1.5.0-beta.3"
nextVersion("1.5.0-beta.2", "major")         // "2.0.0"
```

## 5. `insertRelease(changelog: string, version: string, section: string): string`

Puts a release entry into a Markdown changelog.
- In both `changelog` and `section`, first replace every `\r\n` with `\n`.
- A **release heading** is a line starting with `## ` (`###` lines are not). Its **name** is the text after `## `: if that begins with `[`, the text between it and the first `]`; otherwise the text up to the first space or the end of the line.
- The changelog consists of a preamble (everything before the first release heading) followed by entries (each runs from a release heading up to the next one).
- `section` is the new entry. Its first line must be a release heading whose name equals `version` exactly, otherwise throw. It contains no other release headings.
- If an entry named `version` already exists (at most one does), `section` replaces it in place.
- Otherwise `section` goes immediately before the first entry whose name is not `Unreleased` (compared ignoring case). If there is no such entry, it goes at the end.
- Output: take the preamble (omit it if empty or only whitespace) and each entry, strip trailing whitespace from each, join them with one blank line (`"\n\n"`), and end with a single `"\n"`.

```ts
insertRelease("# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n- first\n", "1.1.0", "## [1.1.0]\n- new\n\n")
// "# Changelog\n\n## [Unreleased]\n\n## [1.1.0]\n- new\n\n## [1.0.0] - 2026-01-01\n- first\n"
insertRelease("", "0.1.0", "## 0.1.0\n- hi")
// "## 0.1.0\n- hi\n"
```

## 6. `setManifestVersion(manifest: string, version: string): string`

Sets the version in the text of a JSON manifest such as `package.json`.
- Throws if `version` is not a version, if `manifest` is not valid JSON, if its top level is not an object, or if that object has no `"version"` property with a string value.
- Returns the original text with only the characters of the top-level `"version"` value (between its quotes) replaced. Indentation, key order, spacing, line endings and trailing newline are all preserved.
- `"version"` keys in nested objects or arrays, and `"version"` appearing inside string values, are left alone.
- You may assume the top-level object has at most one `"version"` key and that keys are written without escape sequences.

```ts
setManifestVersion('{\n  "name": "a",\n  "version": "1.0.0"\n}\n', "1.1.0")
// '{\n  "name": "a",\n  "version": "1.1.0"\n}\n'
setManifestVersion('{"x":{"version":"9"},"version" : "0.1.0"}', "0.2.0-rc.1")
// '{"x":{"version":"9"},"version" : "0.2.0-rc.1"}'
```
