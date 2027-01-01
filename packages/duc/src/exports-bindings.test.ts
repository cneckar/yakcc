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
import { TYPESCRIPT_HELPERS } from "./typescript-helpers.js";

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
    const module = { exports };
    const value = new Function("exports", "require", "module", body).call(
      exports,
      exports,
      require,
      module,
    );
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

  it("a function reads itself through its key, inside the function (TypeScript's recursion)", async () => {
    // magic-bytes' tree.js (#1667 12-29): `createComplexNode` calls `exports.createComplexNode`,
    // `merge` calls `exports.merge` and `exports.createNode`, after TypeScript's `void 0` header.
    const tree: Module = {
      name: "module_00000000001c",
      statements: [
        [[], HEADER],
        [[], "exports.deep = exports.make = exports.count = void 0;"],
        [["make"], "const make = (n) => ({ n, kids: [] });"],
        [[], "exports.make = make;"],
        [["count"], "const count = (n) => (n > 0 ? exports.count(n - 1) + 1 : 0);"],
        [[], "exports.count = count;"],
        [
          ["deep"],
          "const deep = (n) => { const node = exports.make(n); if (n > 0) node.kids.push(exports.deep(n - 1)); return node; };",
        ],
        [[], "exports.deep = deep;"],
      ],
    };
    const main: Module = {
      name: "module_00000000001d",
      requires: { "./tree": tree.name },
      statements: [
        [["tree_1"], 'const tree_1 = require("./tree");'],
        [["f"], "function f(x) { return [tree_1.count(x), tree_1.deep(x)]; }", true],
      ],
    };
    const modules = [tree, main];
    const { text, run } = await bindingForm(closureOf(modules, "f"), "f", "self-through-key");
    expect(text).not.toMatch(/\bexports\b|\brequire\(|module_0/);
    const member = memberForm(modules, "f");
    for (const x of [0, 1, 4]) expect(run(x)).toEqual(member(x));
    expect(run(2)).toEqual([2, { n: 2, kids: [{ n: 1, kids: [{ n: 0, kids: [] }] }] }]);
  });

  it("`module.exports = v` in a module nothing requires: the write goes, `v` is still made", async () => {
    // esbuild's CommonJS output: `module.exports = __toCommonJS(index_exports)`.
    const bundle: Module = {
      name: "module_00000000001a",
      statements: [
        [["made"], "var made = 0;"],
        [["__toCommonJS"], "const __toCommonJS = (mod) => { made = made + 1; return mod; };"],
        [["index_exports"], "var index_exports = {};"],
        [[], "module.exports = __toCommonJS(index_exports);"],
        [["patch"], "function patch(x) { return [x + 1, made]; }", true],
      ],
    };
    const closure = closureOf([bundle], "patch");
    const { text, run } = await bindingForm(closure, "patch", "replaces");
    expect(text).not.toMatch(/\bmodule\b|\bexports\b|module_0/);
    const member = memberForm([bundle], "patch");
    for (const x of [0, 4]) expect(run(x)).toEqual(member(x));
    expect(run(0)).toEqual([1, 1]);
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

describe("exports as bindings: rolldown's module form (#2348, the pack's wrappers)", () => {
  // rolldown and tsdown write a CommonJS module's exports as a `Symbol.toStringTag` header and a
  // getter per name: `Object.defineProperty(exports, "k", { enumerable: true, get: function () {
  // return k; } })`. A read of the key runs the getter, which reads the name as it then is.
  const roll: Module = {
    name: "module_00000000003a",
    statements: [
      [[], 'Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });'],
      [["counter"], "let counter;"],
      [[], "counter = 41;"],
      [["bump"], "function bump(n) { return counter + n; }", true],
      [
        [],
        'Object.defineProperty(exports, "bump", { enumerable: true, get: function () { return bump; } });',
      ],
      [
        [],
        'Object.defineProperty(exports, "counter", { enumerable: true, get: function () { return counter; } });',
      ],
    ],
  };
  const main: Module = {
    name: "module_00000000003b",
    requires: { "./roll": roll.name },
    statements: [
      [["roll_1"], 'const roll_1 = require("./roll");'],
      [["f"], "function f(x) { return [roll_1.counter, roll_1.bump(x)]; }", true],
    ],
  };

  it("the header goes and each key reads its name, given once as the module runs", async () => {
    const modules = [roll, main];
    const { text, run } = await bindingForm(closureOf(modules, "f"), "f", "rolldown");
    expect(text).not.toMatch(/\bexports\b|\brequire\(|toStringTag|module_0/);
    const member = memberForm(modules, "f");
    for (const x of [0, 1]) expect(run(x)).toEqual(member(x));
  });

  it("a function only an unread key held goes, with what only it read (withoutUnread)", async () => {
    const lib: Module = {
      name: "module_00000000003c",
      statements: [
        [[], 'Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });'],
        [["PATTERN"], "const PATTERN = /^[a-z]+$/;"],
        [["unused"], "function unused(s) { return PATTERN.test(s); }", true],
        [["used"], "function used(n) { return n + 1; }", true],
        [
          [],
          'Object.defineProperty(exports, "unused", { enumerable: true, get: function () { return unused; } });',
        ],
        [
          [],
          'Object.defineProperty(exports, "used", { enumerable: true, get: function () { return used; } });',
        ],
      ],
    };
    const user: Module = {
      name: "module_00000000003d",
      requires: { "./lib": lib.name },
      statements: [
        [["lib_1"], 'const lib_1 = require("./lib");'],
        [["g"], "function g(x) { return lib_1.used(x); }", true],
      ],
    };
    const { text, run } = await bindingForm(closureOf([lib, user], "g"), "g", "unread");
    expect(text).not.toMatch(/\bunused\b|PATTERN/);
    expect(text).toContain("function used(");
    expect(run(4)).toBe(5);
  });

  it("an unread value made by a constructor that runs nothing, or chosen by typeof, goes (withoutUnread)", async () => {
    const lib: Module = {
      name: "module_00000000003e",
      statements: [
        [[], 'Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });'],
        [["encoder"], "const encoder = new TextEncoder();"],
        [["table"], "const table = new Uint32Array(256);"],
        [
          ["decode"],
          'const decode = "undefined" !== typeof atob ? function (s) { return atob(s); } : function (s) { return s; };',
        ],
        [["pairs"], "const pairs = new Map([[1, 2]]);"],
        [["used"], "function used(n) { return n + 1; }", true],
        [
          [],
          'Object.defineProperty(exports, "used", { enumerable: true, get: function () { return used; } });',
        ],
      ],
    };
    const user: Module = {
      name: "module_00000000003f",
      requires: { "./lib": lib.name },
      statements: [
        [["lib_1"], 'const lib_1 = require("./lib");'],
        [["g"], "function g(x) { return lib_1.used(x); }", true],
      ],
    };
    const { text, run } = await bindingForm(closureOf([lib, user], "g"), "g", "made");
    expect(text).not.toMatch(/\bencoder\b|\btable\b|\bdecode\b/);
    // A Map given a value iterates it, which could run code: it stays.
    expect(text).toContain("new Map(");
    expect(run(4)).toBe(5);
  });

  it("an unread value made by spreads and methods of known arrays and Maps goes; one that could run code stays (withoutUnread, #1667)", async () => {
    const lib: Module = {
      name: "module_000000000040",
      statements: [
        [[], 'Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });'],
        [["FREQUENT"], 'const FREQUENT = ["a.com", "b.com"];'],
        [["BY_DOMAIN"], 'const BY_DOMAIN = new Map([["a.com", 1], ["c.com", 2]]);'],
        // email-validator's: nothing reads these, and making them runs no code of the program.
        [["DOMAINS"], "const DOMAINS = [...BY_DOMAIN.keys()];"],
        [
          ["COMMON"],
          "const COMMON = [...FREQUENT, ...DOMAINS.filter((d) => { return !FREQUENT.includes(d); })];",
        ],
        // semver-ts's.
        [["MAX"], "const MAX = Number.MAX_SAFE_INTEGER || 9007199254740991;"],
        // A callback that writes, and a spread of a value of no known kind: both stay.
        [["seen"], "const seen = [];"],
        [["marked"], "const marked = FREQUENT.filter((d) => { seen.push(d); return true; });"],
        [["list"], "function list() { return [1]; }", true],
        [["spreadCall"], "const spreadCall = [...list()];"],
        [["used"], "function used(n) { return n + 1 + BY_DOMAIN.size + seen.length; }", true],
        [
          [],
          'Object.defineProperty(exports, "used", { enumerable: true, get: function () { return used; } });',
        ],
      ],
    };
    const user: Module = {
      name: "module_000000000041",
      requires: { "./lib": lib.name },
      statements: [
        [["lib_1"], 'const lib_1 = require("./lib");'],
        [["g"], "function g(x) { return lib_1.used(x); }", true],
      ],
    };
    const { text } = await bindingForm(closureOf([lib, user], "g"), "g", "spreads");
    expect(text).not.toMatch(/\bCOMMON\b|\bDOMAINS\b|\bMAX\b/);
    expect(text).toMatch(/\bmarked\b/);
    expect(text).toMatch(/\bspreadCall\b/);
  });

  it("a name a function assigns again refuses: the getter would read it as it then is", () => {
    const later: Module = {
      ...roll,
      statements: [
        ...roll.statements.slice(0, 3),
        [["reset"], "function reset() { counter = 0; }", true],
        ...roll.statements.slice(3),
      ],
    };
    let caught: unknown;
    try {
      exportsAsBindings(closureOf([later, main], "f"));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ExportsBindingsRefusal);
    expect((caught as ExportsBindingsRefusal).reason).toMatch(/binds key counter/);
  });

  it("a key a getter exports and a statement writes too refuses", () => {
    const both: Module = {
      ...roll,
      statements: [...roll.statements, [[], "exports.counter = 5;"]],
    };
    let caught: unknown;
    try {
      exportsAsBindings(closureOf([both, main], "f"));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ExportsBindingsRefusal);
    expect((caught as ExportsBindingsRefusal).reason).toMatch(/binds key counter/);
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
  it("replaces `module.exports` in a module another requires", () => {
    const lib: Module = {
      name: "module_00000000001b",
      statements: [
        [["g"], "function g(x) { return x * 3; }", true],
        [[], "module.exports = { g };"],
      ],
    };
    const main: Module = {
      name: "module_00000000001c",
      requires: { "./lib": lib.name },
      statements: [
        [["lib_1"], 'const lib_1 = require("./lib");'],
        [["f"], "function f(x) { return lib_1.g(x); }", true],
      ],
    };
    refusal(
      () => exportsAsBindings(closureOf([lib, main], "f")),
      /replaces `module.exports`, which module_00000000001c requires/,
    );
  });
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
  it("a function reads itself through its key as the statement that makes it runs", () =>
    refusal(
      refuses(
        [
          [[], "exports.g = void 0;"],
          [["g"], 'const g = typeof exports.g === "function" ? exports.g : (n) => n + 1;'],
          [[], "exports.g = g;"],
        ],
        "(0, lib_1.g)(x)",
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

/** TypeScript's helper statement, as it emits it: one of TYPESCRIPT_HELPERS, by name and length. */
const helper = (name: string, length?: number): Statement => {
  const h = TYPESCRIPT_HELPERS.find(
    (x) => x.name === name && (length === undefined || x.text.length === length),
  );
  if (h === undefined) throw new Error(`no helper ${name} ${length ?? ""}`);
  return [[name], h.text];
};

/** A module TypeScript emits with `export default`, its header first. */
const DEFAULT_LIB: Module = {
  name: "module_0000000000d1",
  statements: [
    [[], '"use strict";'],
    [[], HEADER],
    [["twice"], "function twice(x) { return [x, x]; }", true],
    [[], "exports.default = twice;"],
  ],
};

/** A requirer binding `lib` through TypeScript's `__importDefault`. */
const viaDefault = (lib: Module, use = "(0, lib_1.default)(x)", extra: Statement[] = []) => ({
  name: "module_0000000000d2",
  requires: { "./lib": lib.name },
  statements: [
    [[], '"use strict";'],
    helper("__importDefault"),
    [[], HEADER],
    ...extra,
    [["lib_1"], 'const lib_1 = __importDefault(require("./lib"));'],
    [["f"], `function f(x) { return ${use}; }`, true],
  ] as Statement[],
});

describe("exports as bindings: TypeScript's module helpers (the steward's ruling of 15:40 UTC 12-23)", () => {
  it("are recognised by the graph identity of each known emit", () => {
    for (const h of TYPESCRIPT_HELPERS)
      expect(() =>
        exportsAsBindings(
          closureOf(
            [
              {
                name: "module_0000000000e0",
                statements: [
                  [[], HEADER],
                  [[h.name], h.text],
                  [["f"], "function f(x) { return x; }", true],
                ],
              },
            ],
            "f",
          ),
        ),
      ).not.toThrow();
  });

  it("`__importDefault(require(..))` of a module with the header: the module's object", async () => {
    const modules = [DEFAULT_LIB, viaDefault(DEFAULT_LIB)];
    const { text, run } = await bindingForm(closureOf(modules, "f"), "f", "import-default");
    expect(text).not.toMatch(/\bexports\b|\brequire\(|__importDefault|\bthis\b|__yk_load_/);
    const member = memberForm(modules, "f");
    for (const x of [0, "a", null]) expect(run(x)).toEqual(member(x));
  });

  it("Babel's `_interopRequireDefault(require(..))` of a module with the header (deep-object-diff)", async () => {
    // deep-object-diff's cjs/detailed.js (#1667 12-29): Babel's header, `exports.default = void 0`,
    // and its interop helper, a function declaration read above it.
    const utils: Module = {
      name: "module_0000000000d4",
      statements: [
        [[], '"use strict";'],
        [[], 'Object.defineProperty(exports, "__esModule", {\n  value: true\n});'],
        [[], "exports.isNumber = void 0;"],
        [["isNumber"], "const isNumber = (o) => typeof o === 'number';"],
        [[], "exports.isNumber = isNumber;"],
      ],
    };
    const added: Module = {
      name: "module_0000000000d5",
      requires: { "./utils.js": utils.name },
      statements: [
        [[], '"use strict";'],
        [[], 'Object.defineProperty(exports, "__esModule", {\n  value: true\n});'],
        [[], "exports.default = void 0;"],
        [["_utils"], 'var _utils = require("./utils.js");'],
        // It calls itself inside a function it makes, as deep-object-diff's does in its `reduce`.
        [
          ["addedDiff"],
          "const addedDiff = (l, r) => { if (!(0, _utils.isNumber)(r)) return 0; return [r].reduce((a, x) => { if ((0, _utils.isNumber)(x) && x > l) { const d = addedDiff(l, x - 1); return d + 1; } return a; }, 0); };",
        ],
        [["_default"], "var _default = addedDiff;"],
        [[], "exports.default = _default;"],
      ],
    };
    const detailed: Module = {
      name: "module_0000000000d6",
      requires: { "./added.js": added.name },
      statements: [
        [[], '"use strict";'],
        [[], 'Object.defineProperty(exports, "__esModule", {\n  value: true\n});'],
        [[], "exports.default = void 0;"],
        [["_added"], 'var _added = _interopRequireDefault(require("./added.js"));'],
        [
          ["_interopRequireDefault"],
          "function _interopRequireDefault(obj) { return obj && obj.__esModule ? obj : { default: obj }; }",
          true,
        ],
        [["f"], "function f(x) { return { added: (0, _added.default)(x, x + 2) }; }", true],
        [["_default"], "var _default = f;"],
        [[], "exports.default = _default;"],
      ],
    };
    const modules = [utils, added, detailed];
    const { text, run } = await bindingForm(closureOf(modules, "f"), "f", "babel-interop");
    expect(text).not.toMatch(/\bexports\b|\brequire\(|_interopRequireDefault|__esModule|module_0/);
    const member = memberForm(modules, "f");
    for (const x of [0, 3, -1]) expect(run(x)).toEqual(member(x));
    expect(run(1)).toEqual({ added: 2 });
    // Another body under Babel's name is not its helper: R still refuses the call.
    const other = {
      ...detailed,
      statements: detailed.statements.map(
        (st): Statement =>
          st[0][0] === "_interopRequireDefault"
            ? [st[0], "function _interopRequireDefault(obj) { return { default: obj }; }", true]
            : st,
      ),
    };
    expect(() => exportsAsBindings(closureOf([utils, added, other], "f"))).toThrow(
      ExportsBindingsRefusal,
    );
  });

  it("two modules each binding a function that reads itself: their carriers apart in the flat file (deep-object-diff, #1667)", async () => {
    // added.js and deleted.js each make a carrier (`let __yakccDeclared0; { … }`) for a function
    // that calls itself inside one it makes; flat, both are in the file's one scope.
    const counter = (name: string, mod: string, step: number): Module => ({
      name: mod,
      statements: [
        [[], HEADER],
        [
          [name],
          `const ${name} = (n) => [n].reduce((a, x) => (x > 0 ? ${name}(x - 1) + ${step} : a), 0);`,
        ],
        [[], `exports.${name} = ${name};`],
      ],
    });
    const up = counter("up", "module_0000000000d9", 1);
    const down = counter("down", "module_0000000000da", -1);
    const main: Module = {
      name: "module_0000000000db",
      requires: { "./up.js": up.name, "./down.js": down.name },
      statements: [
        [[], HEADER],
        [["u"], 'var u = require("./up.js");'],
        [["d"], 'var d = require("./down.js");'],
        [["f"], "function f(x) { return [(0, u.up)(x), (0, d.down)(x)]; }", true],
        [[], "exports.f = f;"],
      ],
    };
    const modules = [up, down, main];
    const { text, run } = await bindingForm(closureOf(modules, "f"), "f", "carriers-apart");
    const lets = text.match(/^let (__yakccDeclared\d+);$/gm) ?? [];
    expect(new Set(lets).size).toBe(lets.length);
    const member = memberForm(modules, "f");
    for (const x of [0, 3]) expect(run(x)).toEqual(member(x));
    expect(run(3)).toEqual([3, -3]);
  });

  it("a module's binding named as a standard global is renamed; the real global stays the global (deep-object-diff, #1667)", async () => {
    // deep-object-diff's utils.js exports its own `hasOwnProperty`. Bound flat under that name, a
    // function read alone would read the ambient global, so R renames the module's binding.
    const utils: Module = {
      name: "module_0000000000d7",
      statements: [
        [[], HEADER],
        [["hasOwnProperty"], "const hasOwnProperty = (o, k) => 'mine:' + k;"],
        [[], "exports.hasOwnProperty = hasOwnProperty;"],
        [["isObject"], "const isObject = (o) => o != null && typeof o === 'object';"],
        [[], "exports.isObject = isObject;"],
      ],
    };
    const main: Module = {
      name: "module_0000000000d8",
      requires: { "./utils.js": utils.name },
      statements: [
        [[], HEADER],
        [["_utils"], 'var _utils = require("./utils.js");'],
        [
          ["f"],
          "function f(x) { return [(0, _utils.hasOwnProperty)(x, 'k'), hasOwnProperty.call({ k: 1 }, 'k'), (0, _utils.isObject)(x)]; }",
          true,
        ],
        [[], "exports.f = f;"],
      ],
    };
    const modules = [utils, main];
    const { text, run } = await bindingForm(closureOf(modules, "f"), "f", "ambient-rename");
    expect(text).toMatch(/\bhasOwnProperty_1\b/);
    expect(text).toMatch(/\bhasOwnProperty\.call\(/);
    expect(text).not.toMatch(/\bexports\b|\brequire\(|module_0/);
    const member = memberForm(modules, "f");
    for (const x of [{}, 3, null]) expect(run(x)).toEqual(member(x));
    expect(run({})).toEqual(["mine:k", true, true]);
  });

  it("a class its module exports as default, extended by its requirer", async () => {
    const lib: Module = {
      name: "module_0000000000d3",
      statements: [
        [[], HEADER],
        [
          ["Base"],
          "class Base { size(s) { return this.parts(s).length; } parts(s) { return s.split(''); } }",
        ],
        [[], "exports.default = Base;"],
      ],
    };
    const main = viaDefault(lib, "new Words().size(x)", [
      [["Words"], "class Words extends lib_1.default { parts(s) { return s.split(' '); } }"],
    ]);
    // The class is declared after the binding it extends.
    const statements = [...main.statements];
    const words = statements.splice(3, 1)[0] as Statement;
    statements.splice(4, 0, words);
    const modules = [lib, { ...main, statements }];
    const { text, run } = await bindingForm(closureOf(modules, "f"), "f", "import-class");
    expect(text).not.toMatch(/\bexports\b|\brequire\(|__importDefault/);
    const member = memberForm(modules, "f");
    for (const x of ["a b c", "one", ""]) expect(run(x)).toEqual(member(x));
  });

  it("`__importStar(require(..))`: the module's object, the helpers kept as statements (ruling item 4)", async () => {
    for (const [star, binding] of [
      [331, 476],
      [663, 476],
      [331, 308],
    ] as const) {
      const lib: Module = {
        name: "module_0000000000d4",
        statements: [
          [[], HEADER],
          [[], "exports.BITS = exports.GROUPS = void 0;"],
          [[], "exports.BITS = 128;"],
          [[], "exports.GROUPS = 8;"],
        ],
      };
      const main: Module = {
        name: "module_0000000000d5",
        requires: { "./constants": lib.name },
        statements: [
          helper("__createBinding", binding),
          helper("__setModuleDefault"),
          helper("__importStar", star),
          [[], HEADER],
          [["v6"], 'const v6 = __importStar(require("./constants"));'],
          [["f"], "function f(x) { return x * v6.BITS / v6.GROUPS; }", true],
        ],
      };
      const modules = [lib, main];
      const { text, run } = await bindingForm(
        closureOf(modules, "f"),
        "f",
        `import-star-${star}-${binding}`,
      );
      expect(text).not.toMatch(/\bexports\b|\brequire\(|\bthis\b/);
      expect(text).toMatch(/let __importStar;/);
      // The old form's function stays anonymous, as an operand of `||` is.
      if (star === 331) expect(text).toMatch(/\(0, function/);
      const member = memberForm(modules, "f");
      for (const x of [0, 1, 3]) expect(run(x)).toEqual(member(x));
    }
  });
});

describe("exports as bindings: each condition on TypeScript's helpers refuses, with its reason", () => {
  const refusal = (modules: readonly Module[], reason: RegExp) => {
    let caught: unknown;
    try {
      exportsAsBindings(closureOf(modules, "f"));
    } catch (e) {
      caught = e;
    }
    expect(caught, "R refuses").toBeInstanceOf(ExportsBindingsRefusal);
    expect((caught as ExportsBindingsRefusal).reason).toMatch(reason);
  };
  const lib = (statements: Statement[]): Module => ({ name: "module_0000000000f1", statements });

  it("a helper's text other than TypeScript's, reading `this`", () => {
    const main = viaDefault(DEFAULT_LIB);
    const statements = main.statements.map(
      (s): Statement =>
        s[0][0] === "__importDefault"
          ? [
              s[0],
              "var __importDefault = (this && this.__importDefault) || function (mod) { return mod; };",
            ]
          : s,
    );
    refusal([DEFAULT_LIB, { ...main, statements }], /top level's `this`/);
  });
  it("its module writes the helper's key", () =>
    refusal(
      [
        DEFAULT_LIB,
        viaDefault(DEFAULT_LIB, "(0, lib_1.default)(x)", [[[], "exports.__importDefault = 1;"]]),
      ],
      /writes __importDefault on its exports/,
    ));
  it("a required module without the header (the helper returns `{ default: mod }`)", () =>
    refusal(
      [
        lib([
          [["twice"], "function twice(x) { return [x, x]; }", true],
          [[], "exports.default = twice;"],
        ]),
        viaDefault(lib([])),
      ].map((m, i, all) => (i === 1 ? viaDefault(all[0] as Module) : m)),
      /does not set `__esModule` before its other statements/,
    ));
  it("a plain `module.exports = fn` required through the helper", () => {
    const plain = lib([
      [["twice"], "function twice(x) { return [x, x]; }", true],
      [[], "module.exports = twice;"],
    ]);
    refusal([plain, viaDefault(plain, "lib_1.default(x)")], /module/);
  });
  it("a required module whose header is not its first statement", () => {
    const late = lib([
      [[], "exports.k = 1;"],
      [[], HEADER],
      [[], "exports.default = 2;"],
    ]);
    refusal([late, viaDefault(late, "lib_1.default + x")], /does not set `__esModule` before/);
  });
  it("a required module that writes `__esModule` again", () => {
    const again = lib([
      [[], HEADER],
      [[], "exports.default = 2;"],
      [[], "exports.__esModule = false;"],
    ]);
    refusal([again, viaDefault(again, "lib_1.default + x")], /does not set `__esModule` before/);
  });
  it("a required module not in the closure (a built-in, a package not shaved)", () => {
    const main = viaDefault(DEFAULT_LIB);
    refusal([{ ...main, requires: { "./lib": "module_0000000000ff" } }], /outside/);
  });
  it("a helper read other than as `helper(require(..))`", () =>
    refusal(
      [DEFAULT_LIB, viaDefault(DEFAULT_LIB, "__importDefault(x).default")],
      /reads __importDefault other than as __importDefault\(require\(\.\.\)\)/,
    ));
  it("the root is the helper itself", () => {
    const main = viaDefault(DEFAULT_LIB);
    let caught: unknown;
    try {
      exportsAsBindings(closureOf([DEFAULT_LIB, main], "__importDefault"));
    } catch (e) {
      caught = e;
    }
    expect(caught, "R refuses").toBeInstanceOf(ExportsBindingsRefusal);
    expect((caught as ExportsBindingsRefusal).reason).toMatch(/binds __importDefault as a root/);
  });
  it("a requirer writes through its binding to the helper's module", () => {
    const middle: Module = { ...viaDefault(DEFAULT_LIB), name: "module_0000000000f2" };
    const top: Module = {
      name: "module_0000000000f3",
      requires: { "./middle": middle.name },
      statements: [
        [["m_1"], 'const m_1 = require("./middle");'],
        [[], "m_1.__importDefault = null;"],
        [["f"], "function f(x) { return m_1.f(x); }", true],
      ],
    };
    const mid = {
      ...middle,
      statements: [
        ...middle.statements.slice(0, -1),
        [["f"], "function f(x) { return (0, lib_1.default)(x); }", true] as Statement,
        [[], "exports.f = f;"] as Statement,
      ],
    };
    refusal([DEFAULT_LIB, mid, top], /writes m_1, a module's object/);
  });
});
