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
 *   node scripts/nightly-tests.mjs --list          # print the packages only
 *   node scripts/nightly-tests.mjs --only a,b      # these packages (by name)
 * Environment: NIGHTLY_LOG_DIR (default nightly-logs), GITHUB_STEP_SUMMARY (the table is appended).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1]?.split(",") : undefined;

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
    .filter((p) => only === undefined || only.includes(p.name));
}

/** Terminal colour codes, which vitest writes into the log. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

const all = packages();
if (argv.includes("--list")) {
  for (const p of all) console.log(p.name);
  process.exit(0);
}

const logDir = join(root, process.env.NIGHTLY_LOG_DIR ?? "nightly-logs");
mkdirSync(logDir, { recursive: true });
const results = [];
for (const p of all) {
  const log = join(logDir, `${p.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.log`);
  const fd = openSync(log, "w");
  const started = Date.now();
  console.log(`::group::${p.name}`);
  const r = spawnSync("pnpm", ["run", "test"], { cwd: p.dir, stdio: ["ignore", fd, fd] });
  const seconds = Math.round((Date.now() - started) / 1000);
  const text = readFileSync(log, "utf8");
  // The end of the log is where vitest names what failed.
  console.log(text.split("\n").slice(-40).join("\n"));
  console.log("::endgroup::");
  const outcome =
    r.status === 0 ? "pass" : r.signal ? `killed (${r.signal})` : `fail (exit ${r.status})`;
  const plain = text.replace(ANSI, "");
  const tests = /^\s*Tests\s+(.+)$/m.exec(plain)?.[1]?.trim() ?? "";
  results.push({ name: p.name, outcome, seconds, tests });
  console.log(`${r.status === 0 ? "PASS" : "FAIL"} ${p.name} in ${seconds}s ${tests}`);
}

const failed = results.filter((r) => r.outcome !== "pass");
const table = [
  `## Whole test suite: ${results.length - failed.length} of ${results.length} packages pass`,
  "",
  "| Package | Outcome | Time | Tests |",
  "|---|---|---|---|",
  ...results.map(
    (r) =>
      `| \`${r.name}\` | ${r.outcome === "pass" ? "pass" : `**${r.outcome}**`} | ${r.seconds} s | ${r.tests} |`,
  ),
  "",
].join("\n");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
process.exit(failed.length === 0 ? 0 : 1);
