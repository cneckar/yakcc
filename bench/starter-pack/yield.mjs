// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/yield.mjs
//
// What each package of the starter pack's candidate list (list.json, drawn first by draw.mjs)
// yields, before anything is admitted (cneckar/yakcc#2348): the package at its pinned version
// (the tarball's integrity checked against list.json), its built entry and the modules it requires
// within the package, split into top-level statements as `YAKCC_SPLIT_MODULES=1` stores them
// (`moduleImplementations` of @yakcc/shave).
//
// Counted per package:
// - modules: the modules read; whole: those the shave stores whole (not split, not counted further);
// - functions: the functions the split modules' statements make at their top level (a function
//   declaration, `exports.f = function`, `const f = () => ...`, an object's methods), each an atom;
//   a statement's functions share its verdict;
// - pure: of those, the ones shown to touch no file system, network, clock, randomness or ambient
//   global (`ambientOf` in ambient.mjs): every free name they read, transitively through the bindings of
//   their module and the modules of the package they require, is a global of the language with
//   no capability and not nondeterministic, as duc's ECMAScript base set labels it (`Math` but not
//   `Math.random`, `JSON`, `Uint8Array`; not `Date`, `process`, `Buffer`), or the module object. This is the admission
//   bar's purity half; licence, pin and property tests are the other half. It is not the stricter
//   no-effect rule `yakcc specialize` uses (`purityOf`), which also refuses a read of module data.
// - impure: why the others are not, by the first ambient name found, counted.
//
// Usage: node bench/starter-pack/yield.mjs [--work <dir>] [--out yield.json] [--only a,b]
//        (after `pnpm --filter @yakcc/shave... build`; needs the npm registry for the tarballs)

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const { values } = parseArgs({
  options: { work: { type: "string" }, out: { type: "string" }, only: { type: "string" } },
});
const work = resolve(values.work ?? join(HERE, "tmp"));
mkdirSync(work, { recursive: true });

const { moduleImplementations } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);
const { requireClosure } = await import(
  pathToFileURL(join(REPO, "bench", "B10-import-replacement", "harness", "shave-emit.mjs")).href
);
const { ambientOf, entriesOf, entryOf, functionsOf } = await import(
  pathToFileURL(join(HERE, "ambient.mjs")).href
);

const list = JSON.parse(readFileSync(join(HERE, "list.json"), "utf8"));
const taken = list.topics.flatMap((t) =>
  t.looked.filter((p) => p.taken).map((p) => ({ ...p, category: t.category, topic: t.topic })),
);

/** The package's directory, from its tarball at the pinned version, integrity checked. */
function fetchPackage(p) {
  const dir = join(work, "pkgs", `${p.name.replace("/", "__")}@${p.version}`);
  const x = join(dir, "x");
  if (!existsSync(x)) {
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

const rows = [];
for (const p of taken) {
  if (values.only && !values.only.split(",").includes(p.name)) continue;
  const row = { package: `${p.name}@${p.version}`, category: p.category, topic: p.topic };
  rows.push(row);
  const t0 = Date.now();
  try {
    const root = fetchPackage(p);
    const entry = entryOf(root);
    if (entry === undefined) throw new Error("no built entry");
    row.entry = entry;
    // Every public entry point's modules: a function exported only from a subpath counts too.
    const files = requireClosure(root, entriesOf(root)).filter((f) => !f.endsWith(".json"));
    const sources = files.map((path) => ({
      file: relative(root, path),
      path,
      source: readFileSync(path, "utf8"),
    }));
    const modules = moduleImplementations(p.name, sources, root, { split: true });
    Object.assign(row, { modules: modules.length, whole: 0, functions: 0, pure: 0 });
    const { byId, why } = ambientOf(modules);
    const impure = {};
    for (const [, mod] of byId) {
      if (mod.statements === undefined) {
        row.whole++;
        continue;
      }
      for (const st of mod.statements) {
        const count = functionsOf(st, st.graph);
        if (count === 0) continue;
        row.functions += count;
        const reason = why.get(st);
        if (reason === undefined) row.pure += count;
        else impure[reason] = (impure[reason] ?? 0) + count;
      }
    }
    row.impure = impure;
  } catch (err) {
    row.error = String(err?.message ?? err).split("\n")[0];
  }
  row.seconds = Math.round((Date.now() - t0) / 1000);
  console.log(JSON.stringify(row));
}

const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
const byCategory = {};
for (const r of rows) {
  byCategory[r.category] ??= { packages: 0, functions: 0, pure: 0 };
  const c = byCategory[r.category];
  c.packages++;
  c.functions += r.functions ?? 0;
  c.pure += r.pure ?? 0;
}
const result = {
  list: "list.json",
  overall: {
    packages: rows.length,
    failed: rows.filter((r) => r.error !== undefined).length,
    modules: sum("modules"),
    whole: sum("whole"),
    functions: sum("functions"),
    pure: sum("pure"),
  },
  byCategory,
  packages: rows,
};
writeFileSync(
  resolve(values.out ?? join(HERE, "yield.json")),
  `${JSON.stringify(result, null, 2)}\n`,
);
console.log(JSON.stringify(result.overall));
console.log(JSON.stringify(byCategory));
