// SPDX-License-Identifier: Apache-2.0
// Builds set 8's tasks.mjs from the 16 writers' files (harness/written/task-<n>.txt, as each subagent wrote
// it): versions the root ids as the pin serves them, names `reference` as B25's `referenceScratch`, and
// keeps every other field as written.
//   node bench/B39-held-out-8/harness/make-tasks.mjs [<freeze commit> <pin tag>], then npx biome format --write on it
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
const GLUE = {};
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
  // A glue task, if one falls out of the draw, is named here with the one line a session writes; none so far.
  const glue = GLUE[t.id];
  if (glue !== undefined) {
    t.shape = "glue";
    t.referenceGlue = glue;
  }
  tasks.push(t);
}
const head = `// SPDX-License-Identifier: Apache-2.0
// Held-out set 8 (#2347; the draw rule, #2347 01-02 04:01, set 7's written order): drawn on the refilled pack
// of 329 roots (#2974), by lane:c. 10 fit tasks a pinned module does as asked (6 not by-hand-sized, at most
// two a package, from 4 or more packages; 4 by-hand-sized, the first unused in admitted.json's order from
// other packages) and 6 none tasks, every one a near variant of a drawn root. No task, module or job of
// sets 1-7. Each task was written by a fresh subagent given only its root's published package and the rule
// page (README); arguments and answers are B12's tagged values.
export const frozen = ${JSON.stringify({ commit: commit ?? null, pin: pin ?? null, roots: 329 })};

export const tasks = ${JSON.stringify(tasks, null, 2)};
`;
writeFileSync(out, head);
console.log(tasks.length, "tasks");
