// SPDX-License-Identifier: Apache-2.0
// Set 4's `none-passes` replay (steward 20:45 UTC 12-28 on #2347). For each fit-task session whose last
// lookup ended `none` with the reason `none-passes`: every lookup's recorded input is replayed through the
// lookup as built (is the task's module among the candidates, and at what rank?), and the task's module is
// run on the session's own examples and postconditions (which check fails?). Diagnosis of a read set:
// whatever it suggests is judged on set 5. No model calls.
//   YAKCC_REGISTRY_PATH=bench/B28-held-out-4/.cache/registry.sqlite \
//     node bench/B28-held-out-4/diagnosis/replay-none.mjs results/held-out-4.built.jsonl <out.jsonl>
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(bench, "..", "..");
process.env.YAKCC_AIRGAP = "1";
process.env.YAKCC_REGISTRY_PATH ??= join(bench, ".cache/registry.sqlite");
const imp = (p) => import(pathToFileURL(join(repo, p)).href);
const { makeLookupTool } = await imp("packages/mcp-registry/dist/tools/lookup.js");
const M = await imp("packages/mcp-registry/dist/tools/modules.js");
const { asPostcondition } = await imp("packages/mcp-registry/dist/behavior.js");
const { tasks } = await imp("bench/B28-held-out-4/tasks.mjs");
const byId = new Map(tasks.map((t) => [t.id, t]));
const tool = makeLookupTool();
const index = await M.defaultModuleDeps.loadIndex(undefined);
const entries = new Map(index.entries.map((e) => [e.id, e]));
const rows = readFileSync(resolve(bench, process.argv[2]), "utf8")
  .split("\n")
  .filter(Boolean)
  .map(JSON.parse);
const lastSearch = (r) =>
  (r.funnel ?? [])
    .flatMap((b) => b.events ?? [])
    .filter((e) => e.kind === "search")
    .at(-1);
const sel = rows.filter(
  (r) =>
    byId.get(r.task)?.class === "fit" &&
    lastSearch(r)?.decision === "none" &&
    lastSearch(r)?.why === "none-passes",
);
const out = [];
for (const r of sel) {
  const t = byId.get(r.task);
  const target = t.lib.id;
  const input = r.lookups.at(-1).input;
  const recalledIn = [];
  let lastIds = [];
  let lastDecision;
  for (const [i, l] of r.lookups.entries()) {
    const text = (await tool.handler(l.input, undefined)).map((c) => c.text ?? "").join("\n");
    const ids = [...text.matchAll(/^\s*id: (\S+)/gm)].map((m) => m[1]);
    if (ids.includes(target)) recalledIn.push(i);
    if (i === r.lookups.length - 1) {
      lastIds = ids;
      lastDecision = /Decision\s*[—-]\s*(\S+?):/.exec(text)?.[1];
    }
  }
  const loaded = await M.defaultModuleDeps.loadRunnable(entries.get(target), undefined);
  const examples = input.examples ?? [];
  const posts = (input.postconditions ?? [])
    .map((p) => asPostcondition(p))
    .filter((p) => typeof p === "string");
  const run = M.runWithAdapters(loaded, examples, posts);
  const detail = [];
  for (const f of run.failed ?? []) {
    const m = /^(?:postconditions\[(\d+)\] on )?examples\[(\d+)\]$/.exec(f);
    const ex = examples[Number(m[2])];
    const shapeOk =
      Array.isArray(ex.args) && ex.args.length === 1 && typeof ex.args[0] === "string";
    detail.push({
      check: f,
      args: ex.args,
      expected: ex.returns,
      kind: m[1] !== undefined ? "postcondition" : !shapeOk ? "args shape" : "expected value",
    });
  }
  const recalled = recalledIn.length > 0;
  const cause = !recalled
    ? "not recalled"
    : detail.length === 0
      ? "target passes every check on replay"
      : detail.some((d) => d.kind === "expected value")
        ? "expected value wrong"
        : detail.some((d) => d.kind === "args shape")
          ? "args shaped differently"
          : "postcondition fails";
  out.push({
    task: r.task,
    seed: r.seed,
    lookups: r.lookups.length,
    recalledInLookup: recalledIn,
    replayDecision: lastDecision,
    targetRank: lastIds.indexOf(target) + 1 || null,
    targetChecks: `${run.passed}/${run.total}`,
    failed: detail,
    cause,
  });
  console.log(
    r.task,
    r.seed,
    cause,
    `${run.passed}/${run.total}`,
    JSON.stringify(detail).slice(0, 220),
  );
}
writeFileSync(process.argv[3], `${out.map((o) => JSON.stringify(o)).join("\n")}\n`);
const count = {};
for (const o of out) {
  count[o.task] ??= {};
  count[o.task][o.cause] = (count[o.task][o.cause] ?? 0) + 1;
}
console.log(sel.length, JSON.stringify(count, null, 1));
