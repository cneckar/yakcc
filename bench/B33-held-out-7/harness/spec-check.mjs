// SPDX-License-Identifier: Apache-2.0
// Solutions written from each task's spec alone, without the module or the reference solution: every case
// must pass, or the spec does not say enough (fit tasks), or the reference is wrong (none tasks). The
// solutions (harness/spec-solutions.mjs) were written by a subagent that read only the 16 specs and their four
// examples: not the modules, the reference solutions, the cases or this harness.
//   node bench/B33-held-out-7/harness/spec-check.mjs
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { S } from "./spec-solutions.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");
const { taggedEqual } = await import(
  pathToFileURL(join(repo, "bench/B12-need-to-code/harness/sandbox.mjs")).href
);

const dec = (v) => {
  if (Array.isArray(v)) return v.map(dec);
  if (v === null || typeof v !== "object") return v;
  if ("$bytes" in v) return Uint8Array.from(v.$bytes);
  if ("$bigint" in v) return BigInt(v.$bigint);
  if (v.$type === "undefined") return undefined;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]));
};
const enc = (v) => {
  if (v === undefined) return { $type: "undefined" };
  if (typeof v === "number") {
    if (Number.isNaN(v)) return { $type: "NaN" };
    if (v === Number.POSITIVE_INFINITY) return { $type: "Infinity" };
    if (v === Number.NEGATIVE_INFINITY) return { $type: "-Infinity" };
    return Object.is(v, -0) ? 0 : v;
  }
  if (typeof v === "bigint") return { $bigint: String(v) };
  if (v instanceof Uint8Array) return { $bytes: [...v] };
  if (Array.isArray(v)) return v.map(enc);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, enc(v[k])]),
  );
};

const bench = resolve(here, "..");
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
let bad = 0;
let n = 0;
for (const t of tasks) {
  if (!S[t.id]) {
    bad++;
    console.log(`NO SOLUTION for ${t.id}`);
    continue;
  }
  for (const c of t.cases) {
    n++;
    let got;
    let threw = false;
    try {
      got = enc(S[t.id](...dec(c.args)));
    } catch {
      threw = true;
    }
    const ok = c.throws ? threw : !threw && taggedEqual(got, c.returns);
    if (!ok) {
      bad++;
      console.log(
        `DIFFERS ${t.id} ${JSON.stringify(c).slice(0, 200)}: ${threw ? "threw" : JSON.stringify(got).slice(0, 200)}`,
      );
    }
  }
}
console.log(`${n - bad} of ${n} cases pass from the specs alone`);
process.exit(bad ? 1 : 0);
