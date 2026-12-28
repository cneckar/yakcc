// SPDX-License-Identifier: Apache-2.0
// A root's declarations record read from its package's declaration (DEC-CONTRACT-DECLARATIONS-001):
// written for a generic or package-typed declaration, none for one naming only TypeScript's types,
// and refused with a reason where it cannot be written exactly.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declarationsRefusal } from "@yakcc/contracts";
import { describe, expect, it } from "vitest";
import { type ContractSurface, declaredRecords } from "./declarations-record.js";
import { namePackage } from "./root-names.js";

function pkg(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-declrec-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}

const records = (js: string, dts: string, extra: Record<string, string> = {}) => {
  const dir = pkg({ "index.js": js, "index.d.ts": dts, ...extra });
  const files = ["index.js", ...Object.keys(extra).filter((f) => /^[^/]+\.js$/.test(f))];
  return declaredRecords(
    dir,
    namePackage(
      dir,
      files.map((f) => join(dir, f)),
      "p@1.0.0",
    ),
  );
};

describe("declaredRecords (DEC-CONTRACT-DECLARATIONS-001)", () => {
  it("writes a generic signature and the declarations it names, closed, dependencies first", () => {
    const r = records(
      "export function insert(state, node) { return state; }\nexport function len(s) { return s.length; }\n",
      [
        "/** A graph. */",
        "export interface DagRaw<N, K> { nodes: N[]; edges: Edge<K>[]; opts: Options }",
        "interface Edge<K> { from: K; to: K }",
        "export type Options = { strict?: boolean };",
        "export declare function insert<N, K>(state: DagRaw<N, K>, node: N): DagRaw<N, K>;",
        "export declare function len(s: string): number;",
      ].join("\n"),
    );
    expect(r.get("index.js#insert")).toEqual({
      record: {
        signature: ["<N, K>(state: DagRaw<N, K>, node: N) => DagRaw<N, K>"],
        declarations: [
          "interface Edge<K> { from: K; to: K }",
          "type Options = { strict?: boolean };",
          "interface DagRaw<N, K> { nodes: N[]; edges: Edge<K>[]; opts: Options }",
        ].join("\n"),
        source: "index.d.ts",
      },
    });
    // Only TypeScript's own types: no record is needed.
    expect(r.has("index.js#len")).toBe(false);
    // And it is one the receive check stores against a contract that leaves the types unstated.
    const rec = r.get("index.js#insert");
    expect(
      rec !== undefined && "record" in rec
        ? declarationsRefusal(rec.record, {
            inputs: [{ type: "unknown" }, { type: "unknown" }],
            outputs: [{ type: "unknown" }],
          })
        : "none",
    ).toBeUndefined();
  });

  it("writes a declared class as `declare class`, and an optional parameter with its ?", () => {
    const r = records(
      "export function area(s, scale) { return 1; }\n",
      "export declare class Shape { w: number; h: number; area(): number }\nexport declare function area(s: Shape, scale?: number): number;\n",
    );
    expect(r.get("index.js#area")).toEqual({
      record: {
        signature: ["(s: Shape, scale?: number) => number"],
        declarations: "declare class Shape { w: number; h: number; area(): number }",
        source: "index.d.ts",
      },
    });
  });

  it("writes a namespace's type by its own name, and keeps the type of a value TypeScript declares", () => {
    const r = records(
      "export function f(m, b) { return 1; }\n",
      "declare namespace NS { interface T { a: number } }\nexport declare function f(m: NS.T, b: typeof Uint8Array.of): number;\n",
    );
    expect(r.get("index.js#f")).toEqual({
      record: {
        signature: ["(m: T, b: typeof Uint8Array.of) => number"],
        declarations: "interface T { a: number }",
        source: "index.d.ts",
      },
    });
  });

  it("writes an overloaded function's overloads in their declared order", () => {
    const r = records(
      "export function bytes(v, o) { return 1; }\n",
      "interface BytesOptions { unit?: string }\nexport declare function bytes(value: number, options?: BytesOptions): string | null;\nexport declare function bytes(value: string): number | null;\n",
    );
    expect(r.get("index.js#bytes")).toEqual({
      record: {
        signature: [
          "(value: number, options?: BytesOptions) => string | null",
          "(value: string) => number | null",
        ],
        declarations: "interface BytesOptions { unit?: string }",
        source: "index.d.ts",
      },
    });
  });

  it.each([
    [
      "an enum",
      "export declare enum Mode { A, B }\nexport declare function f(m: Mode): number;",
      /enum Mode has a value at run time/,
    ],
    [
      "the type of a value",
      "declare const x: { a: number };\nexport declare function f(m: typeof x): number;",
      /type of a value/,
    ],
    [
      "a type from another package",
      'import type { Other } from "other";\nexport declare function f(m: Other): number;',
      /another package|not declared/,
    ],
    [
      "an overloaded generic",
      "export declare function f<T>(m: T): T;\nexport declare function f(m: string, n: number): string;",
      /overloaded generic/,
    ],
  ])("refuses %s, with its reason", (_what, dts, why) => {
    const r = records("export function f(m) { return 1; }\n", dts, {
      "node_modules/other/package.json": JSON.stringify({ name: "other", types: "index.d.ts" }),
      "node_modules/other/index.d.ts": "export interface Other { a: number }",
    });
    const got = r.get("index.js#f");
    expect(got !== undefined && "refused" in got ? got.refused : got).toMatch(why);
  });
});

