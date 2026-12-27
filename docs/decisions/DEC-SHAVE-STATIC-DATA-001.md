# DEC-SHAVE-STATIC-DATA-001: load-time data that runs nothing is computed at shave

Status: **proposed** by lane:core, 12-27, from the steward's 07:45 read for exit criterion 6 on
#1667 ("lane:core: load-time values that run nothing (`new Map`/`new Set`/array and object literals
of pure parts, a `.flatMap`/`.map`/`.filter` over them with a pure callback), each rule with its
refused counterexamples … Measure on 8 and 10 first: `toAsciiDomain` should fetch as its 11
lines"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows, not by the held-out
census of 12-21 (#2128).

## The case

email-validator's `dist/canonical-CV9twNO3.cjs` starts with its tables:

```js
var EMAIL_PROVIDERS = { $comment: "…", providers: [ … ] }.providers;
var BY_DOMAIN = new Map(EMAIL_PROVIDERS.flatMap((provider) => provider.domains.map((domain) => [domain, provider])));
var BY_TYPO_NAME = new Map(EMAIL_PROVIDERS.flatMap((provider) => provider.typoNames.map((name) => [name, provider])));
var PROVIDER_DOMAINS = [...BY_DOMAIN.keys()];
var IANA_TLDS = new Set(`
aaa
…
`.split("\n").filter((line) => line.length > 0));
var ROLE_ACCOUNT_NAMES = [ "admin", … ];
var ROLE_ACCOUNT_SET = new Set(ROLE_ACCOUNT_NAMES);
```

None of these runs code of the program's or writes anything another module sees. But no purity rule
showed that, so all six were recorded as effects, and every root of the module kept them.
`toAsciiDomain`, 11 lines, fetched as 17,521 bytes. The steward refused it and `canonicalEmailKey`
for this alone.

## Decision

1. **`static-data`, a purity rule (`PURITY_RULES`; off with `YAKCC_PURITY_OFF=static-data`).** A
   `var`, `let` or `const` initializer has no effect when the shave can compute its value
   (`packages/shave/src/names/static-data.ts`, `staticValue`). The computation is the proof: the
   expression is evaluated over plain values the evaluation itself made, with only these steps:
   - literals: strings, numbers, booleans, `null`, `undefined`, templates of primitives;
   - array and object literals, with spreads of what the evaluation made. Objects take no method,
     accessor, computed key, spread or `__proto__`;
   - a member read: an object's own data property, an array's or string's index or `length`, a
     Map's or Set's `size`. A property the literal did not define is refused, not read off
     `Object.prototype`;
   - `!`, unary `-`/`+` on a number, `===`, `!==`, `&&`, `||`, `??`, `?:`. Arithmetic and comparison
     apply only to two numbers, and `+` to two strings, so no `valueOf` or `toString` runs;
   - `new Map(x)` and `new Set(x)` of what the evaluation made; each Map entry must be an object it
     made;
   - read-only built-ins on what it made:
     - arrays: `map`, `flatMap`, `filter`, `some`, `every`, `find`, `findIndex`, `includes`,
       `indexOf`, `slice`, `concat` (of arrays), `join` (of primitives), `keys`, `values`,
       `entries`, `at`;
     - strings: `split`, `trim`, `toLowerCase`, `toUpperCase`, `slice`, `startsWith`, `endsWith`,
       `includes`, `indexOf`, `charCodeAt`, with string or number arguments only;
     - Maps and Sets: `keys`, `values`, `entries`, `get`, `has`;
     - `Object.keys`, `values` and `entries` of an object it made;
   - a callback given to one of those is a function written there. Its body is one expression, or
     one `return`, that is itself computed this way, with its parameters bound to the elements.

   Anything else refuses: a call of a function of the program's, a read of a name not known to hold
   data, a getter, a write, a RegExp argument (its `Symbol.split` would run), more than two million
   steps. A built-in that throws refuses too, because a statement that throws at load is an effect:
   `new Map(["a"])`, or a member of `undefined`.

2. **A name holds data only where no code changes it in place** (`frozenNames`). It is declared
   once at the top level, never assigned, and nowhere in the file (any scope):
   - is a member of it written, deleted, updated, or a destructuring or loop target;
   - is a method of it called, other than the read-only built-ins above.

   A name's value is what the statement declaring it computed, read only by statements after it.

3. **After any statement that may run code, no value computed before it is used.** Such a
   statement could have changed one: a function it calls may write a table, or a `require` may come
   back round to this module. So handing a value on (as an argument, a property, a return value, an
   export) is not counted against it: what could change it runs at load only in a statement that
   is an effect, and that drops every value before it.

4. What is assumed is what DEC-SHAVE-INTRINSIC-READ-001 assumes: the built-ins are the language's,
   unpatched when the module loads. `Map`, `Set`, `Object` and `undefined` bound or assigned
   anywhere in the file are not taken as the built-ins. Values the evaluation makes are never
   mutated by it, so one statement's evaluation does not change what another computed.

5. **A statement whose every name has its computed value is marked `inert` in the module record.**
   Running it makes that value from data nothing changes, and throws nothing. So running it as the
   file loads, rather than where a function first reads it, cannot be told apart, and the emitter
   writes such a module flat (`inertModule`, docs/EMISSION.md). The emitter trusts the record's
   mark as it trusts its `effect` for the slice. Module records are outside identity, so the field
   needs no format version. A marked value is not taken as a number by it: arithmetic of it stays
   refused unless the emitter's own number rule takes it. A statement made of literals that a
   function or another statement writes (`EDITED`, `SET_AT_LOAD` below) is `none` and not `inert`.

## Counterexamples, each still an effect

`packages/shave/src/names/static-data.test.ts` (`refused.cjs`, `rebound.cjs`):

| Statement | Why |
|---|---|
| `new Map(["a", "b"])` | an entry is a string: it throws at load |
| `STRINGS.map((s) => log(s))` | the callback calls the program's own function |
| `{ a: 1 }.toString` | not an own property: read off `Object.prototype` |
| `{ get k() { return 1; } }.k` | a getter runs |
| `OBJS.flatMap((o) => o.a.map(…))` where one element has no `a` | a member of `undefined` throws |
| `new Set(EDITED)` where a function does `EDITED.push(1)` | not frozen |
| `new Map([[SET_AT_LOAD.a, 1]])` after `SET_AT_LOAD.a = 1;` | not frozen |
| `new Set(BEFORE)` after `log(BEFORE);` | a statement before it ran code |
| `"a,b".split(/,/)` | a RegExp's own method would run |
| `new Map([["a", 1]])` where the file declares `var Map = …` | not the built-in |

Turning the rule off (`YAKCC_PURITY_OFF=static-data`) makes the email tables effects again.

## Overlap

`new-set` (a `new Set` of an array literal) and string `+` of two literals are static data too. The
second is one of the forms the census removed for firing in fewer than 2 of its 20 packages, not
for being unsound. `load-purity.test.ts` now turns off both `new-set` and `static-data` to make
`new Set([…])` an effect, and `static-data` alone to make `'(a)|' + '(b)'` one.

## Measured

email-validator's chunk, statements recorded as effects: 6 without the rule (the six above), 0 with
it. On the starter pack (main 92d7adee): `toAsciiDomain` fetches 810 bytes (17,521 before),
`canonicalEmailKey` 7,821 (18,541); 25 locks move; `$` locals 5,735 to 5,739, unread bindings 83 to
71, lines 28,992 to 28,949 (bench/starter-pack/README.md).

## Addition, 12-27: `Array.from`, `charAt`, bit operators

From the same queue (the unread bindings, largest first), for fnv1a-64's table:

```js
const hexDigits = "0123456789abcdef";
const hexPairs = Array.from({ length: 256 }, (_, i) => hexDigits.charAt(i >> 4) + hexDigits.charAt(i & 15));
```

The evaluation now also takes:
- `Array.from(x)` and `Array.from(x, f)`, `Array` the built-in (now among the globals the file must
  not bind or assign, with `Map`, `Set` and `Object`), where `x` is an array made here, or a plain
  object made here whose own `length` is an integer from 0 to 65,536, and `f` a static callback. A
  plain object made here has no accessor, and neither it nor `Object.prototype` has
  `Symbol.iterator`, so only `length` and indices are read;
- `charAt` among the string reads, with a string or number argument;
- `&`, `|`, `^`, `<<`, `>>` and `>>>` on two numbers (ToInt32 and ToUint32 of a number run nothing).

Counterexamples, each still an effect (`static-data-from.test.ts`): `Array.from({ length: 1e9 }, …)`
(past the bound), a callback that calls the program's function, `Array.from` of an object with a
getter of the program's, `o | 0` of an object with `valueOf`, and `Array.from` where the file
assigns `Array`. `literal-operators.test.ts` now turns off both `literal-arithmetic` and
`static-data` to make `0x9e3779b1 | 0` an effect, as it does for `conditional`.

Stated before the measure: fnv1a-64's three unread `hexPairs` bindings go, no other bar worse.

**Met.** On the starter pack (main 2b5f15f7 with `typed-arrays` and `intrinsic-paths`, all 58 packages shaved
again with this build, on the fetched text, `readable.json`; 0 refused), the three rules of this
change together (`new-regexp`, `fresh-iife`, the `static-data` addition) against `intrinsic-paths`:

| Bar | `intrinsic-paths` | with the three |
|---|---:|---:|
| Unread bindings | 32 | **22** |
| Files over the 10% `$` share | 129 | 129 |
| Empty blocks / `0 as any` / wrappers | 29 / 26 / 23 | 29 / 26 / 23 |
| Declared surface | 73 | 73 |
| Lines | 28,462 | 28,417 |
| `$` locals, of all locals | 5,669 of 9,822 | 5,672 of 9,794 |

The ten that go: path-to-regexp's and cookie-es's `NullObject` (3) and cookie-es's `_nullProto`
(`fresh-iife`), fnv1a-64's `hexPairs` (3, `static-data`), and semver-parser's three `new RegExp`
(`new-regexp`). The `$` locals count rises by 3 while all locals fall by 28; the bar on it, files over
the 10% share, does not move. 9 locks move by emitted bytes (cookie-es `splitSetCookieString`,
fnv1a-64 ×4, path-to-regexp `parse` and `compile`, semver-parser `isValidSemVer` and
`parseVersionPart`), re-recorded when this merges.

The 22 left: ip-address's 11 `let`s (`__importStar`, DEC-EMIT-IMPORT-STAR-001, takes 10) and its
helper, uuid's 4 `REGEX` (an `export default` rule waits for the emitter to read a one-function
module's imports without entering it), pure-xxhash's 4 `new TextEncoder()` (a host constructor), and
one each of iso8601-duration's `toSeconds` and @allex/crc32's table IIFE.

## Addition, 12-27 (second): `concat`, `Object.freeze`

For iso8601-duration's `lib/index.js` (DEC-SHAVE-EXPORTS-OBJECT-001 names why it matters): `concat`
joins the string methods, of string and number arguments only, as every one there; and
`Object.freeze(o)` of a plain object or array made here gives that object, which nothing else holds
yet, read-only. Refused, each in `static-data-from.test.ts`: `concat` of an object (its `toString`
runs) and `Object.freeze` of an object made elsewhere (a host's: it changes what others hold). The
held-out census of #2128 had removed `concat` for firing in fewer than 2 of its 20 packages, not for
soundness; `load-purity.test.ts` now reads its `new RegExp("^".concat(seg, "+$"))` as no effect, and
as one with `static-data` or `new-regexp` off. Measured with DEC-SHAVE-EXPORTS-OBJECT-001.
