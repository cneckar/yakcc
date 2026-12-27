// SPDX-License-Identifier: Apache-2.0
// Descriptive root names (#1309, DEC-SHAVE-ROOT-NAMES-001) on a real package of the fixture corpus.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { graphIdentity, liftAtom } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import {
  NAMES_VERSION,
  type RootName,
  namePackage,
  noRootReason,
  nodeBuiltin,
  renderName,
  words,
} from "./root-names.js";

const here = dirname(fileURLToPath(import.meta.url));
const CSV = join(here, "..", "__fixtures__", "module-graph", "csv-parse-6.2.1");

function sources(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(c?m?js|ts)$/.test(e) && !e.endsWith(".d.ts")) out.push(p);
    }
  };
  walk(root);
  return out;
}

describe("root names (#1309)", () => {
  const files = sources(CSV);
  const records = namePackage(CSV, files, "csv-parse-6.2.1");

  it("names every top-level definition, stamped with the rules' version", () => {
    expect(records.length).toBeGreaterThan(5);
    for (const r of records) expect(r.version).toBe(NAMES_VERSION);
    const parse = records.find((r) => r.name === "parse" && r.exported);
    expect(parse).toBeDefined();
    expect(parse?.callees).toContain("Parser");
    expect(parse?.closureSize).toBeGreaterThan(3);
    expect(renderName(parse as never)).toMatch(/^csv-parse › parse\(.*\) \[entry\]/);
  });

  it("is deterministic: two runs, in any file order, give the same records", () => {
    const again = namePackage(CSV, [...files].reverse(), "csv-parse-6.2.1");
    expect(JSON.stringify(again)).toBe(JSON.stringify(records));
  });

  it("an internal definition carries the path from its nearest exported caller", () => {
    const internal = records.find((r) => !r.exported && r.entryPath.length > 1);
    if (internal !== undefined) expect(internal.entryPath.at(-1)).toBe(internal.name);
  });

  it("does not enter a graph's identity: the atom's text is unchanged by naming", () => {
    const src = "export function add(a: number, b: number) { return a + b; }";
    const before = graphIdentity(liftAtom(src));
    namePackage(CSV, files, "csv-parse-6.2.1");
    expect(graphIdentity(liftAtom(src))).toBe(before);
    expect(readFileSync(files[0] as string, "utf8").length).toBeGreaterThan(0);
  });

  it("splits identifiers into words", () => {
    expect(words("parseCSVRecord_fast2")).toEqual(["parse", "csv", "record", "fast2"]);
  });
});

describe("names a README calls an API by (#1309, NAMES_VERSION 2)", () => {
  const FIX = join(here, "..", "__fixtures__", "module-graph");

  it("an anonymous default export is named after its file (jsonwebtoken's sign.js, verify.js)", () => {
    const root = join(FIX, "jsonwebtoken-9.0.2");
    const records = namePackage(root, sources(root), "jsonwebtoken-9.0.2");
    const sign = records.find((r) => r.id === "sign.js#sign");
    const verify = records.find((r) => r.id === "verify.js#verify");
    expect(sign?.exported).toBe(true);
    expect(verify?.exported).toBe(true);
    expect(sign?.params).toEqual(["payload", "secretOrPrivateKey", "options", "callback"]);
    expect(sign?.closureSize).toBeGreaterThan(0);
  });

  it("a function assigned to a property of a module wrapper's object is named after it (bcryptjs)", () => {
    const root = join(FIX, "bcryptjs-2.4.3");
    const records = namePackage(root, sources(root), "bcryptjs-2.4.3");
    const names = new Set(records.filter((r) => r.exported).map((r) => r.name));
    for (const api of ["genSaltSync", "hashSync", "compareSync", "compare", "hash"])
      expect(names.has(api)).toBe(true);
    // A call through the object is an edge: hashSync calls genSaltSync.
    const hashSync = records.find(
      (r) => r.name === "hashSync" && r.file.endsWith("dist/bcrypt.js"),
    );
    expect(hashSync?.callees).toContain("genSaltSync");
  });
});