// The steward's 20:45 and 21:45 rulings on #1667 (12-27): a record wherever the declared signature
// differs from the contract's surface, names included; a TypeScript source's own types and inferred
// returns; a library type in a namespace by its own name; Babel's getter re-exports.
describe("declaredRecords, widened (DEC-CONTRACT-DECLARATIONS-001, 12-27 20:45)", () => {
  const surface = (inputs: { name: string; type: string; optional?: boolean }[], output: string) =>
    ({ inputs, output }) as ContractSurface;

  it("writes a plain declaration whose names differ from the contract's, and none where they agree", () => {
    const dir = pkg({
      "index.js":
        "export function v1(str) { return true; }\nexport function v2(str) { return true; }\n",
      "index.d.ts":
        "export declare function v1(value: string): boolean;\nexport declare function v2(str: string): boolean;\n",
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const of = (id: string) => surface([{ name: "str", type: "string" }], "boolean");
    const r = declaredRecords(dir, names, of);
    expect(r.get("index.js#v1")).toEqual({
      record: { signature: ["(value: string) => boolean"], declarations: "", source: "index.d.ts" },
      plain: true,
    });
    expect(r.has("index.js#v2")).toBe(false);
    // Without the contract's surface, as before: none.
    expect(declaredRecords(dir, names).has("index.js#v1")).toBe(false);
  });

  it("writes an optional parameter the contract has required, and leaves a plain declaration it cannot write out", () => {
    const dir = pkg({
      "index.js":
        "export function f(arr, offset) { return ''; }\nexport function g(a) { return 1; }\n",
      "index.d.ts":
        "export declare function f(arr: Uint8Array, offset?: number): string;\nexport declare function g(this: Window, a: number): number;\n",
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const r = declaredRecords(dir, names, (id) =>
      id.endsWith("#f")
        ? surface(
            [
              { name: "arr", type: "Uint8Array" },
              { name: "offset", type: "number" },
            ],
            "string",
          )
        : surface([{ name: "a", type: "number" }], "number"),
    );
    expect(r.get("index.js#f")).toMatchObject({
      record: { signature: ["(arr: Uint8Array, offset?: number) => string"] },
    });
    // A `this` type: a plain declaration that cannot be written is no record and no refusal.
    expect(r.has("index.js#g")).toBe(false);
  });

  it("reads a TypeScript source as its own declaration: its types, a default's type and an inferred return", () => {
    const dir = pkg({
      "src/types.ts":
        "export type Seed64 = number | bigint;\nexport interface State { seed: Seed64; n: number }\n",
      "src/hash.ts": [
        'import type { Seed64, State } from "./types.js";',
        "export function seedHigh(seed: Seed64): number { return Number(seed) >>> 0; }",
        "export function make(seed = 0) { const s: State = { seed, n: 0 }; return s; }",
        "export function noJitter(delay: number) { return delay; }",
        "export function same(delay: number): number { return delay; }",
        "export function loose(x) { return x; }",
        "export function anyOut(x: string) { return JSON.parse(x); }",
      ].join("\n"),
    });
    const names = namePackage(dir, [join(dir, "src/hash.ts")], "p@1.0.0");
    const r = declaredRecords(dir, names, (id) =>
      id.endsWith("#same") || id.endsWith("#noJitter")
        ? surface([{ name: "delay", type: "number" }], id.endsWith("#same") ? "number" : "unknown")
        : id.endsWith("#loose") || id.endsWith("#anyOut")
          ? surface([{ name: "x", type: "unknown" }], "unknown")
          : undefined,
    );
    expect(r.get("src/hash.ts#seedHigh")).toEqual({
      record: {
        signature: ["(seed: Seed64) => number"],
        declarations: "type Seed64 = number | bigint;",
        source: "src/hash.ts",
      },
    });
    expect(r.get("src/hash.ts#make")).toEqual({
      record: {
        signature: ["(seed?: number) => State"],
        declarations: "type Seed64 = number | bigint;\ninterface State { seed: Seed64; n: number }",
        source: "src/hash.ts",
      },
    });
    // The inferred return, where the contract states none.
    expect(r.get("src/hash.ts#noJitter")).toMatchObject({
      record: { signature: ["(delay: number) => number"] },
      plain: true,
    });
    // As the contract states it: none.
    expect(r.has("src/hash.ts#same")).toBe(false);
    // An unannotated parameter, an inferred `any`: no record.
    expect(r.has("src/hash.ts#loose")).toBe(false);
    expect(r.has("src/hash.ts#anyOut")).toBe(false);
  });

  it("writes a library type in a namespace by its own name, declared as its alias, and keeps a generic one", () => {
    const r = records(
      "export function leadingWs(s, seg) { return s; }\nexport function fmt(n, f) { return ''; }\n",
      [
        "export declare function leadingWs(string: string, segmenter?: Intl.Segmenter): string;",
        "export interface Opts { f: Intl.NumberFormatOptions; m: Intl.ResolvedCollatorOptions[] }",
        "export declare function fmt(n: number, o: Opts): string;",
      ].join("\n"),
    );
    const rec = r.get("index.js#leadingWs");
    expect(rec).toEqual({
      record: {
        signature: ["(string: string, segmenter?: Segmenter) => string"],
        declarations: "type Segmenter = Intl.Segmenter;",
        source: "index.d.ts",
      },
    });
    // The receive check stores it against a contract that names the type by its own name.
    expect(
      rec !== undefined && "record" in rec
        ? declarationsRefusal(rec.record, {
            inputs: [{ type: "string" }, { type: "Segmenter", optional: true }],
            outputs: [{ type: "string" }],
          })
        : "none",
    ).toBeUndefined();
    expect(r.get("index.js#fmt")).toMatchObject({
      record: {
        declarations: [
          "type NumberFormatOptions = Intl.NumberFormatOptions;",
          "type ResolvedCollatorOptions = Intl.ResolvedCollatorOptions;",
          "interface Opts { f: NumberFormatOptions; m: ResolvedCollatorOptions[] }",
        ].join("\n"),
      },
    });
  });

  it("follows a Babel entry's getter re-export to the file whose default it is, and no other", () => {
    const r = records(
      [
        '"use strict";',
        'Object.defineProperty(exports, "detailedDiff", { enumerable: true, get: function () { return _detailed.default; } });',
        'Object.defineProperty(exports, "other", { enumerable: true, get: function () { return _detailed.other; } });',
        'var _detailed = _interopRequireDefault(require("./detailed.js"));',
        "function _interopRequireDefault(obj) { return obj && obj.__esModule ? obj : { default: obj }; }",
      ].join("\n"),
      [
        "export interface DetailedDiff { added: object; deleted: object }",
        "export function detailedDiff(originalObj: object, updatedObj: object): DetailedDiff;",
        "export function other(x: object): DetailedDiff;",
      ].join("\n"),
      {
        "detailed.js": [
          '"use strict";',
          "exports.default = void 0;",
          "const detailedDiff = (lhs, rhs) => ({ added: lhs, deleted: rhs });",
          "const helper = (x) => ({ added: x, deleted: x });",
          "var _default = detailedDiff;",
          "exports.default = _default;",
          "exports.helper = helper;",
        ].join("\n"),
      },
    );
    expect(r.get("detailed.js#detailedDiff")).toEqual({
      record: {
        signature: ["(originalObj: object, updatedObj: object) => DetailedDiff"],
        declarations: "interface DetailedDiff { added: object; deleted: object }",
        source: "index.d.ts",
      },
    });
    // `helper` is exported, but no getter re-exports it under a declared name.
    expect(r.has("detailed.js#helper")).toBe(false);
  });
});
