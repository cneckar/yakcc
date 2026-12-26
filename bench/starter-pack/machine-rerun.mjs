// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/machine-rerun.mjs
//
// The machine stage (machine.mjs) over roots emit-check has already admitted: each root's emitted
// closure, from the work directory it was checked in, is run by the differential under the five
// setups, with the parameters its surface gives, as emit-check runs it. Lists the roots that leave.
//
// Usage: node bench/starter-pack/machine-rerun.mjs --work <dir>... [--out machine-rerun.json]
//        (each <dir> is an emit-check work directory: rows/, pkgs/ and emit/)

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SETUPS, machineCheck } from "./machine.mjs";
import { differentialParams, surfaceSource } from "./surface.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: { work: { type: "string", multiple: true }, out: { type: "string" } },
});

const run = (file, name, closure, params) => (env) => {
  const args = [join(HERE, "differential.mjs"), file, name, closure];
  if (params !== undefined) args.push(params);
  const r = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 120_000,
    // A logged run prints every call: more than the default megabyte.
    maxBuffer: 1 << 28,
    env: { ...process.env, ...env, YAKCC_DIFFERENTIAL_LOG: "1" },
  });
  try {
    return JSON.parse(r.stdout.trim().split("\n").at(-1));
  } catch {
    return { ok: false, why: r.stderr.split("\n")[0] || "no result" };
  }
};

/** The package's JavaScript files whose text mentions `name`, outside node_modules. */
function mentioning(dir, name) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules") out.push(...mentioning(p, name));
    } else if (/\.(c|m)?js$/.test(e.name) && readFileSync(p, "utf8").includes(name)) out.push(p);
  }
  return out.sort();
}

const results = [];
for (const work of values.work ?? []) {
  for (const f of readdirSync(join(work, "rows")).sort()) {
    const { row, admitted } = JSON.parse(readFileSync(join(work, "rows", f), "utf8"));
    for (const a of admitted ?? []) {
      const at = a.package.lastIndexOf("@");
      const pkgName = a.package.slice(0, at);
      const version = a.package.slice(at + 1);
      const x = join(work, "pkgs", `${pkgName.replace("/", "__")}@${version}`, "x");
      const tops = readdirSync(x);
      const pkgRoot = join(x, tops.length === 1 ? tops[0] : "package");
      const [id, name] = a.root.split("#");
      const closure = join(work, "emit", a.root.replace(/[^\w.-]+/g, "_"), "a", "closure.ts");
      const measured = row.measured.find((m) => m.root === a.root);
      // The file emit-check compared it against: the row's, or else (a root the catalog names by
      // its source file) the first of the package's files that mention the name whose export
      // agrees with the closure under the base setup, as emit-check takes the first that exports it.
      // The surface, and so the generator's parameters, are read beside that file, as emit-check
      // reads them.
      const own = join(pkgRoot, id.slice(pkgName.length + 1));
      const candidates = a.differential?.file
        ? [join(pkgRoot, a.differential.file)]
        : [own, ...mentioning(pkgRoot, name).filter((f) => f !== own)];
      const paramsAt = (f) =>
        differentialParams(
          surfaceSource({
            pkgRoot,
            pkgName,
            version,
            file: f,
            name,
            contractTyped: measured?.source === "contract",
            work,
          }).signature,
        );
      const file = existsSync(closure)
        ? candidates.find((f) => {
            if (!existsSync(f)) return false;
            const base = run(f, name, closure, paramsAt(f))(SETUPS[0].env);
            return base.ok === true && base.log?.length > 0;
          })
        : undefined;
      if (file === undefined) {
        results.push({
          root: a.root,
          ok: false,
          unmatched: true,
          why: "no file agrees as admitted",
        });
        console.error(`unmatched ${a.root}`);
        continue;
      }
      const params = paramsAt(file);
      const machine = machineCheck(run(file, name, closure, params));
      results.push({ root: a.root, ...machine });
      console.error(
        `${machine.ok ? "stays" : "LEAVES"} ${a.root}${machine.ok ? "" : `: ${machine.why}`}`,
      );
    }
  }
}
const leave = results.filter((r) => !r.ok && !r.unmatched);
const out = {
  roots: results.length,
  leave: leave.map(({ root, setup, why }) => ({ root, setup, why })),
  unmatched: results.filter((r) => r.unmatched).map((r) => r.root),
};
if (values.out) writeFileSync(values.out, `${JSON.stringify(out, null, 2)}\n`);
console.log(
  JSON.stringify({ roots: out.roots, leave: leave.length, unmatched: out.unmatched.length }),
);
