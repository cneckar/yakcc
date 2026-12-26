# DEC-SHAVE-TYPESCRIPT-HELPERS-001: TypeScript's module helpers run nothing at load

Status: **accepted** under [DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1:
a load-time purity rule is decided by soundness, with the need shown on the pack's roots. It also
follows the steward's 12-26 13:40 instruction on #1667: the unread bindings are the slicer's and
lane:core's, "each rule with its refused counterexamples". Written by lane:core, the lane in the
shave's load-time effect classifier (`packages/shave/src/names/root-graphs.ts`).

## The case

ip-address's `const v6 = __importStar(require("./constants"))` makes the slicer keep the constants
module in every root of `v6/regular-expressions.js`. In `padGroup` and `groupPossibilities`, which
read nothing of `v6`, the statement still stays: the shave records it as having an effect. So do the
three helper statements it reads, about 50 lines in each root:

```js
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) { … }) : …);
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? … : …);
var __importStar = (this && this.__importStar) || function (mod) { … };
```

## Decision

1. **A TypeScript helper's statement runs nothing** while the module's `exports` can have no
   accessor. That is the classifier's existing `clean.exports`, cleared by any earlier statement
   that may have an effect and names `exports` or `module`.
   - The statement is a helper when it is one of duc's `TYPESCRIPT_HELPERS` by the graph its text
     lifts to, declaring the helper's own name. That is `typeScriptHelperOf`, the test the
     emitter's exports rewrite applies, never the name alone.
   - It must be the only statement that declares the name, and nothing in the module may assign
     the name.
   - It reads `this.<helper>`: in a CommonJS module that is a property of `exports`, or nothing at
     all where `this` is undefined. It also reads `Object.create`, a listed intrinsic data
     property. The rest is functions.
2. **`__importStar(a)` and `__importDefault(a)` are readers**, as Babel's interop helper is under
   `interop-default`. A call whose argument is `require(s)` of a module whose exports have no
   accessor (`exportsHaveNoAccessor`) runs that module and nothing else. Each helper reads the
   module's own properties and `__esModule`, and defines properties on an object it makes.
   - It holds once every helper the call runs is a helper by point 1 and is bound by then:
     `__importDefault` itself; `__importStar` with `__createBinding` and `__setModuleDefault`.
   - A `var` is `undefined` before its statement, so a call there throws.
3. **`typescript-helpers`** is the rule's name in `PURITY_RULES`. `YAKCC_PURITY_OFF` turns it off.

## Refused counterexamples

The tests are in `packages/shave/src/names/typescript-helpers.test.ts`. Each of these refuses:

- the helper shape with another body;
- a helper the module assigns again inside a function;
- a call of `__importStar` before its statement;
- `__importStar` whose `__createBinding` is a function of the module's own (the helper's statement
  still runs nothing; the call does not);
- `__importStar` of a module whose exports have a getter;
- `__importDefault`'s statement after an accessor was defined on `exports`.

## What it changes

Module records change, by statement effects. No graph, contract or link changes. The roots that
move and the readable table's counts are in `bench/starter-pack/README.md`.
