import { spawnSync } from "node:child_process";
// SPDX-License-Identifier: Apache-2.0
/**
 * Native object files from a graph (#1292): the LLVM lowering (emit-llvm.ts) handed to LLVM's own
 * backend, `llc`, which writes the relocatable object a compiler writes, for the target triple asked:
 * ELF, Mach-O or COFF; x86-64, AArch64, ARM, RISC-V. Any stock linker takes it (GNU ld, lld, the
 * system `cc` driver), as it takes a C compiler's.
 *
 * `llc` is a tool on the machine, not a dependency of this package: when it is missing, the error
 * says so. The same module and triple give byte-identical objects.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { availableParallelism, freemem, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RUNTIME_RAISED, RUNTIME_RAISED_LIBC, type StoredRuntime } from "./atoms/runtime.js";
import { type RaisedCAtom, emitFreestandingC } from "./emit-llvm-c.js";
import type { LlvmModule } from "./emit-llvm.js";
import { splitIrFile } from "./ir-split.js";
import {
  RUNTIME_ATOMS_ENTRY,
  type RuntimeIsolate,
  cachedObject,
  runtimeAtomsObject,
} from "./native-runtime-atoms.js";
import { pointerBytesOf, systemModuleIr, vaListArgumentOf } from "./native-system.js";
import type { StaticDef } from "./raise-c.js";
import { raise } from "./raise.js";

export class NativeToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NativeToolError";
  }
}

/** Common targets, by name: the LLVM triple for each. */
export const NATIVE_TARGETS: Readonly<Record<string, string>> = {
  "x86_64-linux": "x86_64-unknown-linux-gnu",
  "aarch64-linux": "aarch64-unknown-linux-gnu",
  "arm-linux": "armv7-unknown-linux-gnueabihf",
  "riscv64-linux": "riscv64-unknown-linux-gnu",
  "x86_64-macos": "x86_64-apple-macosx11.0.0",
  "aarch64-macos": "arm64-apple-macosx11.0.0",
  "x86_64-windows": "x86_64-pc-windows-msvc",
  "aarch64-windows": "aarch64-pc-windows-msvc",
};

export interface ObjectOptions {
  /** The LLVM target triple (a key of NATIVE_TARGETS, or a triple). Default: x86_64-linux. */
  readonly target?: string;
  /** The `llc` to run. Default: `llc` on the PATH. */
  readonly llc?: string;
  /** Extra target attributes (`-mattr`), e.g. `+d` for RISC-V's double-precision floats. */
  readonly attributes?: string;
  /**
   * LLVM's IR optimizations (`opt -O2`) before code generation: values out of stack slots into
   * registers, inlining, folding. They keep IEEE semantics (the IR has no fast-math flags), so they
   * change no result. Default: on, when `opt` is on the PATH.
   */
  readonly optimize?: boolean;
  /**
   * A module compiled in parts, in parallel (#1681): each group's functions (by name) in one part,
   * optimized as a whole module is (`opt -O2`, `llc -O2`), and the functions in no group in parts
   * compiled the light way, as a split program's are. For the runtime's atoms: each of its
   * libraries, which programs spend their time in, and the isolate's, which run once per program.
   */
  readonly group?: { readonly of: (name: string) => number | undefined; readonly groups: number };
}

