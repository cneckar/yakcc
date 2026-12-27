# DEC-SHAVE-NEW-REGEXP-001: `new RegExp` of computed strings runs nothing

Status: **proposed** by lane:core, 12-27, from the steward's 12-26 13:40 queue for exit criterion 6
on #1667 ("the unread bindings no rule shows effect-free are lane:core's; take them largest first …,
each rule with its refused counterexamples"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows. The held-out
census of #2128 removed an earlier `new RegExp` rule because it fired in fewer than 2 of its 20
packages; this one is not that rule, and is not decided by that census.

## The case

semver-parser's `modules/semver.js` builds its patterns from string constants:

```js
const INT = '0|[1-9]\\d*';
const SEMVER = `((?:${INT})(?:\\.(?:${INT})){2})(?:-(${PRE}))?(?:\\+(${BUILD}))?`;
const REGEXP_INT = new RegExp(`^(?:${INT})$`);
const REGEXP_SEMVER = new RegExp(`^v?${SEMVER}$`, 'i');
```

The strings are `static-data` ([DEC-SHAVE-STATIC-DATA-001](DEC-SHAVE-STATIC-DATA-001.md)), but
`new RegExp` was an effect, so every root of the module kept all three expressions, read or not.

## Decision

1. **`new-regexp`, a purity rule (`PURITY_RULES` in `packages/shave/src/names/root-graphs.ts`;
   off with `YAKCC_PURITY_OFF=new-regexp`; it needs `static-data` on).** `new RegExp(p)` and
   `new RegExp(p, f)` have no effect where:
   - `RegExp` is the built-in: the file binds or assigns it nowhere, and the module does not
     declare it;
   - `static-data` computes `p`, and `f` where given, as strings, from names statements before it
     bound and nothing writes;
   - the shave makes `new RegExp(p, f)` of those strings without a throw.
2. A string argument has no `toString` of the program's to call, and a pattern and flags the shave's
   engine accepts do not throw. A regular expression literal was already taken as running nothing;
   this is the same object made of the same text.
3. What is assumed is what DEC-SHAVE-INTRINSIC-READ-001 assumes: the built-ins are the language's,
   unpatched when the module loads.

## Counterexamples, each still an effect

`packages/shave/src/names/new-regexp.test.ts`:

| Statement | Why |
|---|---|
| `new RegExp(source)`, `source` an object with `toString` | the conversion runs code of the program's |
| `new RegExp('(')` | an invalid pattern: a SyntaxError at load |
| `new RegExp('a', 'zz')` | invalid flags: a SyntaxError |
| `new RegExp(LATER)` before `const LATER = 'b'` | a read before the binding: a ReferenceError |
| `new RegExp(changed)`, `changed` assigned in a function | not data: its value at load is not known |
| `new RegExp('a', 'g', 1)` | not the forms the rule reads |
| `new RegExp('a')` where a function assigns `RegExp` | not the built-in |

Turning the rule off (`YAKCC_PURITY_OFF=new-regexp`) makes the accepted statements effects again.

## Measured

Stated before the measure: semver-parser's three unread `new RegExp` bindings go, no other bar worse.

**Met.** On the starter pack (main 2b5f15f7 with `typed-arrays` and `intrinsic-paths`, all 58 packages shaved
again with this build, on the fetched text, `readable.json`; 0 refused), the three rules of this
change together (`new-regexp`, `fresh-iife`, the `static-data` addition) against `intrinsic-paths`:

| Bar | `intrinsic-paths` | with the three |
|---|---:|---:|
| Unread bindings | 32 | **22** |
| Files over the 10% `$` share | 129 | 129 |
| Empty blocks / `0 as any` / wrappers | 29 / 26 / 23 | 29 / 26 / 23 |
| Declared surface | 73 | 73 |
| Lines | 28,462 | 28,417 |
| `$` locals, of all locals | 5,669 of 9,822 | 5,672 of 9,794 |

The ten that go: path-to-regexp's and cookie-es's `NullObject` (3) and cookie-es's `_nullProto`
(`fresh-iife`), fnv1a-64's `hexPairs` (3, `static-data`), and semver-parser's three `new RegExp`
(`new-regexp`). The `$` locals count rises by 3 while all locals fall by 28; the bar on it, files over
the 10% share, does not move. 9 locks move by emitted bytes (cookie-es `splitSetCookieString`,
fnv1a-64 ×4, path-to-regexp `parse` and `compile`, semver-parser `isValidSemVer` and
`parseVersionPart`), re-recorded when this merges.

The 22 left: ip-address's 11 `let`s (`__importStar`, DEC-EMIT-IMPORT-STAR-001, takes 10) and its
helper, uuid's 4 `REGEX` (an `export default` rule waits for the emitter to read a one-function
module's imports without entering it), pure-xxhash's 4 `new TextEncoder()` (a host constructor), and
one each of iso8601-duration's `toSeconds` and @allex/crc32's table IIFE.

## Addition, 12-27: set on the exports

`exports.pattern = new RegExp(iso8601)` (iso8601-duration's `lib/index.js`) is read as the declaration
is: a write to the module's own exports of a `new RegExp` this rule takes. An invalid pattern set so is
refused (`exports-object.test.ts`). Measured with DEC-SHAVE-EXPORTS-OBJECT-001.
