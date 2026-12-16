#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// B22 stage 0 with more packages in the library (#2130 ask 6). No model. Stage 0 judges each root
// alone, so the base library's result is read from a stage 0 output (results/stage0.json, B18's 18
// packages) and only the added registry's named JavaScript roots are called: each from the package
// as installed (an npm install whose node_modules holds them, at the version the registry names),
// in the same B12 sandbox with the same globals. Per task, the passing roots are the union and the
// least is taken over it; each pair is classed as stage 0 classes it.
//   node harness/stage0-with.mjs --registry <commons.sqlite> --install <dir with node_modules> \
//     [--base results/stage0.json] [--out results/stage0-commons.json]
process.env.TZ = "UTC";

import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCallable } from "../../B12-need-to-code/harness/sandbox.mjs";
import { pairs, tasks } from "../tasks.mjs";
import { HOST_GLOBALS, catalogRoots, least, passes } from "./stage0.mjs";

const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A pair's supply class, as stage 0 gives it. */
export function supplyOf(floor, ceiling) {
  if (floor === null) return "no narrow root";
  if (ceiling !== null && floor.closureSize * 2 >= ceiling.closureSize) return "nothing tighter";
  return "tighter exists";
}

/** `name@version` (a scope kept) to its name and version; null for a package with no version. */
function nameVersion(pkg) {
  const at = pkg.lastIndexOf("@");
  return at > 0 ? { name: pkg.slice(0, at), version: pkg.slice(at + 1) } : null;
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
  const registry = arg("--registry");
  const install = arg("--install");
  if (!registry || !install) throw new Error("--registry and --install are required");
  const base = JSON.parse(readFileSync(join(bench, arg("--base", "results/stage0.json")), "utf8"));
  const out = arg("--out", null);

  // Each installed package as a directory of its own (a scoped one's name flattened), as the
  // sandbox resolves a relative require within the first directory under its root.
  const modules = join(tmpdir(), `b22-stage0-with-${process.pid}`);
  rmSync(modules, { recursive: true, force: true });
  mkdirSync(modules, { recursive: true });
  const linked = new Set();
  const added = [];
  const skipped = { noVersion: new Set(), notInstalled: new Set(), otherVersion: new Set() };
  for (const r of catalogRoots(registry)) {
    const pkg = r.id.slice(0, r.id.indexOf("/", r.id.startsWith("@") ? r.id.indexOf("/") + 1 : 0));
    const nv = nameVersion(pkg);
    if (nv === null) {
      skipped.noVersion.add(pkg);
      continue;
    }
    const dir = join(install, "node_modules", nv.name);
    if (!existsSync(join(dir, "package.json"))) {
      skipped.notInstalled.add(pkg);
      continue;
    }
    if (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version !== nv.version) {
      skipped.otherVersion.add(pkg);
      continue;
    }
    const file = r.id.slice(pkg.length + 1, r.id.lastIndexOf("#"));
    if (!linked.has(nv.name)) {
      symlinkSync(dir, join(modules, nv.name.replace("/", "__")), "dir");
      linked.add(nv.name);
    }
    // Under the install's node_modules, each package in its own directory, as B12's fixtures are.
    added.push({ ...r, sourceFile: join(nv.name.replace("/", "__"), file), dir, file });
  }
  const callable = new Map();
  const uncallable = {};
  for (const r of added) {
    const c = resolveCallable(r.sourceFile, r.name, {
      globals: HOST_GLOBALS,
      root: modules,
      defaultExport: r.name === basename(r.file).replace(/\.[cm]?[jt]s$/, ""),
    });
    if (c.callable) callable.set(r.id, c);
    else {
      const why = String(c.reason ?? "unknown").replace(/: .*/, "");
      uncallable[why] = (uncallable[why] ?? 0) + 1;
    }
  }
  console.log(
    `${added.length} added named roots, ${callable.size} callable; skipped packages: ${[...skipped.noVersion].join(", ") || "none"} (no version), ${[...skipped.notInstalled].join(", ") || "none"} (not installed), ${[...skipped.otherVersion].join(", ") || "none"} (other version)`,
  );
  console.log(`not callable: ${JSON.stringify(uncallable)}`);

  const byTask = {};
  for (const t of tasks) {
    const passing = added
      .filter((r) => callable.has(r.id) && passes(callable.get(r.id), t))
      .map((r) => ({ id: r.id, closureSize: r.closureSize, closureChars: r.closureChars }));
    const all = [...(base.tasks[t.id]?.passing ?? []), ...passing].sort(
      (a, b) => a.closureSize - b.closureSize || a.closureChars - b.closureChars,
    );
    byTask[t.id] = { added: passing, passing: all, least: least(all) };
    console.log(
      `${t.side.padEnd(6)} ${t.id.padEnd(24)} +${passing.length} pass; least ${byTask[t.id].least ? `${byTask[t.id].least.id} (${byTask[t.id].least.closureSize})` : "none"}`,
    );
  }
  const rows = pairs.map((p) => {
    const was = base.rows.find((r) => r.narrow === p.narrow.id);
    const floor = byTask[p.narrow.id].least;
    const ceiling = byTask[p.broad.id].least;
    // Whether the broad task's module also does the narrow one: as before when the ceiling is the
    // base library's; run when it is an added root.
    const ceilingDoesNarrow =
      ceiling === null
        ? null
        : callable.has(ceiling.id)
          ? passes(callable.get(ceiling.id), p.narrow)
          : (was?.ceilingDoesNarrow ?? null);
    const supply = supplyOf(floor, ceiling);
    return {
      family: p.family,
      broad: p.broad.id,
      narrow: p.narrow.id,
      floor,
      ceiling,
      ceilingDoesNarrow,
      ratio: floor && ceiling ? ceiling.closureSize / floor.closureSize : null,
      supply,
      before: {
        supply: was?.supply ?? null,
        floor: was?.floor ?? null,
        ceiling: was?.ceiling ?? null,
      },
      moved:
        supply !== was?.supply || floor?.id !== was?.floor?.id || ceiling?.id !== was?.ceiling?.id,
    };
  });
  for (const r of rows)
    console.log(
      `${r.family.padEnd(14)} ${r.before.supply} -> ${r.supply} | floor ${r.floor ? `${r.floor.closureSize} ${r.floor.id}` : "none"} | ceiling ${r.ceiling ? `${r.ceiling.closureSize} ${r.ceiling.id}` : "none"}${r.moved ? " | MOVED" : ""}`,
    );
  rmSync(modules, { recursive: true, force: true });
  if (out)
    writeFileSync(
      join(bench, out),
      `${JSON.stringify({ added: { roots: added.length, callable: callable.size, uncallable }, rows, tasks: byTask }, null, 2)}\n`,
    );
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