let optAvailable: boolean | undefined;
/** The module's IR optimized by `opt -O2`, as bitcode; undefined when there is no `opt`. */
function optimizeIr(m: LlvmModule, triple: string): Buffer | undefined {
  if (optAvailable === false) return undefined;
  // (A module in parts, a whole program's: written to a file part by part, more than a string
  // holds, and its optimized bitcode read back.)
  const parts = m.irFile === undefined ? m.irParts : undefined;
  const dir = parts === undefined ? undefined : mkdtempSync(join(tmpdir(), "yakcc-opt-"));
  const file = m.irFile ?? (dir !== undefined ? join(dir, "m.ll") : undefined);
  try {
    if (dir !== undefined && parts !== undefined) {
      const fd = openSync(join(dir, "m.ll"), "w");
      try {
        for (const part of parts) writeSync(fd, `${part}\n`);
      } finally {
        closeSync(fd);
      }
    }
    return optimizeRun(
      spawnSync(
        "opt",
        ["-O2", `-mtriple=${triple}`, "-o", "-", ...(file !== undefined ? [file] : [])],
        { ...(file === undefined ? { input: m.ir } : {}), maxBuffer: 2 ** 31 - 1 },
      ),
    );
  } finally {
    // (Kept when YAKCC_KEEP_IR names a directory: the program's text, to look at after a failure.)
    if (dir !== undefined && process.env.YAKCC_KEEP_IR !== undefined)
      renameSync(join(dir, "m.ll"), join(process.env.YAKCC_KEEP_IR, "program.ll"));
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
}
function optimizeRun(run: ReturnType<typeof spawnSync>): Buffer | undefined {
  if (run.error !== undefined) {
    optAvailable = false;
    return undefined;
  }
  optAvailable = true;
  if (run.status !== 0)
    throw new NativeToolError(
      `opt failed (${run.signal !== null ? `signal ${run.signal}` : `status ${run.status}`}): ${run.stderr.toString().trim().slice(0, 4000)}`,
    );
  return run.stdout as Buffer;
}

/** The default attributes a target needs for this subset: a hardware double. */
const ATTRIBUTES: Readonly<Record<string, string>> = {
  "riscv64-unknown-linux-gnu": "+m,+a,+f,+d,+c",
};
const ABI: Readonly<Record<string, string>> = {
  "riscv64-unknown-linux-gnu": "lp64d",
};

/** The module compiled to a relocatable object file for the target. */
/** Whether a target's objects are ELF: sections per function, linked by lld with gc (#2025). */
export function isElfTarget(triple: string): boolean {
  return !/windows|darwin|apple|macos|wasm/.test(triple);
}

/**
 * An ELF object without its unwind tables (#2025). Nothing unwinds a lowered program's stack: a
 * throw is the runtime's `longjmp` to its handler, and a stack trace walks the frame pointers. The
 * tables were 0.55 MB of every native program (the runtime C has none: clang's C functions are
 * nounwind). Without `llvm-objcopy`, the object is kept as it is.
 */
function withoutUnwindTables(obj: Uint8Array, triple: string): Uint8Array {
  if (!isElfTarget(triple)) return obj;
  const run = spawnSync(
    "llvm-objcopy",
    ["--remove-section=.eh_frame", "--remove-section=.rela.eh_frame", "-", "-"],
    { input: obj, maxBuffer: 2 ** 31 - 1 },
  );
  if (run.error !== undefined || run.status !== 0) return obj;
  return new Uint8Array(run.stdout);
}

export function compileObject(m: LlvmModule, options: ObjectOptions = {}): Uint8Array {
  const triple = NATIVE_TARGETS[options.target ?? "x86_64-linux"] ?? (options.target as string);
  return withoutUnwindTables(compileObjectWithTables(m, triple, options), triple);
}

function compileObjectWithTables(
  m: LlvmModule,
  triple: string,
  options: ObjectOptions,
): Uint8Array {
  const attributes = options.attributes ?? ATTRIBUTES[triple];
  const args = [
    "-filetype=obj",
    "-O2",
    // Frame pointers kept: the runtime's stack traces walk their chain (#1361 P2).
    "-frame-pointer=all",
    `-mtriple=${triple}`,
    "-relocation-model=pic",
    // Each function and datum in a section of its own on ELF, so the link drops what nothing
    // reaches and folds identical functions whose address nothing takes (#2025).
    ...(isElfTarget(triple) ? ["-function-sections", "-data-sections", "-addrsig"] : []),
    ...(attributes !== undefined ? [`-mattr=${attributes}`] : []),
    ...(ABI[triple] !== undefined ? [`-target-abi=${ABI[triple]}`] : []),
    "-o",
    "-",
  ];
  if (options.group !== undefined && options.optimize !== false && options.llc === undefined) {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-groups-"));
    try {
      const file = m.irFile ?? join(dir, "m.ll");
      if (m.irFile === undefined) {
        const fd = openSync(file, "w");
        try {
          for (const part of m.irParts ?? [m.ir]) writeSync(fd, `${part}\n`);
        } finally {
          closeSync(fd);
        }
      }
      const grouped = compileSplit(file, triple, args, options.group);
      if (grouped !== undefined) return grouped;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  if (m.irFile !== undefined && options.optimize !== false && options.llc === undefined) {
    const whole = compileSplit(m.irFile, triple, args);
    if (whole !== undefined) return whole;
  }
  const optimized = options.optimize === false ? undefined : optimizeIr(m, triple);
  if (optimized !== undefined && options.llc === undefined) {
    const split = compileInParts(optimized, args);
    if (split !== undefined) return split;
  }
  const run = spawnSync(options.llc ?? "llc", args, {
    input: optimized ?? m.ir,
    maxBuffer: 1 << 26,
  });
  if (run.error !== undefined)
    throw new NativeToolError(
      `llc could not be run (${run.error.message}): the native lowering needs LLVM's llc`,
    );
  if (run.status !== 0)
    throw new NativeToolError(`llc failed for ${triple}: ${run.stderr.toString().trim()}`);
  return new Uint8Array(run.stdout);
}

/**
 * The end of a program compiled in parts: an object of one function, `yk_frame_end`, joined after
 * the parts (`ld.lld -r` lays their code out in order), so that it follows all of the program's
 * code. The lowering's own sentinel is weak and lands in whichever part the split put it; this one
 * replaces it, and the runtime's stack traces are bounded by the program's last function again
 * (#1361 P2), not by a part in the middle.
 */
function frameEndObject(dir: string, llcArgs: readonly string[]): string {
  // In a section of its own name: the lowering's weak sentinel is in `.text.yk_frame_end` in one
  // part, and `ld.lld -r` joins sections of one name where the first is, so a sentinel in that
  // section would land in the middle of the parts, and the code after it would be no program's
  // to the stack traces (#2215).
  writeFileSync(
    join(dir, "end.ll"),
    'define void @yk_frame_end() noinline section ".text.yk_frame_end.last" {\n  ret void\n}\n',
  );
  const run = spawnSync("llc", [...llcArgs, "-o", join(dir, "end.o"), join(dir, "end.ll")]);
  if (run.error !== undefined || run.status !== 0)
    throw new NativeToolError(`llc failed for the program's end: ${run.stderr?.toString().trim()}`);
  return join(dir, "end.o");
}

/** IR this large (its optimized bitcode's bytes) is compiled in parts at once (#1369). */
const SPLIT_AT = 1 << 21;
let splitAvailable: boolean | undefined;
/**
 * A large module's code generation, in parallel (#1369): the module optimized whole (so inlining
 * crosses its functions as before) is split into parts (`llvm-split`), each compiled by its own
 * `llc` at once, and the parts' objects joined into one relocatable object (`ld.lld -r`).
 * Undefined when the module is small or a tool is missing (the caller compiles it whole).
 */
function compileInParts(optimized: Buffer, llcArgs: readonly string[]): Uint8Array | undefined {
  if (optimized.length < SPLIT_AT || splitAvailable === false) return undefined;
  const n = Math.max(2, Math.min(8, availableParallelism()));
  const dir = mkdtempSync(join(tmpdir(), "yakcc-llc-"));
  try {
    writeFileSync(join(dir, "m.bc"), optimized);
    const split = spawnSync("llvm-split", ["-j", String(n), "-o", "part", "m.bc"], { cwd: dir });
    if (split.error !== undefined || split.status !== 0) {
      splitAvailable = false;
      return undefined;
    }
    const args = llcArgs
      .filter((a, i) => a !== "-o" && llcArgs[i - 1] !== "-o")
      .map((a) => (/^-O[0-9]$/.test(a) ? "-O1" : a));
    const quote = (a: string): string => `'${a.replace(/'/g, "'\\''")}'`;
    const script = [
      ...Array.from(
        { length: n },
        (_, k) => `llc ${args.map(quote).join(" ")} -o part${k}.o part${k} &`,
      ),
      "wait",
      `for k in ${Array.from({ length: n }, (_, k) => k).join(" ")}; do test -s part$k.o || exit 1; done`,
    ].join("\n");
    const llc = spawnSync("sh", ["-c", script], { cwd: dir, maxBuffer: 1 << 26 });
    if (llc.status !== 0) throw new NativeToolError(`llc failed: ${llc.stderr.toString().trim()}`);
    const parts = Array.from({ length: n }, (_, k) => `part${k}.o`);
    // (A program's module, with its frame table; the runtime's atoms have none.)
    if (optimized.includes("yk_frame_end")) parts.push(frameEndObject(dir, args));
    const link = spawnSync("ld.lld", ["-r", "-o", "m.o", ...parts], { cwd: dir });
    if (link.error !== undefined || link.status !== 0) {
      splitAvailable = false;
      return undefined;
    }
    splitAvailable = true;
    return new Uint8Array(readFileSync(join(dir, "m.o")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A module's text this large (a whole program's, in a file) is split before `opt` (#1361 P2). */
const SPLIT_TEXT_AT = 1 << 28;
/**
 * A split module's part's passes: its locals out of memory, its common expressions and its
 * instructions simplified, function by function (no inlining across a part's thousands).
 */
const SPLIT_PASSES = "function(sroa,early-cse,simplifycfg,instcombine<no-verify-fixpoint>)";
/** The text of one part of a split module. */
const PART_BYTES = 1 << 26;
/**
 * A whole program's module, in a file, compiled in parts (ir-split.ts): `opt` alone needs about
 * seven times the text's bytes, more than a machine may have for a program of a gigabyte. Each part
 * is optimized and compiled by itself, as many at once as the free memory holds (each taken to need
 * twenty-four times its text) and the machine's processors, a part that fails among them (killed
 * for memory) again alone; the parts' objects joined into one relocatable object (`ld.lld -r`).
 * The parts' tools are the out-of-memory killer's first choice, not the process driving them.
 * Undefined when the module is smaller (the caller compiles it whole).
 *
 * A part's pipeline is SPLIT_PASSES and llc -O1, not -O2: a whole program's part (thousands of
 * functions; SQLite's, yakcc's with it, in 30 parts) took opt -O2 over fifty minutes, the whole
 * build hours; this one two minutes, its object smaller than llc's alone.
 */
function compileSplit(
  file: string,
  triple: string,
  llcArgs: readonly string[],
  group?: { readonly of: (name: string) => number | undefined; readonly groups: number },
): Uint8Array | undefined {
  if (group === undefined && statSync(file).size < SPLIT_TEXT_AT) return undefined;
  const dir = mkdtempSync(join(tmpdir(), "yakcc-split-"));
  try {
    // (With groups, the other parts smaller: they fill the processors beside the groups' parts, each
    // one process's work, rather than start after them.)
    const { files } = splitIrFile(
      file,
      dir,
      group === undefined ? PART_BYTES : PART_BYTES / 4,
      30,
      group,
    );
    const groups = group?.groups ?? 0;
    // (A program's module, with its frame table, ends with its own sentinel: frameEndObject.)
    const framed = spawnSync("grep", ["-l", "-F", "@yk_frame_end(", ...files]).status === 0;
    const jobs = Math.max(
      1,
      Math.min(availableParallelism(), Math.floor((freemem() * 0.8) / (PART_BYTES * 24))),
    );
    const quote = (a: string): string => `'${a.replace(/'/g, "'\\''")}'`;
    const args = llcArgs
      .filter((a, i) => a !== "-o" && llcArgs[i - 1] !== "-o")
      .map((a) => (/^-O[0-9]$/.test(a) ? "-O1" : a));
    // A part's compile keeps its .ll until its object is made, so a part that fails (opt or llc
    // killed for memory beside the others) is compiled again, alone, once the rest are done.
    // (Each part's tools offer themselves first to the kernel's out-of-memory killer, before the
    // process that drives them and holds the program: a part killed is compiled again; the
    // program lost is the whole build.)
    const llcAs = (light: boolean): string =>
      (light ? args : llcArgs.filter((a, i) => a !== "-o" && llcArgs[i - 1] !== "-o"))
        .map(quote)
        .join(" ");
    // A part is compiled by `sh -c <one> part <whole|light> <file>`. A group's part (whole) is
    // optimized as a whole module is; the others the light way.
    const one = [
      'b="${2%.ll}"',
      "echo 1000 > /proc/self/oom_score_adj 2>/dev/null || true",
      'if [ "$1" = whole ]; then',
      `opt -O2 ${quote(`-mtriple=${triple}`)} -o "$b.bc" "$2" 2>"$b.err" || exit 0`,
      `llc ${llcAs(false)} -o "$b.o.tmp" "$b.bc" 2>"$b.err" || exit 0`,
      "else",
      `opt ${quote(`-passes=${SPLIT_PASSES}`)} ${quote(`-mtriple=${triple}`)} -o "$b.bc" "$2" 2>"$b.err" || exit 0`,
      `llc ${llcAs(true)} -o "$b.o.tmp" "$b.bc" 2>"$b.err" || exit 0`,
      "fi",
      'mv "$b.o.tmp" "$b.o"',
      'rm -f "$2" "$b.bc"',
    ].join("\n");
    const mode = (k: number): string => (k < groups ? "whole" : "light");
    // (The groups' parts first, the largest first: each is one process's work, the longest.)
    const order = files
      .map((f, k) => ({ f, k, size: k < groups ? statSync(f).size : -1 }))
      .sort((a, b) => b.size - a.size);
    const compile = (list: readonly { f: string; k: number }[], parallel: number): void => {
      const run = spawnSync(
        "sh",
        [
          "-c",
          `printf '%s\\n' ${list.map(({ f, k }) => `${mode(k)} ${quote(f)}`).join(" ")} | xargs -P ${parallel} -n 2 sh -c ${quote(one)} part`,
        ],
        { cwd: dir, maxBuffer: 1 << 26 },
      );
      if (run.error !== undefined)
        throw new NativeToolError(`the parts could not be compiled (${run.error.message})`);
    };
    compile(order, jobs);
    const left = order.filter(({ f }) => !existsSync(`${f.slice(0, -".ll".length)}.o`));
    if (left.length > 0) compile(left, 1);
    const failed = files.filter((f) => !existsSync(`${f.slice(0, -".ll".length)}.o`));
    if (failed.length > 0) {
      const err = `${failed[0]?.slice(0, -".ll".length)}.err`;
      throw new NativeToolError(
        `compiling the program's parts failed (${failed.length} of ${files.length}): ${existsSync(err) ? readFileSync(err, "utf8").trim().slice(0, 4000) : ""}`,
      );
    }
    const objects = files.map((f) => `${f.slice(0, -".ll".length)}.o`);
    if (framed) objects.push(frameEndObject(dir, args));
    const link = spawnSync("ld.lld", ["-r", "-o", join(dir, "m.o"), ...objects]);
    if (link.error !== undefined)
      throw new NativeToolError(
        `ld.lld could not be run (${link.error.message}): joining a split program needs it`,
      );
    if (link.status !== 0)
      throw new NativeToolError(`ld.lld -r failed: ${link.stderr.toString().trim()}`);
    return new Uint8Array(readFileSync(join(dir, "m.o")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The runtime's and main's flags with no C library (build.ts's link adds its own). */
export const NOLIBC_CFLAGS: readonly string[] = [
  "-DYK_NOLIBC",
  "-ffreestanding",
  "-fno-builtin",
  "-fno-math-errno",
  "-fno-stack-protector",
];

/**
 * The runtime as stored atoms for a build (#2153 Step A): yk.c raised for the target, committed as
 * `atoms/runtime*.ts` (scripts/shave-runtime.ts), when the build's flags are the ones it was raised
 * with, a cross target's sysroot aside: with no C library (NOLIBC_CFLAGS), RUNTIME_RAISED; with
 * none of its own, a build with the C library, RUNTIME_RAISED_LIBC (glibc's headers, #2153 `--libc`). (Raised through a sysroot, glibc's
 * limits.h takes the place of the compiler's freestanding one, and three functions read
 * `LLONG_MAX` parenthesized: the same values. A build with no C library reads the compiler's
 * headers, as the stored set was raised.) Otherwise undefined, and the runtime is raised from
 * runtime/ as before. A build that links the stored set reads nothing in runtime/.
 */
export function storedRuntime(
  triple: string,
  cflags: readonly string[],
): StoredRuntime | undefined {
  const own: string[] = [];
  for (let k = 0; k < cflags.length; k++) {
    const f = cflags[k] as string;
    if (f.startsWith("--sysroot")) continue;
    if (f === "-isystem") {
      k++;
      continue;
    }
    own.push(f);
  }
  // (With no flags of its own, the build's C library's: glibc's headers, the target's include flags
  // aside, as RUNTIME_RAISED_LIBC raised it.)
  if (own.length === 0) return RUNTIME_RAISED_LIBC[triple];
  const same = own.length === NOLIBC_CFLAGS.length && own.every((f, k) => f === NOLIBC_CFLAGS[k]);
  return same ? RUNTIME_RAISED[triple] : undefined;
}

/** A stored runtime's digest, for the cache key: what it is, not where runtime/ is. */
const storedDigests = new Map<StoredRuntime, string>();
function storedDigest(r: StoredRuntime): string {
  let d = storedDigests.get(r);
  if (d === undefined) {
    d = createHash("sha256")
      .update(JSON.stringify(r, (_k, v: unknown) => (typeof v === "bigint" ? `${v}n` : v)))
      .digest("hex");
    storedDigests.set(r, d);
  }
  return d;
}

/** The runtime's C source (DEC-DUC-NATIVE-RUNTIME-001), shipped with the package. */
export const RUNTIME_SOURCE = fileURLToPath(new URL("../runtime/yk.c", import.meta.url));

/** The clang arguments that compile C for a target as `llc` compiles the lowering for it. */
const CLANG_TARGET: Readonly<Record<string, readonly string[]>> = {
  "armv7-unknown-linux-gnueabihf": ["-march=armv7-a", "-mfloat-abi=hard", "-mfpu=vfpv3-d16"],
  "riscv64-unknown-linux-gnu": ["-march=rv64gc", "-mabi=lp64d"],
};

/** clang's flags for a target the runtime is compiled or raised for. */
export function runtimeTargetArgs(triple: string): string[] {
  return [`--target=${triple}`, ...(CLANG_TARGET[triple] ?? [])];
}

/**
 * The runtime compiled to a relocatable object for the target, by clang: LLVM's own C compiler, so
 * the boxed lowering and its runtime come from one toolchain. `cflags` adds the target's include
 * flags (a sysroot) where the host's are not the target's.
 */
export function compileRuntime(
  options: {
    readonly target?: string;
    readonly clang?: string;
    readonly cflags?: readonly string[];
    /** How the program's isolate is made (native-runtime-atoms.ts); the snapshot by default. */
    readonly isolate?: RuntimeIsolate;
    /**
     * The runtime shaved (#2153): yk.c raised by yakcc's C front end and lowered freestanding
     * (emit-llvm-c.ts), in place of clang's compile of it. By default every runtime built with no C
     * library is shaved, since it passed B17's bars (#2153), and one built with the C library where
     * its stored set is (RUNTIME_RAISED_LIBC) and the lowering passes the target's `va_list` to the
     * C library's variadic functions (x86-64, aarch64 and riscv64 Linux: vaListArgumentOf);
     * YAKCC_SHAVED_RUNTIME=0 compiles it.
     */
    readonly shaved?: boolean;
  } = {},
): Uint8Array {
  const triple = NATIVE_TARGETS[options.target ?? "x86_64-linux"] ?? (options.target as string);
  const noLibc = (options.cflags ?? []).includes("-DYK_NOLIBC");
  const libcLowers = vaListArgumentOf(triple) !== undefined;
  const shaved =
    options.shaved ??
    (process.env.YAKCC_SHAVED_RUNTIME !== "0" &&
      (noLibc || (libcLowers && storedRuntime(triple, options.cflags ?? []) !== undefined)));
  // (Refused before anything is compiled.)
  if (shaved && !noLibc && !libcLowers)
    throw new NativeToolError(
      `the shaved runtime with a C library on ${triple}: the lowering does not pass this target's va_list to the C library's variadic functions; pass -DYK_NOLIBC (YK_NOLIBC=1)`,
    );
  const target = runtimeTargetArgs(triple);
  const clang = options.clang ?? "clang";
  // The atoms the runtime calls (V8's BigInt library), compiled once per target and cached.
  const atomsObject = runtimeAtomsObject(
    triple,
    (ir, group) =>
      compileObject({ ir, symbol: "", params: [], result: "i64" }, { target: triple, group }),
    options.isolate ?? "snapshot",
  );
  const system = systemModuleIr(triple, { noLibc });
  // The whole object cached too (#1681): clang over yk.c takes ten seconds, every build. Its key:
  // the target and flags, the runtime's sources (yk.c and its headers), the system module, the
  // atoms' object, and this file (the commands below).
  // The stored runtime where there is one for the target and flags (#2153 Step A): then runtime/
  // is not read, for the key or the build.
  const stored = shaved ? storedRuntime(triple, options.cflags ?? []) : undefined;
  const key = createHash("sha256");
  key.update(JSON.stringify([triple, clang, options.cflags ?? [], shaved]));
  if (stored !== undefined) key.update(`stored\0${storedDigest(stored)}`);
  else
    for (const f of readdirSync(RUNTIME_DIR).sort())
      key.update(f).update(readFileSync(join(RUNTIME_DIR, f)));
  key
    .update(system)
    .update(atomsObject)
    .update(readFileSync(fileURLToPath(import.meta.url)));
  if (shaved)
    // (The front end's own sources too: the shaved runtime is what they make of yk.c, or, stored,
    // what the lowering makes of the stored set. Built, they are `.js` beside this file; run from
    // source, as the tests run, `.ts`; bundled, as the CLI is published, in this file. A name alone
    // would keep a runtime made by an earlier lowering.)
    for (const f of stored !== undefined
      ? ["emit-llvm-c"]
      : ["raise", "raise-c", "c-files", "emit-llvm-c"]) {
      const source = [".js", ".ts"]
        .map((ext) => fileURLToPath(new URL(`./${f}${ext}`, import.meta.url)))
        .find((path) => existsSync(path));
      key.update(readFileSync(source ?? fileURLToPath(import.meta.url)));
    }
  return cachedObject(`runtime\0${key.digest("hex")}`, () =>
    linkRuntime(triple, target, clang, options.cflags ?? [], system, atomsObject, shaved, stored),
  );
}

/** yk.c as the C front end raises it for a no-C-library build (#2153): what its lowering takes. */
export interface RaisedRuntime {
  readonly atoms: ReadonlyMap<string, RaisedCAtom>;
  readonly statics: ReadonlyMap<string, StaticDef>;
  /** Its file-scope assembly (the machine's control: setjmp, yk_switch). */
  readonly moduleAsm: readonly string[];
  /** Its weak references. */
  readonly weak: readonly string[];
}

/**
 * yk.c raised by the C front end with the runtime's flags (`args`: the target's and the build's),
 * every external variable defined (`interface`). A function the raise refuses is an error: the
 * runtime is whole or it is not linked.
 */
export function raiseRuntime(args: readonly string[]): RaisedRuntime {
  const r = raise({
    kind: "c",
    files: [RUNTIME_SOURCE],
    args: [...args, "-std=c11"],
    interface: true,
  });
  if (r.refused.length > 0)
    throw new NativeToolError(
      `the shaved runtime: the C front end refuses ${r.refused.length} of yk.c's functions, ${r.refused
        .slice(0, 3)
        .map((x) => `${x.name} (${x.reason})`)
        .join("; ")}`,
    );
  const atoms = new Map<string, RaisedCAtom>(
    r.functions.map((f): [string, RaisedCAtom] => [
      f.name,
      {
        source: f.typescript,
        ...(f.signature !== undefined ? { signature: f.signature } : {}),
        ...(f.calls !== undefined ? { calls: f.calls } : {}),
        ...(f.pointerConversions !== undefined ? { pointerConversions: f.pointerConversions } : {}),
        ...(f.inline !== undefined ? { inline: f.inline } : {}),
      },
    ]),
  );
  return { atoms, statics: r.statics, moduleAsm: r.moduleAsm ?? [], weak: r.weak ?? [] };
}

/**
 * yk.c shaved (#2153): raised (raiseRuntime), and lowered freestanding with its file-scope assembly
 * and its weak references. A function the lowering refuses is an error, as one the raise refuses.
 */
function shavedRuntimeIr(raised: RaisedRuntime, triple: string): string {
  const { atoms, statics, moduleAsm, weak } = raised;
  // (A C entry point for each function another object can name: not a static, the unit's own, which
  // the raise keys with the unit's name, unless its address is taken. One the module alone calls
  // is the optimizer's to inline, as clang inlines a static called once.)
  const unit = `__${basename(RUNTIME_SOURCE)
    .replace(/\.\w+$/, "")
    .replace(/\W/g, "_")}`;
  const m = emitFreestandingC(atoms, statics, {
    moduleAsm,
    weak: new Set(weak),
    interface: true,
    pointerBytes: pointerBytesOf(triple),
    // (A C library's variadic function, called as its va_list form: #2153.)
    ...(vaListArgumentOf(triple) !== undefined
      ? { vaListArgument: vaListArgumentOf(triple) as "address" | "cursor" }
      : {}),
    exports: new Set([...atoms.keys()].filter((n) => !n.endsWith(unit))),
  });
  if (m.refused.size > 0)
    throw new NativeToolError(
      `the shaved runtime: the freestanding lowering refuses ${m.refused.size} of yk.c's functions, ${[
        ...m.refused,
      ]
        .slice(0, 3)
        .map(([n, w]) => `${n} (${w})`)
        .join("; ")}`,
    );
  return m.ir;
}

/** The runtime's directory: yk.c and the headers it includes. */
const RUNTIME_DIR = fileURLToPath(new URL("../runtime/", import.meta.url));

/** yk.c compiled, with the system module, and joined to the atoms' object. */
function linkRuntime(
  triple: string,
  target: readonly string[],
  clang: string,
  cflags: readonly string[],
  system: string,
  atomsObject: Uint8Array,
  shaved = false,
  stored?: StoredRuntime,
): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-rt-"));
  try {
    // The C, as bitcode; the system module (in LLVM: the system-call leaf, the entry) linked to it;
    // the one module compiled to the object.
    const tool = (cmd: string, args: readonly string[], what: string): void => {
      const run = spawnSync(cmd, args, { cwd: dir, maxBuffer: 1 << 26 });
      if (run.error !== undefined)
        throw new NativeToolError(`${cmd} could not be run (${run.error.message}): ${what}`);
      if (run.status !== 0)
        throw new NativeToolError(`${cmd} failed for ${triple}: ${run.stderr.toString().trim()}`);
    };
    const pic = triple.includes("windows") ? [] : ["-fPIC"];
    if (shaved) {
      writeFileSync(
        join(dir, "yk.ll"),
        shavedRuntimeIr(
          stored !== undefined
            ? {
                atoms: new Map(Object.entries(stored.atoms)),
                statics: new Map(Object.entries(stored.statics)),
                moduleAsm: stored.moduleAsm,
                weak: stored.weak,
              }
            : raiseRuntime([...target, ...cflags, `-DYK_V8_BIGINT_ENTRY=${RUNTIME_ATOMS_ENTRY}`]),
          triple,
        ),
      );
      tool("llvm-as", ["yk.ll", "-o", "yk.bc"], "the runtime needs LLVM's llvm-as");
    } else
      tool(
        clang,
        [
          ...target,
          ...cflags,
          "-std=c11",
          "-O2",
          "-fno-omit-frame-pointer",
          // Position-independent code is an ELF and Mach-O notion; a COFF target has no -fPIC (#1296).
          ...pic,
          `-DYK_V8_BIGINT_ENTRY=${RUNTIME_ATOMS_ENTRY}`,
          "-emit-llvm",
          "-c",
          RUNTIME_SOURCE,
          "-o",
          "yk.bc",
        ],
        "the runtime needs clang",
      );
    writeFileSync(join(dir, "system.ll"), system);
    tool("llvm-link", ["yk.bc", "system.ll", "-o", "rt.bc"], "the runtime needs LLVM's llvm-link");
    tool(
      clang,
      [...target, "-O2", "-fno-omit-frame-pointer", ...pic, "-c", "rt.bc", "-o", "rt.o"],
      "the runtime needs clang",
    );
    // And the atoms' object with it: one relocatable object.
    writeFileSync(join(dir, "atoms.o"), atomsObject);
    tool("ld.lld", ["-r", "rt.o", "atoms.o", "-o", "runtime.o"], "the runtime needs LLVM's ld.lld");
    return new Uint8Array(readFileSync(join(dir, "runtime.o")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
