// SPDX-License-Identifier: Apache-2.0
//
// bench/B38-hundred-projects/harness/rescore.mjs
//
// Reruns the brief's hidden tests on a wave's preserved projects whose score a harness fault
// decided, not the session: a Go session's own test of the same name as a hidden one stops
// `go test` compiling ("redeclared in this block", wave 1's reverse-proxy-load-balancer-1).
// session.mjs now sets the session's tests aside first; this applies the same to rows already
// written. Nothing the session wrote is changed; only the score is, and the row keeps the old one:
//
//   node harness/rescore.mjs --wave 1
//
// A row is rescored only when its tests' output shows the collision. Each rescored row gains
// `rescored: { at, why, was: { pass, failed } }`.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { hiddenTests } from "./session.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH = join(HERE, "..");
const { values } = parseArgs({ options: { wave: { type: "string" } } });
const file = join(BENCH, "results", `wave-${values.wave}.jsonl`);
const rows = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const collided = (r) => r.language === "go" && !r.pass && /redeclared in this block/.test(r.testsTail ?? "");
let changed = 0;
for (const r of rows) {
  if (!collided(r)) continue;
  const t = hiddenTests(r.dir, join(BENCH, "briefs", r.brief), r.language);
  r.rescored = {
    at: new Date().toISOString(),
    why: "the session's own Go test shared a name with a hidden one; rerun with the session's tests set aside",
    was: { pass: r.pass, failed: r.failed },
  };
  r.pass = t.pass;
  r.failed = t.failed;
  r.testsTail = t.tail;
  changed++;
  console.log(`${r.brief} ${r.arm} ${r.model}: pass ${r.rescored.was.pass} -> ${r.pass}`);
}
writeFileSync(file, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
console.log(`rescored ${changed} of ${rows.length} rows`);
