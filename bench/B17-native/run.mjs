// SPDX-License-Identifier: Apache-2.0
// B17 native emission (#1660): each program built natively, its output checked against Node's, and
// its wall-clock, peak memory, startup, size and build time measured against Node running the same
// source and, where there is one, the same work hand-written in C. The bars are in README.md, fixed
// before the first run.
//
//   node bench/B17-native/run.mjs [--quick] [--typescript] [--target aarch64-linux] [--runs N] [--commit] [--no-libc]
//
// --no-libc builds as `yakcc build --native --no-libc` does (the runtime on system calls alone, and
// shaved, #2153); with YAKCC_SHAVED_RUNTIME=0 in the environment that runtime is clang's compile of
// it, as before the switch. The results file is named for both.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { arch, cpus, platform, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");
const { values: flags } = parseArgs({
  options: {
    quick: { type: "boolean", default: false },
    typescript: { type: "boolean", default: false },
    target: { type: "string", default: "x86_64-linux" },
    runs: { type: "string" },
    commit: { type: "boolean", default: false },
    "no-libc": { type: "boolean", default: false },
  },
});
const quick = flags.quick === true;
const target = flags.target;
const host = target === "x86_64-linux";
const noLibc = flags["no-libc"] === true;
const shaved = noLibc && process.env.YAKCC_SHAVED_RUNTIME !== "0";
/** The runtime the programs are built on: the default (with a C library) has no suffix. */
const variant = noLibc ? (shaved ? "-nolibc-shaved" : "-nolibc") : "";
/** The build in words, for the summary's heading: the three are told apart in one run's summary. */
const buildName = noLibc
  ? shaved
    ? "no C library, runtime shaved"
    : "no C library, runtime compiled"
  : "C library, runtime compiled";
