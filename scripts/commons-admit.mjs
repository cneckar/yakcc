#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Admission by DEC-COMMONS-BREADTH-001 (#2130): the candidates in commons/candidates.json, in rank
// order, each installed from npm at its exact version into commons/install (its lockfile pins every
// package's integrity) and shaved, then each dependency not yet shaved, as a package of its own. A
// candidate goes in when at most MAX_REFUSED of the roots the shave names in it have no graph.
// Admission stops at TAKE packages or at the budget. Writes the round's record and the install
// manifest and lockfile the nightly installs from (`npm ci`, then scripts/commons-shave.mjs).
//
//   node scripts/commons-admit.mjs --into <seed|commons> [--take 50] [--budget-seconds 1800]
//     [--budget-bytes N]
//
// --into seed: into commons/install and commons/admitted.json, under the seed's 25 MB budget.
// --into commons: into commons/install-commons and commons/admitted-commons.json, from the first
// candidate the seed's round neither admitted nor refused, with no byte budget (the owner, #2130:
// the seed stays small, breadth is stored in the commons); each package's bytes are reported. The C
// libraries' measured seconds (commons/c-libraries.json) come off its time budget, since the same
// nightly step shaves them.
//
// Shaves with YAKCC_AIRGAP=1 and offline embeddings: the shave's own time, not the nightly's,
// which also embeds; the nightly's cost is measured there.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const commons = join(repo, "commons");
export const ROUNDS = {
  seed: { install: "install", record: "admitted.json", budgetBytes: 25_000_000 },
  commons: {
    install: "install-commons",
    record: "admitted-commons.json",
    budgetBytes: Number.POSITIVE_INFINITY,
  },
};
let install = join(commons, "install");
const cli = join(repo, "packages/cli/dist/bin.js");
export const MAX_REFUSED = 0.2;

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

/** The roots a shave named and how many have a graph, from its report. */
export function rootsOf(out) {
  const m = /roots: (\d+) named \(\d+ exported, (\d+) with a graph\)/.exec(out);
  return m === null ? null : { named: Number(m[1]), withGraph: Number(m[2]) };
}

/** Why a package's shave does not admit it. */
export function refusal({ roots, code, out }) {
  return roots === null || roots.named === 0
    ? `the shave named no roots (exit ${code}): ${out.trim().split("\n").slice(-2).join(" | ").slice(0, 300)}`
    : `${roots.named - roots.withGraph} of ${roots.named} roots have no graph`;
}

/** Whether a package's shave admits it: some roots named, at most MAX_REFUSED of them with no graph. */
export function admits(roots) {
  return (
    roots !== null &&
    roots.named > 0 &&
    (roots.named - roots.withGraph) / roots.named <= MAX_REFUSED
  );
}

function shave(dir, registry) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [cli, "shave", dir, "--offline", "--registry", registry], {
    encoding: "utf8",
    env: { ...process.env, YAKCC_AIRGAP: "1" },
    timeout: 1_800_000,
    maxBuffer: 1 << 26,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { code: r.status, out, seconds: (Date.now() - t0) / 1000, roots: rootsOf(out) };
}

