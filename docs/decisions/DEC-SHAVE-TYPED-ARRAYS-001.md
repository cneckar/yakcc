# DEC-SHAVE-TYPED-ARRAYS-001: a typed array or DataView made at load of literals runs nothing

Status: **proposed** by lane:core, 12-27, from the steward's 12-26 13:40 queue for exit criterion 6
on #1667 ("the unread bindings no rule shows effect-free are lane:core's; take them largest first …,
each rule with its refused counterexamples"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows.

## The case

On main after [DEC-SHAVE-STATIC-DATA-001](DEC-SHAVE-STATIC-DATA-001.md), the starter pack's emitted
roots kept 71 top-level bindings that the root never reads. The largest class, about 33 of them, is
a built-in typed array made at load:

```js
const rnds8 = new Uint8Array(16);                              // uuid
const NOTHING = new Uint8Array(0);                             // pure-xxhash
const resultWords = new Uint32Array(4);
const resultBigs = new BigUint64Array(resultWords.buffer);
const scratch = new Uint8Array(8);
const scratchView = new DataView(scratch.buffer);
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
```

None of these runs code of the program's or throws. But no purity rule showed that, so each was
recorded as an effect, and every root of its module kept all of them.

## Decision

1. **`typed-arrays`, a purity rule (`PURITY_RULES` in `packages/shave/src/names/root-graphs.ts`;
   off with `YAKCC_PURITY_OFF=typed-arrays`).** These expressions have no effect:
   - `new T(n)`, `T` one of the eleven typed array constructors, `n` a number literal that is a
     non-negative integer of at most 65,536 (an allocation far below any engine's limit, so it
     cannot fail);
   - `new T()`;
   - `new T([…])` of number literals, at most 65,536 of them. For `BigInt64Array` and
     `BigUint64Array`, the elements are BigInt literals, `-` of one allowed;
   - `new T(<typed array>.buffer)`, where the typed array is one this rule makes, or a name bound to
     one, and its byte length is a whole number of `T`'s elements;
   - `new DataView(<typed array>.buffer)` of such an array;
   - `<typed array>[k]`, `k` a number literal: an integer-indexed read, which has no accessor and
     does not reach the prototype, in range or not;
   - `===` and `!==` of parts that have no effect (no conversion runs).

   The rule knows each array's byte length, which is how it checks a buffer view fits.

2. **A name is a typed array the rule knows** where a top-level `var`, `let` or `const` statement
   before it bound it, once and never assigned anywhere in the file, to one of the forms above.

3. **After any statement that may run code, no typed array is known.** Such a statement could
   detach a buffer (`buffer.transfer()`), and then a DataView or typed array of it throws.

4. What is assumed is what DEC-SHAVE-INTRINSIC-READ-001 assumes: the built-ins are the language's,
   unpatched when the module loads. `buffer` is `%TypedArray%.prototype`'s accessor, which runs no
   code of the program's in an unmodified realm. A constructor's name bound or assigned anywhere in
   the file, or declared by the module, is not taken as the built-in. `TextEncoder` and other
   host constructors are not the language's, and are not taken.

## Counterexamples, each still an effect

`packages/shave/src/names/typed-arrays.test.ts`:

| Statement | Why |
|---|---|
| `new Uint8Array(n)`, `n` an object with `valueOf` | the length is a name: its `valueOf` may run |
| `new Uint8Array(-1)`, `new Uint8Array(1.5)` | a RangeError at load |
| `new Uint8Array(1e9)` | past the bound: the allocation may fail |
| `new BigUint64Array(four.buffer)`, 4 bytes | not a whole number of 8-byte elements: a RangeError |
| `new BigInt64Array([1])` | a Number into a BigInt array: a TypeError |
| `new TextEncoder()` | a host's constructor, absent from some hosts |
| `new DataView(other.buffer)`, `other` an object literal | not a typed array the rule made |
| `four[k]` | the index is a name |
| `new DataView(words.buffer)` after `words.buffer.transfer()` | a statement before it ran code; the buffer may be detached |
| `new Uint8Array(4)` where a function assigns `Uint8Array` | not the built-in |
| `new DataView(bytes.buffer)` where a function assigns `bytes` | the name is not known to hold the array |

Turning the rule off (`YAKCC_PURITY_OFF=typed-arrays`) makes all of the accepted statements effects
again.

## Measured

Stated before the measure: unread bindings at most 41, no other bar worse. **Met.** On the starter
pack (main 06ee4aa3 with the declarations record, all 58 packages shaved again with each build,
on the fetched text, `readable.json`; 0 refused):
- unread bindings: 71 before, 38 after. All 33 typed arrays made at load go: uuid's `rnds8`;
  pure-xxhash's `NOTHING`, `resultWords`, `resultBigs`, `scratch`, `scratchView`, its `Int32Array`
  lanes, and `littleEndian`;
- lines: 28,949 to 28,903; locals 9,944 to 9,898;
- no other bar moves (`$` locals 5,739, files over the share 129, empty blocks 29, `0 as any` 26,
  wrappers 23, declared surface 65).

18 locks move by emitted bytes, re-recorded.

The 38 left, by class: 11 `let`s with no initializer (ip-address), 6 property reads
(`typedArrayName`), 4 aliases of an export default (uuid's `REGEX`), 4 `new TextEncoder()` (a
host constructor), 3 IIFEs that make a null-prototype class (`NullObject`), 3 `Array.from` tables
(fnv1a's `hexPairs`), 3 `new RegExp` of templates (semver-parser), and 4 of one each.
