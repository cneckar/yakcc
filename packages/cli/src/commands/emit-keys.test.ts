// SPDX-License-Identifier: Apache-2.0
// `yakcc emit` keeps, of a module whose exports are only read by constant keys, the writes of those
// keys and what they reach (#2128): uuid's `v4` reads `unsafeStringify` of `stringify.js`, not its
// `stringify`, which needs `validate.js`. Where the exports object is used any other way (a method
// call passing it as `this`, the object passed whole), every write is kept: refused, not guessed.
// An ES module's named import of a CommonJS module reads that key alone (B10's task files, rooted
// at the task's own call). A function reading its own module's `exports.pattern`, in a function of
// its own too, keeps that key's writes alone (#2348).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-keys-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/**
 * TypeScript's CommonJS shape (uuid's `stringify.js`): `str.js` exports `quiet` and `loud`, and
 * only `loud` needs `check.js`. `use.js` reads `quiet` by key (`shout`), calls it as a method
 * (`method`), and lists the exports (`names`).
 */
const SOURCES: Record<string, string> = {
  "check.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "function ok(x) {",
    '  return typeof x === "string";',
    "}",
    "exports.ok = ok;",
    "",
  ].join("\n"),
  "str.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.loud = exports.quiet = void 0;",
    'const check_1 = require("./check");',
    "function quiet(x) {",
    '  return x + ".";',
    "}",
    "exports.quiet = quiet;",
    "function loud(x) {",
    "  if (!(0, check_1.ok)(x)) {",
    '    throw new TypeError("not a string");',
    "  }",
    "  return x.toUpperCase();",
    "}",
    "exports.loud = loud;",
    "",
  ].join("\n"),
  "use.js": [
    '"use strict";',
    'const str_1 = require("./str");',
    "function shout(x) {",
    '  return (0, str_1.quiet)(x) + "!";',
    "}",
    "function method(x) {",
    "  return str_1.quiet(x);",
    "}",
    "function names() {",
    '  return Object.keys(str_1).join(",");',
    "}",
    "exports.shout = shout;",
    "exports.method = method;",
    "exports.names = names;",
    "",
  ].join("\n"),
  "named.mjs": [
    'import { quiet } from "./str.js";',
    "export function hush(x) {",
    '  return quiet(x) + "?";',
    "}",
    "",
  ].join("\n"),
  // TypeScript's output for `export const pattern` read in a function (iso8601-duration's `parse`).
  "own.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.every = exports.fmt = exports.loud = exports.pattern = void 0;",
    'const check_1 = require("./check");',
    "exports.pattern = /^[a-z]+$/;",
    "function loud(x) {",
    "  if (!(0, check_1.ok)(x)) {",
    '    throw new TypeError("not a string");',
    "  }",
    "  return x.toUpperCase();",
    "}",
    "exports.loud = loud;",
    "function fmt(x) {",
    "  const test = (y) => exports.pattern.test(y);",
    '  return test(x) ? x : "?";',
    "}",
    "exports.fmt = fmt;",
    "function every() {",
    '  return Object.keys(exports).join(",");',
    "}",
    "exports.every = every;",
    "",
  ].join("\n"),
  // semver's and jsonwebtoken's index: one object of names and `require` calls, read by key.
  "agg.js": [
    '"use strict";',
    'const str = require("./str");',
    "function tag(x) {",
    '  return "<" + x + ">";',
    "}",
    'module.exports = { check: require("./check"), str, tag, version: 1 };',
    "",
  ].join("\n"),
  "wrap.js": [
    '"use strict";',
    'const agg = require("./agg");',
    "function wrap(x) {",
    "  return (0, agg.tag)(x);",
    "}",
    "function all() {",
    '  return Object.keys(agg).join(",");',
    "}",
    "exports.wrap = wrap;",
    "exports.all = all;",
    "",
  ].join("\n"),
};

async function closures(name: string) {
  vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
  const embeddings = createOfflineEmbeddingProvider();
  const proj = join(dir, name);
  mkdirSync(proj, { recursive: true });
  for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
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
    const of = async (n: string) =>
      collectClosure(registry, [await resolveGraphRoot(registry, `${name}/use.js#${n}`)]);
    return {
      shout: await of("shout"),
      method: await of("method"),
      names: await of("names"),
      hush: await collectClosure(registry, [
        await resolveGraphRoot(registry, `${name}/named.mjs#hush`),
      ]),
      wrap: await collectClosure(registry, [
        await resolveGraphRoot(registry, `${name}/wrap.js#wrap`),
      ]),
      all: await collectClosure(registry, [
        await resolveGraphRoot(registry, `${name}/wrap.js#all`),
      ]),
      fmt: await collectClosure(registry, [await resolveGraphRoot(registry, `${name}/own.js#fmt`)]),
      every: await collectClosure(registry, [
        await resolveGraphRoot(registry, `${name}/own.js#every`),
      ]),
      proj,
      emitClosure,
    };
  } finally {
    await registry.close();
  }
}

