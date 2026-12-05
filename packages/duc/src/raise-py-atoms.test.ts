// SPDX-License-Identifier: Apache-2.0
/**
 * A raised Python function as atoms (#1652, DEC-CLI-SHAVE-PY-ROUTE-001): the function, and each
 * helper the lowering adds as an atom of its own, each closed but for its calls to the helpers, and
 * together meaning what the function raised whole means.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { liftAtom } from "./lift.js";
import { pythonAst, raisePythonAtoms, raisePythonFunction } from "./raise-py.js";

const python = (() => {
  try {
    execFileSync("python3", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const SOURCE = [
  "def pick(s, n):",
  "    return s[::-1][n] + str(n // 3)",
  "",
  "def plain(x):",
  "    return x + 1",
  "",
].join("\n");

/** Run atoms in one scope and return the function `name`. */
function load(
  atoms: readonly { typescript: string }[],
  name: string,
): (...a: unknown[]) => unknown {
  const body = atoms.map((a) => a.typescript.replace(/^export /, "")).join("\n");
  return new Function(`${body}\nreturn ${name};`)() as (...a: unknown[]) => unknown;
}

describe.skipIf(!python)("a raised Python function as atoms (#1652)", () => {
  it("is the function, then each helper it calls, each `export function <name>`", () => {
    const atoms = raisePythonAtoms(pythonAst(SOURCE), "pick");
    expect(atoms.map((a) => a.name)).toEqual(["pick", "__divmod", "__idx", "__slice"]);
    for (const a of atoms)
      expect(a.typescript).toMatch(new RegExp(`^export function ${a.name}\\(`));
    expect(atoms[0]?.helper).toBeUndefined();
    for (const a of atoms.slice(1)) expect(a.helper).toMatch(/^Python's /);
    // Each helper lifts on its own.
    for (const a of atoms.slice(1)) expect(() => liftAtom(a.typescript)).not.toThrow();
  });

  it("means what the function raised whole means", () => {
    const module = pythonAst(SOURCE);
    const apart = load(raisePythonAtoms(module, "pick"), "pick");
    const whole = load([{ typescript: raisePythonFunction(module, "pick") }], "f");
    for (const [s, n] of [
      ["abcdef", 0],
      ["abcdef", 4],
      ["a😀b", -1],
      ["xy", 7],
    ] as const) {
      const run = (f: (...a: unknown[]) => unknown) => {
        try {
          return f(s, n);
        } catch (e) {
          return `raises ${(e as Error).message}`;
        }
      };
      expect(run(apart)).toEqual(run(whole));
    }
  });

  it("a function that needs no helper is one atom", () => {
    expect(raisePythonAtoms(pythonAst(SOURCE), "plain").map((a) => a.name)).toEqual(["plain"]);
  });
});
