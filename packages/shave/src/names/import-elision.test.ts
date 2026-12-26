// SPDX-License-Identifier: Apache-2.0
// A TypeScript module's imports that its compiler drops are not in its record (cneckar/yakcc#2348,
// the steward's 08:40 12-24): the package's tsconfig first, its compiled file next, else the
// compiler's default, recorded as assumed.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importElision } from "./import-elision.js";
import { moduleImplementations } from "./root-graphs.js";

// @corbado/webauthn-json's shape: interfaces imported without `import type`, used only as types.
const API = [
  'import { CreationJSON, RequestJSON } from "./json";',
  'import { encode } from "./util";',
  'import type { Hidden } from "./hidden";',
  'import "./polyfill";',
  "export function create(o: CreationJSON): RequestJSON { return encode(o) as RequestJSON; }",
  "",
].join("\n");
const FILES: Record<string, string> = {
  "src/api.ts": API,
  "src/json.ts":
    "export interface CreationJSON { a: string }\nexport interface RequestJSON { b: string }\n",
  "src/util.ts": "export function encode(x: unknown): unknown { return x; }\n",
  "src/hidden.ts": "export interface Hidden { c: number }\n",
  "src/polyfill.ts": "globalThis.polyfilled = true;\n",
};

function pkg(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-elide-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  for (const [file, text] of Object.entries({ ...FILES, ...extra })) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

function apiRecord(dir: string): Record<string, unknown> {
  const sources = Object.keys(FILES).map((file) => ({
    file,
    path: join(dir, file),
    source: FILES[file] as string,
  }));
  const mods = moduleImplementations("p@1.0.0", sources, dir);
  return JSON.parse(mods.find((m) => m.file === "src/api.ts")?.record.record ?? "{}") as Record<
    string,
    unknown
  >;
}

describe("a TypeScript module's elided imports (#2348)", () => {
  it("by the compiler's default: a declaration no value reads is dropped, and the record says it was assumed", () => {
    const record = apiRecord(pkg());
    expect(record.imports).toEqual([
      { local: "encode", module: "p@1.0.0/src/util.ts", name: "encode" },
    ]);
    // `./json` is neither run nor read; the side-effect import still runs; `import type` never did.
    expect(record.requests).toEqual(["p@1.0.0/src/util.ts", "p@1.0.0/src/polyfill.ts"]);
    expect(record.importElision).toEqual({
      basis: "assumed",
      dropped: [{ module: "p@1.0.0/src/json.ts", names: ["CreationJSON", "RequestJSON"] }],
    });
  });

  it("a tsconfig with verbatimModuleSyntax keeps every import that is not type-only", () => {
    const record = apiRecord(
      pkg({ "tsconfig.json": '{ "compilerOptions": { "verbatimModuleSyntax": true } }' }),
    );
    expect(record.imports).toEqual([
      { local: "CreationJSON", module: "p@1.0.0/src/json.ts", name: "CreationJSON" },
      { local: "RequestJSON", module: "p@1.0.0/src/json.ts", name: "RequestJSON" },
      { local: "encode", module: "p@1.0.0/src/util.ts", name: "encode" },
    ]);
    expect(record.importElision).toBeUndefined();
  });

  it("importsNotUsedAsValues: preserve drops the names but still runs the module, through `extends`", () => {
    const record = apiRecord(
      pkg({
        "tsconfig.base.json":
          '{ /* shared */ "compilerOptions": { "importsNotUsedAsValues": "preserve" } }',
        "tsconfig.json": '{ "extends": "./tsconfig.base.json" }',
      }),
    );
    expect(record.imports).toEqual([
      { local: "encode", module: "p@1.0.0/src/util.ts", name: "encode" },
    ]);
    expect(record.requests).toEqual([
      "p@1.0.0/src/json.ts",
      "p@1.0.0/src/util.ts",
      "p@1.0.0/src/polyfill.ts",
    ]);
    expect(record.importElision).toEqual({
      basis: "tsconfig",
      dropped: [{ module: "p@1.0.0/src/json.ts", names: ["CreationJSON", "RequestJSON"] }],
    });
  });

  it("the compiled file the package ships is the witness: a module it requests runs", () => {
    const dir = pkg({
      "dist/api.js":
        'import "./json.js";\nimport { encode } from "./util.js";\nimport "./polyfill.js";\n',
      "dist/api.js.map": JSON.stringify({ version: 3, sources: ["../src/api.ts"], mappings: "" }),
    });
    const record = apiRecord(dir);
    expect(record.requests).toEqual([
      "p@1.0.0/src/json.ts",
      "p@1.0.0/src/util.ts",
      "p@1.0.0/src/polyfill.ts",
    ]);
    expect(record.importElision).toEqual({
      basis: "compiled",
      dropped: [{ module: "p@1.0.0/src/json.ts", names: ["CreationJSON", "RequestJSON"] }],
    });
  });

  it("a compiled file that does not request a module drops it, CommonJS output included", () => {
    const e = importElision(
      join(
        pkg({
          "dist/api.js":
            '"use strict";\nconst util_1 = require("./util");\nrequire("./polyfill");\n',
          "dist/api.js.map": JSON.stringify({
            version: 3,
            sources: ["../src/api.ts"],
            mappings: "",
          }),
        }),
        "src/api.ts",
      ),
      API,
    );
    expect(e?.basis).toBe("compiled");
    expect(e?.declarations.map((d) => d.runs)).toEqual([false, true, false, true]);
  });

  it("a bundle's map (many sources) is no witness, and a JavaScript module is as written", () => {
    const dir = pkg({
      "dist/all.js": "",
      "dist/all.js.map": JSON.stringify({
        version: 3,
        sources: ["../src/api.ts", "../src/util.ts"],
        mappings: "",
      }),
    });
    expect(importElision(join(dir, "src/api.ts"), API)?.basis).toBe("assumed");
    expect(importElision(join(dir, "src/api.js"), API)).toBeUndefined();
  });
});
