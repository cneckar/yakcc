// SPDX-License-Identifier: Apache-2.0
/**
 * V8's own heap setup, shaved, run (#1563, DEC-DUC-V8-VALUES-001 stage 0):
 * `Heap::CreateReadOnlyHeapObjects` (`atoms/v8-heap-setup.ts`) on the isolate
 * `atoms/v8/heap-setup.cc` makes, allocating through its bound points. It runs as raised, over C
 * memory, and natively, lowered with the rest of the module. Both make every read-only root, and
 * the same ones, and they are V8's objects: every root's map is a Map whose map is the one meta
 * map, and the roots have the instance types V8 gives them (the Oddballs, the hole, the empty
 * string and arrays, the internalized strings, the symbols, the scope infos, the numbers). Then
 * (stage A) V8's read-only serializer writes that heap's snapshot, and V8's deserializer makes a
 * fresh isolate's read-only heap from it: the same roots, at the same offsets in their pages.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { canRun, decode } from "./__fixtures__/native-harness.js";
import { V8_HEAP_SETUP } from "./__fixtures__/v8-heap-setup-library.js";
import {
  V8_HEAP_SETUP_ATOM_SOURCES,
  V8_HEAP_SETUP_INITIALIZERS,
  V8_HEAP_SETUP_STATICS,
} from "./atoms/v8-heap-setup.js";
import { V8_READ_ONLY_SNAPSHOT_SETUP } from "./atoms/v8-read-only-snapshot.js";
import { emitNativeModules } from "./emit-llvm-boxed.js";
import { liftAtom } from "./lift.js";
import { withStatics } from "./native-statics.js";
import { compileObject, compileRuntime } from "./native.js";
import { type StaticDef, createCMemory, createCSystem } from "./raise-c.js";
import { V8_INSTANCE_TYPE, V8_ISOLATE, V8_LAYOUT, V8_ROOT_INDEX } from "./v8-layout.js";
import {
  V8_READ_ONLY_ROOTS,
  V8_RUNTIME_ISOLATE,
  v8HeapSetupHash,
  v8ReadOnlyIsolateLibrary,
  v8ReadOnlySnapshot,
} from "./v8-read-only-snapshot.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-v8-heap-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The roots read: the read-only ones, the first in `RootIndex` order (`V8_ROOT_INDEX`). */
const ROOTS = V8_ISOLATE.readOnlyRoots;
const MAP_INSTANCE_TYPE = (V8_LAYOUT as { Map: { instanceType: number } }).Map.instanceType;
const typeName = new Map(Object.entries(V8_INSTANCE_TYPE).map(([k, v]) => [v as number, k]));

/**
 * The setup's result as each run reports it: whether it succeeded, then each root's map's instance
 * type (-1 for a root not made yet), then whether every map's map is the same meta map.
 */
type Report = [boolean, ...number[]];

/**
 * The read-only snapshot's round trip: its size in bytes, how many roots the isolate deserialized
 * from it has at the same offset in their page as the setup made them, then each of its roots'
 * map's instance type.
 */
type Snapshot = number[];

/** Where in its 256 KiB page an object is. */
const PAGE_MASK = (1n << 18n) - 1n;

interface Run {
  report: Report;
  metas: number;
  snapshot: Snapshot;
}

const atoms = new Map(Object.entries(V8_HEAP_SETUP_ATOM_SOURCES));
const statics = new Map(Object.entries(V8_HEAP_SETUP_STATICS));

