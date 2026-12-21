// SPDX-License-Identifier: Apache-2.0
/**
 * The atoms the native runtime calls (#1516): V8's BigInt library (`atoms/v8-bigint.ts`, shaved
 * from V8 12.4's src/bigint) and its number conversions (`atoms/v8-numbers.ts`, shaved from
 * src/numbers/conversions.cc and src/base/numbers) and ICU's root-locale case mapping
 * (`atoms/icu-case.ts`, what V8 calls for String.prototype.toUpperCase and toLowerCase as Node
 * builds it) and its Date (`atoms/v8-date.ts`, shaved from src/date: the calendar's arithmetic and
 * Date.parse's reader), with the C library's they call (musl's),
 * lowered as one module whose exports are its functions. The runtime evaluates the module once and calls its functions
 * by name, where it has replaced its own code with V8's.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ICU_CASE_ATOM_SOURCES, ICU_CASE_STATICS } from "./atoms/icu-case.js";
import { RUNTIME_RAISED } from "./atoms/runtime.js";
import { V8_BIGINT_ATOM_SOURCES, V8_BIGINT_STATICS } from "./atoms/v8-bigint.js";
import { V8_DATE_ATOM_SOURCES, V8_DATE_INITIALIZERS, V8_DATE_STATICS } from "./atoms/v8-date.js";
import { V8_NUMBERS_ATOM_SOURCES, V8_NUMBERS_STATICS } from "./atoms/v8-numbers.js";
import { V8_STRINGS_ATOM_SOURCES, V8_STRINGS_STATICS } from "./atoms/v8-strings.js";
import { emitNativeModules } from "./emit-llvm-boxed.js";
import { liftAtom } from "./lift.js";
import { withStatics } from "./native-statics.js";
import type { StaticDef } from "./raise-c.js";
import {
  v8ReadOnlyIsolateLibrary,
  v8ReadOnlySnapshot,
  v8SetupIsolateLibrary,
} from "./v8-read-only-snapshot.js";

/** The module's id; its entry is the symbol the runtime calls (`YK_V8_BIGINT_ENTRY`). */
const ID = "yk_v8_bigint.js";

const big = (_k: string, v: unknown): unknown => (typeof v === "bigint" ? `${v}n` : v);

/**
 * How the runtime makes the program's isolate (#1563): from the read-only snapshot's bytes, made
 * once at build time ("snapshot", what a program links), or by running V8's read-only setup itself
 * ("setup": only the program that makes the snapshot, which cannot link the bytes it makes). The
 * setup at run time costs a program about 40 ms at startup and 8 MB of code; the snapshot does not.
 */
export type RuntimeIsolate = "snapshot" | "setup";

/** The isolate's atoms and statics, as the libraries' records are: by name and key. */
function isolateLibrary(
  isolate: RuntimeIsolate,
): [Record<string, string>, Record<string, StaticDef>] {
  const lib =
    isolate === "setup" ? v8SetupIsolateLibrary() : v8ReadOnlyIsolateLibrary(v8ReadOnlySnapshot());
  return [Object.fromEntries(lib.sources), Object.fromEntries(lib.statics)];
}

/** An atom's source with the units' names taken out of its calls to internal functions. */
function unitLocal(source: string): string {
  return source
    .replace(/\b(_Z\w*?)__[a-z][a-z0-9_]*\b/g, "$1__unit")
    .replace(/"vtable:[^":]+:/g, '"vtable:unit:');
}

const memo = new Map<
  RuntimeIsolate,
  { ir: string; entry: string; library: ReadonlyMap<string, number> }
>();
/**
 * The atoms' module: its LLVM IR, its entry's symbol, and the library of each function the runtime's
 * libraries have (by its symbol, `ykv8.m0_s<k>`: each specialization's name is that and a suffix);
 * the isolate's own functions are in none.
 */
