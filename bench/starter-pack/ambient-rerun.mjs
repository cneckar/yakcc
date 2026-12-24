// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/ambient-rerun.mjs
//
// The ambient stage again over roots already admitted (#2348, the steward's ruling of 22:15 UTC
// 12-24): each root's package is shaved into its split modules as emit-check does, the stage runs
// with its current rules, and a root whose declaring statement it now refuses is listed with why.
//
// Usage:
//   node bench/starter-pack/ambient-rerun.mjs --admitted <admitted.json | rows dir> ... \
//     --pkgs <dir> ... [--out <file.json>]
//
// --admitted takes an admitted.json (its `roots`) or an emit-check rows directory (each
// row's `admitted`), and may be given more than once. --pkgs is a directory of extracted packages,
// one per `name__scope@version` (scoped names with `__` for `/`), each holding the package as its
// only top-level directory (or `package`, or under `x/`).

import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { moduleImplementations } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);
const { requireClosure } = await import(
  pathToFileURL(join(REPO, "bench", "B10-import-replacement", "harness", "shave-emit.mjs")).href
);
const { ambientOf, entriesOf } = await import(
  pathToFileURL(join(REPO, "bench", "starter-pack", "ambient.mjs")).href
);

const args = process.argv.slice(2);
const all = (flag) => args.flatMap((a, i) => (args[i - 1] === flag ? [a] : []));
const out = all("--out")[0];

/** The admitted entries of an admitted.json, or of every row of an emit-check rows directory. */
function admittedOf(path) {
  if (statSync(path).isDirectory())
    return readdirSync(path)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .flatMap((f) => JSON.parse(readFileSync(join(path, f), "utf8")).admitted ?? []);
  const pinned = JSON.parse(readFileSync(path, "utf8"));
  return Array.isArray(pinned.roots) ? pinned.roots : (pinned.admitted ?? []);
}
const entries = all("--admitted").flatMap(admittedOf);

/** The package's root directory, by `name@version`, in the first --pkgs directory holding it. */
function packageRoot(spec) {
  const at = spec.lastIndexOf("@");
  const dir = `${spec.slice(0, at).replace("/", "__")}@${spec.slice(at + 1)}`;
  for (const base of all("--pkgs")) {
    for (const holder of [join(base, dir, "x"), join(base, dir)]) {
      if (!existsSync(holder)) continue;
      const top = readdirSync(holder).filter((f) => statSync(join(holder, f)).isDirectory());
      const pick = top.includes("package") ? "package" : top.length === 1 ? top[0] : undefined;
      if (pick !== undefined && existsSync(join(holder, pick, "package.json")))
        return realpathSync(join(holder, pick));
    }
  }
  return undefined;
}

const byPackage = new Map();
/** The ambient stage over a package's split modules, once per package. */
function stageOf(spec) {
  if (byPackage.has(spec)) return byPackage.get(spec);
  const root = packageRoot(spec);
  let result;
  if (root === undefined) result = { error: "package not found under --pkgs" };
  else {
    const name = spec.slice(0, spec.lastIndexOf("@"));
    const files = requireClosure(root, entriesOf(root)).filter((f) => !f.endsWith(".json"));
    const sources = files.map((path) => ({
      file: relative(root, path),
      path,
      source: readFileSync(path, "utf8"),
    }));
    result = { name, ...ambientOf(moduleImplementations(name, sources, root, { split: true })) };
  }
  byPackage.set(spec, result);
  return result;
}

const leaving = [];
const unmatched = [];
for (const e of entries) {
  const stage = stageOf(e.package);
  if (stage.error !== undefined) {
    unmatched.push({ root: e.root, why: stage.error });
    continue;
  }
  const hash = e.root.lastIndexOf("#");
  const moduleId = e.root.slice(0, hash);
  const declared = e.root.slice(hash + 1);
  // The statement that declares the root in its own module; a root the catalog names by its
  // TypeScript source is matched in every module that declares the name.
  const own = stage.byId.get(moduleId)?.statements?.filter((st) => st.declares.includes(declared));
  const matched =
    own !== undefined && own.length > 0
      ? own
      : [...stage.byId.values()].flatMap(
          (m) => m.statements?.filter((st) => st.declares.includes(declared)) ?? [],
        );
  if (matched.length === 0) {
    unmatched.push({ root: e.root, why: "no statement declares it" });
    continue;
  }
  const reasons = [
    ...new Set(matched.map((st) => stage.why.get(st)).filter((w) => w !== undefined)),
  ];
  if (reasons.length > 0) leaving.push({ root: e.root, package: e.package, why: reasons });
}

const report = { roots: entries.length, leaving, unmatched };
if (out !== undefined) writeFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
console.log(`${entries.length} roots: ${leaving.length} leave, ${unmatched.length} not matched`);
for (const l of leaving) console.log(`leaves  ${l.root}: ${l.why.join("; ")}`);
for (const u of unmatched) console.log(`unmatched  ${u.root}: ${u.why}`);
