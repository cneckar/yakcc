// Static mark over every starter-pack root's emitted closure (from the pinned seed).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { machineReads } = await import(
  new URL("../../../packages/mcp-registry/dist/tools/modules.js", import.meta.url).href
);
const admitted = JSON.parse(
  readFileSync(new URL("../admitted.json", import.meta.url), "utf8"),
).roots;
const out = [];
for (const r of admitted) {
  const dir = join(process.argv[2], r.root.replace(/[^\w.-]+/g, "_"));
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
  // The code, without the provenance header's comment lines.
  const src = files
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n")
    .replace(/^\s*\/\/.*$/gm, "");
  out.push({
    root: r.root,
    package: r.package,
    reads: machineReads(src),
    lines: src.split("\n").length,
  });
}
writeFileSync(new URL("static.json", import.meta.url), JSON.stringify(out, null, 1));
const marked = out.filter((o) => o.reads.length > 0);
console.log(`${marked.length} of ${out.length} roots read the machine`);
for (const m of marked) console.log(`${m.root}: ${m.reads.join(", ")}`);