export function runtimeAtomsModule(isolate: RuntimeIsolate = "snapshot"): {
  ir: string;
  entry: string;
  library: ReadonlyMap<string, number>;
} {
  const known = memo.get(isolate);
  if (known !== undefined) return known;
  // The libraries' atoms, one function each: a name both have (musl's memcpy) is the same atom.
  const sources = new Map<string, string>();
  const statics = new Map<string, StaticDef>();
  const [isolateAtoms, isolateStatics] = isolateLibrary(isolate);
  for (const [atoms, defs] of [
    [V8_BIGINT_ATOM_SOURCES, V8_BIGINT_STATICS],
    [V8_NUMBERS_ATOM_SOURCES, V8_NUMBERS_STATICS],
    [ICU_CASE_ATOM_SOURCES, ICU_CASE_STATICS],
    [V8_DATE_ATOM_SOURCES, V8_DATE_STATICS],
    [V8_STRINGS_ATOM_SOURCES, V8_STRINGS_STATICS],
    // The program's isolate (#1563): its read-only roots and hash seed, for strings in V8's layout.
    [isolateAtoms, isolateStatics],
  ] as const) {
    for (const [n, a] of Object.entries(atoms)) {
      const source = typeof a === "string" ? a : a.source;
      const known = sources.get(n);
      if (known !== undefined) {
        // (Two units' copies of an inline function are the same atom when they differ only in
        // which unit's copy of an internal function, or of a vtable a class with no key function
        // has in every unit, they use: each library has its own, as a linker folds them.)
        if (unitLocal(known) !== unitLocal(source))
          throw new Error(`the runtime's atoms: two definitions of ${n}`);
        continue;
      }
      sources.set(n, source);
    }
    for (const [k, d] of Object.entries(defs)) {
      const known = statics.get(k);
      if (known !== undefined && JSON.stringify(known, big) !== JSON.stringify(d, big))
        throw new Error(`the runtime's atoms: two definitions of the static ${k}`);
      statics.set(k, d);
    }
  }
  const names = [...sources.keys()];
  // The libraries' C++ globals whose initializers run code, constructed when the module is loaded,
  // before any of its functions is called (as a program's static initialization runs before main).
  const initializers = [...V8_DATE_INITIALIZERS];
  const statements = [
    ...names.map((n) => ({
      kind: "function" as const,
      declares: [n],
      graph: liftAtom(sources.get(n) as string),
    })),
    ...(initializers.length > 0
      ? [
          {
            kind: "statement" as const,
            declares: [],
            graph: liftAtom(initializers.map((k) => `${k}();`).join("\n")),
          },
        ]
      : []),
    {
      kind: "statement" as const,
      declares: [],
      graph: liftAtom(`module.exports = { ${names.join(", ")} };`),
    },
  ];
  const modules = withStatics([{ id: ID, statements }], statics);
  // (Each function's library, by the first of the runtime's libraries that has it; the isolate's
  // own atoms, which the runtime's libraries do not have too, none; nor the functions only the
  // initializers call, which run once, when the module is loaded.)
  const libraries = [
    V8_BIGINT_ATOM_SOURCES,
    V8_NUMBERS_ATOM_SOURCES,
    ICU_CASE_ATOM_SOURCES,
    V8_DATE_ATOM_SOURCES,
    V8_STRINGS_ATOM_SOURCES,
  ].map((atoms) => new Set(Object.keys(atoms)));
  const library = new Map<string, number>();
  const once = loadOnly(sources, initializers);
  (modules[0]?.statements ?? []).forEach((st, k) => {
    const n = st.declares[0];
    if (st.kind !== "function" || n === undefined || once.has(n)) return;
    const lib = libraries.findIndex((names) => names.has(n));
    // (A static's accessors, which withStatics adds, with the first library.)
    if (lib >= 0 || !(n in isolateAtoms)) library.set(`ykv8.m0_s${k}`, Math.max(lib, 0));
  });
  const { ir, symbols } = emitNativeModules(modules);
  const made = {
    ir: keepRuntimeLeaves(ownSymbols(ir, symbols[ID] as string)),
    entry: symbols[ID] as string,
    library,
  };
  memo.set(isolate, made);
  return made;
}

/**
 * The functions only the initializers call, they themselves included: they run once, when the
 * module is loaded (V8's flags' constructor, 1,400 lines, among them: #1681). A function is called
 * by each atom whose source names it.
 */
export function loadOnly(
  sources: ReadonlyMap<string, string>,
  initializers: readonly string[],
): ReadonlySet<string> {
  const callers = new Map<string, Set<string>>();
  for (const [n, source] of sources)
    for (const id of new Set(source.match(/[A-Za-z_$][\w$]*/g) ?? []))
      if (id !== n && sources.has(id)) {
        const set = callers.get(id);
        if (set === undefined) callers.set(id, new Set([n]));
        else set.add(n);
      }
  const once = new Set(initializers.filter((n) => sources.has(n)));
  for (let changed = true; changed; ) {
    changed = false;
    for (const [n, from] of callers)
      if (!once.has(n) && [...from].every((c) => once.has(c))) {
        once.add(n);
        changed = true;
      }
  }
  return once;
}