const RUNS = Number(flags.runs ?? (quick ? 1 : 5));
const STARTUP_RUNS = quick ? 3 : 20;
const work = join(repo, "tmp/B17-native", `${target}${variant}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

const { buildProgram } = await import(pathToFileURL(join(repo, "packages/duc/dist/index.js")).href);

/** The contract-id command's arguments: specs from fast-check, a fixed seed (as its test makes them). */
function contractSpecs(n) {
  const fc = createRequire(join(repo, "packages/duc/package.json"))("fast-check");
  const text = (min, max) => fc.string({ minLength: min, maxLength: max });
  const named = fc.record({ name: text(1, 16), type: text(1, 32) });
  const described = fc.record({ id: text(1, 16), description: text(1, 100) });
  const spec = fc.record({
    inputs: fc.array(named, { maxLength: 3 }),
    outputs: fc.array(named, { maxLength: 3 }),
    behavior: text(1, 200),
    guarantees: fc.array(described, { maxLength: 3 }),
    errorConditions: fc.array(fc.record({ description: text(1, 100) }), { maxLength: 2 }),
    nonFunctional: fc.record({
      purity: fc.constantFrom("pure", "io"),
      threadSafety: fc.constantFrom("safe", "unsafe"),
    }),
    propertyTests: fc.array(described, { maxLength: 2 }),
  });
  return fc.sample(spec, { numRuns: n, seed: 1660 }).map((s) => JSON.stringify(s));
}

const TS_HOOK = ["--import", pathToFileURL(join(here, "ts-resolve.mjs")).href];
const PROGRAMS = [
  {
    name: "integer-math",
    entry: join(here, "programs/integer-math.cjs"),
    args: [quick ? "1" : "16"],
    c: join(here, "baselines/integer-math.c"),
  },
  {
    name: "json",
    entry: join(here, "programs/json.cjs"),
    args: [quick ? "2000" : "200000"],
    c: join(here, "baselines/json.c"),
  },
  {
    name: "http-routing",
    entry: join(here, "programs/http-routing.cjs"),
    args: quick ? ["500", "10000"] : ["5000", "1000000"],
    c: join(here, "baselines/http-routing.c"),
  },
  {
    name: "contract-id-cli",
    entry: join(repo, "packages/duc/src/__fixtures__/program/contract-id-cli.ts"),
    args: contractSpecs(quick ? 20 : 500),
    node: TS_HOOK,
  },
  ...(flags.typescript === true
    ? [
        {
          name: "typescript",
          entry: join(repo, "packages/duc/src/__fixtures__/program/typescript/transpile.cjs"),
          args: [readFileSync(join(repo, "packages/duc/src/program.ts"), "utf8")],
        },
      ]
    : []),
];
const HELLO = { name: "hello", entry: join(here, "programs/hello.cjs"), args: [] };

const CROSS = {
  "aarch64-linux": { qemu: "qemu-aarch64" },
  "riscv64-linux": { qemu: "qemu-riscv64" },
  "arm-linux": { qemu: "qemu-arm" },
};
if (!host && CROSS[target] === undefined) throw new Error(`no QEMU runner for ${target}`);
/** A native executable's command line here: itself, or under QEMU. */
const nativeCommand = (exe, args) => (host ? [exe, args] : [CROSS[target].qemu, [exe, ...args]]);

const measure = join(work, "measure");
execFileSync("cc", ["-O2", join(here, "measure.c"), "-o", measure]);

/** One run of a command: wall-clock (ms), peak memory (KiB), status. */
function timed(cmd, args) {
  const out = execFileSync(measure, [cmd, ...args], { encoding: "utf8", maxBuffer: 1 << 20 });
  const [ns, kib, status] = out.trim().split(" ").map(Number);
  return { ms: ns / 1e6, kib, status };
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 === 1 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
/** RUNS runs: the median wall-clock and the largest peak memory. */
function sample(cmd, args, runs = RUNS) {
  const rs = Array.from({ length: runs }, () => timed(cmd, args));
  const bad = rs.find((r) => r.status !== 0);
  if (bad !== undefined) throw new Error(`${cmd} exited ${bad.status}`);
  return { ms: median(rs.map((r) => r.ms)), peakKiB: Math.max(...rs.map((r) => r.kib)) };
}
/** The output a command gives: stdout and status. */
function output(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 });
  return { stdout: r.stdout, status: r.status, stderr: r.stderr };
}
/** A file's stripped size in bytes. */
function strippedSize(file) {
  const out = join(work, "stripped");
  execFileSync("llvm-strip", ["-o", out, file]);
  const size = statSync(out).size;
  rmSync(out);
  return size;
}

/**
 * The hand-written runtime's share of an executable: the bytes of the functions and data that
 * runtime/yk.c (and nolibc.h, with no C library) define, against everything else that is not the C
 * library's.
 */
const runtimeNames = (() => {
  const names = new Set();
  for (const extra of [[], ["-DYK_NOLIBC", "-ffreestanding"]]) {
    const obj = join(work, "yk.o");
    execFileSync("clang", [
      "-c",
      "-O2",
      "-w",
      ...extra,
      join(repo, "packages/duc/runtime/yk.c"),
      "-o",
      obj,
    ]);
    const out = execFileSync("llvm-nm", ["--defined-only", "--format=just-symbols", obj], {
      encoding: "utf8",
    });
    for (const n of out.split("\n")) if (n !== "") names.add(n);
  }
  return names;
})();
function runtimeSplit(exe) {
  const out = execFileSync("llvm-nm", ["--defined-only", "--print-size", exe], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  let runtime = 0;
  let atoms = 0;
  for (const line of out.split("\n")) {
    const m = line.match(/^[0-9a-f]+ ([0-9a-f]+) [tTdDbBrR] (\S+)$/);
    if (m === null) continue;
    const size = Number.parseInt(m[1], 16);
    const name = m[2].replace(/\.\d+$/, "");
    if (runtimeNames.has(name)) runtime += size;
    else if (!/^_|@|GLIBC|^(main|data_start|completed\.\d+)$/.test(name)) atoms += size;
  }
  return { runtimeBytes: runtime, atomBytes: atoms, runtimeShare: runtime / (runtime + atoms) };
}

/** A native build, timed. */
function build(p) {
  const exe = join(work, `${p.name}-native`);
  const t0 = performance.now();
  const built = buildProgram(p.entry, exe, {
    root: repo,
    target,
    // Explicit both ways: a build's default is no C library on Linux (#2153), and B17's default
    // build is the one with it.
    noLibc,
  });
  return { exe, seconds: (performance.now() - t0) / 1000, timings: built.timings };
}

// Build time (#1681): the one-line program built cold (an empty cache, as on a new machine: the
// runtime's atoms compiled), then again warm, with where each build's time went.
const buildTime = {};
{
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = join(work, "cold-cache");
  mkdirSync(process.env.TMPDIR, { recursive: true });
  try {
    for (const which of ["cold", "warm"]) {
      console.error(`B17: hello: building ${which}`);
      const b = build(HELLO);
      buildTime[which] = { seconds: b.seconds, timings: b.timings };
    }
  } catch (e) {
    buildTime.error = String(e.message ?? e).split("\n")[0];
  } finally {
    if (saved === undefined) Reflect.deleteProperty(process.env, "TMPDIR");
    else process.env.TMPDIR = saved;
  }
  console.error(`B17: build time: ${JSON.stringify(buildTime)}`);
}

const results = [];
for (const p of PROGRAMS) {
  const r = { name: p.name };
  results.push(r);
  console.error(`B17: ${p.name}: building natively for ${target}`);
  let built;
  try {
    built = build(p);
  } catch (e) {
    r.error = `native build failed: ${String(e.message ?? e).split("\n")[0]}`;
    console.error(`B17: ${p.name}: ${r.error}`);
    continue;
  }
  r.buildSeconds = built.seconds;
  // Bar 0: the output, Node's.
  const nodeArgs = [...(p.node ?? []), p.entry, ...p.args];
  const want = output(process.execPath, nodeArgs);
  const [cmd, args] = nativeCommand(built.exe, p.args);
  const got = output(cmd, args);
  r.outputMatches = got.stdout === want.stdout && got.status === want.status;
  r.nodeOutput = want.stdout.slice(0, 200);
  if (!r.outputMatches) {
    r.error = `output differs from Node's: status ${got.status}, stdout ${JSON.stringify(got.stdout.slice(0, 200))}, stderr ${JSON.stringify(got.stderr.slice(0, 400))}`;
    console.error(`B17: ${p.name}: ${r.error}`);
    continue;
  }
  r.size = { native: strippedSize(built.exe) };
  r.split = runtimeSplit(built.exe);
  if (host) {
    r.node = sample(process.execPath, nodeArgs);
    r.native = sample(built.exe, p.args);
    r.ratioToNode = r.native.ms / r.node.ms;
    r.memoryToNode = r.native.peakKiB / r.node.peakKiB;
  }
  if (p.c !== undefined && host) {
    const exe = join(work, `${p.name}-c`);
    const t0 = performance.now();
    execFileSync("cc", ["-O2", p.c, "-o", exe]);
    r.cBuildSeconds = (performance.now() - t0) / 1000;
    const c = output(exe, p.args);
    if (c.stdout !== want.stdout)
      throw new Error(`${p.name}: the C baseline's output is not Node's`);
    r.c = sample(exe, p.args);
    r.size.c = strippedSize(exe);
    r.ratioToC = r.native.ms / r.c.ms;
  }
  console.error(`B17: ${p.name}: ${JSON.stringify(r)}`);
}

