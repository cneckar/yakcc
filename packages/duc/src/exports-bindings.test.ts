// SPDX-License-Identifier: Apache-2.0
/**
 * Exports as bindings (#2348, DEC-EMIT-EXPORTS-AS-BINDINGS-001): R rewrites a closure whose
 * CommonJS modules' export objects never escape so that each key is a binding of its own, and the
 * flat file has no module object. Each case here is a program run two ways, its CommonJS source
 * (the member form) and the emitted file (the binding form), with the same results; and each
 * condition of R has a fixture that refuses, with its reason, leaving the closure wrapped.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { type ClosureAtom, type GraphClosure, emitClosure } from "./emit-closure.js";
import { ExportsBindingsRefusal, exportsAsBindings } from "./exports-bindings.js";
import { declaredNamesOf, liftAtom } from "./lift.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-exports-bindings-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** One statement of a module: the names it declares and its source, as the shave splits it. */
type Statement = readonly [declares: readonly string[], source: string, fn?: true];

interface Module {
  readonly name: string;
  readonly requires?: Readonly<Record<string, string>>;
  readonly statements: readonly Statement[];
}

/** A part as the shave lifts it: its text, and a lone `const f = () => …` made a statement. */
const part = ([declares, source, fn]: Statement) => {
  const lone =
    !fn && /^const \w+ = /.test(source) && declaredNamesOf(liftAtom(source)) === undefined;
  return {
    kind: fn ? ("function" as const) : ("statement" as const),
    declares,
    graph: liftAtom(lone ? `${source}\nvoid 0;` : source),
  };
};

/** The closure of these modules, with `root` (declared by the last module) its export. */
function closureOf(modules: readonly Module[], root: string): GraphClosure {
  const atoms: ClosureAtom[] = modules.map((m) => {
    const parts = m.statements.map(part);
    return {
      name: m.name,
      graph: (parts[0] as { graph: ClosureAtom["graph"] }).graph,
      module: { id: `${m.name}.js`, requires: m.requires ?? {} },
      parts,
    };
  });
  const last = modules[modules.length - 1] as Module;
  const own = last.statements.find(([d]) => d.includes(root)) as Statement;
  atoms.push({
    name: root,
    graph: liftAtom(own[1]),
    binding: { module: last.name, name: root },
  });
  return { atoms, exports: [root] };
}

/** The member form: the modules run as CommonJS, and the root read from the last one's scope. */
function memberForm(modules: readonly Module[], root: string): (...args: unknown[]) => unknown {
  const loaded = new Map<string, Record<string, unknown>>();
  let rootValue: unknown;
  const load = (m: Module): Record<string, unknown> => {
    const done = loaded.get(m.name);
    if (done !== undefined) return done;
    const exports: Record<string, unknown> = {};
    loaded.set(m.name, exports);
    const require = (spec: string) =>
      load(modules.find((x) => x.name === m.requires?.[spec]) as Module);
    const body = `${m.statements.map(([, s]) => s).join("\n")}\nreturn typeof ${root} === "undefined" ? undefined : ${root};`;
    const value = new Function("exports", "require", body).call(exports, exports, require);
    if (m === modules[modules.length - 1]) rootValue = value;
    return exports;
  };
  load(modules[modules.length - 1] as Module);
  return rootValue as (...args: unknown[]) => unknown;
}

/** The binding form: the closure as emitted, imported. */
async function bindingForm(
  closure: GraphClosure,
  root: string,
  file: string,
): Promise<{ text: string; run: (...args: unknown[]) => unknown }> {
  const text = String(emitClosure(closure, "ts")[0]?.contents);
  const path = join(work, `${file}.ts`);
  writeFileSync(path, text);
  const m = (await import(pathToFileURL(path).href)) as Record<string, unknown>;
  return { text, run: m[root] as (...args: unknown[]) => unknown };
}

const HEADER = 'Object.defineProperty(exports, "__esModule", { value: true });';

/** A module with TypeScript's prologue, and its requirer whose root reads it. */
const LIB: Module = {
  name: "module_00000000000a",
  statements: [
    [[], HEADER],
    [[], "exports.scale = exports.inc = exports.base = void 0;"],
    [[], "exports.base = 10;"],
    [["inc"], "function inc(x) { return x + exports.base; }", true],
    [[], "exports.inc = inc;"],
    [[], "exports.count = 0;"],
    [["scale"], "const scale = (x) => { exports.count = exports.count + 1; return x * 2; };"],
    [[], "exports.scale = scale;"],
  ],
};

