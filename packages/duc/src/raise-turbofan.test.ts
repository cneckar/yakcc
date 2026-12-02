// SPDX-License-Identifier: Apache-2.0
// V8's built-ins from the graphs V8's own compiler builds (#1366, DEC-DUC-V8-BUILTIN-GRAPHS-001):
// every vendored graph is written as C++ that clang compiles without a warning, and the C front end
// raises to atoms with nothing refused; V8's MathAbs, MathFloor and MathMax, so written and run
// natively, give Node's Math.abs, Math.floor and Math.max on Smis and HeapNumbers.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { shaveCUnit } from "./raise-c.js";
import { RaiseTurbofanError, type TfGraph, turbofanToCpp } from "./raise-turbofan.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const GRAPHS = fileURLToPath(new URL("../vendor/v8/torque/graphs/", import.meta.url));
const HARNESS = fileURLToPath(new URL("./__fixtures__/turbofan-math-harness.cc", import.meta.url));
const graph = (name: string): TfGraph =>
  JSON.parse(readFileSync(join(GRAPHS, `${name}.json`), "utf8")) as TfGraph;
const ALL = readdirSync(GRAPHS)
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.slice(0, -5))
  .sort();

const scratch = mkdtempSync(join(tmpdir(), "yakcc-turbofan-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("raise-turbofan: V8's built-ins from V8's own graphs", () => {
  it("vendors the graphs of Array.prototype.indexOf and lastIndexOf, and every built-in they call", () => {
    for (const name of ["ArrayIndexOf", "ArrayPrototypeLastIndexOf", "GetProperty", "StringEqual"])
      expect(ALL).toContain(name);
    for (const name of ALL) {
      const g = graph(name);
      expect(g.builtin).toBe(name);
      expect(g.v8).toBe("12.4.254.21");
      expect(g.phase).toBe("V8.TFCSAEarlyOptimization");
    }
  });

  it("refuses an operator it does not know, with the node and the reason", () => {
    const g: TfGraph = {
      builtin: "Probe",
      v8: "12.4.254.21",
      phase: "V8.TFCSAEarlyOptimization",
      params: 2,
      nodes: [
        { id: 0, op: "Start", label: "Start", in: [] },
        { id: 1, op: "Parameter", label: "Parameter[0]", in: [[0, "v"]] },
        { id: 2, op: "Word32Popcnt", label: "Word32Popcnt", in: [[1, "v"]] },
        { id: 3, op: "Int64Constant", label: "Int64Constant[0]", in: [] },
        {
          id: 4,
          op: "Return",
          label: "Return",
          in: [
            [3, "v"],
            [2, "v"],
            [0, "e"],
            [0, "c"],
          ],
        },
        { id: 5, op: "End", label: "End", in: [[4, "c"]] },
      ],
    };
    expect(() => turbofanToCpp([g])).toThrow(RaiseTurbofanError);
    expect(() => turbofanToCpp([g])).toThrow(/node 2 Word32Popcnt: (no type|operator not raised)/);
  });

  it.skipIf(!hasClang)(
    "writes a floating diamond (a branch whose merge only phis use) as a conditional where its value is used, and a loop past its Terminate",
    () => {
      // |x| as CSA leaves it: Branch(x < 0) off Start, Merge used only by Phi(0 - x, x); then a loop
      // that adds the result to itself n times (Loop, Terminate, back edge), returned.
      const v = (id: number): readonly [number, "v"] => [id, "v"];
      const c = (id: number): readonly [number, "c"] => [id, "c"];
      const e = (id: number): readonly [number, "e"] => [id, "e"];
      const g: TfGraph = {
        builtin: "Probe",
        v8: "12.4.254.21",
        phase: "V8.TFCSAEarlyOptimization",
        params: 4,
        nodes: [
          { id: 0, op: "Start", label: "Start", in: [] },
          { id: 1, op: "Parameter", label: "Parameter[0]", in: [v(0)] },
          { id: 2, op: "Parameter", label: "Parameter[1]", in: [v(0)] },
          { id: 3, op: "Int64Constant", label: "Int64Constant[0]", in: [] },
          { id: 4, op: "Int64LessThan", label: "Int64LessThan", in: [v(1), v(3)] },
          { id: 5, op: "Branch", label: "Branch[None]", in: [v(4), c(0)] },
          { id: 6, op: "IfTrue", label: "IfTrue", in: [c(5)] },
          { id: 7, op: "IfFalse", label: "IfFalse", in: [c(5)] },
          { id: 8, op: "Merge", label: "Merge", in: [c(6), c(7)] },
          { id: 9, op: "Int64Sub", label: "Int64Sub", in: [v(3), v(1)] },
          { id: 10, op: "Phi", label: "Phi[kRepWord64]", in: [v(9), v(1), c(8)] },
          // The loop: i from 0 to n (Parameter[1]), acc += |x|.
          { id: 11, op: "Loop", label: "Loop", in: [c(0), c(17)] },
          { id: 12, op: "Phi", label: "Phi[kRepWord64]", in: [v(3), v(15), c(11)] },
          { id: 13, op: "Phi", label: "Phi[kRepWord64]", in: [v(3), v(16), c(11)] },
          { id: 14, op: "Int64LessThan", label: "Int64LessThan", in: [v(12), v(2)] },
          { id: 15, op: "Int64Add", label: "Int64Add", in: [v(12), v(19)] },
          { id: 16, op: "Int64Add", label: "Int64Add", in: [v(13), v(10)] },
          { id: 17, op: "IfTrue", label: "IfTrue", in: [c(18)] },
          { id: 18, op: "Branch", label: "Branch[None]", in: [v(14), c(11)] },
          { id: 19, op: "Int64Constant", label: "Int64Constant[1]", in: [] },
          { id: 20, op: "IfFalse", label: "IfFalse", in: [c(18)] },
          { id: 21, op: "EffectPhi", label: "EffectPhi", in: [e(0), e(21), c(11)] },
          { id: 22, op: "Terminate", label: "Terminate", in: [e(21), c(11)] },
          { id: 23, op: "Return", label: "Return", in: [v(3), v(13), e(21), c(20)] },
          { id: 24, op: "End", label: "End", in: [c(23), c(22)] },
        ],
      };
      const source = turbofanToCpp([g]).source;
      expect(source).toMatch(/\? \(/);
      const file = join(scratch, "probe.cc");
      writeFileSync(
        file,
        `${source}
#include <stdio.h>
extern "C" uint64_t yk_v8_root_exception = 0;
int main() {
  long long xs[] = {5, -7, 0, -1};
  for (long long x : xs) printf("%lld\\n", (long long)V8B_Probe(0, 0, (uint64_t)x, 3, 0));
}
`,
      );
      execFileSync("clang++", ["-std=c++20", "-w", "-o", join(scratch, "probe"), file]);
      expect(execFileSync(join(scratch, "probe"), { encoding: "utf8" }).trim().split("\n")).toEqual(
        ["15", "21", "0", "3"],
      );
    },
  );

  it.skipIf(!hasClang)(
    "writes every vendored graph as C++ that clang compiles with no warning, and the C front end raises it (a float32 bit_cast aside)",
    () => {
      const raised = turbofanToCpp(ALL.map(graph));
      const file = join(scratch, "builtins.cc");
      writeFileSync(file, raised.source);
      execFileSync(
        "clang++",
        [
          "-std=c++20",
          "-fsyntax-only",
          "-Wall",
          "-Werror",
          "-Wno-unused-label",
          "-Wno-unused-variable",
          "-Wno-unused-but-set-variable",
          file,
        ],
        { stdio: "pipe" },
      );
      // Only built-ins with no TurboFan graph are called and not in the set: the hand-written
      // assembly ones (JavaScript calls and construction) and C++ ones (lane:c's).
      expect(raised.calls).toEqual([
        "ArrayConcat",
        "ArrayPop",
        "ArrayPush",
        "ArrayShift",
        "ArrayUnshift",
        "CallApiCallbackGeneric",
        "Call_ReceiverIsAny",
        "Call_ReceiverIsNotNullOrUndefined",
        "Call_ReceiverIsNullOrUndefined",
        "Construct",
        "FunctionPrototypeBind",
      ]);
      expect(raised.runtime).toContain("StackGuard");
      const unit = shaveCUnit(
        file,
        ALL.map((n) => `V8B_${n}`),
        ["-std=c++20"],
      );
      // Refused only for a float32 bit_cast, which the C front end (lane:c's) does not raise yet
      // (#1366): typed arrays' and data views' float32 and float16 elements.
      const refused = [...unit.refused];
      for (const [, why] of refused)
        expect(String(why)).toMatch(/^bit_cast from (u32 to f32|f32 to u32)$/);
      const FLOAT32 = [
        "ArrayIteratorPrototypeNext",
        "DataViewPrototypeGetFloat32",
        "DataViewPrototypeSetFloat32",
        "LoadJoinTypedElement_Float16Elements_0",
        "LoadTypedElement_Float16Elements_0",
        "StoreTypedElementJSAny_Float16Elements_0",
        "TypedArrayPrototypeMap",
      ];
      expect(refused.map(([name]) => name)).toEqual(FLOAT32.map((n) => `V8B_${n}`));
      for (const name of ALL)
        if (!FLOAT32.includes(name)) expect(unit.atoms.has(`V8B_${name}`)).toBe(true);
    },
    // Every graph, compiled and shaved: about 2.5 minutes on CI as the set grows (#1366).
    600_000,
  );

  describe.skipIf(!hasClang)(
    "MathAbs, MathFloor and MathMax, run natively, are Node's Math",
    () => {
      const binary = join(scratch, "math");
      const build = (): void => {
        writeFileSync(
          join(scratch, "turbofan-math.cc"),
          turbofanToCpp(["MathAbs", "MathFloor", "MathMax"].map(graph)).source,
        );
        copyFileSync(HARNESS, join(scratch, "harness.cc"));
        execFileSync("clang++", [
          "-std=c++20",
          "-O1",
          "-w",
          "-o",
          binary,
          join(scratch, "harness.cc"),
        ]);
      };

      /** A JavaScript number as the harness reads it: a Smi where V8 would make one. */
      const encode = (x: number): string => {
        if (Number.isInteger(x) && x >= -(2 ** 31) && x < 2 ** 31 && !Object.is(x, -0))
          return `s:${x}`;
        const b = new DataView(new ArrayBuffer(8));
        b.setFloat64(0, x);
        return `d:${b.getBigUint64(0).toString(16).padStart(16, "0")}`;
      };
      const decode = (s: string): number => {
        if (s.startsWith("s:")) return Number(s.slice(2));
        if (!s.startsWith("d:")) throw new Error(`not a number: ${s}`);
        const b = new DataView(new ArrayBuffer(8));
        b.setBigUint64(0, BigInt(`0x${s.slice(2)}`));
        return b.getFloat64(0);
      };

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
        -(2 ** 53) + 0.5,
        Number.MAX_VALUE,
        Number.MIN_VALUE,
        -Number.MIN_VALUE,
        1e300,
        -1e-300,
      ];
      const number = fc.oneof(
        fc.constantFrom(...SPECIAL),
        fc.integer({ min: -(2 ** 31), max: 2 ** 31 - 1 }),
        fc.double(),
      );

      it("on Smis, HeapNumbers, and every special value, generated", () => {
        build();
        const ones = fc.sample(number, 400);
        const lists = fc.sample(fc.array(number, { maxLength: 5 }), 300);
        const cases: { fn: string; args: number[]; expected: number }[] = [
          ...[...SPECIAL, ...ones].map((x) => ({ fn: "abs", args: [x], expected: Math.abs(x) })),
          ...[...SPECIAL, ...ones].map((x) => ({
            fn: "floor",
            args: [x],
            expected: Math.floor(x),
          })),
          ...[[], ...SPECIAL.map((x) => [x, -0]), ...lists].map((args) => ({
            fn: "max",
            args,
            expected: Math.max(...args),
          })),
        ];
        const input = cases
          .map((c) => `${c.fn} ${c.args.length} ${c.args.map(encode).join(" ")}`)
          .join("\n");
        const output = execFileSync(binary, { input: `${input}\n`, encoding: "utf8" })
          .trim()
          .split("\n");
        expect(output).toHaveLength(cases.length);
        const wrong = cases
          .map((c, i) => ({ ...c, got: decode(output[i] as string) }))
          .filter((c) => !Object.is(c.got, c.expected));
        expect(wrong).toEqual([]);
      }, 60_000);
    },
  );
});