// Startup: a program that prints one line.
const startup = {};
try {
  const built = build(HELLO);
  const [cmd, args] = nativeCommand(built.exe, []);
  startup.outputMatches =
    output(cmd, args).stdout === output(process.execPath, [HELLO.entry]).stdout;
  startup.size = strippedSize(built.exe);
  if (host) {
    startup.node = sample(process.execPath, [HELLO.entry], STARTUP_RUNS);
    startup.native = sample(built.exe, [], STARTUP_RUNS);
    startup.ratio = startup.native.ms / startup.node.ms;
  }
} catch (e) {
  startup.error = String(e.message ?? e).split("\n")[0];
}
const nodeSize = strippedSize(process.execPath);

// The bars (README.md).
const ok = results.filter((r) => r.outputMatches === true);
const bars = [
  {
    bar: "0 output equals Node's on every program",
    pass: results.every((r) => r.outputMatches === true) && startup.outputMatches === true,
  },
];
if (host) {
  bars.push(
    { bar: "1 wall-clock <= 2x Node", pass: ok.every((r) => r.ratioToNode <= 2) },
    {
      bar: "2 wall-clock <= 10x C",
      pass: ok.filter((r) => r.ratioToC !== undefined).every((r) => r.ratioToC <= 10),
    },
    { bar: "3 peak memory <= Node's", pass: ok.every((r) => r.memoryToNode <= 1) },
    {
      bar: "4 startup <= 1/4 of Node's",
      pass: startup.ratio !== undefined && startup.ratio <= 0.25,
    },
  );
}
bars.push({
  bar: "5 stripped size <= 10% of Node's",
  pass: ok.every((r) => r.size.native <= 0.1 * nodeSize),
});

