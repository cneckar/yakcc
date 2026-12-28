# DEC-SHAVE-FRESH-IIFE-001: an IIFE that makes a function with a fresh prototype runs nothing

Status: **proposed** by lane:core, 12-27, from the steward's 12-26 13:40 queue for exit criterion 6
on #1667 ("the unread bindings no rule shows effect-free are lane:core's; take them largest first …,
each rule with its refused counterexamples"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows. The census of
#2128 removed "rule E", a table-filling IIFE run once at shave; this rule runs nothing at shave and
reads a narrower form.

## The case

cookie-es and path-to-regexp each make a constructor whose instances have no prototype:

```js
const NullObject = /* @__PURE__ */ (() => {
  const C = function () {};
  C.prototype = Object.create(null);
  return C;
})();
```

It runs no code of the program's and writes nothing outside the call, but any IIFE was an effect, so
three roots that never construct a `NullObject` kept it. cookie-es also has
`const _nullProto = Object.getPrototypeOf({});`.

## Decision

1. **`fresh-iife`, a purity rule (`PURITY_RULES` in `packages/shave/src/names/root-graphs.ts`;
   off with `YAKCC_PURITY_OFF=fresh-iife`).** A declaration's initializer has no effect when it is
   `(() => { … })()` or `(function () { … })()`, with no parameters and no arguments, not async, not
   a generator, not a named function expression, whose body's statements are, in order, only:
   - `const` or `let` of a function expression or an arrow: a fresh function, whose body does not
     run;
   - `C.prototype = Object.create(null)` or `C.prototype = {}`, where `C` is such a function
     declared by a statement before it in the body, and `Object` the built-in (the file binds or
     assigns it nowhere). `prototype` of a fresh function is its own writable data property, or
     none (an arrow), and neither `Function.prototype` nor `Object.prototype` has a setter for it;
   - last, `return C` of such a name, or `return`.
2. **`intrinsic-paths` takes `{}`** as the argument of `Object.getPrototypeOf`: a fresh ordinary
   object with no property, whose prototype is `Object.prototype`
   ([DEC-SHAVE-INTRINSIC-PATHS-001](DEC-SHAVE-INTRINSIC-PATHS-001.md)).
3. What is assumed is what DEC-SHAVE-INTRINSIC-READ-001 assumes: the built-ins are the language's,
   unpatched when the module loads.

## Counterexamples, each still an effect

`packages/shave/src/names/fresh-iife.test.ts`:

| Statement | Why |
|---|---|
| `(() => { f(); return 1; })()` | a call of the program's function runs its code |
| `(() => { const C = function () {}; counter = 1; return C; })()` | writes a module name, seen outside the call |
| `(() => { …; C.prototype = shared; … })()` | the prototype is the program's object, not a fresh one |
| `(() => { C.prototype = {}; const C = function () {}; return C; })()` | a read before the `const`: a ReferenceError |
| `((x) => { return; })(1)`, `(async () => { return; })()` | not the forms the rule reads |
| `Object.getPrototypeOf({ a: 1 })` | not the empty literal the rule reads |
| `Object.create(null)` inside, where a function assigns `Object` | not the built-in |

Turning the rule off (`YAKCC_PURITY_OFF=fresh-iife`) makes the IIFEs effects again;
`YAKCC_PURITY_OFF=intrinsic-paths` does the same for `Object.getPrototypeOf({})`.

## Measured

Stated before the measure: the three unread `NullObject` bindings and cookie-es's `_nullProto` go,
no other bar worse.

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
