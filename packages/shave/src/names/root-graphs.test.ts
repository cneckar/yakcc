// SPDX-License-Identifier: Apache-2.0
// A root's own graph (#1657, DEC-SHAVE-ROOT-GRAPHS-001): a named definition lifted whole, under its
// own contract, its calls to the package's other named definitions linked to their contracts.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { graphRoot } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import {
  type NamedSource,
  fileFunctionImplementations,
  moduleImplementations,
  rootImplementations,
} from "./root-graphs.js";
import { namePackage } from "./root-names.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, "..", "__fixtures__", "module-graph");

function filesOf(pkg: string): string[] {
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(c?m?js|ts)$/.test(e) && !e.endsWith(".d.ts")) files.push(p);
    }
  };
  walk(join(FIXTURES, pkg));
  return files.sort();
}

function named(pkg: string) {
  const root = join(FIXTURES, pkg);
  const files = filesOf(pkg);
  return namePackage(root, files, pkg).map((name) => ({
    name,
    source: readFileSync(join(root, name.file), "utf8").slice(name.offset, name.end),
  }));
}

describe("root graphs (#1657)", () => {
  it("lifts named definitions whole, each under its own contract, calls linked to callees' contracts", () => {
    const defs = named("csv-parse-6.2.1");
    const impls = rootImplementations(defs);
    if (process.env.YAKCC_ROOT_GRAPHS_REPORT === "1")
      console.log(
        `${defs.length} named, ${impls.length} lifted whole:`,
        impls.map((i) => `${i.id} links=${i.row.links.map((l) => l.symbol).join(",")}`),
      );
    // On csv-parse every named definition lifts whole (12 of 12), and calls across files link.
    expect(impls.length).toBe(defs.length);
    const parse = impls.find((i) => i.id === "lib/index.js#parse");
    expect(parse?.row.links.map((l) => l.symbol).sort()).toEqual([
      "CsvError",
      "Parser",
      "is_object",
    ]);
    const parser = impls.find((i) => i.id === "lib/index.js#Parser");
    expect(parse?.row.links.find((l) => l.symbol === "Parser")?.spec).toBe(parser?.row.specHash);
    const ids = new Set(impls.map((i) => i.id));
    for (const i of impls) {
      expect(graphRoot(i.row.graphIdentity, i.row.links, i.row.formatVersion)).toBe(
        i.row.graphRoot,
      );
      expect(i.row.specCanonicalBytes?.length ?? 0).toBeGreaterThan(0);
      // Every link targets the contract of another lifted-or-named definition, or its own only
      // for its own name, when it calls itself (#1796).
      for (const l of i.row.links)
        if (l.spec === i.row.specHash) expect(`#${l.symbol}`).toBe(i.id.slice(i.id.indexOf("#")));
    }
    expect(ids.size).toBe(impls.length);
  }, 300_000);

  it("is deterministic", () => {
    const defs = named("csv-parse-6.2.1");
    const a = rootImplementations(defs).map((i) => [i.id, i.row.graphRoot, i.row.specHash]);
    const b = rootImplementations(defs).map((i) => [i.id, i.row.graphRoot, i.row.specHash]);
    expect(b).toEqual(a);
  }, 300_000);

  it("stores each module whole with its record, and links a root's module-level names to its module (DEC-SHAVE-MODULE-ATOMS-001)", () => {
    const root = join(FIXTURES, "semver-7.8.0");
    const modules = moduleImplementations(
      "semver",
      filesOf("semver-7.8.0").map((path) => ({
        file: relative(root, path),
        path,
        source: readFileSync(path, "utf8"),
      })),
    );
    expect(modules.length).toBe(filesOf("semver-7.8.0").length);
    const re = modules.find((m) => m.file === "internal/re.js");
    expect(re?.declares).toEqual(expect.arrayContaining(["t", "safeRe", "createToken"]));
    const record = JSON.parse(re?.record.record ?? "{}") as {
      id: string;
      statements: { specHash: string; identity: string; kind: string; declares: string[] }[];
      requires: Record<string, string>;
    };
    expect(record.id).toBe("semver/internal/re.js");
    expect(record.requires).toEqual({
      "./constants": "semver/internal/constants.js",
      "./debug": "semver/internal/debug.js",
    });
    expect(record.statements).toEqual([
      {
        specHash: re?.row.specHash,
        identity: re?.row.graphIdentity,
        kind: "statement",
        declares: re?.declares,
      },
    ]);
    // SemVer reads `re` and `t`, which its own module binds from internal/re.js (as `safeRe: re`):
    // they link to classes/semver.js's atom, which binds them as the class reads them.
    const impls = rootImplementations(named("semver-7.8.0"), modules);
    const semverModule = modules.find((m) => m.file === "classes/semver.js");
    const semver = impls.find((i) => i.id === "classes/semver.js#SemVer");
    const links = new Map(semver?.row.links.map((l) => [l.symbol, l.spec]));
    for (const name of ["re", "t", "MAX_LENGTH", "debug"])
      expect(links.get(name), name).toBe(semverModule?.row.specHash);
    // A call of another root still links to that root, not to the module.
    const compare = impls.find((i) => i.id === "functions/compare.js#compare");
    expect(compare?.row.links.find((l) => l.symbol === "SemVer")?.spec).toBe(semver?.row.specHash);
  }, 300_000);
});

