# DEC-CONTRACT-DECLARATIONS-001: a root's declared types are a record beside its contract

Status: **accepted** by the steward, 2026-12-27 09:45 UTC (#1667, ruling 1: option (a)). Being
built: the registry row, the receive check, the fetch that serves it, the shave that writes it, the
pinned seed's records. lane:native writes the emitted text from it.

## The case

A root whose package declares its signature with a named type (`parse(dag: DagRaw<N, K>, opts?:
ParseOptions)`) is shaved untyped. The structural rewrite of DEC-SHAVE-DECLARED-TYPES-001 does not
apply to it: the declaration is generic, the type refers to itself, it is a class, or the file does
not declare it. Its contract then says `unknown`, and the emit writes `any`. On the pinned pack that
is 35 roots whose type is a name, 23 whose type the file does not declare, and most of 46 written
as a structure (lane:native's list, #1667 08:45).

Putting the declared text in the contract would change its spec hash, the graph hash of every root
that links to it, and the pinned locks, a week before the candidate. Source names are inside the
spec hash (DEC-CONTRACT-SOURCE-NAMES-001 point 5), so "beside the contract, as names are" is not
available. Reading the package's `.d.ts` at emit time would make the emitted bytes depend on
something the registry does not hold (#2348 10:35).

## Decision

1. **The record.** For one root, keyed by its contract's spec hash:
   - `signature`: a list of one or more declared call signatures, each as TypeScript writes a
     function type, with its type parameters (`<N, K>(dag: DagRaw<N, K>, opts?: ParseOptions) =>
     Dag<N, K>`): one, or an overloaded function's overloads in the order its package declares them,
     which the emit writes as TypeScript writes overloads, above the one implementation (the
     steward, #1667 12-27 11:45 ruling 1, from lane:native's option);
   - `declarations`: the text of the type declarations that signature names, closed under the
     names they name in turn: interfaces, type aliases, and classes written `declare class` with
     their members' types and no bodies. An enum or a `const enum` is not taken (it has a value at
     run time); a root that needs one keeps no record;
   - `source`: the package file the declarations were read from, for a person (not checked).
2. **It feeds no identity.** No spec hash, graph hash, link, module record or lock key reads it.
   It is stored in the registry as module records are: a row of its own (`duc_declarations`,
   schema 37), outside every identity.
3. **The root catalog says which roots need one.** A root needs a record when its declaration is
   generic or names a type its package declares (its own files, or the `@types/<name>` package
   beside it); one naming only TypeScript's own types needs none. Its catalog entry (`root_names`,
   outside identity) records the record's hash (`declarations`, BLAKE3 of the record's JSON), or the
   reason the shave could not write one (`declarationsRefused`). `yakcc emit` reads that: a root
   whose entry names a record the registry lacks is refused with the reason "declarations record
   missing", never written with `unknown` instead. A root whose record the shave refused keeps
   the surface its contract states (on the pinned pack, none).
4. **Emitted bytes stay a function of the root**, given a registry that holds the root's record:
   the emit reads nothing else. A mirror that serves a root serves its record with the contract
   (the fetch, the commons wire field `declarations`, the pinned seed).
5. **The receive check**, run where a record is stored from anywhere but this registry's own shave
   (the commons, a seed, a federation pull), and again when the shave writes it:
   - the declarations parse with no syntactic diagnostic, and hold only the forms of point 1;
   - it has one signature, or one for each of the contract's overloads (`overloads`), and each is
     checked against its own: the first overload's against the first signature, and so on (an
     overloaded contract's `inputs` and `outputs` are the overloads' union, which TypeScript then
     requires of the implementation);
   - each signature parses as one call signature;
   - every name the signature and the declarations use is declared there or is TypeScript's own
     (checked with `noLib: false`, nothing else in scope);
   - each signature has its contract signature's arity and rest positions, and every parameter the contract
     has optional is optional there (one the contract has required may be optional: a default in
     the source, and such a function is called wherever the contract's is);
   - at each position where the contract states a type other than `unknown`, the declared type,
     read through the declarations, and the contract's type are each assignable to the other (an
     optional parameter's compared without `undefined`, which its `?` says).
   A record that fails is refused with the first failing reason and not stored. On the commons
   wire, an implementation whose record fails is refused with it, at check `types`.
   What the shave writes: the declaration's text, its `export`, `default` and `declare` words
   dropped (a class gets `declare`); a type in a namespace written by its own name
   (`bytes.BytesOptions` becomes `BytesOptions`); a `typeof` of a value TypeScript's library
   declares kept. It refuses, with the reason: an overloaded generic (the contract types overloads
   only without type parameters), a `typeof` of any other value, a type by `import(...)`, a type
   another package declares, two types of one name, a parameter or return with no type.
6. **The check that keeps it honest** (lane:native's emit): the body type-checks against the declared
   signature under `--strict` with the declarations in the file. Where it does not, the root is
   listed with the diagnostic and emitted as before; that list is what the steward reads.
7. **The pinned seed carries the records** for the pack's roots, so the candidate's fetches have them
   whatever the commons holds. The commons wire field is built and gated; the hosted side takes it
   at its next deploy, and nothing in the candidate waits on that.

## Counterexamples the receive check refuses

| Record | Why |
|---|---|
| declarations with a function body or a `const` | not type-only |
| `enum E { A }` | a value at run time |
| a signature naming `Missing` nobody declares | an unresolved name |
| two parameters where the contract has one | arity |
| `(x: string)` where the contract has `x` optional | a required parameter the contract has optional |
| `(x: number)` where the contract says `x: string` | not the contract's type |
| a signature with two call signatures | not one signature |
| `bytes`'s two overloads in the other order | signature 1 has 1 parameter, its overload 2 |
| one signature for a contract with two overloads, or two for one with none | the counts differ |
| `signature` as one text, not a list | not a list |
| `{ ...record, signature: "(millis: string) => number" }` on the wire for a `number` contract | the implementation is refused, `declarations record: …` |

## Measured

The shave's side, on the 200 admitted roots of the pinned pack (main 92d7adee's package copies,
`declaredRecords` over each package):

| | Roots |
|---|---:|
| a record written | 76 |
| none needed (only TypeScript's own types, or no declaration) | 124 |
| refused | 0 |

Generic roots among the 71: `@orcish/dag` ×15, `react-native-uuid` ×2, `@justwant/cookie`
`defineCookie`, `@pnpm/deps.graph-sequencer` `graphSequencer`. Overloaded among the 76: diff
`reversePatch`, `unixToWin`, `winToUnix`, uuid `v1ToV6`, bytes `bytes` (before the list, these 5
were refused). Against the contracts a fresh shave of the 58 packages stored, the receive check
stores all 76 (a first cut refused 15: 13 declared an optional parameter the contract has required,
and 2 compared an optional parameter's type with its `undefined`; both rules are above). The emit's side (point 6), on the same 200 roots from a fresh shave of the 58 packages with their
records (`bench/starter-pack/readable.mjs`, whose surface test is now the steward's of 12-27 18:45:
the emitted signature and the admitted surface each assignable to the other under `--strict`, with
the file's declarations in scope, an overloaded root's overloads as a set):

| | Roots |
|---|---:|
| the surface read `declared` | 168 (main: 106 by the text test) |
| of the 76 with a record | 75 |
| `.d.ts` names a parameter otherwise than the source (no record) | 15 |
| `any` or `unknown` on the surface the declaration does not state: the source names types no record carries (pure-xxhash ×11, exponential-backoff ×2, diff ×2, deep-object-diff) | 16 |
| not written as a function (`@rotorsoft/act-patch`'s `patch`: its binding is a cell the graph holds, #1667 12-27 21:50) | 1 |
| emitted under `--strict` | 200 |

`fetch-is-emit` 200 of 200 the same, none written unchecked.

A typed binding proves itself by its text with the annotations erased (types feed no graph), or,
where the shave typed the stored graph, with them; a function a module statement holds is typed
where it stands. A declaration that itself states `unknown` or `any` reads `declared`
(the steward, 12-27 20:45). A parameter the shave lifted from a pattern is written as the pattern
(`isDestructive({ op }: Operation)`). A contract's surface is typed in place as a record's is: the
readable passes' checks erase types with each primitive the lifter reads from an annotation kept as
its mark (`primitivesMarked`), so the typed function is taken out of its object as the untyped one
is.

## Addition, 12-27: wherever the declaration differs, a TypeScript source, a library namespace

The steward's rulings on #1667 at 20:45 (causes 3 and 5 of lane:native's 47) and 21:45 (`noJitter`).
Point 3's rule for which roots need a record becomes:

- **Any difference from the contract.** A root whose declaration names only TypeScript's own types
  (*plain*) gets a record wherever its declared signature, as the record writes it, is not the
  contract's surface written the same way (`(name?: type, …) => result`, from the stored spec):
  another parameter name (is-uuid's `value` against the source's `str`), a parameter declared
  optional that the contract has required, a type the contract leaves `unknown`. Where they are the
  same text, none. A plain record the shave cannot write (a `this` type, a parameter with no type)
  or the receive check refuses (a type predicate return, `value is T`, which the check cannot place)
  leaves the root as it was: no record and no refusal in its catalog entry. Records are outside
  identity, so this moves no hash.
- **A TypeScript source package is its own declaration** (pure-xxhash, exponential-backoff): its
  exported functions are read from their `.ts` file as a `.d.ts`'s are, their named types closed
  over the same way. Where the source writes no type, the record carries the type the checker gives
  (the steward, 21:45: the contract stays as it is): a return it leaves unannotated (`noJitter`'s
  `number`, contracted `unknown`, #2751) and a parameter with a default and no annotation
  (`seed = 0`, `seed?: number`). Refused: an inferred type that is or holds `any`, names a type by
  `import(...)` or holds a `typeof`; a parameter with neither annotation nor default.
- **A type TypeScript's library declares in a namespace** (`Intl.Segmenter`, diff's `leadingWs`)
  is written by its own name, as a package's namespaced type is, with `type Segmenter =
  Intl.Segmenter;` first among the declarations. A generic one (`Intl.X<T>`) is kept as written.
- **Babel's getter re-exports.** A file's export that only an entry's `Object.defineProperty(exports,
  "K", { get: function () { return _f.default; } })` re-exports, `_f` bound to `require("./f.js")`
  (through `_interopRequireDefault` or not), is declared by that entry's declaration under `K`
  (deep-object-diff's `detailedDiff`). Read by the record writer alone: the contract's types do not
  follow it before the candidate.

Bar, stated before measuring: on the 200 admitted roots, every one of the 31 lane:native named
(the 15 of cause 3, the 16 of cause 5 and `unsafeStringify`) gets a record or a stated reason; none
of the 76 records already written changes except by the namespace rule; the receive check stores
every record that is not plain against the stored contracts, and every plain one it refuses is
listed; all 200 roots emit.

**Measured: met.** On main 251fc060 with this change: all 58 packages shaved again with each build
from the fetched text (`build-seed.mjs --check-locks`, the stored contracts, the catalog's records):

| | main | with this change |
|---|---:|---:|
| admitted roots whose catalog entry names a stored record | 76 | **138** |
| refused (`declarationsRefused`) | 0 | 0 |
| admitted roots matching their locks (graph, contract, emitted bytes) | 200 | **200** |

Every one of the roots lane:native named has a record: is-uuid ×7, @lukeed/ms ×2, @tkh44/bytes ×2,
femver ×2, b2a `btoau`, bytes `parse`, pure-xxhash ×10, exponential-backoff ×2, diff ×2 (`type
Segmenter = Intl.Segmenter;`), deep-object-diff `detailedDiff`, uuid's and react-native-uuid's
`unsafeStringify` (`offset?: number`). The 76 earlier records are unchanged but for the namespace
rule. Plain records the receive check refused, so left out: react-native-uuid `validate` and
@theholocron `isPlainObject` (a type predicate return, `uuid is string`, which the check cannot
place). No lock moves on main: main's emit does not yet write a record's surface (lane:native's
pull request does). A first measure missed `btoau`: a root a module statement holds has no function
row, and its surface is now read from the contract its catalog entry names.

**On the emit that writes a record's surface** (cneckar/yakcc#2763; `readable.mjs`, a fresh shave of
the 58 packages):

| | #2763 | with this change |
|---|---:|---:|
| surface reads `declared` | 168 | **196** |
| `any` or `unknown` the declaration does not state | 16 | 0 |
| other names | 15 | 0 |
| other types | 0 | 3 |
| not a function (act-patch `patch`, which leaves with its replacement) | 1 | 1 |
| locks re-recorded, all by emitted bytes | | 55 |

The 55: pure-xxhash 11, react-native-uuid 7, is-uuid 7, @chainsafe/is-ip 4, uuid 3, two each of
semver-parser, exponential-backoff, diff, @tkh44/bytes, @suchipi/femver, @lukeed/ms and
@js-fns/xxhash, one each of nine more. The three `other types` are the readable measure's, not the
record's: `xxh32`, `xxh64` and `toHex` are declared `Uint8Array` and `seed?: T` where the admitted
surface writes `Uint8Array<ArrayBufferLike>` and `seed: T | undefined`, the same type; the
measure's mutual-assignability test is lane:native's to widen (the steward, 06:45 12-28).

**The admitted surface follows a record that differs from it only by names** (the steward, 06:45
12-28): the declaration's names are the surface a user reads. On the pack, one root:
`@aegenet/belt-crc32`'s `l`, admitted as `l(r: string): number` from its minified source, whose
`dist/bundle.d.ts` declares `(input: string) => number`; its surface is now `l(input: string):
number`.