describe("Node built-ins are host APIs (#1806, NAMES_VERSION 3)", () => {
  const UUID = join(here, "..", "__fixtures__", "module-graph", "uuid-11.1.1");
  const records = namePackage(UUID, sources(UUID), "uuid-11.1.1");
  const md5 = (build: string) =>
    records.find((r) => r.file === `dist/${build}/md5.js` && r.name === "md5");

  it("a module that imports crypto and reads Buffer says so, in either module format", () => {
    for (const build of ["cjs", "esm"]) {
      expect(md5(build)?.effects.host).toEqual(["node:buffer", "node:crypto"]);
      expect(renderName(md5(build) as never)).toContain("uses node:buffer, node:crypto");
    }
  });

  it("the pure-JavaScript build of the same function has none", () => {
    for (const build of ["cjs-browser", "esm-browser"]) {
      expect(md5(build)?.effects.host).toEqual([]);
      expect(renderName(md5(build) as never)).toContain("no host APIs");
    }
  });

  it("names a built-in by its top-level module, with or without the node: prefix", () => {
    expect(nodeBuiltin("crypto")).toBe("node:crypto");
    expect(nodeBuiltin("node:fs/promises")).toBe("node:fs");
    expect(nodeBuiltin("semver")).toBeNull();
    expect(nodeBuiltin("./crypto")).toBeNull();
  });
});

describe("an exported module-level value is a root (#1832: zod's `z`)", () => {
  it("names a value its module exports and computes; not a literal, an unexported one, or a callee", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-value-roots-"));
    // zod's index.cjs, in brief: its `z` is the namespace of another module.
    writeFileSync(join(dir, "ext.cjs"), "exports.string = function string() { return 1; };\n");
    writeFileSync(
      join(dir, "index.cjs"),
      [
        "var __importStar = function (mod) { return mod; };",
        'const z = __importStar(require("./ext.cjs"));',
        "exports.z = z;",
        "const MAX = 5;",
        "exports.MAX = MAX;",
        "const internal = { a: 1 };",
        "function useZ() { return z.string() + internal.a; }",
        "exports.useZ = useZ;",
        "",
      ].join("\n"),
    );
    const names = namePackage(dir, [join(dir, "ext.cjs"), join(dir, "index.cjs")], "v@1.0.0");
    const z = names.find((n) => n.id === "index.cjs#z");
    // Computing it calls `__importStar` (NAMES_VERSION 5): that is its closure.
    expect(z).toMatchObject({
      name: "z",
      exported: true,
      value: true,
      params: [],
      callees: ["__importStar"],
    });
    expect(names.find((n) => n.id === "index.cjs#MAX")).toBeUndefined();
    expect(names.find((n) => n.id === "index.cjs#internal")).toBeUndefined();
    // A definition that reads it does not call it: its read links to its module, as before.
    expect(names.find((n) => n.id === "index.cjs#useZ")?.callees).toEqual([]);
    expect(renderName(z as NonNullable<typeof z>)).toContain("z (a value)");
  });
});

