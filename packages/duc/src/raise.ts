// SPDX-License-Identifier: Apache-2.0
/**
 * One interface over the non-TypeScript front ends (#1652): C and C++ (raise-c), and Rust through
 * rustc's LLVM IR (raise-llvm, written as C and raised by the same front end). A front end raises;
 * shave decomposes (DEC-POLYGLOT-DECOMPOSE-AT-SUBSTRATE-001): what comes back is each function as
 * the TypeScript of its atom and the names it links, the functions refused with their reasons, the
 * module state the atoms use, and the names nothing here defines (the C library's, a leaf's).
 *
 * The C front end needs clang on the PATH; a Cargo crate needs cargo.
 */
import { execFileSync } from "node:child_process";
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
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { type FileArgs, definedFunctions, definedVariables, shaveCFiles } from "./c-files.js";
import { type CCalls, type CSignature, type StaticDef, shaveCUnit } from "./raise-c.js";
import { llvmToC } from "./raise-llvm.js";

/** What to raise. */
export type RaiseInput =
  /** C or C++ files: every function each defines, or the closure of `roots` (C++: by symbol). */
  | {
      readonly kind: "c";
      readonly files: readonly string[];
      readonly args?: FileArgs;
      readonly roots?: readonly string[];
      /**
       * C, every file raised whole as a program's part (a runtime linked in place of its compiled
       * object): the variables each defines with external linkage are defined too, read by its own
       * functions or not (`FILE *stdin`, read by the program's `main`). Not for a library stored
       * in a registry: there a static is keyed by its name, and two versions' unread globals
       * (zlib's `inflate_copyright`) would differ under one key.
       */
      readonly interface?: boolean;
    }
  /** A compilation database (`compile_commands.json`): each file with its own arguments. */
  | { readonly kind: "compile-commands"; readonly path: string; readonly roots?: readonly string[] }
  /** rustc's LLVM IR (`--emit=llvm-ir`), one or more modules' text. */
  | { readonly kind: "llvm-ir"; readonly ir: readonly string[]; readonly roots?: readonly string[] }
  /** A Cargo crate's directory: built with `cargo rustc --release -- --emit=llvm-ir`. */
  | { readonly kind: "cargo"; readonly dir: string; readonly roots?: readonly string[] }
  /** One Rust source file, a library crate of its own: `rustc --crate-type lib --emit=llvm-ir`. */
  | { readonly kind: "rust"; readonly file: string; readonly roots?: readonly string[] };

export interface RaisedFunction {
  /** The atom's name: a C function's, a C++ function's symbol, a Rust function's C name. */
  readonly name: string;
  /** The atom: a TypeScript function `f` over the memory leaves. */
  readonly typescript: string;
  /**
   * The names it calls or refers to: another atom here, one of `externals`, or a function of the
   * unit's that was refused (in `refused`).
   */
  readonly links: readonly string[];
  /** Its C signature, each type by its kind (a function raised, not one written). */
  readonly signature?: CSignature;
  /**
   * The C signatures of what it calls that is not raised with it: each external by name, and each
   * call through a function pointer in `typescript`, in its order (see raise-c's CCalls).
   */
  readonly calls?: CCalls;
  /**
   * For each `__ykBigToF64(` in `typescript`, in order, whether the 64-bit value it converts is a C
   * pointer (#2153; raise-c's UnitTypes.pointerConversions). Absent when none is.
   */
  readonly pointerConversions?: readonly boolean[];
  /**
   * Its C declarations' inline request (#2153): `"never"` for `noinline`, `"always"` for
   * `always_inline`, `"hint"` for the `inline` keyword on any declaration. Absent for none.
   */
  readonly inline?: "always" | "hint" | "never";
  /** Where it is defined (C and C++ given as files, from the objects' debug information). */
  readonly source?: { readonly file: string; readonly line: number };
  /**
   * Its differential vectors (attachVectors): arguments and the original's result, as
   * c-evidence's checkVectors reads them.
   */
  readonly vectors?: readonly { readonly inputs: readonly string[]; readonly output: string }[];
}

