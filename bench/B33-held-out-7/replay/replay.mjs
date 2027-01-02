// SPDX-License-Identifier: Apache-2.0
// Set 7's recorded lookup inputs replayed on a later build's lookup (gate 2, #2347; the steward, #1667 04:00 UTC
// 01-02). No session runs: each bar-1 session's last yakcc_lookup input goes to makeLookupTool(), and the answer is
// recorded beside the one the session got. Development evidence on set 7, not a reading of any bar. Usage:
//   YAKCC_REGISTRY_PATH=<registry.sqlite> node bench/B33-held-out-7/replay/replay.mjs <repo> <rows.jsonl> [misses|all] > out.jsonl
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [repo, rowsFile, which = "misses"] = process.argv.slice(2);
process.env.YAKCC_AIRGAP = "1";
const { makeLookupTool } = await import(
  pathToFileURL(join(repo, "packages/mcp-registry/dist/tools/lookup.js")).href
);
const own = {
  "parse-semantic-version": "#parse",
  "extract-normalized-version-from-text": "#coerce",
  "parse-text-patch-hunks": "#patchFromText",
  "encode-lines-as-chars-for-diff": "#diffLinesToChars",
  "deep-merge-config-objects": "#deepMerge",
  "describe-cron-schedule-in-english": "#describeCron",
};
const tool = makeLookupTool();
const rows = readFileSync(rowsFile, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
for (const r of rows) {
  if (!own[r.task]) continue;
  const miss = !(r.fetched ?? []).length;
  if (which === "misses" && !miss) continue;
  const input = r.lookups?.at(-1)?.input;
  if (!input) {
    console.log(JSON.stringify({ task: r.task, seed: r.seed, miss, before: "no lookup" }));
    continue;
  }
  const before = /Decision\s*[—-]\s*(\w+)/.exec(r.lookups.at(-1).answer ?? "")?.[1];
  const t0 = Date.now();
  const out = await tool.handler(input, undefined);
  const text = out.map((c) => c.text ?? "").join("\n");
  const m = /Decision\s*[—-]\s*(\w+)(?:\s+(\S+?):)?/.exec(text);
  const after = m?.[1] ?? "?";
  const id = m?.[2] ?? null;
  const top = /\n1\. [^\n]*\n(?:[^\n]*\n){0,4}?\s*passes (\d+\/\d+)/.exec(text)?.[1] ?? null;
  console.log(
    JSON.stringify({
      task: r.task,
      seed: r.seed,
      miss,
      before,
      after,
      id,
      ownReuse: after === "reuse" && !!id?.endsWith(own[r.task]),
      top,
      ms: Date.now() - t0,
      head: text.split("\n")[0].slice(0, 160),
    }),
  );
}
