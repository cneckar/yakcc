// SPDX-License-Identifier: Apache-2.0
// A graph with one wide branch (#1877): a C state machine's branch holds most of its graph. Printing
// its line form or emitting its TypeScript neither passes the branch's nodes to one call (more than a
// call takes) nor scans every item for each line it writes (llhttp's state machine took 460 s), and
// what is written reads back to the same graph.
import { describe, expect, it } from "vitest";
import { runnable } from "./__fixtures__/runnable.js";
import { graphIdentity } from "./canonical.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { parseLineForm, printLineForm } from "./line-form.js";

const body = Array.from(
  { length: 30_000 },
  (_, i) => `    a = (a * ${(i % 97) + 2} + ${i}) % ${1000003 + i};`,
);
const SOURCE = `export function wide(x: number): number {\n  let a = x;\n  if (x > 0) {\n${body.join("\n")}\n  }\n  return a;\n}\n`;

describe("a wide branch (#1877)", () => {
  const g = liftAtom(SOURCE);

  it("its line form: 150,000 nodes in one branch, printed quickly, read back to the same graph", () => {
    expect(g.nodes.length).toBeGreaterThan(150_000);
    const started = performance.now();
    const text = printLineForm(g);
    // (1.1 s here; before, more than ten minutes.)
    expect(performance.now() - started).toBeLessThan(60_000);
    expect(graphIdentity(parseLineForm(text))).toBe(graphIdentity(g));
  }, 300_000);

  it("its TypeScript: emitted quickly, lifted back to the same graph, computing the same", () => {
    const started = performance.now();
    const code = emitTypeScript(g, undefined, { name: "wide" });
    expect(performance.now() - started).toBeLessThan(60_000);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    const run = (text: string): ((x: number) => number) =>
      new Function(`${runnable(text).replace(/^export /m, "")}; return wide;`)() as (
        x: number,
      ) => number;
    // (The source as JavaScript: its one annotated line without the annotations.)
    const plain = SOURCE.replace("wide(x: number): number", "wide(x)");
    for (const x of [-5, 0, 7, 123456]) expect(run(code)(x)).toBe(run(plain)(x));
  }, 300_000);
});