describe("a definition that calls itself links to its own contract (#1796)", () => {
  const FACT = `/** The factorial of a non-negative integer. */
export function fact(n: number): number {
  if (n <= 1) return 1;
  return n * fact(n - 1);
}
`;
  it("as a file's function stored whole", () => {
    const row = fileFunctionImplementations(FACT).get("fact");
    expect(row?.links).toEqual([
      expect.objectContaining({ reason: "free-identifier", symbol: "fact", spec: row?.specHash }),
    ]);
  });

  it("as a root of the catalog", () => {
    const [root] = rootImplementations([
      {
        name: {
          id: "fact.ts#fact",
          file: "fact.ts",
          name: "fact",
          callees: [],
        } as unknown as NamedSource["name"],
        source: FACT,
      },
    ]);
    expect(root?.row.links.map((l) => [l.symbol, l.spec])).toEqual([["fact", root?.row.specHash]]);
  });
});

describe("a require of another package names that package's module (#1832)", () => {
  it("as a shave of it names it: name@version and the file Node resolves", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-foreign-"));
    const dep = join(dir, "node_modules", "ms");
    mkdirSync(join(dep, "lib"), { recursive: true });
    writeFileSync(
      join(dep, "package.json"),
      JSON.stringify({ name: "ms", version: "2.1.3", main: "lib/index.js" }),
    );
    writeFileSync(
      join(dep, "lib", "index.js"),
      "module.exports = function ms(v) { return v * 1000; };\n",
    );
    const app = join(dir, "app");
    mkdirSync(app);
    const path = join(app, "main.js");
    const source =
      "const ms = require('ms'); const fs = require('fs'); const gone = require('not-installed');\nmodule.exports = function wait(s) { return ms(s) + (fs ? 0 : 1) + (gone ? 0 : 1); };\n";
    writeFileSync(path, source);
    const [mod] = moduleImplementations("app@1.0.0", [{ file: "main.js", path, source }], app);
    const record = JSON.parse(mod?.record.record ?? "{}") as { requires: Record<string, string> };
    // The built-in and the package that is not installed stay out: a hole, as before.
    expect(record.requires).toEqual({ ms: `ms@2.1.3/${join("lib", "index.js")}` });
  });
});

describe("an ESM module's imports and exports are in its record (#1882)", () => {
  it("lists every module it requests in source order, side-effect imports and re-exports among them", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-esm-requests-"));
    const files: Record<string, string> = {
      "s.js": "globalThis.ran = 1;\nexport {};\n",
      "d.js": "export const b = 1;\n",
      "e.js": "export const e = 2;\n",
      "o.js": "export const o = 3;\n",
      "c.js":
        'import "./s.js";\nimport { b } from "./d.js";\nexport * from "./e.js";\nexport { o } from "./o.js";\nimport "./s.js";\nexport const c = b;\n',
      "x.js": 'import "./missing.js";\nexport const x = 1;\n',
    };
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const mods = moduleImplementations(
      "pkg@1.0.0",
      Object.entries(files).map(([file, source]) => ({ file, path: join(dir, file), source })),
      dir,
    );
    const record = (file: string) =>
      JSON.parse(mods.find((x) => x.file === file)?.record.record ?? "{}") as Record<
        string,
        unknown
      >;
    // Each at its first request, as ECMAScript runs them.
    expect(record("c.js").requests).toEqual([
      "pkg@1.0.0/s.js",
      "pkg@1.0.0/d.js",
      "pkg@1.0.0/e.js",
      "pkg@1.0.0/o.js",
    ]);
    // One it cannot resolve: the order is not known whole, so none is given.
    expect(record("x.js").requests).toBeUndefined();
  });

  it("records `export default <expression>` and an anonymous default function as the default export (#2128)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-esm-"));
    const files = {
      "regex.js": "export default /^[0-9a-f]{8}$/i;\n",
      "anon.js": "export default function (x) { return x + 1; }\n",
      "named.js": "function validate(x) { return x > 0; }\nexport default validate;\n",
    };
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const sources = Object.entries(files).map(([file, source]) => ({
      file,
      path: join(dir, file),
      source,
    }));
    const mods = moduleImplementations("pkg@1.0.0", sources, dir);
    const record = (file: string) =>
      JSON.parse(mods.find((x) => x.file === file)?.record.record ?? "{}") as Record<
        string,
        unknown
      >;
    // The expression's value is the module's binding `default`, which its statement declares.
    expect(record("regex.js").exports).toEqual({ default: "default" });
    expect(record("regex.js").statements).toEqual([
      expect.objectContaining({ declares: ["default"] }),
    ]);
    expect(record("anon.js").exports).toEqual({ default: "default" });
    expect(record("anon.js").statements).toEqual([
      expect.objectContaining({ declares: ["default"] }),
    ]);
    expect(record("named.js").exports).toEqual({ default: "validate" });
  });

  it("names each import's module and exported name; a root's uses link to its own module", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-esm-"));
    const files = {
      "m.js":
        "export function a(x) { return x + 1; }\nexport const k = 2;\nexport { a as b };\nexport * from './n.js';\n",
      "n.js": "export const z = 3;\n",
      "main.js":
        "import { a as inc, k } from './m.js';\nimport * as M from './m.js';\nimport fs from 'fs';\nexport function f(x) { return inc(x) + k + M.k; }\n",
    };
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const sources = Object.entries(files).map(([file, source]) => ({
      file,
      path: join(dir, file),
      source,
    }));
    const mods = moduleImplementations("pkg@1.0.0", sources, dir);
    const record = (file: string) =>
      JSON.parse(mods.find((x) => x.file === file)?.record.record ?? "{}") as Record<
        string,
        unknown
      >;
    // A built-in is the host's module, `node:<name>` (#2128): emit reads it there.
    expect(record("main.js").imports).toEqual([
      { local: "inc", module: "pkg@1.0.0/m.js", name: "a" },
      { local: "k", module: "pkg@1.0.0/m.js", name: "k" },
      { local: "M", module: "pkg@1.0.0/m.js", name: "*" },
      { local: "fs", module: "node:fs", name: "default" },
    ]);
    expect(record("m.js").exports).toEqual({ a: "a", k: "k", b: "a" });
    expect(record("m.js").exportStar).toEqual(["pkg@1.0.0/n.js"]);
    // Every module it requests, in the order it runs them (#1882): the built-in is the platform's.
    expect(record("main.js").requests).toEqual(["pkg@1.0.0/m.js"]);
    expect(record("m.js").requests).toEqual(["pkg@1.0.0/n.js"]);
    // The root's uses of the imported names link to its own module's atom.
    const main = mods.find((x) => x.file === "main.js");
    const names = namePackage(
      dir,
      sources.map((x) => x.path),
      "pkg@1.0.0",
    );
    const roots = rootImplementations(
      names.map((name) => ({
        name,
        source: files[name.file as keyof typeof files].slice(name.offset, name.end),
      })),
      mods,
    );
    const f = roots.find((r) => r.id.endsWith("#f"));
    const links = new Map((f?.row.links ?? []).map((l) => [l.symbol, l.spec]));
    for (const n of ["inc", "k", "M"]) expect(links.get(n), n).toBe(main?.row.specHash);
  });
});

