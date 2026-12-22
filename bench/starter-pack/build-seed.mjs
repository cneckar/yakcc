#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// build-seed.mjs: the starter pack's registry, built from `admitted.json` (cneckar/yakcc#2348,
// #2346). This is the recipe the `starter-seed` workflow runs; check-seed.mjs checks what it writes.
//
//   node bench/starter-pack/build-seed.mjs <out.sqlite> [--admitted <admitted.json>] [--work <dir>]
//
// The recipe is lane:native's (#2348, 21:18). For each package `admitted.json` names, in its order:
//   1. fetch the tarball at the pinned version from the npm registry, and refuse it unless its
//      sha512 matches the recorded integrity;
//   2. `YAKCC_SPLIT_MODULES=1 yakcc shave <package root>` into one registry, in a project whose
//      `.yakccrc.json` is `{"mode":"local"}` (nothing is sent anywhere).
// Then the root catalog is pruned to the admitted roots. Each admitted root must be in it, with the
// contract and graph its `lock` entry recorded: a root whose shave gives another graph is an error,
// not a seed.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    admitted: { type: "string", default: join(here, "admitted.json") },
    work: { type: "string", default: join(tmpdir(), "yakcc-starter-seed") },
    cli: {
      type: "string",
      default: resolve(here, "..", "..", "packages", "cli", "dist", "bin.js"),
    },
  },
});
const out = positionals[0];
if (!out) {
  console.error(
    "usage: build-seed.mjs <out.sqlite> [--admitted <file>] [--work <dir>] [--cli <bin.js>]",
  );
  process.exit(2);
}

const { roots } = JSON.parse(readFileSync(values.admitted, "utf8"));
const packages = [...new Map(roots.map((r) => [r.package, r.integrity])).entries()];
const work = resolve(values.work);
rmSync(work, { recursive: true, force: true });
const project = join(work, "project");
mkdirSync(project, { recursive: true });
writeFileSync(join(project, ".yakccrc.json"), '{"mode":"local"}\n');
const env = { ...process.env, YAKCC_SPLIT_MODULES: "1" };
const yakcc = (args) =>
  spawnSync(process.execPath, [values.cli, ...args], {
    cwd: project,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
const must = (r, what) => {
  if (r.status !== 0)
    throw new Error(`${what}: exit ${r.status}\n${(r.stderr || r.stdout).slice(-2000)}`);
};
must(yakcc(["registry", "init"]), "registry init");

for (const [pkg, integrity] of packages) {
  const at = pkg.lastIndexOf("@");
  const name = pkg.slice(0, at);
  const version = pkg.slice(at + 1);
  const url = `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${pkg}: ${url} answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (got !== integrity) throw new Error(`${pkg}: integrity ${got} is not the pinned ${integrity}`);
  const dir = join(work, "pkgs", pkg.replace("/", "__"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.tgz"), bytes);
  const tar = spawnSync("tar", ["-xzf", "package.tgz"], { cwd: dir, encoding: "utf8" });
  if (tar.status !== 0) throw new Error(`${pkg}: tar: ${tar.stderr}`);
  const top = readdirSync(dir).filter((f) => f !== "package.tgz");
  const root = join(dir, top.length === 1 ? top[0] : "package");
  const t0 = Date.now();
  must(yakcc(["shave", root]), `${pkg}: shave`);
  console.log(`${pkg}: shaved in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

// Prune the catalog to the admitted roots, and check each against its lock entry.
const registry = join(project, ".yakcc", "registry.sqlite");
const db = new DatabaseSync(registry);
const want = new Map(roots.map((r) => [r.root, r]));
const rows = db.prepare("SELECT rowid, pkg, id, graph_root FROM root_names").all();
const kept = new Set();
const drop = db.prepare("DELETE FROM root_names WHERE rowid = ?");
const wrong = [];
for (const row of rows) {
  const unversioned = `${row.pkg.slice(0, row.pkg.lastIndexOf("@"))}/${row.id}`;
  const entry = want.get(unversioned);
  if (entry === undefined || entry.package !== row.pkg) {
    drop.run(row.rowid);
    continue;
  }
  const locked = entry.lock.roots.find((r) => r.root === entry.root);
  if (locked !== undefined && locked.graphRoot !== row.graph_root)
    wrong.push(`${entry.root}: graph ${row.graph_root} (locked ${locked.graphRoot})`);
  kept.add(entry.root);
}
db.close();
const missing = roots.map((r) => r.root).filter((r) => !kept.has(r));
if (missing.length > 0 || wrong.length > 0) {
  for (const m of missing) console.error(`missing: ${m}`);
  for (const w of wrong) console.error(`wrong graph: ${w}`);
  process.exit(1);
}
mkdirSync(dirname(resolve(out)), { recursive: true });
copyFileSync(registry, out);
console.log(`${kept.size} admitted roots from ${packages.length} packages -> ${out}`);
