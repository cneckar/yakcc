// SPDX-License-Identifier: Apache-2.0
// Which of the stored runtime's functions real programs call, in runs whose output is Node's (#2150).
// The x86-64 stored set (`atoms/runtime*.ts`, what a build with no C library links) is lowered as the
// build lowers it, compiled at -O0 with clang's function coverage so no function is inlined away,
// and linked with each program as a build with no C library links one. Each program is run beside
// Node: a function called in a run whose stdout and exit status equal Node's is evidenced by that
// run; one called only in runs that differ is not. Run from packages/duc after building:
//   tsx scripts/runtime-coverage.ts <report.json> [entry ...]
// An entry that is a directory stands for its .js, .cjs and .mjs files. With no entries it runs the
// native suite's runnable program fixtures and B17's programs. The
// instrumented runtime takes a few minutes to build; each program then about a second (zod a
// minute). Needs clang, llvm-as, llvm-link and ld.lld. Not run per change: on demand.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lowerRecord } from "../src/build.js";
import { emitFreestandingC } from "../src/emit-llvm-c.js";
import { runtimeAtomsObject } from "../src/native-runtime-atoms.js";
import { systemModuleIr } from "../src/native-system.js";
import { NOLIBC_CFLAGS, compileObject, runtimeTargetArgs, storedRuntime } from "../src/native.js";
import { programRecord } from "../src/program.js";

const TRIPLE = "x86_64-unknown-linux-gnu";
const pkg = fileURLToPath(new URL("..", import.meta.url));
const repo = resolve(pkg, "../..");

