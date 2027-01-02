# Core logic for a deployment CLI

Build the pure logic behind a CLI that builds an app, uploads the artifacts to a host and can roll back to an earlier release.

Create `src/index.ts` (you may add other files under `src/`) and export the entry points below from it. Use TypeScript and only the standard library. Nothing here touches the network, the disk or the clock: every function takes values and returns values, and must not modify its arguments.

The code is run directly by Node 22, which strips types, so use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties), write relative imports with the `.ts` extension, and use `import type` for type-only imports.

## Errors

Export a class `DeployError extends Error` with a string property `code`. Every error described below is a thrown `DeployError` with the stated code. The message text is free.

## Shared types

```
FileEntry { path: string; hash: string; size: number }
Release   { id: string; createdAt: number; commit: string; status: "ready" | "failed"; sizeBytes: number }
```

`createdAt` is in milliseconds since the Unix epoch. Release ids are unique within a list. Lists of releases may be given in any order. **Newest first** means by `createdAt` descending, and for equal `createdAt` by `id` descending. "Sorted" strings means ordinary ascending code-unit order (the default JavaScript sort), not locale order.

## 1. `parseArgs(argv: string[]): { command, flags }`

`argv` holds only the user's arguments. The first item is the command: `deploy`, `rollback` or `list`. An empty `argv` is `MISSING_COMMAND`; any other first item is `UNKNOWN_COMMAND`.

| Option | Short | Allowed on | Result key |
|---|---|---|---|
| `--env <name>` | `-e` | all | `env` (string) |
| `--config <path>` | `-c` | all | `config` (string) |
| `--to <release>` | | `rollback` | `to` (string) |
| `--keep <n>` | | `deploy` | `keep` (number) |
| `--dry-run` | | `deploy`, `rollback` | `dryRun` (boolean) |

- `flags.dryRun` is always present (default `false`). The other keys are absent (not set to `undefined`) when the option is not given.
- An option that takes a value accepts it as the next item; long options also accept `--name=value` (split at the first `=`). Short options have no `=` form, so `-e=x` is an unknown option.
- `MISSING_VALUE`: there is no next item, the next item starts with `-`, or the value is empty. A value written after `=` may start with `-`.
- `UNEXPECTED_VALUE`: `--dry-run=anything` on a command that allows `--dry-run`.
- `UNKNOWN_OPTION`: an item starting with `-` that is not in the table, or is not allowed on this command.
- `UNEXPECTED_ARGUMENT`: any other item that does not start with `-` and is not consumed as a value.
- `INVALID_VALUE`: `--keep` whose value is not made only of digits 0-9, or is less than 1.
- A repeated option keeps the last value. Items are processed left to right and the first error wins.

Examples:

- `parseArgs(["deploy", "-e", "prod", "--keep=3", "--dry-run"])` → `{ command: "deploy", flags: { env: "prod", keep: 3, dryRun: true } }`
- `parseArgs(["rollback", "--to", "20260101"])` → `{ command: "rollback", flags: { to: "20260101", dryRun: false } }`
- `parseArgs(["list", "--dry-run"])` → throws `UNKNOWN_OPTION`

## 2. `resolveConfig(file: unknown, envName: string | undefined, envVars: Record<string, string | undefined>): Config`

`file` is the parsed config file, `envName` the environment requested on the command line, `envVars` the process environment.

`file` has `app`, `environments` (an object mapping names to per-environment objects), and optionally `defaultEnvironment`, `buildCommand`, `outputDir`, `keepReleases`, `include`, `exclude`. A per-environment object has `host` and may override `buildCommand`, `outputDir`, `keepReleases`, `include`, `exclude`. Unknown keys are ignored. A property whose value is `undefined` counts as absent. "Object" means a non-null, non-array object.

Choosing the environment:

1. `file` must be an object and `environments` an object with at least one key, else `INVALID_CONFIG`.
2. The name is `envName` if it is not `undefined`; otherwise `defaultEnvironment` if present (a non-string there is `INVALID_CONFIG`); otherwise the only key of `environments` if there is exactly one; otherwise `NO_ENVIRONMENT`.
3. If the name is not an own key of `environments`, throw `UNKNOWN_ENVIRONMENT`.
4. That entry must be an object, else `INVALID_CONFIG`. Other entries are not checked.

