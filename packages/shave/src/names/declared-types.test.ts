// SPDX-License-Identifier: Apache-2.0
// A JavaScript root typed from its package's own declarations (DEC-SHAVE-DECLARED-TYPES-001).
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSpecYak } from "@yakcc/contracts";
import { describe, expect, it } from "vitest";
import {
  type DeclaredSignature,
  declaredDocs,
  declaredSignatures,
  overloadUnion,
  typedRootSource,
  withDeclaration,
} from "./declared-types.js";
import { rootImplementations } from "./root-graphs.js";
import { namePackage, renderName } from "./root-names.js";

const sig = (
  params: [string | undefined, boolean?, boolean?][],
  returns?: string,
): DeclaredSignature => ({
  params: params.map(([type, optional = false, rest = false]) => ({ type, optional, rest })),
  returns,
});

function pkg(files: Record<string, string>, json: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-declared-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "p", version: "1.0.0", ...json }),
  );
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}

describe("typedRootSource", () => {
  it("writes each declared parameter type and the return into a function declaration", () => {
    expect(
      typedRootSource(
        "function pad(s, n) { return s.padStart(n); }",
        "pad",
        sig([["string"], ["number"]], "string"),
      ),
    ).toBe("function pad(s: string, n: number): string { return s.padStart(n); }");
  });

  it("an optional parameter takes `?`, one with a default keeps it, and `any` stays untyped", () => {
    expect(
      typedRootSource(
        "const f = function (a, b = 1, c) { return a; };",
        "f",
        sig([["string"], ["number", true], [undefined, true]], undefined),
      ),
    ).toBe("const f = function (a: string, b: number = 1, c) { return a; };");
    expect(
      typedRootSource("exports.g = (x, o) => x;", "g", sig([["number"], ["Options", true]])),
    ).toBe("exports.g = (x: number, o?: Options) => x;");
  });

  it("an arrow's bare parameter takes parentheses", () => {
    expect(typedRootSource("const h = x => x + 1;", "h", sig([["number"]], "number"))).toBe(
      "const h = (x: number): number => x + 1;",
    );
  });

  it("refuses what does not correspond: more parameters, rest against plain, a required one unnamed, typed source", () => {
    expect(
      typedRootSource("function f(a, b) { return a; }", "f", sig([["string"]])),
    ).toBeUndefined();
    expect(
      typedRootSource("function f(...a) { return a; }", "f", sig([["string[]"]])),
    ).toBeUndefined();
    expect(
      typedRootSource("function f(a) { return arguments[1]; }", "f", sig([["string"], ["number"]])),
    ).toBeUndefined();
    expect(
      typedRootSource("function f(a: number) { return a; }", "f", sig([["string"]])),
    ).toBeUndefined();
  });
});