describe("an import of a package reads the build Node's import gives; a require, its require build (#2128)", () => {
  it("by the package's export conditions, in their order", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-dual-"));
    const dep = join(dir, "node_modules", "dual");
    mkdirSync(join(dep, "esm"), { recursive: true });
    mkdirSync(join(dep, "cjs"), { recursive: true });
    writeFileSync(
      join(dep, "package.json"),
      JSON.stringify({
        name: "dual",
        version: "1.0.0",
        main: "cjs/index.js",
        exports: { ".": { node: { import: "./esm/index.js", require: "./cjs/index.js" } } },
      }),
    );
    writeFileSync(join(dep, "esm", "index.js"), "export function f() { return 1; }\n");
    writeFileSync(join(dep, "cjs", "index.js"), "exports.f = function f() { return 1; };\n");
    const app = join(dir, "app");
    mkdirSync(app);
    const files = {
      "main.mjs": "import { f } from 'dual';\nexport function g() { return f() + 1; }\n",
      "req.js":
        "const d = require('dual');\nmodule.exports = function h() { return d.f() + 1; };\n",
    };
    for (const [file, source] of Object.entries(files)) writeFileSync(join(app, file), source);
    const mods = moduleImplementations(
      "app@1.0.0",
      Object.entries(files).map(([file, source]) => ({ file, path: join(app, file), source })),
      app,
    );
    const record = (file: string) =>
      JSON.parse(mods.find((x) => x.file === file)?.record.record ?? "{}") as {
        imports?: { local: string; module: string; name: string }[];
        requires?: Record<string, string>;
      };
    expect(record("main.mjs").imports).toEqual([
      { local: "f", module: `dual@1.0.0/${join("esm", "index.js")}`, name: "f" },
    ]);
    expect(record("req.js").requires).toEqual({ dual: `dual@1.0.0/${join("cjs", "index.js")}` });
  });
});

describe("an ES import of a Node built-in is in the record, as the host's module (#2128)", () => {
  it("default and named, `node:<name>`; not among the modules it requests", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-builtin-"));
    const source =
      "import crypto from 'crypto';\nimport { randomFillSync } from 'node:crypto';\nexport function rng(b) { return randomFillSync(b) && crypto; }\n";
    writeFileSync(join(dir, "rng.js"), source);
    const [mod] = moduleImplementations(
      "pkg@1.0.0",
      [{ file: "rng.js", path: join(dir, "rng.js"), source }],
      dir,
    );
    const record = JSON.parse(mod?.record.record ?? "{}") as Record<string, unknown>;
    expect(record.imports).toEqual([
      { local: "crypto", module: "node:crypto", name: "default" },
      { local: "randomFillSync", module: "node:crypto", name: "randomFillSync" },
    ]);
    expect(record.requests ?? []).toEqual([]);
  });
});

describe("a module that is its one function links what it imports where that comes from (#2128)", () => {
  it("not to itself: date-fns's ES build, one exported function per file", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-sole-"));
    const files: Record<string, string> = {
      "toDate.js": "export function toDate(x) { return x + 1; }\n",
      "normalize.js":
        'import { toDate } from "./toDate.js";\nexport function normalize(y) { return toDate(y) * 2; }\n',
    };
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const modules = moduleImplementations(
      "pkg@1.0.0",
      Object.entries(files).map(([file, source]) => ({ file, path: join(dir, file), source })),
      dir,
    );
    const of = (file: string) => modules.find((m) => m.file === file);
    const [root] = rootImplementations(
      [
        {
          name: {
            id: "normalize.js#normalize",
            file: "normalize.js",
            name: "normalize",
            callees: ["toDate"],
          } as unknown as NamedSource["name"],
          source: files["normalize.js"] as string,
        },
      ],
      modules,
    );
    const links = new Map(root?.row.links.map((l) => [l.symbol, l.spec]));
    expect(links.get("toDate")).toBe(of("toDate.js")?.row.specHash);
    expect(links.get("toDate")).not.toBe(root?.row.specHash);
  });
});

describe("a TypeScript package's import of ./x.js is its x.ts (#1871)", () => {
  it("as NodeNext writes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-ts-"));
    const files = {
      "m.ts": "export function a(x: number): number { return x + 1; }\nexport const k = 2;\n",
      "main.ts":
        "import { a, k } from './m.js';\nexport function f(x: number): number { return a(x) + k; }\n",
    };
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const mods = moduleImplementations(
      "pkg@1.0.0",
      Object.entries(files).map(([file, source]) => ({ file, path: join(dir, file), source })),
      dir,
    );
    const record = JSON.parse(mods.find((x) => x.file === "main.ts")?.record.record ?? "{}") as {
      imports?: { local: string; module: string }[];
    };
    expect(record.imports).toEqual([
      { local: "a", module: "pkg@1.0.0/m.ts", name: "a" },
      { local: "k", module: "pkg@1.0.0/m.ts", name: "k" },
    ]);
  });
});

