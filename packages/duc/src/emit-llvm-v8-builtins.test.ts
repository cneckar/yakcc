// SPDX-License-Identifier: Apache-2.0
/**
 * V8's own built-ins on V8's own heap, shaved (#1563, #1366): `MathFloor` and `MathMax`, raised
 * from the graphs V8's compiler builds (`raise-turbofan.ts`), linked with V8's shaved heap setup
 * (`atoms/v8-heap-setup.ts`) and their leaves over it (`v8-builtin-leaves.ts`): the roots they
 * read are the ones V8's setup made, and the HeapNumbers they make are allocated on its heap. Run
 * raised, over C memory, and natively; both equal JavaScript's `Math` and `Number`.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { shaveMusl } from "./__fixtures__/c-musl.js";
import { canRun, decode, encode } from "./__fixtures__/native-harness.js";
import { v8BuiltinLeavesSource } from "./__fixtures__/v8-builtin-leaves.js";
import { V8_HEAP_SETUP, v8HeapSetupArgs } from "./__fixtures__/v8-heap-setup-library.js";
import {
  V8_HEAP_SETUP_ATOM_SOURCES,
  V8_HEAP_SETUP_INITIALIZERS,
  V8_HEAP_SETUP_STATICS,
} from "./atoms/v8-heap-setup.js";
import { emitNativeModules } from "./emit-llvm-boxed.js";
import { liftAtom } from "./lift.js";
import { withStatics } from "./native-statics.js";
import { compileObject, compileRuntime } from "./native.js";
import { type StaticDef, createCMemory, createCSystem, shaveCUnit } from "./raise-c.js";
import { type TfGraph, turbofanToCpp } from "./raise-turbofan.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const V8 = fileURLToPath(new URL("../vendor/v8/", import.meta.url));
const GRAPHS = fileURLToPath(new URL("../vendor/v8/torque/graphs/", import.meta.url));
const graph = (name: string): TfGraph =>
  JSON.parse(readFileSync(join(GRAPHS, `${name}.json`), "utf8")) as TfGraph;

/**
 * The built-ins, with their JavaScript arity (`"var"` for a rest parameter) and what JavaScript
 * gives.
 */
const BUILTINS: Record<
  string,
  { arity: number | "var"; js: (...xs: number[]) => number | boolean }
> = {
  MathFloor: { arity: 1, js: Math.floor },
  MathCeil: { arity: 1, js: Math.ceil },
  MathTrunc: { arity: 1, js: Math.trunc },
  MathRound: { arity: 1, js: Math.round },
  MathSign: { arity: 1, js: Math.sign },
  MathSqrt: { arity: 1, js: Math.sqrt },
  MathFround: { arity: 1, js: Math.fround },
  MathClz32: { arity: 1, js: Math.clz32 },
  MathSin: { arity: 1, js: Math.sin },
  MathCos: { arity: 1, js: Math.cos },
  MathTan: { arity: 1, js: Math.tan },
  MathExp: { arity: 1, js: Math.exp },
  MathLog: { arity: 1, js: Math.log },
  MathCbrt: { arity: 1, js: Math.cbrt },
  MathImul: { arity: 2, js: Math.imul },
  MathPow: { arity: 2, js: Math.pow },
  MathAtan2: { arity: 2, js: Math.atan2 },
  MathMax: { arity: "var", js: Math.max },
  MathMin: { arity: "var", js: Math.min },
  NumberIsNaN: { arity: 1, js: Number.isNaN },
  NumberIsFinite: { arity: 1, js: Number.isFinite },
  NumberIsInteger: { arity: 1, js: Number.isInteger },
  NumberIsSafeInteger: { arity: 1, js: Number.isSafeInteger },
};
const NAMES = Object.keys(BUILTINS);