export interface Refusal {
  readonly name: string;
  readonly file?: string;
  readonly reason: string;
}

export interface RaiseResult {
  readonly language: "c" | "c++" | "rust";
  readonly functions: readonly RaisedFunction[];
  /** The functions asked for (the roots, or every function the input defines), by atom name. */
  readonly roots: readonly string[];
  readonly refused: readonly Refusal[];
  /** The module state the atoms use, by key (see raise-c's StaticDef). */
  readonly statics: ReadonlyMap<string, StaticDef>;
  /** Names the atoms link that nothing raised here defines. */
  readonly externals: readonly string[];
  /** Each of `externals`' C signature, as its declaration gives it, where an atom calls it. */
  readonly externalSignatures?: Readonly<Record<string, CSignature>>;
  /**
   * C++: the atoms (of `functions`) that construct the units' globals whose initializers run code
   * (a `static const strong_ordering less{...}` made by its constructor), in order: a program's
   * startup, run once before any call. Optional: results made before this field have none.
   */
  readonly initializers?: readonly string[];
  /**
   * The units' file-scope asm (`__asm__(...)` outside any function, a `setjmp` in assembly), which
   * no atom holds: each line as code generation emits it, in order. Absent when there is none.
   */
  readonly moduleAsm?: readonly string[];
  /**
   * The statics the atoms use that the units declare weak and none defines: a link that defines
   * none leaves each at address 0 (`&yk_frame_count == NULL`). Absent when there are none.
   */
  readonly weak?: readonly string[];
  /**
   * Coverage: the functions asked for (the roots, or every function the files define), how many
   * of them raised, and how many were refused; `raised` counts the closure (what they call too).
   */
  readonly counts: {
    readonly seen: number;
    readonly roots: number;
    readonly raised: number;
    readonly refused: number;
  };
}

const CXX = /\.(cc|cpp|cxx|c\+\+|C|mm)$/;

/** Raise a C, C++ or Rust input to atoms. */
export function raise(input: RaiseInput): RaiseResult {
  switch (input.kind) {
    case "c":
      return raiseC(input.files, input.args ?? [], input.roots, input.interface === true);
    case "compile-commands": {
      const db = compileCommands(input.path);
      return raiseC(
        db.map((e) => e.file),
        (f) => db.find((e) => e.file === f)?.args ?? [],
        input.roots,
      );
    }
    case "llvm-ir":
      return raiseLlvm(input.ir, input.roots);
    case "cargo":
      return raiseLlvm(cargoIr(input.dir), input.roots);
    case "rust":
      return raiseLlvm(rustcIr(input.file), input.roots);
  }
}

/**
 * Raise what a path names: a C or C++ file, a `compile_commands.json` (or a directory that has
 * one), a `.ll` file, a Rust file (a library crate of its own), a Cargo crate (a directory with a `Cargo.toml`), or a directory of C and C++
 * sources (each compiled with its directory and the root as include paths).
 */
export function raisePath(path: string, roots?: readonly string[]): RaiseResult {
  const p = resolve(path);
  if (statSync(p).isDirectory()) {
    if (existsSync(join(p, "compile_commands.json")))
      return raise({
        kind: "compile-commands",
        path: join(p, "compile_commands.json"),
        ...(roots ? { roots } : {}),
      });
    if (existsSync(join(p, "Cargo.toml")))
      return raise({ kind: "cargo", dir: p, ...(roots ? { roots } : {}) });
    const files = sourcesUnder(p);
    if (files.length === 0) throw new Error(`no C, C++ or Rust sources under ${path}`);
    return withoutFlags(() =>
      raise({
        kind: "c",
        files,
        args: (f) => [`-I${dirname(f)}`, `-I${p}`, ...(CXX.test(f) ? ["-std=c++20"] : [])],
        ...(roots ? { roots } : {}),
      }),
    );
  }
  if (basename(p) === "compile_commands.json")
    return raise({ kind: "compile-commands", path: p, ...(roots ? { roots } : {}) });
  if (extname(p) === ".rs") return raise({ kind: "rust", file: p, ...(roots ? { roots } : {}) });
  if (extname(p) === ".ll")
    return raise({ kind: "llvm-ir", ir: [readFileSync(p, "utf8")], ...(roots ? { roots } : {}) });
  if (/\.(c|h)$/.test(p) || CXX.test(p))
    return withoutFlags(() =>
      raise({
        kind: "c",
        files: [p],
        args: [`-I${dirname(p)}`, ...(CXX.test(p) ? ["-std=c++20"] : [])],
        ...(roots ? { roots } : {}),
      }),
    );
  throw new Error(`not a C, C++ or Rust input: ${path}`);
}