describe("values made by a call, and chained exports (#2024 step 3, NAMES_VERSION 5)", () => {
  it("a value computed by a call reaches what the call reaches (lodash's camelCase)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-value-closure-"));
    writeFileSync(
      join(dir, "words.js"),
      "function words(s) { return String(s).split(/[^A-Za-z0-9]+/).filter(Boolean); }\nmodule.exports = words;\n",
    );
    writeFileSync(
      join(dir, "createCompounder.js"),
      [
        "var words = require('./words');",
        "function createCompounder(callback) {",
        "  return function (string) { return words(string).reduce(callback, ''); };",
        "}",
        "module.exports = createCompounder;",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "camelCase.js"),
      [
        "var createCompounder = require('./createCompounder');",
        "var camelCase = createCompounder(function (result, word, index) {",
        "  return result + (index ? word[0].toUpperCase() + word.slice(1) : word.toLowerCase());",
        "});",
        "module.exports = camelCase;",
        "",
      ].join("\n"),
    );
    const files = ["words.js", "createCompounder.js", "camelCase.js"].map((f) => join(dir, f));
    const names = namePackage(dir, files, "l@1.0.0");
    const camel = names.find((n) => n.id === "camelCase.js#camelCase");
    expect(camel).toMatchObject({ exported: true, value: true, callees: ["createCompounder"] });
    expect(camel?.closureKeys).toEqual(["createCompounder.js#createCompounder", "words.js#words"]);
    expect(camel?.closureSize).toBe(2);
    const compounder = names.find((n) => n.id === "createCompounder.js#createCompounder");
    expect(camel?.closureChars).toBeGreaterThan(compounder?.closureChars ?? 0);
  });

  it("an export under a test every CommonJS module passes is the module's export (ipaddr.js)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-guarded-exports-"));
    const file = (name: string, guard: string, exported: string) =>
      writeFileSync(
        join(dir, name),
        [
          "const ipaddr = {};",
          "ipaddr.isDot = function (s) { return s.indexOf('.') !== -1; };",
          `if (${guard}) { ${exported} } else { this.ipaddr = ipaddr; }`,
          "",
        ].join("\n"),
      );
    file("a.js", "typeof module !== 'undefined' && module.exports", "module.exports = ipaddr;");
    // A test CommonJS may fail, or a branch that does more than export, is not read as taken.
    file("b.js", "typeof define === 'function'", "module.exports = ipaddr;");
    file("c.js", "typeof module !== 'undefined'", "module.exports = ipaddr; ipaddr.x = 1;");
    const names = namePackage(
      dir,
      ["a.js", "b.js", "c.js"].map((f) => join(dir, f)),
      "ip@1.0.0",
    );
    expect(names.find((n) => n.id === "a.js#isDot")?.exported).toBe(true);
    expect(names.find((n) => n.id === "b.js#isDot")?.exported).toBe(false);
    expect(names.find((n) => n.id === "c.js#isDot")?.exported).toBe(false);
  });

  it("an export a bundler writes as a getter exports its binding; any other descriptor or helper does not (NAMES_VERSION 29)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-getter-exports-"));
    const fn = (n: string) => `function ${n}(s) { return s + "${n}"; }`;
    // A Rolldown chunk (email-validator's canonical-CV9twNO3.cjs).
    writeFileSync(
      join(dir, "chunk.cjs"),
      [
        '"use strict";',
        ...["toAscii", "strip", "logged", "loose", "valued", "other"].map(fn),
        'Object.defineProperty(exports, "toAscii", { enumerable: true, get: function() { return toAscii; } });',
        'Object.defineProperty(exports, "stripTag", { enumerable: true, get: () => strip });',
        // Refused: a getter that does more than return, a configurable one, a value, not exports.
        'Object.defineProperty(exports, "logged", { enumerable: true, get: function() { console.log(1); return logged; } });',
        'Object.defineProperty(exports, "loose", { configurable: true, get: function() { return loose; } });',
        'Object.defineProperty(exports, "valued", { enumerable: true, value: valued });',
        "const box = {};",
        'Object.defineProperty(box, "other", { enumerable: true, get: function() { return other; } });',
        "",
      ].join("\n"),
    );
    const preamble = [
      '"use strict";',
      "var __defProp = Object.defineProperty;",
      "var __getOwnPropDesc = Object.getOwnPropertyDescriptor;",
      "var __getOwnPropNames = Object.getOwnPropertyNames;",
      "var __hasOwnProp = Object.prototype.hasOwnProperty;",
      "var __export = (target, all) => {",
      "  for (var name in all)",
      "    __defProp(target, name, { get: all[name], enumerable: true });",
      "};",
      "var __copyProps = (to, from, except, desc) => {",
      '  if (from && typeof from === "object" || typeof from === "function") {',
      "    for (let key of __getOwnPropNames(from))",
      "      if (!__hasOwnProp.call(to, key) && key !== except)",
      "        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });",
      "  }",
      "  return to;",
      "};",
      'var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);',
    ];
    const esbuild = (pre: string[], tail: string) =>
      [
        ...pre,
        "var index_exports = {};",
        "__export(index_exports, { patch: () => patch, delta: () => delta });",
        tail,
        "var patch = (a, b) => ({ ...a, ...b });",
        "function delta(a) { return a; }",
        "",
      ].join("\n");
    // act-patch's dist/index.cjs.
    writeFileSync(
      join(dir, "esb.cjs"),
      esbuild(preamble, "module.exports = __toCommonJS(index_exports);"),
    );
    // Refused: the object is not what the module exports; a helper that is not esbuild's.
    writeFileSync(join(dir, "esb-unused.cjs"), esbuild(preamble, "module.exports = {};"));
    writeFileSync(
      join(dir, "esb-other.cjs"),
      esbuild(
        preamble.map((l) => l.replace("enumerable: true });", "enumerable: false });")),
        "module.exports = __toCommonJS(index_exports);",
      ),
    );
    const files = ["chunk.cjs", "esb.cjs", "esb-unused.cjs", "esb-other.cjs"];
    const names = namePackage(
      dir,
      files.map((f) => join(dir, f)),
      "g@1.0.0",
    );
    const exported = (id: string) => names.find((n) => n.id === id)?.exported;
    expect(exported("chunk.cjs#toAscii")).toBe(true);
    expect(names.find((n) => n.id === "chunk.cjs#strip")).toMatchObject({
      exported: true,
      exportedAs: ["stripTag"],
    });
    for (const n of ["logged", "loose", "valued", "other"])
      expect(exported(`chunk.cjs#${n}`), n).toBe(false);
    expect(exported("esb.cjs#patch")).toBe(true);
    expect(exported("esb.cjs#delta")).toBe(true);
    for (const f of ["esb-unused.cjs", "esb-other.cjs"]) {
      expect(exported(`${f}#patch`), f).toBe(false);
      expect(exported(`${f}#delta`), f).toBe(false);
    }
  });

  it("a definition exported under another name records it (querystringify, utf8)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-exported-as-"));
    writeFileSync(
      join(dir, "qs.js"),
      [
        "function querystring(q) { return q.split('&'); }",
        "function helper(x) { return x; }",
        "exports.parse = querystring;",
        "exports.helper = helper;",
        "",
      ].join("\n"),
    );
    // utf8's shape, its parameter read: a module-level name bound to the exports.
    writeFileSync(
      join(dir, "u.js"),
      [
        "var root = typeof exports === 'undefined' ? {} : exports;",
        "function utf8encode(s) { return unescape(encodeURIComponent(s)); }",
        "root.encode = utf8encode;",
        "",
      ].join("\n"),
    );
    // Assigned again: not certainly the exports.
    writeFileSync(
      join(dir, "v.js"),
      ["var root = exports;", "root = {};", "function f(s) { return s; }", "root.f = f;", ""].join(
        "\n",
      ),
    );
    const names = namePackage(
      dir,
      ["qs.js", "u.js", "v.js"].map((f) => join(dir, f)),
      "q@1.0.0",
    );
    const byId = (id: string) => names.find((n) => n.id === id);
    expect(byId("qs.js#querystring")).toMatchObject({ exported: true, exportedAs: ["parse"] });
    expect(byId("qs.js#helper")?.exportedAs).toBeUndefined();
    expect(byId("u.js#utf8encode")).toMatchObject({ exported: true, exportedAs: ["encode"] });
    expect(byId("v.js#f")?.exported).toBe(false);
    expect(renderName(byId("qs.js#querystring") as RootName)).toContain("(exported as parse)");
  });

  it("a function set on the module's exported object is exported under the property (papaparse)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-member-export-"));
    writeFileSync(
      join(dir, "papa.js"),
      [
        "var Papa = {};",
        "Papa.parse = CsvToJson;",
        "function CsvToJson(input) { return input.split(','); }",
        "function helper(x) { return x; }",
        "module.exports = Papa;",
        "",
      ].join("\n"),
    );
    // An object the module does not export exports nothing.
    writeFileSync(
      join(dir, "local.js"),
      [
        "var Papa = {};",
        "Papa.parse = CsvToJson;",
        "function CsvToJson(input) { return input.split(','); }",
        "module.exports = {};",
        "",
      ].join("\n"),
    );
    const names = namePackage(
      dir,
      ["papa.js", "local.js"].map((f) => join(dir, f)),
      "p@1.0.0",
    );
    const byId = (id: string) => names.find((n) => n.id === id);
    expect(byId("papa.js#CsvToJson")).toMatchObject({ exported: true, exportedAs: ["parse"] });
    expect(byId("papa.js#helper")?.exported).toBe(false);
    expect(byId("local.js#CsvToJson")?.exported).toBe(false);
  });

  it("a function member of an exported object literal is a root named by its key (#2348)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-literal-members-"));
    writeFileSync(
      join(dir, "a.js"),
      "module.exports = { add: function add(a, b) { return a + b; }, sub: (a, b) => a - b, n: 1 };\n",
    );
    writeFileSync(
      join(dir, "b.js"),
      [
        "var api = {",
        "  mul(a, b) { return a * b; },",
        "  self() { return this; },",
        "  args() { return arguments.length; },",
        "  *gen() { yield 1; },",
        "  renamed: function other() { return 1; },",
        "  replaced: function () { return 1; },",
        "};",
        "api.replaced = function () { return 2; };",
        "module.exports = api;",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "c.mjs"), "export default { div(a, b) { return a / b; } };\n");
    // A literal the module does not export: nothing.
    writeFileSync(join(dir, "d.js"), "var local = { f() { return 1; } };\nmodule.exports = {};\n");
    const files = ["a.js", "b.js", "c.mjs", "d.js"].map((f) => join(dir, f));
    const names = namePackage(dir, files, "o@1.0.0");
    const exported = (id: string) => names.find((n) => n.id === id)?.exported;
    expect(exported("a.js#add")).toBe(true);
    expect(exported("a.js#sub")).toBe(true);
    expect(exported("b.js#mul")).toBe(true);
    expect(exported("c.mjs#div")).toBe(true);
    // Its receiver, a method's arguments, a generator, another own name, an object not exported:
    // not roots.
    for (const id of ["b.js#self", "b.js#args", "b.js#gen", "b.js#renamed", "d.js#f"])
      expect(exported(id), id).toBeFalsy();
    // A key written again is the later function, the one the module exports (line 9), not the
    // literal's.
    expect(names.find((n) => n.id === "b.js#replaced")?.line).toBe(9);
  });

  it("a sequence of export assignments in one statement exports each (#2348: a minifier's)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-comma-exports-"));
    writeFileSync(
      join(dir, "min.cjs"),
      [
        '"use strict";',
        "function g(e) { return e * 2; }",
        "exports.double = g, exports.triple = function (e) { return e * 3; }, exports.n = 1;",
        "",
      ].join("\n"),
    );
    const names = namePackage(dir, [join(dir, "min.cjs")], "m@1.0.0");
    expect(names.find((n) => n.id === "min.cjs#g")).toMatchObject({
      exported: true,
      exportedAs: ["double"],
    });
    const triple = names.find((n) => n.id === "min.cjs#triple");
    expect(triple?.exported).toBe(true);
    // Its source is its own assignment, not the whole sequence.
    expect(triple?.end).toBeLessThan(
      readFileSync(join(dir, "min.cjs"), "utf8").indexOf("exports.n"),
    );
  });

  it("a function bound and exported in one chain is a root by its binding (#2348: uuid-validate)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-var-chain-"));
    writeFileSync(
      join(dir, "index.js"),
      [
        "module.exports = function (uuid) { return extractVersion(uuid) > 0; };",
        "var extractVersion = module.exports.version = function (uuid) {",
        "  return uuid.charAt(14) | 0;",
        "};",
        "",
      ].join("\n"),
    );
    const names = namePackage(dir, [join(dir, "index.js")], "u@1.0.0");
    expect(names.find((n) => n.id === "index.js#extractVersion")).toMatchObject({
      exported: true,
      exportedAs: ["version"],
      params: ["uuid"],
    });
    expect(names.find((n) => n.id === "index.js#index")?.callees).toEqual(["extractVersion"]);
  });

  it("a definition another module exports under another name records it (#2348: semver)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-reexport-as-"));
    mkdirSync(join(dir, "ranges"));
    writeFileSync(
      join(dir, "ranges", "simplify.js"),
      "module.exports = (versions, range) => versions.filter((v) => v !== range);\n",
    );
    writeFileSync(
      join(dir, "ranges", "same.js"),
      "module.exports = function same(a) { return a; };\n",
    );
    writeFileSync(
      join(dir, "index.js"),
      [
        "const simplifyRange = require('./ranges/simplify');",
        "const same = require('./ranges/same');",
        "module.exports = { simplifyRange, same };",
        "",
      ].join("\n"),
    );
    const names = namePackage(
      dir,
      [join(dir, "index.js"), join(dir, "ranges", "simplify.js"), join(dir, "ranges", "same.js")],
      "s@1.0.0",
    );
    expect(names.find((n) => n.id === "ranges/simplify.js#simplify")).toMatchObject({
      exported: true,
      exportedAs: ["simplifyRange"],
    });
    // Exported under its own name: nothing to record.
    expect(names.find((n) => n.id === "ranges/same.js#same")?.exportedAs).toBeUndefined();
  });

  it("an export through a rename or Rollup's interop is the function's (#2348: buffer-crc32)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-rollup-interop-"));
    writeFileSync(
      join(dir, "index.cjs"),
      [
        "'use strict';",
        "function getDefaultExportFromCjs (x) {",
        "  return x && x.__esModule && Object.prototype.hasOwnProperty.call(x, 'default') ? x['default'] : x;",
        "}",
        "function _crc(buf) { return buf.length; }",
        "function crc32() { return _crc.apply(null, arguments) + 1; }",
        "crc32.signed = function () { return _crc.apply(null, arguments); };",
        "var bufferCrc32 = crc32;",
        "const index = /*@__PURE__*/getDefaultExportFromCjs(bufferCrc32);",
        "module.exports = index;",
        "",
      ].join("\n"),
    );
    // A function given `__esModule` may be its `default`'s namespace: left as the value it is.
    writeFileSync(
      join(dir, "esm.cjs"),
      [
        "function getDefaultExportFromCjs (x) {",
        "  return x && x.__esModule && Object.prototype.hasOwnProperty.call(x, 'default') ? x['default'] : x;",
        "}",
        "function f() { return 1; }",
        "f.__esModule = true;",
        "const index = getDefaultExportFromCjs(f);",
        "module.exports = index;",
        "",
      ].join("\n"),
    );
    const names = namePackage(dir, [join(dir, "index.cjs"), join(dir, "esm.cjs")], "c@1.0.0");
    const exported = (id: string) => names.find((n) => n.id === id)?.exported;
    expect(exported("index.cjs#crc32")).toBe(true);
    expect(exported("index.cjs#signed")).toBe(true);
    expect(exported("index.cjs#index")).toBeFalsy();
    expect(exported("esm.cjs#f")).toBeFalsy();
    expect(exported("esm.cjs#index")).toBe(true);
  });

  it("a chain of export assignments exports every name in it (date-fns's format)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-chained-exports-"));
    writeFileSync(
      join(dir, "format.cjs"),
      [
        '"use strict";',
        "exports.format = exports.formatDate = format;",
        "function pad(n) { return String(n).padStart(2, '0'); }",
        "function format(date) { return date.getFullYear() + '-' + pad(date.getMonth() + 1); }",
        "",
      ].join("\n"),
    );
    const names = namePackage(dir, [join(dir, "format.cjs")], "d@1.0.0");
    expect(names.find((n) => n.id === "format.cjs#format")).toMatchObject({
      exported: true,
      callees: ["pad"],
    });
    expect(names.find((n) => n.id === "format.cjs#pad")?.exported).toBe(false);
  });

  it("Babel's anonymous `exports.default = function` is named after its file (NAMES_VERSION 6)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-babel-default-"));
    writeFileSync(
      join(dir, "plugin.js"),
      [
        '"use strict";',
        "exports.__esModule = true;",
        "exports.default = function (_ref) { return { name: _ref.name }; };",
        'module.exports = exports["default"];',
        "",
      ].join("\n"),
    );
    const names = namePackage(dir, [join(dir, "plugin.js")], "p@1.0.0");
    expect(names.find((n) => n.id === "plugin.js#plugin")?.exported).toBe(true);
    // `default` binds nothing: no root is named so.
    expect(names.find((n) => n.name === "default")).toBeUndefined();
  });

  it("Babel's trailer `var _default = exports.default = loader` exports `loader` (NAMES_VERSION 6)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-babel-trailer-"));
    writeFileSync(
      join(dir, "index.js"),
      [
        '"use strict";',
        "exports.default = void 0;",
        "async function loader(content) { return content; }",
        "var _default = exports.default = loader;",
        "module.exports = exports.default;",
        "",
      ].join("\n"),
    );
    const names = namePackage(dir, [join(dir, "index.js")], "l@1.0.0");
    expect(names.find((n) => n.id === "index.js#loader")?.exported).toBe(true);
  });
});

