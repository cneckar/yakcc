# DEC-SHAVE-INTEROP-WILDCARD-001: Babel's wildcard helper reads a module, where its `_typeof` is Babel's

Status: **accepted** by the steward, 12-27 03:45 on #1667 (ruling 3: "the Babel wildcard helper's
purity rule with its counterexamples, as its own pull request"). It is decided by soundness, as
[DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) point 1 allows. The held-out census
of 12-21 (#2128, `bench/load-purity-census`) had removed it because it fired in none of its 20
packages. Written by lane:core.

## The case

validator's `lib/isTaxID.js` starts:

```js
var algorithms = _interopRequireWildcard(require("./util/algorithms"));
```

Shaved as statements, `csCzCheck` reads only `_isDate`. Its fetch still writes `util/algorithms.js`
(about 230 lowered lines) and the wildcard helper (about 110), because the statement above is
recorded as having an effect. Babel's `_interopRequireDefault` has been an interop reader since
#2128; its wildcard sibling has not.

## Decision

1. **`_interopRequireWildcard(require(s))` reads `s`'s exports and runs `s`, nothing else,** as
   `interop-default` reads them, when all of these hold:
   - the module's `_interopRequireWildcard` is duc's known helper of that name, by its graph or its
     exact source (`knownHelper`, `knownHelperSource`), never by its name alone;
   - so is the module's `_typeof`, which the helper calls on the exports (duc's
     `interopNeeds: ["_typeof"]`);
   - each is the only statement declaring its name, and nothing assigns the name except its own
     declaration's body;
   - `s` is a package module whose exports can have no accessor (the existing `cleanRequire`), and
     every other argument is a primitive (the existing `readerCall`).
2. **What the helper does with clean exports:** it returns them when they are an ES module's, and
   otherwise a new object with no prototype holding `default` and each own key. It writes only that
   object, its own `WeakMap` caches and its own binding.
   - The binding is rewritten on its first call, to a function of the same behaviour that shares the
     caches.
   - A call left out changes only whether the object of a later call on the same exports comes from
     the cache. A left-out call's object is read by no one, so no kept statement can tell.
   - `_typeof` rewrites its own binding the same way and returns `typeof` of its argument.
3. **`interop-wildcard`** is the rule's name in `PURITY_RULES`. `YAKCC_PURITY_OFF` turns it off.

## Refused counterexamples

The tests are in `packages/shave/src/names/load-purity.test.ts`. Each of these stays an effect:

- a module whose `_typeof` is another function (one that logs);
- a module with no `_typeof`: the helper's call of it throws;
- a module that assigns `_interopRequireWildcard` elsewhere;
- a call whose second argument is an object with a getter;
- the helper on a module whose exports are another module's (`module.exports = require(…)` of one
  with a getter, the existing `users.js` case).

## What it changes

Module records change, by statement effects. No graph, contract or link changes. What it moves in
the starter pack and in B18's corpus is in the pull request.