function npm(args) {
  const r = spawnSync("npm", args, { cwd: install, encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`npm ${args.join(" ")}: ${(r.stderr ?? "").slice(-800)}`);
}

const size = (p) => (existsSync(p) ? statSync(p).size : 0);
const registrySize = (r) => size(r) + size(`${r}-wal`);

/** The shave seconds measured for the C libraries the commons' nightly step shaves too. */
export function cLibrarySeconds(list) {
  return (list?.libraries ?? []).reduce((t, l) => t + (l.measured?.seconds ?? 0), 0);
}

/** The candidates a commons round takes: those the seed's round neither admitted nor refused. */
export function afterSeed(list, seedRecord) {
  const decided = new Set(
    [...(seedRecord?.admitted ?? []), ...(seedRecord?.refused ?? [])].map((p) => p.name),
  );
  return list.filter((c) => !decided.has(c.name));
}

function main() {
  const into = arg("--into", null);
  const round = ROUNDS[into];
  if (round === undefined) throw new Error("--into seed or --into commons is required");
  install = join(commons, round.install);
  const take = Number(arg("--take", "50"));
  // The nightly's commons step also shaves the C libraries: their measured time comes off the 30
  // minutes, so the step as a whole stays in them.
  const reserved =
    into === "commons"
      ? cLibrarySeconds(JSON.parse(readFileSync(join(commons, "c-libraries.json"), "utf8")))
      : 0;
  const budgetSeconds = Number(arg("--budget-seconds", "1800")) - reserved;
  const budgetBytes = Number(arg("--budget-bytes", String(round.budgetBytes)));
  const candidates = JSON.parse(readFileSync(join(commons, "candidates.json"), "utf8"));
  const { queriedAt } = candidates;
  const list =
    into === "commons"
      ? afterSeed(candidates.list, JSON.parse(readFileSync(join(commons, "admitted.json"), "utf8")))
      : candidates.list;
  const work = arg("--work", join(repo, "tmp", "commons-admit"));
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const registry = join(work, "registry.sqlite");
  rmSync(install, { recursive: true, force: true });
  mkdirSync(install, { recursive: true });
  const manifest = {
    name: "yakcc-commons",
    private: true,
    description: `DEC-COMMONS-BREADTH-001, stored in the ${into}`,
    dependencies: {},
  };
  const save = () =>
    writeFileSync(join(install, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  save();

  const shaved = new Set(); // node_modules paths already shaved, by path@version
  const admitted = [];
  const refused = [];
  let seconds = 0;
  let stoppedBy = null;
  let next = null; // the candidate that did not fit, when the budget stopped admission
  let registryBytes = 0; // after the last package admitted
  for (const c of list) {
    if (admitted.length >= take) {
      stoppedBy = `${take} packages`;
      break;
    }
    const before = { manifest: { ...manifest.dependencies }, bytes: registrySize(registry) };
    manifest.dependencies[c.name] = c.version;
    save();
    npm(["install", "--no-audit", "--no-fund", "--ignore-scripts", "--package-lock-only"]);
    npm(["ci", "--no-audit", "--no-fund", "--ignore-scripts"]);
    const lock = JSON.parse(readFileSync(join(install, "package-lock.json"), "utf8"));
    const own = shave(join(install, "node_modules", c.name), registry);
    process.stderr.write(
      `${c.rank}. ${c.name}@${c.version}: ${own.roots ? `${own.roots.withGraph}/${own.roots.named} roots with a graph` : "no roots"}, ${own.seconds.toFixed(0)} s\n`,
    );
    if (!admits(own.roots)) {
      refused.push({
        rank: c.rank,
        name: c.name,
        version: c.version,
        roots: own.roots,
        reason: refusal(own),
      });
      manifest.dependencies = before.manifest;
      save();
      continue;
    }
    // Its dependencies, each a package of its own, so the package's requires link to them.
    const deps = [];
    let depSeconds = 0;
    for (const [path, entry] of Object.entries(lock.packages ?? {})) {
      if (path === "" || entry.dev) continue;
      const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
      const key = `${path}@${entry.version}`;
      if (Object.hasOwn(manifest.dependencies, name) && path === `node_modules/${name}`) {
        shaved.add(key);
        continue;
      }
      if (shaved.has(key)) continue;
      shaved.add(key);
      const d = shave(join(install, path), registry);
      depSeconds += d.seconds;
      deps.push({
        name,
        version: entry.version,
        path,
        licence: entry.license ?? null,
        roots: d.roots,
        seconds: Math.round(d.seconds),
      });
    }
    // The budget is a cap: a package whose shave takes the total past it is rolled back, and
    // admission stops there, since the order is fixed (DEC-COMMONS-BREADTH-001).
    const over =
      seconds + own.seconds + depSeconds > budgetSeconds
        ? `${budgetSeconds} s of shave`
        : registrySize(registry) > budgetBytes
          ? `${budgetBytes} bytes of registry`
          : null;
    if (over !== null) {
      stoppedBy = over;
      next = {
        rank: c.rank,
        name: c.name,
        version: c.version,
        roots: own.roots,
        seconds: Math.round(own.seconds + depSeconds),
        registryBytesAdded: registrySize(registry) - before.bytes,
      };
      registryBytes = before.bytes;
      manifest.dependencies = before.manifest;
      save();
      npm(["install", "--no-audit", "--no-fund", "--ignore-scripts", "--package-lock-only"]);
      break;
    }
    const entry = lock.packages[`node_modules/${c.name}`];
    shaved.add(`node_modules/${c.name}@${c.version}`);
    seconds += own.seconds + depSeconds;
    registryBytes = registrySize(registry);
    admitted.push({
      rank: c.rank,
      name: c.name,
      version: c.version,
      integrity: entry?.integrity ?? null,
      category: c.category,
      licence: c.licence,
      roots: own.roots,
      seconds: Math.round(own.seconds),
      dependencies: deps,
      registryBytesAdded: registrySize(registry) - before.bytes,
    });
  }

  writeFileSync(
    join(commons, round.record),
    `${JSON.stringify(
      {
        rule: "DEC-COMMONS-BREADTH-001",
        storedIn: into,
        ...(reserved > 0 ? { reservedSeconds: { cLibraries: reserved } } : {}),
        candidates: `candidates.json (queried ${queriedAt})`,
        admittedAt: new Date().toISOString(),
        maxRefused: MAX_REFUSED,
        stoppedBy,
        shaveSeconds: Math.round(seconds),
        registryBytes,
        next,
        admitted,
        refused,
      },
      null,
      1,
    )}\n`,
  );
  rmSync(join(install, "node_modules"), { recursive: true, force: true });
  process.stderr.write(
    `${admitted.length} admitted, ${refused.length} refused; ${Math.round(seconds)} s of shave, ${registryBytes} bytes${stoppedBy ? `; stopped by ${stoppedBy}${next ? ` at ${next.name}@${next.version}` : ""}` : ""}\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
