# DEC-SHAVE-FRESH-STORES-001: a loop that fills fresh literal objects is one loop per object

Status: **proposed** by lane:core, 12-29, from the steward's 03:45 sweep on #1667 ("the stores into
an object the root never reads (`_hexToByte`, 8 files) … is the slicer's. lane:core, yours, as a
purity rule in the form of your others"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows.

## The case

react-native-uuid's `dist/cjs/utils.js` fills two tables in one loop at load:

```js
const _byteToHex = [];
const _hexToByte = {};
for (let i = 0; i < 256; i++) {
    _byteToHex[i] = (i + 0x100).toString(16).slice(1);
    _hexToByte[_byteToHex[i]] = i;
}
```

A module-level loop was an effect, so every root of the module kept the loop, both tables, and both
stores. Eight of its roots read `byteToHex` and never `_hexToByte`. The emitter writes the unread
table's store through a copy (`let $v20$ = _hexToByte; $v20$[$v18] = i;`), which the readable pass
cannot write as the source's line, because the direct store lifts to another graph (lane:native,
#2348 03:20). The steward's rule: a store into a fresh object no root reads leaves with the object.

## Decision

1. **`fresh-stores`, a purity rule (`PURITY_RULES` in `packages/shave/src/names/root-graphs.ts`,
   the forms in `packages/shave/src/names/fresh-stores.ts`; off with `YAKCC_PURITY_OFF=fresh-stores`).**
   A top-level loop is taken when all of these hold:
   - It is `for (let i = A; i < B; i++)` (or `<=`, `++i`, `i += 1`), A and B integer literals,
     0 ≤ A, and every index a valid array index (B − 1 ≤ 2³² − 2).
   - Its body is only stores `o[k] = v` (or `o.k = v`). Each `o` is a `const` the module declared
     before the loop as `[]` or `{}`, and is stored by one statement of the body. An array's key is
     the counter itself.
   - Every key and value is a number or a string made of literals, the counter, arithmetic, `+`, a
     number's `toString()` or `toString(r)` with a literal radix 2 to 36, a string's `slice`,
     `toLowerCase` or `toUpperCase` with number arguments, and `p[i]` of an object `p` an earlier
     statement of the body stores at the counter. None reads its own object or a later one.
   - Across the module, each object is used only as its declaration, these stores, member reads
     (not written, deleted, updated, called as a method, or a destructuring target), and the value
     of `exports.k = o` or `module.exports.k = o` at the top level.
2. **What the shave does with a taken loop.** It stores it as one loop per object, in the body's
   order, each with the loop's own header and one store, as `var a = …, b = …` is already stored as
   one statement per declarator. Each loop is recorded as running nothing and writing its object
   (`writes`). A loop with one object is stored as written.
3. **Why it runs as the one loop did.** Nothing in the loop calls the program, and nothing in it
   throws:
   - the built-in methods read only their receiver and arguments;
   - a store into an extensible literal with no accessor runs no setter;
   - an array key is a valid index;
   - an object's value is a primitive, so even a `__proto__` key changes no prototype.

   Nothing else touches the objects in a way that could change that before the loop: anything that
   could (a `freeze`, an alias, a call with it) is a use the rule refuses. Each object's stores
   happen in the same order, with the same keys and values. Where a later store reads `p[i]`, `p`'s
   key is the counter, so no other turn writes `p[i]`, and after `p`'s loop it holds what it held
   in turn `i`.
4. **What the slice does with it.** Nothing new: it keeps a statement that writes a name once it
   keeps the statement declaring that name (`keepWrites` in `packages/compile/src/emit-root.ts`).
   Any read of an object keeps its declaration, and so its loop. That includes a read through the
   exports, a function or a closure made at load, since the slice reads names wide. A root that
   reads no object keeps no loop.
5. **What is assumed** is what DEC-SHAVE-INTRINSIC-READ-001 assumes: the built-ins are the
   language's, unpatched when the module loads.

## Counterexamples, each still an effect

`packages/shave/src/names/fresh-stores.test.ts`. Each refused file is one line away from `base.js`,
which is taken:

| File | Why it is refused |
|---|---|
| `alias.js` (`const p = o`), `argument.js` (`Object.freeze(o)`), `spread.js`, `shorthand.js` | the object reaches something that could change or read it outside a member read |
| `method.js` (`o.hasOwnProperty(…)`), `deleted.js` (`delete o.a`), `stored.js` (`o.x = 1` in a function) | a use other than a member read or the loop's store |
| `made.js` (`Array.from([])`) | not a fresh literal |
| `calls.js` (`f(i)`), `global.js` (`String(i)`) | a value that calls the program, or reads a name that could be rebound |
| `inkey.js` (`o[a[i] = 1] = i`) | a store inside a key |
| `accessor.js` | an object literal with a setter |
| `var.js`, `counter.js` (`i++` in the body) | not a counter the rule reads |
| `arraykey.js` (`a[i + 1]`) | an array key other than the counter |
| `twice.js` | an object stored by two statements |
| `later.js`, `own.js` | a read of a later object, or of its own |

`YAKCC_PURITY_OFF=fresh-stores` keeps uuid's loop whole, as an effect.

## Measured

**Stated before the measure:**
- react-native-uuid's roots that never read `_hexToByte` keep neither it nor its store.
- Every root that moves is still strict-ok and passes the differential.
- No root outside react-native-uuid moves, unless its module has a loop the rule takes, and then
  only by that loop.

**Met.** Measured with the starter-pack lock check (`build-seed.mjs --check-locks`) on main b38afa5f
with this change: 8 of the 200 locks move, all react-native-uuid, and 192 hold.

| Root | `_hexToByte` before | after | why |
|---|---|---|---|
| `stringify.js#unsafeStringify`, `unparse.js#unparse`, `v1ToV6.js#v1ToV6`, `v1ToV6.js#v1ToV6Bytes`, `v6ToV1.js#v6ToV1` | kept | **gone** | they read `byteToHex` only and keep its loop |
| `utils.js#writeBytes`, `parse.js#parse` | kept | **gone** | they read neither table and keep neither loop |
| `utils.js#stringToBytes` | kept | kept | it reads `_hexToByte`; its closure has both loops, one after the other |

- **Checks:** each of the 8 is strict-ok, and passes the differential, with the package's declared
  parameter types, and the machine check. Its emit is the lock re-recorded here.
- **Moved only by the split loop:** no root outside react-native-uuid moves; no other module in
  the pack has a loop the rule takes.
- **Unmoved:** react-native-uuid's `md5`, `sha1`, `validate` and `version` read neither table
  before or after.

Of the eight files lane:native counted, the seven that never read `_hexToByte` lose it.
`stringToBytes` reads it.
