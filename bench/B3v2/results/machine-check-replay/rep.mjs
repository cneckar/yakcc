// #2346 (steward 12-24 19:40): the machine-dependence check, replayed on the lookups B18 and B16
// recorded. Each distinct yakcc_lookup input (B18 rows' `lookups` in nr*/abc2*; B16 session
// transcripts in ~/.claude/projects/-tmp-b16g-*) runs against B18's registry with
// YAKCC_MACHINE_CHECK=off and on, alternately, unhurried (decisions compared without the time
// budget's cut). Writes replay.jsonl. Usage: node mdreplay.mjs <dist root of mcp-registry>
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dist = process.argv[2];
const IDX = process.argv[3].split(",").map(Number);
const REPS = Number(process.argv[4] ?? 1);
const OUT = new URL("./rep.jsonl", import.meta.url).pathname;
const b18 = "/tmp/yk-rng/bench/B18-claude-code-session";
const inputs = new Map();
const add = (src, input) => {
  const k = JSON.stringify(input);
  if (!inputs.has(k)) inputs.set(k, { src, input });
};
for (const f of readdirSync(`${b18}/results`).filter((f) =>
  /^claude-haiku-5-5\.(nr|abc2)[a-z-]+\.jsonl$/.test(f),
))
  for (const l of readFileSync(`${b18}/results/${f}`, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(l);
    for (const lk of r.lookups ?? [])
      if (lk && typeof lk === "object" && lk.input) add(`B18:${r.task}`, lk.input);
  }
const P = "/root/.claude/projects";
const since = Date.parse("2026-12-24T00:00:00Z");
for (const d of readdirSync(P).filter((d) => d.startsWith("-tmp-b16g-"))) {
  for (const f of readdirSync(join(P, d)).filter((f) => f.endsWith(".jsonl"))) {
    const fp = join(P, d, f);
    if (statSync(fp).mtimeMs < since || statSync(fp).mtimeMs > Date.parse("2026-12-24T19:39:00Z"))
      continue;
    for (const line of readFileSync(fp, "utf8").split("\n")) {
      if (!line.includes("yakcc_lookup")) continue;
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      for (const c of j.message?.content ?? [])
        if (c.type === "tool_use" && /yakcc_lookup$/.test(c.name))
          add(`B16:${d.replace(/^-tmp-b16g-/, "").replace(/-[A-Za-z0-9]{6}$/, "")}`, c.input);
    }
  }
}
console.log(`inputs: ${inputs.size}`);
const proj = mkdtempSync(join(tmpdir(), "mdr-"));
mkdirSync(join(proj, ".yakcc"));
copyFileSync(`${b18}/.cache/registry.sqlite`, join(proj, ".yakcc", "registry.sqlite"));
if (existsSync(`${b18}/.cache/module-index.cache.json`))
  copyFileSync(
    `${b18}/.cache/module-index.cache.json`,
    join(proj, ".yakcc", "module-index.cache.json"),
  );
process.chdir(proj);
const { makeLookupTool } = await import(join(dist, "tools/lookup.js"));
// The sessions' own budget (3.5 s): unhurried, 1161 inputs would take 19 h.
const env = {
  ...process.env,
  YAKCC_COMMONS_URL: "http://127.0.0.1:9",
  ...(process.argv[5] ? { YAKCC_LOOKUP_BUDGET_MS: process.argv[5] } : {}),
};
const tools = {
  off: makeLookupTool(undefined, { ...env, YAKCC_MACHINE_CHECK: "off" }),
  on: makeLookupTool(undefined, env),
};
const all = [...inputs.values()];
// Warm-up, unrecorded: the first call loads the model and the index.
await tools.on.handler(all[0].input, {}).catch(() => {});
let i = -1;
for (const { src, input } of all) {
  i++;
  if (!IDX.includes(i)) continue;
  for (let rep = 0; rep < REPS; rep++) {
    for (const sw of i % 2 === 0 ? ["off", "on"] : ["on", "off"]) {
      // decideByExamples and runInZones read the switch from process.env.
      if (sw === "off") process.env.YAKCC_MACHINE_CHECK = "off";
      else Reflect.deleteProperty(process.env, "YAKCC_MACHINE_CHECK");
      const t0 = Date.now();
      let text = "";
      try {
        text = String((await tools[sw].handler(input, {}))[0]?.text ?? "");
      } catch (e) {
        text = `ERROR ${e.message}`;
      }
      const head = text.split("\n")[0];
      appendFileSync(
        OUT,
        `${JSON.stringify({ i, src, sw, n: (input.examples ?? []).length, kind: /^Decision — (\w+)/.exec(head)?.[1] ?? "?", reuse: /^Decision — reuse (\S+?):/.exec(head)?.[1] ?? null, ms: Date.now() - t0, head: head.slice(0, 300), rep, budget: process.argv[5] ?? "3500", caveat: /Caveat: ([^\n]*)/.exec(text)?.[1]?.slice(0, 200) ?? null, machine: /depend on the machine's (time zone|locale)/.exec(text)?.[1] ?? null, reads: /its code reads ([^.;]*)/.exec(text)?.[1] ?? null })}\n`,
      );
    }
  }
}
console.log("MDRDONE");
process.exit(0);
