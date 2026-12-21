// SPDX-License-Identifier: Apache-2.0
// A continue that leaves a try statement and crosses a switch to its loop (#2128: minimatch's
// `case ']': … try { RegExp(…) } catch (er) { …; continue }`) stayed an opaque statement, which no
// backend can emit. It is taken after the try now. Each case runs lifted and emitted, and in Node.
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
const opaque = (source: string): number => {
  let n = 0;
  const walk = (g: { nodes: { label?: string; closure?: unknown }[] }): void => {
    for (const x of g.nodes) {
      if (/Statement#/.test(x.label ?? "")) n++;
      if (x.closure) walk(x.closure as typeof g);
    }
  };
  walk(liftAtom(source) as never);
  return n;
};

const CASES: { name: string; source: string; args: unknown[] }[] = [
  {
    name: "minimatch's shape: a catch continues the loop from inside a switch case",
    source:
      "function f(xs) { var re = ''; for (var i = 0; i < xs.length; i++) { var c = xs[i]; switch (c) { case ']': try { RegExp('[' + xs.slice(0, i) + ']'); } catch (er) { re += '!'; continue; } re += c; break; default: re += c; } } return re; }",
    args: [["a", "]", "\\\\", "]", "b"]],
  },
  {
    name: "the try block continues, a finally runs first",
    source:
      "function f(xs) { var out = []; for (var x of xs) { switch (typeof x) { case 'number': try { if (x < 0) continue; out.push(x); } finally { out.push('f'); } break; default: out.push('?'); } } return out.join(','); }",
    args: [[1, -2, "s", 3]],
  },
  {
    name: "a labelled continue of an outer loop from a catch in a switch",
    source:
      "function f(rows) { var n = 0; outer: for (var r of rows) { for (var v of r) { switch (v) { case 0: try { throw new Error('z'); } catch (e) { continue outer; } default: n += v; } } n += 100; } return n; }",
    args: [[[1, 2], [3, 0, 4], [5]]],
  },
];

describe("a continue leaving a try across a switch (#2128)", () => {
  for (const c of CASES)
    it(c.name, async () => {
      expect(opaque(c.source)).toBe(0);
      expect(await run(c.source, ...structuredClone(c.args))).toEqual(
        native(c.source, ...structuredClone(c.args)),
      );
    });

  it("a continue in a try with no switch between it and its loop is unchanged", async () => {
    const plain =
      "function f(xs) { var o = 0; for (var i = 0; i < xs.length; i++) { try { if (xs[i]) continue; } catch (e) {} o++; } return o; }";
    expect(await run(plain, [1, 0, 0])).toBe(native(plain, [1, 0, 0]));
  });
});
