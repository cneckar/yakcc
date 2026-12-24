// #2346 (lane:reuse 21:25, 12-24, item 2): the machine-dependence check replayed on cost run A's lookups
// in calcom, excalidraw, reactive-resume and next-ai-draw-io, each against the repository's registry shaved at cost run
// A's build (2c253abe, /tmp/yk-c2), with YAKCC_MACHINE_CHECK off and on, alternately, on one build of main
// (/tmp/yk-rng). Question: does the check cost any reuse on real-project lookups? ONE REPOSITORY PER
// PROCESS: modules.ts caches the module index per process. Writes replay.jsonl beside it.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
// C2: a checkout of cost run A's build (2c253abe); DIST: the build of main under test; WORK: shave work dir.
const C2 = process.env.C2 ?? "/tmp/yk-c2";
const B = `${C2}/bench/B3v2`;
const WORK = process.env.WORK ?? "/tmp/b3v2-run";
const OUT = process.env.OUT ?? new URL("replay.jsonl", import.meta.url).pathname;
const DIST = process.env.DIST ?? "/tmp/yk-rng";
const ARMS = ["off", "on"]; // YAKCC_MACHINE_CHECK, on main (#2597)
const rows = (f) =>
  existsSync(f)
    ? readFileSync(f, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const runA = rows(`${B}/results/cost-run-a/claude-haiku-5-5.jsonl`).filter(
  (r) => r.arm === "yakcc",
);
const done = new Set(rows(OUT).map((r) => r.repo));
const { makeLookupTool } = await import(join(DIST, "packages/mcp-registry/dist/tools/lookup.js"));
const repos = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["calcom/cal.diy", "excalidraw/excalidraw", "reactive-resume/reactive-resume"];
if (repos.length !== 1) {
  console.log("give exactly one repository");
  process.exit(2);
}
for (const repo of repos) {
  if (done.has(repo)) {
    console.log(`${repo}: done`);
    continue;
  }
  const calls = [];
  for (const r of runA.filter((r) => r.repo === repo))
    for (const [k, t] of (r.yakccTrace ?? []).entries())
      if (t.tool === "yakcc_lookup")
        calls.push({
          task: r.task,
          k,
          input: JSON.parse(t.input),
          recorded: String(t.answer ?? "").split("\n")[0],
        });
  const rk = repo.replace("/", "__");
  console.log(
    `=== ${repo}: ${calls.length} lookups; shave at 2c253abe ${new Date().toISOString().slice(11, 16)}`,
  );
  const sh = spawnSync("node", ["harness/run.mjs", "--shave-cache", "--repo", repo], {
    cwd: B,
    stdio: "inherit",
    timeout: 5400e3,
  });
  if (sh.status !== 0) {
    console.log(`SHAVE FAILED ${repo} ${sh.status}`);
    process.exit(4);
  }
  const cacheDir = readdirSync(WORK).find((f) => f.startsWith(`${rk}.shaved-`));
  const proj = mkdtempSync(join(WORK, `${rk}-mca-`));
  mkdirSync(join(proj, ".yakcc"));
  symlinkSync(join(WORK, cacheDir, "registry.sqlite"), join(proj, ".yakcc", "registry.sqlite"));
  const env = {
    ...process.env,
    YAKCC_COMMONS_URL: "http://127.0.0.1:9",
    YAKCC_TELEMETRY_DIR: join(proj, "tel"),
    YAKCC_REGISTRY_PATH: join(proj, ".yakcc", "registry.sqlite"),
  };
  Object.assign(process.env, env);
  process.chdir(proj);
  const out = [];
  const tools = {
    off: makeLookupTool(undefined, { ...env, YAKCC_MACHINE_CHECK: "off" }),
    on: makeLookupTool(undefined, env),
  };
  await tools.on.handler(calls[0].input, {}).catch(() => {}); // warm-up: model and index load
  for (const [ci, c] of calls.entries()) {
    for (const arm of ci % 2 === 0 ? ARMS : [...ARMS].reverse()) {
      const tool = tools[arm];
      if (arm === "off") process.env.YAKCC_MACHINE_CHECK = "off";
      else Reflect.deleteProperty(process.env, "YAKCC_MACHINE_CHECK");
      const t0 = Date.now();
      let text = "";
      try {
        const r = await tool.handler(c.input, {});
        text = String(r[0]?.text ?? "");
      } catch (e) {
        text = `ERROR ${e.message}`;
      }
      const head = text.split("\n")[0];
      const row = {
        repo,
        task: c.task,
        k: c.k,
        arm,
        n: (c.input.examples ?? []).length,
        kind: /^Decision — (\w+)/.exec(head)?.[1] ?? "?",
        reuse: /^Decision — reuse (\S+?):/.exec(head)?.[1] ?? null,
        notRun: (text.match(/not run \(time budget\)/g) ?? []).length,
        unreadForTime: /^Decision — unread/.test(head) && /not run \(time budget\)/.test(text),
        ms: Date.now() - t0,
        ids: [...text.matchAll(/^\s*id: (\S+)/gm)].map((m) => m[1]).slice(0, 8),
        head: head.slice(0, 240),
        machine: /depend on the machine's (time zone|locale)/.exec(text)?.[1] ?? null,
        reads: /its code reads ([^.;]*)/.exec(text)?.[1] ?? null,
        recorded: c.recorded.slice(0, 240),
      };
      out.push(row);
      console.log(JSON.stringify(row).slice(0, 300));
    }
  }
  for (const row of out) appendFileSync(OUT, `${JSON.stringify(row)}\n`);
  process.chdir(S);
  rmSync(proj, { recursive: true, force: true });
  rmSync(join(WORK, cacheDir), { recursive: true, force: true });
  rmSync(join(WORK, `${rk}.store`), { recursive: true, force: true });
}
console.log("PFRDONE");
process.exit(0);
