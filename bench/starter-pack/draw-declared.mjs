// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/draw-declared.mjs
//
// The draw for the pack's unit, a package's exported, declared functions (the steward's ruling of
// 06:35 UTC 2026-12-22 on cneckar/yakcc#2348). The rule was stated on #2348 and committed before
// it was run:
//
//   Per topic, among the packages the draw recorded that already qualify (licence, the topic's
//   words, no runtime dependency), keep those that publish declarations for their exports, rank
//   by dependents (most first, then name), and take the top N = 8. A package taken for an
//   earlier topic is not taken again.
//
// A package publishes declarations for its exports when, at the pinned version, its package.json
// has a `types` or `typings` field, or a `types` condition anywhere in its `exports` map, or its
// tarball has an `index.d.ts` at the top; or, when none of these, DefinitelyTyped has
// `@types/<package>` at the version the surface stage pairs with it (same major, same minor or
// the highest lower one).
//
// Nothing is searched again: the registry's search order moves from day to day, and the draw
// already recorded, for each topic, every package it looked at with its dependents and whether it
// qualified. Each package's tarball is fetched at its recorded version and checked against its
// recorded integrity. list.json is written back with the new marks, and each qualifying package
// looked at carries `declarations` ("bundled", "@types@<version>" or "none").
//
// The draw was doubled to N = 16 for the pack's growth to 200 (steward 12-23 06:45 on
// cneckar/yakcc#1667), by the rule stated on cneckar/yakcc#2348 before it was run: the same rule,
// ranks 9 to 16; each taken package records its rank, and the new packages are measured rank by
// rank (every topic's 9th in topic order, then the 10ths, …) until the unit reaches 200.
//
// `--topics a,b` re-takes only the named topics (item 1's shape topics, cneckar/yakcc#2876 step
// 2); every other topic's marks stay as recorded, and a package they took is not taken again.
//
// Usage: node bench/starter-pack/draw-declared.mjs [--work <dir>] [--take <N>] [--topics <a,b>]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { definitelyTyped } from "./surface.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    take: { type: "string", default: "8" },
    topics: { type: "string" },
  },
});
const N = Number.parseInt(values.take, 10);
if (!(N > 0)) throw new Error(`--take must be a positive number, not ${values.take}`);
const work = resolve(values.work ?? join(HERE, "tmp"));
mkdirSync(work, { recursive: true });

const path = join(HERE, "list.json");
const list = JSON.parse(readFileSync(path, "utf8"));

// A package qualified when the draw took it or passed it over only for its rank or an earlier
// topic: every other `why` is a reason it does not qualify (as widen.mjs reads them).
const qualified = (e) =>
  e.taken === true ||
  /^qualifies, fewer dependents than/.test(e.why) ||
  e.why === "taken for an earlier topic";

/** The package's directory, from its tarball at the recorded version, integrity checked. */
function fetchPackage(p) {
  const dir = join(work, "pkgs", `${p.name.replace("/", "__")}@${p.version}`);
  const x = join(dir, "x");
  if (!existsSync(x) || readdirSync(x).length === 0) {
    mkdirSync(x, { recursive: true });
    const tgz = execFileSync("npm", ["pack", `${p.name}@${p.version}`, "--silent"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .trim()
      .split("\n")
      .pop();
    const [alg, want] = p.integrity.split("-");
    const got = createHash(alg)
      .update(readFileSync(join(dir, tgz)))
      .digest("base64");
    if (got !== want) throw new Error(`${p.name}@${p.version}: integrity ${got} is not ${want}`);
    execFileSync("tar", ["xzf", join(dir, tgz)], { cwd: x });
  }
  const top = readdirSync(x);
  return join(x, top.length === 1 ? top[0] : "package");
}

/** Whether an `exports` map has a `types` condition anywhere in it. */
function exportsTypes(exports) {
  if (exports === null || typeof exports !== "object") return false;
  return Object.entries(exports).some(([k, v]) => k === "types" || exportsTypes(v));
}

/** "bundled", "@types@<version>" or "none", by the rule above. */
function declarationsOf(p) {
  const root = fetchPackage(p);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (
    typeof pkg.types === "string" ||
    typeof pkg.typings === "string" ||
    exportsTypes(pkg.exports) ||
    existsSync(join(root, "index.d.ts"))
  )
    return "bundled";
  const dt = definitelyTyped(p.name, p.version, work);
  return dt === undefined ? "none" : `@types@${dt.version}`;
}

const only = values.topics?.split(",");
const chosen = only ? list.topics.filter((t) => only.includes(t.topic)) : list.topics;
if (only && chosen.length !== only.length)
  throw new Error(`--topics names a topic list.json does not record: ${values.topics}`);
const taken = new Set(
  only
    ? list.topics
        .filter((t) => !only.includes(t.topic))
        .flatMap((t) => t.looked.filter((e) => e.taken === true).map((e) => e.name))
    : [],
);
for (const topic of chosen) {
  const qualifying = topic.looked
    .filter(qualified)
    .sort((a, b) => b.dependents - a.dependents || a.name.localeCompare(b.name));
  let n = 0;
  for (const e of qualifying) {
    if (taken.has(e.name)) {
      e.taken = false;
      e.why = "taken for an earlier topic";
      continue;
    }
    if (n >= N) {
      e.taken = false;
      e.why = `qualifies, fewer dependents than the ${N} taken`;
      continue;
    }
    e.declarations = declarationsOf(e);
    if (e.declarations === "none") {
      e.taken = false;
      e.why = "publishes no declarations for its exports";
      continue;
    }
    n++;
    e.taken = true;
    e.rank = n;
    e.why = `qualifies and publishes declarations, number ${n} by dependents of the topic`;
    taken.add(e.name);
  }
  console.log(
    `${topic.category}/${topic.topic}: ${qualifying
      .filter((e) => e.taken)
      .map((e) => `${e.name}@${e.version} (${e.dependents}, ${e.declarations})`)
      .join(", ")}`,
  );
}
if (only) for (const t of chosen) t.take = N;
else {
  list.take = N;
  list.widened = `from the draw of ${list.drawn}, by its recorded results: packages that publish declarations for their exports, ${N} per topic`;
}
writeFileSync(path, `${JSON.stringify(list, null, 2)}\n`);
console.log(`${taken.size} packages taken`);