The result is `{ app, environment, host, buildCommand, outputDir, keepReleases, include, exclude }`, where `environment` is the chosen name. For the overridable settings the environment's value beats the top-level value, which beats the default. Arrays are replaced, never concatenated. Defaults: `buildCommand` `"npm run build"`, `outputDir` `"dist"`, `keepReleases` `5`, `include` `["**"]`, `exclude` `[]`. `app` comes only from the top level and `host` only from the environment.

Environment variables beat the file: `DEPLOY_HOST` replaces `host`, and `DEPLOY_KEEP` replaces `keepReleases` (it must be only digits). An empty string counts as unset.

Only the final effective values are validated (a bad value that is overridden does not matter). Any failure is `INVALID_CONFIG`:

- `app`: a string of one or more of `a-z`, `0-9`, `-`.
- `host`, `buildCommand`, `outputDir`: non-empty strings.
- `keepReleases`: an integer number, at least 1 (a numeric string in the file is invalid).
- `include`, `exclude`: arrays of non-empty strings (the array itself may be empty).

Examples:

- `resolveConfig({ app: "shop", environments: { prod: { host: "prod.example.com" } } }, undefined, {})` → `{ app: "shop", environment: "prod", host: "prod.example.com", buildCommand: "npm run build", outputDir: "dist", keepReleases: 5, include: ["**"], exclude: [] }`
- `resolveConfig({ app: "shop", outputDir: "build", keepReleases: 3, exclude: ["**/*.map"], defaultEnvironment: "staging", environments: { staging: { host: "s.example.com", exclude: [] }, prod: { host: "p.example.com" } } }, undefined, { DEPLOY_KEEP: "10" })` → `{ app: "shop", environment: "staging", host: "s.example.com", buildCommand: "npm run build", outputDir: "build", keepReleases: 10, include: ["**"], exclude: [] }`

## 3. `selectArtifacts(paths: string[], include: string[], exclude: string[]): string[]`

Returns the paths that match at least one `include` pattern and no `exclude` pattern, sorted, with duplicates removed. Paths are relative and use `/`.

A pattern must match the whole path, segment by segment, case-sensitively:

- `*` matches zero or more characters other than `/`.
- `?` matches exactly one character other than `/`.
- A segment that is exactly `**` matches zero or more whole segments. So `**/*.js` matches `a.js` and `x/y/a.js`, `a/**/b` matches `a/b`, and `assets/**` matches everything under `assets/` (and also a file named `assets`). `**` will only appear as a whole segment.
- Every other character is literal, including `.`, `+`, `(`, `[`. Names starting with a dot get no special treatment.

Examples:

- `selectArtifacts(["index.html", "js/app.js", "js/app.js.map"], ["**"], ["**/*.map"])` → `["index.html", "js/app.js"]`
- `selectArtifacts(["b.css", "a.css", "css/c.css"], ["*.css"], [])` → `["a.css", "b.css"]`

## 4. `planUpload(local: FileEntry[], remote: FileEntry[]): { upload, reuse, remove, uploadBytes }`

Compares the build output (`local`) with the files of the live release (`remote`) by path.

- `upload`: local paths missing from `remote` or with a different `hash`.
- `reuse`: local paths whose `hash` equals the remote one (sizes are not compared).
- `remove`: remote paths missing from `local`.
- `uploadBytes`: the sum of the local `size` of the files in `upload`.

The three lists hold paths and are sorted. If the same path appears twice within `local` or within `remote`, throw `DUPLICATE_PATH`.

Examples:

- `planUpload([{path:"b",hash:"2",size:20},{path:"a",hash:"1",size:10}], [{path:"a",hash:"1",size:10},{path:"c",hash:"3",size:5}])` → `{ upload: ["b"], reuse: ["a"], remove: ["c"], uploadBytes: 20 }`
- `planUpload([{path:"a",hash:"9",size:7}], [{path:"a",hash:"1",size:10}])` → `{ upload: ["a"], reuse: [], remove: [], uploadBytes: 7 }`

## 5. `makeReleaseId(timestampMs: number, commit: string, existingIds: string[]): string`

`commit` must be 7 to 40 hexadecimal characters (either case), else `INVALID_COMMIT`. The id is `YYYYMMDD-HHMMSS-<first 7 characters of commit, lowercased>`, with the date and time in UTC, zero-padded, milliseconds dropped. If that id is in `existingIds`, append `-2`, or `-3` and so on, using the smallest number from 2 that gives an unused id.

