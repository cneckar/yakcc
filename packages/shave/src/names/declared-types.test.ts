// SPDX-License-Identifier: Apache-2.0
// A JavaScript root typed from its package's own declarations (DEC-SHAVE-DECLARED-TYPES-001).
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type DeclaredSignature, declaredSignatures, typedRootSource } from "./declared-types.js";
import { rootImplementations } from "./root-graphs.js";
import { namePackage } from "./root-names.js";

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
      sig([["number"], ["Options", true]], "string"),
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

  it("leaves overloads, generics and undeclared files alone", () => {
    const dir = pkg({
      "index.js": "export function o(a) { return a; }\nexport function g(a) { return a; }\n",
      "index.d.ts":
        "export declare function o(a: string): string;\nexport declare function o(a: number): number;\nexport declare function g<T>(a: T): T;\n",
      "lib/other.js": "export function z(a) { return a; }\n",
    });
    const names = namePackage(dir, [join(dir, "index.js"), join(dir, "lib/other.js")], "p@1.0.0");
    expect([...declaredSignatures(dir, names).keys()]).toEqual([]);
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
});