/** The setup as raised, over C memory: the atoms as JavaScript functions. */
function runRaised(): Run {
  const memory = createCMemory();
  const system = createCSystem(memory);
  const env = link(atoms, false, memory, [{ statics }], system.leaves as Record<string, Fn>);
  (env.yk_musl_init as Fn)();
  for (const k of V8_HEAP_SETUP_INITIALIZERS) (env[k] as Fn)();
  const L = memory.leaves as unknown as Record<string, Fn>;
  const isolate = env[V8_HEAP_SETUP.isolate]?.() as bigint;
  const heap = Number(env[V8_HEAP_SETUP.heap]?.(isolate) as bigint);
  const ok = env[V8_HEAP_SETUP.create]?.(heap) as boolean;
  const mapOf = (tagged: bigint): bigint => L.__ykLoad64?.(Number(tagged) - 1) as bigint;
  const metas = new Set<bigint>();
  const read = (of: bigint): { types: number[]; offsets: bigint[] } => {
    const roots = Number(env[V8_HEAP_SETUP.roots]?.(of) as bigint);
    const types: number[] = [];
    const offsets: bigint[] = [];
    for (let i = 0; i < ROOTS; i++) {
      const t = L.__ykLoad64?.(roots + 8 * i) as bigint;
      offsets.push(t & PAGE_MASK);
      if ((t & 1n) === 0n) {
        types.push(-1);
        continue;
      }
      const map = mapOf(t);
      metas.add(mapOf(map));
      types.push(L.__ykLoad16?.(Number(map) - 1 + MAP_INSTANCE_TYPE) as number);
    }
    return { types, offsets };
  };
  const made = read(isolate);
  const report: Report = [ok, ...made.types];
  const metaCount = metas.size;
  const sizeAt = Number((env.malloc as Fn)(4n) as bigint);
  const bytes = env[V8_HEAP_SETUP.serialize]?.(isolate, sizeAt) as bigint;
  const size = L.__ykLoad32?.(sizeAt) as number;
  const again = read(env[V8_HEAP_SETUP.isolateFrom]?.(bytes, size) as bigint);
  const sameOffsets = again.offsets.filter((o, i) => o === made.offsets[i]).length;
  return { report, metas: metaCount, snapshot: [size, sameOffsets, ...again.types] };
}

/** The setup lowered natively with the module: the same reading, as a driver atom. */
const DRIVER = `export function f(): unknown {
  yk_musl_init();
  ${V8_HEAP_SETUP_INITIALIZERS.map((k) => `${k}();`).join(" ")}
  const isolate = ${V8_HEAP_SETUP.isolate}();
  const heap = __ykBigToF64(${V8_HEAP_SETUP.heap}(isolate));
  const ok = ${V8_HEAP_SETUP.create}(heap);
  let meta = 0n;
  let metas = 0;
  const read = (of: bigint, types: unknown[], offsets: bigint[]): void => {
    const roots = __ykBigToF64(${V8_HEAP_SETUP.roots}(of));
    for (let i = 0; i < ${ROOTS}; i++) {
      const t = __ykLoad64(roots + 8 * i);
      offsets.push(t & ${PAGE_MASK}n);
      if ((t & 1n) === 0n) { types.push(-1); continue; }
      const map = __ykLoad64(__ykBigToF64(t) - 1);
      const mm = __ykLoad64(__ykBigToF64(map) - 1);
      if (mm !== meta) { meta = mm; metas++; }
      types.push(__ykLoad16(__ykBigToF64(map) - 1 + ${MAP_INSTANCE_TYPE}));
    }
  };
  const out: unknown[] = [ok];
  const offsets: bigint[] = [];
  read(isolate, out, offsets);
  const madeMetas = metas;
  // (malloc's result is a pointer, a number.)
  const sizeAt = malloc(4n);
  const bytes = ${V8_HEAP_SETUP.serialize}(isolate, sizeAt);
  const size = __ykLoad32(sizeAt);
  const types: unknown[] = [];
  const again: bigint[] = [];
  read(${V8_HEAP_SETUP.isolateFrom}(bytes, size), types, again);
  let same = 0;
  for (let i = 0; i < ${ROOTS}; i++) if (again[i] === offsets[i]) same++;
  return [out, madeMetas, [size, same, ...types]];
}`;

const HARNESS = `#include <stdio.h>
#include <stdint.h>
#include <string.h>
typedef uint64_t yk;
yk yk_read(FILE *); void yk_write(FILE *, yk);
yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);
extern yk ENTRY(void);
int main(void) {
  yk exports = ENTRY();
  yk_write(stdout, yk_call_method(exports, "go", 2, 0, 0));
  fputc('\\n', stdout);
  return 0;
}
`;

