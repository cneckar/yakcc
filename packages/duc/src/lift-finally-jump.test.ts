// SPDX-License-Identifier: Apache-2.0
// A `finally` that jumps out of itself (#2128: rimraf's retry loop, `do { try { … return ret }
// finally { if (++i < retries && threw) continue } } while (true)`). Its jump overrides whatever
// completion the try and catch had, a pending throw included. The lifted graph keeps the loop's
// body (no opaque summary), and the emitted function does what the source does.
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

const opaque = (src: string): string[] => {
  const walk = (g: ReturnType<typeof liftAtom>): string[] =>
    g.nodes.flatMap((n) => [
      ...(/#[0-9a-f]{16}$/.test(n.label ?? "") ? [(n.label as string).replace(/#.*/, "")] : []),
      ...(n.closure !== undefined ? walk(n.closure) : []),
    ]);
  return walk(liftAtom(src));
};

const emitted = async (src: string): Promise<(...a: unknown[]) => unknown> => {
  const code = ts.transpileModule(emitTypeScript(liftAtom(src)).replace(/^import .*$/m, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const { __yakccTry, __yakccTryAsync } = await import("./runtime.js");
  return new Function(
    "__yakccTry",
    "__yakccTryAsync",
    `${code.replace(/^export /m, "")}; return f;`,
  )(__yakccTry, __yakccTryAsync) as (...a: unknown[]) => unknown;
};
const native = (src: string): ((...a: unknown[]) => unknown) =>
  new Function(`${src}; return f;`)() as (...a: unknown[]) => unknown;
const outcome = (fn: () => unknown): unknown => {
  try {
    return { value: fn() };
  } catch (e) {
    return { threw: String((e as Error).message) };
  }
};

const RETRY =
  "function f(failures, retries) { var i = 0; var calls = 0; var op = function () { calls++; if (calls <= failures) throw new Error('busy ' + calls); return 'ok after ' + calls; }; do { var threw = true; try { var ret = op(); threw = false; return ret; } finally { if (++i < retries && threw) continue; } } while (true); }";

describe("a finally that jumps out of itself (#2128: rimraf)", () => {
  it("rimraf's retry loop keeps its body", () => {
    expect(opaque(RETRY)).toEqual([]);
  });

  it("returns on success, retries past throws, and rethrows when retries run out, as Node does", async () => {
    const e = await emitted(RETRY);
    const n = native(RETRY);
    for (const [failures, retries] of [
      [0, 3],
      [2, 3],
      [5, 3],
    ])
      expect(outcome(() => e(failures, retries))).toEqual(outcome(() => n(failures, retries)));
    expect(outcome(() => e(2, 3))).toEqual({ value: "ok after 3" });
    expect(outcome(() => e(5, 3))).toEqual({ threw: "busy 3" });
  });

  it("a break in finally cancels a return; a return in finally overrides a throw; catch's completion is kept", async () => {
    const cases = [
      "function f(k) { var out = []; for (var i = 0; i < 3; i++) { try { if (i === k) return 'early ' + i; out.push(i); } finally { if (i === 1) break; } } return out.join(','); }",
      "function f(k) { while (true) { try { throw new Error('x' + k); } catch (e) { if (k > 1) return 'caught ' + k; } finally { if (k === 0) return 'finally'; } return 'after'; } }",
      "function f(k) { var n = 0; for (;;) { n++; try { if (n < k) continue; return n; } finally { if (n === 2) continue; } } }",
    ];
    for (const src of cases) {
      expect(opaque(src)).toEqual([]);
      const e = await emitted(src);
      const nat = native(src);
      for (const k of [0, 1, 2, 3]) expect(outcome(() => e(k))).toEqual(outcome(() => nat(k)));
    }
  });
});