/** What each module of a closure keeps: the names its kept statements declare. */
function kept(c: {
  atoms: readonly {
    module?: { id: string };
    name: string;
    parts?: readonly { declares: readonly string[] }[];
  }[];
}) {
  return Object.fromEntries(
    c.atoms
      .filter((a) => a.module !== undefined)
      .map((a) => [a.module?.id.replace(/^.*\//, ""), (a.parts ?? []).flatMap((p) => p.declares)]),
  );
}

describe("yakcc emit: exports read by constant keys (#2128)", () => {
  it("keeps the exports a root reads by key, and all of them where the object is used whole", async () => {
    const { shout, method, names, proj, emitClosure } = await closures("keys");
    const pkg = createRequire(join(proj, "use.js"))("./use.js") as {
      shout: (x: string) => string;
      method: (x: string) => string;
      names: () => string;
    };
    const run = async <T>(c: typeof shout, file: string): Promise<T> => {
      const f = join(dir, file);
      writeFileSync(f, String(emitClosure(c, "ts")[0]?.contents));
      return (await import(pathToFileURL(f).href)) as T;
    };

    // `shout` reads `quiet` by key: `loud` and `check.js` are left out.
    const s = kept(shout);
    expect(s["str.js"]).toContain("quiet");
    expect(s["str.js"]).not.toContain("loud");
    expect(s["str.js"]).not.toContain("check_1");
    expect(s["check.js"]).toBeUndefined();
    const sm = await run<{ shout: (x: string) => string }>(shout, "shout.ts");
    expect(sm.shout("a")).toBe(pkg.shout("a"));
    expect(sm.shout("a")).toBe("a.!");

    // `str_1.quiet(x)` passes the exports as `this`: every write is kept.
    expect(kept(method)["str.js"]).toEqual(expect.arrayContaining(["quiet", "loud", "check_1"]));
    expect(kept(method)["check.js"]).toContain("ok");
    const mm = await run<{ method: (x: string) => string }>(method, "method.ts");
    expect(mm.method("b")).toBe(pkg.method("b"));

    // The exports passed whole: every write is kept, and they list as the package's do.
    expect(kept(names)["str.js"]).toEqual(expect.arrayContaining(["quiet", "loud"]));
    const nm = await run<{ names: () => string }>(names, "names.ts");
    expect(nm.names()).toBe(pkg.names());
    expect(nm.names()).toBe("quiet,loud");
  }, 900_000);

  it("keeps, of a CommonJS module an ES module imports, the keys it imports by name", async () => {
    const { hush, emitClosure } = await closures("esm");
    const run = async <T>(c: typeof hush, file: string): Promise<T> => {
      const f = join(dir, file);
      writeFileSync(f, String(emitClosure(c, "ts")[0]?.contents));
      return (await import(pathToFileURL(f).href)) as T;
    };

    // `import { quiet }`: `loud` and `check.js` are left out.
    const h = kept(hush);
    expect(h["str.js"]).toContain("quiet");
    expect(h["str.js"]).not.toContain("loud");
    expect(h["str.js"]).not.toContain("check_1");
    expect(h["check.js"]).toBeUndefined();
    const hm = await run<{ hush: (x: string) => string }>(hush, "hush.ts");
    expect(hm.hush("a")).toBe("a.?");
  }, 900_000);

  it("keeps, of an object a module exports, the properties read by key", async () => {
    const { wrap, all, emitClosure } = await closures("agg");
    const run = async <T>(c: typeof wrap, file: string): Promise<T> => {
      const f = join(dir, file);
      writeFileSync(f, String(emitClosure(c, "ts")[0]?.contents));
      return (await import(pathToFileURL(f).href)) as T;
    };

    // `agg.tag`: `check`, `str` and the modules they come from (`require("./check")` too) are left out.
    const w = kept(wrap);
    expect(w["agg.js"]).toContain("tag");
    expect(w["agg.js"]).not.toContain("check");
    expect(w["agg.js"]).not.toContain("str");
    expect(w["check.js"]).toBeUndefined();
    expect(w["str.js"]).toBeUndefined();
    const wm = await run<{ wrap: (x: string) => string }>(wrap, "wrap.ts");
    expect(wm.wrap("a")).toBe("<a>");

    // The object passed whole: every property is kept.
    expect(kept(all)["agg.js"]).toEqual(expect.arrayContaining(["str", "tag"]));
    expect(kept(all)["check.js"]).toContain("ok");
    const am = await run<{ all: () => string }>(all, "all.ts");
    expect(am.all()).toBe("check,str,tag,version");
  }, 900_000);

  it("keeps, of a module's own exports a function reads by key, the writes of those keys (#2348)", async () => {
    const { fmt, every, proj, emitClosure } = await closures("own");
    const pkg = createRequire(join(proj, "own.js"))("./own.js") as {
      fmt: (x: string) => string;
      every: () => string;
    };
    const run = async <T>(c: typeof fmt, file: string): Promise<T> => {
      const f = join(dir, file);
      writeFileSync(f, String(emitClosure(c, "ts")[0]?.contents));
      return (await import(pathToFileURL(f).href)) as T;
    };

    // `fmt` reads `exports.pattern`, in a function of its own: `loud` and `check.js` are left out.
    const f = kept(fmt);
    expect(f["own.js"]).toContain("fmt");
    expect(f["own.js"]).not.toContain("loud");
    expect(f["own.js"]).not.toContain("check_1");
    expect(f["check.js"]).toBeUndefined();
    const fm = await run<{ fmt: (x: string) => string }>(fmt, "fmt.ts");
    for (const x of ["abc", "A1", ""]) expect(fm.fmt(x)).toBe(pkg.fmt(x));
    expect(fm.fmt("abc")).toBe("abc");

    // `Object.keys(exports)`: the exports read whole, every write is kept.
    expect(kept(every)["own.js"]).toEqual(expect.arrayContaining(["loud", "check_1", "fmt"]));
    const em = await run<{ every: () => string }>(every, "every.ts");
    expect(em.every()).toBe(pkg.every());
  }, 900_000);
});
