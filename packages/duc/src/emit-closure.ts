// SPDX-License-Identifier: Apache-2.0
/**
 * Emitting a closure (#1651): a set of atoms that reference each other by name, the closure of one
 * or more roots, written by one backend as one library. Each backend is `{ target, lower(closure) }`
 * over the graph emitters that take one graph: every atom is emitted under the name the atoms that
 * reference it use, and the roots are the library's exports.
 *
 * The closure is collected from a registry by the caller (`collectClosure` in @yakcc/compile); here
 * it is only graphs and names, so a backend is a pure function of its closure: the same closure
 * gives the same bytes.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitGo } from "./emit-go.js";
import { emitJvm } from "./emit-jvm.js";
import { type NativeModule, emitNativeModules } from "./emit-llvm-boxed.js";
import { PY_PRELUDE, emitPython } from "./emit-py.js";
import { emitRust, referenceName } from "./emit-rust.js";
import { type EmitSignature, emitTypeScript } from "./emit-ts.js";
import { emitWasmGc } from "./emit-wasm-gc.js";
import { GO_PRELUDE } from "./go-prelude.js";
import { liftAtom } from "./lift.js";
import { NATIVE_TARGETS, compileObject, compileRuntime } from "./native.js";
import { RUST_PRELUDE } from "./rust-prelude.js";
import type { DucGraph } from "./types.js";

/** One atom of a closure: its graph, and the name the closure's atoms reference it by. */
export interface ClosureAtom {
  readonly name: string;
  readonly graph: DucGraph;
  /** Its contract's types, when the closure knows them (the roots' boundary). */
  readonly signature?: EmitSignature;
  /** Where it came from, when it came from a registry. */
  readonly specHash?: string;
  readonly graphRoot?: string;
}

/** A closure: its atoms, each after the atoms it references, and the names it exports (its roots). */
export interface GraphClosure {
  readonly atoms: readonly ClosureAtom[];
  readonly exports: readonly string[];
}

/** A file a backend writes, by its path relative to the output directory. */
export interface EmittedFile {
  readonly path: string;
  readonly contents: string | Uint8Array;
}

export const EMIT_TARGETS = [
  "ts",
  "llvm",
  "native",
  "wasm-gc",
  "jvm",
  "python",
  "go",
  "rust",
] as const;
export type EmitTarget = (typeof EMIT_TARGETS)[number];

export interface BackendOptions {
  /** The library's name: the base of the files written. Default: `closure`. */
  readonly name?: string;
  /** For `native`: the target (a key of NATIVE_TARGETS). Default: x86_64-linux. */
  readonly nativeTarget?: string;
  /**
   * For `native`: `obj` stops at the relocatable objects (the closure's and the runtime's), for the
   * caller to link into its own program; the default links them into one relocatable object.
   */
  readonly emit?: "obj" | "linked";
}

/** A backend: a closure lowered to files. A construct the backend cannot lower is refused. */
export interface GraphBackend {
  readonly target: EmitTarget;
  lower(closure: GraphClosure, options?: BackendOptions): readonly EmittedFile[];
}

/** A closure a backend refuses, with the reason. */
export class ClosureEmitError extends Error {
  constructor(
    readonly target: EmitTarget,
    message: string,
  ) {
    super(`${target}: ${message}`);
    this.name = "ClosureEmitError";
  }
}

/** Checks a closure is well formed: names unique and identifiers, exports among its atoms. */
function checked(target: EmitTarget, closure: GraphClosure): GraphClosure {
  const names = new Set<string>();
  for (const a of closure.atoms) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(a.name))
      throw new ClosureEmitError(target, `the atom name ${JSON.stringify(a.name)} is not a name`);
    if (names.has(a.name))
      throw new ClosureEmitError(target, `two atoms of the closure are named ${a.name}`);
    names.add(a.name);
  }
  for (const e of closure.exports)
    if (!names.has(e)) throw new ClosureEmitError(target, `the export ${e} is not in the closure`);
  return closure;
}

