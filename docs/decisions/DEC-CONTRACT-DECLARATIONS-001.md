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
   - `signature`: the declared call signature as TypeScript writes it, with its type parameters
     (`<N, K>(dag: DagRaw<N, K>, opts?: ParseOptions) => Dag<N, K>`);
   - `declarations`: the text of the type declarations that signature names, closed under the
     names they name in turn: interfaces, type aliases, and classes written `declare class` with
     their members' types and no bodies. An enum or a `const enum` is not taken (it has a value at
     run time); a root that needs one keeps no record;
   - `source`: the package file the declarations were read from, for a person (not checked).
2. **It feeds no identity.** No spec hash, graph hash, link, module record or lock key reads it.
   It is stored in the registry as module records are: a row of its own (`duc_declarations`,
   schema 37), outside every identity.
3. **The root catalog says which roots need one.** A catalog entry (`root_names`, outside identity)
   records the hash of its root's record. `yakcc emit`, the fetch and the lookup card read that:
   a root whose entry names a record the registry lacks is refused with the reason "declarations
   record missing", never written with `unknown` instead.
4. **Emitted bytes stay a function of the root**, given a registry that holds the root's record:
   the emit reads nothing else. A mirror that serves a root serves its record with the contract
   (the fetch, the commons wire field `declarations`, the pinned seed).
5. **The receive check**, run where a record is stored from anywhere but this registry's own shave
   (the commons, a seed, a federation pull), and again when the shave writes it:
   - the declarations parse with no syntactic diagnostic, and hold only the forms of point 1;
   - the signature parses as one call signature;
   - every name the signature and the declarations use is declared there or is TypeScript's own
     (checked with `noLib: false`, nothing else in scope);
   - the signature has the contract's arity, optional and rest positions;
   - at each position where the contract states a type other than `unknown`, the declared type,
     read through the declarations, and the contract's type are each assignable to the other.
   A record that fails is refused with the first failing reason and not stored.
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
| `(x: number)` where the contract says `x: string` | not the contract's type |
| a signature with two call signatures | not one signature |

## Measured

On the pinned pack, before and after: roots with a declared, non-`any` surface (the steward's bar:
200 of 200, or the root leaves the pack), and the list of roots whose body does not type-check
against its declared signature. In the pull requests.
