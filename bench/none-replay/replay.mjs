// SPDX-License-Identifier: Apache-2.0
// The standing none-task replay (#2347, the steward 01:45 UTC 12-28). Every none task of every held-out
// set (B25–B28), looked up against a registry (a new pin's fresh-install registry), with the task's first
// four cases as examples and again with all of them. A none task has no module that does its job in the
// pack it was written against; a larger pack can hold one, or one that only looks like it. So every
// `reuse` is listed and judged: the decided module, called directly, on all of the task's cases.
// Two wrong reuses were found this way on 12-28 (edit-distance: an OSA distance; iban-valid: isString).
//   YAKCC_REGISTRY_PATH=<registry.sqlite> node bench/none-replay/replay.mjs [out.json]
// Unhurried (a two-minute budget), so a decision does not depend on which candidates the budget let run.
// Exit 1 when a decided module fails its task's cases (a wrong reuse) and is not one already ruled on
// (KNOWN, each with its ruling); 0 otherwise. Known ones are still listed, as known.
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
if (!process.env.YAKCC_REGISTRY_PATH) {
  console.error("set YAKCC_REGISTRY_PATH to the registry to replay against");
  process.exit(2);
}
process.env.YAKCC_AIRGAP = "1";
const reg = join(repo, "packages", "mcp-registry", "dist", "tools");
const { makeLookupTool } = await import(pathToFileURL(join(reg, "lookup.js")).href);
const { defaultModuleDeps } = await import(pathToFileURL(join(reg, "modules.js")).href);
const { scoreSolution } = await import(
  pathToFileURL(join(repo, "bench", "B14-module-reuse", "harness", "lib.mjs")).href
);
export const SETS = ["B25-held-out-lift", "B26-held-out-2", "B27-held-out-3", "B28-held-out-4"];
/** Wrong reuses already ruled on: listed every run, but they do not fail it. */
export const KNOWN = [
  {
    task: "edit-distance",
    id: "@magikmaker/email-validator@0.1.0/dist/index.cjs#editDistance",
    ruled:
      "the steward 01:15 and 01:45 UTC 12-28 (#2347): the reuse answer carries evidence, not a guard; the module stays in what the lookup runs",
  },
];
const GLOBALS = ["URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"];
const tool = makeLookupTool(undefined, { YAKCC_LOOKUP_BUDGET_MS: "120000" });
const index = await defaultModuleDeps.loadIndex(undefined);
const entries = new Map(index.entries.map((e) => [e.id, e]));

/** The need a session would write: the spec's first sentence, without "Write `f` that". */
export const needOf = (spec) => spec.replace(/^Write `[^`]*` that /, "").split(/\.\s/)[0];

async function judge(task, id) {
  const e = entries.get(id);
  if (!e) return { pass: false, error: "not in the index" };
  const bundle = await defaultModuleDeps.loadBundle(e, undefined, "ts").catch(() => null);
  if (bundle === null) return { pass: false, error: "no bundle" };
  const s = scoreSolution(
    task,
    `${bundle}\nexport function solve(...a: any[]) { return (${e.name} as any)(...a); }\n`,
    null,
    { globals: GLOBALS },
  );
  return {
    pass: s.pass === true,
    ...(s.pass ? {} : { error: String(s.error ?? "").slice(0, 200) }),
  };
}

const rows = [];
for (const set of SETS) {
  const { tasks } = await import(pathToFileURL(join(repo, "bench", set, "tasks.mjs")).href);
  for (const t of tasks.filter((x) => x.class === "none")) {
    for (const [which, examples] of [
      ["first four", t.cases.slice(0, 4)],
      ["all", t.cases],
    ]) {
      const out = (await tool.handler({ need: needOf(t.spec), examples }, undefined))[0];
      const f = out.funnel ?? {};
      const row = { set, task: t.id, examples: which, decision: f.decision ?? "error" };
      if (f.decision === "reuse") Object.assign(row, { id: f.id, ...(await judge(t, f.id)) });
      rows.push(row);
      console.log(
        `${set} ${t.id} (${which}): ${row.decision}${row.id ? ` ${row.id}: ${row.pass ? "does the job" : `WRONG (${row.error})${KNOWN.some((k) => k.task === t.id && k.id === row.id) ? " [known]" : ""}`}` : ""}`,
      );
    }
  }
}
const known = (r) => KNOWN.some((k) => k.task === r.task && k.id === r.id);
for (const r of rows) if (r.decision === "reuse" && !r.pass && known(r)) r.known = true;
const wrong = rows.filter((r) => r.decision === "reuse" && !r.pass && !r.known);
const summary = {
  registry: process.env.YAKCC_REGISTRY_PATH.split("/").slice(-3).join("/"),
  lookups: rows.length,
  reuse: rows.filter((r) => r.decision === "reuse").length,
  wrong: wrong.length,
  known: rows.filter((r) => r.known).length,
  rows,
};
if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify(summary, null, 2)}\n`);
console.log(
  `${summary.lookups} lookups, ${summary.reuse} reuse, ${summary.wrong} wrong, ${summary.known} wrong and already ruled on`,
);
process.exit(wrong.length > 0 ? 1 : 0);