function run(cmd: string, args: string[], cwd: string): void {
  const r = spawnSync(cmd, args, { cwd, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${String(r.stderr).slice(0, 2000)}`);
}

/** The stored runtime and its atoms module, compiled with function coverage, as one object. */
function coverageRuntime(work: string): string {
  const stored = storedRuntime(TRIPLE, NOLIBC_CFLAGS);
  if (stored === undefined) throw new Error(`no stored runtime for ${TRIPLE}`);
  const atoms = new Map(Object.entries(stored.atoms));
  const m = emitFreestandingC(atoms, new Map(Object.entries(stored.statics)), {
    moduleAsm: stored.moduleAsm,
    weak: new Set(stored.weak),
    interface: true,
    pointerBytes: 8,
    exports: new Set([...atoms.keys()].filter((n) => !n.endsWith("__yk"))),
  });
  if (m.refused.size > 0)
    throw new Error(`the lowering refused ${[...m.refused.keys()].join(", ")}`);
  writeFileSync(join(work, "yk.ll"), m.ir);
  run("llvm-as", ["yk.ll", "-o", "yk.bc"], work);
  writeFileSync(join(work, "system.ll"), systemModuleIr(TRIPLE, { noLibc: true }));
  run("llvm-link", ["yk.bc", "system.ll", "-o", "rt.bc"], work);
  const target = runtimeTargetArgs(TRIPLE);
  const cover = ["-O0", "-fno-omit-frame-pointer", "-fsanitize-coverage=func,trace-pc-guard"];
  run("clang", [...target, ...cover, "-fPIC", "-c", "rt.bc", "-o", "rt.o"], work);
  const module = runtimeAtomsObject(
    TRIPLE,
    (ir, group) =>
      compileObject({ ir, symbol: "", params: [], result: "i64" }, { target: TRIPLE, group }),
    "snapshot",
  );
  writeFileSync(join(work, "atoms.o"), module);
  const callback = join(pkg, "scripts/runtime-coverage.c");
  run("clang", [...target, ...NOLIBC_CFLAGS, "-O2", "-fPIC", "-c", callback, "-o", "cov.o"], work);
  run("ld.lld", ["-r", "rt.o", "atoms.o", "cov.o", "-o", "runtime-cov.o"], work);
  return join(work, "runtime-cov.o");
}

/** A program linked with the instrumented runtime, as a build with no C library links one. */
function buildCovered(entry: string, exe: string, runtime: string): void {
  const dir = mkdtempSync(join(tmpdir(), "yk-cov-"));
  try {
    const ll = join(dir, "p.ll");
    const sym = lowerRecord(programRecord(entry, repo), ll);
    const ir = readFileSync(ll, "utf8");
    writeFileSync(
      join(dir, "p.o"),
      compileObject({ ir, symbol: "", params: [], result: "i64" }, { target: TRIPLE }),
    );
    const main = [
      "#include <stdint.h>",
      "void yk_main_begin(int, char **);",
      "int yk_main_end(void);",
      `extern uint64_t ${sym}(void);`,
      "int main(int argc, char **argv) {",
      "  yk_main_begin(argc, argv);",
      `  ${sym}();`,
      "  return yk_main_end();",
      "}",
      "",
    ];
    writeFileSync(join(dir, "main.c"), main.join("\n"));
    const link = ["-nostdlib", "-static", "-no-pie", "-fuse-ld=lld", "-O2"];
    run("cc", [...NOLIBC_CFLAGS, ...link, "main.c", "p.o", runtime, "-lgcc", "-o", exe], dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The functions a run called, by their names in the stored set (the binary names them `c.<atom>`). */
function called(exe: string, coverage: string): Set<string> {
  const syms = execFileSync("nm", ["--defined-only", "-n", exe], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\n")
    .map((l) => l.split(" "))
    .filter((p) => p.length === 3 && /[tTwW]/.test(p[1] ?? ""))
    .map((p) => [BigInt(`0x${p[0]}`), p[2] as string] as const);
  const bytes = readFileSync(coverage);
  const names = new Set<string>();
  for (let i = 0; i + 8 <= bytes.length; i += 8) {
    const pc = bytes.readBigUInt64LE(i);
    let lo = 0;
    let hi = syms.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((syms[mid] as (typeof syms)[number])[0] <= pc) lo = mid;
      else hi = mid - 1;
    }
    const sym = syms[lo];
    if (sym !== undefined && sym[0] <= pc) names.add(sym[1].replace(/^c\./, ""));
  }
  return names;
}

/** The native suite's program fixtures that run as programs, and B17's programs. */
function defaultCorpus(): string[] {
  const fixtures = join(pkg, "src/__fixtures__/program");
  const entries: string[] = [];
  for (const d of readdirSync(fixtures, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const names = ["entry.js", "entry.mjs", "entry.cjs", "main.cjs"];
    const entry = names.find((e) => existsSync(join(fixtures, d.name, e)));
    if (entry !== undefined) entries.push(join(fixtures, d.name, entry));
  }
  for (const f of ["handled.js", "try-order.js", "unhandled.js"])
    entries.push(join(fixtures, "rejections", f));
  const b17 = join(repo, "bench/B17-native/programs");
  for (const f of readdirSync(b17).sort()) entries.push(join(b17, f));
  return entries;
}

interface Row {
  program: string;
  same?: boolean;
  status?: number | null;
  nodeStatus?: number | null;
  called?: number;
  /** For a run that differs, its stderr's first line, or the signal that ended it. */
  why?: string;
  error?: string;
}

const [out, ...given] = process.argv.slice(2);
if (out === undefined)
  throw new Error("usage: tsx scripts/runtime-coverage.ts <report.json> [entry ...]");
const entries =
  given.length > 0
    ? given.flatMap((e) =>
        statSync(e).isDirectory()
          ? readdirSync(e)
              .filter((f) => /\.[cm]?js$/.test(f))
              .sort()
              .map((f) => resolve(e, f))
          : [resolve(e)],
      )
    : defaultCorpus();
const work = mkdtempSync(join(tmpdir(), "yk-cov-rt-"));
const stored = Object.keys(storedRuntime(TRIPLE, NOLIBC_CFLAGS)?.atoms ?? {}).sort();
const evidence = new Map<string, string[]>();
const rows: Row[] = [];
try {
  const started = Date.now();
  const runtime = coverageRuntime(work);
  console.error(`instrumented runtime built in ${Math.round((Date.now() - started) / 1000)} s`);
  for (const entry of entries) {
    const program = relative(repo, entry);
    const row: Row = { program };
    const cwd = dirname(entry);
    const coverage = join(cwd, "yk-cov.bin");
    // One executable at a time: each links the whole runtime, 15 to 45 MB.
    const exe = join(work, "program");
    try {
      buildCovered(entry, exe, runtime);
      const node = spawnSync("node", [entry], { cwd, encoding: "utf8", timeout: 120_000 });
      rmSync(coverage, { force: true });
      const native = spawnSync(exe, [], { cwd, encoding: "utf8", timeout: 120_000 });
      row.same = node.stdout === native.stdout && node.status === native.status;
      row.status = native.status;
      row.nodeStatus = node.status;
      if (!row.same) {
        const line = native.stderr.split("\n").find((l) => l.trim() !== "");
        row.why = native.signal ?? line?.slice(0, 300) ?? "stdout differs";
      }
      const names = existsSync(coverage) ? called(exe, coverage) : new Set<string>();
      const hit = stored.filter((n) => names.has(n));
      row.called = hit.length;
      if (row.same) for (const n of hit) evidence.set(n, [...(evidence.get(n) ?? []), program]);
    } catch (err) {
      row.error = String(err).slice(0, 500);
    } finally {
      rmSync(coverage, { force: true });
      rmSync(exe, { force: true });
    }
    rows.push(row);
    console.error(JSON.stringify(row));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
const uncalled = stored.filter((n) => !evidence.has(n));
writeFileSync(
  out,
  `${JSON.stringify({ triple: TRIPLE, programs: rows, calledBy: Object.fromEntries(evidence), uncalled }, null, 1)}\n`,
);
const same = rows.filter((r) => r.same).length;
console.log(
  `${rows.length} programs, ${same} with Node's output; ${stored.length - uncalled.length} of ${stored.length} stored functions called in those runs`,
);
