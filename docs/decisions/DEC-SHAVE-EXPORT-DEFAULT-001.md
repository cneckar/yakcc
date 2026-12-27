# DEC-SHAVE-EXPORT-DEFAULT-001: `export default` of an expression that runs nothing has no effect

Status: **proposed** by lane:core, 12-27, from the steward's 12-26 13:40 queue for exit criterion 6
on #1667 ("the unread bindings no rule shows effect-free are lane:core's; take them largest first …,
each rule with its refused counterexamples"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows. It follows
[DEC-SHAVE-INTRINSIC-PATHS-001](DEC-SHAVE-INTRINSIC-PATHS-001.md).

## The case

uuid's `dist-node/regex.js` is one statement:

```js
export default /^(?:[0-9a-f]{8}-…|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;
```

Its module record has that statement bind `default` (#2348), but no purity rule covered the
statement kind, so it was recorded as an effect. Every root whose closure requests `validate.js`
(`stringify.js` imports it for `stringify`) therefore ran `regex.js` and kept the regular expression
and validate's `const REGEX = __yakccExportDefault;`, read by nothing in four roots.

## Decision

1. **`export-default`, a purity rule (`PURITY_RULES` in `packages/shave/src/names/root-graphs.ts`;
   off with `YAKCC_PURITY_OFF=export-default`).** `export default <expression>` binds `default` to
   the expression's value, as `const` does. It has no effect where the expression is one a
   declaration's initializer may have with no effect (`pureExpression`, or `static-data`'s value),
   and every module name it reads is bound by a statement before it (a `let` or `const` read before
   its statement runs throws).
2. `export default name` was already no statement (the record's `exports.default` names the
   binding). `export default function` and `export default class` were already declarations.
   `export =` is not covered.

## Counterexamples, each still an effect

`packages/shave/src/names/export-default.test.ts`:

| Statement | Why |
|---|---|
| `export default f();` | a call of the program's function runs its code |
| `export default later.length;` before `export let later = "x";` | a read before the binding: a ReferenceError |
| `export default new K();` | a constructor of the program's runs its code |
| `export default process.env;` | a host's object, absent from some hosts |

Turning the rule off (`YAKCC_PURITY_OFF=export-default`) makes the accepted statements effects again.

## Measured

Stated before the measure: uuid's four unread `REGEX` bindings go, no other bar worse.

**Needs the emitter to read a one-function module's imports without running it.** Measured first
(12-27) without that, three uuid roots stopped emitting (`version`, `validate`, `parse`: "REGEX
(unlinked)"): with `regex.js` running nothing, `validate`'s root was taken as its function alone and
its import was a hole. The emitter now roots a function through its module whenever the function
reads a name the module imports (EMISSION.md, #1667), and the rule is measured again on it. Also
stated: all 200 roots emit.

MEASURED
