// SPDX-License-Identifier: Apache-2.0
// Operations as references (DEC-DUC-OPERATIONS-AS-ATOMS-001 step 2, #1362): `Math.sin(x)` lifts as
// the operation `Math.sin`, linked to the root of the atom shaved from CORE-MATH (#1332); the atoms
// run as lifted graphs, lowered to TypeScript over the leaves' reference implementations, and are
// correctly rounded (DEC-DUC-MATH-APPROXIMATED-001): equal to an exact oracle wherever it decides,
// and to ECMA-262's special values elsewhere. Needs no clang: the shaved atoms are committed
// (`atoms/math.ts`), and a test checks them against a fresh shave when clang is present.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { ts } from "ts-morph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { correct } from "./__fixtures__/correct-math.js";
import { shaveMathAtoms } from "./__fixtures__/math-library.js";
import { canRun, harness } from "./__fixtures__/native-harness.js";
import { MATH_ATOM_ROOTS } from "./atoms/math-roots.js";
import { MATH_ATOM_SOURCES } from "./atoms/math.js";
import { graphIdentity } from "./canonical.js";
import { closureOf } from "./closure.js";
import { emitLlvmBoxed } from "./emit-llvm-boxed.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftFidelity } from "./fidelity.js";
import { LEAF_FUNCTIONS, isLeafFunction, leafFunctionsJs } from "./leaves.js";
import { liftAtom } from "./lift.js";
import { printLineForm } from "./line-form.js";
import {
  OPERATION_REFERENCES,
  atomCallees,
  atomGraph,
  atomNames,
  atomRoot,
  atomSource,
  computeAtomRoots,
  linkedAtomGraph,
  mathAtomRootsKey,
  operationRoot,
} from "./operations.js";
import { packGraph } from "./store.js";
import type { DucGraph } from "./types.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const labels = (g: DucGraph): string[] =>
  g.nodes.flatMap((n) => [
    ...(n.label !== undefined ? [n.label] : []),
    ...(n.closure !== undefined ? labels(n.closure) : []),
  ]);

describe("lifting Math's functions as operations that reference atoms", () => {
  it("Math.sin(x) is the operation Math.sin, pure, with no read of Math", () => {
    const g = liftAtom("export function f(x: number): number { return Math.sin(x); }");
    expect(printLineForm(g).trimEnd()).toBe("param v0 prim\nop Math.sin v0 -> v1\nout v1");
  });

  it("each operation reference, at its arity", () => {
    for (const ref of OPERATION_REFERENCES.values()) {
      const params = Array.from({ length: ref.arity }, (_, i) => `x${i}`);
      const g = liftAtom(
        `export function f(${params.map((p) => `${p}: number`).join(", ")}): number { return ${ref.label}(${params.join(", ")}); }`,
      );
      // Each parameter is declared a number: `0:prim` (#1370).
      expect(labels(g), ref.label).toEqual([...params.map((_, i) => `${i}:prim`), ref.label]);
    }
  });

  it("a Math that is not the platform's, a spread, or another arity is a call as before", () => {
    for (const source of [
      "export function f(Math: any, x: number): number { return Math.sin(x); }",
      "export function f(x: number): number { const Math = { sin: (y: number) => y }; return Math.sin(x); }",
      "export function f(xs: number[]): number { return Math.sin(...xs); }",
      "export function f(x: number): number { return Math.sin(x, x); }",
      "export function f(x: number): number { return Math.max(x, 1); }",
    ])
      expect(
        labels(liftAtom(source)).some((l) => l.startsWith("Math.")),
        source,
      ).toBe(false);
  });

  it("the TypeScript lowering writes the call back, and the round trip keeps the identity", () => {
    const g = liftAtom(
      "export function f(x: number, y: number): number { return Math.pow(Math.sin(x), 2) + Math.atan2(y, x); }",
    );
    const ts = emitTypeScript(g);
    expect(ts).toContain("Math.sin(");
    expect(ts).toContain("Math.atan2(");
    expect(graphIdentity(liftAtom(ts))).toBe(graphIdentity(g));
  });

  it("the lift is faithful: the reference counts as the source's read of Math", () => {
    for (const source of [
      "return row.score * Math.pow(0.5, halfLives);",
      "export function f(n: number, d: number): number { return Math.log(1 + (n - d) / d); }",
    ]) {
      const fidelity = liftFidelity(source, liftAtom(source));
      expect(fidelity, source).toEqual({ holds: true, missing: [], extra: [] });
    }
  });

  it("inside a closure too", () => {
    const g = liftAtom(
      "export function f(xs: number[]): number[] { return xs.map((x) => Math.cos(x)); }",
    );
    expect(labels(g)).toContain("Math.cos");
    expect(closureOf(g).linked).toEqual(["Math.cos"]);
  });
});

