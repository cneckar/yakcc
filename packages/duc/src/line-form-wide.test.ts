// SPDX-License-Identifier: Apache-2.0
// The line form of a graph with one wide branch (#1877): a C state machine's branch holds most of
// its graph. Printing it neither passes the branch's nodes to one call (more than a call takes) nor
// scans every item for each line it prints (llhttp's state machine took 460 s), and what it prints
// reads back to the same graph.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { liftAtom } from "./lift.js";
import { parseLineForm, printLineForm } from "./line-form.js";

describe("the line form of a wide branch (#1877)", () => {
  it("prints 150,000 nodes in one branch, quickly, and reads back to the same graph", () => {
    const body = Array.from(
      { length: 30_000 },
      (_, i) => `    a = (a * ${(i % 97) + 2} + ${i}) % ${1000003 + i};`,
    );
    const g = liftAtom(
      `export function wide(x: number): number {\n  let a = x;\n  if (x > 0) {\n${body.join("\n")}\n  }\n  return a;\n}\n`,
    );
    expect(g.nodes.length).toBeGreaterThan(150_000);
    const started = performance.now();
    const text = printLineForm(g);
    // (1.1 s here; before, more than ten minutes.)
    expect(performance.now() - started).toBeLessThan(60_000);
    expect(graphIdentity(parseLineForm(text))).toBe(graphIdentity(g));
  }, 300_000);
});