/** Runs an emitter, its refusal as the backend's. */
function refusing<T>(target: EmitTarget, atom: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof ClosureEmitError) throw e;
    throw new ClosureEmitError(target, `${atom}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const baseName = (options: BackendOptions | undefined): string => options?.name ?? "closure";

/** TypeScript: one module, each atom a function under its name, the roots exported. */
export const tsClosureBackend: GraphBackend = {
  target: "ts",
  lower(input, options) {
    const closure = checked("ts", input);
    const exported = new Set(closure.exports);
    const imports: string[] = [];
    const bodies: string[] = [];
    for (const a of closure.atoms) {
      const code = refusing("ts", a.name, () =>
        emitTypeScript(a.graph, a.signature, { name: a.name }),
      );
      const lines = code.split("\n");
      const body: string[] = [];
      for (const line of lines) {
        if (/^import\s/.test(line)) {
          if (!imports.includes(line)) imports.push(line);
        } else body.push(line);
      }
      let text = body.join("\n").trim();
      if (!exported.has(a.name)) text = text.replace(/^export\s+/m, "");
      bodies.push(text);
    }
    const contents = [...imports, ...(imports.length > 0 ? [""] : []), bodies.join("\n\n"), ""]
      .join("\n")
      .replace(/^\n+/, "");
    return [{ path: `${baseName(options)}.ts`, contents }];
  },
};

/** The closure as one native module: each atom a function statement, the roots its exports. */
export function closureModule(closure: GraphClosure, id = "closure"): NativeModule {
  return {
    id,
    statements: [
      ...closure.atoms.map((a) => ({
        kind: "function" as const,
        declares: [a.name],
        graph: a.graph,
      })),
      {
        kind: "statement" as const,
        declares: [],
        graph: exportsGraph(closure.exports),
      },
    ],
  };
}

/** `module.exports = { a, b }`, lifted. */
const exportsGraph = (names: readonly string[]): DucGraph =>
  liftAtom(`module.exports = { ${names.join(", ")} };`);

/** LLVM: the closure's module, its text, and the symbol that initializes it and gives its exports. */
export const llvmClosureBackend: GraphBackend = {
  target: "llvm",
  lower(input, options) {
    const closure = checked("llvm", input);
    const name = baseName(options);
    const lowered = refusing("llvm", name, () => emitNativeModules([closureModule(closure, name)]));
    const symbol = lowered.symbols[name] ?? "";
    return [
      { path: `${name}.ll`, contents: lowered.ir },
      { path: `${name}.symbol`, contents: `${symbol}\n` },
    ];
  },
};

/**
 * Native: the closure's module compiled for the target by llc, and the runtime by clang. With
 * `emit: "obj"` the two relocatable objects; otherwise one, the two linked by the system linker
 * (`ld -r`), for the caller to link into its program.
 */
export const nativeClosureBackend: GraphBackend = {
  target: "native",
  lower(input, options) {
    const closure = checked("native", input);
    const name = baseName(options);
    const target = options?.nativeTarget ?? "x86_64-linux";
    if (NATIVE_TARGETS[target] === undefined)
      throw new ClosureEmitError("native", `unknown target ${target}`);
    const lowered = refusing("native", name, () =>
      emitNativeModules([closureModule(closure, name)]),
    );
    const symbol = lowered.symbols[name] ?? "";
    const object = refusing("native", name, () =>
      compileObject({ ir: lowered.ir, symbol, params: [], result: "i64" }, { target }),
    );
    const runtime = refusing("native", "runtime", () => compileRuntime({ target }));
    const symbolFile = { path: `${name}.symbol`, contents: `${symbol}\n` };
    if (options?.emit === "obj")
      return [
        { path: `${name}.o`, contents: object },
        { path: "yk.o", contents: runtime },
        symbolFile,
      ];
    return [{ path: `${name}.o`, contents: linkRelocatable(object, runtime) }, symbolFile];
  },
};

/** Two relocatable objects linked into one by the system linker. */
function linkRelocatable(a: Uint8Array, b: Uint8Array): Uint8Array {
  const work = mkdtempSync(join(tmpdir(), "yakcc-emit-"));
  try {
    writeFileSync(join(work, "a.o"), a);
    writeFileSync(join(work, "b.o"), b);
    const r = spawnSync(
      "ld",
      ["-r", "-o", join(work, "out.o"), join(work, "a.o"), join(work, "b.o")],
      {
        encoding: "utf8",
      },
    );
    if (r.status !== 0)
      throw new ClosureEmitError("native", `ld -r failed: ${r.error?.message ?? r.stderr}`);
    return new Uint8Array(readFileSync(join(work, "out.o")));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The names of the closure's atoms a graph references, its closures' references included. */
function referenced(g: DucGraph, names: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const visit = (graph: DucGraph): void => {
    for (const n of graph.nodes) {
      if (n.diamond !== undefined && names.has(n.diamond.symbol)) out.add(n.diamond.symbol);
      if (n.closure !== undefined) visit(n.closure);
    }
  };
  visit(g);
  return out;
}

/**
 * One root of a closure as one function, for the backends that lower one function (WasmGC, JVM):
 * the atoms it reaches declared inside it, each as its TypeScript, the whole lifted again (the
 * TypeScript round trip is exact). The root's contract types are its boundary.
 */
export function inlined(
  target: EmitTarget,
  closure: GraphClosure,
  root: string,
): { graph: DucGraph; signature: EmitSignature } {
  const byName = new Map(closure.atoms.map((a) => [a.name, a] as const));
  const names = new Set(byName.keys());
  const atom = byName.get(root) as ClosureAtom;
  if (atom.signature === undefined)
    throw new ClosureEmitError(target, `${root}: the root's contract types are needed`);
  // The atoms the root reaches; the root itself among them when it recurses (its own name inside
  // it then the declared copy).
  const reach = new Set<string>();
  const todo = [root];
  for (let n = todo.pop(); n !== undefined; n = todo.pop())
    for (const r of referenced((byName.get(n) as ClosureAtom).graph, names))
      if (!reach.has(r)) {
        reach.add(r);
        todo.push(r);
      }
  if (reach.size === 0) return { graph: atom.graph, signature: atom.signature };
  const typescript = (a: ClosureAtom, signature?: EmitSignature): string => {
    const code = refusing(target, a.name, () =>
      emitTypeScript(a.graph, signature, { name: a.name }),
    );
    if (/^import\s/m.test(code))
      throw new ClosureEmitError(
        target,
        `${a.name}: an atom with imports cannot be declared inside another`,
      );
    return code.trim();
  };
  const inner = closure.atoms
    .filter((a) => reach.has(a.name))
    .map((a) => typescript(a).replace(/^export\s+/, ""));
  const outer = typescript(atom, atom.signature).split("\n");
  const header = outer.findIndex((l) => /\{\s*$/.test(l));
  if (header < 0) throw new ClosureEmitError(target, `${root}: the emitted function has no body`);
  const source = [...outer.slice(0, header + 1), ...inner, ...outer.slice(header + 1)].join("\n");
  return { graph: refusing(target, root, () => liftAtom(source)), signature: atom.signature };
}

/** WasmGC: each root, with the atoms it reaches inside it, a module exporting `f` (`<root>.wasm`). */
export const wasmGcClosureBackend: GraphBackend = {
  target: "wasm-gc",
  lower(input) {
    const closure = checked("wasm-gc", input);
    return closure.exports.map((root) => {
      const { graph, signature } = inlined("wasm-gc", closure, root);
      const m = refusing("wasm-gc", root, () => emitWasmGc(graph, signature));
      return { path: `${root}.wasm`, contents: m.bytes };
    });
  },
};

/** JVM: each root, with the atoms it reaches inside it, as class files (`<root>/Yk.class`'s `f`). */
export const jvmClosureBackend: GraphBackend = {
  target: "jvm",
  lower(input) {
    const closure = checked("jvm", input);
    return closure.exports.flatMap((root) => {
      const { graph, signature } = inlined("jvm", closure, root);
      const m = refusing("jvm", root, () => emitJvm(graph, signature));
      return [...m.classes]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([cls, bytes]) => ({ path: `${root}/${cls}.class`, contents: bytes }));
    });
  },
};

