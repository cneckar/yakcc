# DEC-SHAVE-INTRINSIC-READ-001: a read of an intrinsic's data property runs nothing

Status: **accepted** by the steward, 2026-12-25 (#1667 and #2348, 20:40 UTC: "lane:core: (a), and I
am changing my own bar openly, with the reason"). Written by lane:core, the lane in the shave's
load-time effect classifier (`effectOf` and `pureExpression` in
`packages/shave/src/names/root-graphs.ts`).

## The case

A module stored as its statements keeps each statement it cannot show to have no effect, and
every `require` of a module that keeps one. `rfc6902`'s `util.js`, as TypeScript compiles it,
has `exports.hasOwnProperty = Object.prototype.hasOwnProperty;`. The shave had no rule that a
read of `Object.prototype.hasOwnProperty` runs nothing, so it recorded that statement as an
effect. `pointer.js`'s `require("./util")` was therefore kept, and every root of `pointer.js`
(`escapeToken`, `unescapeToken`) was written with `let hasOwnProperty =
Object.prototype.hasOwnProperty;`, a binding nothing reads. `yakcc emit` and `yakcc_get_module`
write the same text. In lane:reuse's first-ten-minutes runs (#2634), sessions that fetched the
right module removed it for its form.

## Two held-out tests, both 0 of 20

The census bar asked whether a purity rule fires in at least 2 of 20 packages drawn at random,
none of them the case the rule was written from. Both tests are kept as they were run:

- `ecma-global`, reads of ECMAScript globals: **0 of 20** Babel-style packages in
  `bench/load-purity-census` (#2128). Removed.
- `builtin-method-read`, `Object.prototype.<name>` or `Array.prototype.<name>` as a statement's
  whole right-hand side: **0 of 20** TypeScript-CommonJS packages in `bench/load-purity-builtin`
  (#1667, 12-23). Not added.

lane:core proposed the rule again on 12-25 and withdrew it on seeing these results. Running it on
another population would be drawing until it passes.

## Decision

1. **The criterion is soundness, not frequency.** The census bar existed to keep out rules no
   one needs. The need is now shown directly, on the population users are handed: the pack's
   pinned roots, and sessions that discard a root for this. A frequency sample is the wrong test
   for that, so this is a different criterion, not the same rule passing a new sample.
2. **The rule, `intrinsic-read`.** A read is effect-free when it is `I.name` or
   `I.prototype.name` and all of the following hold:
   - It is written with dots: no computed key, even a literal one, and no `?.`.
   - `name` is in `INTRINSIC_DATA_PROPERTIES[I]`, a fixed list of properties the specification
     defines as data properties. It covers the own and prototype methods of `Object`, `Array`,
     `String` and `Number`; `Function.prototype`'s `apply`, `bind`, `call` and `toString`; and
     `Math`, `JSON` and `Reflect`.
   - The list has no accessor: nothing on `RegExp`, no `size`, `byteLength`, `buffer`, `flags` or
     `source`, no `Object.prototype.__proto__`, no `Function.prototype.caller` or `arguments`.
   - The module binds or assigns `I` nowhere, in any scope (conservatively, an inner parameter
     named `Math` counts).
   - The chain is no longer than that. Any other read stays an effect.
3. **The realm is assumed unmodified.** Every admitted atom already assumes this when it calls a
   built-in.
4. **Checked.** `intrinsic-read.test.ts` checks that every listed name is a data property in the
   realm the shave runs in. It also gives each condition a refused counterexample: an accessor, a
   computed key, an optional chain, a shadowed or assigned intrinsic, a longer chain.
   `YAKCC_PURITY_OFF=intrinsic-read` turns the rule off, as it does the census's rules.
5. **Reported, not deciding.** Over the 200: the roots whose emitted text loses a binding nothing
   reads, and the lines removed (bench/starter-pack/README.md, 12-25). Measured 12-26 by shaving the
   200 with `YAKCC_PURITY_OFF=intrinsic-read` and comparing the result with a shave with the rule on:
   - **4 roots lose a statement nothing reads, 10 lines in all.**
     - cookie-es's `splitSetCookieString` loses `const __toString = Object.prototype.toString;`.
     - rfc6902's `escapeToken`, `unescapeToken` and `isDestructive` each lose a three-line block
       holding `Object.prototype.hasOwnProperty`.
     - These are the 4 roots whose locks the rule re-recorded; no other root moves.
   - **In the module records, the rule changes 10 of 3,654 statements from `some` to `none`.**
     These are in 6 of the pack's 58 packages (452 module records).

## Consequences

- Module records change: a statement's `effect`, and so the record's `module_root`. Graphs,
  contracts and links do not, and no format version moves. The commons receives the new module
  records as any shave sends them.
- The emitted bytes of the starter pack's roots whose closures drop such a statement move, and
  their locks are re-recorded in the same change (DEC-STARTER-SEED-001).
- A wider unit, such as built-ins constructed at load (`new Map(…)`, `new Uint8Array(16)`), is not
  covered. It would call the language's code and would need its own decision.
