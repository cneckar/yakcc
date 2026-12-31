// SPDX-License-Identifier: Apache-2.0
/**
 * Operations chosen by meaning from the contract's types (#1310 step 2, DEC-DUC-CROSS-LANGUAGE-OPS-001).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";
import { byMeaning } from "./by-meaning.js";
import { graphIdentity } from "./canonical.js";
import { emitPython } from "./emit-py.js";
import { emitTypeScript } from "./emit-ts.js";
import { type Signature, parseType } from "./infer-types.js";
import { liftAtom } from "./lift.js";
import { ecmaScriptView } from "./ops.js";
import { pythonAst, raisePythonFunction } from "./raise-py.js";
import type { DucGraph } from "./types.js";

const sig = (inputs: string[], output?: string): Signature => ({
  inputs: inputs.map(parseType),
  ...(output !== undefined ? { output: parseType(output) } : {}),
});

const ops = (g: DucGraph): string[] =>
  g.nodes
    .filter((n) => n.kind === "op")
    .map((n) => n.label ?? "")
    .sort();

/** The contract's types as the source's annotations write them. */
function signatureOf(source: string): Signature | undefined {
  const file = new Project({ useInMemoryFileSystem: true }).createSourceFile("a.ts", source);
  const fn = file.getFunctions()[0];
  if (fn === undefined) return undefined;
  const params = fn.getParameters().map((p) => p.getTypeNode()?.getText());
  if (params.some((t) => t === undefined)) return undefined;
  return sig(params as string[], fn.getReturnTypeNode()?.getText());
}

