// The static mark with reach from the root and named locales (#2346, steward 22:15 12-24).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { machineReads, reachedSource } = await import(
  process.argv[3] ??
    new URL("../../../packages/mcp-registry/dist/tools/modules.js", import.meta.url).href
);
const roots = JSON.parse(readFileSync(new URL("../admitted.json", import.meta.url), "utf8")).roots;
const out = [];
for (const r of roots) {
  const dir = join(process.argv[2], r.root.replace(/[^\w.-]+/g, "_"));
  const src = readdirSync(dir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n")
    .replace(/^\s*\/\/.*$/gm, "");
  const name = r.root.split("#")[1];
  out.push({
    root: r.root,
    whole: machineReads(src),
    reached: machineReads(await reachedSource(src, name)),
  });
}
writeFileSync(new URL("static2.json", import.meta.url), JSON.stringify(out, null, 1));
for (const o of out.filter((o) => o.whole.length || o.reached.length))
  console.log(
    o.root,
    "| whole file:",
    o.whole.join(", ") || "-",
    "| reached:",
    o.reached.join(", ") || "-",
  );
