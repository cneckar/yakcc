// SPDX-License-Identifier: Apache-2.0
// The head of a `reuse` answer, "Decision — reuse <id>:", is read by four others (the steward 02:25 UTC
// 12-28, #1667): the edit hook's reuse gate, the ship gate, B18's harness, and the packed-install smoke.
// A change to the lookup's wording broke all four once (#2762's first head). This test takes each
// reader's own pattern from its source, so a change on either side fails here.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { reuseLead } from "./lookup.js";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const READERS: [string, string][] = [
  ["the edit hook's reuse gate", "packages/hooks-base/src/reuse-gate.ts"],
  ["the ship gate", "bench/ship-gate/gate.mjs"],
  ["B18's harness", "bench/B18-claude-code-session/harness/session.mjs"],
  ["the packed-install smoke", "bench/v0-release-smoke/packed-install.mjs"],
];
/** Every regex literal in a source that reads a decided id after "Decision — reuse". */
function patterns(file: string): RegExp[] {
  const src = readFileSync(join(repo, file), "utf8");
  const out: RegExp[] = [];
  for (const m of src.matchAll(/\/(\^Decision — [^\n]*?\(\\S\+\??\)[^\n]*?)\/([gimsuy]*)/g))
    out.push(new RegExp(m[1] as string, m[2]));
  return out;
}

const id = "@magikmaker/email-validator@0.1.0/dist/index.cjs#editDistance";
const answers = {
  "with evidence": reuseLead(
    id,
    "the only candidate that reproduces every example",
    "yakcc_get_module({ ... })",
    {
      line: "The optimal string alignment distance: Levenshtein plus a neighbouring swap.",
      outputs: [{ args: '["acb","abc"]', returns: "1" }],
    },
    "editDistance",
  ),
  "without evidence": reuseLead(id, "why", "yakcc_get_module({ ... })", undefined, "editDistance"),
};

describe("the reuse answer's head, as each of its readers reads it", () => {
  for (const [who, file] of READERS)
    for (const [kind, text] of Object.entries(answers))
      it(`${who} reads the decided id (${kind})`, () => {
        const ps = patterns(file);
        expect(ps.length).toBeGreaterThan(0);
        for (const p of ps) {
          const m = p.exec(text);
          expect(m, String(p)).not.toBeNull();
          expect(m?.slice(1)).toContain(id);
        }
      });
});