describe("an import of a binding its module reassigns is left out (#1882)", () => {
  it("named or through the namespace: a live binding, which is not read yet", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-esm-live-"));
    const files = {
      "m.js":
        "export let k = 2;\nexport const c = 3;\nexport function bump() { k += 10; return k; }\n",
      "main.js":
        "import { k, c, bump } from './m.js';\nimport * as M from './m.js';\nexport function f() { return [k, c, bump(), M.k]; }\n",
    };
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const sources = Object.entries(files).map(([file, source]) => ({
      file,
      path: join(dir, file),
      source,
    }));
    const mods = moduleImplementations("pkg@1.0.0", sources, dir);
    const record = JSON.parse(mods.find((x) => x.file === "main.js")?.record.record ?? "{}") as {
      imports?: { local: string }[];
    };
    expect((record.imports ?? []).map((i) => i.local)).toEqual(["c", "bump"]);
  });

  it("an assignment to a function's own name of that spelling is not the module's (#2348)", () => {
    // A minifier reuses names: confbox's detect-indent exports its `c` and assigns a local `c`.
    const dir = mkdtempSync(join(tmpdir(), "yakcc-esm-shadow-"));
    const files = {
      "m.js": [
        "let w = 0;",
        "let x = 0;",
        "let y = 0;",
        "function r(s) { let c, l; for (const u of s) { c = u; l = c; } return l; }",
        "function p(c) { c = c + 1; return c; }",
        "function q() { const c = []; ({ y } = { y: 5 }); return c; }",
        "function c(s) { return r(s); }",
        "function bump() { w++; [x] = [1]; }",
        "export { c as detect, w, x, y, bump };",
      ].join("\n"),
      "main.js":
        "import { detect, w, x, y, bump } from './m.js';\nexport function f(s) { return [detect(s), w, x, y, bump()]; }\n",
    };
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const sources = Object.entries(files).map(([file, source]) => ({
      file,
      path: join(dir, file),
      source,
    }));
    const mods = moduleImplementations("pkg@1.0.0", sources, dir);
    const record = JSON.parse(mods.find((x) => x.file === "main.js")?.record.record ?? "{}") as {
      imports?: { local: string }[];
    };
    // `c` is assigned only as a local and a parameter: read. `w`, `x` and `y` (shorthand
    // destructuring) are the module's, assigned in a function: live, left out.
    expect((record.imports ?? []).map((i) => i.local)).toEqual(["detect", "bump"]);
  });
});

