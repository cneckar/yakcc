// SPDX-License-Identifier: Apache-2.0
/**
 * V8's own heap setup, shaved, run (#1563, DEC-DUC-V8-VALUES-001 stage 0):
 * `Heap::CreateReadOnlyHeapObjects` (`atoms/v8-heap-setup.ts`) on the isolate
 * `atoms/v8/heap-setup.cc` makes, allocating through its bound points. It runs as raised, over C
 * memory, and natively, lowered with the rest of the module. Both make every read-only root, and
 * the same ones, and they are V8's objects: every root's map is a Map whose map is the one meta
 * map, and the roots have the instance types V8 gives them (the Oddballs, the hole, the empty
 * string and arrays, the internalized strings, the symbols, the scope infos, the numbers).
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
import { emitNativeModules } from "./emit-llvm-boxed.js";
import { liftAtom } from "./lift.js";
import { withStatics } from "./native-statics.js";
import { compileObject, compileRuntime } from "./native.js";
import { createCMemory, createCSystem } from "./raise-c.js";
import { V8_INSTANCE_TYPE, V8_ISOLATE, V8_LAYOUT, V8_ROOT_INDEX } from "./v8-layout.js";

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

const atoms = new Map(Object.entries(V8_HEAP_SETUP_ATOM_SOURCES));
const statics = new Map(Object.entries(V8_HEAP_SETUP_STATICS));

/** The setup as raised, over C memory: the atoms as JavaScript functions. */
function runRaised(): { report: Report; metas: number } {
  const memory = createCMemory();
  const system = createCSystem(memory);
  const env = link(atoms, false, memory, [{ statics }], system.leaves as Record<string, Fn>);
  (env.yk_musl_init as Fn)();
  for (const k of V8_HEAP_SETUP_INITIALIZERS) (env[k] as Fn)();
  const L = memory.leaves as unknown as Record<string, Fn>;
  const isolate = env[V8_HEAP_SETUP.isolate]?.() as bigint;
  const heap = Number(env[V8_HEAP_SETUP.heap]?.(isolate) as bigint);
  const ok = env[V8_HEAP_SETUP.create]?.(heap) as boolean;
  const roots = Number(env[V8_HEAP_SETUP.roots]?.(isolate) as bigint);
  const mapOf = (tagged: bigint): bigint => L.__ykLoad64?.(Number(tagged) - 1) as bigint;
  const metas = new Set<bigint>();
  const report: Report = [ok];
  for (let i = 0; i < ROOTS; i++) {
    const t = L.__ykLoad64?.(roots + 8 * i) as bigint;
    if ((t & 1n) === 0n) {
      report.push(-1);
      continue;
    }
    const map = mapOf(t);
    metas.add(mapOf(map));
    report.push(L.__ykLoad16?.(Number(map) - 1 + MAP_INSTANCE_TYPE) as number);
  }
  return { report, metas: metas.size };
}

/** The setup lowered natively with the module: the same reading, as a driver atom. */
const DRIVER = `export function f(): unknown {
  yk_musl_init();
  ${V8_HEAP_SETUP_INITIALIZERS.map((k) => `${k}();`).join(" ")}
  const isolate = ${V8_HEAP_SETUP.isolate}();
  const heap = __ykBigToF64(${V8_HEAP_SETUP.heap}(isolate));
  const ok = ${V8_HEAP_SETUP.create}(heap);
  const roots = __ykBigToF64(${V8_HEAP_SETUP.roots}(isolate));
  const out: unknown[] = [ok];
  let meta = 0n;
  let metas = 0;
  for (let i = 0; i < ${ROOTS}; i++) {
    const t = __ykLoad64(roots + 8 * i);
    if ((t & 1n) === 0n) { out.push(-1); continue; }
    const map = __ykLoad64(__ykBigToF64(t) - 1);
    const mm = __ykLoad64(__ykBigToF64(map) - 1);
    if (mm !== meta) { meta = mm; metas++; }
    out.push(__ykLoad16(__ykBigToF64(map) - 1 + ${MAP_INSTANCE_TYPE}));
  }
  return [out, metas];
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

function runNative(): { report: Report; metas: number } {
  const sources = new Map([...[...atoms].map(([n, a]) => [n, a.source] as const), ["go", DRIVER]]);
  const statements = [
    ...[...sources].map(([n, s]) => ({
      kind: "function" as const,
      declares: [n],
      graph: liftAtom(s),
    })),
    { kind: "statement" as const, declares: [], graph: liftAtom("module.exports = { go };") },
  ];
  const { irParts, symbols } = emitNativeModules(
    withStatics([{ id: "heap.js", statements }], statics),
  );
  const dir = join(work, "native");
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
  const [report, metas] = decode(run.stdout.toString().trim()) as [Report, number];
  return { report, metas };
}

/** Every read-only root is made, and these, by `RootIndex`, have V8's instance types. */
function expectV8Roots({ report, metas }: { report: Report; metas: number }): void {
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
}

describe("V8's heap setup, shaved (#1563)", () => {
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
    1_200_000,
  );
});
