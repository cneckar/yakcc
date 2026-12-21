// SPDX-License-Identifier: Apache-2.0
// A for-in or for-of header's name that a try in the body assigns (#2128: glob's `for (var p in
// matchset) { try { p = self._makeAbs(p); … } catch (er) { … } }`) made the closure around it
// opaque, which no backend can emit. The header binds a name of its own now. Each case runs lifted
// and emitted, and in Node.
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
    name: "glob's _finish shape: a callback's for-in, the try rebinding the key",
    source:
      "function f(matches) { var self = { abs: function (p) { return '/' + p; } }; var out = []; matches.forEach(function (matchset, index) { var set = out[index] = {}; for (var p in matchset) { try { p = self.abs(p); if (p === '/bad') throw { syscall: 'stat' }; set[p] = true; } catch (er) { if (er.syscall === 'stat') set[p + '!'] = true; else throw er; } } }); return JSON.stringify(out); }",
    args: [[{ a: 1, bad: 1 }, { c: 1 }]],
  },
  {
    name: "a for-of let header the try reassigns, read after the try",
    source:
      "function f(xs) { var out = []; for (let x of xs) { try { x = x * 2; if (x > 4) throw new Error('big'); } catch (e) { x = -1; } out.push(x); } return out.join(','); }",
    args: [[1, 2, 3]],
  },
  {
    name: "an unbraced body, a labelled loop, the name read after the loop",
    source:
      "function f(o) { var n = 0; outer: for (var k in o) try { k = k.toUpperCase(); n++; } catch (e) {} return [n, k].join(':'); }",
    args: [{ a: 1, b: 2 }],
  },
];

describe("a for-in or for-of header a try in the body rebinds (#2128)", () => {
  for (const c of CASES)
    it(c.name, async () => {
      expect(opaque(c.source)).toBe(0);
      expect(await run(c.source, ...structuredClone(c.args))).toEqual(
        native(c.source, ...structuredClone(c.args)),
      );
    });

  it("a header only read in a try is unchanged", async () => {
    const plain =
      "function f(o) { var out = []; for (var p in o) { try { out.push(p); } catch (e) {} } return out.join(); }";
    expect(await run(plain, { a: 1, b: 2 })).toBe(native(plain, { a: 1, b: 2 }));
  });
});