describe("a JSON file a module requires is a module (DEC-SHAVE-MODULE-ATOMS-001)", () => {
  it("semver's bin requires ../package.json: stored as CommonJS makes it, and the record resolves it", () => {
    const root = join(FIXTURES, "semver-7.8.0");
    const sources = filesOf("semver-7.8.0").map((path) => ({
      file: relative(root, path),
      path,
      source: readFileSync(path, "utf8"),
    }));
    const modules = moduleImplementations("semver", sources, root);
    const json = modules.find((m) => m.file === "package.json");
    expect(json?.declares).toEqual([]);
    const bin = modules.find((m) => m.file === join("bin", "semver.js"));
    const record = JSON.parse(bin?.record.record ?? "{}") as { requires: Record<string, string> };
    expect(record.requires["../package.json"]).toBe("semver/package.json");
    // Without the package's directory, no file outside the modules is read.
    expect(moduleImplementations("semver", sources).some((m) => m.file === "package.json")).toBe(
      false,
    );
  }, 300_000);

  it("a specifier with no extension that Node resolves to a JSON file is that file (#2128: babel-register's `../../package`)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-json-noext-"));
    try {
      const files: Record<string, string> = {
        "package.json": JSON.stringify({ name: "reg", version: "6.26.0" }),
        "lib/node.js":
          'var pkg = require("../package");\nexports.version = function version() { return pkg.version; };\n',
      };
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(join(dir, f, ".."), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      const sources = [
        {
          file: "lib/node.js",
          path: join(dir, "lib/node.js"),
          source: files["lib/node.js"] as string,
        },
      ];
      const modules = moduleImplementations("reg@6.26.0", sources, dir);
      expect(modules.some((m) => m.file === "package.json")).toBe(true);
      const node = modules.find((m) => m.file === join("lib", "node.js"));
      const record = JSON.parse(node?.record.record ?? "{}") as {
        requires: Record<string, string>;
      };
      expect(record.requires["../package"]).toBe("reg@6.26.0/package.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});

describe("a file's functions stored whole (#1652, DEC-SHAVE-FILE-FUNCTIONS-001)", () => {
  const SOURCE = `/** The sum of the decimal digits of a non-negative integer. */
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
`;

  it("lifts each top-level function whole, its calls to the file's others linked", () => {
    const whole = fileFunctionImplementations(SOURCE);
    expect([...whole.keys()].sort()).toEqual(["digitSum3", "lastDigit"]);
    const digitSum3 = whole.get("digitSum3");
    expect(digitSum3?.links).toEqual([
      expect.objectContaining({ symbol: "lastDigit", spec: whole.get("lastDigit")?.specHash }),
    ]);
    expect(whole.get("lastDigit")?.links).toEqual([]);
  });

  it("links a name the caller gives to the contract it gives", () => {
    const spec = "e".repeat(64);
    const whole = fileFunctionImplementations(SOURCE, new Map([["lastDigit", spec]]));
    expect(whole.get("digitSum3")?.links.map((l) => [l.symbol, l.spec])).toEqual([
      ["lastDigit", spec],
    ]);
  });

  it("a fallback link fills only what neither the caller nor the file's functions give (#1882)", () => {
    const moduleSpec = "f".repeat(64);
    const source = `${SOURCE}\nfunction wrap(n: number): unknown { return [new Digits(n), lastDigit(n)]; }\n`;
    const whole = fileFunctionImplementations(
      source,
      new Map(),
      new Map([
        ["Digits", moduleSpec],
        ["lastDigit", moduleSpec],
      ]),
    );
    const links = new Map(whole.get("wrap")?.links.map((l) => [l.symbol, l.spec]));
    // A class no atom declares links to its module; a function of the file stays linked to itself.
    expect(links.get("Digits")).toBe(moduleSpec);
    expect(links.get("lastDigit")).toBe(whole.get("lastDigit")?.specHash);
  });
});

describe("a `var` in a block or a loop's header, read by another statement (#2128: babel-traverse)", () => {
  it("keeps the module whole; one only its own statement reads still splits", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-nested-var-"));
    try {
      const files: Record<string, string> = {
        "loop.js": [
          "var _loop = function _loop() { return _isArray ? _i : -1; };",
          "for (var _it = [1], _isArray = Array.isArray(_it), _i = 0; _i < 1; _i++) { _loop(); }",
          "module.exports = _loop;",
          "",
        ].join("\n"),
        "local.js": [
          "var total = 0;",
          "for (var i = 0; i < 3; i++) { total += i; }",
          "module.exports = function sum() { return total; };",
          "",
        ].join("\n"),
        "fnvar.js": [
          "var util = (function () { if (true) { var types = 1; } return types; })();",
          "var arrow = () => { for (var key = 0; key < 1; key++) {} return key; };",
          "var types = 2;",
          "module.exports = function key() { return util + types + arrow(); };",
          "",
        ].join("\n"),
      };
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
      const sources = Object.entries(files).map(([file, source]) => ({
        file,
        path: join(dir, file),
        source,
      }));
      const mods = moduleImplementations("nv@1.0.0", sources, dir, { split: true });
      const recordOf = (file: string) =>
        JSON.parse(mods.find((x) => x.file === file)?.record.record ?? "{}") as {
          statements: { kind: string; declares: string[] }[];
        };
      // Stored whole: one statement of the module, declaring its names.
      expect(recordOf("loop.js").statements).toHaveLength(1);
      expect(mods.find((x) => x.file === "loop.js")?.parts).toBeUndefined();
      // `i` is read by its own loop only: the module still splits.
      expect(mods.find((x) => x.file === "local.js")?.parts?.length).toBeGreaterThan(1);
      // A `var` inside a function expression or an arrow is that function's, though another
      // statement reads the same name: the module still splits (lodash's `var nodeUtil =
      // (function () { … var types … }())` beside other statements naming `types`).
      expect(mods.find((x) => x.file === "fnvar.js")?.parts?.length).toBeGreaterThan(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});

describe("a module split into its statements (#1958)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-split-"));
  const files: Record<string, string> = {
    "b.js": "exports.y = 1;\n",
    "m.js": [
      'var a = require("./b.js"), K = 5;',
      "function f(x) { return x + K; }",
      "function g() { return a.y; }",
      "var table = { k: 1, m() { return 2; } };",
      "table[K] = table.k = true;",
      "a.z = 1;",
      "module.exports = { f, g };",
      "",
    ].join("\n"),
    "e.js": 'import { y } from "./b.js";\nexport const z = y + 1;\nexport const w = 2;\n',
    // Babel's CommonJS output, its trailer included.
    "t.js": [
      '"use strict";',
      'Object.defineProperty(exports, "__esModule", { value: true });',
      "exports.default = isPos;",
      'var _b = _interop(require("./b.js"));',
      "function _interop(e) { return e && e.__esModule ? e : { default: e }; }",
      "function isPos(x) { return x > 0; }",
      "module.exports = exports.default;",
      "module.exports.default = exports.default;",
      "",
    ].join("\n"),
    "u.js": [
      'Object.defineProperty(exports, "x", { get: function () { return 1; } });',
      "module.exports = exports.x;",
      "",
    ].join("\n"),
    "v.js": [
      "module.exports = { get d() { return 1; } };",
      "module.exports.e = module.exports.d;",
      "",
    ].join("\n"),
  };
  for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
  const sources = Object.entries(files).map(([file, source]) => ({
    file,
    path: join(dir, file),
    source,
  }));
  type Statement = {
    specHash: string;
    kind: string;
    declares: string[];
    reads?: string[];
    effect?: string;
    runs?: string[];
    writes?: string[];
  };
  const recordOf = (mods: ReturnType<typeof moduleImplementations>, file: string) =>
    JSON.parse(mods.find((x) => x.file === file)?.record.record ?? "{}") as {
      statements: Statement[];
      requires: Record<string, string>;
    };

  it("lists each top-level statement, with what it declares, reads, and whether it has an effect", () => {
    const mods = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
    const m = mods.find((x) => x.file === "m.js");
    const { statements, requires } = recordOf(mods, "m.js");
    // `var a = …, K = 5` is two statements; a `require` is no effect but running its module; a
    // write to the module's own literal object, or to its exports, is kept with that object; a
    // write to an object another module gave is an effect.
    expect(
      statements.map((s) => [s.kind, s.declares, s.reads, s.effect, s.runs ?? [], s.writes ?? []]),
    ).toEqual([
      ["statement", ["a"], [], "none", ["./b.js"], []],
      ["statement", ["K"], [], "none", [], []],
      ["function", ["f"], ["K"], "none", [], []],
      ["function", ["g"], ["a"], "none", [], []],
      ["statement", ["table"], [], "none", [], []],
      ["statement", [], ["K", "table"], "none", [], ["table"]],
      ["statement", [], ["a"], "some", [], []],
      ["statement", [], ["f", "g"], "none", [], ["module.exports"]],
    ]);
    expect(requires).toEqual({ "./b.js": "pkg@1.0.0/b.js" });
    // Each is an atom of its own, stored in place of the module's, and its names link to it.
    expect(m?.parts?.map((p) => p.specHash)).toEqual(statements.map((s) => s.specHash));
    expect(new Set(statements.map((s) => s.specHash)).size).toBe(8);
    expect(m?.declaredBy?.get("f")).toBe(statements[2]?.specHash);
  });

  it("records Babel's exports trailer as writes to the module's exports, while they can have no accessor", () => {
    const mods = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
    const effects = (file: string) =>
      recordOf(mods, file).statements.map((s) => [s.effect, s.writes ?? []]);
    const exportsWrite = ["none", ["module.exports"]];
    expect(effects("t.js")).toEqual([
      ["some", []], // "use strict", a directive: kept as it is
      exportsWrite,
      exportsWrite,
      // `_interop(require("./b.js"))`: Babel's helper only reads what it is given, and b's
      // exports have no accessor (#2128).
      ["none", []],
      ["none", []],
      ["none", []],
      exportsWrite,
      // `module.exports` is no longer known there; `exports` still is.
      exportsWrite,
    ]);
    // A getter defined on the exports is a write of that export, defined, not run (#2128); reading
    // the exports after it, or an object with one put in their place, runs code.
    expect(effects("u.js")).toEqual([exportsWrite, ["some", []]]);
    expect(effects("v.js")).toEqual([exportsWrite, ["some", []]]);
  });

  it("defining a named property of its exports is writing that export (#2128)", () => {
    const d = join(dir, "defs");
    mkdirSync(d, { recursive: true });
    const src: Record<string, string> = {
      "t.js": [
        '"use strict";',
        'Object.defineProperty(exports, "a", { enumerable: true, get: function () { return f; } });',
        'Object.defineProperty(module.exports, "b", { value: 2 });',
        "Object.defineProperty(exports, k, { value: 3 });",
        'Object.defineProperty(other, "c", { value: 4 });',
        "function f() { return 1; }",
        "var k = String(1), other = {};",
        "",
      ].join("\n"),
      // A module that binds `Object` itself: its `Object.defineProperty` is not the global's.
      "own.js": [
        "var Object = { defineProperty: function () { globalThis.x = 1; } };",
        'Object.defineProperty(exports, "a", { value: 1 });',
        "",
      ].join("\n"),
    };
    for (const [file, source] of Object.entries(src)) writeFileSync(join(d, file), source);
    const mods = moduleImplementations(
      "pkg@1.0.0",
      Object.entries(src).map(([file, source]) => ({ file, path: join(d, file), source })),
      d,
      { split: true },
    );
    const t = recordOf(mods, "t.js").statements;
    expect(t.slice(1, 5).map((s) => [s.effect, s.writes ?? []])).toEqual([
      ["none", ["module.exports"]],
      ["none", ["module.exports"]],
      // A computed key, and another object: effects, as before.
      ["some", []],
      ["some", []],
    ]);
    expect(recordOf(mods, "own.js").statements.map((s) => s.effect)).toEqual(["none", "some"]);
  });

  it("is off by default, and splits a module with ESM imports too, its imports the record's (#2128)", () => {
    expect(
      recordOf(moduleImplementations("pkg@1.0.0", sources, dir), "m.js").statements,
    ).toHaveLength(1);
    const split = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
    const e = recordOf(split, "e.js");
    expect(e.statements.map((s) => s.declares)).toEqual([["z"], ["w"]]);
    expect(split.find((x) => x.file === "e.js")?.parts).toHaveLength(2);
    // `y + 1` reads an import: not shown to run nothing, so it is kept whenever the module runs.
    expect(e.statements.map((s) => s.effect)).toEqual(["some", "none"]);
  });
});

describe("a statement that binds a declared root is lifted with the declared types (DEC-SHAVE-DECLARED-TYPES-001, #1667)", () => {
  // magic-bytes.js's model/toHex.js, with an export assigned a function expression (iso8601-
  // duration's `exports.parse = function (…)`) and a function declaration, each declared by the
  // package. Emit reads such a root from its module (#2128), so the statement must carry the types.
  const untyped = [
    '"use strict";',
    "const hex = (num) => new Number(num).toString(16).toLowerCase();",
    'const toHex = (num) => `0x${hex(num).length === 1 ? "0" + hex(num) : hex(num)}`;',
    "exports.toHex = toHex;",
    "exports.half = function (n) { return n / 2; };",
    "function pad(s, n) { return s.length >= n ? s : pad(`0${s}`, n); }",
    "exports.pad = pad;",
    "",
  ].join("\n");
  // The same module written with the declared types: what its statements must lift as.
  const typed = untyped
    .replace("const toHex = (num) =>", "const toHex = (num: number): string =>")
    .replace("exports.half = function (n)", "exports.half = function (n: number): number");
  const one = (type: string) => ({ type, optional: false, rest: false });
  const declared = new Map([
    ["toHex.js#toHex", { params: [one("number")], returns: "string" }],
    ["toHex.js#half", { params: [one("number")], returns: "number" }],
    ["toHex.js#pad", { params: [one("string"), one("number")], returns: "string" }],
  ]);
  type Sig = typeof declared extends Map<string, infer V> ? V : never;
  const statementsOf = (source: string, declaredOf?: (id: string) => Sig | undefined) => {
    const [m] = moduleImplementations(
      "pkg@1.0.0",
      [{ file: "toHex.js", path: "/nowhere/toHex.js", source }],
      undefined,
      { split: true, ...(declaredOf !== undefined ? { declaredOf } : {}) },
    );
    const record = JSON.parse(m?.record.record ?? "{}") as {
      statements: { identity: string; declares: string[] }[];
    };
    return record.statements.map((st) => st.identity);
  };
  // The record's statements, in order: "use strict", hex, toHex, exports.toHex, exports.half, pad,
  // exports.pad.
  const TO_HEX = 2;
  const HALF = 4;
  const PAD = 5;

  it("takes the identity of the statement written with those types", () => {
    const want = statementsOf(typed);
    const got = statementsOf(untyped, (id) => declared.get(id));
    expect(got[TO_HEX]).toBe(want[TO_HEX]);
    expect(got[HALF]).toBe(want[HALF]);
    // An undeclared statement is lifted as written; so is a function declaration, whose root is
    // written as itself, with its contract's signature.
    const plain = statementsOf(untyped);
    expect(got[1]).toBe(plain[1]);
    expect(got[PAD]).toBe(plain[PAD]);
  });

  it("without the declaration, the statement is the untyped one", () => {
    const plain = statementsOf(untyped);
    const want = statementsOf(typed);
    expect(plain[TO_HEX]).not.toBe(want[TO_HEX]);
    expect(plain[HALF]).not.toBe(want[HALF]);
  });
});

describe("what an ES module's statement does with its imports (DEC-SHAVE-ES-PURITY-001, #2128)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-es-purity-"));
  const files: Record<string, string> = {
    "base.js": "export class Base {\n  run() {\n    return 1;\n  }\n}\n",
    "kid.js": [
      'import { Base } from "./base.js";',
      "export class Kid extends Base {",
      "  n = 2;",
      "  constructor(x) {",
      "    super();",
      "    this.x = x;",
      "  }",
      "}",
      "",
    ].join("\n"),
    "mk.js": "export function mk(x, y = 1) {\n  const k = [x, y];\n  return () => k;\n}\n",
    // Each of its values is shown pure: a read, a construction, a call of an imported helper.
    "reg.js": [
      'import { Kid } from "./kid.js";',
      'import { mk } from "./mk.js";',
      "export const all = { k: new Kid(1), f: mk(2), K: Kid };",
      "",
    ].join("\n"),
    // A constructor that calls something, a helper that does: effects.
    "bad.js": [
      "export class Bad {",
      "  constructor() {",
      '    console.log("made");',
      "  }",
      "}",
      "export function noisy(x) {",
      "  console.log(x);",
      "  return x;",
      "}",
      "",
    ].join("\n"),
    "regbad.js": [
      'import { Bad, noisy } from "./bad.js";',
      "export const b = new Bad();",
      "export const n = noisy(1);",
      "",
    ].join("\n"),
    // An import cycle: one module may read the other before it has run.
    "c1.js": 'import { c2 } from "./c2.js";\nexport const c1 = { c2 };\n',
    "c2.js": 'import { c1 } from "./c1.js";\nexport function c2() {\n  return c1;\n}\n',
    // uuid's `v3.DNS = DNS`: a property of the module's own function, kept with it; `name` is not.
    "v3.js": [
      'import { Base } from "./base.js";',
      "function v3(x) {",
      "  return x;",
      "}",
      "v3.B = Base;",
      'v3.name = "w";',
      "export default v3;",
      "",
    ].join("\n"),
    // date-fns's locale: a lone `const f = (…) => …` is a statement binding `f`.
    "arrow.js": "const table = { a: 1 };\nexport const say = (x) => table[x];\n",
  };
  for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
  const sources = Object.entries(files).map(([file, source]) => ({
    file,
    path: join(dir, file),
    source,
  }));
  const effects = (mods: ReturnType<typeof moduleImplementations>, file: string) =>
    (
      JSON.parse(mods.find((x) => x.file === file)?.record.record ?? "{}") as {
        statements: { declares: string[]; effect?: string }[];
      }
    ).statements.map((s) => [s.declares.join(","), s.effect]);

  it("reads, constructs and calls what the package's sources show pure, and nothing else", () => {
    const mods = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
    // `extends Base`: an import read, from a module not in a cycle with it.
    expect(effects(mods, "kid.js")).toEqual([["Kid", "none"]]);
    expect(effects(mods, "reg.js")).toEqual([["all", "none"]]);
    expect(effects(mods, "regbad.js")).toEqual([
      ["b", "some"],
      ["n", "some"],
    ]);
    expect(effects(mods, "c1.js")).toEqual([["c1", "some"]]);
    expect(effects(mods, "v3.js")).toEqual([
      ["v3", "none"],
      ["", "none"],
      ["", "some"],
    ]);
    expect(effects(mods, "arrow.js")).toEqual([
      ["table", "none"],
      ["say", "none"],
    ]);
  });
});

describe("a CommonJS module of one statement that sets its exports splits (#2128)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-split-one-"));
  const files: Record<string, string> = {
    "b.js": "module.exports = function b(x) {\n  return x;\n};\n",
    "agg.js": 'module.exports = { b: require("./b.js"), k: 1 };\n',
    "log.js": "console.log(1);\n",
  };
  for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
  const sources = Object.entries(files).map(([file, source]) => ({
    file,
    path: join(dir, file),
    source,
  }));
  it("stores `module.exports = …` alone as its statement, and any other lone statement whole", () => {
    const mods = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
    const parts = (file: string) => mods.find((x) => x.file === file)?.parts?.length;
    expect(parts("agg.js")).toBe(1);
    expect(parts("b.js")).toBe(1);
    expect(parts("log.js")).toBeUndefined();
  });
});

