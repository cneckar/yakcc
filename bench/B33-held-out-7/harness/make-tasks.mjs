// SPDX-License-Identifier: Apache-2.0
// Builds set 7's tasks.mjs from the 16 writers' files (harness/written/task-<n>.txt, as each subagent wrote
// it): versions the root ids as the pin serves them, names `reference` as B25's `referenceScratch`, applies
// the one ruled change (below), and keeps every other field as written.
//   node bench/B33-held-out-7/harness/make-tasks.mjs [<freeze commit> <pin tag>], then npx biome format --write on it
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");
const out = join(here, "..", "tasks.mjs");
const [commit, pin] = process.argv.slice(2);
const admitted = JSON.parse(
  readFileSync(join(repo, "bench", "starter-pack", "admitted.json"), "utf8"),
).roots;
const ver = (root) => {
  const r = admitted.find((x) => x.root === root);
  if (!r) throw new Error(`not admitted: ${root}`);
  return `${r.package}${root.slice(r.package.slice(0, r.package.lastIndexOf("@")).length)}`;
};
const tasks = [];
for (let n = 1; n <= 16; n++) {
  const src = readFileSync(join(here, "written", `task-${n}.txt`), "utf8");
  // Each file is one object literal, as the writer wrote it; it is evaluated as an expression.
  const t = new Function(
    `return (${src
      .replace(/^\s*\/\/.*$/gm, "")
      .trim()
      .replace(/;\s*$/, "")});`,
  )();
  if (t.lib) t.lib.id = ver(t.lib.id);
  if (t.near) t.near = t.near.map((x) => ({ ...x, id: ver(x.id) }));
  if (t.reference !== undefined) {
    t.referenceScratch = t.reference;
    t.reference = undefined;
  }
  // The steward, #1667 12-31 15:01: patchFromText is a glue task. Each hunk the module returns carries its
  // own `toString` function, so the module called as `solve` fails the spec's plain objects; the glue is the
  // one line a session writes.
  if (t.lib?.name === "patchFromText") {
    t.shape = "glue";
    t.referenceGlue =
      "export function solve(...a: any[]) { return JSON.parse(JSON.stringify((lib.patchFromText as any)(...a))); }";
  }
  tasks.push(t);
}
const head = `// SPDX-License-Identifier: Apache-2.0
// Held-out set 7 (#2347; the steward, #1667 12-30 19:26 to 12-31 14:50): drawn by the written order on the
// refilled pack of 252 roots, by lane:c. 10 fit tasks a pinned module does as asked (6 not by-hand-sized,
// at most two a package; 4 by-hand-sized) and 6 none tasks, every one a near variant of a drawn root. No
// task, module or equivalent of sets 1-6. Each task was written by a fresh subagent given only its root's
// published package and the rule page (README); arguments and answers are B12's tagged values. Every fit
// task is direct but parse-text-patch-hunks, a glue task (the steward, #1667 12-31 15:01).
export const frozen = ${JSON.stringify({ commit: commit ?? null, pin: pin ?? null, roots: 252 })};

export const tasks = ${JSON.stringify(tasks, null, 2)};
`;
writeFileSync(out, head);
console.log(tasks.length, "tasks");
