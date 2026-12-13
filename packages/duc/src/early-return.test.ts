// SPDX-License-Identifier: Apache-2.0
// #2006: the code after an if whose sides both go on, one of which may return, is lifted once, under
// the return state, not copied onto each side. Graph format 7.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { emitTypeScript } from "./emit-ts.js";
import { NUMBER, inferTypes, typeToText } from "./infer-types.js";
import { liftAtom } from "./lift.js";
import type { DucGraph } from "./types.js";

const nodes = (g: DucGraph): number =>
  g.nodes.reduce((n, x) => n + 1 + (x.closure !== undefined ? nodes(x.closure) : 0), 0);

/** k of `if (o.aI) { if (o.bI) return done("eI"); o.n++; }`, then `return done(null)`. */
const chain = (k: number): string => {
  let body = "";
  for (let i = 0; i < k; i++) body += `if (o.a${i}) { if (o.b${i}) return done("e${i}"); o.n++; } `;
  return `export function f(o: any, done: any): any { ${body}return done(null); }`;
};

describe("early returns lift linearly (#2006)", () => {
  it("each early-returning if adds the same number of nodes: the rest is not copied", () => {
    const sizes = [1, 2, 3, 4, 5, 6].map((k) => nodes(liftAtom(chain(k))));
    const steps = sizes.slice(1).map((s, i) => s - (sizes[i] as number));
    expect(new Set(steps).size).toBe(1);
    // Copied onto each side, six of them were 708 nodes.
    expect(sizes[5]).toBeLessThan(150);
  });

  it("round-trips, and computes what the source computes", () => {
    const g = liftAtom(chain(4));
    const code = emitTypeScript(g);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    const run = (src: string) =>
      new Function(`${src.replace("export ", "").replace(/: any/g, "")}; return f;`)() as (
        o: unknown,
        d: unknown,
      ) => unknown;
    const done = (e: unknown) => e;
    for (const o of [
      { a0: 1, b0: 1, n: 0 },
      { a0: 1, a2: 1, b2: 1, n: 0 },
      { a0: 1, a1: 1, a3: 1, n: 0 },
      { n: 0 },
    ]) {
      const a = { ...o };
      const b = { ...o };
      expect(run(code)(a, done)).toEqual(run(chain(4))(b, done));
      expect(a).toEqual(b);
    }
  });

  it("a function whose every path returns a number is typed a number, not number | undefined", () => {
    // llhttp's mul_add functions (raised from C): the return state's start is never the result.
    const src = `export function f(s: any, match: number): number {
      if (s.cl > 100) { return 1; }
      s.cl = s.cl * 16;
      if (match >= 0) { if (s.cl > 1000 - match) { return 1; } } else { if (s.cl < 0 - match) { return 1; } }
      s.cl = s.cl + match;
      return 0;
    }`;
    const r = inferTypes(liftAtom(src), { inputs: [{ k: "unknown" }, NUMBER], output: NUMBER });
    expect(r.results.map(typeToText)).toEqual(["integer"]);
  });

  it("returns nested inside branches (musl's try_avail) keep the result's type", () => {
    const src = `export function f(o: any): number {
      let m = o.m;
      if (!m) { return 0; }
      let mask = m.a | 0;
      if (!mask) {
        if (!m) { return 0; }
        if (!m.f) { m = o.next; if (!m) { return 0; } } else { m = m.n; }
        mask = m.f | 0;
      }
      return mask & -mask;
    }`;
    const r = inferTypes(liftAtom(src), { inputs: [{ k: "unknown" }], output: NUMBER });
    expect(r.results.map(typeToText)).toEqual(["integer"]);
  });
});
