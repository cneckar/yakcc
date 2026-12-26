// Set 3 direct-call check: per build, job rate over the 4 tasks x 10 seeds, a job counted only for a
// fetch whose answer handed a module over (read from the session's transcript, as B18's fetchWrote).
//   YAKCC_REGISTRY_PATH=<build registry> node score.mjs <checkout> <rows.jsonl>
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [checkout, file] = process.argv.slice(2);
process.argv.length = 2; // job.mjs runs its own CLI when argv[2] is set
const { tasks } = await import(pathToFileURL(join(checkout, "bench/B27-held-out-3/tasks.mjs")).href);
const { doesJob } = await import(pathToFileURL(join(checkout, "bench/B25-held-out-lift/harness/job.mjs")).href);
const byId = new Map(tasks.map((t) => [t.id, t]));
const projects = join(process.env.HOME, ".claude/projects");
const dirs = readdirSync(projects).map((d) => join(projects, d));
const wrote = (res) => {
  if (!res || res.is_error === true) return false;
  const t = Array.isArray(res.content) ? res.content.map((c) => c.text ?? "").join("\n") : String(res.content ?? "");
  return !/timed out after/.test(t) && !/^\s*\{\s*"error"\s*:/.test(t) && !/"ready"\s*:\s*false/.test(t);
};
const rows = readFileSync(file, "utf8").split("\n").filter(Boolean).map(JSON.parse);
const per = {};
for (const r of rows) {
  const t = byId.get(r.task);
  const p = (per[r.task] ??= { runs: 0, job: 0, attempted: 0, wrote: 0, refused: 0, timeout: 0, pass: 0, dollars: 0 });
  p.runs++; p.pass += r.pass ? 1 : 0; p.dollars += r.dollars ?? 0;
  const tr = dirs.map((d) => join(d, `${r.sessionId}.jsonl`)).find(existsSync);
  const ok = [];
  if (tr) {
    const E = readFileSync(tr, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const calls = new Map(); const res = new Map();
    for (const e of E) for (const c of e.message?.content ?? []) {
      if (e.type === "assistant" && c.type === "tool_use" && /get_module|compile|reference/.test(c.name)) calls.set(c.id, String(c.input?.id ?? c.input?.atom_id ?? ""));
      if (e.type === "user" && c.type === "tool_result") res.set(c.tool_use_id, c);
    }
    if (calls.size) p.attempted++;
    let to = 0, rf = 0;
    for (const [cid, id] of calls) { const x = res.get(cid); if (wrote(x)) ok.push(id); else { const s = JSON.stringify(x ?? ""); if (/timed out/.test(s)) to++; else rf++; } }
    if (ok.length) p.wrote++; if (to) p.timeout++; if (rf) p.refused++;
  }
  let job = false;
  for (const id of ok) if ((await doesJob(t, id)).pass) job = true;
  if (job) p.job++;
}
const tot = Object.values(per).reduce((a, p) => { for (const k of Object.keys(p)) a[k] = (a[k] ?? 0) + p[k]; return a; }, {});
console.log(JSON.stringify({ per, total: tot, jobRate: tot.job / tot.runs }, null, 1));
