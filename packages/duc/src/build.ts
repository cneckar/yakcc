// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc build --native` (#1333): a program built into an executable. Its entry module and every
 * module it imports (the program record, `program.ts`) are lowered to one LLVM module
 * (`emitNativeModules`), compiled for the target by `llc`, linked with the runtime (compiled by
 * clang) and a generated `main`: the arguments in (`process.argv`), the entry module evaluated, the
 * jobs left run, and the exit code out (`process.exitCode`, 1 for an exception nothing catches).
 */
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { emitNativeModules } from "./emit-llvm-boxed.js";
import {
  NATIVE_TARGETS,
  NOLIBC_CFLAGS,
  NativeToolError,
  compileObject,
  compileRuntime,
} from "./native.js";
import { type ProgramRecord, programRecord } from "./program.js";

export interface BuildOptions {
  /** The target (a key of NATIVE_TARGETS). Default: x86_64-linux. */
  readonly target?: string;
  /** The directory module ids are relative to. Default: the current directory. */
  readonly root?: string;
  /**
   * Link no C library (#1361 P1, #1370): the runtime on Linux's system calls alone, linked from its
   * stored atoms (#2153), the executable static with the runtime's own entry. Default: on for each
   * Linux target (#2153 Step B: nothing a user reaches differs without the C library), off
   * elsewhere. `false` links the C library (`yakcc build --libc`), and the runtime from its stored
   * atoms raised with the C library's headers on x86-64, aarch64 and riscv64 Linux (#2153), else
   * clang's compile of runtime/.
   */
  readonly noLibc?: boolean;
}

/** Whether a build for `target` links no C library when BuildOptions.noLibc is not given (#2153). */
export function noLibcByDefault(target: string): boolean {
  return target.endsWith("-linux");
}

/** The runtime's and main's flags with no C library (native.ts's, where the stored runtime is chosen). */
export { NOLIBC_CFLAGS };
/**
 * The link drops every section nothing reaches and folds identical functions whose address nothing
 * takes (#2025): the objects hold one section per function (native.ts), so an atom no program
 * calls costs it nothing. lld, for its address-significance tables (--icf=safe never folds a
 * function whose address is compared or kept, as the frame table's are).
 */
const GC_LDFLAGS = ["-fuse-ld=lld", "-Wl,--gc-sections", "-Wl,--icf=safe"];
/** The link with no C library: static, the runtime's _start; libgcc for the compiler's helpers. */
const NOLIBC_LDFLAGS = ["-nostdlib", "-static", "-no-pie"];
/** A cross target's libgcc: the cross compiler's own directory (the newest there is). */
export function libgccFlags(target: string): string[] {
  const triple: Record<string, string> = {
    "aarch64-linux": "aarch64-linux-gnu",
    "arm-linux": "arm-linux-gnueabihf",
    "riscv64-linux": "riscv64-linux-gnu",
  };
  const t = triple[target];
  if (t === undefined) return [];
  const dir = `/usr/lib/gcc-cross/${t}`;
  if (!existsSync(dir)) return [];
  const versions = readdirSync(dir).sort((a, b) => Number.parseInt(b) - Number.parseInt(a));
  return versions.length > 0 ? [`-L${dir}/${versions[0]}`] : [];
}

/**
 * Where a build's time went, in seconds (#1681): the program record (lift), its lowering to LLVM
 * (lower), the program's object (compile: opt and llc), the runtime's object (runtime: yk.c and its
 * atoms, cached after the first build for a target) and the link.
 */
export interface BuildTimings {
  lift: number;
  lower: number;
  compile: number;
  runtime: number;
  link: number;
}

/** What a build made: the executable, the program's modules, and where its time went. */
export interface BuildResult {
  readonly executable: string;
  readonly modules: readonly string[];
  readonly timings: BuildTimings;
}

const seconds = (start: bigint): number => Number(process.hrtime.bigint() - start) / 1e9;

/** The generated main: argv in, the entry evaluated, the exit code out. */
function mainSource(entrySymbol: string): string {
  return [
    "#include <stdint.h>",
    "typedef uint64_t yk;",
    "void yk_main_begin(int, char **);",
    "int yk_main_end(void);",
    `extern yk ${entrySymbol}(void);`,
    "int main(int argc, char **argv) {",
    "  yk_main_begin(argc, argv);",
    `  ${entrySymbol}();`,
    "  return yk_main_end();",
    "}",
    "",
  ].join("\n");
}

/** The linker command for a target: the host's cc, or clang with the target's sysroot, static. */
function linker(target: string): { cc: string; flags: string[] } {
  if (target === "x86_64-linux") return { cc: "cc", flags: [] };
  const cross: Record<string, { triple: string; flags: string[] }> = {
    "aarch64-linux": { triple: "aarch64-linux-gnu", flags: [] },
    "arm-linux": {
      triple: "arm-linux-gnueabihf",
      flags: ["-march=armv7-a", "-mfloat-abi=hard", "-mfpu=vfpv3-d16"],
    },
    "riscv64-linux": { triple: "riscv64-linux-gnu", flags: ["-march=rv64gc", "-mabi=lp64d"] },
  };
  const c = cross[target];
  if (c === undefined)
    throw new NativeToolError(`building an executable for ${target} is not supported yet`);
  return {
    cc: "clang",
    flags: [
      `--target=${c.triple}`,
      "--sysroot=/",
      "-isystem",
      `/usr/${c.triple}/include`,
      ...c.flags,
      `-L/usr/${c.triple}/lib`,
      "-fuse-ld=lld",
      "-static",
    ],
  };
}