describe("Babel's default export of an object literal (#2128, NAMES_VERSION 6)", () => {
  it("is a value named after its file", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-babel-preset-"));
    writeFileSync(
      join(dir, "preset.js"),
      [
        '"use strict";',
        "exports.__esModule = true;",
        'var _a = require("./a");',
        "exports.default = { plugins: [_a], env: { development: {} } };",
        'module.exports = exports["default"];',
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "a.js"), "module.exports = function a() { return 1; };\n");
    const names = namePackage(dir, [join(dir, "preset.js"), join(dir, "a.js")], "p@1.0.0");
    expect(names.find((n) => n.id === "preset.js#preset")?.exported).toBe(true);
  });
});

describe("a file that is one immediately called function (#2128, NAMES_VERSION 8)", () => {
  it("is named as its statements, at the file's offsets", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-iife-"));
    const source = [
      ";(function () {",
      "  var FACTOR = 3;",
      "  function scale(x) { return x * FACTOR; }",
      "  function scaleAll(xs) { return xs.map(scale).join(','); }",
      "  module.exports = { scaleAll: scaleAll };",
      "}.call(this));",
      "",
    ].join("\n");
    writeFileSync(join(dir, "lib.js"), source);
    const names = namePackage(dir, [join(dir, "lib.js")], "p@1.0.0");
    const root = names.find((n) => n.id === "lib.js#scaleAll");
    expect(root?.exported).toBe(true);
    expect(root?.closureKeys.some((k) => k.endsWith("#scale"))).toBe(true);
    // Its source is the file's slice at its offsets, as the shave cuts it.
    expect(source.slice(root?.offset, root?.end)).toMatch(/^function scaleAll\(xs\)/);
    expect(root?.line).toBe(4);
  });
});

