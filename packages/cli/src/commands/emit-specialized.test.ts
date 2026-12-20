// SPDX-License-Identifier: Apache-2.0
// A specialized root (#2022) in a module stored as its statements (#1958) reads its general root's
// module: a binding it reads whose statement is in several modules (Babel's
// `var _u = _interopRequireDefault(require("./util"))`, the same in validator's isURL.js, isFQDN.js
// and isIP.js) is the one in the general root's module, and the closure keeps only what the
// specialized root reaches, not the general function.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CollectingLogger } from "../index.js";
import { shave } from "./shave.js";
import { specialize } from "./specialize.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-specialized-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const SOURCES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "spz", version: "1.0.0", main: "check.js" }),
  "util.js": [
    '"use strict";',
    "module.exports = function trim(s) {",
    "  return String(s).trim();",
    "};",
    "",
  ].join("\n"),
  // The same statement as check.js's first: one atom, in two modules.
  "other.js": [
    '"use strict";',
    'var _u = require("./util");',
    "function other(s) {",
    '  return _u(s) + "!";',
    "}",
    "module.exports = other;",
    "",
  ].join("\n"),
  "check.js": [
    '"use strict";',
    'var _u = require("./util");',
    "function check(s, options) {",
    "  if (options && options.lower) {",
    "    return _u(s).toLowerCase();",
    "  }",
    "  if (options && options.upper) {",
    "    return _u(s).toUpperCase();",
    "  }",
    "  return _u(s);",
    "}",
    "module.exports = check;",
    "",
  ].join("\n"),
};

describe("yakcc emit: a specialized root in its general root's module (#2022)", () => {
  it("reads the general root's module, and leaves the general function out", async () => {
    vi.stubEnv("YAKCC_SPLIT_MODULES", "1");
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "spz");
    mkdirSync(proj, { recursive: true });
    for (const [f, s] of Object.entries(SOURCES)) writeFileSync(join(proj, f), s);
    const registryPath = join(dir, "spz.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registryPath], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const { openRegistry } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const { emitClosure } = await import("@yakcc/duc");

    let registry = await openRegistry(registryPath, { embeddings });
    const general = (await registry.listRootNames()).find((n) => n.name === "check")?.graphRoot;
    await registry.close();
    expect(general).toBeDefined();

    const log = new CollectingLogger();
    expect(
      await specialize(
        [
          general as string,
          "--bind",
          '{"options": {"lower": true}}',
          "--registry",
          registryPath,
          "--json",
        ],
        log,
        { embeddings },
      ),
      log.errLines.join("\n"),
    ).toBe(0);
    const derived = JSON.parse(log.logLines.join("\n")) as { root: string; exportName: string };

    registry = await openRegistry(registryPath, { embeddings });
    const closure = await collectClosure(registry, [
      await resolveGraphRoot(registry, derived.root),
    ]);
    await registry.close();

    // `_u` is read from check.js: the general function is not kept.
    const modules = closure.atoms.filter((a) => a.module !== undefined);
    expect(modules.map((a) => a.module?.id.replace(/^.*\//, "")).sort()).toEqual([
      "check.js",
      "util.js",
    ]);
    const check = modules.find((a) => a.module?.id.endsWith("/check.js"));
    expect(check?.parts?.flatMap((p) => p.declares)).toEqual(["_u"]);

    const file = join(dir, "specialized.ts");
    writeFileSync(file, String(emitClosure(closure, "ts")[0]?.contents));
    const emitted = (await import(pathToFileURL(file).href)) as Record<
      string,
      (s: string) => string
    >;
    const real = (await import(pathToFileURL(join(proj, "check.js")).href)).default as (
      s: string,
      o: unknown,
    ) => string;
    const f = emitted[derived.exportName] as (s: string) => string;
    for (const s of ["  AbC ", "x", ""]) expect(f(s)).toBe(real(s, { lower: true }));
  }, 900_000);
});
