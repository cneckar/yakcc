// SPDX-License-Identifier: Apache-2.0
// The lookup as built, on each of set 4's tasks before any session runs: the spec's first sentence as the
// need and the task's first four cases as examples. A none task must answer none (nothing in the pack does
// it); the decision on a fit task is recorded, not required (this is what the two changes act on).
//   YAKCC_REGISTRY_PATH=<registry.sqlite> node bench/B28-held-out-4/harness/lookup-check.mjs <repo>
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
  const decision = /Decision\s*[—-]\s*(\w+)/.exec(text)?.[1] ?? "?";
  const fail = t.class === "none" && decision !== "none";
  if (fail) bad++;
  console.log(`${fail ? "FAIL " : ""}${t.id} (${t.class}): ${decision}`);
}
process.exit(bad ? 1 : 0);
