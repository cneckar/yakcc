// SPDX-License-Identifier: Apache-2.0
//
// bench/load-purity-census/draw.mjs
//
// Draws the held-out packages of the load-time purity census (the steward, #2128, 01:00 UTC
// 2026-12-21): 20 npm packages that ship Babel-style CommonJS, their built entry using
// `_interopRequireDefault` or `_interopRequireWildcard`, taken in order of dependents, excluding
// every package B10 uses. Written and run before any of them is shaved.
//
// - Order of dependents: `npmTopDependents` of npm-high-impact@1.14.0 (packages sorted by most
//   dependents first, from ecosyste.ms's crawl of the npm registry), the version pinned here.
// - B10's packages: every package in bench/B10-import-replacement/package-lock.json (the task
//   packages, their dependencies, and the harness's own).
// - Each candidate's latest version is read from the registry and packed with `npm pack`. Its
//   built entry is `exports["."]` (the `require`, then `node`, then `default` condition) or `main`
//   or `index.js`, resolved as Node resolves a CommonJS file. A package qualifies when that file's
//   text names `_interopRequireDefault` or `_interopRequireWildcard`.
// Every package looked at is written to list.json with why it was taken or passed over.
//
// Usage: node bench/load-purity-census/draw.mjs [--work <dir>] (needs the npm registry)

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const RANKING = "npm-high-impact@1.14.0";
const WANT = 20;
const HELPER = /_interopRequire(Default|Wildcard)\b/;

const { values } = parseArgs({ options: { work: { type: "string" } } });
const work = resolve(values.work ?? join(HERE, "tmp"));
mkdirSync(work, { recursive: true });
const npm = (args, cwd = work) =>
  execFileSync("npm", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function ranking() {
  const dir = join(work, "ranking");
  if (!existsSync(join(dir, "package"))) {
    mkdirSync(dir, { recursive: true });
    const tgz = npm(["pack", RANKING, "--silent"], dir).trim().split("\n").pop();
    execFileSync("tar", ["xzf", tgz], { cwd: dir });
  }
  return import(join(dir, "package", "index.js")).then((m) => m.npmTopDependents);
}

function b10Packages() {
  const lock = JSON.parse(
    readFileSync(join(HERE, "..", "B10-import-replacement", "package-lock.json"), "utf8"),
  );
  return new Set(
    Object.keys(lock.packages)
      .filter((k) => k !== "")
      .map((k) => k.replace(/^.*node_modules\//, "")),
  );
}

const condition = (e) => {
  if (typeof e === "string") return e;
  if (Array.isArray(e)) return e.map(condition).find((x) => x !== undefined);
  if (e === null || typeof e !== "object") return undefined;
  for (const k of ["require", "node", "default"]) {
    const v = condition(e[k]);
    if (v !== undefined) return v;
  }
  return undefined;
};
function entryOf(pkgJson) {
  const ex = pkgJson.exports;
  if (ex !== undefined) {
    const dot =
      typeof ex === "object" && !Array.isArray(ex) && Object.keys(ex).some((k) => k.startsWith("."))
        ? ex["."]
        : ex;
    const e = condition(dot);
    if (e !== undefined) return e;
  }
  return pkgJson.main ?? "index.js";
}
function resolveFile(dir, spec) {
  const base = resolve(dir, spec);
  for (const c of [base, `${base}.js`, `${base}.cjs`, join(base, "index.js")])
    if (existsSync(c) && statSync(c).isFile()) return c;
  return undefined;
}

const ranked = await ranking();
const excluded = b10Packages();
const looked = [];
const taken = [];
for (const [i, name] of ranked.entries()) {
  if (taken.length === WANT) break;
  const row = { rank: i + 1, name };
  looked.push(row);
  if (excluded.has(name)) {
    row.passed = "used by B10";
    continue;
  }
  let version;
  try {
    version = JSON.parse(npm(["view", name, "version", "--json"])).toString();
  } catch (err) {
    row.passed = `not on the registry (${String(err.message).split("\n")[0]})`;
    continue;
  }
  row.version = version;
  const dir = join(work, "pkgs", `${name.replace("/", "__")}@${version}`);
  const x = join(dir, "x");
  if (!existsSync(x)) {
    mkdirSync(x, { recursive: true });
    const tgz = npm(["pack", `${name}@${version}`, "--silent"], dir)
      .trim()
      .split("\n")
      .pop();
    execFileSync("tar", ["xzf", join(dir, tgz)], { cwd: x });
  }
  // A tarball holds one directory, `package` for most (the @types ones name it otherwise).
  const top = readdirSync(x);
  const root = join(x, top.length === 1 ? top[0] : "package");
  const pkgJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const spec = entryOf(pkgJson);
  const file = resolveFile(root, spec);
  if (file === undefined) {
    row.passed = `no built entry (${spec})`;
    continue;
  }
  row.entry = file.slice(root.length + 1);
  const m = HELPER.exec(readFileSync(file, "utf8"));
  if (m === null) {
    row.passed = "entry names neither interop helper";
    continue;
  }
  row.taken = m[0];
  taken.push({ name, version, entry: row.entry, rank: row.rank, helper: m[0] });
}

const out = {
  drawn: new Date().toISOString().slice(0, 10),
  how: "npmTopDependents of npm-high-impact@1.14.0 in order; excluding every package in bench/B10-import-replacement/package-lock.json; the latest version's built entry (exports['.'] require/node/default, else main, else index.js) names _interopRequireDefault or _interopRequireWildcard",
  packages: taken,
  looked,
};
writeFileSync(join(HERE, "list.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(`${taken.length} taken of ${looked.length} looked at`);
for (const t of taken) console.log(`${t.rank}\t${t.name}@${t.version}\t${t.entry}\t${t.helper}`);