/** The emitted function's header renamed from `f`, exactly where the emitter writes it. */
function renamed(target: EmitTarget, code: string, header: string, to: string): string {
  if (!code.includes(header))
    throw new ClosureEmitError(target, `the emitter's function header ${header} was not found`);
  return code.replace(header, to);
}

/** Python: the prelude, then each atom a function under the name it is referenced by. */
export const pythonClosureBackend: GraphBackend = {
  target: "python",
  lower(input, options) {
    const closure = checked("python", input);
    const defs = closure.atoms.map((a) =>
      renamed(
        "python",
        refusing("python", a.name, () => emitPython(a.graph)),
        "def f(",
        `def ${a.name}(`,
      ),
    );
    const all = `__all__ = [${closure.exports.map((e) => JSON.stringify(e)).join(", ")}]\n`;
    return [{ path: `${baseName(options)}.py`, contents: [PY_PRELUDE, ...defs, all].join("\n") }];
  },
};

/** A name as a Go or Rust identifier. */
const ident = (name: string): string => name.replace(/[^A-Za-z0-9_]/g, "_");

/**
 * Go: the prelude (package main), each atom `Atom_<name>`, and each reference's `Ref_<name>` bound
 * to it when the package initializes (an initializer would be a cycle for atoms that recurse).
 */
