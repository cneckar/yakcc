// SPDX-License-Identifier: Apache-2.0
// Held-out set 2 (#2347; the steward's ruling of 23:40 UTC 12-24 on #2346). EMPTY ON PURPOSE.
//
// The tasks are written only after lane:core names the freeze on #2346 ("frozen at <commit>, pin <tag>,
// N roots"), against that pin's roots, and before any session runs on them. Each task's `class`
// (`fit`: an admitted root of the pinned pack does the core, named by `lib`; `none`: no admitted root
// does) is set from the pin's `bench/starter-pack/admitted.json` when the task is written, and never
// changed. Shape: B25's (`id`, `size`, `spec`, `cases`, `class`, and for fit tasks `lib` and
// `referenceGlue`). run.sh refuses to start while `frozen` is null or the list is empty.

/** The freeze this set was written against: { commit, pin, roots }. Null until the freeze is named. */
export const frozen = null;

export const tasks = [];
