// SPDX-License-Identifier: Apache-2.0
// Builds item 1's tasks.mjs (#2876) from the writers' files (harness/written/task-<n>.txt, one per candidate,
// n in candidate order, as each subagent wrote it): versions the root ids as the pin serves them and keeps
// every other field as written. Four candidates give no task, for reasons fixed here before any session runs:
//   - 1, @js-fns/xxhash `xxh64`, and 22, @allex/crc32 `crc32`: each is an `equivalent` of a task in set 5 and
//     set 4, so the draw's rule (no root a task of sets 1-7 uses) excludes them; the shortlist checked only
//     the earlier tasks' own modules, and check-tasks found them;
//   - 2, cidr-regex `cidrRegex`: it returns a RegExp, which a case cannot state (its writer, rule 3);
//   - 21, cron-expression-parser `expand`: its file is byte-identical to candidate 8's
//     (@asifrazartu/cron-expression-parser), so it is the same job; the first in candidate order is kept.
//   node bench/B34-frontier-set/harness/make-tasks.mjs [<freeze commit> <pin tag>], then npx biome format --write on it
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");
const out = join(here, "..", "tasks.mjs");
const [commit, pin] = process.argv.slice(2);
export const NO_TASK = {
  1: "an equivalent of a set 5 task (B30), which the draw's rule excludes",
  22: "an equivalent of a set 4 task (B28), which the draw's rule excludes",
  2: "returns a RegExp, which a case cannot state",
  21: "the same file as candidate 8's, so the same job",
};
const { candidates } = await import(pathToFileURL(join(here, "..", "candidates.mjs")).href);
const admitted = JSON.parse(
  readFileSync(join(repo, "bench", "starter-pack", "admitted.json"), "utf8"),
).roots;
const ver = (root) => {
  const r = admitted.find((x) => x.root === root);
  if (!r) throw new Error(`not admitted: ${root}`);
  return `${r.package}${root.slice(r.package.slice(0, r.package.lastIndexOf("@")).length)}`;
};
const tasks = [];
candidates.forEach((c, i) => {
  const n = i + 1;
  const file = join(here, "written", `task-${n}.txt`);
  if (NO_TASK[n] !== undefined) return;
  if (!existsSync(file)) throw new Error(`candidate ${n} (${c.root}) has no written task`);
  // Each file is one object literal, as the writer wrote it; it is evaluated as an expression.
  const t = new Function(
    `return (${readFileSync(file, "utf8")
      .replace(/^\s*\/\/.*$/gm, "")
      .trim()
      .replace(/;\s*$/, "")});`,
  )();
  if (t.lib?.id !== c.root)
    throw new Error(`candidate ${n}: the task names ${t.lib?.id}, not ${c.root}`);
  t.lib.id = ver(t.lib.id);
  t.candidate = n;
  t.readable = c.readable;
  tasks.push(t);
});
const head = `// SPDX-License-Identifier: Apache-2.0
// Item 1's set (#2876; the rule accepted by the steward, 01:26 UTC 01-01): one fit task per candidate in
// candidates.mjs, in candidate order, each written by a fresh subagent given only its root's published package
// and harness/drawing-rule.md (README). Four candidates give no task (harness/make-tasks.mjs says why).
// \`candidate\` is the task's place in candidate order (the frontier arm's "first eight hard"); \`readable\` is
// the pack's own flag for its module (machine-shaped against readable, beside the bars).
export const frozen = ${JSON.stringify({ commit: commit ?? null, pin: pin ?? null, roots: 252 })};

export const tasks = ${JSON.stringify(tasks, null, 2)};
`;
writeFileSync(out, head);
console.log(tasks.length, "tasks");
