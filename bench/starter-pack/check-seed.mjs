#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// check-seed.mjs: what a starter-pack registry must be before it is published as the seed `init`
// installs (cneckar/yakcc#2348, #2346; the steward's decision of 12-21 on #1667: the seed a fresh
// install receives in this release is the starter pack).
//
//   node bench/starter-pack/check-seed.mjs <registry.sqlite> [--max-mb <n>]
//
// It passes when:
//   - the root catalog is not empty;
//   - every catalogued root's package is a package `list.json` took, at the version it pinned;
//   - the registry file is at most --max-mb megabytes (default 64): `init` downloads it.
// It prints the counts either way, and exits 1 on a failure, naming it.
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const at = args.indexOf("--max-mb");
const maxMb = at >= 0 ? Number(args[at + 1]) : 64;
if (!file || !Number.isFinite(maxMb)) {
  console.error("usage: check-seed.mjs <registry.sqlite> [--max-mb <n>]");
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const list = JSON.parse(readFileSync(join(here, "list.json"), "utf8"));
const taken = new Set(
  list.topics.flatMap((t) => t.looked.filter((p) => p.taken).map((p) => `${p.name}@${p.version}`)),
);

const db = new DatabaseSync(file, { readOnly: true });
const roots = db
  .prepare("SELECT pkg, COUNT(*) AS n FROM root_names GROUP BY pkg ORDER BY pkg")
  .all();
const blocks = db.prepare("SELECT COUNT(*) AS n FROM blocks").get().n;
db.close();

const total = roots.reduce((s, r) => s + Number(r.n), 0);
const stray = roots.filter((r) => !taken.has(r.pkg)).map((r) => `${r.pkg} (${r.n})`);
const mb = statSync(file).size / 1e6;

const failures = [];
if (total === 0) failures.push("the root catalog is empty");
if (stray.length > 0)
  failures.push(`roots of packages list.json did not take: ${stray.join(", ")}`);
if (mb > maxMb) failures.push(`${mb.toFixed(1)} MB, over ${maxMb} MB`);

console.log(
  `${total} roots in ${roots.length} of ${taken.size} taken packages, ${blocks} atoms, ${mb.toFixed(1)} MB`,
);
for (const f of failures) console.log(`FAIL: ${f}`);
process.exit(failures.length === 0 ? 0 : 1);
