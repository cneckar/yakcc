// #2346 (steward 07:10 and 16:40, 12-24): pack-first's replay on calcom, excalidraw, reactive-resume.
// Each yakcc_lookup call cost run A's sessions made (from the rows' yakccTrace) is run again against the
// repository's registry, shaved at cost run A's build (2c253abe, /tmp/yk-c2), under `default` and
// `pack-first` on one build (/tmp/yk-rng). Bars: the share ending unread for lack of time falls; no true
// reuse is lost. ONE REPOSITORY PER PROCESS: modules.ts caches the module index per process. Writes $S/pfr/replay.jsonl. Resumable by repository.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, appendFileSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
const S = "/tmp/claude-0/-home-user/3a5a76a8-1859-5a72-9006-2b8f5102a046/scratchpad";
const C2 = "/tmp/yk-c2", B = `${C2}/bench/B3v2`, WORK = "/tmp/b3v2-run", OUT = `${S}/pfr/replay.jsonl`;
const DIST = process.env.DIST ?? "/tmp/yk-rng";
const ARMS = ["default", "pack-first"];
const rows = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const runA = rows(`${B}/results/cost-run-a/claude-haiku-5-5.jsonl`).filter((r) => r.arm === "yakcc");
const done = new Set(rows(OUT).map((r) => r.repo));
const { makeLookupTool } = await import(join(DIST, "packages/mcp-registry/dist/tools/lookup.js"));
const repos = process.argv.slice(2).length ? process.argv.slice(2) : ["calcom/cal.diy", "excalidraw/excalidraw", "reactive-resume/reactive-resume"];
if (repos.length !== 1) { console.log("give exactly one repository"); process.exit(2); }
for (const repo of repos) {
  if (done.has(repo)) { console.log(`${repo}: done`); continue; }
  const calls = [];
  for (const r of runA.filter((r) => r.repo === repo))
    for (const [k, t] of (r.yakccTrace ?? []).entries())
      if (t.tool === "yakcc_lookup") calls.push({ task: r.task, k, input: JSON.parse(t.input), recorded: String(t.answer ?? "").split("\n")[0] });
  const rk = repo.replace("/", "__");
  console.log(`=== ${repo}: ${calls.length} lookups; shave at 2c253abe ${new Date().toISOString().slice(11, 16)}`);
  const sh = spawnSync("node", ["harness/run.mjs", "--shave-cache", "--repo", repo], { cwd: B, stdio: "inherit", timeout: 5400e3 });
  if (sh.status !== 0) { console.log(`SHAVE FAILED ${repo} ${sh.status}`); process.exit(4); }
  const cacheDir = readdirSync(WORK).find((f) => f.startsWith(`${rk}.shaved-`));
  const proj = mkdtempSync(join(WORK, `${rk}-pfr-`));
  mkdirSync(join(proj, ".yakcc"));
  symlinkSync(join(WORK, cacheDir, "registry.sqlite"), join(proj, ".yakcc", "registry.sqlite"));
  const env = { ...process.env, YAKCC_COMMONS_URL: "http://127.0.0.1:9", YAKCC_TELEMETRY_DIR: join(proj, "tel"), YAKCC_REGISTRY_PATH: join(proj, ".yakcc", "registry.sqlite") };
  Object.assign(process.env, env);
  process.chdir(proj);
  const out = [];
  for (const arm of ARMS) {
    const tool = makeLookupTool(undefined, { ...env, YAKCC_ARM: arm });
    for (const c of calls) {
      const t0 = Date.now();
      let text = "";
      try { const r = await tool.handler(c.input, {}); text = String(r[0]?.text ?? ""); } catch (e) { text = `ERROR ${e.message}`; }
      const head = text.split("\n")[0];
      const row = { repo, task: c.task, k: c.k, arm, n: (c.input.examples ?? []).length, kind: /^Decision — (\w+)/.exec(head)?.[1] ?? "?",
        reuse: /^Decision — reuse (\S+?):/.exec(head)?.[1] ?? null, notRun: (text.match(/not run \(time budget\)/g) ?? []).length, unreadForTime: /^Decision — unread/.test(head) && /not run \(time budget\)/.test(text),
        ms: Date.now() - t0, ids: [...text.matchAll(/^\s*id: (\S+)/gm)].map((m) => m[1]).slice(0, 8), head: head.slice(0, 240), recorded: c.recorded.slice(0, 240) };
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