describe("declaredSignatures", () => {
  it("reads a declaration beside the file, by the root's name and by `export default function`", () => {
    const dir = pkg({
      "index.js":
        "export default function prettyBytes(n, o) { return String(n); }\nexport function two(a) { return a; }\n",
      "index.d.ts":
        "export type Options = { space?: boolean };\nexport default function prettyBytes(n: number, o?: Options): string;\nexport declare function two(a: string): string;\n",
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const sigs = declaredSignatures(dir, names);
    expect(sigs.get("index.js#prettyBytes")).toEqual(
      sig([["number"], ["{ space?: boolean; }", true]], "string"),
    );
    expect(sigs.get("index.js#two")).toEqual(sig([["string"]], "string"));
  });

  it("reads `export =` for a CommonJS module, and `@types/<name>` beside a package that ships none", () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-declared-nm-"));
    const nm = join(root, "node_modules");
    mkdirSync(join(nm, "bytes"), { recursive: true });
    mkdirSync(join(nm, "@types", "bytes"), { recursive: true });
    writeFileSync(
      join(nm, "bytes", "package.json"),
      JSON.stringify({ name: "bytes", version: "3.1.2" }),
    );
    writeFileSync(
      join(nm, "bytes", "index.js"),
      "module.exports = bytes;\nfunction bytes(v) { return v; }\n",
    );
    writeFileSync(
      join(nm, "@types", "bytes", "package.json"),
      JSON.stringify({ name: "@types/bytes", types: "index.d.ts" }),
    );
    writeFileSync(
      join(nm, "@types", "bytes", "index.d.ts"),
      "declare function bytes(v: number): string;\nexport = bytes;\n",
    );
    const dir = join(nm, "bytes");
    const names = namePackage(dir, [join(dir, "index.js")], "bytes@3.1.2");
    expect(declaredSignatures(dir, names).get("index.js#bytes")).toEqual(
      sig([["number"]], "string"),
    );
  });

  it("declares a function a bundler put in a chunk by the declared entry that re-exports it (#1667)", () => {
    // @magikmaker/email-validator's layout: the function is in a hashed chunk, which no declaration
    // pairs with; each entry re-exports it by name and is declared.
    const dir = pkg(
      {
        "dist/canonical-X1.cjs":
          "function stripPlusTag(local) { return local.split('+')[0]; }\nfunction other(a) { return a; }\nObject.defineProperty(exports, \"stripPlusTag\", {\n\tenumerable: true,\n\tget: function() {\n\t\treturn stripPlusTag;\n\t}\n});\nexports.other = other;\n",
        "dist/index.cjs":
          'const require_canonical = require("./canonical-X1.cjs");\nexports.stripPlusTag = require_canonical.stripPlusTag;\n',
        "dist/index.d.cts": "export declare function stripPlusTag(local: string): string;\n",
        "dist/canonical-X2.js":
          "function stripPlusTag(local) { return local.split('+')[0]; }\nexport { stripPlusTag as s };\n",
        "dist/index.js":
          'import { s as stripPlusTag } from "./canonical-X2.js";\nexport { stripPlusTag };\n',
        "dist/index.d.ts": "export declare function stripPlusTag(local: string): string;\n",
      },
      { main: "./dist/index.cjs", types: "./dist/index.d.ts" },
    );
    const names = namePackage(
      dir,
      [join(dir, "dist/canonical-X1.cjs"), join(dir, "dist/canonical-X2.js")],
      "p@1.0.0",
    );
    const sigs = declaredSignatures(dir, names);
    expect(sigs.get("dist/canonical-X1.cjs#stripPlusTag")).toEqual(sig([["string"]], "string"));
    expect(sigs.get("dist/canonical-X2.js#stripPlusTag")).toEqual(sig([["string"]], "string"));
    // What no declared entry re-exports stays undeclared.
    expect(sigs.has("dist/canonical-X1.cjs#other")).toBe(false);
  });

  it("writes a type the package declares as its structure, and TypeScript's own by name", () => {
    const dir = pkg({
      "index.js": [
        "export function wall(t, tz, xs, by, cb) { return t; }",
        "export function names(list) { return list; }",
        "export function kept(a, b, c) { return a; }",
        "",
      ].join("\n"),
      "index.d.ts": [
        "interface IWallTime { year: number; readonly month: number; label?: string }",
        "interface ITimeZone { getOffset(instant: number): number }",
        "type Jitter = 'none' | 'full' | { kind: 'pct'; pct: number };",
        "export declare function wall(t: IWallTime, tz: ITimeZone, xs: IWallTime[], by: Record<string, Jitter>, cb?: (d: Date) => void): IWallTime & { weekday: number };",
        "export declare function names(list: readonly string[]): string[] | null;",
        "declare class Token { value: string }",
        "interface Tree { child?: Tree }",
        "declare enum Mode { A, B }",
        "export declare function kept(a: Token, b: Tree, c: Mode): Uint8Array;",
        "",
      ].join("\n"),
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const sigs = declaredSignatures(dir, names);
    const wall = "{ year: number; readonly month: number; label?: string; }";
    expect(sigs.get("index.js#wall")).toEqual(
      sig(
        [
          [wall],
          ["{ getOffset: (instant: number) => number; }"],
          [`${wall}[]`],
          ['Record<string, "none" | "full" | { kind: "pct"; pct: number; }>'],
          ["(d: Date) => void", true],
        ],
        `${wall} & { weekday: number; }`,
      ),
    );
    // TypeScript's own library is read: an array is an array, not `{}`.
    expect(sigs.get("index.js#names")).toEqual(sig([["readonly string[]"]], "string[] | null"));
    // A class or an enum (nominal) and a type that refers to itself keep their names.
    expect(sigs.get("index.js#kept")).toEqual(
      sig([["Token"], ["Tree"], ["Mode"]], "Uint8Array<ArrayBufferLike>"),
    );
  });

  it("types overloads as their implementation, and leaves generics and undeclared files alone", () => {
    const dir = pkg({
      "index.js": "export function o(a) { return a; }\nexport function g(a) { return a; }\n",
      "index.d.ts":
        "export declare function o(a: string): string;\nexport declare function o(a: number): number;\nexport declare function g<T>(a: T): T;\n",
      "lib/other.js": "export function z(a) { return a; }\n",
    });
    const names = namePackage(dir, [join(dir, "index.js"), join(dir, "lib/other.js")], "p@1.0.0");
    const sigs = declaredSignatures(dir, names);
    expect([...sigs.keys()]).toEqual(["index.js#o"]);
    expect(sigs.get("index.js#o")).toEqual({
      ...sig([["string | number"]], "string | number"),
      overloads: [sig([["string"]], "string"), sig([["number"]], "number")],
    });
  });
});

describe("overloadUnion", () => {
  it("takes each position's union, optional where an overload lacks it, and the returns' union", () => {
    // react-native-uuid's v6ToV1, and the shape of diff's diffChars.
    const v6ToV1 = [sig([["string"]], "string"), sig([["ArrayLike<number>"]], "Uint8Array")];
    expect(overloadUnion(v6ToV1)).toEqual({
      ...sig([["string | ArrayLike<number>"]], "string | Uint8Array"),
      overloads: v6ToV1,
    });
    expect(
      overloadUnion([
        sig([["string"], ["string"], ["Callback"]], "undefined"),
        sig([["string"], ["string"], ["Options", true]], "Change[]"),
        sig([["string"]], "Change[] | undefined"),
      ]),
    ).toMatchObject(
      sig([["string"], ["string", true], ["Callback | Options", true]], "undefined | Change[]"),
    );
  });

  it("splits unions at the top level only, wraps a function type, and keeps an untyped position untyped", () => {
    expect(
      overloadUnion([
        sig([["Map<string, number | string>"], ["(e: Error) => void"]], '"a|b" | null'),
        sig([["number[]"], [undefined]], "null | { x?: number; }"),
      ]),
    ).toEqual(
      // An overload with an untyped parameter: no overloads to state.
      sig(
        [["Map<string, number | string> | number[]"], [undefined]],
        '"a|b" | null | ({ x?: number; })',
      ),
    );
  });

  it("gives none where the overloads differ in a rest parameter or one cannot be read", () => {
    expect(overloadUnion([sig([["string"]]), sig([["string[]", false, true]])])).toBeNull();
    expect(overloadUnion([sig([["string"]]), null])).toBeNull();
  });
});

describe("a declared root's contract and graph", () => {
  it("states the declared types, and a declared primitive lifts as one", () => {
    const dir = pkg({
      "index.js": "export function pad(s, n) { return s + n; }\n",
      "index.d.ts": "export declare function pad(s: string, n: number): string;\n",
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const defs = names.map((n) => ({ name: n, source: "function pad(s, n) { return s + n; }" }));
    const sigs = declaredSignatures(dir, names);
    const [plain] = rootImplementations(defs);
    const [typed] = rootImplementations(defs, [], undefined, (id) => sigs.get(id));
    const spec = JSON.parse(new TextDecoder().decode(typed?.row.specCanonicalBytes));
    expect(spec.inputs.map((p: { type: string }) => p.type)).toEqual(["string", "number"]);
    // `s + n` of declared primitives converts no object: another graph than the untyped one.
    expect(typed?.row.graphRoot).not.toBe(plain?.row.graphRoot);
  });

  it("states an overloaded root's overloads, in order, and its implementation's union (#2348)", () => {
    const dir = pkg({
      "index.js": "export function conv(u) { return typeof u === 'string' ? [1] : 'x'; }\n",
      "index.d.ts":
        "export declare function conv(u: string): number[];\nexport declare function conv(u: ArrayLike<number>, base?: number): string;\n",
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const defs = names.map((n) => ({
      name: n,
      source: "function conv(u) { return typeof u === 'string' ? [1] : 'x'; }",
    }));
    const sigs = declaredSignatures(dir, names);
    const [typed] = rootImplementations(defs, [], undefined, (id) => sigs.get(id));
    const spec = JSON.parse(new TextDecoder().decode(typed?.row.specCanonicalBytes));
    expect(spec.inputs.map((p: { type: string }) => p.type)).toEqual([
      "string | ArrayLike<number>",
    ]);
    expect(spec.outputs.map((p: { type: string }) => p.type)).toEqual(["number[] | string"]);
    expect(spec.overloads).toEqual([
      { inputs: [{ type: "string" }], output: "number[]" },
      {
        inputs: [{ type: "ArrayLike<number>" }, { type: "number", optional: true }],
        output: "string",
      },
    ]);
    expect(() => validateSpecYak(spec)).not.toThrow();
  });

  it("states a declared interface as its structure", () => {
    const dir = pkg({
      "index.js": "export function total(w) { return w.year * 12 + w.month; }\n",
      "index.d.ts":
        "interface IWallTime { year: number; month: number }\nexport declare function total(w: IWallTime): number;\n",
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const defs = names.map((n) => ({
      name: n,
      source: "function total(w) { return w.year * 12 + w.month; }",
    }));
    const sigs = declaredSignatures(dir, names);
    const [typed] = rootImplementations(defs, [], undefined, (id) => sigs.get(id));
    const spec = JSON.parse(new TextDecoder().decode(typed?.row.specCanonicalBytes));
    expect(spec.inputs.map((p: { type: string }) => p.type)).toEqual([
      "{ year: number; month: number; }",
    ]);
    expect(spec.outputs.map((p: { type: string }) => p.type)).toEqual(["number"]);
  });
});

describe("a contract's overloads", () => {
  it("are refused unless two or more, each typed parameters and a return", () => {
    const base = {
      name: "f",
      inputs: [],
      outputs: [],
      preconditions: [],
      postconditions: [],
      invariants: [],
      effects: [],
      level: "L0",
    };
    const one = { inputs: [{ type: "string" }], output: "string" };
    expect(() => validateSpecYak({ ...base, overloads: [one] })).toThrow(/two or more/);
    expect(() => validateSpecYak({ ...base, overloads: [one, { inputs: [] }] })).toThrow(/output/);
    expect(() =>
      validateSpecYak({ ...base, overloads: [one, { inputs: [{ type: "" }], output: "x" }] }),
    ).toThrow(/type/);
    expect(() =>
      validateSpecYak({
        ...base,
        overloads: [one, { inputs: [{ type: "x", optional: false }], output: "x" }],
      }),
    ).toThrow(/optional/);
    const two = [one, { inputs: [{ type: "number", rest: true }], output: "number" }];
    expect(validateSpecYak({ ...base, overloads: two }).overloads).toEqual(two);
  });
});

describe("a root's name as its declaration describes it (#1309)", () => {
  it("takes the declaration's JSDoc summary, parameter names and types where the source has none", () => {
    const dir = pkg({
      "index.js": 'export function format(e, t) { return String(e) + (t ? " bytes" : "B"); }\n',
      "index.d.ts":
        "/**\n * Formats the byte count to a human-readable size string.\n * @param bytes the count\n */\nexport declare function format(bytes: number, long?: boolean): string;\n",
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const n = names.find((x) => x.id === "index.js#format");
    expect(n?.doc).toBeNull();
    const docs = declaredDocs(dir, names);
    expect(docs.get("index.js#format")).toEqual({
      params: ["bytes", "long"],
      doc: "Formats the byte count to a human-readable size string.",
    });
    const named = withDeclaration(
      n as NonNullable<typeof n>,
      declaredSignatures(dir, names).get("index.js#format"),
      docs.get("index.js#format"),
    );
    expect(named.params).toEqual(["bytes", "long"]);
    expect(named.types?.params[0]).toBe("number");
    expect(named.types?.returns).toBe("string");
    const rendered = renderName(named);
    expect(rendered).toContain("format(bytes: number, long: ");
    expect(rendered).toContain("\nFormats the byte count to a human-readable size string.");
  });

  it("keeps the source's own JSDoc and names where the declaration does not correspond", () => {
    const dir = pkg({
      "index.js": "/** Pads it. */\nexport function pad(s, n, c) { return s.padStart(n, c); }\n",
      "index.d.ts":
        "/** Other words. */\nexport declare function pad(s: string, n: number): string;\n",
    });
    const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
    const n = names.find((x) => x.id === "index.js#pad") as (typeof names)[number];
    const named = withDeclaration(
      n,
      declaredSignatures(dir, names).get(n.id),
      declaredDocs(dir, names).get(n.id),
    );
    expect(named.doc).toBe(n.doc);
    expect(named.params).toEqual(["s", "n", "c"]);
  });
});
