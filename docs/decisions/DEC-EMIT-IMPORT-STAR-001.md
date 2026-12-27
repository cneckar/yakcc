# DEC-EMIT-IMPORT-STAR-001: a read through TypeScript's `__importStar` reads only the keys it reads

Status: **proposed** by lane:core, 12-27, from the steward's 12-26 13:40 queue for exit criterion 6
on #1667 ("the unread bindings no rule shows effect-free are lane:core's; take them largest
first"). After DEC-SHAVE-TYPED-ARRAYS-001 the largest class of the starter pack's unread
bindings is ip-address's eleven constants.

## The case

ip-address's `dist/v6/regular-expressions.js`, compiled by TypeScript, reads one constant:

```js
const v6 = __importStar(require("./constants"));
…
const elision = i === 0 || i === v6.GROUPS - 1 ? ":" : "";
```

The emitter keeps a module's export writes by the keys its readers read (#2128,
`sliceExportWrites`). But a `require` whose result is passed to a function is read wholly, so all
of `constants.js` was kept: `BITS`, `GROUPS`, `SCOPES`, `TYPES`, six regular expressions and
`SPECIAL_PURPOSE`, in both of the module's roots. Ten of the eleven are never read.

## Decision

1. **`__importStar(require(m))` is read as `m`'s exports are** (`requireUse` in
   `packages/compile/src/emit-root.ts`). The require's result is the one argument of a call of the
   module's `__importStar`, and nothing else uses it. Then a read of the call's result by a
   constant key `k`, directly or through the one binding it is declared to, reads `k` of `m`'s
   exports.

2. **Only where the helper is TypeScript's.** The module's `__importStar`, `__createBinding` and
   `__setModuleDefault` are each the one statement that binds the name. None is written, and each
   is known by its graph (duc's `typeScriptHelperOf`), as the shave knows them
   (DEC-SHAVE-TYPESCRIPT-HELPERS-001). A module's own function of that name is not taken.

3. **What the helper does decides the keys.** TypeScript's `__importStar(mod)` returns `mod` where
   `mod.__esModule` is set. Otherwise it returns an object holding `mod` as `default` and, for each
   other own key of `mod`, a binding that reads `mod[k]`. So:
   - a read of `k` off the result, `k` not `default`, reads `mod[k]`;
   - the helper reads `mod.__esModule`, so that key is read too;
   - a read of `default` is the exports object itself, so all of it is read;
   - the keys the helper copies but no one reads are left out. The program reads the result only
     by constant keys (rule 1), so it cannot tell which keys the copy has.

## Counterexamples, each still read wholly

`packages/compile/src/slice-export-writes.test.ts`:

| Use | Why |
|---|---|
| `__importStar(require("./c"))` where `__importStar` is not TypeScript's helper | rule 2 |
| `__importStar(require("./c")).default` | `default` is the exports object |
| `__importStar(require("./c"), 1)` | not the helper's form |
| `const r = require("./c"); __importStar(r); g(r);` | the module's exports are used another way |

## Measured

Stated before the measure: of ip-address's 11 unread bindings, at least 8 go; no other bar worse.

MEASURED
