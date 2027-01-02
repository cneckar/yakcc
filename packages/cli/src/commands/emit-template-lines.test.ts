// SPDX-License-Identifier: Apache-2.0
// `yakcc emit --target ts` indents, filters and moves the lines of the modules it writes into one
// closure; a line that starts inside a template literal is the string's content and is left as it
// is (lane:core, #1667 01-02 11:10: less-loader's `${options.additionalData}\n${data}` came out
// with two spaces after its line break, and lift-back refused it).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-template-lines-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * `api.js` is a module only a function reads, so it is written inside a function that runs it
 * (indented); its function's templates break lines, one of them at a line that reads like an
 * import, one a tagged template whose raw text its tag sees.
 */
const SOURCES: Record<string, string> = {
  "api.js": [
    "var api = {};",
    "api.sep = '-';",
    "function raw(strings) { return strings.raw.join('|'); }",
    "api.join = function join(head, data) {",
    "  if (typeof head !== 'undefined') {",
    "    data = `${head}\n${data}`;",
    "  }",
    "  var note = `first",
    "import { x } from 'y';",
    "  last ${api.sep}`;",
    "  return data + note + raw`a",
    "  b${1}c\\n`;",
    "};",
    "module.exports = api;",
    "",
  ].join("\n"),
};

describe("yakcc emit --target ts: a template literal's lines are its content (lane:core, #1667)", () => {
  it("writes a multi-line template as the source has it, and computes what the package does", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "pkg");
    mkdirSync(proj, { recursive: true });
    for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
    const registryPath = join(dir, "pkg.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const { emitClosure } = await import("@yakcc/duc");
    const registry = await openRegistry(registryPath, { embeddings });
    let text: string;
    try {
      text = String(
        emitClosure(
          await collectClosure(registry, [await resolveGraphRoot(registry, "pkg/api.js#join")]),
          "ts",
        )[0]?.contents,
      );
    } finally {
      await registry.close();
    }
    // Written inside the function that runs its module, and its template lines as they were.
    expect(text).toMatch(/__yk_run_module_/);
    expect(text).toContain("\nimport { x } from 'y';\n  last ");
    expect(text).toMatch(/\n\$\{[\w$]+\}`/);
    const file = join(dir, "join.ts");
    writeFileSync(file, text);
    const m = (await import(pathToFileURL(file).href)) as {
      join: (h: unknown, d: unknown) => string;
    };
    const want = (createRequire(join(proj, "api.js"))("./api.js") as typeof m).join;
    const calls: [unknown, unknown][] = [
      ["h", "d"],
      [undefined, "d"],
    ];
    for (const [head, data] of calls) expect(m.join(head, data), text).toBe(want(head, data));
  }, 900_000);
});