describe("an ES module's `export default <expression>` splits as a statement binding `default` (#2348)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-split-default-"));
  const files: Record<string, string> = {
    // uuid's regex.js: one statement, a default export of a value.
    "re.js": "export default /^[0-9]+$/;\n",
    "use.js": 'import re from "./re.js";\nexport function digits(s) {\n  return re.test(s);\n}\n',
    "two.js": "const k = 2;\nexport default k * 21;\n",
  };
  for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
  const sources = Object.entries(files).map(([file, source]) => ({
    file,
    path: join(dir, file),
    source,
  }));
  it("stores it as its own statement, declaring `default`, as the record's exports say", () => {
    const mods = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
    const recordOf = (ms: typeof mods, file: string) =>
      JSON.parse(ms.find((x) => x.file === file)?.record.record ?? "{}") as {
        statements: { declares: string[] }[];
      };
    expect(mods.find((x) => x.file === "re.js")?.parts).toHaveLength(1);
    expect(recordOf(mods, "re.js").statements.map((s) => s.declares)).toEqual([["default"]]);
    expect(recordOf(mods, "two.js").statements.map((s) => s.declares)).toEqual([
      ["k"],
      ["default"],
    ]);
    // The importer, a module of one function, is stored as that function.
    expect(recordOf(mods, "use.js").statements.map((s) => s.declares)).toEqual([["digits"]]);
  });
});

