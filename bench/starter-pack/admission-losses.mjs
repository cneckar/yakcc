// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/admission-losses.mjs
//
// What admission-check.mjs reports: each pinned root that emit-check.mjs no longer admits, with
// its stage and reason, and each one it admits from a graph other than its lock's. The second is
// the steward's test (#1667 12-30 09:27): the admission and the seed must check and carry one
// graph, so a root whose graph the admission stores is not the one admitted.json locks is a loss
// (stage `lock`), never a pass.

/** The graph root a lock entry ({ sha256, roots: [{ root, graphRoot, … }] }) records for `root`. */
export function lockedGraph(entry) {
  return entry.lock?.roots?.find((r) => r.root === entry.root)?.graphRoot;
}

/**
 * @param roots     the pinned entries checked (admitted.json's, for the packages checked)
 * @param again     the entries emit-check admitted now, by root
 * @param failures  emit-check's failures, by root: { stage, why }
 * @param checked   the packages emit-check finished
 * @returns         [{ root, stage, why }], one for each pinned root that is not admitted again
 */
export function admissionLosses(roots, again, failures, checked) {
  const lost = [];
  for (const r of roots) {
    const now = again.get(r.root);
    if (now === undefined) {
      const f = failures.get(r.root);
      if (f !== undefined) {
        lost.push({ root: r.root, stage: f.stage, why: f.why });
        continue;
      }
      // Not reached: emit-check never named the root (its package's version is not the pinned
      // one, the package was not checked, or the shave no longer finds a function by that name).
      const why = checked.has(r.package)
        ? "emit-check did not reach it: no function of that name in the shaved package"
        : `its package ${r.package} was not checked (yield.mjs takes list.json's version)`;
      lost.push({ root: r.root, stage: "not reached", why });
      continue;
    }
    const locked = lockedGraph(r);
    const stored = lockedGraph(now);
    if (locked !== stored)
      lost.push({
        root: r.root,
        stage: "lock",
        why: `admitted from graph ${stored ?? "(none)"}, but its lock is ${locked ?? "(none)"}: the admission checked a graph the seed does not carry`,
      });
  }
  return lost;
}
