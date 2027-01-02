// SPDX-License-Identifier: Apache-2.0
// The lookup as built, on each of set 8's tasks before any session runs: the spec's first sentence as the
// need and the task's first four cases as examples. A none task must not answer reuse; any other decision on
// it, and the decision on a fit task, is recorded, not required. Nothing in the pack does a none task
// (check-tasks runs every admitted root on its cases), so this does not select tasks by the lookup's answers:
// a near variant answered `check` (its near module's outputs, with "your expected values may be the wrong
// ones") is the case set 4's third bar measures, kept as drawn (README). An answer with no decision (an
// error, such as the search model not cached) fails the check.
//   YAKCC_REGISTRY_PATH=<registry.sqlite> node bench/B39-held-out-8/harness/lookup-check.mjs <repo>
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(process.argv[2] ?? join(bench, "..", ".."));
process.env.YAKCC_AIRGAP = "1";
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
const { makeLookupTool } = await import(
  pathToFileURL(join(repo, "packages", "mcp-registry", "dist", "tools", "lookup.js")).href
);
const tool = makeLookupTool();
let bad = 0;
for (const t of tasks) {
  const need = t.spec
    .replace(/^Write `[^`]*` that /, "")
    .split(/\.\s/)[0]
    .trim();
  const examples = t.cases.slice(0, 4);
  const out = await tool.handler({ need, examples }, undefined);
  const text = out.map((c) => c.text ?? "").join("\n");
  // An answer that searched nothing (`embedder_unavailable` while the search model is not cached, or
  // any other error) is no decision: it fails the check with its code, rather than passing as "?".
  const error = /^\s*\{"error":"([^"]+)"/.exec(text)?.[1];
  const decision =
    error !== undefined ? `error ${error}` : (/Decision\s*[—-]\s*(\w+)/.exec(text)?.[1] ?? "?");
  const fail =
    (t.class === "none" && decision === "reuse") || error !== undefined || decision === "?";
  if (fail) bad++;
  console.log(`${fail ? "FAIL " : ""}${t.id} (${t.class}): ${decision}`);
}
process.exit(bad ? 1 : 0);
