// SPDX-License-Identifier: Apache-2.0
// Runs one wave of the 100-project experiment (#2793), or the dry run, then admits what its
// projects made. Rows are appended as made; a session already written is skipped, so a stopped
// wave resumes. The runner refuses to start a wave that could take the run past $95.
//   node run-wave.mjs --wave <1-4|dry> [--jobs 3] [--admit-jobs 3] [--template <dir>] [--no-admit]
// The template is a project set up with `npx @yakcc/cli@0.9.0-rc.1 init --local --ide claude-code`
// and `npm install @yakcc/cli@0.9.0-rc.1` (README). The run's registry starts as the template's.
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runSession } from "./session.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Where the projects are made: outside the repository (B38_PROJECTS, or the system's temp dir). */
const PROJECTS = process.env.B38_PROJECTS ?? join(tmpdir(), "b38-projects");
const BENCH = resolve(HERE, "..");
const REPO = resolve(BENCH, "..", "..");
const { values } = parseArgs({
  options: {
    wave: { type: "string" },
    jobs: { type: "string", default: "3" },
    template: { type: "string", default: join(BENCH, ".cache", "template") },
    "no-admit": { type: "boolean" },
    "admit-jobs": { type: "string", default: "3" },
  },
});
export const SMALL = "claude-haiku-5-5";
export const STRONGER = "claude-sonnet-5-6";
export const CAP = { [SMALL]: 0.3, [STRONGER]: 1.5 };
export const TOTAL_CAP = 95;

const wave = values.wave;
const plan = JSON.parse(readFileSync(join(BENCH, "plan.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(BENCH, "briefs", "MANIFEST.json"), "utf8"));
const byId = new Map(manifest.briefs.map((b) => [b.id, b]));
const results = join(BENCH, "results");
const cache = join(BENCH, ".cache");
mkdirSync(results, { recursive: true });

// The registry the wave reads: the run's, or for the dry run a copy thrown away after.
const runReg = join(cache, "registry");
const reg = wave === "dry" ? join(cache, "dry-registry") : runReg;
const seedReg = (to) => {
  mkdirSync(to, { recursive: true });
  for (const f of ["registry.sqlite", "module-index.cache.json", "readable-seed.json"])
    if (!existsSync(join(to, f)) && existsSync(join(values.template, ".yakcc", f)))
      copyFileSync(join(values.template, ".yakcc", f), join(to, f));
};
seedReg(reg);

const briefs = wave === "dry" ? plan.dryRun : plan.waves[wave];
if (!briefs) throw new Error(`no wave ${wave}`);
const sessions = [];
for (const id of briefs) {
  sessions.push({ id, arm: "yakcc", model: SMALL });
  if (wave !== "dry" && plan.plain.includes(id)) sessions.push({ id, arm: "plain", model: SMALL });
  if (wave !== "dry" && plan.stronger.includes(id)) sessions.push({ id, arm: "yakcc", model: STRONGER });
}

// Spend so far, from every wave's rows (the dry run counts too), and what this wave could add.
const rowsFile = join(results, `wave-${wave}.jsonl`);
const readRows = (f) =>
  existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const allRows = ["dry", 1, 2, 3, 4].flatMap((w) => readRows(join(results, `wave-${w}.jsonl`)));
const spent = allRows.reduce((a, r) => a + (r.dollars ?? 0), 0);
const done = new Set(readRows(rowsFile).map((r) => `${r.brief}|${r.arm}|${r.model}`));
const todo = sessions.filter((s) => !done.has(`${s.id}|${s.arm}|${s.model}`));
const could = todo.reduce((a, s) => a + CAP[s.model], 0);
console.log(`wave ${wave}: ${todo.length} of ${sessions.length} sessions to run; spent $${spent.toFixed(2)}, this wave could add $${could.toFixed(2)}`);
if (spent + could > TOTAL_CAP) {
  console.error(`refused: $${spent.toFixed(2)} spent + $${could.toFixed(2)} could pass $${TOTAL_CAP}`);
  process.exit(1);
}

const run = async (s) => {
  const b = byId.get(s.id);
  // Outside the repository, so nothing above a project leads to the briefs (#2793 wave 1).
  const dir = join(PROJECTS, String(wave), `${s.id}-${s.arm}-${s.model}`);
  const row = await runSession({
    brief: { id: s.id, type: b.type, family: b.family, language: b.language },
    briefDir: join(BENCH, "briefs", s.id),
    arm: s.arm,
    model: s.model,
    capUsd: CAP[s.model],
    dir,
    template: values.template,
    registryDir: reg,
    tags: { YAKCC_PROJECT_TYPE: b.type, YAKCC_AGENT: "claude-code", YAKCC_EXPERIMENT: "2793" },
    repo: REPO,
  });
  row.wave = wave;
  row.title = b.title;
  row.dir = dir;
  row.heldOut = plan.heldOut.includes(b.type);
  appendFileSync(rowsFile, `${JSON.stringify(row)}\n`);
  console.log(
    `${s.id} ${s.arm} ${s.model}: pass=${row.pass} failed=${row.failed} $${(row.dollars ?? 0).toFixed(3)} lookups=${row.lookups?.length ?? 0} fetched=${row.fetched?.length ?? 0} lines=${row.linesWritten} ${Math.round(row.ms / 1000)}s`,
  );
};
const queue = [...todo];
await Promise.all(
  Array.from({ length: Number(values.jobs) }, async () => {
    while (queue.length) await run(queue.shift());
  }),
);

// Admission: what the wave's small-model yakcc projects made enters the registry the next wave reads.
if (!values["no-admit"]) {
  const admitRows = join(cache, `admit-${wave}.jsonl`);
  const rows = readRows(rowsFile).filter((r) => r.arm === "yakcc" && r.model === SMALL);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(admitRows, `${rows.map((r) => JSON.stringify({ ...r, code: undefined, funnel: undefined, usage: undefined })).join("\n")}\n`);
  const a = spawnSync(
    process.execPath,
    [join(HERE, "admit.mjs"), "--registry-dir", reg, "--rows", admitRows, "--wave", String(wave), "--work", join(cache, `admit-work-${wave}`), "--out", join(results, `admission-${wave}.json`), "--jobs", values["admit-jobs"]],
    { cwd: REPO, stdio: "inherit" },
  );
  if (a.status !== 0) process.exit(a.status ?? 1);
}
