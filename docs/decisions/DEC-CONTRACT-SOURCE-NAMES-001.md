# DEC-CONTRACT-SOURCE-NAMES-001: the source's names for a root's values are in its contract

Status: **accepted** by the steward, 2026-12-22 (#2348, 20:35 UTC). Built: the field, its checks,
the shave that fills it, and the TypeScript emit that writes the names.

## The case

The TypeScript emit names a value by its graph id: `$v33`, or `$n2_v3` inside closure `n2`. On the
starter pack's 105 roots that is about 11,500 of 12,200 locals and 1,141 parameters (#2348's
readability table), against bars of 10% of locals per file and no parameter.

The source's names are in the lift's origins (`{kind: "Parameter", text: "inner"}`). Those are
annotations a mirror need not hold, and one graph is shared by sources that name its values
differently. Writing names from annotations would make the emitted bytes depend on what a
registry happens to hold, against the 10:35 ruling on #2348 (the emitted bytes are a function of
the root).

## Decision

1. **A contract may carry `names`:** a map from the emitter's own name for a value (`$v12`, or
   `$n15_v1` inside closure `n15`) to the name the source gave that value (`total`). The keys are
   the canonical graph's value ids, which the graph stored with the contract has.
2. **The shave fills it**, for a package's roots and for the statements of a module stored as its
   statements, from the lift's origins (`sourceNamesOf` in `@yakcc/duc`). A function statement and
   its root then stay one implementation of one contract, as before:
   - parameters, closure captures, loop carries and loop elements, the variables an `if` joins;
   - values a `const`, `let` or `var` declares, and the value a variable or parameter is
     reassigned (`options = {...}`). The lift writes such a name on the value's origin as `name`, a
     reader annotation only. Only a value the declaration's or assignment's own expression makes
     takes the variable's name: a copy of a variable that has its own name leaves the value that
     name (`b = a` leaves `a`'s value named `a`; in md5's round `c = b` leaves the carry the source
     calls `b` named `b`, and `let a = a0` leaves the parameter `a0`). A value already named, by
     a declaration or by its origin (a parameter, capture, carry, loop element or join), keeps that
     name (steward, #2348 12-25 03:45).

   Every value the lift gives a variable's name has it, so a variable the source reassigns names
   each value it takes (its joins, its loop carries, the reassigned value), and a name may repeat
   within a function; keys stay unique (revision of 12-24, steward ruling on #2348 at 19:10, which
   replaced "a name goes to the first value in canonical order that has it"). The emitter writes
   values of one name as one `let` where they never hold different values at the same point and
   the file lifts to the same graph, and its own names otherwise. Literals take no name, since the
   emitter writes a literal where it is used.
   No name goes to anything the graph reads free, declares as a function or class, or the emitter
   reserves. A function that is not an arrow and does not read itself is the exception: the emitter
   writes it naming itself (`function path(..)`), so its name does not keep the name from a value
   (#2348, path-to-regexp's `compile(path)`).
3. **Only the source's own names, never an invented one.** Where the source had none (a temporary
   the lift made), the emitter's name stays, or the value is written in place. **A minified source
   keeps its one-letter names**, because that is what it says; `readable.mjs` reports those roots
   separately.
4. **Not identity.** Names do not enter the graph, its identity or its root. Equal graphs with
   different names stay one graph; their contracts differ, as root names already make them.
5. **Every registry emits the same bytes.** The spec hash covers `names`, so a mirror that holds
   the contract holds them.
6. **Checked where they arrive, because they are written into code.** A name is a plain ASCII
   identifier (`[A-Za-z_][A-Za-z0-9_]*`) and a key is an emitter value name, or the contract is
   refused. This is checked by `validateSpecYak`, and by a receiver as part of its integrity check
   (`checkSharedSubmission`). The emit must still check each name before writing it
   (`isSourceName`). The text it writes must lift back to the stored graph, as it does now.
7. **Old contracts** carry no `names` and emit as today. No format bump: no graph changes. The
   lift's output gains an annotation only, and `LIFTER_VERSION` is 89 for it.

## How the shave fills it

A root's contract hash covers its names, and the root's graph links to its callees' contract
hashes. So each root's names are read before any link: each definition is lifted once with the
names it will link (the lift reads which names are linked, not to what). Its contract is then
named, and the roots are linked under the named contracts. The unlinked lift is kept for the
linking pass, so a root is lifted once; the second canonicalization is the cost (3.4 s to 4.4 s
for the 105).

## How the emitter gets them

`collectClosure` gives each atom of a closure its contract's `names` (`ClosureAtom.names`), and each
statement of a module stored as its statements its own contract's (`ModulePart.names`): every
function in it, inner functions and class members included, keyed as the emitter names the values
(`$n4_v0` for a method's parameter). A pair that is not an emitter value name and a source name is
dropped. Writing them is the emitter's (docs/EMISSION.md): on the starter pack's 104 roots it writes
1,157 of 1,162 parameters by the source's names; the 5 left are destructured in the source
(`{ op }`, `[a]`). path-to-regexp's `compile(path, …)` returns a function of the same name, which
the emitter writes as a function that names itself, `function path(..)`, so the parameter keeps
`path` (#2348). The bytes stay a function of the root: each part's contract
hash is in its module's record, which is content-addressed, and the root reaches it by links to
contract hashes, which cover `names` (lane:core, #1667 12-23 06:20, in place of widening the root's
contract). Measured on `diff@9.0.0`'s `diffWordsWithSpace` closure (3 modules, 50 statements): the
statements' own contracts name 39 of 39 top-level parameters and 78 of 89 inside them.

## Cost

- Every root with names gets a new contract hash. A root that links another root (or itself) gets
  a new graph root, because its links name the new hashes. Graph identities do not change: on the
  105 they are identical before and after.
- The pack is rebuilt and re-pinned once, for #2449's types and these names together, with the
  readability table before and after (steward, 20:35).

## Measured

On the starter pack's 105 admitted roots, shaved with their declared types:
- every root has `names`;
- 664 names in all;
- 68 of them one letter (minified sources).
