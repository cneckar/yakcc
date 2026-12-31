# DEC-EMIT-EXPORTS-AS-BINDINGS-001: a CommonJS module's exports written as bindings (R)

Status: **accepted** by the steward, 2026-12-23 (#1667 and #2348, ruling 1 of 05:45 UTC; the
TypeScript helpers' exceptions at 15:40 UTC). Written by lane:native, read by lane:core. The
strict R came first; TypeScript's module helpers (`__importDefault`, `__importStar`), decision 7,
came as a second change under the same record.

## The case

A flat TypeScript file (#2348) writes each module's statements as the file's own. Before this, a
module that wrote `exports.k = v`, or a requirer that read `x_1.k`, could not be written flat: the
module object had to exist. On seed8, with the newest emitter, 29 of the starter pack's roots stayed
wrapped (`module_…: { exports, b }`, `let exports: any = …`). Of those, 16 were held by `exports`,
12 by lazy requires and 1 by `module` (the survey before R; R itself decides by its condition, below).

## Decision

1. **R is an emit-time rewrite, graph to graph, in `@yakcc/duc`** (`exportsAsBindings`,
   `packages/duc/src/exports-bindings.ts`). It is deterministic: its output is a function of the
   closure. It is applied to a closure about to be written flat by the TypeScript backend.
2. **The condition is exact and checked on the graph.** For every module in the closure:
   - Every use of `exports` is a read or write of a constant key (`.k`, `.k=`). Nothing passes the
     object, returns it, enumerates it, reads it whole, or assigns `exports`. Uses inside a
     function the module makes, or inside a loop, are followed through the capture or invariant.
   - The named exceptions are two headers and one export form:
     - TypeScript's header, `Object.defineProperty(exports, "__esModule", { value: true })`. It is
       dropped only when nothing reads `__esModule`; a read of `__esModule` refuses.
     - rolldown's and tsdown's header, `Object.defineProperty(exports, Symbol.toStringTag, { value:
       "Module" })` (12-28). It is dropped: R reads the object only by constant keys, so nothing can
       read the property.
     - rolldown's export of a module's own name, `Object.defineProperty(exports, "k", { enumerable:
       true, get: function () { return x; } })` (12-28). A read of `k` runs the getter, which reads
       `x` as it then is. The key is bound to `x` as in decision 3 below; the definition goes.
   - Nothing reads `module`, or the module's own top-level `this` (its exports), except
     TypeScript's helpers as decision 7 allows, and `module.exports = v` in a module that no
     module of the closure requires (an esbuild bundle's `module.exports = __toCommonJS(..)`).
     The closure reads a module's names through their bindings, never through its object, so
     only a requirer would get `v`: the write goes, and `v` is still computed. A module that
     writes it and is required refuses (`replaces module.exports, which <requirer> requires`);
     any other use of `module` refuses as before.
   - A requirer binds the object only as `const x = require("<spec>")`, never assigns `x`, and uses
     `x` only for constant-key reads.
   - A member called as a method (`exports.f(x)`, `x.f(x)`) is one whose every written value is a
     function that reads no `this`: an arrow, or a function that does not read `this`. A
     `void 0` written there (TypeScript's prologue) throws when called either way. TypeScript's
     `(0, x.f)(y)` is a plain call, and is written `f(y)`.
   - The modules' requires form no cycle.
   Anything else refuses with a typed error (`ExportsBindingsRefusal`) naming the module and the
   use. The closure is then written as it was (wrapped), and the root counts as a miss.
3. **What R makes.** Each key a use reads becomes a binding of its own:
   - **its own name**, when no other name in the closure is that name (no declared name, no free
     name a graph reads, no other module's key, no reserved word);
   - **or the module's own name `x`**, when every write of the key is `exports.k = x` at the top
     level (after any `exports.k = void 0`), `x` is never assigned again, no statement up to the
     last write reads the key, and no statement up to it calls or lets go a function of the
     module, so nothing can read the key before it is written. The key's writes then go;
   - **or, for a key a getter exports (12-28), the name `x` it returns**, when nothing else writes
     the key, `x` is assigned only by the module's own statements before the getter, as they run
     (`let X; { X = class … }`, the lift's `var X = class …`), so it no longer changes once the
     module has run, and no statement up to the getter reads the key. Where no function of the
     module reads the key, only a requirer does, once the module has run, and what runs before
     the getter does not matter; otherwise the condition above on calls holds too;
   - **a read of the key inside the function that the statement making `x` binds to `x` (12-29)**,
     TypeScript's recursion `const x = (…) => … exports.x(…)`, is not a read before the write: the
     function runs only once called. R reads it as the function reading itself, the lifter's
     `function-self` node for `const x = (…) => … x(…)`, not as a capture of `x`. A read of the key
     at the making statement's top level, as it runs, still refuses;
   - otherwise R refuses (`binds key k, a name the closure has, written other than from a name of
     its own`).
   A key no use reads is not bound, unless its name is free: its writes go, and their values are
   still computed where they do anything. **Bindings are declared without a value where the module
   starts** (`let a, b;`): a read before the write gives `undefined`, as the member read did, not a
   TDZ error.
4. **The round trip.** For every part R rewrites, the emitter's text for it, lifted again, gives
   R's graph: lift(emitted) = R(stored). A part the shave stored with types, whose own text lifts to
   the untyped graph, is checked on the graph its text lifts to: lift(emitted) = R(lift(text of
   stored)). A part that fails refuses the whole closure. The root's own graph is never rewritten,
   so it comes back unchanged. The same sentence holds of the whole file (the steward,
   cneckar/yakcc#2348 12-25 06:45): lift(emitted) equals the stored graph, with the rewrite undone,
   for the file `yakcc emit` writes. Each function of the written file is lifted back from its
   bytes and compared with R's graph of its part (`liftBack`, [EMISSION.md](../EMISSION.md)); the
   module statements are not yet compared.
5. **No stored graph or identity changes.** R runs at emit, on a copy. It adds nothing to the
   registry, the canonical form, the leaf set or any label. The emitted bytes are still a function
   of the root, because R is a function of the closure.
6. **Admission is still the differential's.** R's own tests (`exports-bindings.test.ts`) run each
   case two ways, the CommonJS source (member form) and the emitted file (binding form), with the
   same results. They also keep a fixture per condition that must refuse, with its reason.

7. **TypeScript's module helpers are named exceptions**, recognised by graph identity, never by
   name (the steward's ruling of 15:40 UTC 12-23). The known emits are in
   `packages/duc/src/typescript-helpers.ts`, each the statement exactly as TypeScript writes it,
   with the packages it was found in and the TypeScript each declares (the table below). A part is
   one when its stored graph, or the graph its own text lifts to, has that statement's identity,
   and it declares that helper's name.
   - **The header reads `this` whole**, `(this && this.<helper>) || <value>`. It is allowed only
     as that exact expression, and only when no statement writes the key `<helper>` on the
     module's exports, from the module or through a requirer's binding (a requirer writing
     through its binding refuses for any key). There `this.<helper>` is `undefined`, and the
     statement is written as its value alone, `var <helper> = <value>;`. A value that is a function
     expression is written `(0, function ..)`, so the function stays anonymous as an operand of
     `||` is.
   - **`const x = <helper>(require("<it>"))` becomes `const x = require("<it>")`** only when the
     required module sets `__esModule` to `true` by its header before any other statement of its
     own (an empty part, such as a `"use strict"` directive, aside), and nothing else writes
     `__esModule`. There `__importDefault` and `__importStar` return their argument. A required
     module without that header refuses: there the helper returns `{ default: mod }`, another
     object. So does a required module not in the closure (a Node built-in, a package not shaved).
     A helper that returns a module's object is read only so; any other read refuses.
   - **`__importDefault`'s statement goes**, since nothing reads it then. **`__importStar`'s
     stays**, with `__createBinding` and `__setModuleDefault` that it calls, each written as its
     value alone: nothing here shows that making their values has no effect.
   - A class made with no static field or block runs none of its methods when it is made, so a
     module's `exports.default = Base` after `class Base` is written from the name `Base`.

| Helper | Length | Graph identity | Found in (TypeScript declared) |
|---|---:|---|---|
| `__importDefault` | 138 | `0747b04dde538d6b…` | diff 9.0.0 (^6.0.2), react-native-uuid 3.0.0 (~5.9) |
| `__importStar` (`for … in`) | 331 | `0cf37d19558bdb86…` | ip-address 10.7.7 (<5.6.0), magic-bytes.js 1.14.2 (^4.3.5) |
| `__importStar` (`ownKeys`) | 663 | `4cca40780c5b13b1…` | @fast-csv/format 6.2.3, @fast-csv/parse 6.2.3 (neither declares one) |
| `__createBinding` | 308 | `cc1f14c86d0a5cb6…` | magic-bytes.js 1.14.2 (^4.3.5) |
| `__createBinding` (`getOwnPropertyDescriptor`) | 476 | `975c6a52c468304b…` | @fast-csv/format, @fast-csv/parse, ip-address 10.7.7 (<5.6.0), react-native-uuid 3.0.0 (~5.9) |
| `__setModuleDefault` | 217 | `63f58cbd6ef70f8e…` | @fast-csv/format, @fast-csv/parse, ip-address 10.7.7 (<5.6.0), magic-bytes.js 1.14.2 (^4.3.5) |

The identity is `graphIdentity(liftAtom(text))` at format 6. ip-address's stored `__importStar` is
typed (its stored graph's identity differs); it is recognised by the graph its own text lifts to.

8. **What only an unread key held goes (12-29).** Once R has bound the keys a use reads, a part
   of a module may make only names nothing reads any more: the function a getter or an
   `exports.k = f` write held, for a key no one reads (email-validator's `providerOfEmail`). The
   slicer kept it because the requirer's `exports.k = require_x.k` reads `require_x.k`, which may
   run a getter, and so counts as an effect. `withoutUnread` (`emit-closure.ts`), applied to R's
   closure only, drops a part whose names no other part, atom or export reads, where making them
   runs nothing:
   - a function declaration, or a statement its record calls inert;
   - or a statement whose graph only makes values: literals, reads of names, functions, a class
     with no static field or block, plain object and array literals, `void`, `new RegExp` of
     literals, an assignment to a name. A call, a spread or a member read keeps it.
   It repeats until nothing more goes, and trims R's own `let a, b;` to the names something reads.
   A name is counted read where any module reads it. TypeScript's helpers that R writes as
   statements are kept whatever reads them (item 7, the steward's ruling).

9. **Where R refuses, and values that run nothing as they are made (12-31, #2348).**
   - **Where R refuses.** `withoutUnread` also runs where R refuses, for an ES module: pure-xxhash
     keeps `const encoder = new TextEncoder();`, which its roots never read. There, every name a
     module's import or export record names counts as read (`esModuleNames`). A closure with an
     `export *`, a namespace read, a module stored whole, or a name read from outside its module is
     left as it is, since a name could then be read that no record names.
   - **What `makesOnly` also takes:**
     - `typeof` of a value;
     - a strict comparison (`js.strict_eq`, `js.strict_ne`, and `byMeaning`'s `str`, `f64` and
       `bool` `eq`/`ne`), and a select (b2a's `typeof atob !== "undefined" ? f : g`);
     - `new` with no argument of `TextEncoder`, `Map`, `Set`, `WeakMap` or `WeakSet`;
     - a typed array or `ArrayBuffer` with no argument or a non-negative integer literal under
       2^24.

     None of these runs code of the program or throws on what it is given. A constructor given
     anything else (`new Map(pairs)` iterates its argument) still keeps the statement.

### Found while making the helpers' closures flat

Four faults in the strict R showed only once these closures got past the `this` refusal. Each is
fixed in the same change:
- **A class definition was read as running its methods.** A class op takes its methods' closures
  as inputs, so R took diff's `tokenize` module, whose class is the default its requirer extends,
  as binding the key `default` where it reads it. A class with no static field or block runs
  none of its methods when it is made: R takes only what it defines.
- **The round trip compared a rewritten closure as it was.** `graphIdentity` reads a graph's
  closures as they are, since the lifter leaves each canonical, and R rewrites a closure in place.
  The round trip now compares R's graph with each closure made canonical, on a copy. The graph R
  emits keeps its values' ids, because the source's names (DEC-CONTRACT-SOURCE-NAMES-001) are keyed
  by them: canonicalising it named other values (iso8601-duration's `Object.assign` was written
  `tzEnd.assign`, which the strict pass caught).
- **A heap merge's branches are tokens.** A replaced read whose one output was both a value and
  the token after it gave its value to a heap `sel`'s branch. Now that branch takes the token
  before it, or `undefined` where there is none, as the lifter writes it.
- **A part stored typed can leave an operation unordered** that its text, lifted, orders: a `+`
  on a string. R of the typed graph can then be written in an order that R of the lifted graph is
  not. Where such a part fails the round trip, R starts from the graph its text lifts to, which
  the round trip (decision 4) holds it to. That graph's values are not the stored graph's, so the
  text is lifted as written with the source's names (names are not identity: the identity is
  checked to be the same), and the part is named from that graph's own origins.

A helper's statement is written from the helper's own text, lifted, so it too is named from that
graph's origins, not from the stored part's names, which are keyed by other values.

## Measured (seed8, the 29 wrapped roots, 2026-12-23)

| | Roots |
|---|---:|
| Flat under strict R | 8 (rfc6902 ×4, ip-address `numberToPaddedHex`, @fast-csv/parse, iso8601-duration, glob-to-regex.js) |
| Refused: a function reads itself through its key where it is made | 2 (magic-bytes.js) |
| Refused: TypeScript's `__importDefault` / `__importStar` read the top level's `this` | 15 + 3 (diff ×10, react-native-uuid ×5; ip-address ×3; the second change, below) |
| Refused: reads `module` | 1 (@rotorsoft/act-patch) |

The 21 refused roots stay wrapped and are reported as misses.

**With the helpers (decision 7), on the 95 roots admitted after #2538.** Nine roots that were
wrapped are flat: react-native-uuid's `v6ToV1`, `unsafeStringify`, `v1ToV6Bytes`, `v1ToV6` and
`unparse`; ip-address's `groupPossibilities`, `padGroup` and `simpleRegularExpression`; diff's
`tokenize`. (diff's other nine, measured above, left the pack in #2538: they read the clock.) Three
stay wrapped: magic-bytes.js's `filetypename` and `createComplexNode` (a function reads itself
through its key) and @rotorsoft/act-patch's `patch` (reads `module`).

**With `module.exports = v` (12-24).** @rotorsoft/act-patch's `patch` is flat: its bundle's only use
of `module` is `module.exports = __toCommonJS(index_exports)`, and nothing in its closure requires
the bundle. magic-bytes.js's two stay wrapped: its `merge` reads `exports.merge` inside the arrow it
makes; letting that read through makes text that lifts to another graph, so the round trip
(decision 4) refuses it, as it should.

**A function that reads itself through its key (12-29, #1667).** magic-bytes.js's three are flat:
`createComplexNode` calls `exports.createComplexNode`, `merge` calls `exports.merge`, and
`filetypename` reaches both. R writes such a read as `function-self` (decision 3), and the round
trip holds without change. Two more changes ship with it:
- **The emitter's carriers are numbered apart.** Two statements of one module that each bind a
  function reading itself declared `let __yakccDeclared0;` twice, a file that does not parse. A
  carrier an earlier statement declared is now renamed to the next free number. Where none
  collides, the text is unchanged.
- **The carrier is typed and taken out.** A self-reading function is carried out of its block
  (`let C; { const f = …; C = f; } let f = C;`), and its contract's signature was given nowhere,
  so two roots measured `not a function`. The emitter now types the function where it stands. The
  readable pass `constAtLoad` writes the three statements as `const f = <function>;`, kept only
  where the module's statements lift back, with its undo in `statementsLiftBack`.

The three roots' locks move, and no other of the 200 does.
