// One session's row: decisions, fetches, kept-at-end by a full-tree check and by the hook's verdicts.
const { readFileSync, existsSync, readdirSync, statSync } = require("node:fs");
const { join } = require("node:path");
const [jsonl, srcDir, arm, q, i, secs, funnelFile] = process.argv.slice(2);
const parse = (t) => t.trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const lines = existsSync(jsonl) ? parse(readFileSync(jsonl, "utf8")) : [];
const uses = new Map(), results = new Map();
let cost = null, turns = null;
for (const e of lines) {
  if (e.type === "assistant") for (const c of e.message.content || []) if (c.type === "tool_use") uses.set(c.id, c);
  if (e.type === "user") for (const c of e.message.content || []) if (c.type === "tool_result")
    results.set(c.tool_use_id, Array.isArray(c.content) ? c.content.map((x) => x.text || "").join(" ") : String(c.content));
  if (e.type === "result") { cost = e.total_cost_usd; turns = e.num_turns; }
}
const decisions = [], fetched = [];
let held = 0;
for (const [id, u] of uses) {
  const r = results.get(id) ?? "";
  if (/reuse gate/i.test(r)) held++;
  if (/yakcc_lookup$/.test(u.name)) { const m = /Decision — (\w+)(?: ([^:\s]+))?/.exec(r); decisions.push(m ? (m[2] ? `${m[1]} ${m[2]}` : m[1]) : "?"); }
  if (/yakcc_get_module$/.test(u.name)) { let o = {}; try { o = JSON.parse(r); } catch {} if (o.wrote) fetched.push({ id: u.input.id, defines: o.defines ?? null, wrote: o.wrote, lines: o.lines ?? null }); }
}
const all = (d) => existsSync(d) ? readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? all(p) : [readFileSync(p, "utf8")]; }).join("\n") : "";
const tree = all(srcDir);
const kept = fetched.filter((f) => f.defines && new RegExp(`\\b(?:var|let|const|function)\\s+${f.defines.replace(/[$]/g, "\\$")}\\b`).test(tree));
let hook = null;
if (funnelFile && existsSync(funnelFile)) hook = parse(readFileSync(funnelFile, "utf8")).flatMap((env) => env.events ?? []).filter((e) => e.kind === "kept").map((e) => e.verdict);
console.log(JSON.stringify({ arm, q: Number(q), i: Number(i), secs: Number(secs), cost, turns, held, decisions,
  fetched: fetched.map((f) => `${f.id} -> ${f.wrote} (${f.lines})`), kept: kept.map((f) => f.id), hookKept: hook }));