describe("operations chosen by meaning (#1310)", () => {
  const add = liftAtom("export function f(a, b) { return a + b; }");

  it("the lifter names ECMAScript's operators, whatever the operands", () => {
    expect(ops(add)).toEqual(["js.add"]);
    expect(ops(liftAtom("export function f(a) { return -a; }"))).toEqual(["js.neg"]);
    expect(ops(liftAtom("export function f(a) { return +a; }"))).toEqual(["js.tonumber"]);
  });

  it("`+` is f64.add on numbers, str.concat on strings, js.add otherwise", () => {
    expect(ops(byMeaning(add, sig(["number", "number"])))).toEqual(["f64.add"]);
    expect(ops(byMeaning(add, sig(["string", "string"])))).toEqual(["str.concat"]);
    expect(ops(byMeaning(add, sig(["number", "string"])))).toEqual(["js.add"]);
    expect(ops(byMeaning(add, sig(["number | string", "number"])))).toEqual(["js.add"]);
    expect(ops(byMeaning(add, sig([])))).toEqual(["js.add"]);
  });

  it("ECMAScript's `%` on numbers is the truncated remainder, never the floored modulo", () => {
    const g = byMeaning(
      liftAtom("export function f(a, b) { return a % b; }"),
      sig(["number", "number"]),
    );
    expect(ops(g)).toEqual(["rem.truncated"]);
  });

  it("comparisons, negation, not, length and element reads, by their operands", () => {
    const g = byMeaning(
      liftAtom(
        "export function f(xs: number[], s: string, b: boolean) { return [xs[0] < -xs.length, s === s + s, !b, s.length]; }",
      ),
      sig(["number[]", "string", "boolean"]),
    );
    expect(ops(g)).toEqual(
      expect.arrayContaining([
        "list.get",
        "f64.lt",
        "f64.neg",
        "list.length",
        "str.eq",
        "str.concat",
        "bool.not",
        "str.length.units16",
      ]),
    );
    expect(ops(g).filter((l) => l.startsWith("js."))).toEqual([]);
  });

  it("a BigInt's bitwise result is not a Number: `+` on two is ECMAScript's (#1760)", () => {
    const g = byMeaning(
      liftAtom("export function k(a: bigint, b: bigint): bigint { return (a & b) + (a | b); }"),
      sig(["bigint", "bigint"], "bigint"),
    );
    expect(ops(g)).toEqual(["js.add", "js.bitand", "js.bitor"]);
    const neg = byMeaning(
      liftAtom("export function k(a: bigint, b: bigint): bigint { return -a + ~b; }"),
      sig(["bigint", "bigint"], "bigint"),
    );
    expect(ops(neg).filter((l) => l.startsWith("f64."))).toEqual([]);
    // On Numbers they are still generic.
    const num = byMeaning(
      liftAtom("export function k(a: number, b: number): number { return (a & b) + -(a | 0); }"),
      sig(["number", "number"], "number"),
    );
    expect(ops(num)).toEqual(expect.arrayContaining(["f64.add", "f64.neg"]));
  });

  it("an array's length and element reads stay in the heap's order, after the writes before them (#1953)", () => {
    const source =
      "function f(x) { const t = []; const n = t.length; t.push(x); const m = t.length; t.push(x); return t.length + t[1] + n * 100 + m * 10; }";
    const lifted = liftAtom(source);
    const g = byMeaning(lifted, sig(["number"], "number"));
    expect(ops(g)).toEqual(expect.arrayContaining(["list.length", "list.get"]));
    // Each read the lifter ordered keeps its order (the first, before any write, it did not).
    const ordered = (x: DucGraph, labels: string[]) =>
      x.nodes.filter((n) => labels.includes(n.label ?? "") && n.order === 1).length;
    expect(ordered(g, ["list.length", "list.get"])).toBe(
      ordered(lifted, [".length", "ElementAccess"]),
    );
    expect(ordered(g, ["list.length", "list.get"])).toBeGreaterThan(0);
    // And the lowering runs as Node does (at version 4 it read them before the pushes: NaN).
    const ts = emitTypeScript(g).replace(/export /g, "");
    const f = new Function(`${ts}; return f;`)() as (x: number) => number;
    const node = new Function(`return (${source});`)() as (x: number) => number;
    expect(f(7)).toBe(node(7));
    expect(f(7)).toBe(19);
    // A string does not change: its length is still unordered.
    const s = byMeaning(
      liftAtom("export function g(s: string) { return s.length + s.length; }"),
      sig(["string"], "number"),
    );
    for (const n of s.nodes) if (n.label === "str.length.units16") expect(n.order).toBeUndefined();
  });

  it("choosing is idempotent, and gives the same graph from either naming", () => {
    const s = sig(["number", "number"]);
    const once = byMeaning(add, s);
    expect(graphIdentity(byMeaning(once, s))).toBe(graphIdentity(once));
    // Chosen again under a contract that does not give the types, each is ECMAScript's again.
    expect(ops(byMeaning(once, sig([])))).toEqual(["js.add"]);
  });

  it("IEEE addition commutes, string concatenation does not", () => {
    const ab = liftAtom("export function f(a, b) { return a * b + a; }");
    const ba = liftAtom("export function f(a, b) { return a + b * a; }");
    const num = sig(["number", "number"]);
    expect(graphIdentity(byMeaning(ab, num))).toBe(graphIdentity(byMeaning(ba, num)));
    expect(graphIdentity(ab)).not.toBe(graphIdentity(ba));
    const st = liftAtom("export function f(a, b) { return a + b; }");
    const ts = liftAtom("export function f(a, b) { return b + a; }");
    const str = sig(["string", "string"]);
    expect(graphIdentity(byMeaning(st, str))).not.toBe(graphIdentity(byMeaning(ts, str)));
  });

  it("every lowering reads generic operations as the ECMAScript operators they are cases of", () => {
    const s = sig(["number", "number"], "number");
    const g = byMeaning(
      liftAtom("export function f(a: number, b: number): number { return a % b - a; }"),
      s,
    );
    expect(emitTypeScript(g, { inputs: ["number", "number"], output: "number" })).toBe(
      // The same graph under ECMAScript's names: chosen, its operators are not ordered (#1370).
      emitTypeScript(ecmaScriptView(g), { inputs: ["number", "number"], output: "number" }),
    );
    expect(emitPython(g)).toBe(emitPython(ecmaScriptView(g)));
    expect(ops(ecmaScriptView(g))).toEqual(["%", "-"]);
  });
});

