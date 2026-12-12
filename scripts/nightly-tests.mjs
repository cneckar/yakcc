#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * The whole test suite, one package after another (#1664).
 *
 * `pnpm -r test` starts every package's tests at once. On a hosted runner that starved the
 * machine: the first scheduled run lost its runner 12 minutes in and reported nothing. Here each
 * package runs alone, a failure does not stop the ones after it, each package's output is kept in
 * its own log, and the result is a table: which packages passed, which failed, how long each took.
 *
 *   node scripts/nightly-tests.mjs                 # every workspace package with a `test` script
 *   node scripts/nightly-tests.mjs --list          # print the packages (or, with --files, the files) only
 *   node scripts/nightly-tests.mjs --only a,b      # these packages (by name)
 *   node scripts/nightly-tests.mjs --except a,b    # every package but these
 *   node scripts/nightly-tests.mjs --files <pkg> [--shard i/n] [--not f,g] [--just f,g]
 *                                                  # one package, each test file in a run of its own;
 *                                                  # --not leaves files out of the shards, --just runs
 *                                                  # only the files named (paths from the package)
 *
 * `--files` is for a package whose test files are too heavy to share a machine. `packages/duc`
 * holds the whole-front-end sweeps (raise-c-*, raise-cpp-*, raise-turbofan-node, raise-llvm-std),
 * and vitest's default pool ran four at once: on 2026-12-07 the runner was shut down 13 minutes
 * into it. One file at a time cannot do that, a failure names its file, and `--shard i/n` takes
 * every n-th file so several jobs split the hours between them.
 * Environment: NIGHTLY_LOG_DIR (default nightly-logs), GITHUB_STEP_SUMMARY (the table is appended).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, openSync, readFileSync, statfsSync } from "node:fs";
import { freemem, totalmem } from "node:os";
import { join } from "node:path";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const argv = process.argv.slice(2);
const value = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const only = value("--only")?.split(",");
const except = value("--except")?.split(",") ?? [];
const filesOf = value("--files");
const notFiles = value("--not")?.split(",") ?? [];
const justFiles = value("--just")?.split(",");
const [shard, shards] = (value("--shard") ?? "1/1").split("/").map(Number);
if (!(Number.isInteger(shard) && Number.isInteger(shards) && shard >= 1 && shard <= shards)) {
  console.error(`--shard takes i/n with 1 <= i <= n, got ${value("--shard")}`);
  process.exit(2);
}

/** Workspace packages that have a `test` script, in pnpm's order. */
function packages() {
  const listed = JSON.parse(
    execFileSync("pnpm", ["ls", "-r", "--depth", "-1", "--json"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  return listed
    .filter((p) => p.path !== root)
    .filter((p) => {
      const scripts = JSON.parse(readFileSync(join(p.path, "package.json"), "utf8")).scripts ?? {};
      return typeof scripts.test === "string";
    })
    .map((p) => ({ name: p.name, dir: p.path }))
    .filter((p) => only === undefined || only.includes(p.name))
    .filter((p) => !except.includes(p.name));
}

/** One package's test files, as paths from the package's directory, this shard's share of them. */
function testFiles(pkg) {
  const listed = execFileSync("git", ["ls-files", "--", "*.test.ts", "*.test.mts", "*.test.mjs"], {
    cwd: pkg.dir,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean)
    .sort();
  if (justFiles !== undefined) {
    const unknown = justFiles.filter((f) => !listed.includes(f));
    if (unknown.length > 0) {
      console.error(`--just: not test files of ${pkg.name}: ${unknown.join(", ")}`);
      process.exit(2);
    }
    return justFiles;
  }
  // Every n-th file: heavy files sit together in the alphabet, and this spreads them.
  return listed.filter((f) => !notFiles.includes(f)).filter((_, i) => i % shards === shard - 1);
}

const what = filesOf === undefined ? "Package" : "Test file";
const heading = () =>
  filesOf === undefined
    ? "## Whole test suite, package by package"
    : `## ${filesOf}, file by file (shard ${shard} of ${shards})`;

/** Free disk under the repository and available memory, in GiB, for the annotation above. */
function resources() {
  const gib = (bytes) => (bytes / 2 ** 30).toFixed(1);
  let disk = "?";
  try {
    const st = statfsSync(root);
    disk = gib(st.bavail * st.bsize);
  } catch {
    // statfs is not everywhere; the memory figure still says something.
  }
  return `free disk ${disk} GiB, free memory ${gib(freemem())} of ${gib(totalmem())} GiB`;
}

/** The largest processes still running and /proc/meminfo's shared and kernel lines, on one line. */
function leftOver() {
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: "utf8" });
    return r.status === 0 ? r.stdout : "";
  };
  const ps = run("ps", ["-eo", "pid,ppid,rss,etimes,args", "--sort=-rss"])
    .split("\n")
    .slice(1, 7)
    .map((l) => l.trim().replace(/\s+/g, " ").slice(0, 160));
  const mem = run("grep", [
    "-E",
    "^(Shmem|Slab|SUnreclaim|Unevictable|AnonPages|Mlocked):",
    "/proc/meminfo",
  ])
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => l.replace(/\s+/g, " "));
  return `${resources()}; ${mem.join(", ")}; largest: ${ps.join(" | ")}`;
}

