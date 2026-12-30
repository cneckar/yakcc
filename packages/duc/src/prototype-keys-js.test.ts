// SPDX-License-Identifier: Apache-2.0
/**
 * Lookups keyed by a name from processed source (#1667): a name that is an `Object.prototype`
 * member (`toString`, `constructor`) is not found on the prototype, and a name `__proto__` written
 * to a record is an own entry, not the record's prototype.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import {
  ClosureEmitError,
  type GraphClosure,
  closureModule,
  emitClosure,
  inlined,
} from "./emit-closure.js";
import { liftAtom } from "./lift.js";
import { jsObjectFrom } from "./lower-stack.js";
import { programRecord } from "./program.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-prototype-keys-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("emit-closure: a source name that is an Object.prototype member (#1667)", () => {
  it("closureModule: a module read of `toString` is bound once, not taken for a second binding", () => {
    const closure: GraphClosure = {
      atoms: [
        { name: "m", graph: liftAtom(""), module: { id: "m", requires: {} } },
        {
          name: "f",
          graph: liftAtom("function f() { return toString; }"),
          reads: { toString: { exports: { module: "m" } } },
        },
      ],
      exports: ["f"],
    };
    const module = closureModule(closure) as { moduleExports?: Record<string, string> };
    expect(module.moduleExports && Object.hasOwn(module.moduleExports, "toString")).toBe(true);
    expect(module.moduleExports?.toString).toBe("m");
  });

  it("closureModule: an ES module root exporting `toString` is re-exported", () => {
    const closure: GraphClosure = {
      atoms: [
        {
          name: "e",
          graph: liftAtom(""),
          module: {
            id: "e.mjs",
            requires: {},
            exports: { toString: { binding: { module: "e", name: "toString" } } },
          },
        },
      ],
      exports: ["toString"],
    };
    const module = closureModule(closure);
    expect(module.esm?.exports).toEqual({ toString: { module: "e", name: "toString" } });
  });

  it("emitClosure ts: an export is read from the ES module that exports it, not the first with exports", () => {
    const part = (src: string, name: string) => ({
      kind: "function" as const,
      declares: [name],
      graph: liftAtom(src),
    });
    const closure: GraphClosure = {
      atoms: [
        {
          name: "a",
          graph: liftAtom(""),
          module: {
            id: "a.mjs",
            requires: {},
            exports: { other: { binding: { module: "a", name: "other" } } },
          },
          parts: [part("function other() { return 1; }", "other")],
        },
        {
          name: "b",
          graph: liftAtom(""),
          module: {
            id: "b.mjs",
            requires: {},
            exports: { toString: { binding: { module: "b", name: "toString" } } },
          },
          parts: [part('function toString() { return "mine"; }', "toString")],
        },
      ],
      exports: ["other", "toString"],
    };
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).not.toMatch(/native code|function toString\(\) \{ \[/);
    expect(text).toMatch(/as toString \}/);
  });

  it("inlined: a root named `toString` takes its own signature, not the prototype's method", () => {
    const signature = { inputs: ["number"], output: "number" };
    const closure: GraphClosure = {
      atoms: [
        { name: "toString", graph: liftAtom("function toString(x) { return x; }"), signature },
      ],
      exports: ["toString"],
      signatures: {},
    };
    expect(inlined("wasm-gc", closure, "toString").signature).toBe(signature);
  });

  it("emitClosure ts: a statement root `toString` with no signature of its own is typed by none", () => {
    const parts = [
      {
        kind: "function" as const,
        declares: ["toString"],
        graph: liftAtom('function toString(a) { return "mine" + a; }'),
      },
    ];
    const closure: GraphClosure = {
      atoms: [
        {
          name: "m",
          graph: liftAtom(
            'void 0;\nfunction toString(a) { return "mine" + a; }\nexport { toString };',
          ),
          module: { id: "pkg@1.0.0/m.js", requires: {} },
          parts,
        },
      ],
      exports: ["toString"],
      signatures: {},
    };
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).toMatch(/function toString\(\$v0\)/);
  });

  it("emitClosure ts: a function's free `toString` is the global's, not a flat module's binding", async () => {
    const fn = (src: string, name: string) => ({
      kind: "function" as const,
      declares: [name],
      graph: liftAtom(src),
    });
    const closure: GraphClosure = {
      atoms: [
        {
          name: "m",
          graph: liftAtom(
            'void 0;\nfunction toString() { return "mine"; }\nfunction mine() { return toString(); }\nexport { toString, mine };',
          ),
          module: { id: "pkg@1.0.0/m.js", requires: {} },
          parts: [
            fn('function toString() { return "mine"; }', "toString"),
            fn("function mine() { return toString(); }", "mine"),
          ],
        },
        {
          name: "mine",
          graph: liftAtom("function mine() { return toString(); }"),
          binding: { module: "m", name: "mine" },
        },
        {
          name: "g",
          graph: liftAtom('function g() { return [toString(), other()].join(","); }'),
          reads: { other: { binding: { module: "m", name: "mine" } } },
        },
      ],
      exports: ["g", "mine"],
    };
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    const file = join(work, "free-tostring.ts");
    writeFileSync(file, text);
    const m = (await import(pathToFileURL(file).href)) as { g: () => string; mine: () => string };
    expect([m.g(), m.mine()], text).toEqual(["[object Undefined],mine", "mine"]);
  });

  it("emitClosure ts: a module's require of `toString`, which its table has not, is a missing module", () => {
    const closure: GraphClosure = {
      atoms: [
        {
          name: "m",
          graph: liftAtom(""),
          module: { id: "pkg@1.0.0/m.js", requires: {} },
          parts: [
            {
              kind: "statement" as const,
              declares: ["t"],
              graph: liftAtom('const t = typeof require === "function" ? require("toString") : 0;'),
            },
            {
              kind: "statement" as const,
              declares: [],
              graph: liftAtom("module.exports.t = t;"),
            },
          ],
        },
        {
          name: "h",
          graph: liftAtom("function h() { return m.t; }"),
          reads: { m: { exports: { module: "m" } } },
        },
      ],
      exports: ["h"],
    };
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).toContain(`throw new Error("Cannot find module 'toString'")`);
    expect(text).not.toContain("__yk_require(");
  });

  it("emitClosure ts: a declarations record for a statement root named `__proto__` types it", () => {
    const declarations = JSON.parse(
      '{"__proto__": {"signature": ["(x: number) => number"], "declarations": ""}}',
    );
    const source = "function __proto__(x) { return x; }";
    const [file] = emitClosure(
      {
        atoms: [
          {
            name: "m",
            graph: liftAtom(`void 0;\n${source}\nexport { __proto__ };`),
            module: { id: "pkg@1.0.0/m.js", requires: {} },
            parts: [
              { kind: "function" as const, declares: ["__proto__"], graph: liftAtom(source) },
            ],
          },
        ],
        exports: ["__proto__"],
        declarations,
      },
      "ts",
    );
    expect(String(file?.contents)).toMatch(/function __proto__\(x: number\): number/);
  });
});

describe("lower-stack: a JavaScript object with a key `__proto__` (#1667)", () => {
  it("has it as an own property, its prototype Object.prototype", () => {
    const o = jsObjectFrom(["__proto__", "a"], [{ x: 1 }, 2]) as Record<string, unknown>;
    expect(Object.hasOwn(o, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(o)).toBe(Object.prototype);
    expect(o.a).toBe(2);
  });
});

describe("program: an ES module's import or export named `__proto__` (#1667)", () => {
  it("is an own entry of its linking record", () => {
    const dir = mkdtempSync(join(work, "program-"));
    writeFileSync(join(dir, "b.mjs"), "const x = 1;\nexport { x as __proto__, x as toString };\n");
    writeFileSync(
      join(dir, "a.mjs"),
      'import { __proto__ } from "./b.mjs";\nconst y = 2;\nexport { y as __proto__ };\n',
    );
    const record = programRecord(join(dir, "a.mjs"), dir);
    const a = record.modules.find((m) => m.id === "a.mjs");
    const b = record.modules.find((m) => m.id === "b.mjs");
    expect(a?.esm && Object.hasOwn(a.esm.imports, "__proto__")).toBe(true);
    expect(a?.esm && Object.hasOwn(a.esm.exports, "__proto__")).toBe(true);
    expect(b?.esm && Object.keys(b.esm.exports)).toEqual(["__proto__", "toString"]);
  });
});
