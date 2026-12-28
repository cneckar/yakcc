// The lookup render tests' fixture (#2347): real pinned roots, card text verbatim and the bundle a fetch writes.
// Usage: YAKCC_REGISTRY_PATH=<registry.sqlite> node scripts/dump-pinned-roots.mjs dist test/fixtures/pinned-roots.json <id>...
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const [dist, out, ...ids] = process.argv.slice(2);
const m = await import(join(dist, "tools", "modules.js"));
const { loadFunction } = await import(join(dist, "behavior.js"));
const http = {};
const index = await m.defaultModuleDeps.loadIndex(http);
const roots = [];
for (const id of ids) {
  const entry = index.entries.find((e) => e.id === id);
  if (!entry) throw new Error(`not in the index: ${id}`);
  const bundle = await m.defaultModuleDeps.loadBundle(entry, http, "js");
  if (!bundle) throw new Error(`no bundle: ${id}`);
  loadFunction(bundle, entry.name); // it must load as the lookup loads a closure
  roots.push({
    id,
    pkg: entry.pkg,
    sourceFile: entry.sourceFile,
    name: entry.name,
    text: entry.text,
    source: bundle,
  });
}
const about =
  "Three roots as the starter pack ships them (yakcc init, 12-28): card text verbatim and the bundle a fetch writes. Made by scripts/dump-pinned-roots.mjs; the lookup render tests run on these (#2347, the steward 06:45 UTC 12-28).";
writeFileSync(out, `${JSON.stringify({ about, roots }, null, 2)}\n`);
console.log(
  roots
    .map((r) => `${r.id}: card ${r.text.split("\n").length} lines, bundle ${r.source.length} chars`)
    .join("\n"),
);
