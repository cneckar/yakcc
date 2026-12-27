# DEC-SHAVE-LITERAL-OPERATORS-001: operators over literals, and a choice between values, run nothing

Status: **accepted** under [DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1
(a load-time purity rule is decided by soundness, with the need shown on the pack's roots), and the
steward's 12-26 13:40 instruction on #1667: the unread bindings are the slicer's and lane:core's,
"take them largest first after the `exports` class, each rule with its refused counterexamples".
Written by lane:core, the lane in the shave's load-time effect classifier (`effectOf` and
`pureExpression` in `packages/shave/src/names/root-graphs.ts`).

## The case

The readable table (`bench/starter-pack/readable.json`) counted 130 top-level bindings that nothing
in their root's emitted text reads, in 40 of the 200 roots. Each is a module statement the shave
could not show to have no effect, so the slicer keeps it. Grouped by the statement's form, with
each binding's lines counted together with the block that assigns it, the largest group was 45
bindings in 7 roots, 288 lines. They are pure-xxhash's constants:

```ts
export const PRIME32_1 = 0x9e3779b1 | 0;
```

They are written into every xxh32 and xxh64 root that reaches the module, whether the root reads
them or not:

```ts
let PRIME32_1;
{
  const $v2 = 2654435761 | 0;
  PRIME32_1 = $v2;
}
```

A plain literal (`export const STRIPES_PER_CALL = 1024;`) was already effect-free, but an operator
over literals was not. The next group with a rule as small was 12 bindings in 6 roots. These are
words chosen by a flag bound before (`const LOW_WORD = littleEndian ? 0 : 1;`).

## Decision

1. **`literal-arithmetic`.** An expression runs nothing when it is a Number made by operators from
   number literals alone. The operators are `+ - * / % ** | & ^ << >> >>>` and unary `- + ~`, with
   parentheses. Every operand is a Number primitive, so no conversion calls code, and none of these
   operators throws on Numbers. Division by zero gives `Infinity`. Refused:
   - a BigInt literal (`1n | 0` throws a TypeError);
   - a name, whose value may be an object whose `valueOf` runs;
   - a string operand. Its conversion runs nothing, but the rule is kept to Numbers.
2. **`conditional`.** `a ? b : c` runs nothing when `a`, `b` and `c` each run nothing by the rules
   already in force, and each module name it reads is declared by a statement before it. Testing a
   value (ToBoolean) calls no code, whatever the value. A `let`, `const` or `class` read before its
   statement runs throws, so a name bound later is refused. Refused:
   - a name read before it is bound;
   - a part that calls code with an effect;
   - a member read of a value that may have an accessor.
3. **Checked.** `literal-operators.test.ts` gives each condition its refused counterexample, and
   checks that `YAKCC_PURITY_OFF` turns each rule off by name.
4. **The pre-existing read of a module name.** `pureExpression` already took a read of any name the
   module declares, in any order. A rule that reads names here reads only names bound before it.
   That older read is not widened, and it is not changed in this decision.

## Consequences

- Module records change: a statement's `effect`, and so the record's `module_root`. Graphs,
  contracts and links do not, and no format version moves. The commons receives the new module
  records as any shave sends them.
- The emitted bytes of the starter pack's roots whose closures drop such a statement move. Their
  locks are re-recorded in the same change (DEC-STARTER-SEED-001), and the readable table with them.
- The rest of the unread bindings are left to later rules, largest first: a table-filling IIFE,
  TypeScript's `(0, function …)` helpers, and `new` of a typed array, a `DataView`, a `Map` or a
  `TextEncoder`.
