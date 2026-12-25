# DEC-EMIT-NEGATED-BRANCH-001: a branch whose then-arm is empty written on `!c` (N)

Status: **accepted** by the steward, 2026-12-24 (#2348 and #1667, ruling 2 of 12:45 UTC). Written by
lane:native, the lane in `emit-ts-inline.ts`, beside [R](DEC-EMIT-EXPORTS-AS-BINDINGS-001.md).

## The case

The lifter reads `if (!c) { … }` as a branch on `c` with an empty then-arm. It does the same with
a branch that skips the rest of a loop, or that returns early, when the rest is the else-arm. The
emitter wrote that graph as it is, `if (c) {} else { … }`. On the starter pack, after
cneckar/yakcc#2570 wrote the loop and return shapes as jumps, 60 such empty blocks were left, and
the readable table's bar is 0.

`if (!c)` lifts to another graph, because the negation is an operation of its own. lane:native
measured that on 12-23, so the emitter may not write it and call the result the same graph.

## Decision

1. **N is a named rewrite.** A branch on `c` whose then-arm is empty is written as a branch on
   `!c` with the arms swapped: `if (c) {} else { B }` is written `if (!c) { B }`. Where `c` is a
   comparison or any other expression that is not a name, member, call or negation, the negation
   is written `!(c)`. It is exact whatever `c` is: `!` applies the boolean conversion the branch
   applies, once, and does nothing else. An object whose `valueOf` returns 0 is true either way.
2. **The inverse comparison is not part of N.** `a < b` is never written `a >= b`; the two differ
   on NaN.
3. **The condition.** The then-arm is empty in the text the graph was written to: no statement
   and no comment. That means no node in the stored graph's region `<b>.t`. The negation N
   writes is read only by its branch. An `else if` is not taken, because it would nest one more
   level.
4. **The round trip.** `undoNegatedBranches` (`packages/duc/src/branch-negation.ts`) undoes N on
   a lifted graph:
   - Take each negation whose only readers are branch conditions and the conditions of `sel`s
     (the branch's joins, or a `?:` on the same value).
   - Its branches become branches on the operand, with each region segment `<b>.t` swapped with
     `<b>.e` (in a node's region and a branch's `within`).
   - Each `sel` on the negation selects the operand with its two values swapped, and the negation
     goes.
   - This repeats until no negation qualifies. `!!x` matters here: when the source's own `!x` is
     read by the branch and a `?:`, it becomes the branch's only reader once N's negation goes.

   A branch is written with N only where both lifts below give the graph once N is undone, with
   exactly one negation more undone for each branch written:
   - its function, lifted again with the names it reads that the file assigns bound before it and
     assigned after it, as a cell is read where it stands;
   - the whole emitted text, lifted again.

   N is undone in both the text before and the text after. A branch the source itself wrote on
   `!c` is in the stored graph and is undone on both sides, so it does not tell the two apart. The
   count is what holds the after side to one undone negation per branch N wrote. A set of branches
   that does not pass is tried in halves, down to one branch, which is then written the old way.
5. **Where it runs.** N is the last rewrite of `inlineSingleUse`, after the single-use moves. The
   rounds then run on its text. Those rounds are exact by their own rules, so the text still lifts
   to N of the stored graph.
6. **The same sentence holds of the whole file** (the steward, cneckar/yakcc#2348 12-25 06:45):
   lift(emitted) equals the stored graph, with the rewrite undone, for the file `yakcc emit` writes,
   not only for each rewrite against the text before it. `yakcc emit` lifts each function of the
   written file back and compares it with its stored graph, N undone on both sides (`liftBack`,
   [EMISSION.md](../EMISSION.md)). The check found six pinned roots whose files did not lift back
   (12-25), from a `for` rewrite and a function moved to its use, neither checked against a lift,
   and from the emitter's `try`; each now lifts back. The module's statements are lifted back as one
   text, each stored function written with no parameters and an empty body, and compared with the emitter's text read the same way,
   N undone on both sides (`statementsLiftBack`), and where that differs, each statement alone as the shave lifted it; a mismatch of either is not yet a refused emit.

## Tests

`packages/duc/src/branch-negation.test.ts`:
- **N undone on lifted graphs:** a plain branch, one with a nested branch and a loop inside, one in
  a loop, one in a closure, and a negation of the source's own negation. Each gives the stored
  graph.
- **A refusing fixture:** a negation that is also returned is left as it is.
- **Same-result programs.** Each program is emitted, inlined and run against the source. The
  conditions include an object with a `valueOf`, NaN, `""`, `"0"`, `0`, `null`, `undefined` and
  `[]`. One comparison is run with NaN on each side, and the emitted text holds no inverted
  comparison. There are also branches in a loop, in a closure, and nested in another arm.

`emit-ts-inline.test.ts` checks each case with N undone on both sides. Its corpus cases also
compute the same as their sources.

## Measured (12-24, the pack's 95 roots on the lock check's registry)

- Empty blocks went from 60 to 1. The one left is an `else if` (@pnpm/deps.graph-sequencer).
- 23 locks moved; each file lifts whole to the same graph with N undone.
- No root was added or dropped.
