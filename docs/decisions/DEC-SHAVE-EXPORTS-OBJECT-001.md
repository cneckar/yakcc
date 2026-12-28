# DEC-SHAVE-EXPORTS-OBJECT-001: an object of the module's own exports runs nothing

Status: **proposed** by lane:core, 12-27, from the steward's 12-26 13:40 queue for exit criterion 6
on #1667 ("the unread bindings no rule shows effect-free are lane:core's; take them largest first …,
each rule with its refused counterexamples"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows.

## The case

iso8601-duration's `lib/index.js`, as TypeScript writes a default export of its named ones, ends:

```js
exports.toSeconds = toSeconds;
exports.default = {
    end: exports.end,
    toSeconds: exports.toSeconds,
    pattern: exports.pattern,
    parse: exports.parse,
};
```

That last statement was an effect, so every root of the module kept it. Through its read of
`exports.toSeconds` it kept `exports.toSeconds = toSeconds`, and through that `toSeconds` and `end`,
which `parse` reads neither of: `toSeconds` was an unread binding in `parse`'s readable text.

## Decision

1. **`exports-object`, a purity rule (`PURITY_RULES` in `packages/shave/src/names/root-graphs.ts`;
   off with `YAKCC_PURITY_OFF=exports-object`).** A write to the module's own exports
   (`exports.k = …`, `module.exports.k = …`, `module.exports = …`) of an object literal has no effect
   where:
   - every property is `key: value`, its key an identifier or a string, not `__proto__`: no spread,
     no computed key, and nothing sets the object's prototype;
   - each value is a read of the module's own exports by a plain key while neither `exports` nor
     `module.exports` can have an accessor yet (the read `module.exports = exports.default` already
     is, `readOfExports`), or a pure expression;
   - at least one value is such a read (an object of pure values alone is already pure).

   Making the object runs no code, and the write is to the module's own exports, which the slicer
   keeps where a root reads them. Where it keeps the statement, it keeps the writes its reads read.
2. **Refused**, each in `exports-object.test.ts`: the exports with an accessor defined earlier (a read
   may run it), a spread, a computed key, a call in a value, a `__proto__` key, and a host object's
   member. (A getter defined in the literal runs nothing; a pure object already says so.)

## What it needs

The rule reads the exports only while nothing could have given them an accessor. In
iso8601-duration's module a function names `exports`, so any statement before with an effect could
have run it: `"".concat(…)` (4), `Object.freeze({…})` (1) and `exports.pattern = new RegExp(…)` were
effects, and the exports were not clean by the last statement. The same change shows each of them
none: `concat` and `Object.freeze` in `static-data` (DEC-SHAVE-STATIC-DATA-001, its second 12-27
addition) and `new-regexp` set on the exports (DEC-SHAVE-NEW-REGEXP-001, its 12-27 addition).

## Measured

Stated before the measure: iso8601-duration's `toSeconds` goes from `parse`'s text, no other bar
worse, all 200 roots emit.

**Met.** Against `export-default` before it (on main 2b5f15f7 with `typed-arrays`, `intrinsic-paths`,
`new-regexp`, `fresh-iife` and the first `static-data` addition; all 58 packages shaved again with each
build, on the fetched text, `readable.json`):

| Bar | before | with this change |
|---|---:|---:|
| Roots that emit | 200 | **200** |
| Unread bindings | 18 | **17** |
| Files over the 10% `$` share | 129 | 129 |
| Empty blocks / `0 as any` / wrappers | 29 / 26 / 23 | 29 / 26 / 23 |
| Declared surface | 73 | 73 |
| Lines | 28,409 | 28,374 |
| `$` locals, of all locals | 5,672 of 9,786 | 5,672 of 9,768 |

`parse` no longer carries `toSeconds` or `end` (35 lines). One more lock moves by emitted bytes,
iso8601-duration's `parse`; `concat` and `Object.freeze` move no other root's.
