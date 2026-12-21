import { spawnSync } from "node:child_process";
// SPDX-License-Identifier: Apache-2.0
/**
 * V8's read-only heap as a snapshot, as V8 ships it (#1563, DEC-DUC-V8-VALUES-001 stage A).
 *
 * - When the setup's atoms are regenerated: V8's heap setup, shaved (`atoms/v8-heap-setup.ts`),
 *   runs natively, and V8's `ReadOnlySerializer`, shaved with it, writes the read-only heap's bytes
 *   (`makeV8ReadOnlySnapshot`). `scripts/make-v8-read-only-snapshot.ts` commits them, with the hash
 *   of the atoms they were made from, to `atoms/v8-read-only-snapshot.ts` (#1681: making them takes
 *   about an hour, which every cold native build paid). `v8ReadOnlySnapshot` is those bytes, and
 *   refuses them when the atoms have changed since.
 * - In a program: the bytes are a static, and V8's `ReadOnlyDeserializer` makes the isolate's
 *   read-only heap from them (`v8ReadOnlyIsolateLibrary`). The program links only what that
 *   reaches, not the setup.
 *
 * The bound points' names are `atoms/v8/heap-setup.cc`'s.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  V8_HEAP_SETUP_ATOM_SOURCES,
  V8_HEAP_SETUP_INITIALIZERS,
  V8_HEAP_SETUP_STATICS,
} from "./atoms/v8-heap-setup.js";
import {
  V8_READ_ONLY_SNAPSHOT,
  V8_READ_ONLY_SNAPSHOT_SETUP,
} from "./atoms/v8-read-only-snapshot.js";
import { emitNativeModules } from "./emit-llvm-boxed.js";
import { liftAtom } from "./lift.js";
import { cachedObject } from "./native-runtime-atoms.js";
import { withStatics } from "./native-statics.js";
import { NOLIBC_CFLAGS, compileObject, compileRuntime } from "./native.js";
import type { StaticDef } from "./raise-c.js";

/** A fresh isolate (`yk_v8_isolate`) and the address of its heap (`yk_v8_heap`). */
const ISOLATE = "yk_v8_isolate";
const HEAP = "yk_v8_heap";
/** V8's `Heap::CreateReadOnlyHeapObjects`. */
const CREATE = "_ZN2v88internal4Heap25CreateReadOnlyHeapObjectsEv";
/** The read-only heap's snapshot: its bytes, and their count written through the pointer. */
const SERIALIZE = "yk_v8_ro_serialize";
/** An isolate whose read-only heap is deserialized from a snapshot's bytes. */
const ISOLATE_FROM = "yk_v8_isolate_from";
/** An isolate's read-only roots, in `RootIndex` order. */
export const V8_READ_ONLY_ROOTS = "yk_v8_roots";
/** musl's own state, set up before anything else runs. */
const MUSL_INIT = "yk_musl_init";

/**
 * The program's isolate: the atom that makes it, once, after the C library's and the units' globals'
 * initializers (`V8_HEAP_SETUP_INITIALIZERS`).
 */
export const V8_RUNTIME_ISOLATE = "yk_v8_runtime_isolate";
/** The static that holds the address of the snapshot's bytes (constant data). */
export const V8_SNAPSHOT_STATIC = "yk.v8.read_only_snapshot";

const big = (_k: string, v: unknown): unknown => (typeof v === "bigint" ? `${v}n` : v);

/** The driver that makes the snapshot: the setup, then the serializer, then the bytes. */
const SNAPSHOT_DRIVER = `export function f(): unknown {
  ${MUSL_INIT}();
  ${V8_HEAP_SETUP_INITIALIZERS.map((k) => `${k}();`).join(" ")}
  const isolate = ${ISOLATE}();
  if (!${CREATE}(__ykBigToF64(${HEAP}(isolate)))) return [];
  // (malloc's result is a pointer, a number; V8's Address is a 64-bit integer, a BigInt.)
  const sizeAt = malloc(4n);
  const at = __ykBigToF64(${SERIALIZE}(isolate, sizeAt));
  const size = __ykLoad32(sizeAt);
  const out: number[] = [];
  for (let i = 0; i < size; i++) out.push(__ykLoad8(at + i));
  return out;
}`;