describe("a file that is one immediately called function with parameters (#2348)", () => {
  it("is named at the file's offsets", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-iife-params-"));
    const source = [
      "(function (root) {",
      "  'use strict';",
      "  function scale(x) { return x * 3; }",
      "  const lib = { scale: scale };",
      "  module.exports = lib;",
      "}(this));",
      "",
    ].join("\n");
    writeFileSync(join(dir, "lib.js"), source);
    const names = namePackage(dir, [join(dir, "lib.js")], "p@1.0.0");
    const root = names.find((n) => n.id === "lib.js#scale");
    expect(source.slice(root?.offset, root?.end)).toMatch(/^function scale\(x\)/);
    expect(root?.line).toBe(3);
  });
});

describe("why an entry gives no root (#2128)", () => {
  it("it exports nothing: a polyfill", () => {
    expect(noRootReason('require("core-js/shim");\nrequire("regenerator-runtime");\n')).toMatch(
      /^it exports nothing/,
    );
  });

  it("its top level is one wrapper call: a bundler's bootstrap", () => {
    expect(
      noRootReason(
        "/******/ (() => {\n  var __webpack_modules__ = {};\n  module.exports = {};\n})();\n",
      ),
    ).toMatch(/one call of a function written there/);
  });

  it("what it exports is no function or named value: an object literal", () => {
    expect(
      noRootReason(
        '"use strict";\nexports.default = { presets: [1] };\nmodule.exports = exports.default;\n',
      ),
    ).toMatch(/no function or named value/);
  });
});

