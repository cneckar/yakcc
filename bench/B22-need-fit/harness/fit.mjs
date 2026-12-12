// SPDX-License-Identifier: MIT
// B22 (#2008): how a find_modules answer is scored, shared by stages 1 and 2. The decided module's
// fit is its closure size (catalog closure_size + 1) over the floor, the least root that passes the
// task in stage 0. A decided module that fails the task's held-out cases, called directly, is a
// false reuse.
import { basename } from "node:path";
import { resolveCallable } from "../../B12-need-to-code/harness/sandbox.mjs";
import { HOST_GLOBALS, passes } from "./stage0.mjs";

/** Score find_modules' answer `r` for task `t`; `roots` maps id → catalog root. */
export function scoreAnswer(t, r, roots, floor) {
  const row = { decision: r.decision, id: r.id ?? null };
  if (row.id) {
    const root = roots.get(row.id);
    row.closureSize = root?.closureSize ?? null;
    let job = false;
    if (root) {
      const c = resolveCallable(root.sourceFile, root.name, {
        globals: HOST_GLOBALS,
        defaultExport: root.name === basename(root.sourceFile).replace(/\.[cm]?[jt]s$/, ""),
      });
      job = c.callable && passes(c, t);
    }
    row.job = job;
    row.falseReuse = !job;
    row.fit = job && floor ? row.closureSize / floor.closureSize : null;
  }
  row.candidates = (r.candidates ?? []).map((c) => ({
    id: c.id,
    passed: c.examples?.passed,
    total: c.examples?.total,
    ...(c.examples?.executable === false ? { notRun: c.examples.reason } : {}),
    closureSize: roots.get(c.id)?.closureSize ?? null,
  }));
  return row;
}
