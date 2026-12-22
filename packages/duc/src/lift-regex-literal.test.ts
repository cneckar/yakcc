// SPDX-License-Identifier: Apache-2.0
// A regex literal makes a new object each time it is evaluated, with its own `lastIndex` (#2367,
// found by the starter pack's differential check: querystringify's `querystring` looped forever).
// It lifted as one literal value: two literals were one object, and one made before a loop was made
// again on every turn. It is `new RegExp(pattern, flags)` of the intrinsic now, where it stands.
// Each case runs lifted and emitted, and in Node.
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

const run = async (source: string, ...args: unknown[]): Promise<unknown> => {
  const code = ts.transpileModule(emitTypeScript(liftAtom(source)).replace(/^import .*$/m, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const { __yakccTry, __yakccTryAsync } = await import("./runtime.js");
  const f = new Function(
    "__yakccTry",
    "__yakccTryAsync",
    `${code.replace(/^export /m, "")}; return f;`,
  )(__yakccTry, __yakccTryAsync) as (...a: unknown[]) => unknown;
  return f(...args);
};
const native = (source: string, ...args: unknown[]): unknown =>
  (new Function(`${source}; return f;`)() as (...a: unknown[]) => unknown)(...args);

const CASES: { name: string; source: string; args: unknown[] }[] = [
  {
    name: "two literals are two objects",
    source: "function f() { var a = /a/g, b = /a/g; return a === b; }",
    args: [],
  },
  {
    name: "querystringify's shape: one made before the loop, its lastIndex carried",
    source: "function f(s) { var p = /a/g, n = 0, m; while (m = p.exec(s)) { n++; } return n; }",
    args: ["a=a&a"],
  },
  {
    name: "one written in the loop is made on every turn",
    source:
      "function f(s) { var n = 0; for (var i = 0; i < 3; i++) { if (/a/g.test(s)) n++; } return n; }",
    args: ["a"],
  },
  {
    name: "a function's literal is new on each call",
    source:
      "function f(s) { var g = function (t) { var r = /b/g; r.test(t); return r.lastIndex; }; return [g(s), g(s)].join(); }",
    args: ["abb"],
  },
  {
    name: "the pattern as written, the flags in one order",
    source:
      "function f(s) { return [/\\x41/.source, /a/ig.flags, s.replace(/[\\/]+/g, '-')].join(' '); }",
    args: ["a//b"],
  },
  {
    // Node's library destructures RegExp from its primordials (#2398): a literal is still the
    // intrinsic's, and the binding is the binding.
    name: "where the program binds its own RegExp, a literal is the intrinsic's",
    source:
      "function f(primordials) { const { RegExp } = primordials; return [/a/g.source, /a/g.global, new RegExp('b').source].join(); }",
    args: [
      {
        RegExp: class {
          source: string;
          constructor(p: string) {
            this.source = `X${p}`;
          }
        },
      },
    ],
  },
  {
    name: "and in a function inside it",
    source:
      "function f(s) { var RegExp = function () { return 1; }; var g = function (t) { return /b+/.exec(t)[0] + RegExp(); }; return g(s); }",
    args: ["abb"],
  },
];

describe("a regex literal is made where it is evaluated (#2367)", () => {
  for (const c of CASES)
    it(c.name, async () => {
      expect(await run(c.source, ...c.args)).toEqual(native(c.source, ...c.args));
    });

  it("lifts as the intrinsic RegExp constructed, not a literal value", () => {
    const g = liftAtom("function f() { return /a/gi; }");
    expect(g.nodes.some((n) => n.kind === "literal-source" && n.label?.startsWith("/"))).toBe(
      false,
    );
    expect(g.nodes.find((n) => n.kind === "op" && n.label === "NewExpression")).toBeDefined();
    // `/a/gi` and `new RegExp("a", "gi")` are one graph (their origins, which identity leaves
    // out, aside).
    const shape = (nodes: readonly object[]) =>
      JSON.stringify(nodes.map(({ origin: _, ...n }: { origin?: unknown }) => n));
    expect(shape(liftAtom('function f() { return new RegExp("a", "gi"); }').nodes)).toBe(
      shape(g.nodes),
    );
  });
});