describe("TypeScript's inline helpers are roots where their binding is certainly the function (#2348)", () => {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-ts-helpers-"));
  const write = (file: string, lines: string[]): string => {
    writeFileSync(join(dir, file), lines.join("\n"));
    return join(dir, file);
  };
  const helper =
    "var __clamp = (this && this.__clamp) || function (x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; };";
  const names = (file: string) => namePackage(dir, [file], "helpers@1.0.0").map((r) => r.name);

  it("names a helper at the module's top, before anything may write its exports", () => {
    const file = write("top.js", [
      '"use strict";',
      // `__extends`' immediately called function writes nothing of the module's.
      "var __extends = (this && this.__extends) || (function () { return function (d, b) { d.b = b; }; })();",
      helper,
      'Object.defineProperty(exports, "__esModule", { value: true });',
      "function clampAll(xs) { return xs.map(function (x) { return __clamp(x, 0, 10); }); }",
      "exports.clampAll = clampAll;",
    ]);
    expect(names(file)).toEqual(expect.arrayContaining(["__clamp", "clampAll"]));
    // Its right side is no function: still not a root.
    expect(names(file)).not.toContain("__extends");
  });

  it("refuses one where the exports may already hold the name (refuse, do not guess)", () => {
    // After a statement that writes the exports.
    expect(
      names(
        write("late.js", [
          'Object.defineProperty(exports, "__esModule", { value: true });',
          helper,
        ]),
      ),
    ).not.toContain("__clamp");
    // After a function that names them, which something may call.
    expect(
      names(write("fn.js", ["function set() { exports.__clamp = 1; }", "set();", helper])),
    ).not.toContain("__clamp");
    // A name every object inherits.
    expect(
      names(
        write("proto.js", [
          "var hasOwnProperty = (this && this.hasOwnProperty) || function (o, k) { return k in o; };",
        ]),
      ),
    ).not.toContain("hasOwnProperty");
  });
});
