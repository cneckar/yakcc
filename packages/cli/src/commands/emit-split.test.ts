// SPDX-License-Identifier: Apache-2.0
// `yakcc emit` over modules stored as their statements (#1958): a root's closure keeps, of each
// module it reaches, what it reads and every statement with an effect, and nothing else, and runs
// as the package does, in TypeScript and natively.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-split-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

// The native lowering needs LLVM's llc and clang, and the harness a C compiler.
const native =
  ["llc", "clang", "cc"].every((t) => spawnSync(t, ["--version"]).status === 0) &&
  process.platform === "linux" &&
  process.arch === "x64";

/**
 * A package of four modules. `used` reads `helpers` (a require), `K`, and `calls`, which a
 * statement with an effect pushes to when the module runs. `notUsed`, `big` and `big.js` are what
 * a whole module would bring in and the slice leaves out. `table` is written by a statement that
 * is kept only because `used` reads `table`; `helpers.js`'s exports are read, so its
 * `module.exports` write is kept, and with it `dbl` and `tri`.
 */
const SOURCES: Record<string, string> = {
  "util.js": [
    "var helpers = require('./helpers');",
    "var big = require('./big');",
    "var K = 1, Z = 99;",
    "var calls = [];",
    "calls.push('loaded');",
    "var table = {};",
    "table.a = table.b = 2;",
    "var orphan = {};",
    "orphan.x = 1;",
    "function used(x) {",
    "  return helpers.dbl(x) + K + calls.length + table.b;",
    "}",
    "function notUsed() {",
    "  return big.huge() + Z;",
    "}",
    "module.exports = { used: used, notUsed: notUsed };",
    "",
  ].join("\n"),
  "helpers.js": [
    "function dbl(x) {",
    "  return x * 2;",
    "}",
    "function tri(x) {",
    "  return x * 3;",
    "}",
    "module.exports = { dbl: dbl, tri: tri };",
    "",
  ].join("\n"),
  // Babel's CommonJS output (validator's isEmail.js): its default export written to `exports`,
  // then read back by statements with effects. A root no module requires.
  "babel.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.default = half;",
    "function half(x) {",
    "  return x / 2;",
    "}",
    "module.exports = exports.default;",
    "module.exports.default = exports.default;",
    "",
  ].join("\n"),
  // bcryptjs's shape: a function assigned to a property reads `api`, whose statement
  // (`var api = {};`) is also another file's, one atom in two modules.
  "api.js": [
    "var api = {};",
    "api.k = 2;",
    "api.get = function (x) {",
    "  return x * api.k;",
    "};",
    "module.exports = api;",
    "",
  ].join("\n"),
  "other.js": ["var api = {};", "api.k = 7;", "module.exports = api;", ""].join("\n"),
  // jsonwebtoken's decode.js: the module's export is an anonymous function.
  "anon.js": [
    "var base = 100;",
    "module.exports = function (x) {",
    "  return x + base;",
    "};",
    "",
  ].join("\n"),
  // bcryptjs's src/ and dist/ (here lib/): one definition (`read`) in two modules, reading a statement both
  // have (`var box = {};`) and one each has its own (`box.v`). Which is meant is the root's file.
  "src/dup.js": dup(3),
  "lib/dup.js": dup(4),
  "big.js": ["function huge() {", "  return 1e9;", "}", "exports.huge = huge;", ""].join("\n"),
};

/** A module whose `read` is the same definition whatever `v` is. */
function dup(v: number): string {
  return [
    "var box = {};",
    `box.v = ${v};`,
    "function read(x) {",
    "  return x * box.v;",
    "}",
    "box.read = read;",
    "module.exports = box;",
    "",
  ].join("\n");
}