const date = new Date().toISOString().slice(0, 10);
const platformName = host ? `${platform()}-${arch()}` : target;
const report = {
  suite: "B17-native",
  issue: 1660,
  date,
  target,
  quick,
  runs: RUNS,
  machine: {
    platform: platform(),
    arch: arch(),
    cpu: cpus()[0]?.model,
    cpus: cpus().length,
    memoryGiB: Math.round(totalmem() / 2 ** 30),
  },
  node: { version: process.version, strippedSize: nodeSize },
  programs: results,
  startup,
  buildTime,
  bars,
};
const file = `results-${platformName}-${date}${variant}${quick ? "-quick" : ""}.json`;
writeFileSync(join(work, file), `${JSON.stringify(report, null, 2)}\n`);
if (flags.commit === true && !quick) copyFileSync(join(work, file), join(here, "results", file));

// The table.
const f = (x, d = 2) => (x === undefined ? "–" : x.toFixed(d));
const mb = (b) => (b === undefined ? "–" : `${(b / 2 ** 20).toFixed(1)} MiB`);
const lines = [
  `## B17 native, ${target}, ${buildName}, ${date}${quick ? " (quick: not a result)" : ""}`,
  "",
  "| Program | Output | Native ms | Node ms | C ms | ×Node | ×C | Peak MiB native / Node | Size | Runtime share | Build s |",
  "|---|---|---|---|---|---|---|---|---|---|---|",
  ...results.map((r) =>
    r.error !== undefined
      ? `| ${r.name} | **${r.error.slice(0, 120)}** | | | | | | | | | ${f(r.buildSeconds, 1)} |`
      : `| ${r.name} | equal | ${f(r.native?.ms, 0)} | ${f(r.node?.ms, 0)} | ${f(r.c?.ms, 0)} | ${f(r.ratioToNode)} | ${f(r.ratioToC)} | ${r.native === undefined ? "–" : `${f(r.native.peakKiB / 1024, 0)} / ${f(r.node.peakKiB / 1024, 0)}`} | ${mb(r.size.native)} | ${f(100 * r.split.runtimeShare, 1)}% | ${f(r.buildSeconds, 1)} |`,
  ),
  "",
  `Startup: native ${f(startup.native?.ms, 1)} ms, Node ${f(startup.node?.ms, 1)} ms (${f(startup.ratio)}×). Node's binary, stripped: ${mb(nodeSize)}.`,
  "",
  ...["cold", "warm"].map((w) => {
    const b = buildTime[w];
    if (b === undefined) return `Build, ${w}: **${buildTime.error ?? "not measured"}**`;
    const t = b.timings ?? {};
    return `Build of the one-line program, ${w}: ${f(b.seconds, 1)} s (lift ${f(t.lift, 1)}, lower ${f(t.lower, 1)}, compile ${f(t.compile, 1)}, runtime ${f(t.runtime, 1)}, link ${f(t.link, 1)}).`;
  }),
  "",
  ...bars.map((b) => `- ${b.pass ? "PASS" : "**MISS**"} ${b.bar}`),
];
writeFileSync(join(work, "summary.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
