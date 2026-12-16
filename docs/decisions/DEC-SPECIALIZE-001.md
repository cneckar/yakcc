# DEC-SPECIALIZE-001: a specialized root is a stored root with arguments bound to literals, reduced

Status: **accepted** by the owner, 2026-12-13 (#2022). Steps 1 and 2 are built; steps 3 (search)
and 4 (emit and measure) follow.

## The case

B22 (#2008) found that for 4 of 15 narrow needs the least code that does the job is a broad
routine called with fixed arguments: `isURL(s, {protocols: ['https'], require_protocol: true})`,
`isUUID(s, 4)`, `isNumeric(s, {no_symbols: true})`, `formatISO(d, {representation: 'date'})`.
Today a session gets the whole general routine, or nothing.

## Decision

A **specialized root** is derived, never written: a stored root's graph, some of its parameters
bound to literal values, then reduced. The result is an ordinary graph in the current format, with
its own identity, and a link to the root and bindings it came from. A receiver re-derives it from
those and checks it gets the same root.

### What may be bound

- A parameter, by position, to a **literal**: a number, a string, a boolean, `null`, `undefined`;
  an array whose elements are literals; a plain object whose fields are literals (nested). Not a
  function, a regular expression, a class instance, a `Date`, or anything with a prototype other
  than `Object.prototype`/`Array.prototype`.
- Binding replaces the parameter's source with the literal's graph (literal sources, and the
  object or array construction over them). Unbound parameters stay parameters, in their order.

### What the reduction does

Each rule applies only where it is exact. Where a value or a branch cannot be decided, it stays:
refuse to fold, never guess.

1. **Pure operations on literal operands** are evaluated: arithmetic, comparison, equality,
   logical and bitwise operators, `typeof`, `!`, string concatenation and template parts. Not an
   operation that may run user code, read the heap, or throw on these operands; one whose
   evaluation throws is left in place.
2. **Reads of a bound object or array**: `o.f`, `o?.f`, `o[k]` with a literal `k`, `k in o`,
   `o.length` fold to the field's literal (an absent field to `undefined`) **only when the bound
   value never escapes**: every use of it is such a read, a truthiness test, or `?? / || / &&`. A
   bound object passed to a call, stored, written, or spread is not folded at all, and its reads
   stay.
3. **Truthiness of a bound object or array** is `true`.
4. **Selections and branches on a decided condition** keep the side taken; the other side's
   nodes are dropped.
5. **What is no longer reached is dropped**: a node whose outputs nothing uses and that is not
   ordered on the heap (no call, no write, no throw); then every link (to another atom, a module
   name, an operation) the graph no longer reads, so the closure loses the atoms only the dropped
   paths reached.
6. **Not in scope**: loops are not unrolled or evaluated; calls to other atoms are not evaluated
   (so a root that merges its options through a call, as `isURL` does with `merge`, does not
   reduce through it); data that is not a literal is not specialized; module statements the
   function reads (validator's `uuid` table) are not sliced.

### Checked

The derivation runs a **differential check** before anything is stored: the general root, called
with the bound arguments put back in place, and the specialized root, called with the rest, on
generated inputs for the unbound parameters (the generators shave's behavior fingerprints use),
must give the same result or throw alike on every input. A specialization that differs on any is
refused, with the input.

### Stored

- The specialized graph is stored as an implementation like any other (a `duc_implementations`
  row: its `graph_root`, packed form and links) under a contract derived from the general one: the
  bound parameters removed from the inputs, the name `<name>` with the bindings appended
  (`isNumeric{options:{"no_symbols":true}}`), conditions that mention a bound parameter dropped,
  level L0. The differential check's inputs and outcomes are its `evidence`. `yakcc emit` and
  `collectClosure` take it as any other root.
- A new table `specializations` (registry schema 31, not a graph format bump):
  `(root, from_root, bindings, derived_by, evidence)`, `bindings` the canonical JSON of
  `{ <param index>: <literal> }`, `derived_by` the reducer's name and version. Outside every
  identity, like `equivalence_links`. A receiver given the record re-derives `root` from
  `from_root` and `bindings` and refuses it if the roots differ.
- A binding that folds nothing and decides no branch is refused: the root would not be smaller.

### What does not change

- **No graph format version.** A specialized graph is made of the nodes graphs already have; the
  reduction produces no new node kind or label.
- The general root and everything that links to it are untouched.

## What it should buy, before building (from the four B22 cases, read from their sources)

| Need | Folds | Expected effect |
|---|---|---|
| `isNumeric(s, {no_symbols: true})` | `options.no_symbols` → `true`; the branch to `new RegExp(...)` and `_alpha.decimal[...]` drops | the `./alpha` module (7.7 KB, the largest part of the closure) leaves the closure |
| `formatISO(d, {representation: 'date'})` | `options?.in`, `options?.format`, `options?.representation` fold; `representation !== "date"` is false | the time-and-timezone half of the function drops |
| `isUUID(s, 4)` | `version === undefined` false; `4 in uuid` does **not** fold (`uuid` is a module statement) | little: the function is already small, and the 12-regex table stays (rule 6) |
| `isURL(s, {protocols: ['https'], require_protocol: true})` | nothing past `merge(options, default_url_options)`: the merged object comes from a call (rule 6) | **none** without evaluating pure calls on literal arguments |

So the simple case should pay for two of the four, and not for `isURL`. Evaluating a pure linked
atom on literal arguments at derivation time (running it, its result a literal) is the next
lever; it is left out here and proposed separately if the first two measure as expected.

## Order

1. This record, to the owner.
2. Graph side: the binder, the reduction, the differential check, the registry table, and the
   numbers for the four cases (function nodes, closure atoms, emitted bytes, general against
   specialized).
3. Search side, with lane:reuse (`find_modules` trying bindings a root's own defaults and option
   names suggest, never ones invented to fit the examples).
4. Emit and measure, lane:native.

## Measured (step 2, 2026-12-13)

The reduction on the four cases' real roots, shaved by `yakcc shave` from validator 13.12.0 and
date-fns 4.1.0 (graph nodes of the root's own function, links it still reads):

| Root, bindings | Nodes | Folded / branches | Links dropped |
|---|---|---|---|
| `isNumeric`, `{no_symbols: true}` | 32 → 9 | 4 / 3 | `_alpha` (the 7.7 KB alpha module) |
| `formatISO`, `{representation: 'date'}` | 104 → 38 | 14 / 2 | none (both read `_index` modules on the date half too) |
| `isUUID`, `4` | 22 → 22 | 0 / 0 | none: `[undefined, null].includes(version)` is a call |
| `isURL`, `{protocols: ['https'], require_protocol: true}` | refused | 0 / 0 | the options go through `merge` |

So the two cases the record expected to pay do, at the graph; `isUUID` pays nothing (a call, where
the record expected a comparison) and `isURL` none, as expected.

## Amendment 1 (2026-12-16, #2022): captures, a last use, array readers

The step-2 numbers left `isURL`. Its options go through `merge` (rule 7 below, not built yet), and
even with `merge` folded, nothing more folded: the object is captured by the `cleanUpProtocol`
closure, passed to `isFQDN`, and read by `protocols.indexOf`, and each of those is an escape under
rule 2. The rules proposed on #2022 for these, in the order they are built:

9. **Captures.** A closure node that captures a bound object, or a primitive the reduction made,
   has that capture bound in the closure's own graph and reduced there by the same rules; the
   closure no longer captures it. An object the closure writes or passes on stays a capture: a
   closure shares the one object across its calls, so a copy per call would not be the same.
10. **A last use.** A bound object that escapes at exactly one use (a call it is passed to, a value
    stored, the return) is made once from its literal, at the top of the function. That use, and
    every use not ordered before it on the heap, take the object made; the reads ordered before it
    fold, since nothing else holds the object and so nothing could have changed it yet. A closure
    made before that use folds its captured object (rule 9) only when its every use is a call of it
    ordered before the use. A nested object that a use at or after it takes would be a copy, not the
    object's own field: then the object stays unknown. Rule 10 is kept only where the result is
    smaller for it.
11. **Array readers.** A method of `Array.prototype` that only reads its receiver and returns a
    primitive (`indexOf`, `lastIndexOf`, `includes`, `join`), read from a bound array and only
    called, is called on a copy of the array, so it is no use of the bound array.
8. *(next)* **Module constants**: a module statement that declares a literal and is never written
   is read as that literal (validator's `uuid` table, `default_url_options`).
7. *(next)* **Pure calls on literal arguments**: a call whose callee is a linked atom the
   derivation can run, on literal arguments, folds to its result when the result is a literal
   (`merge(options, default_url_options)`).

Rules 1–4 now also hold where they did not:

- A read of a member the bound value inherits (`a.indexOf`, `o.toString`, `"toString" in o`) no
  longer folds to `undefined` / `false`; an absent one still does.
- A branch whose condition was itself a decided selection (`if (o.a ? x : y)`, `if (o.a && x)`)
  keeps its joins. Its condition is now the value the selection chose, as its joins' conditions
  are. Before, the result did not emit.
- A branch lying on a side not taken is dropped with that side. Before, it was moved to the top
  level with a condition nothing made.

The reducer is `duc/specialize@2`.

### Measured (validator 13.15.35, function nodes, differential check on 16 URLs)

| Root, bindings | Before (`@1`) | After (`@2`) |
|---|---|---|
| `isNumeric`, `{no_symbols: true}` | 32 → 9 | 32 → 9 |
| `isUUID`, `4` | 21 → 14 | 21 → 14 |
| `isURL`, `{protocols: ['https'], require_protocol: true}` | 390 → 395 (merge) | 390 → 395 (merge) |
| `isURL` with `merge` folded by hand (what rule 7 would give), the merged options bound | 385 → 401, 2 folded | **385 → 343**, 46 folded, 9 branches |

With `merge` folded, the closure's link to `_includesString` drops. `_checkHost` and `_isFQDN`
stay: `options.host_blacklist` is read after `isFQDN(host, options)`, which may change the object
it is given, so that read is not folded. The simulation posted on #2022 (319 nodes) folded that read
too, and so was not exact; 343 is the exact number. Nothing changes for the three roots as they
are until rules 8 and 7 are built.

**The closure is now emitted for these roots (#2022 step 4, lane:native).** Each of them is a
definition inside a CommonJS module (Babel's and date-fns's output) that reads the module's
bindings (`_assertString`, `_index`). The specialized root is a new atom that reads them from
outside the module. Where a function of the module assigns such a binding (Babel's hoisted function
reading `var _assertString`, assigned after it), the lifter holds it in a cell. The emitters
refused it, because the module's declared value is the cell's value when the module ends. Now, for
a CommonJS module stored as one statement:
- the emitted copy binds such a name to its cell;
- in TypeScript, the module's getter reads the cell's value;
- natively, the binding read is followed by a get of `value`, where it is read.

Other targets still refuse it, and no stored graph changes. `yakcc specialize`'s check loads the
emitted closure with its own `require`.

On the ship-gate step `specialize`, a root whose reduced function reads no such binding is
specialized (nodes 26 → 5, closure 2 → 1 atoms, 2296 → 110 bytes, agreeing on 48 inputs), emitted
and run. On the step `specialize-module-binding`, a Babel module's function is specialized (nodes
17 → 9, agreeing on 48), emitted and run.

**The closure does not shrink yet.** validator's `isNumeric` with `{no_symbols: true}` is checked
on 48 inputs and stored, but the emitted closure is 18,736 → 18,994 bytes, 4 → 4 atoms. With
`YAKCC_SPLIT_MODULES=1` it is 15,994 → 16,240 bytes. The module's Babel trailer is recorded as
`effect: "some"`:
- `module.exports = exports.default`
- `module.exports.default = exports.default`
- `Object.defineProperty(exports, "__esModule", …)`

So the trailer is kept. Because it reads `exports.default`, it keeps `exports.default = isNumeric`,
the general function, and through it `_alpha`. All three statements touch only the module's own
exports, which this closure does not read. The lever is the shave recording them as writes to the
module's exports, so that a closure that does not read the exports drops them.

### Rule 7's built-in half, and rule 8's reducer half (2026-12-16)

- **Rule 7, built-ins.** These are evaluated when the receiver is a literal string, or an array of
  literals that only this read takes, and every argument is a literal:
  - the methods of `String.prototype` that run no user code on primitive operands and do not
    depend on a locale (`slice`, `toLowerCase`, `includes`, `replace` with string arguments, …);
  - the readers of `Array.prototype` (`indexOf`, `lastIndexOf`, `includes`, `join`).

  A string's `length` folds. A call that throws, or would make a string longer than 64 KiB, stays.
  This folds 13.12's `[undefined, null].includes(version)` in `isUUID`.
- **Rule 8, the reducer's half.** `specialize` takes `constants`: free names, each with a literal
  value. A constant is read as its literal where the root reads it by member, in the root and in its
  closures. If the root lets it escape, there or in a closure, it is not read through anywhere, and
  it never takes a last use, because the module shares the one object.
- **Rule 8, the CLI's half,** is still to build: establishing that a name is a constant (a module
  statement that builds a literal, which no statement writes and which the module's other code
  reads only by member). It lands with rule 7's linked half. Neither moves a shipped root alone:
  isURL passes `default_url_options` to `merge`.

The reducer is `duc/specialize@3`.

Next for linked atoms (rule 7) is recognising Babel's and TypeScript's helpers by their graph.
`merge` calls `_typeof`, which reassigns its own module binding on its first call, so without
that recognition `merge` cannot be established pure.

### Rule 7, linked atoms: compilers' helpers known by their graph (2026-12-16)

`duc`'s `knownHelper(graphIdentity)` names a stored atom that is one of a fixed table of compiler
helpers. Each entry gives the helper's source, which argument objects it may write, and its
behaviour. The sources are lifted when the table is first read, so the table follows the graph
format: a helper is recognised by its graph, never by its name. The table holds Babel's `_typeof`
and `_interopRequireDefault`. Across B10's packages each lifts to one graph (`_typeof` in 122
files, `_interopRequireDefault` in 103). On a real shave of validator's `util/merge.js`, the stored
`_typeof` atom is recognised. The table only names helpers. The probe, the purity check and the
run that use it come next, as posted on #2022.

### Rule 7, linked atoms: which argument objects a callee may write (2026-12-16)

`duc`'s `purityOf(graph, resolveCallee)` reads, from a function's graph, which of its arguments'
objects it may write, or why that is not established. It holds for arguments that are plain data,
the literals rule 7 runs a callee on. A write passes when it lands on:
- an object a parameter holds, or one read from it (through `arguments[i]`, loops' carries and
  closures' captures);
- an object the function makes.

A call passes when its callee is a free name's member chain whose summary the caller gives (a
known helper, or a linked atom that passed this analysis). The callee's writes then land on what
the call passes.

These fail, with the reason:
- a write to anything else;
- a free name read as data (module state may change between calls);
- a call of a callback, of an argument's method, or of a closure;
- a function the graph makes, handed to a callee;
- `new`;
- an async function or a generator.

Validator's `merge`, as Babel ships it, with `_typeof` known by its graph, writes its first
argument and nothing else. The probe that resolves `isURL`'s callee to `merge`'s atom, and the run
on copies, come next.

### Rule 7, linked atoms: a function its module makes (2026-12-16)

A shaved module is one atom, and its functions are closure nodes of its graph. Each function's
first parameters are what it captures from the module: module state. `purityOf` takes them as
`captures`:
- a capture may only be called, with a summary the caller establishes;
- a capture read as data, or written, fails.

A module binding the module reassigns lives in a cell. Babel's `_typeof` reassigns itself, so
`merge` captures `_typeof`'s cell and calls its `.value`. Such a cell is accepted when every write
of it in the module's own graph is of one known helper; the helper's own rewrite of itself keeps
its results. The helper table now also knows each helper as a function a module makes (its
captures, the cell, give it another graph). `arguments[i]` is the function's i-th own parameter,
after its captures.

On validator 13.15's `util/merge.js` as one module, `merge`, with `_typeof` reached through its
cell, writes its first argument and nothing else.

### Rule 7, linked atoms: the reducer's half (2026-12-16)

`specialize` takes `evaluateCall`. A call whose callee is a free name's member chain
(`(0, _merge.default)(options, default_url_options)`), with every argument a literal the walk
knows, is offered to it as `{ symbol, path, method, args }`. `method` says whether the function is
called with the chain's object as `this`, which `(0, f)` avoids.

The evaluator is the caller's, which has established the callee (#2161, #2165). It answers with:
- the result;
- each argument as the call left it;
- the argument the result is, if it is one;
- whether every member the chain read was a data property.

The reducer folds the call, unless:
- an argument the call changed, or that the result is, has another use;
- an argument the call changed, or that the result is, is a module constant;
- an argument the call changed, or that the result is, is a nested part of a bound object.

An object result is bound under an index of its own (from 1,000,000), so rules 2, 3, 9 and 10 read
it as they read a parameter. The chain's member reads go with the call only when they were data
properties. A read that begins the heap's order stays.

On validator 13.15.35's `isURL`, bound to `{protocols: ['https'], require_protocol: true}`, with
`default_url_options` given as a constant, and an evaluator that runs validator's own `merge`
(which #2165 establishes):
- the function goes from **390 to 343 nodes**, with 47 folded and 9 branches;
- `_merge`, `_includesString` and `default_url_options` leave its links;
- it agrees with the general function on 16 URLs.

The CLI's half comes next: the probe that resolves the callee to its atom, the run on copies, and
establishing module constants.

### Rule 7 and rule 8, the CLI's half (2026-12-16)

`yakcc specialize` now gives the reducer a module's constants and an evaluator for its own
functions. Both are read by running the root's own closure, through a probe: a root that returns
the values of the root's linked free names. The probe is collected with the root, in the root's
module, and emitted with each function tagged with where its graph makes it (`tagFunctions`,
probe only).

**A module constant (rule 8)** is a free name whose value is plain data:
- In a whole module, the module's graph must capture it into the root's function alone. A `var`
  kept in a cell must be written once, at its declaration, and the root must not write it.
- In a module stored as its statements, the module record (every statement, kept or not, since a
  function it exports can be called by anyone) must show one statement declaring it, and no other
  reading or writing it but the root's.

**A call (rule 7)** of a free name's member chain is evaluated only when all of these hold:
- every member the chain reads is a data property;
- the function it reaches is tagged;
- `purityOf` establishes that function's graph, which includes:
  - its helpers, known by graph;
  - the cells holding them;
  - the module's other functions, established the same way (four deep);
  - in a module stored as its statements, the function parts its free names name, which no other
    part rebinds.

It then runs in the sandbox, on copies, under a time limit, and its result and its arguments after
it must be plain data.

**Measured** on validator 13.15.35's `isURL`, shaved with the files it requires, bound to
`{protocols: ['https'], require_protocol: true}`:
- It now derives (before: refused, "the root would not be smaller"): **388 → 339 nodes**, 44 folded,
  9 branches decided, agreeing with the general root on 48 probe inputs.
- Shaved as statements (`YAKCC_SPLIT_MODULES=1`): the emitted closure goes from 63,271 to 60,572
  bytes. `merge` and `includesString` are no longer reached; `isFQDN`, `isIP` and `checkHost` are.
- Shaved as whole modules (the default): the closure grows, 80,196 to 117,747 bytes. The whole module
  keeps the general function, and the specialized root links the module's helpers again on its own.

The reducer is `duc/specialize@4`. Ship-gate step `specialize-pure-call`.