/** The package shaved with its modules split, and the closure of `used`. */
async function sliced(name: string) {
  vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
  const embeddings = createOfflineEmbeddingProvider();
  const proj = join(dir, name);
  mkdirSync(proj, { recursive: true });
  for (const [f, s] of Object.entries(SOURCES)) {
    mkdirSync(join(proj, f, ".."), { recursive: true });
    writeFileSync(join(proj, f), s);
  }
  const registryPath = join(dir, `${name}.sqlite`);
  expect(
    await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
      embeddings,
    }),
  ).toBe(0);
  const { openRegistry } = await import("@yakcc/registry");
  const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
  const { emitClosure } = await import("@yakcc/duc");
  const registry = await openRegistry(registryPath, { embeddings });
  try {
    // Every module is stored as its statements.
    const records = (await registry.listDucModules()).map(
      (m) => JSON.parse(m.record) as { id: string; statements: unknown[] },
    );
    expect(records.map((r) => [r.id.replace(/^.*\//, ""), r.statements.length > 1]).sort()).toEqual(
      [
        ["anon.js", true],
        ["api.js", true],
        ["babel.js", true],
        ["big.js", true],
        ["dup.js", true],
        ["dup.js", true],
        ["helpers.js", true],
        ["other.js", true],
        ["util.js", true],
      ],
    );
    const root = (await registry.listRootNames(name)).find(
      (r) => r.name === "used" && r.graphRoot !== null,
    );
    expect(root).toBeDefined();
    const spec = (await registry.findDucImplementationsByRoot(root?.graphRoot ?? ""))[0]
      ?.specHash as string;
    const closure = await collectClosure(registry, [
      { specHash: spec, graphRoot: root?.graphRoot as string },
    ]);
    expect(closure.exports).toEqual(["used"]);
    // Two modules, each with only what the root reaches: big.js is not run.
    const kept = Object.fromEntries(
      closure.atoms.map((a) => [
        a.module?.id.replace(/^.*\//, "") ?? a.name,
        (a.parts ?? []).flatMap((p) => (p.declares.length > 0 ? p.declares : ["(effect)"])),
      ]),
    );
    expect(kept).toEqual({
      "util.js": ["helpers", "K", "calls", "(effect)", "table", "(effect)", "used"],
      "helpers.js": ["dbl", "tri", "(effect)"],
    });

    // A module no other requires, whose statements read the exports its writes set.
    const halfRoot = (await registry.listRootNames(name)).find(
      (r) => r.name === "half" && r.graphRoot !== null,
    );
    const halfSpec = (await registry.findDucImplementationsByRoot(halfRoot?.graphRoot ?? ""))[0]
      ?.specHash as string;
    const half = await collectClosure(registry, [
      { specHash: halfSpec, graphRoot: halfRoot?.graphRoot as string },
    ]);
    // A root by its file in the catalog: its closure.
    const rootOf = async (file: string, n?: string) => {
      const r = (await registry.listRootNames(name)).find(
        (x) => x.file === file && (n === undefined || x.name === n) && x.graphRoot !== null,
      );
      const sp = (await registry.findDucImplementationsByRoot(r?.graphRoot ?? ""))[0]
        ?.specHash as string;
      return collectClosure(registry, [{ specHash: sp, graphRoot: r?.graphRoot as string }]);
    };
    const get = await rootOf("api.js", "get");
    const anon = await rootOf("anon.js");
    // A root by its catalog id: the definition in that file.
    const dups = await Promise.all(
      ["src", "lib"].map(async (d) =>
        collectClosure(registry, [await resolveGraphRoot(registry, `${name}/${d}/dup.js#read`)]),
      ),
    );
    return { closure, half, get, anon, dups, proj, emitClosure };
  } finally {
    await registry.close();
  }
}

describe("yakcc emit: modules stored as their statements (#1958)", () => {
  it("keeps what the root reads and every effect, leaves the rest, and runs as the package does", async () => {
    const { closure, half, get, anon, dups, proj, emitClosure } = await sliced("slice");
    // TypeScript, run: the package's own value.
    const pkg = createRequire(join(proj, "util.js"))("./util.js") as {
      used: (x: number) => number;
    };
    const ts = String(emitClosure(closure, "ts")[0]?.contents);
    expect(ts).not.toMatch(/notUsed|huge|orphan|\bZ\b/);
    const file = join(dir, "slice.ts");
    writeFileSync(file, ts);
    const m = (await import(pathToFileURL(file).href)) as { used: (x: number) => number };
    expect(m.used(3)).toBe(pkg.used(3));
    expect(m.used(3)).toBe(10);
    const halfFile = join(dir, "half.ts");
    writeFileSync(halfFile, String(emitClosure(half, "ts")[0]?.contents));
    const h = (await import(pathToFileURL(halfFile).href)) as { half: (x: number) => number };
    expect(h.half(8)).toBe(4);
    // A statement two modules share is read from the root's own module, by the root catalog.
    const getFile = join(dir, "get.ts");
    writeFileSync(getFile, String(emitClosure(get, "ts")[0]?.contents));
    const g = (await import(pathToFileURL(getFile).href)) as { get: (x: number) => number };
    expect(g.get(5)).toBe(10);
    // An anonymous export as a root: the module's exports, under the catalog's name.
    expect(anon.exports).toHaveLength(1);
    const anonFile = join(dir, "anon.ts");
    writeFileSync(anonFile, String(emitClosure(anon, "ts")[0]?.contents));
    const a = (await import(pathToFileURL(anonFile).href)) as Record<string, (x: number) => number>;
    expect(a[anon.exports[0] as string]?.(1)).toBe(101);
    // One definition in two files, by its catalog id: each file's own `box`.
    for (const [i, d] of dups.entries()) {
      const f = join(dir, `dup${i}.ts`);
      writeFileSync(f, String(emitClosure(d, "ts")[0]?.contents));
      const r = (await import(pathToFileURL(f).href)) as { read: (x: number) => number };
      expect(r.read(2)).toBe(i === 0 ? 6 : 8);
    }
    // Lowered for native: the kept statements are the module's own, as a program's are.
    const ll = String(emitClosure(closure, "llvm").find((f) => f.path.endsWith(".ll"))?.contents);
    expect(ll).toMatch(/define/);
  }, 900_000);

  it.skipIf(!native)(
    "natively, the module's kept statements run as its own",
    async () => {
      const { closure, emitClosure } = await sliced("slicen");
      // Natively: the kept statements as the module's own, run by the program lowering.
      const out = join(dir, "slice-native");
      mkdirSync(out, { recursive: true });
      const files = emitClosure(closure, "native");
      for (const f of files) writeFileSync(join(out, f.path), f.contents);
      const symbol = String(files.find((f) => f.path.endsWith(".symbol"))?.contents).trim();
      writeFileSync(
        join(out, "h.c"),
        [
          "#include <stdio.h>",
          "#include <stdint.h>",
          "typedef uint64_t yk;",
          "void yk_write(FILE *, yk);",
          "yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);",
          "yk yk_number(double);",
          `extern yk ${symbol}(void);`,
          "int main(void) {",
          `  yk e = ${symbol}();`,
          "  yk a = yk_number(3);",
          '  yk_write(stdout, yk_call_method(e, "used", 4, 1, &a)); fputc(10, stdout);',
          "  return 0;",
          "}",
        ].join("\n"),
      );
      const objects = files.filter((f) => f.path.endsWith(".o")).map((f) => f.path);
      const cc = spawnSync("cc", ["h.c", ...objects, "-lm", "-o", "run"], {
        cwd: out,
        encoding: "utf8",
      });
      expect(cc.stderr).toBe("");
      const run = spawnSync(join(out, "run"), [], { encoding: "utf8" });
      expect(run.stderr).toBe("");
      expect(Buffer.from(run.stdout.trim().slice(1), "hex").readDoubleBE(0)).toBe(10);
    },
    900_000,
  );
});
