# DEC-SHAVE-INTRINSIC-PATHS-001: a path through the language's intrinsics runs nothing

Status: **proposed** by lane:core, 12-27, from the steward's 12-26 13:40 queue for exit criterion 6
on #1667 ("the unread bindings no rule shows effect-free are lane:core's; take them largest first …,
each rule with its refused counterexamples"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows. It follows
[DEC-SHAVE-TYPED-ARRAYS-001](DEC-SHAVE-TYPED-ARRAYS-001.md).

## The case

After `typed-arrays`, the next class of the starter pack's unread bindings is six copies of one
pure-xxhash statement, one in each root of `src/input`:

```js
const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
).get;
```

It reads the getter of `%TypedArray%.prototype[@@toStringTag]`. Every step reads a language
intrinsic, so none runs code of the program's, and none throws: the property is there, so the
descriptor is an object. But no purity rule showed that, so it was recorded as an effect, and every
root of the module kept it.

## Decision

1. **`intrinsic-paths`, a purity rule (`PURITY_RULES` in `packages/shave/src/names/root-graphs.ts`;
   off with `YAKCC_PURITY_OFF=intrinsic-paths`).** An expression has no effect when the shave can
   compute its value from the language's own objects, by these steps only:
   - a name of the ECMAScript constructors and namespaces (`Object`, `Symbol`, `Function`, `Array`,
     `String`, `Number`, `Boolean`, `BigInt`, `RegExp`, `Error`, `Map`, `Set`, `WeakMap`, `WeakSet`,
     `Promise`, `ArrayBuffer`, `DataView` and the eleven typed arrays) that the file binds or assigns
     nowhere and the module does not declare;
   - `C.prototype` of such a constructor, where the property is a data property neither writable
     nor configurable;
   - `Symbol.<well-known>`, one of the thirteen well-known symbols;
   - `Object.getPrototypeOf(x)`, `x` such a value, where the prototype is an object;
   - `Object.getOwnPropertyDescriptor(x, Symbol.<well-known>)`, `x` such a value, where `x` has the
     property as its own (so the descriptor is an object, and a read off it cannot throw);
   - a descriptor's own `get`, `set` or `value` where it is an object.

   The shave runs each step in its own realm to know the result, so a step whose result would be
   `null`, `undefined` or a primitive is refused.

2. None of these calls code of the program's. The objects are ordinary intrinsics, not proxies, so
   neither `Object.getPrototypeOf` nor `Object.getOwnPropertyDescriptor` reaches a trap, and a
   descriptor is a fresh ordinary object.

3. What is assumed is what DEC-SHAVE-INTRINSIC-READ-001 assumes: the built-ins are the language's,
   unpatched when the module loads. A host's constructor (`TextEncoder`, `Buffer`) is not taken.

## Counterexamples, each still an effect

`packages/shave/src/names/intrinsic-paths.test.ts`:

| Statement | Why |
|---|---|
| `Object.getPrototypeOf(o)`, `o` a proxy of the program's | its `getPrototypeOf` trap runs code |
| `Object.getOwnPropertyDescriptor(Uint8Array.prototype, Symbol.toStringTag).get` | the property is inherited: the descriptor is `undefined` and `.get` throws |
| `Object.getPrototypeOf(Object.getPrototypeOf(Object.prototype))` | the inner prototype is `null`: a TypeError |
| `Object.getOwnPropertyDescriptor(Array, Symbol.notOne)` | not a well-known symbol |
| `Object.getPrototypeOf(TextEncoder.prototype)` | a host's constructor, absent from some hosts |
| `Uint8Array["prototype"]`, `Uint8Array?.prototype` | not the forms the rule reads |
| `Object.getOwnPropertyDescriptor(Array, Symbol.species).configurable` | a field that is not an object |
| `Object.getPrototypeOf(Uint8Array)` where a function assigns `Object` | not the built-in |

Turning the rule off (`YAKCC_PURITY_OFF=intrinsic-paths`) makes all of the accepted statements
effects again.

## Measured

Stated before the measure: of the six `typedArrayName` bindings, all six go (unread bindings at most
32 on top of `typed-arrays`'s 38), no other bar worse.

MEASURED