/**
 * A C or C++ file, or a directory of them, given with no compilation database is compiled with no
 * flags of its own: its directory and the root as include paths, nothing defined. Where clang cannot
 * compile it so, the error says how to give the project's flags; they are not guessed (a header
 * found on a guessed path could be another one of the same name).
 */
function withoutFlags(f: () => RaiseResult): RaiseResult {
  try {
    return f();
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("clang could not compile"))
      throw new Error(
        `${e.message} (compiled with no flags of the project's: only its directory and the root as include paths; give a compile_commands.json with the project's include paths and definitions, from \`cmake -DCMAKE_EXPORT_COMPILE_COMMANDS=ON\` or \`bear -- make\`)`,
      );
    throw e;
  }
}

function sourcesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "target") continue;
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.c$/.test(e.name) || CXX.test(e.name)) out.push(f);
    }
  };
  walk(dir);
  return out.sort();
}

function raiseC(
  files: readonly string[],
  args: FileArgs,
  roots?: readonly string[],
  whole = false,
): RaiseResult {
  const cxx = files.some((f) => CXX.test(f));
  const clang = cxx ? "clang++" : "clang";
  const defs =
    roots === undefined
      ? definedFunctions(files, args, clang)
      : roots.map((name) => ({ name, file: undefined }));
  // (Asked for, every file raised whole, C: the variables each defines with external linkage too,
  // used by its own functions or not. They are its interface to the program it is linked into.)
  const variables =
    whole && roots === undefined && !cxx ? [...definedVariables(files, args, clang).keys()] : [];
  const r = shaveCFiles(
    files,
    defs.map((d) => d.name),
    args,
    clang,
    undefined,
    variables,
  );
  const statics = new Map<string, StaticDef>();
  for (const u of r.units) for (const [k, d] of u.statics) if (!statics.has(k)) statics.set(k, d);
  // (A file's static function is its atom by `name__unit`, the unit its file's base name.)
  const keyOf = (name: string, file: string | undefined): string => {
    if (r.atoms.has(name) || file === undefined) return name;
    const local = `${name}__${basename(file).replace(/\.[^.]*$/, "")}`;
    return r.atoms.has(local) ? local : name;
  };
  const sources = new Map<string, { file: string; line: number }>();
  for (const d of defs)
    if ("source" in d && d.source !== undefined) sources.set(keyOf(d.name, d.file), d.source);
  // A root given by name that no file defines with external linkage (a static function, which
  // `shaveCUnit` names in its file, or a misspelling): refused, not dropped.
  // With no roots given, the roots are the object's own symbols, and one no function of the unit
  // has is code generation's: a base object's constructor or destructor (C2, D2), raised as the
  // complete object's (C1, D1), or a deleting destructor (D0), written from the destructor. Those
  // are not refused; a root a caller named that the unit has no function for still is.
  const unnamed = (x: Refusal): boolean =>
    roots === undefined && x.reason.startsWith("no function of the unit is ");
  const refusals: Refusal[] = r.refusals
    .filter((x) => !unnamed(x))
    .map((x) => ({ ...x, name: keyOf(x.name, x.file) }));
  if (roots !== undefined)
    for (const name of roots)
      if (!r.atoms.has(name) && !refusals.some((x) => x.name === name))
        refusals.push({
          name,
          reason:
            "no file defines it with external linkage (a static function is raised by its file)",
        });
  return result(
    cxx ? "c++" : "c",
    defs.map((d) => keyOf(d.name, d.file)),
    r.atoms,
    refusals,
    statics,
    sources,
    r.units.flatMap((u) => u.initializers ?? []),
    // (A file shaved again for its statics is the same unit: its asm once.)
    [...new Map(r.units.map((u) => [u.file, u.moduleAsm ?? []] as const)).values()].flat(),
    [...new Set(r.units.flatMap((u) => u.weak ?? []))].filter((k) => !statics.has(k)).sort(),
  );
}

