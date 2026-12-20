// B3 v2 none-class tasks: the prompt hook's top-candidate scores over the SEED roots only (the
// root catalog `yakcc init` copies from the bootstrap asset run 2 used, 3de5af…sqlite), read only.
// Run 2's registries also held each repository's own shave, now deleted: these are partial.
//   node b3v2-seed.mjs -> seed-index.json (scratch), b3v2-seed.jsonl
// FULL computation, once a repository's run 2 shave is rebuilt (its registry holds seed + shave):
//   node b3v2-seed.mjs --registry <work>/<owner>__<name>.shaved-<parent12>/registry.sqlite \
//     --repo <owner/name> --out b3v2-full-<name>.jsonl
// It uses the module-index.cache.json beside that registry when its key matches, else builds one
// into this directory (index-<name>.json). Registries are opened read-only.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dirname } from "node:path";
import { REPO, readCachedIndex, catalogKey, embed, hookScores, indexFromRoots, makeFindModulesTool, parseModuleIndex, readCatalog, readJsonl } from "./lib.mjs";

const out = new URL(".", import.meta.url).pathname;
const argv = process.argv.slice(2);
const arg = (k, d) => (argv.indexOf(`--${k}`) >= 0 ? argv[argv.indexOf(`--${k}`) + 1] : d);
const SEED = arg("registry", "/root/.cache/yakcc/seed/3de5af1c53a1f0c023c2afa8bd8e5057de6e63d6588546a006df6d34247cf0dd.sqlite");
const ONLY_REPO = arg("repo", null);
const OUT = arg("out", "b3v2-seed.jsonl");
const FULL = arg("registry") !== undefined;
const { requestText } = await import(join(REPO, "bench/B3v2/harness/session.mjs"));

const roots = readCatalog(SEED);
const model = (await embed("model")).model;
const key = catalogKey(roots, model);
const idxFile = join(out, FULL ? `index-${(ONLY_REPO ?? "x").split("/").pop()}.json` : "seed-index.json");
let index = FULL ? readCachedIndex(join(dirname(SEED), "module-index.cache.json"), key) : null;
if (index) console.error("using the prompt index cached beside the registry");
else if (existsSync(idxFile) && JSON.parse(readFileSync(idxFile, "utf8")).key === key)
  index = parseModuleIndex(JSON.parse(readFileSync(idxFile, "utf8")));
else {
  const t0 = Date.now();
  index = await indexFromRoots(roots, embed);
  writeFileSync(idxFile, JSON.stringify({ key, version: index.version, model: index.model, entries: index.entries, vectors: index.vectors.map((v) => Array.from(v)), sources: {} }));
  console.error(`built seed index: ${index.entries.length} entries in ${Math.round((Date.now() - t0) / 1000)}s`);
}
console.error(`seed catalog ${roots.length} roots (${roots.filter((r) => r.exported).length} exported), pkgs ${new Set(roots.map((r) => r.pkg)).size}`);
const tool = makeFindModulesTool({ loadIndex: async () => index, embed });
const bm25Cache = index.entries.map((e) => e.text);

const classes = readJsonl(join(REPO, "bench/B3v2/step3/classes.jsonl"));
const requests = readJsonl(join(REPO, "bench/B3v2/step2/requests.jsonl"));
const run2 = readJsonl(join(REPO, "bench/B3v2/results/run2/claude-haiku-5-5.jsonl"));
const k = (r) => `${r.repo}#${r.number}`;
const reqBy = new Map(requests.map((r) => [k(r), r]));
const lines = [];
for (const c of classes.filter((c) => c.class === "none" && (!ONLY_REPO || c.repo === ONLY_REPO))) {
  const req = reqBy.get(k(c));
  if (!req) {
    lines.push({ task: k(c), class: c.class, error: "no request text" });
    continue;
  }
  const y = run2.find((r) => r.arm === "yakcc" && r.task === k(c));
  const cards = (y?.funnel ?? []).flatMap((e) => e.events ?? []).filter((e) => e.kind === "prompt.cards");
  const s = await hookScores(index, requestText(req), { tool, bm25Cache });
  lines.push({
    task: k(c),
    repo: c.repo,
    class: c.class,
    inRun2Yakcc: y !== undefined,
    run2PromptCardsShown: cards.length ? cards.map((e) => e.shown) : null,
    run2Fetched: y ? (y.fetched ?? []).length > 0 : null,
    run2Shave: y?.shave ? { from: y.shave.from, parent: y.shave.parent, files: y.shave.files, stored: y.shave.stored, seconds: y.shave.seconds } : null,
    partial: FULL ? false : "seed roots only (repository shave deleted)",
    registry: SEED,
    ...Object.fromEntries(Object.entries(s).filter(([kk]) => kk !== "shown")),
  });
}
writeFileSync(join(out, OUT), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
console.error(`wrote ${lines.length} none-class rows; ${lines.filter((l) => l.inRun2Yakcc).length} with a run 2 yakcc session`);