const HARNESS = `#include <stdint.h>
typedef struct FILE FILE; extern FILE *stdout; int fputc(int, FILE *);
typedef uint64_t yk;
void yk_write(FILE *, yk);
yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);
extern yk ENTRY(void);
int main(void) {
  yk_write(stdout, yk_call_method(ENTRY(), "go", 2, 0, 0));
  fputc('\\n', stdout);
  return 0;
}
`;

/**
 * What the snapshot is made from: the setup's atoms and statics, and the code that lowers and runs
 * them (this file, the lowering, the statics, the native compiler and the runtime's object).
 */
function snapshotKey(): string {
  const h = createHash("sha256");
  h.update(v8HeapSetupHash());
  for (const f of [
    "v8-read-only-snapshot",
    "emit-llvm-boxed",
    "lift",
    "native-statics",
    "native",
  ]) {
    const ts = fileURLToPath(new URL(`./${f}.ts`, import.meta.url));
    const js = fileURLToPath(new URL(`./${f}.js`, import.meta.url));
    for (const p of [ts, js]) {
      try {
        h.update(readFileSync(p));
        break;
      } catch {
        // (The other of the two: built, or run from source.)
      }
    }
  }
  h.update(compileRuntime({ isolate: "setup", cflags: NOLIBC_CFLAGS }));
  return h.digest("hex");
}

let setupHash: string | undefined;
/** The hash of what the setup is: its atoms, statics and initializers. */
export function v8HeapSetupHash(): string {
  if (setupHash !== undefined) return setupHash;
  const h = createHash("sha256");
  h.update(JSON.stringify([V8_HEAP_SETUP_ATOM_SOURCES, V8_HEAP_SETUP_STATICS], big));
  h.update(V8_HEAP_SETUP_INITIALIZERS.join(","));
  setupHash = h.digest("hex");
  return setupHash;
}

/**
 * V8's read-only heap's snapshot, made now: the setup and the serializer, shaved, lowered natively
 * and run. Cached on disk by what makes it. Its bytes differ from one run to the next where they
 * hold the addresses the run's pages had, which V8's deserializer relocates.
 */
export function makeV8ReadOnlySnapshot(): Uint8Array {
  return cachedObject(`v8-read-only-snapshot\0${snapshotKey()}`, makeSnapshot);
}

/**
 * V8's read-only heap's snapshot, as committed (`atoms/v8-read-only-snapshot.ts`). Refused when the
 * setup's atoms are not the ones it was made from: the deserializer is lowered from those atoms,
 * and a snapshot is read only by the code that wrote it.
 */
export function v8ReadOnlySnapshot(): Uint8Array {
  if (V8_READ_ONLY_SNAPSHOT_SETUP !== v8HeapSetupHash())
    throw new Error(
      "atoms/v8-read-only-snapshot.ts was made from other heap-setup atoms than these: run scripts/make-v8-read-only-snapshot.ts",
    );
  return Uint8Array.from(Buffer.from(V8_READ_ONLY_SNAPSHOT.join(""), "base64"));
}

