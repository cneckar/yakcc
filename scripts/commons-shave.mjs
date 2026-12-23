#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The commons' packages shaved into a registry (DEC-COMMONS-BREADTH-001, #2130), by where the owner
// decided they are stored (2026-12-16): the seed stays small, and breadth lives in the commons.
//
//   --into seed     the packages commons/install pins (chalk and commander), into the seed.
//   --into commons  the packages commons/install-commons pins (admitted after them), and each C
//                   library in commons/c-libraries.json (#2130 ask 5), into a registry of their own
//                   that the nightly feeds to the commons and never ships as the seed.
//
// An install is set up with `npm ci` from its lockfile (which pins each package's integrity, so what
// is shaved is what was admitted), then each package in the lockfile is shaved as a package of its
// own, the admitted ones and their dependencies, so each package's requires link to the others. A C
// library's vendored sources are shaved as one unit, with the licence the list gives, since a C
// library has no package.json to declare it.
//
//   node scripts/commons-shave.mjs --into <seed|commons> --registry <path> [--c-registry <path>]
//                                  [--summary <file>]
//
// With --c-registry, the C libraries are shaved into that registry instead, so they can be fed to
// the commons after every TypeScript package (the steward, #2306 12-23 10:40: C shaving is deferred
// by the plan; what is already shaved goes when there is time left, not before, and does not set
// the pace of the push).
//
// A package whose shave fails is reported and the rest go on; the exit code is 1 only when nothing
// was to be shaved or none is stored.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Where each set's npm packages are pinned. */
export const INSTALLS = { seed: "install", commons: "install-commons" };
const cli = join(repo, "packages/cli/dist/bin.js");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** What a shave printed of what it stored: the named roots with a graph, or a C unit's functions. */
export function storedOf(out) {
  const roots = /roots: (\d+) named \(\d+ exported, (\d+) with a graph\)/.exec(out);
  if (roots) return `${roots[2]}/${roots[1]} roots with a graph`;
  const c = /functions: (\d+) seen, \d+ raised, (\d+) stored/.exec(out);
  return c ? `${c[2]}/${c[1]} functions stored` : "none";
}

/**
 * What to shave for a C library of the list: its directory, or, when it names include directories,
 * a compile database for its `.c` files with them, in a directory named after the library (the
 * package name a compile database's shave takes).
 */
export function cUnitOf(lib, repoRoot, work = join(tmpdir(), "yakcc-commons-c")) {
  const dir = join(repoRoot, lib.path);
  if (!lib.include?.length) return dir;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".c"))
    .sort();
  const at = join(work, lib.name);
  mkdirSync(at, { recursive: true });
  const db = join(at, "compile_commands.json");
  const flags = lib.include.map((i) => `-I${join(repoRoot, i)}`);
  writeFileSync(
    db,
    `${JSON.stringify(
      files.map((f) => ({
        directory: dir,
        file: join(dir, f),
        arguments: ["clang", "-c", ...flags, f],
      })),
      null,
      1,
    )}\n`,
  );
  return db;
}

/** The lockfile's runtime packages, admitted ones first, each by its install path. */
export function packagesOf(lock, admitted) {
  const all = Object.entries(lock.packages ?? {}).filter(([path, e]) => path !== "" && !e.dev);
  const isAdmitted = ([path]) => admitted.some((n) => path === `node_modules/${n}`);
  return [...all.filter(isAdmitted), ...all.filter((p) => !isAdmitted(p))].map(([path, e]) => ({
    path,
    version: e.version,
  }));
}

/**
 * Each shave's registry, in order: every npm package into `registry`, then each C library into
 * `cRegistry` (the same registry when none is given), after all of them.
 */
export function shavePlan(npmPackages, cLibraries, registry, cRegistry = registry) {
  return [
    ...npmPackages.map((p) => ({ kind: "npm", item: p, into: registry })),
    ...cLibraries.map((c) => ({ kind: "c", item: c, into: cRegistry })),
  ];
}

function main() {
  const registry = arg("--registry");
  const into = arg("--into");
  if (registry === undefined || !Object.hasOwn(INSTALLS, into ?? ""))
    throw new Error("usage: commons-shave.mjs --into <seed|commons> --registry <path>");
  const install = join(repo, "commons", INSTALLS[into]);
  const npmPackages = [];
  let admitted = [];
  if (existsSync(join(install, "package.json"))) {
    const ci = spawnSync("npm", ["ci", "--no-audit", "--no-fund", "--ignore-scripts"], {
      cwd: install,
      stdio: "inherit",
    });
    if (ci.status !== 0) throw new Error(`npm ci in commons/${INSTALLS[into]} failed`);
    admitted = Object.keys(
      JSON.parse(readFileSync(join(install, "package.json"), "utf8")).dependencies ?? {},
    );
    const lock = JSON.parse(readFileSync(join(install, "package-lock.json"), "utf8"));
    npmPackages.push(...packagesOf(lock, admitted));
  }
  const cList = join(repo, "commons", "c-libraries.json");
  const cLibraries =
    into === "commons" && existsSync(cList)
      ? JSON.parse(readFileSync(cList, "utf8")).libraries
      : [];
  const rows = [];
  const t0 = Date.now();
  const shaveOne = (name, version, path, extra = [], into = registry) => {
    const t = Date.now();
    const r = spawnSync(process.execPath, [cli, "shave", path, "--registry", into, ...extra], {
      encoding: "utf8",
      maxBuffer: 1 << 26,
    });
    rows.push({
      name,
      version,
      ok: r.status === 0,
      stored: storedOf(`${r.stdout ?? ""}${r.stderr ?? ""}`),
      seconds: Math.round((Date.now() - t) / 1000),
    });
    console.log(
      `${name}@${version}: exit ${r.status}, ${rows.at(-1).stored}, ${rows.at(-1).seconds} s`,
    );
  };
  for (const { kind, item, into } of shavePlan(
    npmPackages,
    cLibraries,
    registry,
    arg("--c-registry"),
  ))
    if (kind === "npm")
      shaveOne(
        item.path.replace(/^node_modules\//, ""),
        item.version,
        join(install, item.path),
        [],
        into,
      );
    else shaveOne(item.name, item.version, cUnitOf(item, repo), ["--licence", item.licence], into);
  const stored = rows.filter((r) => r.ok).length;
  const summary = arg("--summary");
  if (summary !== undefined)
    appendFileSync(
      summary,
      [
        `## Commons packages into the ${into === "seed" ? "seed" : "commons' registry"} (DEC-COMMONS-BREADTH-001)`,
        "",
        `${stored} of ${rows.length} packages shaved in ${Math.round((Date.now() - t0) / 1000)} s (${admitted.length} admitted, their dependencies, and ${cLibraries.length} C ${cLibraries.length === 1 ? "library" : "libraries"}).`,
        "",
        "| Package | Stored | Seconds | |",
        "|---|---|---|---|",
        ...rows.map(
          (r) =>
            `| \`${r.name}@${r.version}\` | ${r.stored} | ${r.seconds} | ${r.ok ? "" : "failed"} |`,
        ),
        "",
      ].join("\n"),
    );
  if (rows.length === 0 || stored === 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