Examples:

- `makeReleaseId(Date.UTC(2026, 0, 5, 9, 7, 3), "ABCDEF1234", [])` → `"20260105-090703-abcdef1"`
- `makeReleaseId(Date.UTC(2026, 0, 5, 9, 7, 3), "abcdef1", ["20260105-090703-abcdef1"])` → `"20260105-090703-abcdef1-2"`

## 6. `selectRollbackTarget(releases: Release[], currentId: string, to?: string): string`

Returns the id of the release to switch to. If `currentId` is not in `releases`, throw `UNKNOWN_CURRENT`.

Without `to`: the first `ready` release that comes after the current one in newest-first order. If there is none, `NO_PREVIOUS_RELEASE`.

With `to` (a non-empty string): a release whose id equals `to` wins; otherwise `to` is treated as an id prefix. No match is `UNKNOWN_RELEASE`; several prefix matches are `AMBIGUOUS_RELEASE`. Then, if the match is the current release, `ALREADY_CURRENT`; else if it is `failed`, `FAILED_RELEASE`. The target may be newer than the current release.

Examples, with `rs` = releases `{id:"r1",createdAt:1000,status:"ready"}`, `{id:"r2",createdAt:2000,status:"failed"}`, `{id:"r3",createdAt:3000,status:"ready"}` (other fields irrelevant):

- `selectRollbackTarget(rs, "r3")` → `"r1"`
- `selectRollbackTarget(rs, "r1", "r3")` → `"r3"`
- `selectRollbackTarget(rs, "r3", "r")` → throws `AMBIGUOUS_RELEASE`

## 7. `releasesToPrune(releases: Release[], currentId: string | null, keep: number): string[]`

Returns the ids of the releases to delete, **oldest first** (the reverse of newest-first order).

- `keep` must be an integer of at least 1, else `INVALID_KEEP`.
- The `keep` newest `ready` releases are kept.
- The current release is always kept, whatever its status. If it is not among those `keep`, it is kept in addition to them.
- Everything else is deleted, including every other `failed` release. `failed` releases do not count towards `keep`.
- `currentId` may be `null` or name no release; it then protects nothing.

Examples, with the same `rs`:

- `releasesToPrune(rs, "r3", 1)` → `["r1", "r2"]`
- `releasesToPrune(rs, "r1", 1)` → `["r2"]`

## 8. `formatReleaseTable(releases: Release[], currentId: string | null, nowMs: number): string`

A header line and one line per release, newest first, joined with `\n`, with no trailing newline. With no releases the result is just the header.

Columns are `ID`, `COMMIT`, `AGE`, `SIZE`, `STATUS`. The first column includes a two-character marker: `"* "` for the current release, two spaces otherwise; its header is `"  ID"`. Each column is as wide as its longest cell, header included. `SIZE` (header and cells) is right-aligned, the others left-aligned. Columns are separated by two spaces, and trailing spaces are removed from every line.

- `COMMIT`: the first 7 characters of `commit`, unchanged.
- `AGE`: whole seconds elapsed `s = floor((nowMs - createdAt) / 1000)`, treated as 0 if negative. Under 60: `"<s>s"`; under 3600: minutes `"<n>m"`; under 86400: hours `"<n>h"`; otherwise days `"<n>d"`. `n` is rounded down.
- `SIZE`: under 1024 bytes `"<n> B"`. Otherwise divide by 1024 per unit and use the largest of `KB`, `MB`, `GB` for which the unrounded value is at least 1, with exactly one decimal, rounding halves up (1280 → `"1.3 KB"`, 1048575 → `"1024.0 KB"`, 1048576 → `"1.0 MB"`).
- `STATUS`: the status word.

Example 1: `formatReleaseTable([{id:"r1",createdAt:0,commit:"aaaaaaa111",status:"ready",sizeBytes:500},{id:"r2",createdAt:7200000,commit:"bbbbbbb",status:"failed",sizeBytes:1536}], "r1", 10800000)` returns these lines:

```
  ID  COMMIT   AGE    SIZE  STATUS
  r2  bbbbbbb  1h   1.5 KB  failed
* r1  aaaaaaa  3h    500 B  ready
```

Example 2: `formatReleaseTable([], null, 0)` returns `"  ID  COMMIT  AGE  SIZE  STATUS"`.
