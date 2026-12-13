// SPDX-License-Identifier: Apache-2.0
// A flow with a witness (DEC-FINDINGS-PHASE2-001 §2): value edges from a value the program does not
// control to a subject's parameter, re-derived edge by edge; none through memory.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { GraphClosure } from "./emit-closure.js";
import { type FlowStep, checkFlowWitness, flowWitness } from "./flow-witness.js";
import { liftAtom, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-flow-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The raised functions of a C source, as a closure: each atom by its function's name. */
function closureOf(source: string): GraphClosure {
  const file = join(work, `u${Math.random().toString(36).slice(2)}.c`);
  writeFileSync(file, source);
  const r = raise({ kind: "c", files: [file] });
  expect(r.refused).toEqual([]);
  return {
    atoms: r.functions.map((f) => ({ name: f.name, graph: liftAtom(f.typescript) })),
    exports: [],
  };
}

const C = `
long sink(long n) { return n * 2; }
long id(long v) { return v; }
long via(long a, long *p) { long b = *p; *p = a; return sink(a + b); }
long root(long x, long y) { long t = 0; return via(x, &t) + y; }
long through(long x) { return sink(id(x) + 1); }
long memory(long x) { long t = x; long *p = &t; return sink(*p); }
long constant(long x) { return sink(7) + x; }
long capped(long x) { return sink(x > 16 ? 16 : x); }
long tested(long x) { return sink(x > 16 ? 1 : 0); }
`;

describe.skipIf(!hasClang)("flow witnesses (DEC-FINDINGS-PHASE2-001 §2)", () => {
  const closure = hasClang ? closureOf(C) : { atoms: [], exports: [] };

  it("a root's parameter reaches a callee's parameter through a call and an addition", () => {
    const w = flowWitness(closure, "root", "sink", 0);
    expect(w?.source).toEqual({ kind: "parameter", index: 0 });
    expect(w?.steps.map((s) => s.kind)).toEqual(["call", "op", "op", "call"]);
    expect(checkFlowWitness(closure, "root", "sink", w as NonNullable<typeof w>)).toBeUndefined();
  });

  it("crosses a call whose result carries the argument, with the callee's own witness", () => {
    const w = flowWitness(closure, "through", "sink", 0);
    const through = w?.steps.find((s) => s.kind === "through") as
      | Extract<FlowStep, { kind: "through" }>
      | undefined;
    expect(through?.arg).toBe(0);
    expect(through?.inner).toEqual([]);
    expect(
      checkFlowWitness(closure, "through", "sink", w as NonNullable<typeof w>),
    ).toBeUndefined();
  });

  it("a select carries either arm, not its condition", () => {
    const w = flowWitness(closure, "capped", "sink", 0);
    expect(w?.steps.map((s) => s.kind)).toEqual(["op", "call"]);
    expect(checkFlowWitness(closure, "capped", "sink", w as NonNullable<typeof w>)).toBeUndefined();
    expect(flowWitness(closure, "tested", "sink", 0)).toBeUndefined();
  });

  it("claims nothing through memory, and nothing from a constant", () => {
    expect(flowWitness(closure, "memory", "sink", 0)).toBeUndefined();
    expect(flowWitness(closure, "constant", "sink", 0)).toBeUndefined();
  });

  it("refuses a witness whose step is not a value edge, or that ends elsewhere", () => {
    const w = flowWitness(closure, "root", "sink", 0) as NonNullable<
      ReturnType<typeof flowWitness>
    >;
    const [first, second, ...rest] = w.steps;
    const op = second as Extract<FlowStep, { kind: "op" }>;
    const forged = { ...w, steps: [first as FlowStep, { ...op, from: "v1" }, ...rest] };
    expect(checkFlowWitness(closure, "root", "sink", forged)).toMatch(/does not start where/);
    expect(checkFlowWitness(closure, "root", "sink", { ...w, param: 1 })).toMatch(
      /not sink's parameter 1/,
    );
    expect(
      checkFlowWitness(closure, "root", "sink", { ...w, steps: w.steps.slice(0, -1) }),
    ).toMatch(/it ends at/);
    expect(
      checkFlowWitness(closure, "root", "sink", {
        ...w,
        steps: [
          ...w.steps,
          { kind: "return", atom: first?.atom ?? "root", node: first?.node ?? "n0", from: "v0" },
        ],
      }),
    ).toMatch(/a return after a call/);
  });
});
