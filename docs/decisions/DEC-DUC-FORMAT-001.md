# DEC-DUC-FORMAT-001: the DUC graph format, as locked

**Status:** Accepted. The format is version 7; each version from 4 on is a section below. It can be reopened again if a serious lack is found; reopening is a new format version with a migration, as below.
**Date:** 2026-11-24 (proposed), 2026-11-27 (locked), 2026-12-05 (version 4), 2026-12-11 (version 5)
**Issue:** https://github.com/cneckar/yakcc/issues/1292 (the lock); unblocks #1291
**Parent:** #1275

---

## What this fixes

The format is what a graph can express and how its identity is computed. Every stored atom's
identity depends on it, so after the lock a change to anything below needs a new format version
and a corpus migration.

**Not locked**, because each is a versioned side table keyed by identity or root:
- signatures, trust levels, target records, attestations, evidence and provenance;
- the TypeScript cache;
- the lifter version.

**The lifter is not frozen.** A graph is self-contained, so a graph from an earlier lifter stays
valid. A better lifter may give a different, also valid, graph for the same contract.

## The graph

A graph (`packages/duc/src/types.ts`) has:
- **nodes**;
- **values**, each the output of exactly one node;
- **observations**, the values the atom returns, in order;
- its **branches**;
- a **mode**: `async`, `generator` or both, when not an ordinary function.

**Node kinds:**