/**
 * The leaves the runtime calls (`yk_leaf_free`), by their names in its stored atoms (#2153 Step A):
 * the stored set is yk.c raised (atoms-runtime.test.ts keeps them equal), so a build reads no file of
 * runtime/ for them.
 */
function runtimeLeaves(): string[] {
  const names = new Set<string>();
  for (const r of Object.values(RUNTIME_RAISED))
    for (const a of Object.values(r.atoms))
      for (const n of `${a.source}\n${JSON.stringify(a.calls ?? null)}`.match(/\byk_leaf_\w+/g) ??
        [])
        names.add(n);
  return [...names].sort();
}

/**
 * The leaves the runtime calls, kept: a leaf is `linkonce_odr`, which opt drops once every call in
 * the module is inlined, and the runtime's own calls would find no definition (#1681). As `weak_odr`
 * it stays, and a program's copy of the same leaf is the same definition.
 */
function keepRuntimeLeaves(ir: string): string {
  let out = ir;
  for (const leaf of runtimeLeaves())
    out = out.replace(
      new RegExp(`^define linkonce_odr ([^@\\n]*)@${leaf}\\(`, "m"),
      `define weak_odr $1@${leaf}(`,
    );
  return out;
}

/**
 * The module's own symbols prefixed (`ykv8.`): a module's functions, constants and strings are named
 * as every program's are (m0_s0, m0.init, .str3); its entry and the definitions every module shares
 * (linkonce_odr: the leaves) and LLVM's own (`llvm.global_ctors`) keep their names.
 */
function ownSymbols(ir: string, entry: string): string {
  const own = new Set<string>();
  for (const m of ir.matchAll(
    /^(?:@("[^"]+"|[\w.$]+) = (?!linkonce_odr|external)|define (?!linkonce_odr)[^@]*@("[^"]+"|[\w.$]+)\()/gm,
  )) {
    const name = (m[1] ?? m[2]) as string;
    // (LLVM's own, `llvm.global_ctors`: the key constructor's registration, by its name.)
    if (name !== entry && !name.startsWith("llvm.")) own.add(name);
  }
  return ir.replace(/@("[^"]+"|[\w.$]+)/g, (whole, name: string) => {
    if (!own.has(name)) return whole;
    return name.startsWith('"') ? `@"ykv8.${name.slice(1)}` : `@"ykv8.${name}"`;
  });
}

/** The atoms' module's entry: its id's (the emitter names a module's entry by its id). */
export const RUNTIME_ATOMS_ENTRY = "yk_module_yk_v8_bigint_js";

/**
 * What the atoms' object is made of: the libraries' atoms, and the lowering's own code (every
 * source of this package that is not a test), for a key that needs no lowering to compute.
 */
let sourcesKey: string | undefined;
function atomsSourcesKey(): string {
  if (sourcesKey !== undefined) return sourcesKey;
  const h = createHash("sha256");
  h.update(
    JSON.stringify(
      [
        V8_BIGINT_ATOM_SOURCES,
        V8_NUMBERS_ATOM_SOURCES,
        ICU_CASE_ATOM_SOURCES,
        V8_DATE_ATOM_SOURCES,
        V8_STRINGS_ATOM_SOURCES,
      ],
      big,
    ),
  );
  h.update(
    JSON.stringify(
      [
        V8_BIGINT_STATICS,
        V8_NUMBERS_STATICS,
        ICU_CASE_STATICS,
        V8_DATE_STATICS,
        V8_STRINGS_STATICS,
      ],
      big,
    ),
  );
  h.update(JSON.stringify(V8_DATE_INITIALIZERS));
  h.update(runtimeLeaves().join(","));
  // (The sources this module loads, its imports' closure: an edit elsewhere in the package, to
  // the program record or another target's emitter, leaves the atoms as they are.)
  const src = dirname(fileURLToPath(import.meta.url));
  const self = fileURLToPath(import.meta.url);
  const ext = self.endsWith(".ts") ? ".ts" : ".js";
  const seen = new Set<string>();
  const todo = [self];
  while (todo.length > 0) {
    const file = todo.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    // (Value imports and re-exports of the package's own modules; a type-only one loads nothing.)
    for (const m of text.matchAll(
      /^(?:import|export)\s+(type\s+)?(?:[^;]*?\sfrom\s+)?"(\.{1,2}\/[^"]+)\.js";/gms,
    )) {
      if (m[1] !== undefined) continue;
      const next = join(dirname(file), `${m[2] as string}${ext}`);
      if (next.startsWith(src) && existsSync(next)) todo.push(next);
    }
  }
  for (const f of [...seen].sort()) h.update(f.slice(src.length)).update(readFileSync(f));
  // (And how it is compiled: native.ts, whose compileObject the caller passes in.)
  const compiler = join(src, `native${ext}`);
  if (existsSync(compiler)) h.update(readFileSync(compiler));
  sourcesKey = h.digest("hex");
  return sourcesKey;
}