describe("Babel's `_interopRequireDefault(require(…))` of a module with no accessor (#2128)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-interop-"));
  mkdirSync(join(dir, "lib"), { recursive: true });
  const files: Record<string, string> = {
    "lib/x.js": [
      '"use strict";',
      'Object.defineProperty(exports, "__esModule", { value: true });',
      "exports.default = x;",
      "function x(a) {",
      "  return a;",
      "}",
      "module.exports = exports.default;",
      "module.exports.default = exports.default;",
      "",
    ].join("\n"),
    "lib/g.js": [
      '"use strict";',
      'Object.defineProperty(exports, "default", { get: function () { return 1; } });',
      "",
    ].join("\n"),
    "idx.js": [
      '"use strict";',
      "function _interop(e) {",
      "  return e && e.__esModule ? e : { default: e };",
      "}",
      'var _x = _interop(require("./lib/x.js"));',
      'var _g = _interop(require("./lib/g.js"));',
      "var api = { x: _x.default };",
      "module.exports = api;",
      "",
    ].join("\n"),
  };
  for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
  const sources = Object.entries(files).map(([file, source]) => ({
    file,
    path: join(dir, file),
    source,
  }));
  it("runs the module and reads its exports with no effect, and refuses one with a getter", () => {
    const mods = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
    const st = (
      JSON.parse(mods.find((x) => x.file === "idx.js")?.record.record ?? "{}") as {
        statements: { declares: string[]; effect?: string; runs?: string[] }[];
      }
    ).statements.map((s) => [s.declares.join(","), s.effect, s.runs ?? []]);
    expect(st).toContainEqual(["_x", "none", ["./lib/x.js"]]);
    expect(st).toContainEqual(["_g", "some", []]);
    expect(st).toContainEqual(["api", "none", []]);
  });
});

