// SPDX-License-Identifier: Apache-2.0
// A root's declarations record read from its package's declaration (DEC-CONTRACT-DECLARATIONS-001):
// written for a generic or package-typed declaration, none for one naming only TypeScript's types,
// and refused with a reason where it cannot be written exactly.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declarationsRefusal } from "@yakcc/contracts";
import { describe, expect, it } from "vitest";
import { declaredRecords } from "./declarations-record.js";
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
  return declaredRecords(dir, namePackage(dir, [join(dir, "index.js")], "p@1.0.0"));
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