function makeSnapshot(): Uint8Array {
  const sources = new Map<string, string>(
    Object.entries(V8_HEAP_SETUP_ATOM_SOURCES).map(([n, a]) => [n, a.source]),
  );
  sources.set("go", SNAPSHOT_DRIVER);
  const dir = mkdtempSync(join(tmpdir(), "yakcc-v8-snapshot-"));
  try {
    const { ir, entry } = lowerModule(
      "v8_snapshot.js",
      sources,
      new Map(Object.entries(V8_HEAP_SETUP_STATICS)),
      ["go"],
    );
    const irFile = join(dir, "m.ll");
    writeFileSync(irFile, ir);
    writeFileSync(
      join(dir, "m.o"),
      compileObject({ ir, irFile, symbol: "", params: [], result: "i64" }),
    );
    writeFileSync(join(dir, "yk.o"), compileRuntime({ isolate: "setup", cflags: NOLIBC_CFLAGS }));
    writeFileSync(join(dir, "h.c"), HARNESS);
    // (Linked as a program with no C library is, #2153: the runtime's stored atoms, its own _start
    // and stdio; libgcc for the compiler's helpers.)
    const cc = spawnSync(
      "cc",
      [
        ...NOLIBC_CFLAGS,
        "-nostdlib",
        "-static",
        "-no-pie",
        `-DENTRY=${entry}`,
        "h.c",
        "m.o",
        "yk.o",
        "-lgcc",
        "-o",
        "run",
      ],
      { cwd: dir },
    );
    if (cc.status !== 0) throw new Error(`the snapshot's program: ${cc.stderr}`);
    const run = spawnSync(join(dir, "run"), [], { input: "", maxBuffer: 1 << 26 });
    if (run.status !== 0)
      throw new Error(`V8's read-only setup and serializer failed (${run.status}): ${run.stderr}`);
    const bytes = writtenBytes(run.stdout.toString());
    if (bytes.length === 0) throw new Error("V8's read-only heap setup failed");
    return bytes;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The bytes the snapshot's program wrote: `yk_write`'s text of an array of numbers (`a<count>`, then
 * `n<the number's 64 bits, in hex>` for each). Anything else is refused.
 */
function writtenBytes(text: string): Uint8Array {
  const words = text.trim().split(" ");
  const head = /^a(\d+)$/.exec(words[0] ?? "");
  if (head === null || Number(head[1]) !== words.length - 1)
    throw new Error(`the snapshot's program wrote no array of bytes: ${text.slice(0, 80)}`);
  const view = new DataView(new ArrayBuffer(8));
  const out = new Uint8Array(words.length - 1);
  for (let i = 1; i < words.length; i++) {
    const w = words[i] as string;
    if (!/^n[0-9a-f]{16}$/.test(w)) throw new Error(`the snapshot's program wrote ${w} for a byte`);
    view.setBigUint64(0, BigInt(`0x${w.slice(1)}`));
    const b = view.getFloat64(0);
    if (!Number.isInteger(b) || b < 0 || b > 255)
      throw new Error(`the snapshot's program wrote ${b} for a byte`);
    out[i - 1] = b;
  }
  return out;
}

/** A module of atoms, lowered natively: its IR, and its entry's symbol. */
function lowerModule(
  id: string,
  sources: ReadonlyMap<string, string>,
  statics: ReadonlyMap<string, StaticDef>,
  exports: readonly string[],
): { ir: string; entry: string } {
  const statements = [
    ...[...sources].map(([n, s]) => ({
      kind: "function" as const,
      declares: [n],
      graph: liftAtom(s),
    })),
    {
      kind: "statement" as const,
      declares: [],
      graph: liftAtom(`module.exports = { ${exports.join(", ")} };`),
    },
  ];
  const { irParts, symbols } = emitNativeModules(withStatics([{ id, statements }], statics));
  return { ir: irParts.join("\n"), entry: symbols[id] as string };
}

/** An atom's calls and the statics it takes the address of: the names in its source. */
function referencesOf(source: string): { names: Set<string>; statics: Set<string> } {
  const names = new Set(source.match(/[A-Za-z_$][\w$]*/g) ?? []);
  const statics = new Set<string>();
  for (const m of source.matchAll(/__ykStatic\(("(?:[^"\\]|\\.)*")\)/g))
    statics.add(JSON.parse(m[1] as string) as string);
  return { names, statics };
}

/**
 * The atoms and statics a set of roots reaches: each atom's calls, the statics it uses, and the
 * functions and statics those statics' initializers point at.
 */
export function atomsReached(
  sources: ReadonlyMap<string, string>,
  statics: ReadonlyMap<string, StaticDef>,
  roots: readonly string[],
): { atoms: Set<string>; statics: Set<string> } {
  const atoms = new Set<string>();
  const used = new Set<string>();
  const todo = [...roots];
  const visitStatic = (k: string): void => {
    if (used.has(k)) return;
    used.add(k);
    for (const item of statics.get(k)?.init ?? []) {
      if ("fn" in item) todo.push(item.fn);
      if ("static" in item) visitStatic(item.static);
    }
  };
  while (todo.length > 0) {
    const n = todo.pop() as string;
    if (atoms.has(n)) continue;
    const source = sources.get(n);
    if (source === undefined) continue;
    atoms.add(n);
    const refs = referencesOf(source);
    for (const m of refs.names) if (!atoms.has(m) && sources.has(m)) todo.push(m);
    for (const k of refs.statics) visitStatic(k);
  }
  return { atoms, statics: used };
}

/** What a program links to make its isolate: its atoms and statics, by name and key. */
export interface V8IsolateLibrary {
  readonly sources: Map<string, string>;
  readonly statics: Map<string, StaticDef>;
}

/** The setup's atoms and statics, and the initializers every isolate needs first. */
function setupLibrary(): {
  all: Map<string, string>;
  allStatics: Map<string, StaticDef>;
  init: string;
} {
  const all = new Map<string, string>(
    Object.entries(V8_HEAP_SETUP_ATOM_SOURCES).map(([n, a]) => [n, a.source]),
  );
  const allStatics = new Map<string, StaticDef>(Object.entries(V8_HEAP_SETUP_STATICS));
  const init = [MUSL_INIT, ...V8_HEAP_SETUP_INITIALIZERS].map((k) => `${k}();`).join(" ");
  return { all, allStatics, init };
}

/** The library's atoms and statics that the isolate's atom and the roots' reach. */
function reachedLibrary(
  all: Map<string, string>,
  allStatics: Map<string, StaticDef>,
): V8IsolateLibrary {
  const reached = atomsReached(all, allStatics, [V8_RUNTIME_ISOLATE, V8_READ_ONLY_ROOTS]);
  return {
    sources: new Map([...all].filter(([n]) => reached.atoms.has(n))),
    statics: new Map([...allStatics].filter(([k]) => reached.statics.has(k))),
  };
}

/**
 * What a program links to make its isolate from the snapshot: the atom `V8_RUNTIME_ISOLATE`,
 * which gives V8's deserializer the bytes, and the setup's atoms and statics it reaches (V8's
 * deserializer, not the setup), with the address of the bytes as the static `V8_SNAPSHOT_STATIC`.
 */
export function v8ReadOnlyIsolateLibrary(bytes: Uint8Array): V8IsolateLibrary {
  const { all, allStatics, init } = setupLibrary();
  all.set(
    V8_RUNTIME_ISOLATE,
    `export function ${V8_RUNTIME_ISOLATE}(): bigint {
  ${init}
  const at = __ykBigToF64(__ykI64(__ykLoad64(__ykStatic(${JSON.stringify(V8_SNAPSHOT_STATIC)}))));
  return ${ISOLATE_FROM}(__ykNumToBig(at), ${bytes.length});
}`,
  );
  // (A static's \`data\` item is the address of constant data, as a \`const uint8_t *\` initialized
  // with a string is: the static is that pointer, and the bytes are read-only, as V8's are.)
  allStatics.set(V8_SNAPSHOT_STATIC, {
    size: 8,
    align: 8,
    init: [{ offset: 0, data: { kind: "u8", values: [...bytes] } }],
  });
  return reachedLibrary(all, allStatics);
}

/**
 * What a program links to make its isolate by running V8's read-only setup itself: the atom
 * `V8_RUNTIME_ISOLATE` and the setup's atoms. The same isolate as the snapshot's, made the slow way;
 * for an isolate without a snapshot.
 */
export function v8SetupIsolateLibrary(): V8IsolateLibrary {
  const { all, allStatics, init } = setupLibrary();
  all.set(
    V8_RUNTIME_ISOLATE,
    `export function ${V8_RUNTIME_ISOLATE}(): bigint {
  ${init}
  const isolate = ${ISOLATE}();
  if (!${CREATE}(__ykBigToF64(${HEAP}(isolate)))) return 0n;
  return isolate;
}`,
  );
  return reachedLibrary(all, allStatics);
}
