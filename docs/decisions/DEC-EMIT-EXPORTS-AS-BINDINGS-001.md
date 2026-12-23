# DEC-EMIT-EXPORTS-AS-BINDINGS-001: a CommonJS module's exports written as bindings (R)

Status: **accepted** by the steward, 2026-12-23 (#1667 and #2348, ruling 1 of 05:45 UTC; the
TypeScript helpers' exceptions at 15:40 UTC). Written by lane:native, read by lane:core. This
decision covers the strict R. The helpers (`__importDefault`, `__importStar`) come as a second
change under the same record.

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
   - The one named exception is TypeScript's header,
     `Object.defineProperty(exports, "__esModule", { value: true })`. It is dropped only when
     nothing reads `__esModule`; a read of `__esModule` refuses.
   - Nothing reads `module`, or the module's own top-level `this` (its exports).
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
   - otherwise R refuses (`binds key k, a name the closure has, written other than from a name of
     its own`). This includes a function that reads itself through its key in the statement that
     makes it, which the text cannot write as the stored graph does (magic-bytes.js).
   A key no use reads is not bound, unless its name is free: its writes go, and their values are
   still computed where they do anything. **Bindings are declared without a value where the module
   starts** (`let a, b;`): a read before the write gives `undefined`, as the member read did, not a
   TDZ error.
4. **The round trip.** For every part R rewrites, the emitter's text for it, lifted again, gives
   R's graph: lift(emitted) = R(stored). A part the shave stored with types, whose own text lifts to
   the untyped graph, is checked on the graph its text lifts to: lift(emitted) = R(lift(text of
   stored)). A part that fails refuses the whole closure. The root's own graph is never rewritten,
   so it comes back unchanged.
5. **No stored graph or identity changes.** R runs at emit, on a copy. It adds nothing to the
   registry, the canonical form, the leaf set or any label. The emitted bytes are still a function
   of the root, because R is a function of the closure.
6. **Admission is still the differential's.** R's own tests (`exports-bindings.test.ts`) run each
   case two ways, the CommonJS source (member form) and the emitted file (binding form), with the
   same results. They also keep a fixture per condition that must refuse, with its reason.

## Measured (seed8, the 29 wrapped roots, 2026-12-23)

| | Roots |
|---|---:|
| Flat under strict R | 8 (rfc6902 ×4, ip-address `numberToPaddedHex`, @fast-csv/parse, iso8601-duration, glob-to-regex.js) |
| Refused: a function reads itself through its key where it is made | 2 (magic-bytes.js) |
| Refused: TypeScript's `__importDefault` / `__importStar` read the top level's `this` | 15 + 3 (diff ×10, react-native-uuid ×5; ip-address ×3; the second change) |
| Refused: reads `module` | 1 (@rotorsoft/act-patch) |

The 21 refused roots stay wrapped and are reported as misses.
