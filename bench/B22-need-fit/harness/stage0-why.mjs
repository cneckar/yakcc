#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// B22 stage 0, the reason (#2008). For each narrow task that no root does when called directly,
// try the library's general routine as a user would: with fixed arguments (a specialization:
// `kind: "fixed-args"`) or behind a line of glue (`kind: "glue"`). Written after stage 0, by
// reading the libraries: it names the cause, it does not change the stage 0 result. A narrow task
// none of these does is "not in the library" (or not a named root: `kind: "not a root"`).
//   node harness/stage0-why.mjs [--out results/stage0-why.json]
process.env.TZ = "UTC";

import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { resolveCallable } from "../../B12-need-to-code/harness/sandbox.mjs";
import { tasks } from "../tasks.mjs";
import { catalogRoots, passes } from "./stage0.mjs";

const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Per narrow task: the general routine, and how a user would call it for the narrow need. */
const TRIES = {
  "is-https-url": [
    {
      root: "validator@13.15.35/lib/isURL.js#isURL",
      kind: "fixed-args",
      glue: "(s) => lib(s, { protocols: ['https'], require_protocol: true })",
    },
  ],
  "split-csv-row": [
    { root: "csv-parse@6.2.1/lib/sync.js#parse", kind: "glue", glue: "(s) => lib(s)[0]" },
    { root: "lodash@4.17.21/split.js#split", kind: "fixed-args", glue: "(s) => lib(s, ',')" },
  ],
  "format-ymd": [
    {
      root: "date-fns@4.1.0/formatISO.cjs#formatISO",
      kind: "fixed-args",
      glue: "(d) => lib(d, { representation: 'date' })",
    },
  ],
  "within-one-edit": [
    {
      root: "fastest-levenshtein@1.0.16/esm/mod.js#distance",
      kind: "glue",
      glue: "(a, b) => lib(a, b) <= 1",
    },
  ],
  "is-uuid-v4": [
    {
      root: "validator@13.15.35/lib/isUUID.js#isUUID",
      kind: "fixed-args",
      glue: "(s) => lib(s, 4)",
    },
  ],
  "has-cycle": [
    {
      root: "toposort@2.0.2/index.js#index",
      kind: "glue",
      glue: "(e) => { try { lib(e); return false; } catch (_) { return true; } }",
    },
  ],
  "kebab-to-camel": [
    {
      root: null,
      kind: "not a root",
      note: "lodash's camelCase is `createCompounder(…)` assigned to a variable, not a named root (the #1309 case)",
    },
  ],
  "is-digits": [
    {
      root: "validator@13.15.35/lib/isNumeric.js#isNumeric",
      kind: "fixed-args",
      glue: "(s) => lib(s, { no_symbols: true })",
    },
  ],
};

const roots = new Map(catalogRoots().map((r) => [r.id, r]));
const out = {};
for (const t of tasks.filter((t) => TRIES[t.id])) {
  out[t.id] = TRIES[t.id].map((tr) => {
    if (tr.root === null) return { ...tr, passes: false };
    const r = roots.get(tr.root);
    if (!r) return { ...tr, passes: false, error: "not in the catalog" };
    const c = resolveCallable(r.sourceFile, r.name, {
      globals: ["Buffer", "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"],
      defaultExport: true,
    });
    if (!c.callable) return { ...tr, passes: false, error: c.reason };
    c.context.lib = c.fn;
    const fn = vm.runInContext(`(${tr.glue})`, c.context);
    return { ...tr, closureSize: r.closureSize, passes: passes({ context: c.context, fn }, t) };
  });
  for (const r of out[t.id])
    console.log(
      `${t.id.padEnd(16)} ${r.kind.padEnd(10)} ${r.root ?? ""} ${r.passes ? `does it (closure ${r.closureSize})` : `no${r.error ? ` (${r.error})` : ""}`}${r.note ? ` — ${r.note}` : ""}`,
    );
}
if (process.argv.includes("--out"))
  writeFileSync(
    join(bench, process.argv[process.argv.indexOf("--out") + 1]),
    `${JSON.stringify(out, null, 2)}\n`,
  );