describe("links: an operation reference is linked to its atom's root", () => {
  it("the stored links carry the operation and the root of its atom", () => {
    const packed = packGraph(
      liftAtom("export function f(x: number): number { return Math.exp(x) + Math.log(x); }"),
    );
    expect(packed.links).toEqual([
      { reason: "operation", symbol: "Math.exp", spec: atomRoot("exp") },
      { reason: "operation", symbol: "Math.log", spec: atomRoot("log") },
    ]);
  });

  it("the root commits to the operation's implementation; the identity does not", () => {
    const sin = liftAtom("export function f(x: number): number { return Math.sin(x); }");
    const cos = liftAtom("export function f(x: number): number { return Math.cos(x); }");
    // The labels are structure, so the identities differ; the same graph's root is the same.
    expect(graphIdentity(sin)).not.toBe(graphIdentity(cos));
    expect(packGraph(sin).root).toBe(packGraph(sin).root);
    expect(operationRoot("Math.sin")).toBe(atomRoot("sin"));
  });

  it("an atom's root commits to its callees' roots", () => {
    // CORE-MATH's sin: its moderate and large-argument paths, statics of its unit and keyed with
    // its name (#2259), and the C library's fma.
    expect(atomCallees("sin")).toEqual([
      "cr_sin_large__sin",
      "cr_sin_moderate__sin",
      "feraiseexcept",
      "fma",
    ]);
    const links = packGraph(linkedAtomGraph("sin")).links;
    expect(links).toContainEqual({
      reason: "free-identifier",
      symbol: "cr_sin_large__sin",
      spec: atomRoot("cr_sin_large__sin"),
    });
    // scalbn is libc's, linked to the atom shaved from musl.
    expect(atomCallees("fma")).toContain("scalbn");
  });

  it("every root is a 64-hex BLAKE3 digest; atoms share a root only when their graphs are equal", () => {
    const byRoot = new Map<string, string[]>();
    for (const name of atomNames()) {
      const r = atomRoot(name);
      expect(r).toMatch(/^[0-9a-f]{64}$/);
      byRoot.set(r, [...(byRoot.get(r) ?? []), name]);
    }
    const shared = [...byRoot.values()].filter((names) => names.length > 1);
    // A static helper defined in several files is one function: libm.h's FORCE_EVAL in each of
    // musl's floor.c, ceil.c, trunc.c and round.c, and CORE-MATH's double-double helpers
    // (`fasttwosum` in 16 of its files).
    expect(shared).toContainEqual(
      expect.arrayContaining(["fp_force_eval__ceil", "fp_force_eval__floor"]),
    );
    expect(shared).toContainEqual(expect.arrayContaining(["fasttwosum__exp", "fasttwosum__sin"]));
    for (const names of shared)
      expect(new Set(names.map((n) => graphIdentity(atomGraph(n)))).size).toBe(1);
  }, 60_000);

  it("the committed table of roots is current: what the atoms' sources give (#1930)", () => {
    // Stale after a change to the atoms, the lifter or the graph format: run
    // `tsx scripts/gen-math-roots.ts` in packages/duc.
    expect(MATH_ATOM_ROOTS.key).toBe(mathAtomRootsKey());
    expect(computeAtomRoots()).toEqual(MATH_ATOM_ROOTS.roots);
    // A root from the table is the one packing the linked graph gives.
    for (const name of ["cr_pow", "sin", "floor"])
      expect(atomRoot(name)).toBe(packGraph(linkedAtomGraph(name)).root);
  }, 120_000);
});

