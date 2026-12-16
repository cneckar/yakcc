#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The commons' admitted packages shaved into a registry (DEC-COMMONS-BREADTH-001, #2130): installed
// with `npm ci` from commons/install (its lockfile pins each package's integrity, so what is shaved
// is what was admitted), then each package in the lockfile shaved as a package of its own, the
// admitted ones and their dependencies, so each package's requires link to the others.
//
//   node scripts/commons-shave.mjs --registry <path> [--summary <file>]
//
// The nightly runs it after the bootstrap, into the seed, until the hosted commons takes them
// (#1886). A package whose shave fails is reported and the rest go on; the exit code is 1 only
// when none is stored.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const install = join(repo, "commons", "install");
const cli = join(repo, "packages/cli/dist/bin.js");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** The lockfile's runtime packages, admitted ones first, each by its install path. */
export function packagesOf(lock, admitted) {
  const all = Object.entries(lock.packages ?? {}).filter(([path, e]) => path !== "" && !e.dev);
  const isAdmitted = ([path]) => admitted.some((n) => path === `node_modules/${n}`);
  return [...all.filter(isAdmitted), ...all.filter((p) => !isAdmitted(p))].map(([path, e]) => ({
    path,
    version: e.version,
  }));
}

function main() {
  const registry = arg("--registry");
  if (registry === undefined) throw new Error("usage: commons-shave.mjs --registry <path>");
  const ci = spawnSync("npm", ["ci", "--no-audit", "--no-fund", "--ignore-scripts"], {
    cwd: install,
    stdio: "inherit",
  });
  if (ci.status !== 0) throw new Error("npm ci in commons/install failed");
  const admitted = Object.keys(
    JSON.parse(readFileSync(join(install, "package.json"), "utf8")).dependencies ?? {},
  );
  const lock = JSON.parse(readFileSync(join(install, "package-lock.json"), "utf8"));
  const rows = [];
  const t0 = Date.now();
  for (const p of packagesOf(lock, admitted)) {
    const t = Date.now();
    const r = spawnSync(
      process.execPath,
      [cli, "shave", join(install, p.path), "--registry", registry],
      {
        encoding: "utf8",
        maxBuffer: 1 << 26,
      },
    );
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const roots = /roots: (\d+) named \(\d+ exported, (\d+) with a graph\)/.exec(out);
    rows.push({
      path: p.path,
      version: p.version,
      ok: r.status === 0,
      roots: roots ? `${roots[2]}/${roots[1]}` : "none",
      seconds: Math.round((Date.now() - t) / 1000),
    });
    console.log(
      `${p.path}@${p.version}: exit ${r.status}, ${rows.at(-1).roots} roots with a graph, ${rows.at(-1).seconds} s`,
    );
  }
  const stored = rows.filter((r) => r.ok).length;
  const summary = arg("--summary");
  if (summary !== undefined)
    appendFileSync(
      summary,
      [
        "## Commons packages (DEC-COMMONS-BREADTH-001)",
        "",
        `${stored} of ${rows.length} packages shaved in ${Math.round((Date.now() - t0) / 1000)} s (${admitted.length} admitted, the rest their dependencies).`,
        "",
        "| Package | Roots with a graph | Seconds | |",
        "|---|---|---|---|",
        ...rows.map(
          (r) =>
            `| \`${r.path.replace(/^node_modules\//, "")}@${r.version}\` | ${r.roots} | ${r.seconds} | ${r.ok ? "" : "failed"} |`,
        ),
        "",
      ].join("\n"),
    );
  if (stored === 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