describe("exports as bindings: the member form and the binding form compute the same", () => {
  it("keys read and written in the module, through a requirer, as calls and as methods", async () => {
    const main: Module = {
      name: "module_00000000000b",
      requires: { "./lib": LIB.name },
      statements: [
        [[], HEADER],
        [["lib_1"], 'const lib_1 = require("./lib");'],
        [
          ["f"],
          "function f(x) { const a = lib_1.inc(x); const b = (0, lib_1.scale)(a); return [a, b, lib_1.count, lib_1.base]; }",
          true,
        ],
      ],
    };
    const modules = [LIB, main];
    const closure = closureOf(modules, "f");
    const { text, run } = await bindingForm(closure, "f", "calls");
    expect(text).not.toMatch(/\bexports\b|\brequire\(|__yk_load_/);
    expect(text).not.toContain("__esModule");
    const member = memberForm(modules, "f");
    for (const x of [0, 1, 7]) expect(run(x)).toEqual(member(x));
  });

  it("a key read before it is written reads undefined, in both forms", async () => {
    const lib: Module = {
      name: "module_00000000000c",
      statements: [
        [["early"], "const early = () => typeof exports.late;"],
        [[], "exports.first = early();"],
        [[], 'exports.late = "set";'],
        [[], "exports.peek = early;"],
      ],
    };
    const main: Module = {
      name: "module_00000000000d",
      requires: { "./lib": lib.name },
      statements: [
        [["lib_1"], 'const lib_1 = require("./lib");'],
        [["g"], "function g() { return [lib_1.first, lib_1.peek(), lib_1.late]; }", true],
      ],
    };
    const modules = [lib, main];
    const { text, run } = await bindingForm(closureOf(modules, "g"), "g", "early");
    expect(text).not.toMatch(/\bexports\b|\brequire\(/);
    expect(run()).toEqual(memberForm(modules, "g")());
    expect(run()).toEqual(["undefined", "string", "set"]);
  });

  it("a key used inside a loop and a nested function", async () => {
    const lib: Module = {
      name: "module_00000000000e",
      statements: [
        [[], "exports.step = 3;"],
        [
          ["sum"],
          "function sum(n) { let s = 0; for (let i = 0; i < n; i++) { const add = () => exports.step; s = s + add(); } return s; }",
          true,
        ],
        [[], "exports.sum = sum;"],
      ],
    };
    const main: Module = {
      name: "module_00000000000f",
      requires: { "./lib": lib.name },
      statements: [
        [["lib_1"], 'const lib_1 = require("./lib");'],
        [["h"], "function h(n) { return lib_1.sum(n) + lib_1.step; }", true],
      ],
    };
    const modules = [lib, main];
    const { text, run } = await bindingForm(closureOf(modules, "h"), "h", "loops");
    expect(text).not.toMatch(/\bexports\b|\brequire\(/);
    const member = memberForm(modules, "h");
    for (const n of [0, 1, 4]) expect(run(n)).toEqual(member(n));
  });
});

/** R on a requirer of `lib` whose root `f` calls `use`. */
const refuses = (lib: readonly Statement[], use = "lib_1.k", mainExtra: Statement[] = []) => {
  const libModule: Module = { name: "module_0000000000a1", statements: lib };
  const main: Module = {
    name: "module_0000000000a2",
    requires: { "./lib": libModule.name },
    statements: [
      [["lib_1"], 'const lib_1 = require("./lib");'],
      ...mainExtra,
      [["f"], `function f(x) { return ${use}; }`, true],
    ],
  };
  return () => exportsAsBindings(closureOf([libModule, main], "f"));
};

describe("exports as bindings: each condition refuses, with its reason", () => {
  const refusal = (f: () => unknown, reason: RegExp) => {
    let caught: unknown;
    try {
      f();
    } catch (e) {
      caught = e;
    }
    expect(caught, "R refuses").toBeInstanceOf(ExportsBindingsRefusal);
    expect((caught as ExportsBindingsRefusal).reason).toMatch(reason);
  };

  it("passes the module object", () =>
    refusal(
      refuses([
        [[], "exports.k = 1;"],
        [[], "console.log(exports);"],
      ]),
      /uses it in/,
    ));
  it("reads it whole", () =>
    refusal(
      refuses([
        [[], "exports.k = 1;"],
        [["e"], "const e = exports;"],
      ]),
      /uses it in/,
    ));
  it("enumerates it", () =>
    refusal(
      refuses([
        [[], "exports.k = 1;"],
        [[], "Object.keys(exports);"],
      ]),
      /uses it in/,
    ));
  it("reads a key that is not a constant", () =>
    refusal(
      refuses([
        [[], 'const n = "k";'],
        [[], "exports[n] = 1;"],
      ]),
      /uses it in/,
    ));
  it("reads `module`", () => refusal(refuses([[[], "module.exports.k = 1;"]]), /reads `module`/));
  it("reads its top level's `this`", () =>
    refusal(refuses([[[], "this.k = 1;"]]), /top level's `this`/));
  it("assigns `exports`", () =>
    refusal(refuses([[[], "exports = { k: 1 };"]]), /assigns `exports`/));
  it("calls as a method a function that reads `this`", () =>
    refusal(
      refuses([[[], "exports.k = function () { return this; };"]], "lib_1.k()"),
      /as a method/,
    ));
  it("passes the requirer's binding", () =>
    refusal(refuses([[[], "exports.k = 1;"]], "String(lib_1)"), /uses it in .*String\(lib_1\)/));
  it("binds the required object other than as `const x = require(..)`", () => {
    const lib: Module = { name: "module_0000000000a3", statements: [[[], "exports.k = 1;"]] };
    const main: Module = {
      name: "module_0000000000a4",
      requires: { "./lib": lib.name },
      statements: [
        [["lib_1"], 'let lib_1 = require("./lib");'],
        [[], "lib_1 = { k: 2 };"],
        [["f"], "function f() { return lib_1.k; }", true],
      ],
    };
    refusal(() => exportsAsBindings(closureOf([lib, main], "f")), /lib_1/);
  });
  it("reads `__esModule`", () =>
    refusal(
      refuses(
        [
          [[], HEADER],
          [[], "exports.k = 1;"],
        ],
        "lib_1.__esModule",
      ),
      /__esModule/,
    ));
  it("a function reads itself through its key in the statement that makes it", () =>
    refusal(
      refuses(
        [
          [[], "exports.g = void 0;"],
          [["g"], "const g = (n) => (n > 0 ? exports.g(n - 1) + 1 : 0);"],
          [[], "exports.g = g;"],
        ],
        "lib_1.g(x)",
      ),
      /binds key g/,
    ));
  it("is in a requires cycle", () => {
    const a: Module = {
      name: "module_0000000000b1",
      requires: { "./b": "module_0000000000b2" },
      statements: [
        [["b_1"], 'const b_1 = require("./b");'],
        [[], "exports.k = 1;"],
      ],
    };
    const b: Module = {
      name: "module_0000000000b2",
      requires: { "./a": a.name },
      statements: [
        [["a_1"], 'const a_1 = require("./a");'],
        [["f"], "function f() { return a_1.k; }", true],
      ],
    };
    refusal(() => exportsAsBindings(closureOf([a, b], "f")), /cycle/);
  });
  it("binds a key to a name the closure has, written other than from that name", () =>
    refusal(refuses([[[], "exports.Math = 1;"]], "lib_1.Math + Math.abs(x)"), /binds key Math/));
  it("keeps the closure wrapped where R refuses", () => {
    const lib: Module = {
      name: "module_0000000000c1",
      statements: [
        [[], "exports.k = 2;"],
        [[], "console.log(Object.keys(exports).length);"],
      ],
    };
    const main: Module = {
      name: "module_0000000000c2",
      requires: { "./lib": lib.name },
      statements: [
        [["lib_1"], 'const lib_1 = require("./lib");'],
        [["f"], "function f(x) { return lib_1.k * x; }", true],
      ],
    };
    const text = String(emitClosure(closureOf([lib, main], "f"), "ts")[0]?.contents);
    expect(text).toMatch(/\bexports\b/);
  });
});