function raiseLlvm(ir: readonly string[], roots?: readonly string[]): RaiseResult {
  const work = mkdtempSync(join(tmpdir(), "yakcc-raise-llvm-"));
  try {
    const refusals: Refusal[] = [];
    const atoms = new Map<
      string,
      {
        source: string;
        externals: readonly string[];
        signature?: CSignature;
        calls?: CCalls;
        pointerConversions?: readonly boolean[];
        inline?: "always" | "hint" | "never";
      }
    >();
    const statics = new Map<string, StaticDef>();
    const own: string[] = [];
    const initializers: string[] = [];
    ir.forEach((text, i) => {
      const c = llvmToC(text, roots === undefined ? undefined : new Set(roots));
      for (const [name, reason] of c.refused) refusals.push({ name, reason });
      own.push(...c.defined);
      const file = join(work, `module${i}.cc`);
      writeFileSync(file, c.source);
      const unit = shaveCUnit(file, c.defined, ["-std=c++20"], "clang++", `module${i}.cc`);
      for (const [name, reason] of unit.refused) refusals.push({ name, reason });
      for (const [k, a] of unit.atoms) if (!atoms.has(k)) atoms.set(k, a);
      for (const [k, d] of unit.statics) if (!statics.has(k)) statics.set(k, d);
      initializers.push(...(unit.initializers ?? []));
    });
    return result("rust", own, atoms, refusals, statics, undefined, initializers);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function result(
  language: RaiseResult["language"],
  own: readonly string[],
  atoms: ReadonlyMap<
    string,
    {
      source: string;
      externals: readonly string[];
      signature?: CSignature;
      calls?: CCalls;
      pointerConversions?: readonly boolean[];
      inline?: "always" | "hint" | "never";
    }
  >,
  refused: readonly Refusal[],
  statics: ReadonlyMap<string, StaticDef>,
  sources?: ReadonlyMap<string, { file: string; line: number }>,
  initializers: readonly string[] = [],
  moduleAsm: readonly string[] = [],
  weak: readonly string[] = [],
): RaiseResult {
  // What each calls of this unit's own (an atom here, or one refused), by the identifiers its
  // source uses: the front end records only the names outside the unit.
  const unit = new Set([...atoms.keys(), ...refused.map((r) => r.name)]);
  const functions = [...atoms].map(([name, a]) => {
    const source = sources?.get(name);
    const own = new Set<string>();
    for (const id of a.source.match(/[A-Za-z_$][\w$]*/g) ?? [])
      if (id !== name && unit.has(id)) own.add(id);
    return {
      name,
      typescript: a.source,
      links: [...new Set([...a.externals, ...[...own].sort()])],
      ...(a.signature !== undefined ? { signature: a.signature } : {}),
      ...(a.calls !== undefined ? { calls: a.calls } : {}),
      ...(a.pointerConversions !== undefined ? { pointerConversions: a.pointerConversions } : {}),
      ...(a.inline !== undefined ? { inline: a.inline } : {}),
      ...(source !== undefined ? { source } : {}),
    };
  });
  const externals = [...new Set(functions.flatMap((f) => f.links))]
    .filter((x) => !unit.has(x))
    .sort();
  // (By a Map: an external named `toString` or `__proto__` is a C function's name, not the record's
  // prototype, #1667.)
  const signatureOf = new Map<string, CSignature>();
  for (const f of functions)
    for (const [n, sig] of Object.entries(f.calls?.externals ?? {}))
      if (!unit.has(n) && !signatureOf.has(n)) signatureOf.set(n, sig);
  const externalSignatures: Record<string, CSignature> = Object.fromEntries(signatureOf);
  const ownSet = new Set(own);
  return {
    language,
    functions,
    roots: [...own],
    refused,
    statics,
    externals,
    ...(Object.keys(externalSignatures).length > 0 ? { externalSignatures } : {}),
    initializers: initializers.filter((n) => atoms.has(n)),
    ...(moduleAsm.length > 0 ? { moduleAsm } : {}),
    ...(weak.length > 0 ? { weak } : {}),
    counts: {
      seen: own.length,
      roots: own.filter((n) => atoms.has(n)).length,
      raised: atoms.size,
      refused: refused.filter((r) => ownSet.has(r.name)).length,
    },
  };
}

/** A compilation database's entries: each file, absolute, with the arguments that compile it. */
export function compileCommands(path: string): { file: string; args: string[] }[] {
  const entries = JSON.parse(readFileSync(path, "utf8")) as {
    directory: string;
    file: string;
    arguments?: string[];
    command?: string;
  }[];
  return entries.map((e) => {
    const dir = isAbsolute(e.directory) ? e.directory : resolve(dirname(path), e.directory);
    const file = isAbsolute(e.file) ? e.file : resolve(dir, e.file);
    const words = e.arguments ?? splitCommand(e.command ?? "");
    const args: string[] = [];
    // (Without the compiler, the output, `-c` and the file itself; paths made absolute.)
    for (let i = 1; i < words.length; i++) {
      const w = words[i] as string;
      if (w === "-c") continue;
      if (w === "-o") {
        i++;
        continue;
      }
      if (resolve(dir, w) === file) continue;
      const m = /^(-I|-isystem|-iquote|-include)(.*)$/.exec(w);
      if (m !== null) {
        const v = m[2] === "" ? (words[++i] as string) : (m[2] as string);
        args.push(`${m[1]}${isAbsolute(v) ? v : resolve(dir, v)}`);
        continue;
      }
      args.push(w);
    }
    return { file, args };
  });
}

function splitCommand(command: string): string[] {
  const out: string[] = [];
  for (const m of command.matchAll(/"((?:\\.|[^"])*)"|'([^']*)'|(\S+)/g))
    out.push((m[1] ?? m[2] ?? m[3] ?? "").replace(/\\(.)/g, "$1"));
  return out;
}

/** A crate's LLVM IR, from a release build that writes it. */
function cargoIr(dir: string): string[] {
  const target = mkdtempSync(join(tmpdir(), "yakcc-cargo-"));
  try {
    execFileSync(
      "cargo",
      [
        "rustc",
        "--release",
        "--lib",
        "--target-dir",
        target,
        "--",
        "--emit=llvm-ir",
        "-C",
        "codegen-units=1",
      ],
      {
        cwd: dir,
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    // (Under `release/deps`, or `<triple>/release/deps` where a build target is configured.)
    const ir = filesUnder(target, /\.ll$/);
    if (ir.length === 0) throw new Error(`cargo wrote no LLVM IR for ${dir}`);
    return ir.map((f) => readFileSync(f, "utf8"));
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
}

/**
 * The arguments rustc compiles one Rust file with as a library crate of its own, as cargo's release
 * profile does (the evidence's native original compiles it the same way).
 */
export const RUSTC_FILE_ARGS: readonly string[] = [
  "--edition",
  "2021",
  "--crate-type",
  "lib",
  "-C",
  "opt-level=3",
  "-C",
  "codegen-units=1",
];

/** One Rust file's LLVM IR, compiled as a library crate of its own. */
function rustcIr(file: string): string[] {
  const out = mkdtempSync(join(tmpdir(), "yakcc-rustc-"));
  try {
    const ll = join(out, "crate.ll");
    execFileSync("rustc", [...RUSTC_FILE_ARGS, "--emit=llvm-ir", "-o", ll, file], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    return [readFileSync(ll, "utf8")];
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** The files under a directory whose names match. */
export function filesUnder(dir: string, name: RegExp): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (name.test(e.name)) out.push(f);
    }
  };
  walk(dir);
  return out.sort();
}