/** Terminal colour codes, which vitest writes into the log. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

const all = packages();
const filesPackage = filesOf === undefined ? undefined : all.find((p) => p.name === filesOf);
if (filesOf !== undefined && filesPackage === undefined) {
  console.error(`--files: no workspace package named ${filesOf} has a test script`);
  process.exit(2);
}
/** What to run: `{ name, dir, command }`, a package's tests or one test file's. */
const units =
  filesPackage === undefined
    ? all.map((p) => ({ name: p.name, dir: p.dir, command: ["pnpm", "run", "test"] }))
    : testFiles(filesPackage).map((file) => ({
        name: file,
        dir: filesPackage.dir,
        command: ["npx", "vitest", "run", file],
      }));
if (argv.includes("--list")) {
  for (const u of units) console.log(u.name);
  process.exit(0);
}

const logDir = join(root, process.env.NIGHTLY_LOG_DIR ?? "nightly-logs");
mkdirSync(logDir, { recursive: true });
const results = [];
for (const u of units) {
  const log = join(logDir, `${u.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.log`);
  const fd = openSync(log, "w");
  const started = Date.now();
  // Said before the file starts, as an annotation: when a runner is lost its log is lost with
  // it, and the last annotation is then the only record of what was running and on how much.
  console.log(`::notice title=starting ${u.name}::${resources()}`);
  const freeBefore = freemem();
  console.log(`::group::${u.name}`);
  const [cmd, ...args] = u.command;
  const r = spawnSync(cmd, args, { cwd: u.dir, stdio: ["ignore", fd, fd] });
  const seconds = Math.round((Date.now() - started) / 1000);
  const text = readFileSync(log, "utf8");
  // The end of the log is where vitest names what failed.
  console.log(text.split("\n").slice(-40).join("\n"));
  console.log("::endgroup::");
  const outcome =
    r.status === 0 ? "pass" : r.signal ? `killed (${r.signal})` : `fail (exit ${r.status})`;
  const plain = text.replace(ANSI, "");
  const tests = /^\s*Tests\s+(.+)$/m.exec(plain)?.[1]?.trim() ?? "";
  results.push({ name: u.name, outcome, seconds, tests });
  console.log(`${r.status === 0 ? "PASS" : "FAIL"} ${u.name} in ${seconds}s ${tests}`);
  // A file after which more than 2 GiB stays unavailable (#1896: 12 GiB after c-evidence, on the
  // runner only): what still holds it, the largest processes left and the kernel's own share.
  if (freeBefore - freemem() > 2 * 2 ** 30)
    console.log(`::warning title=memory not returned after ${u.name}::${leftOver()}`);
  // Written as it goes: a runner that dies mid-run has still reported what finished.
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `${results.length === 1 ? `${heading()}\n\n| ${what} | Outcome | Time | Tests |\n|---|---|---|---|\n` : ""}| \`${u.name}\` | ${outcome === "pass" ? "pass" : `**${outcome}**`} | ${seconds} s | ${tests} |\n`,
    );
}

const failed = results.filter((r) => r.outcome !== "pass");
console.log(
  `\n${results.length - failed.length} of ${results.length} pass${failed.length ? `; failed: ${failed.map((r) => r.name).join(", ")}` : ""}`,
);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `\n**${results.length - failed.length} of ${results.length} pass.**\n`,
  );
process.exit(failed.length === 0 ? 0 : 1);
