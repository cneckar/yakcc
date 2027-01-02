import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { runnable } from "./__fixtures__/runnable.js";
import { undoNegatedBranches } from "./branch-negation.js";
import { graphIdentity } from "./canonical.js";
import { codeLines, filterCodeLines, mapCodeLines } from "./code-lines.js";
import { inlineSingleUse } from "./emit-ts-inline.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

function run(code: string, args: readonly unknown[]): unknown {
  const fn = new Function(`${runnable(code)}; return f;`)() as (...a: unknown[]) => unknown;
  return fn(...args);
}

function runSource(source: string, args: readonly unknown[]): unknown {
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  return run(js, args);
}

/** The emitted text of `source`, inlined, checked to lift to the source's graph. */
function inlined(source: string): string {
  const g = liftAtom(source);
  const code = inlineSingleUse(emitTypeScript(g));
  const back = (x: string) => graphIdentity(undoNegatedBranches(liftAtom(x)).graph);
  expect(back(code), code).toBe(graphIdentity(undoNegatedBranches(g).graph));
  return code;
}

const cases: { name: string; source: string; args: unknown[][] }[] = [
  {
    name: "a function that ends `if (c) {} else { … }`",
    source: [
      "export function f(o, d, out) {",
      "  if (!o.a) {",
      "  } else {",
      "    const s = `${o.a}\\n    ${d}`;",
      "    out.push(s);",
      "  }",
      "}",
    ].join("\n"),
    args: [
      [{ a: "x" }, "y", []],
      [{}, "y", []],
    ],
  },
  {
    name: "an else if chain",
    source: [
      "export function f(n, d) {",
      "  let s = '';",
      "  if (n > 1) { s = 'a'; } else { if (n > 0) { s = `${d}\\n    ${n}`; } else { s = 'c'; } }",
      "  return s;",
      "}",
    ].join("\n"),
    args: [
      [2, "y"],
      [1, "y"],
      [0, "y"],
    ],
  },
  {
    name: "a switch from a chain of literal tests",
    source: [
      "export function f(k, d) {",
      "  if (k === 'a') return 1;",
      "  if (k === 'b') { const t = `${d}\\n    ${k}`; return t.length + t; }",
      "  if (k === 'c') return 3;",
      "  return 0;",
      "}",
    ].join("\n"),
    args: [
      ["a", "y"],
      ["b", "y"],
      ["c", "y"],
      ["d", "y"],
    ],
  },
];

describe("a multi-line template literal keeps its content when a pass re-indents its statement (lane:core, #1667 01-02 11:10)", () => {
  for (const tc of cases)
    it(tc.name, () => {
      const code = inlined(tc.source);
      for (const a of tc.args)
        expect(run(code, structuredClone(a)), code).toEqual(
          runSource(tc.source, structuredClone(a)),
        );
    });
});

describe("codeLines: which lines start inside a template literal", () => {
  const text = [
    "const a = `x",
    "  y ${`in",
    "  ner`} z",
    "import q`;",
    "  const b = 1;",
    "import { c } from 'c';",
  ].join("\n");

  it("marks each line that starts inside one, a template inside a substitution too", () => {
    expect(codeLines(text).map((l) => l.literal)).toEqual([false, true, true, true, false, false]);
  });

  it("indents and filters only the others", () => {
    expect(mapCodeLines(text, (l) => `  ${l}`).split("\n")).toEqual([
      "  const a = `x",
      "  y ${`in",
      "  ner`} z",
      "import q`;",
      "    const b = 1;",
      "  import { c } from 'c';",
    ]);
    expect(filterCodeLines(text, (l) => !/^import\s/.test(l)).split("\n")).toEqual(
      text.split("\n").slice(0, 5),
    );
  });

  it("a text with no template is all code", () => {
    expect(codeLines("a\n  b").every((l) => !l.literal)).toBe(true);
  });
});