const work = mkdtempSync(join(tmpdir(), "yakcc-v8-builtins-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/**
 * The program: the setup, the built-ins and their leaves, and a driver. The driver makes the heap,
 * then calls each case as V8 calls a JavaScript built-in (a frame whose receiver and arguments are
 * above `fp`; a number argument a Smi where V8 makes one, else a HeapNumber on the heap) and reads
 * the result back as a number.
 */
function program(): {
  atoms: Map<string, { source: string; externals: readonly string[] }>;
  statics: Map<string, StaticDef>;
} {
  const raised = turbofanToCpp(NAMES.map(graph));
  const builtins = join(work, "builtins.cc");
  writeFileSync(builtins, raised.source);
  const leaves = join(work, "leaves.cc");
  writeFileSync(leaves, v8BuiltinLeavesSource(raised.roots, raised.cfunctions));
  const b = shaveCUnit(
    builtins,
    NAMES.map((n) => `V8B_${n}`),
    ["-std=c++20"],
  );
  const ieee754 = shaveCUnit(
    `${V8}src/base/ieee754.cc`,
    ["ieee754::", "__kernel", "__ieee754"],
    ["-std=c++20", `-I${V8}`, `-I${V8}include`],
  );
  // The truncation `Math.clz32` and `Math.imul` make, V8's out-of-line `DoubleToInt32`.
  const conversions = shaveCUnit(
    `${V8}src/numbers/conversions.cc`,
    ["DoubleToInt32_NoInline"],
    v8HeapSetupArgs(V8),
  );
  const l = shaveCUnit(
    leaves,
    [
      "yk_v8_roots_init",
      "yk_v8_allocate",
      "yk_v8_write_barrier",
      "yk_v8_stack_pointer_greater_than",
      ...raised.cfunctions.map((f) => `yk_v8_cfn_${f}`),
    ],
    ["-std=c++20"],
    "clang++",
    "leaves.cc",
    [],
    true,
  );
  expect([...b.refused, ...ieee754.refused, ...conversions.refused, ...l.refused]).toEqual([]);
  const libc = shaveMusl(["fmod", "rint", "scalbn"]);
  expect(libc.refused).toEqual([]);
  const atoms = new Map<string, { source: string; externals: readonly string[] }>([
    ...Object.entries(V8_HEAP_SETUP_ATOM_SOURCES),
    ...libc.atoms,
    ...ieee754.atoms,
    ...conversions.atoms,
    ...b.atoms,
    ...l.atoms,
  ]);
  const statics = new Map<string, StaticDef>([
    ...Object.entries(V8_HEAP_SETUP_STATICS),
    ...libc.units.flatMap((u) => [...u.statics]),
    ...b.statics,
    ...ieee754.statics,
    ...conversions.statics,
    ...l.statics,
  ]);
  const refuse = (name: string, why: string) =>
    atoms.set(name, {
      source: `export function f(): undefined { throw new Error(${JSON.stringify(why)}); }`,
      externals: [],
    });
  // On numbers neither is reached: a non-number argument, and a stack check that fails.
  refuse("V8B_NonNumberToNumber", "NonNumberToNumber is not linked: a number argument only");
  refuse("_ZN2v88internal18Runtime_StackGuardEiPmPv", "Runtime_StackGuard is not linked");
  // V8's calling convention for a JavaScript built-in: the frame, then the receiver and each
  // declared parameter, the new target, the argument count with the receiver, and the dispatch
  // handle. A rest parameter's arguments are read from the frame.
  const call = (n: string): string => {
    const { arity } = BUILTINS[n] as { arity: number | "var" };
    const args =
      arity === "var"
        ? "undef, __ykNumToBig(xs.length + 1), 0n"
        : `undef, ${Array.from({ length: arity }, (_, j) => `arg(xs[${j}])`).join(", ")}, undef, ${arity + 1}n, 0n`;
    return `if (fns[i] === ${JSON.stringify(n)}) r = V8B_${n}(fp, 0n, ${args});`;
  };
  atoms.set("go", {
    source: `export function f(fns: string[], args: number[][]): (number | boolean)[] {
  yk_musl_init();
  ${V8_HEAP_SETUP_INITIALIZERS.map((k) => `${k}();`).join(" ")}
  const isolate = ${V8_HEAP_SETUP.isolate}();
  ${V8_HEAP_SETUP.create}(__ykBigToF64(${V8_HEAP_SETUP.heap}(isolate)));
  yk_v8_roots_init(isolate);
  const map = __ykLoad64(__ykStatic("yk_v8_root_heap_number_map"));
  const undef = __ykLoad64(__ykStatic("yk_v8_root_undefined_value"));
  const yes = __ykLoad64(__ykStatic("yk_v8_root_true_value"));
  const no = __ykLoad64(__ykStatic("yk_v8_root_false_value"));
  const arg = (x: number): bigint => {
    if (Number.isInteger(x) && x >= -2147483648 && x <= 2147483647 && !(x === 0 && 1 / x < 0))
      return __ykU64(__ykNumToBig(x) << 32n);
    const o = yk_v8_allocate(16n, 0);
    __ykStore64(__ykBigToF64(o) - 1, map);
    __ykStoreF64(__ykBigToF64(o) + 7, x);
    return o;
  };
  const out: (number | boolean)[] = [];
  for (let i = 0; i < fns.length; i++) {
    const xs = args[i] as number[];
    const frame = __ykAlloc(128, 8);
    __ykStore64(frame + 16, undef);
    for (let j = 0; j < xs.length; j++) __ykStore64(frame + 24 + 8 * j, arg(xs[j] as number));
    const fp = __ykNumToBig(frame);
    let r = 0n;
    ${NAMES.map(call).join("\n    ")}
    if (r === yes) out.push(true);
    else if (r === no) out.push(false);
    else if ((r & 1n) === 0n) out.push(__ykBigToF64(__ykI64(r) >> 32n));
    else if (__ykLoad64(__ykBigToF64(r) - 1) === map) out.push(__ykLoadF64(__ykBigToF64(r) + 7));
    else throw new Error("not a number");
  }
  return out;
}`,
    externals: [],
  });
  return { atoms, statics };
}

function runRaised(fns: string[], args: number[][]): (number | boolean)[] {
  const { atoms, statics } = program();
  const memory = createCMemory();
  const system = createCSystem(memory);
  const env = link(atoms, false, memory, [{ statics }], system.leaves as Record<string, Fn>);
  return (env.go as Fn)(fns, args) as (number | boolean)[];
}

const HARNESS = `#include <stdio.h>
#include <stdint.h>
#include <string.h>
typedef uint64_t yk;
yk yk_read(FILE *); void yk_write(FILE *, yk);
yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);
extern yk ENTRY(void);
int main(void) {
  yk exports = ENTRY();
  yk argv[2] = { yk_read(stdin), yk_read(stdin) };
  yk_write(stdout, yk_call_method(exports, "go", 2, 2, argv));
  fputc('\\n', stdout);
  return 0;
}
`;

function runNative(fns: string[], args: number[][]): (number | boolean)[] {
  const { atoms, statics } = program();
  const statements = [
    ...[...atoms].map(([n, a]) => ({
      kind: "function" as const,
      declares: [n],
      graph: liftAtom(a.source),
    })),
    { kind: "statement" as const, declares: [], graph: liftAtom("module.exports = { go };") },
  ];
  const { irParts, symbols } = emitNativeModules(
    withStatics([{ id: "builtins.js", statements }], statics),
  );
  const dir = join(work, "native");
  mkdirSync(dir, { recursive: true });
  const ir = irParts.join("\n");
  const irFile = join(dir, "m.ll");
  writeFileSync(irFile, ir);
  writeFileSync(
    join(dir, "m.o"),
    compileObject({ ir, irFile, symbol: "", params: [], result: "i64" }),
  );
  writeFileSync(join(dir, "yk.o"), compileRuntime());
  writeFileSync(join(dir, "h.c"), HARNESS);
  const cc = spawnSync(
    "cc",
    [`-DENTRY=${symbols["builtins.js"]}`, "h.c", "m.o", "yk.o", "-lm", "-o", "run"],
    { cwd: dir },
  );
  if (cc.status !== 0) throw new Error(cc.stderr.toString());
  const run = spawnSync(join(dir, "run"), [], {
    input: `${encode(fns)}\n${encode(args)}\n`,
    maxBuffer: 1 << 26,
  });
  if (run.status !== 0) throw new Error(`the run failed (${run.status}): ${run.stderr}`);
  return decode(run.stdout.toString().trim()) as (number | boolean)[];
}

const SPECIAL = [
  0,
  -0,
  1,
  -1,
  0.5,
  -0.5,
  2.5,
  -2.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  2 ** 31 - 1,
  -(2 ** 31),
  2 ** 31,
  -(2 ** 31) - 1,
  2 ** 53,
  Number.MAX_VALUE,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
];
const number = fc.oneof(
  fc.constantFrom(...SPECIAL),
  fc.integer({ min: -(2 ** 31), max: 2 ** 31 - 1 }),
  fc.double(),
);

function cases(): { fns: string[]; args: number[][]; want: (number | boolean)[] } {
  const ones = [...SPECIAL, ...fc.sample(number, { numRuns: 40, seed: 1563 })];
  const pairs = [
    ...SPECIAL.map((x, i) => [x, SPECIAL[(i * 7 + 3) % SPECIAL.length] as number]),
    ...fc.sample(fc.tuple(number, number), { numRuns: 40, seed: 1565 }),
  ];
  const lists = [
    [],
    ...SPECIAL.map((x) => [x, -0]),
    ...fc.sample(fc.array(number, { maxLength: 5 }), { numRuns: 40, seed: 1564 }),
  ];
  const fns: string[] = [];
  const args: number[][] = [];
  for (const [n, { arity }] of Object.entries(BUILTINS))
    for (const xs of arity === 1 ? ones.map((x) => [x]) : arity === 2 ? pairs : lists) {
      fns.push(n);
      args.push(xs);
    }
  const want = fns.map((n, i) =>
    (BUILTINS[n] as { js: (...xs: number[]) => number | boolean }).js(...(args[i] as number[])),
  );
  return { fns, args, want };
}

const wrong = (got: (number | boolean)[], c: ReturnType<typeof cases>) =>
  c.want
    .map((w, i) => ({ fn: c.fns[i], args: c.args[i], want: w, got: got[i] }))
    .filter((x) => !Object.is(x.got, x.want));

describe.skipIf(!hasClang)("V8's built-ins on V8's shaved heap (#1563)", () => {
  it("V8's Math and Number built-ins, raised, are JavaScript's", () => {
    const c = cases();
    const got = runRaised(c.fns, c.args);
    expect(got).toHaveLength(c.want.length);
    expect(wrong(got, c)).toEqual([]);
  }, 300_000);

  it.skipIf(!canRun("x86_64-linux"))(
    "and natively",
    () => {
      const c = cases();
      const got = runNative(c.fns, c.args);
      expect(got).toHaveLength(c.want.length);
      expect(wrong(got, c)).toEqual([]);
    },
    1_200_000,
  );
});