/**
 * The atoms' object for a target, cached on disk by what makes it (atomsSourcesKey) and the
 * target: lowering and compiling it takes minutes, and it is the same for every program.
 */
export function runtimeAtomsObject(
  triple: string,
  compile: (
    ir: string,
    group: { readonly of: (name: string) => number | undefined; readonly groups: number },
  ) => Uint8Array,
  isolate: RuntimeIsolate = "snapshot",
): Uint8Array {
  return cachedObject(`${triple}\0${isolate}\0${atomsSourcesKey()}`, () => {
    const atoms = runtimeAtomsModule(isolate);
    if (atoms.entry !== RUNTIME_ATOMS_ENTRY)
      throw new Error(`the runtime's atoms' entry is ${atoms.entry}, not ${RUNTIME_ATOMS_ENTRY}`);
    // (Each of the runtime's libraries, which a program spends its time in, optimized as a whole,
    // in parallel; the isolate's atoms, which run once per program, in parts beside them: #1681.
    // The strings' few atoms are with the numbers', which they call; the module's own functions,
    // its initializer and its leaves, with them too.)
    const groupOf = [0, 1, 2, 3, 1];
    return compile(atoms.ir, {
      of: (name) => {
        const m = /^ykv8\.m0_s\d+/.exec(name);
        if (m === null) return 1;
        const lib = atoms.library.get(m[0]);
        return lib === undefined ? undefined : groupOf[lib];
      },
      groups: 4,
    });
  });
}

/** An object cached on disk by a key's hash. */
export function cachedObject(what: string, compile: () => Uint8Array): Uint8Array {
  const dir = join(tmpdir(), "yakcc-native-cache");
  const key = createHash("sha256").update(what).digest("hex");
  const path = join(dir, `${key}.o`);
  mkdirSync(dir, { recursive: true });
  // One process compiles it; the others wait for its object. A lock whose process is gone (killed,
  // or the machine restarted), or held past two hours, is taken over.
  const lock = `${path}.lock`;
  const owner = join(lock, "pid");
  const pause = new Int32Array(new SharedArrayBuffer(4));
  // The owner: the machine's boot and the process. After a restart process ids start again, and
  // an old one can be a live thread's now: a lock from another boot is stale whatever its id.
  const bootId = (): string => {
    try {
      return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    } catch {
      return "";
    }
  };
  const ownerGone = (): boolean => {
    let boot: string;
    let pid: number;
    try {
      const [b, p] = readFileSync(owner, "utf8").trim().split(" ");
      boot = b ?? "";
      pid = Number(p);
    } catch {
      // (No owner written: an old lock's, or one just made; its age decides.)
      return false;
    }
    if (boot !== bootId()) return true;
    if (!Number.isInteger(pid) || pid <= 0) return false;
    // (A process, not a thread of another: its thread group is itself.)
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      return !new RegExp(`^Tgid:\\s*${pid}$`, "m").test(status);
    } catch {
      try {
        process.kill(pid, 0);
        return false;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ESRCH";
      }
    }
  };
  for (;;) {
    if (existsSync(path)) return new Uint8Array(readFileSync(path));
    try {
      mkdirSync(lock);
      writeFileSync(owner, `${bootId()} ${process.pid}`);
      break;
    } catch {
      try {
        if (ownerGone() || Date.now() - statSync(lock).mtimeMs > 2 * 3600_000)
          rmSync(lock, { recursive: true, force: true });
      } catch {
        // (released meanwhile)
      }
      Atomics.wait(pause, 0, 0, 2000);
    }
  }
  try {
    if (existsSync(path)) return new Uint8Array(readFileSync(path));
    const obj = compile();
    const part = `${path}.${process.pid}.part`;
    writeFileSync(part, obj);
    renameSync(part, path);
    return obj;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
