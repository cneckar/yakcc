// SPDX-License-Identifier: Apache-2.0
import { runMutationTesting } from "@yakcc/variance";
import { describe, expect, it } from "vitest";
import { moduleFunctionsOf, mutationContextFor } from "./mutation-context.js";

const MODULE = `/** The sum of the decimal digits of a non-negative integer. */
export function digitSum3(n: number): number {
  let total = 0;
  while (n > 0) {
    total = total + lastDigit(n);
    n = Math.floor(n / 10);
  }
  return total;
}

function lastDigit(n: number): number {
  if (n < 0) throw new Error("negative");
  let r = n % 10;
  if (r < 0) r = r + 10;
  return r;
}

export default async function later(x: number): Promise<number> {
  return x;
}

function overloaded(x: string): string;
function overloaded(x: unknown): unknown {
  return x;
}

const notAFunction = 1;
`;

const ATOM = MODULE.slice(MODULE.indexOf("export function digitSum3"), MODULE.indexOf("\n}\n") + 2);

describe("moduleFunctionsOf (DEC-MUTATE-CONTEXT-001)", () => {
  it("compiles each top-level function to JavaScript without its export modifiers", () => {
    const functions = moduleFunctionsOf(MODULE);
    expect([...functions.keys()]).toEqual(["digitSum3", "lastDigit", "later", "overloaded"]);
    const lastDigit = functions.get("lastDigit") as string;
    expect(lastDigit).toContain("function lastDigit(n) {");
    expect(lastDigit).not.toContain(": number");
    expect(functions.get("later")).toMatch(/^async function later\(x\)/);
    expect(functions.get("digitSum3")).not.toContain("export");
    // The overload's implementation, not its signature.
    expect(functions.get("overloaded")).toContain("return x;");
  });

  it("finds none in a module that has no functions", () => {
    expect(moduleFunctionsOf("const x = 1;").size).toBe(0);
  });
});

describe("mutationContextFor", () => {
  it("leaves out the functions the atom declares", () => {
    const context = mutationContextFor(moduleFunctionsOf(MODULE), ATOM) as string;
    expect(context).toContain("function lastDigit(n)");
    expect(context).not.toContain("function digitSum3");
  });

  it("is undefined when the module has no other function", () => {
    expect(mutationContextFor(moduleFunctionsOf(ATOM), ATOM)).toBeUndefined();
  });

  it("lets the gate run an atom that calls a sibling (#1652)", async () => {
    const corpus = `fc.assert(fc.property(fc.integer({ min: 0, max: 100000 }), (n) =>
      digitSum3(n) === String(n).split("").reduce((s, d) => s + Number(d), 0)), { numRuns: 50 });`;
    const result = await runMutationTesting(
      {
        implSource: ATOM,
        corpusTestSource: corpus,
        canonicalAstHash: "mutation-context-digit-sum",
        context: mutationContextFor(moduleFunctionsOf(MODULE), ATOM),
      },
      { maxMutants: 20, timeoutMs: 200 },
    );
    // Mutants that end are killed; the two that never end time out (DEC-MUTATE-RUN-001).
    expect(result.killed).toBe(5);
    expect(result.nonEquivalent).toBe(7);
  });
});