/** A native module of atoms and a driver `go`, linked with the runtime and run: its result. */
function runModule(
  name: string,
  sources: ReadonlyMap<string, string>,
  moduleStatics: ReadonlyMap<string, StaticDef>,
): unknown {
  const statements = [
    ...[...sources].map(([n, s]) => ({
      kind: "function" as const,
      declares: [n],
      graph: liftAtom(s),
    })),
    { kind: "statement" as const, declares: [], graph: liftAtom("module.exports = { go };") },
  ];
  const { irParts, symbols } = emitNativeModules(
    withStatics([{ id: "heap.js", statements }], moduleStatics),
  );
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  const irFile = join(dir, "m.ll");
  writeFileSync(irFile, irParts.join("\n"));
  writeFileSync(
    join(dir, "m.o"),
    compileObject({ ir: irParts.join("\n"), irFile, symbol: "", params: [], result: "i64" }),
  );
  writeFileSync(join(dir, "yk.o"), compileRuntime());
  writeFileSync(join(dir, "h.c"), HARNESS);
  const cc = spawnSync(
    "cc",
    [`-DENTRY=${symbols["heap.js"]}`, "h.c", "m.o", "yk.o", "-lm", "-o", "run"],
    { cwd: dir },
  );
  if (cc.status !== 0) throw new Error(cc.stderr.toString());
  const run = spawnSync(join(dir, "run"), [], { input: "", maxBuffer: 1 << 26 });
  if (run.status !== 0) throw new Error(`the run failed (${run.status}): ${run.stderr}`);
  return decode(run.stdout.toString().trim());
}

let nativeRun: Run | undefined;
function runNative(): Run {
  if (nativeRun !== undefined) return nativeRun;
  const sources = new Map([...[...atoms].map(([n, a]) => [n, a.source] as const), ["go", DRIVER]]);
  const [report, metas, snapshot] = runModule("native", sources, statics) as [
    Report,
    number,
    Snapshot,
  ];
  nativeRun = { report, metas, snapshot };
  return nativeRun;
}

/**
 * A program's isolate, made as a program makes it: the library `v8ReadOnlyIsolateLibrary` gives
 * (V8's deserializer and the snapshot's bytes, not the setup), lowered natively and run. Each
 * read-only root's map's instance type (-1 for a root not made), and how many atoms it links.
 */
function runFromSnapshot(): { types: number[]; atoms: number } {
  const library = v8ReadOnlyIsolateLibrary(v8ReadOnlySnapshot());
  const driver = `export function f(): unknown {
  const roots = __ykBigToF64(${V8_READ_ONLY_ROOTS}(${V8_RUNTIME_ISOLATE}()));
  const types: unknown[] = [];
  for (let i = 0; i < ${ROOTS}; i++) {
    const t = __ykLoad64(roots + 8 * i);
    if ((t & 1n) === 0n) { types.push(-1); continue; }
    const map = __ykLoad64(__ykBigToF64(t) - 1);
    types.push(__ykLoad16(__ykBigToF64(map) - 1 + ${MAP_INSTANCE_TYPE}));
  }
  return types;
}`;
  const sources = new Map([...library.sources, ["go", driver]]);
  const types = runModule("snapshot", sources, library.statics) as number[];
  return { types, atoms: library.sources.size };
}

