// SPDX-License-Identifier: Apache-2.0
// B22 need-fit, stages 0 and 1 (#2008). No model is called.
//   stage 0  supply: every root of the bench registry, exported or not, is run on the narrow
//            need's oracle spec and then on its held-out cases. The least closure that passes both
//            as it is (no adapter) is the floor; the family's broad module is the ceiling.
//   stage 1  discovery: yakcc_find_modules({ spec }) as shipped. fit = decided closure ÷ floor.
//   node harness/run.mjs [--out results/<file>.json] [--tasks a,b]
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tasks as allTasks } from "../tasks.mjs";

const here = fileURLToPath(new URL("..", import.meta.url));
const cache = process.env.B22_CACHE ?? join(here, "../B18-claude-code-session/.cache");
const dir = mkdtempSync(join(tmpdir(), "b22-"));
for (const f of ["registry.sqlite", "module-index.cache.json"])
  copyFileSync(join(cache, f), join(dir, f));
process.env.YAKCC_REGISTRY_PATH = join(dir, "registry.sqlite");

const arg = (n) =>
  process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : null;
const only = arg("tasks")?.split(",");
const tasks = allTasks.filter((t) => !only || only.includes(t.id));

const reg = "../../../packages/mcp-registry/dist";
const m = await import(`${reg}/tools/modules.js`);
const { moduleSource } = await import("../../../packages/discovery-search/dist/modules.js");
const http = { get: async () => ({ roots: [] }) };

// Every root as an index entry, exported or not; nothing is embedded (stage 0 does not search).
const roots = await m.localRoots();
const index = await m.indexFromRoots(
  roots.map((r) => ({ ...r, exported: true })),
  async () => ({ vector: new Float32Array(1), model: "none" }),
);
const exported = new Set(roots.filter((r) => r.exported).map((r) => `${r.pkg}/${r.id}`));
const size = new Map(roots.map((r) => [`${r.pkg}/${r.id}`, r.closureChars]));
console.error(`${roots.length} roots, ${exported.size} exported`);

/** A root loaded once, as the find tool loads it: the stored module, else its closure's source. */
const loaded = new Map();
async function load(e) {
  if (loaded.has(e.id)) return loaded.get(e.id);
  let l = null;
  try {
    l = (await m.defaultModuleDeps.loadRunnable?.(e, http).catch(() => null)) ?? null;
    if (l === null) {
      const src = (moduleSource(index, e.id) ?? []).map((p) => p.source).join("\n");
      if ((await m.undefinedNames(src).catch(() => ["?"])).length === 0) {
        const { loadFunction } = await import(`${reg}/behavior.js`);
        l = loadFunction(src, e.name);
      }
    }
  } catch {
    l = null;
  }
  loaded.set(e.id, l);
  return l;
}
const passes = (l, examples, posts) => {
  try {
    const r = m.runWithAdapters(l, examples, posts ?? []);
    return r.executable && r.passed === r.total ? (r.adapter ? "adapter" : "plain") : null;
  } catch {
    return null;
  }
};

const find = m.makeFindModulesTool();
const ask = async (a) => JSON.parse((await find.handler(a, http))[0].text);
const ceilingOf = (c) => {
  const hits = index.entries.filter(
    (e) => exported.has(e.id) && e.pkg.startsWith(c.pkg) && e.name === c.name,
  );
  hits.sort((a, b) => (size.get(b.id) ?? 0) - (size.get(a.id) ?? 0));
  return hits[0]?.id ?? null;
};

const rows = [];
for (const t of tasks) {
  const started = Date.now();
  const pass = [];
  let runnable = 0;
  for (const e of index.entries) {
    const l = await load(e);
    if (l === null) continue;
    runnable++;
    const a = passes(l, t.spec.examples, t.spec.postconditions);
    if (a === null) continue;
    const b = passes(l, t.heldOut, t.heldOutPost);
    if (b === null) continue;
    pass.push({
      id: e.id,
      chars: size.get(e.id),
      exported: exported.has(e.id),
      adapter: a === "adapter" || b === "adapter",
    });
  }
  pass.sort((x, y) => x.chars - y.chars);
  const plain = pass.filter((p) => !p.adapter);
  const floor = plain[0] ?? null;
  const floorExported = plain.find((p) => p.exported) ?? null;
  const ceilingId = ceilingOf(t.ceiling);
  const ceiling = ceilingId ? size.get(ceilingId) : null;

  const r = await ask({ spec: t.spec });
  const decided = r.id ?? null;
  const decidedChars = decided ? size.get(decided) : null;
  const decidedOk = decided ? pass.some((p) => p.id === decided) : false;
  const row = {
    task: t.id,
    runnable,
    passing: pass.length,
    floor,
    floorExported,
    ceiling: { id: ceilingId, chars: ceiling },
    supply: floor && ceiling ? +(floor.chars / ceiling).toFixed(3) : null,
    stage1: {
      decision: r.decision ?? r.error,
      id: decided,
      chars: decidedChars,
      doesJob: decidedOk,
      why: r.why ?? r.message,
      fit: decided && floor ? +(decidedChars / floor.chars).toFixed(2) : null,
      fitExported:
        decided && floorExported ? +(decidedChars / floorExported.chars).toFixed(2) : null,
      shown: (r.candidates ?? []).map((c) => c.id),
      floorShown: floor ? (r.candidates ?? []).some((c) => c.id === floor.id) : false,
      equivalent: r.equivalent,
    },
    passingList: pass.slice(0, 12),
    seconds: Math.round((Date.now() - started) / 1000),
  };
  rows.push(row);
  console.error(
    `${t.id}: ${pass.length} pass; floor ${floor?.id ?? "-"} (${floor?.chars ?? "-"}); ceiling ${ceiling}; stage 1 ${row.stage1.decision} ${decided ?? ""} fit ${row.stage1.fit}`,
  );
}
const outFile = arg("out");
const report = { roots: roots.length, exported: exported.size, rows };
if (outFile) writeFileSync(join(here, outFile), `${JSON.stringify(report, null, 2)}\n`);
else console.log(JSON.stringify(report, null, 2));
