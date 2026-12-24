import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const b18 = "/tmp/yk-rng/bench/B18-claude-code-session";
const inputs = new Map();
const add = (s, i) => {
  const k = JSON.stringify(i);
  if (!inputs.has(k)) inputs.set(k, i);
};
for (const f of readdirSync(`${b18}/results`).filter((f) =>
  /^claude-haiku-5-5\.(nr|abc2)[a-z-]+\.jsonl$/.test(f),
))
  for (const l of readFileSync(`${b18}/results/${f}`, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(l);
    for (const lk of r.lookups ?? [])
      if (lk && typeof lk === "object" && lk.input) add(r.task, lk.input);
  }
const input = [...inputs.values()][176];
console.log(JSON.stringify(input).slice(0, 400));
const proj = mkdtempSync(join(tmpdir(), "mdr1-"));
mkdirSync(join(proj, ".yakcc"));
copyFileSync(`${b18}/.cache/registry.sqlite`, join(proj, ".yakcc/registry.sqlite"));
copyFileSync(`${b18}/.cache/module-index.cache.json`, join(proj, ".yakcc/module-index.cache.json"));
process.chdir(proj);
const { makeLookupTool } = await import("/tmp/yk-sr/packages/mcp-registry/dist/tools/lookup.js");
const env = {
  ...process.env,
  YAKCC_COMMONS_URL: "http://127.0.0.1:9",
  YAKCC_LOOKUP_BUDGET_MS: "120000",
};
for (const sw of ["off", "on", "off", "on"]) {
  if (sw === "off") process.env.YAKCC_MACHINE_CHECK = "off";
  else Reflect.deleteProperty(process.env, "YAKCC_MACHINE_CHECK");
  const t = await makeLookupTool(
    undefined,
    sw === "off" ? { ...env, YAKCC_MACHINE_CHECK: "off" } : env,
  ).handler(input, {});
  console.log("==", sw, "\n", String(t[0].text).slice(0, 1500));
}
process.exit(0);