describe("closures are chosen under the types they are made and called with (#1310)", () => {
  /** The operations of every closure of a graph, nested ones included. */
  const inner = (g: DucGraph): string[] =>
    g.nodes
      .flatMap((n) => (n.closure !== undefined ? [...ops(n.closure), ...inner(n.closure)] : []))
      .sort();
  const num2 = sig(["number", "number"], "number");

  it("a closure called directly: its parameters take the arguments' types", () => {
    const g = byMeaning(
      liftAtom(
        "export function f(a: number, b: number) { const twice = (x) => x * 2; return twice(a) + twice(b); }",
      ),
      num2,
    );
    expect(inner(g)).toEqual(["f64.mul"]);
    expect(ops(g)).toContain("f64.add");
  });

  it("an array method's callback: element, index, array", () => {
    const g = byMeaning(
      liftAtom(
        "export function f(xs: number[], k: number) { return xs.map((x, i) => x + k * i); }",
      ),
      sig(["number[]", "number"]),
    );
    expect(inner(g)).toEqual(["f64.add", "f64.mul"]);
  });

  it("a closure used in a loop is reached through the loop's invariants", () => {
    const g = byMeaning(
      liftAtom(
        "export function f(n: number) { const step = (x) => x - 1; let i = n; while (i > 0) { i = step(i); } return i; }",
      ),
      sig(["number"]),
    );
    expect(inner(g)).toEqual(["f64.sub"]);
  });

  it("calls that disagree, a closure that escapes, or one that calls itself: its own parameters are not known", () => {
    const disagree = byMeaning(
      liftAtom(
        "export function f(a: number, s: string) { const g = (x) => x + x; return [g(a), g(s)]; }",
      ),
      sig(["number", "string"]),
    );
    expect(inner(disagree)).toEqual(["js.add"]);
    const escapes = byMeaning(
      liftAtom("export function f(a: number) { const g = (x) => x + a; g(a); return g; }"),
      sig(["number"]),
    );
    expect(inner(escapes)).toEqual(["js.add"]);
    const recursive = byMeaning(
      liftAtom(
        "export function f(n: number) { const g = function h(x) { return x > 0 ? h(x - 1) : x; }; return g(n); }",
      ),
      sig(["number"]),
    );
    expect(inner(recursive).filter((l) => l.startsWith("f64."))).toEqual([]);
  });

  it("a capture's type is known wherever the closure goes", () => {
    const g = byMeaning(
      liftAtom("export function f(a: number) { return () => a * a; }"),
      sig(["number"]),
    );
    expect(inner(g)).toEqual(["f64.mul"]);
  });

  it("closures round-trip through TypeScript, chosen again under the same contract", () => {
    for (const [src, s] of [
      [
        "export function f(a: number, b: number) { const twice = (x) => x * 2; return twice(a) + twice(b); }",
        num2,
      ],
      [
        "export function f(xs: number[], k: number) { return xs.map((x, i) => x + k * i); }",
        sig(["number[]", "number"]),
      ],
      ["export function f(a: number) { return () => a * a; }", sig(["number"])],
    ] as const) {
      const g = byMeaning(liftAtom(src), s);
      expect(graphIdentity(byMeaning(liftAtom(emitTypeScript(g)), s)), src).toBe(graphIdentity(g));
      expect(graphIdentity(byMeaning(g, s)), src).toBe(graphIdentity(g));
    }
  });
});

