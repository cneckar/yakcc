// SPDX-License-Identifier: Apache-2.0
// An `if` whose body is the empty statement (`if (c);`) is valid JavaScript (#2348: csv-parse's,
// acorn's and rollup's built files). The canonical-AST gate no longer refuses it by TypeScript's own
// rule (TS1313); the lift keeps the condition's effects and nothing else. Each case runs lifted and
// emitted, and in Node.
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

const CASES: { name: string; source: string; args: unknown[][] }[] = [
  {
    name: "`if (a); return b`: the test does nothing, the return runs",
    source: "function f(a, b) { if (a); return b; }",
    args: [
      [true, 1],
      [false, 2],
    ],
  },
  {
    name: "`if (a()) ; else n = 1`: the call runs, the else where it is false",
    source:
      "function f(x) { var calls = 0, n = 0; var a = function () { calls++; return x; }; if (a()) ; else n = 1; return [calls, n].join(); }",
    args: [[true], [false]],
  },
];

describe("an empty if body (#2348)", () => {
  for (const c of CASES)
    it(c.name, async () => {
      for (const args of c.args)
        expect(await run(c.source, ...args)).toEqual(native(c.source, ...args));
    });
});