describe("links of a module stored as its statements (#2306)", () => {
  it("every link names a contract a stored statement or root implements; an imported name stays its module's", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-split-links-"));
    try {
      const files: Record<string, string> = {
        "s.js": "export function bump(x) { return x + 1; }\nexport const K = 3;\n",
        "v.js": [
          // Names no root of the package defines as such: a renamed import, an imported constant.
          'import { bump as inc, K } from "./s.js";',
          "const SCALE = 2;",
          "export function twice(x) { return inc(x) * SCALE + K; }",
          "",
        ].join("\n"),
      };
      writeFileSync(join(dir, "package.json"), '{"name":"pkg","version":"1.0.0","type":"module"}');
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
      const sources = Object.entries(files).map(([file, source]) => ({
        file,
        path: join(dir, file),
        source,
      }));
      const mods = moduleImplementations("pkg@1.0.0", sources, dir, { split: true });
      const v = mods.find((m) => m.file === "v.js");
      expect(v?.parts?.length).toBeGreaterThan(0);
      const defs = namePackage(
        dir,
        sources.map((s) => s.path),
        "pkg",
      ).map((name) => ({
        name,
        source: (files[name.file] as string).slice(name.offset, name.end),
      }));
      const roots = rootImplementations(defs, mods);
      // What is stored: each split module's statements and each root, never a split module's atom.
      const stored = new Set([
        ...mods.flatMap((m) => (m.parts ?? [m.row]).map((p) => p.specHash)),
        ...roots.map((r) => r.row.specHash),
      ]);
      const twice = roots.find((r) => r.id === "v.js#twice");
      expect(twice).toBeDefined();
      for (const r of roots)
        for (const l of r.row.links)
          expect(stored.has(l.spec), `${r.id} links ${l.symbol}`).toBe(true);
      // `SCALE` links to the statement that declares it. The imports `inc` and `K` link to no
      // atom of v.js, which a split module does not store: they are read through its record.
      const links = new Map(twice?.row.links.map((l) => [l.symbol, l.spec]));
      expect(links.get("SCALE")).toBe(v?.declaredBy?.get("SCALE"));
      expect(links.has("inc")).toBe(false);
      expect(links.has("K")).toBe(false);
      // The root is its statement's contract and graph (links are outside the identity).
      const statement = v?.parts?.find((p) => p.specHash === twice?.row.specHash);
      expect(statement?.graphIdentity).toBe(twice?.row.graphIdentity);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
