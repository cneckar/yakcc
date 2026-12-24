// #2346 steward 14:45 ruling 1, the exact part: for each of cost run A's 94 tasks, the cards the prompt
// hook showed, recomputed on the repository's registry at cost run A's build (2c253abe, /tmp/yk-c2).
// A B3 v2 session gets one prompt, so the hook ran once, on requestText(request). Writes
// $S/bcards/cards.jsonl: {task, repo, shown:[ids], context}. Resumable; one repository's shave on disk at a time.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, appendFileSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
const S = "/tmp/claude-0/-home-user/3a5a76a8-1859-5a72-9006-2b8f5102a046/scratchpad";
const C2 = "/tmp/yk-c2", B = `${C2}/bench/B3v2`, WORK = "/tmp/b3v2-run", OUT = `${S}/bcards/cards.jsonl`;
const cli = `${C2}/packages/cli/dist/bin.js`;
const { requestText } = await import(`${B}/harness/session.mjs`);
const rows = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sample = JSON.parse(readFileSync(`${B}/cost/sample.json`, "utf8")).tasks;
const requests = new Map(rows(`${B}/step2/requests.jsonl`).map((r) => [`${r.repo}#${r.number}`, r]));
const done = new Set(rows(OUT).map((r) => r.task));
const only = process.argv[2];
for (const repo of [...new Set(sample.map((t) => t.split("#")[0]))]) {
  if (only && repo !== only) continue;
  const tasks = sample.filter((t) => t.startsWith(`${repo}#`) && !done.has(t));
  if (tasks.length === 0) { console.log(`${repo}: done`); continue; }
  const rk = repo.replace("/", "__");
  console.log(`=== ${repo} shave at 2c253abe ${new Date().toISOString().slice(11, 16)}`);
  const sh = spawnSync("node", ["harness/run.mjs", "--shave-cache", "--repo", repo], { cwd: B, stdio: "inherit", timeout: 5400e3 });
  if (sh.status !== 0) { console.log(`SHAVE FAILED ${repo} ${sh.status}`); process.exit(4); }
  const cacheDir = readdirSync(WORK).find((f) => f.startsWith(`${rk}.shaved-`));
  const registry = join(WORK, cacheDir, "registry.sqlite");
  const meta = JSON.parse(readFileSync(join(WORK, cacheDir, "shave.json"), "utf8"));
  const proj = mkdtempSync(join(WORK, `${rk}-cards-`));
  mkdirSync(join(proj, ".yakcc"));
  symlinkSync(registry, join(proj, ".yakcc", "registry.sqlite"));
  const env = { ...process.env, YAKCC_COMMONS_URL: "http://127.0.0.1:9", YAKCC_TELEMETRY_DIR: join(proj, "tel"), YAKCC_REGISTRY_PATH: join(proj, ".yakcc", "registry.sqlite") };
  const b = spawnSync("node", [cli, "hook-prompt", "--build"], { cwd: proj, env, encoding: "utf8", timeout: 3600e3 });
  console.log(`index: exit ${b.status} ${(b.stdout || "").trim()} ${(b.stderr || "").trim().slice(0, 300)}`);
  for (const t of tasks) {
    const prompt = requestText(requests.get(t));
    const r = spawnSync("node", [cli, "hook-prompt"], { cwd: proj, env, input: JSON.stringify({ prompt, session_id: "replay" }), encoding: "utf8", timeout: 120e3 });
    let context = "";
    try { context = JSON.parse(r.stdout).hookSpecificOutput.additionalContext; } catch {}
    const shown = [...context.matchAll(/yakcc_get_module\(\{ id: \\?"([^"\\]+)\\?"/g)].map((m) => m[1]);
    appendFileSync(OUT, `${JSON.stringify({ task: t, repo, shave: meta.parent, shown, context })}\n`);
    console.log(`${t}: ${shown.length} cards`);
  }
  rmSync(proj, { recursive: true, force: true });
  rmSync(join(WORK, cacheDir), { recursive: true, force: true });
  rmSync(join(WORK, `${rk}.store`), { recursive: true, force: true });
}
console.log("CARDSDONE");
