#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// website/scripts/current-numbers.mjs: the page of current numbers (#2346, track A item 3).
//
// For each claim the release makes (the exit criteria of #2345), the bar, the latest result, its
// date and where it comes from, misses included. Nothing here is typed in as a result: each comes
// from a committed results file, or from the latest run on main of the CI job that measures it
// (the ship gate's joined report, a workflow's conclusion). A claim nothing measures yet says so.
// A results file this script cannot read stops it: it does not guess.
//
//   node website/scripts/current-numbers.mjs [--out <file>]
//
// CI's results are read with `gh api` (signed in, or GH_TOKEN in CI). If they cannot be read the
// CI rows say so,
// and with NUMBERS_REQUIRE_CI=1 (the deploy) that is an error instead.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SLUG = "cneckar/yakcc";
const ISSUE = (n) => `https://github.com/${SLUG}/issues/${n}`;
const BLOB = (p) => `https://github.com/${SLUG}/blob/main/${p}`;
const out = (() => {
  const i = process.argv.indexOf("--out");
  return i >= 0 ? process.argv[i + 1] : join(REPO, "website/src/data/numbers.json");
})();
const requireCi = process.env.NUMBERS_REQUIRE_CI === "1";

const readJson = (p) => JSON.parse(readFileSync(join(REPO, p), "utf8"));
/** The date of the commit that last changed a committed file (its result's date). */
const committed = (p) => {
  try {
    return execFileSync("git", ["log", "-1", "--format=%cs", "--", p], {
      cwd: REPO,
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
};

/** A GitHub REST read, through `gh` (signed in, or GH_TOKEN in CI). */
async function gh(path, { raw = false } = {}) {
  const body = execFileSync("gh", ["api", `repos/${SLUG}/${path}`], {
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return raw ? body : JSON.parse(body.toString("utf8"));
}

/** One file out of a zip archive (an Actions artifact), by name. */
function unzipOne(buf, name) {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-numbers-"));
  try {
    writeFileSync(join(dir, "a.zip"), buf);
    return execFileSync("unzip", ["-p", join(dir, "a.zip"), name], { maxBuffer: 1 << 28 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The latest completed run on main of a workflow, with its jobs. */
async function latestMain(workflow) {
  const runs = await gh(
    `actions/workflows/${workflow}/runs?branch=main&status=completed&per_page=10`,
  );
  const run = runs.workflow_runs.find((r) => r.conclusion !== "cancelled");
  if (!run) throw new Error(`${workflow}: no completed run on main`);
  return run;
}

/** The ship gate's joined report from the latest run on main that has one. */
async function latestGate() {
  const runs = await gh(
    "actions/workflows/ship-gate.yml/runs?branch=main&status=completed&per_page=10",
  );
  for (const run of runs.workflow_runs) {
    const { artifacts } = await gh(`actions/runs/${run.id}/artifacts`);
    const art = artifacts.find((a) => /^ship-gate-\d+$/.test(a.name) && !a.expired);
    if (!art) continue;
    const zip = await gh(`actions/artifacts/${art.id}/zip`, { raw: true });
    const report = JSON.parse(unzipOne(zip, "ship-gate.json").toString("utf8"));
    const steps = new Map(report.results.map((s) => [s.id, s]));
    return { run, steps };
  }
  throw new Error("no ship-gate run on main has its joined report");
}

const day = (iso) => iso.slice(0, 10);
const stepRow = (gate, id) => {
  const s = gate.steps.get(id);
  if (!s) throw new Error(`the ship gate's report has no step ${id}`);
  return { pass: s.outcome === "pass", text: s.detail, step: id };
};

let gate;
const ci = {};
let ciError;
try {
  gate = await latestGate();
  for (const w of ["v0-release-smoke.yml", "nightly.yml", "bootstrap.yml"])
    ci[w] = await latestMain(w);
} catch (e) {
  ciError = (e.stderr?.toString().trim() || e.message).split("\n")[0];
}
if (ciError && requireCi) {
  console.error(`current-numbers: CI's results were not read: ${ciError}`);
  process.exit(1);
}
const gateSource = gate
  ? { label: `ship gate, main ${gate.run.head_sha.slice(0, 8)}`, url: gate.run.html_url }
  : undefined;
const notRead = {
  state: "not read",
  result: `CI's results were not read in this build (${ciError}).`,
};

const rows = [];
const row = (r) => rows.push(r);

// 1. Fresh-install parity.
{
  const base = {
    criterion: "1",
    claim: "Fresh-install parity",
    bar: "In an empty directory on macOS, Linux and Windows, `npx @yakcc/cli init` installs the build; `--version`, `mcp`, `emit` and `roots` work.",
  };
  if (!gate) row({ ...base, ...notRead });
  else {
    const p = stepRow(gate, "fresh-install-parity");
    const smoke = ci["v0-release-smoke.yml"];
    const jobs = (await gh(`actions/runs/${smoke.id}/jobs?per_page=50`)).jobs.filter((j) =>
      j.name.startsWith("packed-install"),
    );
    const os = jobs.map(
      (j) => `${j.name.replace(/^packed-install \((.*)\)$/, "$1")} ${j.conclusion}`,
    );
    const allOs = jobs.length === 3 && jobs.every((j) => j.conclusion === "success");
    row({
      ...base,
      state: p.pass && allOs ? "met" : "not met",
      result: `Ship gate: ${p.pass ? "pass" : "fail"}. Install smoke: ${os.join(", ")}.`,
      date: day(smoke.created_at),
      source: { label: "install smoke, main", url: smoke.html_url },
    });
  }
}

// 2. Resilient start.
{
  const base = {
    criterion: "2",
    claim: "Resilient start",
    bar: "With the commons refused or never answering, `init` exits 0 within 90 s with the starter pack; then an `--airgapped` query returns an atom with no connection attempted.",
  };
  if (!gate) row({ ...base, ...notRead });
  else {
    const s = stepRow(gate, "init-commons-unreachable");
    row({
      ...base,
      state: s.pass ? "met" : "not met",
      result: s.text,
      date: day(gate.run.created_at),
      source: gateSource,
    });
  }
}

// 3. Green CI on main.
{
  const base = {
    criterion: "3",
    claim: "Green CI on main",
    bar: "The install smoke, the nightly, the ship gate and `bootstrap --verify`, green on main.",
  };
  if (!gate) row({ ...base, ...notRead });
  else {
    const runs = [
      ["install smoke", ci["v0-release-smoke.yml"]],
      ["nightly", ci["nightly.yml"]],
      ["ship gate", gate.run],
      ["bootstrap --verify", ci["bootstrap.yml"]],
    ];
    row({
      ...base,
      state: runs.every(([, r]) => r.conclusion === "success") ? "met" : "not met",
      result: runs.map(([n, r]) => `${n} ${r.conclusion} (${day(r.created_at)})`).join("; "),
      date: day(runs.map(([, r]) => r.created_at).sort()[0]),
      source: {
        label: "Actions, main",
        url: `https://github.com/${SLUG}/actions?query=branch%3Amain`,
      },
    });
  }
}

// 4. Latency.
{
  const base = {
    criterion: "4",
    claim: "Lookup latency",
    bar: "On CI, warm, over at least 200 lookups against the starter registry: the compact lookup's p95 at most 300 ms; a lookup that runs candidates at most 5 s p95. The first lookup of a new session at most 5 s.",
  };
  if (!gate) row({ ...base, ...notRead });
  else {
    const l = stepRow(gate, "lookup-latency");
    const f = stepRow(gate, "first-lookup");
    row({
      ...base,
      state: l.pass && f.pass ? "met" : "not met",
      result: `${l.text}. First lookup: ${f.text}.`,
      date: day(gate.run.created_at),
      source: gateSource,
    });
  }
}

// 5. Autonomous lift, on the shipped stack (B25).
{
  const dir = "bench/B25-held-out-lift/results";
  if (existsSync(join(REPO, dir)))
    throw new Error(
      `${dir} exists: teach current-numbers.mjs to read it before the page says it is not measured`,
    );
  row({
    criterion: "5",
    claim: "Autonomous lift, on the shipped stack",
    bar: "On tasks written after the stack is frozen, small model, no forced prompting: job rate at least 0.85; parity with reuse holds; where there is nothing to reuse, at most 1.05× a plain session's cost.",
    state: "not measured",
    result:
      "Not run yet on the shipped stack. Before the switch, on the benchmark registry: B18's job rate was 0.77, and on real work in existing repositories there was nothing to reuse (0 of 48 functions over five repositories).",
    source: { label: "B25", url: BLOB("bench/B25-held-out-lift/README.md") },
  });
}

// 6. Clean output.
{
  const base = {
    criterion: "6",
    claim: "Clean, readable output",
    bar: "Every starter atom's emitted TypeScript passes `tsc --strict`, imports nothing, is formatted and carries its provenance header; and a person who did not write it approves it in review.",
  };
  if (!gate) row({ ...base, ...notRead });
  else {
    const e = stepRow(gate, "starter-pack-emit");
    row({
      ...base,
      state: "not met",
      result: `Emits and type-checks: ${e.text}. Readable and approved in review: not yet; the emitted code is not what a person writes.`,
      date: day(gate.run.created_at),
      source: { label: "#2348", url: ISSUE(2348) },
    });
  }
}

// 7. Outside use.
row({
  criterion: "7",
  claim: "Outside use",
  bar: "One developer outside the authors goes from `init` to a merged pull request with the agent.",
  state: "not measured",
  result: "Not started.",
  source: { label: "#2432", url: ISSUE(2432) },
});

// The starter pack's size, from its lock.
{
  const p = "bench/starter-pack/admitted.json";
  const a = readJson(p);
  const roots = a.roots.length;
  const packages = new Set(a.roots.map((r) => r.package)).size;
  row({
    criterion: "",
    claim: "Starter pack",
    bar: "200 to 500 admitted atoms, each shaved from real licensed source, pinned by hash, property-tested.",
    state: roots >= 200 ? "met" : "not met",
    result: `${roots} roots from ${packages} packages.`,
    date: committed(p),
    source: { label: p, url: BLOB(p) },
  });
}

// Emit on packages nobody tuned for (#2128).
{
  const p = "bench/load-purity-census/emit-path.json";
  const rowsOf = readJson(p);
  const inScope = rowsOf.filter((r) => !String(r.verdict).startsWith("out of scope"));
  const same = inScope.filter((r) => r.verdict === "runs the same").length;
  row({
    criterion: "",
    claim: "Emit on held-out packages",
    bar: "No bar set for this release; reported as it stands.",
    state: "reported",
    result: `${same} of ${inScope.length} run the same as the package.`,
    date: committed(p),
    source: { label: p, url: BLOB(p) },
  });
}

const version = readJson("packages/cli/package.json").version;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `${JSON.stringify({ version, generated: new Date().toISOString(), ci: ciError ? { error: ciError } : { gate: gateSource }, rows }, null, 2)}\n`,
);
console.log(
  `current-numbers: ${rows.length} rows -> ${out}${ciError ? ` (CI not read: ${ciError})` : ""}`,
);
