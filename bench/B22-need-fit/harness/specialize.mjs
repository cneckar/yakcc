#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #2022 step 3, the search side of DEC-SPECIALIZE-001: does `yakcc_find_modules` decide a general
// root called with one argument fixed, when nothing reproduces the examples as called? No model.
// The bars were posted on #2022 (2026-12-13 04:08) before the build:
//   1. On the 6 cases below: the right root and binding decided on >= 5 of 6, and 0 wrong bindings.
//   2. On the bench need-specs (B19's oracle specs and B22's specs, over B18's registry): no
//      decision changes on a search that decides today, and no new decision where the truth is none.
//   3. Added time on a `none` search: median <= 1.5 s, p95 <= 4 s.
// The cases, their examples and held-out examples are fixed here before the one run:
//   - B22's four specialization pairs: the spec in specs.mjs as it is, and the narrow task's cases
//     (tasks.mjs) as heldOut.
//   - B16's two national-ID tasks: the need below; the first 3 cases of the task's case file as
//     examples, the next 10 as heldOut.
//   node harness/specialize.mjs [--out results/specialize.json]
process.env.TZ = "UTC";

import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { specs as b19Specs } from "../../B19-need-specs/specs.mjs";
import { specs } from "../specs.mjs";
import { pairs } from "../tasks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const cache = join(repo, "bench", "B18-claude-code-session", ".cache");
const dir = mkdtempSync(join(tmpdir(), "b22-spec-"));
for (const f of ["registry.sqlite", "module-index.cache.json"])
  copyFileSync(join(cache, f), join(dir, f));
process.env.YAKCC_REGISTRY_PATH = join(dir, "registry.sqlite");

const { makeFindModulesTool } = await import(
  join(repo, "packages/mcp-registry/dist/tools/modules.js")
);
// The default arm: no #2023 asks, as a project gets today.
const find = makeFindModulesTool(undefined, { asks: false });
const http = { get: async () => ({ roots: [] }) };
const ask = async (args) => JSON.parse((await find.handler(args, http))[0].text);

const narrow = (id) => pairs.find((p) => p.narrow.id === id)?.narrow;
const b16 = (id) =>
  JSON.parse(
    readFileSync(join(repo, "bench", "B16-frontier-parity", "cases", `${id}.json`), "utf8"),
  ).cases;
const egn = b16("bulgarian-egn-valid");
const czech = b16("czech-birth-number-valid-brief");
const str = [{ name: "text", type: "string" }];

/** The six cases: a spec with heldOut, and the right root and value. */
const cases = [
  ...[
    [
      "is-https-url",
      "validator@13.15.35/lib/isURL.js#isURL",
      { protocols: ["https"], require_protocol: true },
    ],
    ["is-uuid-v4", "validator@13.15.35/lib/isUUID.js#isUUID", 4],
    ["is-digits", "validator@13.15.35/lib/isNumeric.js#isNumeric", { no_symbols: true }],
    ["format-ymd", "date-fns@4.1.0/formatISO.cjs#formatISO", { representation: "date" }],
  ].map(([id, root, value]) => ({
    id,
    spec: { ...specs[id], heldOut: narrow(id).cases },
    root,
    value,
  })),
  {
    id: "bulgarian-egn-valid",
    spec: {
      need: "Check whether a string is a valid Bulgarian unified civil number (EGN).",
      inputs: str,
      output: "boolean",
      effects: [],
      examples: egn.slice(0, 3),
      heldOut: egn.slice(3, 13),
    },
    root: "validator@13.15.35/lib/isTaxID.js#isTaxID",
    value: "bg-BG",
  },
  {
    id: "czech-birth-number-valid-brief",
    spec: {
      need: "Check whether a string is a valid Czech birth number (rodné číslo), with or without the slash after the date.",
      inputs: str,
      output: "boolean",
      effects: [],
      examples: czech.slice(0, 3),
      heldOut: czech.slice(3, 13),
    },
    root: "validator@13.15.35/lib/isTaxID.js#isTaxID",
    value: "cs-CZ",
  },
];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rows = [];
for (const c of cases) {
  const t = Date.now();
  const r = await ask({ spec: c.spec });
  const bound = r.decision === "reuse" ? r.bound : undefined;
  const right = bound !== undefined && r.id === c.root && same(bound.bind.value, c.value);
  const wrong = bound !== undefined && !right;
  rows.push({
    case: c.id,
    decision: r.decision,
    id: r.id ?? null,
    bound: r.bound ?? null,
    right,
    wrong,
    bindingSearch: r.bindingSearch ?? null,
    why: r.why,
    ms: Date.now() - t,
  });
  console.log(
    `${c.id.padEnd(32)} ${r.decision}${r.id ? ` ${r.id}` : ""}${bound ? ` ${bound.call}` : ""} ${right ? "RIGHT" : wrong ? "WRONG" : "—"} | tried ${JSON.stringify(r.bindingSearch?.roots?.map((x) => x.id) ?? null)}`,
  );
}

// Bars 2 and 3: the bench need-specs as they are (no heldOut).
const bench2 = [
  ...Object.entries(b19Specs).map(([id, spec]) => ({ id: `B19:${id}`, spec })),
  ...Object.entries(specs).map(([id, spec]) => ({ id: `B22:${id}`, spec })),
];
const rows2 = [];
for (const b of bench2) {
  const r = await ask({ spec: b.spec });
  const ran = r.bindingSearch !== undefined;
  rows2.push({
    spec: b.id,
    decision: r.decision ?? r.error,
    // Without the step, a search the binding search ran in ends `none` (it runs on none alone).
    changed: ran && r.decision !== "none",
    newDecision: ran && (r.decision === "reuse" || r.decision === "ambiguous"),
    bindingMs: ran ? r.bindingSearch.ms : null,
    bound: r.bound ?? null,
  });
  console.log(
    `${b.id.padEnd(40)} ${r.decision ?? r.error}${ran ? ` (binding search ${r.bindingSearch.ms} ms, ${r.bindingSearch.passing} passing)` : ""}`,
  );
}

const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? null : s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
};
const times = [...rows, ...rows2]
  .map((r) => r.bindingSearch?.ms ?? r.bindingMs ?? null)
  .filter((x) => x !== null);
const summary = {
  bar1: {
    right: rows.filter((r) => r.right).length,
    wrong: rows.filter((r) => r.wrong).length,
    of: rows.length,
    holds: rows.filter((r) => r.right).length >= 5 && !rows.some((r) => r.wrong),
  },
  bar2: {
    specs: rows2.length,
    changed: rows2.filter((r) => r.changed).map((r) => `${r.spec}: none → ${r.decision}`),
    newDecisions: rows2.filter((r) => r.newDecision).map((r) => r.spec),
    holds: !rows2.some((r) => r.newDecision),
  },
  bar3: {
    searches: times.length,
    medianMs: q(times, 0.5),
    p95Ms: q(times, 0.95),
    holds: times.length === 0 || (q(times, 0.5) <= 1500 && q(times, 0.95) <= 4000),
  },
};
console.log(JSON.stringify(summary, null, 2));
if (process.argv.includes("--out"))
  writeFileSync(
    join(bench, process.argv[process.argv.indexOf("--out") + 1]),
    `${JSON.stringify({ summary, cases: rows, bench: rows2 }, null, 2)}\n`,
  );