/** Build an entry module into an executable at `out`. */
export function buildProgram(entry: string, out: string, options: BuildOptions = {}): BuildResult {
  const start = process.hrtime.bigint();
  const program = programRecord(resolve(entry), options.root ?? process.cwd());
  const lift = seconds(start);
  const built = buildRecord(program, out, options);
  return { ...built, timings: { ...built.timings, lift } };
}

/** A program record lowered, its text written to `irFile` part by part: its symbols. */
function lowerToFile(
  program: ProgramRecord,
  irFile: string,
): { readonly symbols: Readonly<Record<string, string>> } {
  const lowered = emitNativeModules(program.modules, {
    frames: program.files !== undefined ? { files: program.files } : {},
  });
  const fd = openSync(irFile, "w");
  try {
    for (const part of lowered.irParts) writeSync(fd, `${part}\n`);
  } finally {
    closeSync(fd);
  }
  return { symbols: lowered.symbols };
}

/** A full collection now, so memory the lowering no longer holds is given back to the system. */
function releaseMemory(): void {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as (() => void) | undefined;
  gc?.();
}

/** Build a program record (an entry and its modules) into an executable at `out`. */
export function buildRecord(
  program: ProgramRecord,
  out: string,
  options: BuildOptions = {},
): BuildResult {
  const work = mkdtempSync(join(tmpdir(), "yakcc-build-"));
  const timings: BuildTimings = { lift: 0, lower: 0, compile: 0, runtime: 0, link: 0 };
  try {
    const irFile = join(work, "program.ll");
    const start = process.hrtime.bigint();
    const entrySymbol = lowerRecord(program, irFile);
    // The lowering's memory given back before the compiler runs: the two together are more than
    // a machine of 15 GB has (1 GB of IR; opt -O2 holds 7 GB of it).
    releaseMemory();
    timings.lower = seconds(start);
    buildLowered(irFile, entrySymbol, out, options, timings);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { executable: resolve(out), modules: program.modules.map((m) => m.id), timings };
}

/**
 * A program record lowered to `irFile`, part by part (a whole program's text, yakcc's own over
 * Node's library, is more than a string holds): its entry's symbol. For buildLowered, run by a
 * process that does not hold the record when the program is large (a record of yakcc's own and
 * SQLite's held while their parts compile is more than a machine of 15 GB has).
 */
export function lowerRecord(program: ProgramRecord, irFile: string): string {
  const { symbols } = lowerToFile(program, irFile);
  const entrySymbol = symbols[program.entry];
  if (entrySymbol === undefined) throw new NativeToolError("the entry module was not lowered");
  return entrySymbol;
}

/** A program's lowered text (a file) and its entry's symbol compiled and linked at `out`. */
export function buildLowered(
  irFile: string,
  entrySymbol: string,
  out: string,
  options: BuildOptions = {},
  timings?: BuildTimings,
): void {
  const target = options.target ?? "x86_64-linux";
  if (NATIVE_TARGETS[target] === undefined) throw new NativeToolError(`unknown target ${target}`);
  const { cc, flags } = linker(target);
  const noLibc = options.noLibc ?? noLibcByDefault(target);
  const work = mkdtempSync(join(tmpdir(), "yakcc-build-"));
  try {
    const cflags = flags.filter(
      (f) => f.startsWith("--sysroot") || f.startsWith("-isystem") || f.startsWith("/usr/"),
    );
    let start = process.hrtime.bigint();
    writeFileSync(
      join(work, "program.o"),
      compileObject(
        {
          get ir(): string {
            return readFileSync(irFile, "utf8");
          },
          irFile,
          symbol: "",
          params: [],
          result: "i64",
        },
        { target },
      ),
    );
    if (timings !== undefined) timings.compile = seconds(start);
    start = process.hrtime.bigint();
    writeFileSync(
      join(work, "yk.o"),
      compileRuntime({ target, cflags: [...cflags, ...(noLibc ? NOLIBC_CFLAGS : [])] }),
    );
    if (timings !== undefined) timings.runtime = seconds(start);
    start = process.hrtime.bigint();
    writeFileSync(join(work, "main.c"), mainSource(entrySymbol));
    mkdirSync(dirname(resolve(out)), { recursive: true });
    const link = spawnSync(
      cc,
      noLibc
        ? [
            ...flags,
            ...NOLIBC_CFLAGS,
            ...NOLIBC_LDFLAGS,
            ...libgccFlags(target),
            ...GC_LDFLAGS,
            "-O2",
            "main.c",
            "program.o",
            "yk.o",
            "-lgcc",
            "-o",
            resolve(out),
          ]
        : [
            ...flags,
            ...GC_LDFLAGS,
            "-O2",
            "main.c",
            "program.o",
            "yk.o",
            "-lm",
            "-o",
            resolve(out),
          ],
      { cwd: work },
    );
    if (link.error !== undefined)
      throw new NativeToolError(`${cc} could not be run: ${link.error.message}`);
    if (link.status !== 0)
      throw new NativeToolError(`linking failed: ${link.stderr.toString().trim()}`);
    if (timings !== undefined) timings.link = seconds(start);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