describe("the atom library: every atom lifts whole and is closed over leaves and atoms", () => {
  it("355 atoms: CORE-MATH's 21 functions and their helpers, QuickJS's js_pow over them, what they call from musl, and musl's floor, ceil, trunc, fabs and sqrt", () => {
    expect(atomNames()).toHaveLength(355);
    for (const ref of OPERATION_REFERENCES.values()) expect(atomNames()).toContain(ref.atom);
  });

  it("no atom lifts to an opaque summary, and every free name is a leaf or an atom", () => {
    for (const name of atomNames()) {
      const g = atomGraph(name);
      expect(
        labels(g).filter((l) => /#[0-9a-f]{16}$/.test(l)),
        name,
      ).toEqual([]);
      const report = closureOf(g, { linked: new Set(atomNames()) });
      expect(report.unlinked, name).toEqual([]);
      for (const leaf of report.leaves) expect(isLeafFunction(leaf)).toBe(true);
    }
  });
});

type Fn = (...a: unknown[]) => unknown;

/** The atoms as functions, each lifted to its graph and lowered to TypeScript, over the leaves. */
function lowerLibrary(): Record<string, Fn> {
  const leaves = leafFunctionsJs() as unknown as Record<string, Fn>;
  const env: Record<string, Fn> = { ...leaves };
  const names = [...Object.keys(leaves), ...atomNames()];
  for (const atom of atomNames()) {
    const js = ts
      .transpileModule(emitTypeScript(atomGraph(atom)), {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      })
      .outputText.replace(/^export /m, "");
    env[atom] = new Function(...names, `${js}; return f;`)(
      ...names.map(
        (n) =>
          (...x: unknown[]) =>
            env[n]?.(...x),
      ),
    ) as Fn;
  }
  return env;
}

const doubleOf = (b: bigint): number => {
  const v = new DataView(new ArrayBuffer(8));
  v.setBigUint64(0, BigInt.asUintN(64, b));
  return v.getFloat64(0);
};

/**
 * The arguments an operation is checked on: each sample value, paired with another for a binary
 * one; and for a binary one every pair of edge values too, where ECMAScript's special cases are
 * (`1 ** NaN` and `(±1) ** ±Infinity` are NaN, as C's pow does not have it; atan2's signed zeros).
 */
function argumentsOf(
  arity: number,
  sample: readonly number[],
  edges: readonly number[],
): number[][] {
  if (arity === 1) return sample.map((x) => [x]);
  return [
    ...sample.map((x, i) => [x, sample[(i * 7 + 3) % sample.length] as number]),
    ...edges.flatMap((x) => edges.map((y) => [x, y])),
  ];
}

describe("the atoms, as lowered graphs, are correctly rounded (#1332)", () => {
  const lib = lowerLibrary();
  const edges = [
    0,
    -0,
    1,
    -1,
    0.5,
    2,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MIN_VALUE,
    1e300,
  ];
  const sample = [
    ...edges,
    ...fc.sample(
      fc.oneof(
        fc.double(),
        fc.double({ min: -10, max: 10 }),
        fc.bigInt({ min: 0n, max: 2n ** 64n - 1n }).map(doubleOf),
      ),
      { numRuns: 300, seed: 1362 },
    ),
  ];
  for (const ref of OPERATION_REFERENCES.values())
    it(ref.label, () => {
      const atom = lib[ref.atom] as Fn;
      const bad: string[] = [];
      let decided = 0;
      for (const args of argumentsOf(ref.arity, sample, edges)) {
        const want = correct(ref.atom, args);
        if (want === undefined) continue;
        decided++;
        const got = atom(...args);
        if (!Object.is(got, want))
          bad.push(`${ref.label}(${args.join(", ")}) = ${got}, not ${want}`);
      }
      expect(bad.slice(0, 5)).toEqual([]);
      expect(decided).toBeGreaterThan(250);
    }, 120_000);
});

describe.skipIf(!canRun("x86_64-linux"))(
  "the atoms, lowered natively, are correctly rounded (#1362, #1332)",
  () => {
    const work = mkdtempSync(join(tmpdir(), "yakcc-math-"));
    afterAll(() => rmSync(work, { recursive: true, force: true }));
    // The runtime's own atoms are compiled once and cached on disk, keyed by the sources they load
    // (this library among them): after a change, the first build takes minutes. It is made here, so
    // each operation's test times only its own program.
    beforeAll(() => {
      harness(emitLlvmBoxed(liftAtom("export function f(x) { return x; }")), work);
    }, 1_800_000);
    const edges = [
      0,
      -0,
      1,
      -1,
      0.5,
      2,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MIN_VALUE,
      1e300,
    ];
    const sample = [
      ...edges,
      ...fc.sample(
        fc.oneof(
          fc.double(),
          fc.double({ min: -10, max: 10 }),
          fc.bigInt({ min: 0n, max: 2n ** 64n - 1n }).map(doubleOf),
        ),
        { numRuns: 300, seed: 1370 },
      ),
    ];
    for (const ref of OPERATION_REFERENCES.values())
      it(ref.label, () => {
        const params = ref.arity === 1 ? "x" : "x, y";
        const g = liftAtom(`export function f(${params}) { return ${ref.label}(${params}); }`);
        const calls = argumentsOf(ref.arity, sample, edges);
        const { results } = harness(emitLlvmBoxed(g), work)(calls);
        const bad = calls
          .map((args, i) => [args, results[i], correct(ref.atom, args)] as const)
          .filter(([, got, want]) => want !== undefined && !Object.is(got, want))
          .map(
            ([args, got, want]) => `${ref.label}(${args.join(", ")}) = ${String(got)}, not ${want}`,
          );
        expect(bad.slice(0, 5)).toEqual([]);
      }, 120_000);
  },
);

describe("the leaves' reference implementations", () => {
  it("every leaf function the registry names has a reference implementation", () => {
    const impl = leafFunctionsJs();
    for (const name of LEAF_FUNCTIONS.keys()) expect(typeof impl[name], name).toBe("function");
  });

  it("memory: allocation, little-endian loads and stores, unsigned loads", () => {
    const m = leafFunctionsJs() as unknown as Record<string, Fn>;
    const call = (name: string, ...a: unknown[]): unknown => (m[name] as Fn)(...a);
    const p = call("__ykAlloc", 16, 8) as number;
    expect(p).toBeGreaterThan(0);
    expect(p % 8).toBe(0);
    call("__ykStore32", p, 0x11223344);
    expect(call("__ykLoad8", p)).toBe(0x44);
    expect(call("__ykLoad16", p + 2)).toBe(0x1122);
    call("__ykStore8", p + 4, -1);
    expect(call("__ykLoad8", p + 4)).toBe(255);
    call("__ykStore64", p + 8, -2n);
    expect(call("__ykLoad64", p + 8)).toBe(2n ** 64n - 2n);
    call("__ykStoreF64", p + 8, Math.PI);
    expect(call("__ykLoadF64", p + 8)).toBe(Math.PI);
    call("__ykStoreF32", p, 0.1);
    expect(call("__ykLoadF32", p)).toBe(Math.fround(0.1));
  });

  it("memory: an access outside every block, or a free of anything else, traps", () => {
    const m = leafFunctionsJs() as unknown as Record<string, Fn>;
    const p = (m.__ykAlloc as Fn)(4, 4) as number;
    // A block's size is rounded up to 16 bytes; past it is outside.
    expect(() => (m.__ykLoad32 as Fn)(p + 16)).toThrow();
    expect(() => (m.__ykLoad8 as Fn)(0)).toThrow();
    expect(() => (m.__ykFree as Fn)(p + 1)).toThrow();
    (m.__ykFree as Fn)(p);
    expect(() => (m.__ykLoad8 as Fn)(p)).toThrow();
  });
});

describe.skipIf(!hasClang)("the committed atoms are a fresh shave of their sources", () => {
  it("atoms/math.ts equals shaving CORE-MATH and musl now", () => {
    const { atoms, refused } = shaveMathAtoms();
    expect([...refused]).toEqual([]);
    expect(Object.fromEntries(atoms)).toEqual(MATH_ATOM_SOURCES);
    expect(atomSource("sin")).toBe(atoms.get("sin")?.source);
  }, 120_000);
});