/** Every read-only root is made, and these, by `RootIndex`, have V8's instance types. */
function expectV8Roots({ report, metas, snapshot }: Run): void {
  const [ok, ...types] = report;
  expect(ok).toBe(true);
  expect(metas).toBe(1);
  expect(types).toHaveLength(ROOTS);
  const notMade = Object.entries(V8_ROOT_INDEX).filter(([, i]) => i < ROOTS && types[i] === -1);
  expect(notMade.map(([name]) => name)).toEqual([]);
  const type = (root: keyof typeof V8_ROOT_INDEX): string | undefined =>
    typeName.get(types[V8_ROOT_INDEX[root]] as number);
  const expected: Partial<Record<keyof typeof V8_ROOT_INDEX, string>> = {
    free_space_map: "MAP_TYPE",
    one_pointer_filler_map: "MAP_TYPE",
    two_pointer_filler_map: "MAP_TYPE",
    meta_map: "MAP_TYPE",
    heap_number_map: "MAP_TYPE",
    undefined_value: "ODDBALL_TYPE",
    null_value: "ODDBALL_TYPE",
    true_value: "ODDBALL_TYPE",
    false_value: "ODDBALL_TYPE",
    the_hole_value: "HOLE_TYPE",
    empty_string: "INTERNALIZED_ONE_BYTE_STRING_TYPE",
    empty_fixed_array: "FIXED_ARRAY_TYPE",
    empty_descriptor_array: "DESCRIPTOR_ARRAY_TYPE",
    empty_byte_array: "BYTE_ARRAY_TYPE",
    empty_scope_info: "SCOPE_INFO_TYPE",
    empty_property_dictionary: "NAME_DICTIONARY_TYPE",
    nan_value: "HEAP_NUMBER_TYPE",
    hash_seed: "BYTE_ARRAY_TYPE",
    length_string: "INTERNALIZED_ONE_BYTE_STRING_TYPE",
    iterator_symbol: "SYMBOL_TYPE",
  };
  for (const [root, t] of Object.entries(expected))
    expect(type(root as keyof typeof V8_ROOT_INDEX), root).toBe(t);
  // Stage A: the read-only snapshot. V8's serializer writes the heap the setup made; V8's
  // deserializer makes a fresh isolate's read-only heap from it, with every root of the same type
  // at the same offset in its page.
  const [size, sameOffsets, ...again] = snapshot;
  expect(size).toBeGreaterThan(0);
  expect(again).toEqual(types);
  expect(sameOffsets).toBe(ROOTS);
}

describe("V8's heap setup, shaved (#1563)", () => {
  // A static a file the shave was not given defines is left undefined, not refused (#1564): its
  // first use traps at run time. Every static the library's atoms use is defined in it.
  it("defines every static its atoms use", () => {
    const undefinedStatics = new Set<string>();
    for (const a of Object.values(V8_HEAP_SETUP_ATOM_SOURCES))
      for (const m of a.source.matchAll(/__ykStatic\(("(?:[^"\\]|\\.)*")\)/g)) {
        const key = JSON.parse(m[1] as string) as string;
        if (!(key in V8_HEAP_SETUP_STATICS)) undefinedStatics.add(key);
      }
    expect([...undefinedStatics]).toEqual([]);
  });

  // The committed snapshot (atoms/v8-read-only-snapshot.ts) is made from these atoms: else
  // scripts/make-v8-read-only-snapshot.ts makes it again.
  it("the committed snapshot was made from the setup's atoms", () => {
    expect(V8_READ_ONLY_SNAPSHOT_SETUP).toBe(v8HeapSetupHash());
    expect(v8ReadOnlySnapshot().length).toBeGreaterThan(0);
  });

  it("makes V8's read-only roots as raised, over C memory", () => {
    expectV8Roots(runRaised());
  }, 300_000);

  it.skipIf(!canRun("x86_64-linux"))(
    "makes the same roots natively, lowered with the module",
    () => {
      const native = runNative();
      expectV8Roots(native);
      expect(native).toEqual(runRaised());
    },
    // (Lowering and compiling the whole setup takes about 35 minutes on four cores.)
    3_600_000,
  );

  it.skipIf(!canRun("x86_64-linux"))(
    "a program makes its isolate from the committed snapshot, without the setup",
    () => {
      const [, ...types] = runNative().report;
      const program = runFromSnapshot();
      expect(program.types).toEqual(types);
      // The program links V8's deserializer, not the setup.
      expect(program.atoms).toBeLessThan(atoms.size);
      expect(v8ReadOnlyIsolateLibrary(v8ReadOnlySnapshot()).sources.has(V8_HEAP_SETUP.create)).toBe(
        false,
      );
    },
    5_400_000,
  );
});