export const goClosureBackend: GraphBackend = {
  target: "go",
  lower(input, options) {
    const closure = checked("go", input);
    const defs = closure.atoms.map((a) =>
      renamed(
        "go",
        refusing("go", a.name, () => emitGo(a.graph)),
        "func f(",
        `func Atom_${ident(a.name)}(`,
      ),
    );
    const refs = closure.atoms.map((a) => `var Ref_${ident(a.name)} any`);
    const init = [
      "func init() {",
      ...closure.atoms.map((a) => `\tRef_${ident(a.name)} = Atom_${ident(a.name)}`),
      "}",
      "",
    ];
    return [
      {
        path: `${baseName(options)}.go`,
        contents: [GO_PRELUDE, ...refs, "", ...defs, ...init].join("\n"),
      },
    ];
  },
};

/** Rust: the prelude, each atom `Atom_<name>`, and each reference's `Ref_<name>()` its value. */
export const rustClosureBackend: GraphBackend = {
  target: "rust",
  lower(input, options) {
    const closure = checked("rust", input);
    const defs = closure.atoms.map((a) =>
      renamed(
        "rust",
        refusing("rust", a.name, () => emitRust(a.graph)),
        "pub fn f(",
        `pub fn Atom_${ident(a.name)}(`,
      ),
    );
    const refs = closure.atoms.map(
      (a) => `pub fn ${referenceName(a.name)}() -> V {\n    fun(Atom_${ident(a.name)})\n}\n`,
    );
    return [
      {
        path: `${baseName(options)}.rs`,
        contents: [RUST_PRELUDE, ...defs, ...refs].join("\n"),
      },
    ];
  },
};

export const CLOSURE_BACKENDS: Readonly<Record<EmitTarget, GraphBackend>> = {
  ts: tsClosureBackend,
  llvm: llvmClosureBackend,
  native: nativeClosureBackend,
  "wasm-gc": wasmGcClosureBackend,
  jvm: jvmClosureBackend,
  python: pythonClosureBackend,
  go: goClosureBackend,
  rust: rustClosureBackend,
};

/** A closure emitted to a target. */
export function emitClosure(
  closure: GraphClosure,
  target: EmitTarget,
  options?: BackendOptions,
): readonly EmittedFile[] {
  return CLOSURE_BACKENDS[target].lower(closure, options);
}