| Kind | What it is |
|---|---|
| `param-source` | A parameter. Its label is its index, with `...` for a rest parameter and `=` for one with a default (which sets a function's `length`, #1370). A TypeScript `this:` parameter is erased and is no parameter. |
| `literal-source` | A literal, labelled by its normal form (#1303): numbers and strings as canonical JSON, cooked template parts, sorted regex flags. |
| `diamond-source` | A reference the atom does not own. It carries a reason, a symbol and a module (DUC §2). The reasons are `platform-primitive`, `free-identifier`, `unlinked-reference` and `unresolved-module`. |
| `op` | An operation, named by its label (below). |
| `sel` | A join or select. Its condition is an ordinary input (control as data). |
| `loop` | A loop, as one node. Its body is the region `<id>.b`, with carried values, invariants, `next`, and a condition or an iteration (`for…of` over values, `for…in` over keys). |
| `carry-source` | Inside a loop body: a carried value (`carry:<i>`, `carry:<i>:heap`), an invariant (`invariant:<j>`), or the current element (`element`). |

**Structure:**
- **Regions.** A node inside an `if` or a loop carries its region path (`b0.t/L3.b`). A value leaves a branch only through a join.
- **Closures.** A closure node holds its own graph. Its first parameters are the captured values, which are the node's inputs.
- **The heap token (#1285).** Every heap operation (a call, `new`, a member read or write, `in`, a spread, an opaque summary, a throw) takes the previous heap operation's token as its last input and is marked `order: 1`. Their order is structure.
- **Conversions are ordered (#1370).** An operator that converts an operand (ToPrimitive, ToNumeric, ToString: arithmetic, comparison, `==`, bitwise, unary `+ - ~`, a template substitution) may run user code (`valueOf`, `toString`, `Symbol.toPrimitive`). It is a heap operation unless every operand is certainly a primitive: a literal, a primitive constant, another operator's result, a join of those, a loop invariant or closure capture whose outer value is one. `x == null` and `x != null` convert nothing. Such an operator, and `in` and `instanceof`, also run only on the paths that reach them.
- **Array destructuring is the iterator protocol (#1370).** It is lifted through the existing operations as ECMA-262 does it: GetIterator through `Symbol.iterator`, IteratorStepValue with the result-is-an-object check, and IteratorClose when the pattern ends before the iterator does. It adds no node kind and no label. It reads the platform's `Symbol`; under a binding of the program's own named `Symbol` it is refused.

## Labels

A label is part of identity. The families are:

**Operations by meaning** (DEC-DUC-CROSS-LANGUAGE-OPS-001, `ops.ts`):
- ECMAScript's operators are `js.*`: `js.add`, `js.neg`, `js.strict_eq`, `js.typeof`, `js.add_assign`, …
- The generic operations are `f64.*`, `str.*`, `bool.*`, `list.*` and `rem.truncated`. They are chosen from the contract's types by `byMeaning` (below).

**Member and element access:**
- reads `.name` and `?.name`, writes `.name=`;
- `ElementAccess` (and `ElementAccess?.`), `[]=`;
- `delete.name`, `delete[]`;
- `super.name`, resolved through the home object: a class's prototype, or an object literal's (#1370).

**Calls:** `CallExpression`, `CallExpression?.`, `NewExpression`, `super`.

**Constructors:**
- `ArrayLiteral`, `...` (spread);
- `object:[keys]`, `template:[parts]`, `tagged:[[cooked, raw]…]`;
- `class:…`;
- the closure kinds: `closure`, `async closure`, `function`, `function*`, …. A function declaration or expression is `function` (it has a `prototype` and constructs) whether or not it reads `this`; an arrow and a method are not;
- `function-self`, `class-self`, `this`.

**Control and effect:**
- `throw`, `AwaitExpression`, `YieldExpression`, `YieldExpression*`;
- the try primitive `__yakccTry`, as a call of a platform primitive;
- `heap` on a `sel` of the token.

**Results of a module statement:**
- `declares:[names]` (#1290);
- `completes:[names]` (DEC-DUC-FRAGMENT-COMPLETION-001);
- the bindings `binding` and `binding=`;
- `Uninitialized`.

**Opaque summaries:** `<Kind>#<hash>`, the hash of the construct's normalized text. Each is counted, and is allowed only where the gate admits it (DEC-DUC-GATE-REJECT-001).

## The choice of operations

`byMeaning(graph, contractSignature(contract))` is part of the format, not of the lifter.
- An operation is generic exactly when the #1277 inference, seeded with the contract's input types, gives each operand one kind in the operation's row of DEC-DUC-CROSS-LANGUAGE-OPS-001's table.
- So **the inference rules that decide those kinds are locked with the format.** A better inference that would choose differently is a new format version.
- **A closure is chosen under the types it is made and called with:**
  - its captures take the outer graph's types;
  - its own parameters take the union of the argument types over every use, but only when every use is a direct call or an array method's callback (element, index, array) on an array of known element type, reached through loop invariants;
  - any other use (returned, stored, carried, passed elsewhere), a rest parameter, or a call of itself leaves its own parameters unknown.
- A stored graph is in chosen form: a receiver chooses again and refuses a graph that changes (federation check 3).
- **An operand that may be a BigInt (version 4, #1760).** A bitwise operator other than `>>>`, and `~`, unary `-`, `++` and `--`, give a BigInt on a BigInt. The inference says so:
  - an operand that is certainly a Number, or a primitive that converts to one (string, boolean, `null`, `undefined`), makes the result a Number, since a Number with a BigInt throws;
  - otherwise a BigInt operand makes it a BigInt;
  - otherwise (an object, or a type not known) the result is not known.

  `>>>` and unary `+` throw on a BigInt, so their results are always Numbers.

## Canonical form and identity

`canonicalizeGraph` (`canonical.ts`):
- **Values and nodes** are numbered by a structural key, refined by use until stable. Parameters keep their index.
- **Branches** are numbered by condition and contents. **Loops** are numbered by the position of their node.
- **Literals** are hoisted.
- **Commutative operands** are put in structural order: the cases of `===` and `!==`, plus `f64.add` and `f64.mul`.
- **Invariants and closure captures** are put in structural order.
- **A join's dead side** (an `if` side that throws on every path) is `undefined` (#1316).

The keys:

    identity   = BLAKE3(canonical JSON of the canonical structure)
                 (kind, label, order, inputs, outputs, diamond, region, loop, closure identity; obs; branches; mode)
    graph_root = BLAKE3("yakcc-duc-graph" ‖ u32be format_version ‖ identity ‖ BLAKE3(sorted links))
    block_root = BLAKE3(spec_hash ‖ graph_root ‖ proof_root)

These are in DEC-DUC-GRAPH-ROOT-001. **Links** say which contract each reference calls. They are outside the identity, which stays the structural key, but inside the root.

## Encoding

`packGraph` (`store.ts`) writes the canonical structure, compacted (`compact.ts`) and Brotli-compressed. It carries:
- the format version;
- the links;
- the lifter version, as provenance.

`unpackGraph` reads only the versions it knows.

The compressed bytes are not hashed: the identity and the root are computed from the canonical graph
before compressing, and a receiver decodes the bytes and recomputes both. So the compression level
is not part of the format. A structure over 4 MiB (`BROTLI_BEST_MAX_BYTES`) is compressed at quality 9
and every other at 11: llhttp's parser, 58 MB, took 100 s at 11 and takes 8 s at 9 (#1652).

## Evidence, by criterion (#1292)

1. **Corpus stability:**
   - the gate is at reject;
   - round trip on the full corpus, and 61 / 61 on the pinned sample after #1316;
   - two shaves give identical identities;
   - the self-shave passes in CI.
2. **Second language:** Python raised to graphs (#1298). Operations are named by meaning, and the same function from Python and from TypeScript gets one identity where its operations are generic (#1310).
3. **Lowering prototypes:**
   - Python, Go, Rust (#1299);
   - wasm and WasmGC beyond numbers (#1300, #1315);
   - JVM: #1311. It found no gap of its own in the format, and the gaps it filed (#1349, #1352, #1360) are fixed. Its remaining work (regex wiring, stack-map frames) is lowering work, not format work.
4. **Native objects:** eight (architecture, object format) pairs. Programs run identically to Node on x86-64, AArch64, ARMv7 and RISC-V (#1294–#1296).

## Consequences

- **At the lock,** `GRAPH_FORMAT_VERSION` became 3. It was 2, before the BLAKE3 identity, the root, the literal normal form, the completion record, operations by meaning and the semantics of #1370. Graphs stored at versions 1 and 2 have the same encoding and are still read, under their stored roots, until #1291 migrates them.
- **#1291 then migrates** the registry's DUC implementations and the bootstrap manifest to these identities and roots, which DEC-DUC-GRAPH-ROOT-001 deferred. No stored database is rewritten before then.
- **After the lock,** a change to a node kind, a label family, the operations vocabulary or its choice rule, the canonical order, or the identity or root hashing is a new format version with a migration.

## Version 4 (2026-12-05, #1760)

**The lack.** At version 3, the rules for a bitwise operator, `~`, unary `-`, `++` and `--` said the result is a Number whatever the operand. On a BigInt, JavaScript gives a BigInt. So `byMeaning` chose `f64.*` operations on BigInts. For example, the `+` of `(a & b) + (a | b)` over `bigint` was stored as `f64.add`. A lowering that implements `f64.add` as a float addition computes something else. Receivers also refused correct raised code: on a mirror of zlib, 11 of 176 implementations were refused for "the result is integer, and the contract says bigint".

**How the whole class was checked.** Before version 4, every operator was checked against what JavaScript actually produces:
- binary operators, compound assignments, unary operators, `++` and `--`;
- over operands declared number, bigint, string or boolean, and operands of no known type.

The inferred type was compared with the runtime type of the evaluated result. At version 3 there were 32 unsound cases, all of this one kind: an operand that may be a BigInt inferred as a Number. Version 4 has none. The check is kept as a test (`infer-types.test.ts`).

**What changes.** Only the choice of operations. The encoding, node kinds, labels, canonical form and hashing are unchanged. A graph whose operations are chosen the same way gets the same identity, but a new root, because the root commits to the format version.

**The migration.**
- Graphs stored at versions 1 to 3 are still read, under the roots they were stored with.
- A receiver chooses again under version 4's rules. It refuses a version-3 graph that version 4 chooses differently (check 3) and accepts any other. A wrong graph cannot be relabelled in place: an operator that converts an operand of unknown kind is a heap operation (#1370), and the choice took that order out of the graph when it named the operator generic. Re-lifting from source restores it, so a graph is stored at version 4 by shaving its source again.
- As at version 3, the shipped corpus is migrated by regenerating it: the bootstrap shaves from an empty registry, then the manifest (`bootstrap/expected-roots.json`) and the seed pin (`packages/cli/src/seed-asset.ts`) are replaced with the regenerated ones.
- A local registry is re-seeded by `yakcc init`. Atoms a user shaved themselves are stored again at version 4 the next time their source is shaved.

## Version 5 (2026-12-11, #1953)

**The lack.** `byMeaning` names an array's `.length` `list.length` and an element read `list.get`, and took them out of the heap's order with the other generic operations: "on operands of the kinds a generic operation takes, it converts nothing: it is not ordered". That holds for a string, a number and a boolean, which do not change. An array does: `push`, an element write or `splice` changes its length and elements. Unordered, a read floated to wherever its operands were ready, before the writes it follows. `function f(x) { const t = []; const n = t.length; t.push(x); const m = t.length; t.push(x); return t.length + t[1] + n * 100 + m * 10; }` gave `NaN` for `f(7)` (Node: 19), in every lowering, because the stored graph was wrong. It showed in B2: ajv's `Ajv2020` threw `MissingRefError`, since fast-uri's `recomposeAuthority` read `uriTokens.length` before its host was pushed.

**What changes.** A generic operation with an array operand keeps the heap order the lifter gave it. It is still named by meaning (`list.length`, `list.get`). Nothing else changes: the encoding, node kinds, labels, canonical form and hashing. A graph that reads no array after an ordered operation gets the same identity, and a new root, because the root commits to the format version.

**The migration.** As for version 4:
- Graphs stored at versions 1 to 4 are still read, under the roots they were stored with.
- A receiver chooses again under version 5's rules and refuses a version-4 graph that version 5 orders differently (check 3). The graph is stored at version 5 by shaving its source again.
- The shipped corpus is migrated by regenerating it, then re-pinning the manifest and the seed.
- A store that reads only up to version 4 (the hosted commons until it is deployed) refuses a version-5 graph at decode. A sender keeps such a graph queued, as it does one refused for a contract the store lacks (`refusedForWhatTheStoreLacks`), so the commons gets it once it reads version 5.

## Version 6 (2026-12-12, #1825)

**The lack.** A function's name is observable: `f.name`, and what a stack trace shows. Up to version 5 it was not in the graph. Emit read it from the node's `origin` annotation, which is not identity and which federation does not send. So the same graph emitted from its source registry gave `compare.name === "compare"`, and from a mirror `""`. Neither registry's graph could say which was right. The owner's decision on #1953 was one bump carrying both #1953 and this. Version 5 shipped without it, so it is version 6. Nothing was released at version 5: no package, no pinned seed, and the commons refuses every version-5 graph. So the seed and the commons are still rebuilt once, from version 6.

**What changes.**
- A closure node made by a function declaration, a function expression or an arrow, and a class node, carry `name`: the function's own name, else the one ECMAScript gives it where it is written (NamedEvaluation). This includes:
  - a binding it initializes or an identifier it is assigned to;
  - a property key: an identifier, a string, a number as its canonical string, or a private name `#p`;
  - a class field;
  - a parameter or element default;
  - `default` for `export default`.
- `name` is absent when the name is "".
- A method's, accessor's or constructor's name is already its key in its object's or class's label, so it carries none.
- `name` is part of identity and of the canonical order's node signature.
- A function that is the value of an object entry with a computed key (`{ [Symbol.iterator]: () => .. }`) is named by the key when the object is made. Its closure node carries `namedByKey: 1` instead of a name, and its one use is that entry.
- A class, or a class field's function, under a computed key is not lifted as a closure: it stays opaque, as an unliftable one was before.
- The compact encoding gives a named node an 11th element: the name's string index, or -1 for `namedByKey`. A node without either encodes as before.
- The line form ends a named node's line with `named <json string>`, or `named [key]` for `namedByKey`.
- `LIFTER_VERSION` is 76.

**What emit writes.** The TypeScript lowering writes each name exactly:
- an anonymous function as `(0, () => ..)`;
- a name a `const` can carry in that scope as that `const`;
- any other name through a key: `({ "q r": () => .. })["q r"]`. ECMAScript names the function by the key, and the lifter reads that expression back as the function alone.
- A function named by its entry's computed key is written inline in that entry, `{ [k]: () => .. }`.
- A recursive function reads itself by its name. If the name cannot be that binding, it is refused, and so is a class that reads itself under a name that cannot be its binding.

The Go, Rust and Python lowerings have no place for a JavaScript function's name. Each writes a note after a named closure, a string statement `"yakcc:name=<json>"` that runs as nothing, and raising writes the name back from it. A function named by a computed key is refused there, as an async closure is. The native lowering (`emit-llvm-boxed`) reads `name` too: a closure's and a class's name come from the graph, not from `origin.text`, so a mirror, which holds no source text, emits the same native code. A function named by a computed key (`namedByKey`) is named by its object entry at run time, from the key's value (`[description]` for a symbol).

**The migration.** As for versions 4 and 5:
- Graphs stored at versions 1 to 5 are still read, under the roots they were stored with. A graph stored before version 6 has no names, so a receiver re-lifting its source refuses one that names a function (check 3). The graph is stored at version 6 by shaving its source again.
- The shipped corpus is migrated by regenerating it, then re-pinning the manifest and the seed.
- A store that reads only an older version refuses a version-6 graph at decode. The sender keeps it queued (`refusedForWhatTheStoreLacks`) until the store reads version 6.

## Version 7 (2026-12-12, #2006)

**The lack.** Take an `if` where both sides go on to the code after it, and one of them may `return` early. The lifter copied that code into each side. Each such `if` roughly doubled the function's graph:
- 14, 33, 70, 143, 419 and 708 nodes for one to six of `if (a) { if (b) return done(e); n++; }` in a row;
- jsonwebtoken's `verify.js` (8.6 KB): 7,896 nodes, emitted as 1.27 MB of TypeScript with 105 functions.

The registry's packed form shares the repeated subgraphs, so the stored graph looked small. But the graph and everything lowered from it carried every copy. A bound already existed: after 4 copies on one path, or for a tail over 4,000 characters, the rest ran once under the return state. That bound was only a cap on the doubling.

**What changes.** Such an `if` no longer takes the code after it onto its sides. The code runs once, under the return state, as it already did past the bound. The graph is linear in the source:
- the same six `if`s: 22 to 112 nodes;
- `verify.js`: 810 nodes, emitted as 80 KB with 18 functions.

One case still copies, bounded as before: a side whose exit is a `return` inside a loop, which the return state does not carry yet.

**Types are kept.** A first landing of this version (#2012, reverted by #2018) typed such a function's result `T | undefined`: the return state's value starts as `undefined`, and inference read both sides of the state's selections. Shave refused llhttp's three `mul_add` functions and their callers, and musl's `try_avail` with `malloc` (ship gate `shave-c-budget`, `emit-c-libc-startup`). Now:
- The lifter folds the state's constant selections where it makes them: a selection on a literal condition is the side it takes, one with the same value on both sides is that value, two equal literals are one, and `c ? c : true` of a boolean `c` is `true`. Where every path has returned, the flag is `true` and the result is the joined returns.
- Inference reads `c ? c : r` as true where `c` holds, as it reads `c ? true : r`, and reads a value the state keeps (`done ? current : returned`) by its condition (`narrowed`): the earlier return where one happened, never the start.

llhttp shaves 64 of 64 functions, and `page_bytes_sum` with musl's `malloc`, again.

**The migration.** As for versions 4 to 6:
- Graphs stored at versions 1 to 6 are still read, under the roots they were stored with.
- A receiver re-lifting a version-6 graph's source gets the version-7 graph wherever this applies, and refuses the old one (check 3). The graph is stored at version 7 by shaving its source again.
- The math roots' table is regenerated; every root changes, because a root commits to the format version.
- The shipped corpus is migrated by regenerating it and re-pinning the seed.

## For the next version: the heap chain's first read, unordered by the types (#2793)

**The defect.** The lifter writes a function's first heap operation with no token, and the next one reads its value as the token. `byMeaning` makes a string's `.length` and a comparison of numbers unordered, and sends each token past the operations it unorders. It never unorders the first operation, which has no `order` to drop. So where that first operation is such a read, the operation after it keeps the read's value as its token, although no read is ordered any more.

The identity then names which of two unordered reads came first: `a.length < b.length` and `const n = b.length; a.length < n` give two graphs. #2793 P1's measurement found 23 of 1,613 stored graphs that take a token so: 11 admitted starter-pack roots, 4 callees and 8 of the sessions' functions. The 11 roots:
- `@chainsafe/is-ip@2.1.0` `lib/parse.js#parseIPv4` and `#parseIPv4Mapped`;
- `react-native-uuid@3.0.0` `dist/cjs/sha1.js#sha1` and `dist/cjs/md5.js#md5`;
- `@sizucen/slugify@1.0.7` `dist/slugify.js#slugify`;
- `@pnpm/deps.graph-sequencer@1101.0.1` `lib/index.js#computeStronglyConnectedComponents`;
- `@textlint/regexp-string-matcher@2.0.4` `lib/regexp-string-matcher.js#createRegExp`;
- `ip-address@10.7.7` `dist/v6/regular-expressions.js#padGroup`;
- `base64-url@3.0.1` `dist/index.cjs#unescape`;
- `pure-xxhash@0.1.0` `src/input.ts#encodeToScratch`;
- `@magikmaker/email-validator@0.1.0` `dist/index.cjs#editDistance`.

They emit today because the emitter wrote their reads in the source's order.

**Until then.** The TypeScript emitter writes the read the token names before every other heap read the types left unordered in its region (`firstReadOrder`, `ordering.ts`). So the text lifts back to the stored graph. A text that already had that order is written as before.

**The fix, at the next version.** `byMeaning` treats a chain's first operation like any ordered one. When the types unorder it, what read its value as the token reads the heap's start: an ordered operation takes no token and drops `order`, as the lifter writes one after the start; a heap select or a loop's heap carry reads the start's `undefined`.

It is not made now, because every root commits to the format version: all 200 locks and every root in the commons would move a week before the candidate, for 23 graphs (steward, #1667, 12-28).

## For the next version: a member store rebinds the name it is written through (#2348)

**The defect.** After `o.k = v` on a name `o` the lift holds (not a cell, not a binding outside the atom), the lifter binds `o` to the store's output, "the written object after the write" (`assignTo`, `lift.ts`). Whatever reads `o` after it reads that output. A store written through another name, `const t = o; t.k = v`, rebinds `t` only, and what reads `o` after it reads the object before the store. At run time the two are one object, so the programs are the same. Their graphs are not: the identity names which name the object was written through.

It shows where the name is declared in the same text, so that the store's output flows somewhere. lane:native's case (#1667, 04:24 UTC 12-29):

| Text | Identity |
|---|---|
| `f.K = 1; export function f(x) { return x + f.K; }` | `1b6668bee5af…`: the declaration binds `.K=(f, 1)` |
| `{ const t = f; t.K = 1; } export function f…` (`let t` the same) | `da8d78ef8f53…`: the declaration binds `f`; nothing reads the store's output |
| `export const o = {}; o.K = 1;` | `baf61f935a7d…` |
| `export const o = {}; { const t = o; t.K = 1; }` | `68f1e77fc19f…` |

Where the name is free (the shave stores `hash.BASE = …` as a statement of its own, #1958), or is a `var` assigned after the store, the two forms lift to one graph.

So a statement the shave stored on its own cannot always be written back as its source wrote it into a file that declares the name. The emitter writes it through a copy, and the file lifts back to the stored graph. On main at 44f0d2c8 (the starter-pack lock check's emits):
- **At module level, 4 pinned roots:** `fnv1a@1.1.1` `index.js#hash` (`hash.BASE = 0x811c9dc5`, `hash` a function declaration); and `cidr-regex@7.1.2`'s `dist/index.js#cidrRegex`, `#v4` and `#v6` (`const cidrRegex = (opts = {}) => …;` then `cidrRegex.v4 = v4;` and `cidrRegex.v6 = v6;`).
- **Inside functions, the same form:** 35 more pinned closures write a store through a copy of a local name (`{ let $v$ = x; $v$.k = … }`), 39 of 200 in all. Whether this defect is what keeps each copy has not been measured one by one.

It is not the heap-chain defect above: no order between operations is involved, only which name a store rebinds.

**The fix, at the next version, to be measured before it is chosen.** One of:
1. A member store rebinds no name: the heap token alone orders it before what reads the object after it, as it orders a store through a copy now.
2. It rebinds every name the lift knows holds the same object.

Option 1 is the smaller rule, and it makes the two forms one graph whichever name they write through. Either changes the identity of every graph with a member store on a held name, so it waits for the version that the heap-chain fix waits for.

**Measured 12-29, on a branch, against 7 of duc's 226 test files** (`lift`, `lift-semantics`, `emit-ts`, `emit-lift-back`, `emit-ts-strict`, `by-meaning`, `canonical`; 405 tests). Neither option is ready as written:

| | Both forms one graph | Under that option | Fails |
|---|---|---|---|
| Option 1 | yes, the copy form's identity (`da8d78ef…`; `68f1e77f…`) | `return o` after `o.v = n` returns the object before the store, so the graph no longer says `n` reaches the result; the emitter writes a copy for a direct store too | 3: two influence tests in `lift.test.ts`, one in `emit-ts.test.ts` |
| Option 2 | yes, the direct form's identity (`1b6668be…`; `baf61f93…`), so text that stores on the name keeps its graph | the emitter writes a store whose object keeps its old value through a copy (a cell written as `{ value }`), and that copy now rebinds the name too | 17 round trips in `emit-ts.test.ts` and `lift-semantics.test.ts` |

It is also wider than a copy. On main, `(o).v = n` lifts to another graph than `o.v = n` (`5361e09a…` and `f45fc9aa…`), since only a store through a bare name rebinds it. Option 2 leaves that difference, and the emitter would be left to use it as its way to write a store that rebinds nothing. Only option 1 takes the name a store is written through out of identity. It needs influence to follow the heap token from a store to the reads ordered after it, and the emitter to write a store on the name. That is the version's first work after the tag (steward, #1667, 09:45 UTC 12-29).

**Corrected 12-29: following the heap token is not enough, and the same gap is on main now.** In `o.v = n; return o` under option 1, nothing reads the heap after the store: `return o` reads the object's value, not its fields. So no rule over the heap token links `n` to the result. The graph must also say that the result is read after the store. One way is that the result carries the final heap token. The same gap is on main for any store that rebinds nothing. Each of these keeps the store in the graph, but influence says `n` does not reach the result:
- `const t = o; t.v = n; return o`
- `(o).v = n; return o`
- `const b = a; b[0] = n; return a`

In the shaved sources of a registry from 12-27 (6,893 sources, 2,103 with a member store), **17** have a store whose object reaches the result while the store itself does not. They include `this.raw = …` then `return this` (semver's `Comparator`), and `return (v.__returned = v)` (lru-cache). What influence feeds is wrong for those graphs today:
- the shave's influence record;
- a contract's nondeterministic effect (`base-set.ts`);
- the search signature;
- compile's refinement check.

A rule in `influence.ts` alone could close it without an identity change. But it would change contract effects, and no contract text changes before the candidate. So it waits for this version: the result reads the final heap, which makes option 1 sound and closes the 17 with it.

**The two ways to close it, measured 12-29** on a branch. Both were run over the shaved sources of the same registry (10,556 sources, duc at main), and both make the cases above sound:

| | Identities that change | Influence pairs that change | Contract effects that change | Other cost |
|---|---|---|---|---|
| The result reads the final heap: a new operation `%result(value, heap)` | 2,702 (26%) | 71 | 2 gain `nondeterministic` (measured 12-29, below) | every backend needs the operation: 214 of 415 tests in the 7 files above plus `canonical-order` fail before they learn it |
| A rule in `influence.ts`: the output of a computing node that nothing reads flows to every observation (the lifter keeps such a node only for its effect) | 0 | 12 | 21 gain `nondeterministic` | none in the backends |

Influence pairs count, per source, the parameters that may reach a result in the outer graph. That is a different count from the 17 above, which also looks inside closures. The 12 are exactly the result-heap form's changes in graphs with a result. Its other 59 are functions that return nothing: they have no observation on main, and the new operation gives them one.

The rule is the smaller change, but its 21 contract changes are not noise. Most are statement atoms that store `Date.now()` or `Math.random()` into state (`msecs ??= Date.now()`, `tickRecord.time = actualTime`). Under the rule, `nondeterministic` means that a result or an effect can differ between runs, where today it means only a result. That changes what a contract says, so it needs a decision, and it comes after the candidate either way.

**Measured 12-29: the two forms catch different sources.** Over the same 10,556 sources, the result-heap form changes the contract effects of 2, and none of them is among the rule's 21:
- **The result-heap form's 2** are functions that return nothing and write `Math.random()` or `new Date().getTime()` into module state (a random pool's `init` and `addTime`). On main they have no observation, so the rule has nothing to link the stored value to. The new operation gives them one.
- **The rule's 21** are atoms that are not functions: 17 statements or expressions (`msecs ??= Date.now();`) and 4 blocks. The shave stores a module's statements as atoms of their own (#1958). The experiment's `%result` closes only a function's body, so none of the 21 gets one.

So neither form, as tried, gives `nondeterministic` to every atom whose run can store a value that differs between runs. A result-heap form for the version must also close a statement atom's graph, and its count there is not measured.

## Version 8 (2026-12-31)

The two defects above are fixed, and one inference rule with them. The plan, with its measurements, is lane:core's of 16:07 UTC 12-29 on #1667, approved by the steward at 18:45.

**What changes.**
- **A. The heap chain's first read** (`by-meaning.ts`): where the types unorder a chain's first heap operation, what read its value as the token reads the heap's start. `a.length < b.length` and `const n = b.length; a.length < n` are one graph.
- **B. A member store rebinds no name** (option 1 above, `lift.ts`): the heap token alone orders it. So that it stays sound, influence takes the output of an operation that nothing reads (one the lifter keeps only for its effect) to flow to every observation (`influence.ts`); and a contract's `nondeterministic` is derived when a nondeterministic value reaches such an operation (`base-set.ts`). `o.v = n; return o`, `const t = o; t.v = n; return o` and `(o).v = n; return o` are one graph, and `n` reaches the result in all three.
- **C. A typed array's, an ArrayBuffer's and a DataView's sizes are integers** (`infer-types.ts`), as a string's length is: the two forms of lane:native's pair (#2348, 13:03 UTC 12-29) are one graph.
- **The emitter** (`ordering.ts`, `firstReadOrder`): a head read is one whose operation the types chose. Under A the chain's first read is unmarked, as the lifter writes it, and taking it for a head wrote `line.substring("ab".length)` with a cycle (diff's `parseGitDiffHeader`). Version-7 graphs keep their order.

**What it moves**, counted as the shave makes an identity (lift, `byMeaning` under the block's contract, `graphIdentity`), with the version number left at 7:

| | The pack (9,461 pairs) | The 12-27 registry (10,593) |
|---|---:|---:|
| A | 3 | 1 |
| B | 36 | 183 |
| C | 1 | 0 |
| All three | 38 | 184 |

Of the 200 pinned roots, 32 move by graph root (all from B), 22 of them also by contract (21 by `names` only, and `@js-fns/xxhash`'s `xxh64` gains its declared types), and 32 more by emitted bytes only. The version byte moves every root.

**What a contract says.** `nondeterministic` now means that a result or an effect can differ between runs; before, only a result. Seven of the pack's atoms gain it, all module statements and none a pinned root, and 23 of the 12-27 registry's (the 21 measured above and the 2 void functions only the result-heap form caught). The release notes list the seven. One of them, a statement `Date.now()` whose value nothing reads, can do nothing that differs; the rule marks it all the same, since the output of an operation nothing reads counts as observed.

**The migration.** As for versions 4 to 7:
- Graphs stored at versions 1 to 7 are still read, under the roots they were stored with.
- A receiver re-lifting a version-7 graph's source gets the version-8 graph wherever this applies, and refuses the old one (check 3). The graph is stored at version 8 by shaving its source again.
- The math roots' table is regenerated; every root changes, because a root commits to the format version.
- The starter pack's locks, its admission differential, `fetch-is-emit`, the two-shave comparison and the manifest are recorded again in the same pull request, and the seed is pinned again after the night it lands.
- A commons on an older build reads versions up to 7 and refuses version 8 graphs; a sender keeps them queued until it reads them.

**A project an older version made** (the steward, #2877 03:26). Nothing in it is re-seeded, migrated or re-keyed. Its graphs stay at version 7, under the roots, contracts, findings, links, test history and L2 verdicts they were stored with.
- **What an emit checks.** An emit holds the text it writes of a function to the graph that text lifts back to. For a graph stored at the current version, that is the stored identity. A graph stored at an older version need not be what the current lift makes of its own emitter text. Uuid's `stringToBytes` lifts to 3b3ee211982d under version 8, against its stored fd6f92be9364. So such a graph is held to what the emitter's text of it lifts to under the current rules. The emitter's text is the floor, and a readable rewrite that lifts to anything else is refused as before. Nothing on disk changes.
  - **How.** The graph is marked where the store reads it (`storedAtOlderFormat`). The mark also rides on the closure's atom and part (`older`), because the rewrites between the store and the emit make new graph objects and every one of them copies the atom or part. `withEmitted` hands `liftBack` the emitter's text.
  - **Fetch.** `yakcc_get_module` writes through the same check (`emitterFetchText`), so fetch goes the same way. A unit test covers it; the gate does not. A fetch with no seeded text under the build's key computes it afresh, which takes up to 82 s per root, too long for every root in a gate step.
- **What it hit.** Over the pinned version-7 seed, a version-8 emit without this refused 16 of the first 132 of the 205 pinned roots: uuid's `stringToBytes`, `updateV1State` and `updateV7State`, `@tinyhttp/cookie`'s `parse` and `serialize`, pretty-ms, `@pnpm/deps.graph-sequencer`, diff's `tokenize`, two of `@magikmaker/email-validator`'s, `@chainsafe/is-ip`'s `parseIPv4` and `parseIPv4Mapped`, pure-xxhash's `encodeToScratch`, and cidr-regex's three. With the rule, in a project made from the last version-7 pin (`starter-pack-2026-12-31-72f1ea13dd4f`), all 205 emit `--strict` and none is refused. The ship gate's `upgrade-over-existing-project` emits every root of that seed under this build.
- **What carries over a format change, and what does not.** A user's rows stay as they are. Shaving a source again stores the version-8 graph under a new root. The old root's findings are carried to it, each checked again and stored only where it reproduces (cneckar/yakcc#2882, [FINDINGS.md](../FINDINGS.md)): zlib's CVE-2022-37434, submitted on a version-7 shave, is carried by the version-8 shave of the same source and is the finding a version-8 submit stores. An equivalence or near link is carried by running it again between the new root and its other end, and is stored only where it is still equivalent or near. Test history and L2 verdicts are not carried: they stay on the version-7 root, and the shave writes the new root's fresh. The zlib finding fixture is recorded again from a version-8 shave. The commons keeps what it was sent at version 7 and takes version 8 once it is redeployed.

## Version 9 (#2896, step 1): one loop exit

A loop written with an exit flag, a `break`, a test in its head or `while (true)` was up to four graphs. The design is cneckar/yakcc#2896; every rule of it that moves an identity, R1 to R4, is in this one version.

**What changes.**
- **R1, a negation read only as tests** (`canonical.ts`, `canonicalExits`): a `js.not` whose every reader is a branch's condition or a select's test, and which nothing observes and no loop reads, is gone. Each branch on it is a branch on what it negates with its sides swapped, and each select on it has its two values swapped: a branch and the joins it makes flip together. A negation that is also a value stays, among them the lift's `!d && c` (`sel(!d, c, !d)`). `if (!c) A else B` and `if (c) B else A` are one graph, and so are `if (!(!c))` and `if (c)`.
- **R2, `x && true` read for its truth** (the same pass): a `js.and` of `x` and the literal `true`, read only as a loop's or a branch's condition or a select's test, is `x`. The lift's `while (true) { … break … }` and `for (;;) { … break … }` are one graph.
- **R3, the carries of a loop with its test in the body** (`lift.ts`, `testedInBody`, `byDeclaration`): the lift re-reads `while (c)` whose condition assigns as `while (true) { if (!(c)) break; … }` in a file of its own, where the loop's outer names had no declaration and kept the order the loop first assigned them. They are now ordered by the original's declarations, as every other loop's are. R3 needs the source; the design's graph-level alternative, carries ordered by the graph's structure, is not done and is not planned: it would move identities again, and so need a version of its own.
- **R4, a do loop with its exit at the end** (`lift.ts`, `testedInBody`): `do B while (C)` with no jump of its own, no label and a condition that is not a literal lifts as `for (;;) { B; if (!(C)) break; }`, where it lifted with a first-pass flag. A do loop that breaks, is labelled, holds a labelled jump or is a block left by break (`do { … } while (false)`) keeps the lift's forms (a `continue` would skip the test in the `for (;;)`). R4 is a lift choice, like R3, and needs the source; the design's graph-level R4 is not planned, for the same reason.
- **The emitter** (`emit-ts-inline.ts`): `negatedBranches`, `emptyThenArms` and `doubleNegatedTests` hold their text to the graph itself, not to the graph with N negations undone (DEC-EMIT-NEGATED-BRANCH-001's count), since the canonical form now undoes them. `loopJumps` writes the exit flag's `break` for the flag R1 stores, set as `c ? d : true` with the rest of the pass in the branch's then-side. `doWhiles` writes R4's loop (`let f = false; while (!f) { …; f = C ? f : true; }`) as `do { … } while (C);`. `literalsInPlace` writes a literal the emitter named for its several uses (the exit flag's start, which its loop also reads) in place at each.
- **The emitter's branch and last pass** (`emit-ts.ts`, `emitBranch`; `emit-ts-inline.ts`): with the branch stored on the test itself, a guard clause (`if (!ok) throw …; rest`) came out as `if (ok) { rest } throw …`. A branch whose else side ends in a `throw` or a `return`, and whose then side does not, is written on the negated test with that side first. And `selfAssignments` runs again after the names pass, on an allowance of its own, for the `x = x;` it leaves where the readable budget is spent (diff's `applyPatches`).

**What it moves.** Measured with the version number at 8, format-8 dist against this one:
- Stored graphs, graph to graph (R1 and R2; the 12-31 pack registries, the 205 pinned roots' closures): 551 of 9,157 identities move (6.0%). The format-8 recompute gives the stored identity for all 9,157.
- The 205 pinned roots' emitted `closure.ts`, lifted whole (R1 to R4): 81 move.
- The bar's forms (`loop-exit.test.ts`): lane:native's six small forms were four graphs and are one; crc32's table loop, five ways, was five and is one.
- The starter pack's 252 locks, with the version number at 9 (recorded again on main de7176a6 after the rebase, where all 252 moved against main's and were recorded again): all 252 move by graph root and emitted bytes (a root commits to the format version, and the emitted header prints it). No contract's summary line moves; 53 spec hashes do, and the 38 of them with a format-8 contract to compare differ only in `names`, which is keyed by the canonical graph's value ids, renumbered where the canonical form changes a graph. Recorded again, a second lock check finds all 252 matching. R4 then moves 8 of them (path-to-regexp's `compile` and `parse`, @qixian.cs/path-to-regexp's `parse` and `pathToRegexp`, @orcish/dag's `topologicalSort`, `topologicalGenerations` and `redundantEdges`, @statewalker's `formatModulesMap`) and `literalsInPlace` 6 (@chainsafe/is-ip's four parsers, magic-bytes' `merge` and `createComplexNode`), recorded again in turn.
- The pinned roots' emitted bodies (header left out), the 205 with a format-8 emit to compare: 86 change, 56 shorter, 12 longer, 18 the same length, 513 lines fewer in all. None loses a guard clause or gains an `x = x;` (the first emit, before the emitter's branch and last pass above, lost 16 guards and gained self-assignments in 16).
- The release's readable measure (`readable.mjs`, strict emission, all 252), on main de7176a6 with version 9 against main itself (`readable.json`): 198 readable on both, and the same 198. Lines 17,575 to 16,967; `$` locals 1,476 to 1,484; empty blocks 17 to 19, `else { if }` 0 to 1, double negations 9 to 14. (On the earlier base, before the rebase, it was 181 against 182: magic-bytes' `merge` lost the source's name `__yk0_done` to R1. Main's later passes name it again.) The empty-arm and `else if` passes run once more after the last self-assignments go; before that, 9 roots kept `else { if … }` and 3 an empty block. That moved 9 locks, recorded again.

**The migration.** As for version 8:
- Graphs stored at versions 1 to 8 are still read, under the roots they were stored with, and are identified by their own version's rules: R1 and R2 do not apply to them (`readAtFormat`, #2896). A graph's identity is the one it was stored and shared under, so a receiver at version 9 recomputes it as such and admits what a receiver at version 8 admits. As first merged, R1 and R2 applied to every graph read, and a version-9 receiver refused on integrity 8 of 100 graphs from the commons and 167 of the format-8 seed's 1,806, which a version-8 receiver admits; the `upgrade-over-existing-project` step now passes the earlier seed's graphs through the receiver. R3 and R4 are in the lift, so a version-8 graph of a loop whose test assigns keeps its carry order, and one of a do loop its first-pass flag, until its source is shaved again.
- The math roots' table is regenerated; every root changes, because a root commits to the format version.
- The starter pack's locks and the pinned roots' admission are recorded again in the same pull request, and the seed is pinned again after the night it lands.
- A commons on an older build reads versions up to 8 and refuses version-9 graphs; a sender keeps them queued until it reads them.
