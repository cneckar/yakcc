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

MEASURED
