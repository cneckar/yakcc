// SPDX-License-Identifier: Apache-2.0
//
// Rewrite N (DEC-EMIT-NEGATED-BRANCH-001): a branch whose then-arm is empty written on `!c`, and
// its round trip, lift(emitted) with N undone = the stored graph.

import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { runnable } from "./__fixtures__/runnable.js";
import { undoNegatedBranches } from "./branch-negation.js";
import { graphIdentity } from "./canonical.js";
import { inlineSingleUse } from "./emit-ts-inline.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

function run(code: string, args: readonly unknown[]): unknown {
  const js = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const fn = new Function(`${runnable(js)}; return f;`)() as (...a: unknown[]) => unknown;
  return fn(...args);
}

/** The emitted, inlined text of `source`, checked to lift to its graph once N is undone. */
function written(source: string): string {
  const g = liftAtom(source);
  const code = inlineSingleUse(emitTypeScript(g));
  const back = undoNegatedBranches(liftAtom(code)).graph;
  expect(graphIdentity(back), code).toBe(graphIdentity(g));
  return code;
}

/** Conditions a branch converts to a boolean: an object whose `valueOf` says 0 is still true. */
const CONDITIONS: readonly unknown[] = [
  { valueOf: () => 0 },
  Number.NaN,
  "",
  "0",
  0,
  1,
  null,
  undefined,
  [],
];

describe("N undone on a lifted graph", () => {
  const pairs: readonly (readonly [string, string])[] = [
    [
      "function f(c, o) { let r = 1; if (c) {} else { o.p = 1; r = 2; } return r; }",
      "function f(c, o) { let r = 1; if (!c) { o.p = 1; r = 2; } return r; }",
    ],
    [
      "function f(c, d, o, a) { let r = 1; if (c) {} else { o.p = 1; if (d) { o.q = 2; r = 3; } for (const x of a) { o.z = x; } } return r; }",
      "function f(c, d, o, a) { let r = 1; if (!c) { o.p = 1; if (d) { o.q = 2; r = 3; } for (const x of a) { o.z = x; } } return r; }",
    ],
    [
      "function f(a, o) { for (const x of a) { if (x > 1) {} else { o.p = x; } } }",
      "function f(a, o) { for (const x of a) { if (!(x > 1)) { o.p = x; } } }",
    ],
    [
      "function f(c, o) { const g = () => { if (c.k) {} else { o.p = 1; } }; return g; }",
      "function f(c, o) { const g = () => { if (!c.k) { o.p = 1; } }; return g; }",
    ],
  ];
  for (const [stored, negated] of pairs)
    it(`gives the stored graph: ${negated}`, () => {
      // Graph format 9 (#2896, R1): the canonical form undoes it, so the two are one graph and
      // nothing is left for undoNegatedBranches.
      const g = liftAtom(stored);
      const n = liftAtom(negated);
      expect(graphIdentity(n)).toBe(graphIdentity(g));
      const back = undoNegatedBranches(n);
      expect(back.undone).toBe(0);
      expect(graphIdentity(back.graph)).toBe(graphIdentity(g));
    });
  it("a negation of the source's own negation is the same graph (format 9, #2896)", () => {
    const stored =
      "function f(i, o) { const n = !i; let r = 0; if (n) {} else { o.p = 1; r = 1; } return [r, n ? 1 : 2]; }";
    const negated =
      "function f(i, o) { const n = !i; let r = 0; if (!n) { o.p = 1; r = 1; } return [r, n ? 1 : 2]; }";
    expect(graphIdentity(liftAtom(negated))).toBe(graphIdentity(liftAtom(stored)));
    const a = undoNegatedBranches(liftAtom(stored));
    const b = undoNegatedBranches(liftAtom(negated));
    expect(graphIdentity(b.graph)).toBe(graphIdentity(a.graph));
    expect(b.undone).toBe(a.undone);
  });
  it("leaves a negation something else reads (refusing fixture)", () => {
    const g = liftAtom("function f(c, o) { const n = !c; if (n) { o.p = 1; } return n; }");
    const back = undoNegatedBranches(g);
    expect(back.undone).toBe(0);
    expect(graphIdentity(back.graph)).toBe(graphIdentity(g));
  });
});

describe("a branch whose then-arm is empty written on `!c` (#2348)", () => {
  it("writes `if (!c)` and computes what the source does for every kind of condition", () => {
    const source =
      "function f(c, o) { let r = 1; if (c) {} else { o.p = 1; r = 2; } return [r, o.p]; }";
    const code = written(source);
    expect(code).not.toContain("} else {");
    expect(code).toMatch(/if \(!\$v\d+\) \{|if \(!c\) \{/);
    for (const c of CONDITIONS) expect(run(code, [c, {}]), String(c)).toEqual(run(source, [c, {}]));
  });
  it("negates a comparison, never inverts it (NaN)", () => {
    const source =
      "function f(a, b, o) { let r = 0; if (a < b) {} else { o.n = (o.n || 0) + 1; r = 1; } return r; }";
    const code = written(source);
    expect(code).toMatch(/if \(!(\$v\d+|\(.* < .*\))\) \{/);
    expect(code).not.toContain(">=");
    for (const [a, b] of [
      [1, 2],
      [2, 1],
      [Number.NaN, 1],
      [1, Number.NaN],
      ["", "a"],
    ] as const)
      expect(run(code, [a, b, {}])).toEqual(run(source, [a, b, {}]));
  });
  it("writes it in a loop, in a closure and nested in another arm", () => {
    const source =
      "function f(a, d) { const out = []; for (const x of a) { if (x) {} else { if (d) {} else { out.push(x); } } } const g = (y) => { if (y.k) {} else { out.push('k'); } }; g({}); return out; }";
    const code = written(source);
    expect(code).not.toContain("} else {");
    for (const args of [
      [[0, 1, "", Number.NaN, null], false],
      [[0, 1], true],
    ])
      expect(run(code, args)).toEqual(run(source, args));
  });
});
