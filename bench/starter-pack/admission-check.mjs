// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/admission-check.mjs
//
// The admission differential on the pinned pack, every night (the steward, #1667 12-30 02:26).
// A pinned root is admitted once, by emit-check.mjs, when it joins the pack: it emits, `tsc
// --strict` accepts it, it checks against its package's declaration, and it answers as the
// package's own function does (differential.mjs, machine.mjs). Nothing ran that check again
// afterwards, so a change to the shave, the emitter or the check itself could stop a pinned root
// from passing and no job would say so (#2851 fixed five such refusals). This runs yield.mjs and
// emit-check.mjs (`--pinned`) over the packages of admitted.json and fails with every pinned root
// that is no longer admitted, each with the stage and the reason emit-check gives.
//
// Usage: node bench/starter-pack/admission-check.mjs [--shard k/n] [--work <dir>]
//        [--admitted <file>]
//        (after `pnpm -r build`; `--shard k/n` checks every n-th package of admitted.json, from
//        the k-th, as build-seed.mjs --check-locks does)

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    shard: { type: "string" },
    work: { type: "string" },
    admitted: { type: "string" },
  },
});
const shard = values.shard === undefined ? undefined : /^(\d+)\/(\d+)$/.exec(values.shard);
if (shard === null || (shard !== undefined && (+shard[1] < 1 || +shard[1] > +shard[2]))) {
  console.error("usage: admission-check.mjs [--shard k/n] [--work <dir>] [--admitted <file>]");
  process.exit(2);
}
const admittedFile = resolve(values.admitted ?? join(HERE, "admitted.json"));
const work = resolve(values.work ?? join(HERE, "tmp-admission"));
mkdirSync(work, { recursive: true });

const pack = JSON.parse(readFileSync(admittedFile, "utf8")).roots;
const packages = [...new Set(pack.map((r) => r.package))].filter(
  (_, i) => shard === undefined || i % +shard[2] === +shard[1] - 1,
);
const chosen = new Set(packages);
const roots = pack.filter((r) => chosen.has(r.package));
const names = packages.map((p) => p.slice(0, p.lastIndexOf("@")));
console.log(
  `${roots.length} pinned roots of ${packages.length} packages${shard === undefined ? "" : ` (shard ${values.shard})`}`,
);

const run = (script, args) => {
  const r = spawnSync(process.execPath, [join(HERE, script), ...args], { stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`${script} exited with ${r.status ?? r.signal}`);
    process.exit(1);
  }
};
const yieldFile = join(work, "yield.json");
run("yield.mjs", ["--work", work, "--only", names.join(","), "--out", yieldFile]);
const nowAdmitted = join(work, "admitted.json");
run("emit-check.mjs", [
  "--work",
  work,
  "--yield",
  yieldFile,
  "--only",
  names.join(","),
  "--pinned",
  admittedFile,
  "--admitted",
  nowAdmitted,
  "--out",
  join(work, "emit-check.json"),
  "--resume",
]);

// What emit-check found: the roots admitted now, and each failure with its stage and reason.
const kept = new Set(JSON.parse(readFileSync(nowAdmitted, "utf8")).roots.map((r) => r.root));
const failures = new Map();
const checked = new Set();
const rowsDir = join(work, "rows");
for (const f of existsSync(rowsDir) ? readdirSync(rowsDir) : []) {
  const { row } = JSON.parse(readFileSync(join(rowsDir, f), "utf8"));
  if (!chosen.has(row.package)) continue;
  checked.add(row.package);
  if (row.error !== undefined)
    for (const r of roots)
      if (r.package === row.package) failures.set(r.root, { stage: "package", why: row.error });
  for (const x of row.failures) failures.set(x.root, x);
}
const lost = roots
  .filter((r) => !kept.has(r.root))
  .map((r) => {
    const f = failures.get(r.root);
    if (f !== undefined) return { root: r.root, stage: f.stage, why: f.why };
    // Not reached: emit-check never named the root (its package's version is not the pinned
    // one, the package was not checked, or the shave no longer finds a function by that name).
    const why = checked.has(r.package)
      ? "emit-check did not reach it: no function of that name in the shaved package"
      : `its package ${r.package} was not checked (yield.mjs takes list.json's version)`;
    return { root: r.root, stage: "not reached", why };
  });

const line = `${roots.length - lost.length} of ${roots.length} pinned roots${shard === undefined ? "" : ` (shard ${values.shard})`} are admitted again.`;
console.log(line);
for (const l of lost) console.log(`::error title=not admitted::${l.root}: ${l.stage}: ${l.why}`);
if (process.env.GITHUB_STEP_SUMMARY !== undefined) {
  const table = lost.map((l) => `| \`${l.root}\` | ${l.stage} | ${l.why.replace(/\|/g, "\\|")} |`);
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `${line}\n\n${lost.length === 0 ? "" : `| root | stage | why |\n|---|---|---|\n${table.join("\n")}\n`}`,
  );
}
process.exit(lost.length === 0 ? 0 : 1);