describe("round trip with the contract (#1310)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const sample = JSON.parse(
    readFileSync(join(here, "__fixtures__", "corpus-sample.json"), "utf8"),
  ) as { name: string; source: string }[];

  it("graph → TypeScript → graph, chosen again under the same contract, is the same graph: the corpus sample", () => {
    let checked = 0;
    let generic = 0;
    for (const atom of sample) {
      const s = signatureOf(atom.source);
      if (s === undefined) continue;
      const g = byMeaning(liftAtom(atom.source), s);
      const back = byMeaning(liftAtom(emitTypeScript(g)), s);
      expect(graphIdentity(back), atom.name).toBe(graphIdentity(g));
      checked++;
      if (ops(g).some((l) => !l.startsWith("js.") && /^(f64|str|bool|list|rem)\./.test(l)))
        generic++;
    }
    expect(checked).toBeGreaterThan(40);
    expect(generic).toBeGreaterThan(10);
    // A corpus sample: about a second here, over five seconds on a loaded CI runner.
  }, 30_000);
});

let python = true;
try {
  execFileSync("python3", ["--version"]);
} catch {
  python = false;
}

describe.skipIf(!python)("one identity across languages (#1310)", () => {
  const pyGraph = (source: string): DucGraph => liftAtom(raisePythonFunction(pythonAst(source)));

  it("a function over floats and strings raised from Python is the TypeScript function's graph", () => {
    const cases: [string, string, Signature][] = [
      [
        "def f(a: float, b: float) -> float:\n    return a * b + a - b\n",
        "export function f(a: number, b: number): number { return a * b + a - b; }",
        sig(["number", "number"], "number"),
      ],
      [
        "def f(s: str, t: str) -> str:\n    return s + ', ' + t\n",
        "export function f(s: string, t: string): string { return s + ', ' + t; }",
        sig(["string", "string"], "string"),
      ],
      [
        "def f(a: float, b: float) -> bool:\n    return a < b and a != b\n",
        "export function f(a: number, b: number): boolean { return a < b && a !== b; }",
        sig(["number", "number"], "boolean"),
      ],
    ];
    for (const [py, ts, s] of cases)
      expect(graphIdentity(byMeaning(pyGraph(py), s)), py).toBe(
        graphIdentity(byMeaning(liftAtom(ts), s)),
      );
  });

  it("Python's `%` and ECMAScript's `%` are different operations", () => {
    const s = sig(["number", "number"], "number");
    const py = byMeaning(pyGraph("def f(a: float, b: float) -> float:\n    return a % b\n"), s);
    const js = byMeaning(
      liftAtom("export function f(a: number, b: number): number { return a % b; }"),
      s,
    );
    expect(ops(js)).toEqual(["rem.truncated"]);
    expect(graphIdentity(py)).not.toBe(graphIdentity(js));
  });
});

describe("the heap chain's first read, unordered by the types (format 8, #2793)", () => {
  const strings: Signature = {
    inputs: [parseType("string"), parseType("string")],
    output: parseType("number"),
  };
  const id = (src: string) => graphIdentity(byMeaning(liftAtom(src), strings));

  it("two string reads give one graph in either order, with a write after them", () => {
    const aFirst =
      "export function f(a, b) { const p = []; const c = a.length < b.length; p[0] = 1; return c ? p[0] : 0; }";
    const bFirst =
      "export function f(a, b) { const p = []; const n = b.length; const c = a.length < n; p[0] = 1; return c ? p[0] : 0; }";
    expect(id(aFirst)).toBe(id(bFirst));
  });

  it("an operation after the start takes no token and is not marked ordered", () => {
    const g = byMeaning(
      liftAtom(
        "export function f(a, b) { const p = []; const c = a.length < b.length; p[0] = 1; return c ? p[0] : 0; }",
      ),
      strings,
    );
    const write = g.nodes.find((n) => n.label === "[]=");
    expect(write?.order).toBeUndefined();
    expect(write?.inputs).toHaveLength(3);
  });

  it("a first read the types leave ordered keeps the chain: an untyped `.length` still orders the write", () => {
    const untyped: Signature = { inputs: [parseType("unknown"), parseType("unknown")] };
    const g = byMeaning(
      liftAtom(
        "export function f(a, b) { const p = []; const c = a.length < b.length; p[0] = 1; return c ? p[0] : 0; }",
      ),
      untyped,
    );
    const write = g.nodes.find((n) => n.label === "[]=");
    expect(write?.order).toBe(1);
  });
});
