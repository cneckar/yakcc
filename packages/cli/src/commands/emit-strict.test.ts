// SPDX-License-Identifier: Apache-2.0
// `yakcc emit --target ts --strict` (#2348): the text `tsc --strict` accepts. A CommonJS module
// whose function reads module bindings and a caught value is what the checker cannot type alone.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { strictDiagnostics } from "@yakcc/duc";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { emit } from "./emit.js";
import { shave } from "./shave.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-emit-strict-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SOURCE = [
  "var second = 1000;",
  "var minute = second * 60;",
  "function toMillis(text) {",
  "  try {",
  "    var n = parseFloat(text);",
  '    if (text.endsWith("m")) return n * minute;',
  "    return n * second;",
  "  } catch (e) {",
  "    return e.message;",
  "  }",
  "}",
  "module.exports = { toMillis };",
  "",
].join("\n");

/** `tsc --strict`'s errors on a text, checked as in a Node project (Node's own types). */
const strictErrors = (text: string): number[] =>
  strictDiagnostics(text, "closure.ts").map((d) => d.code);

describe("yakcc emit --strict (#2348)", () => {
  it("writes text tsc --strict accepts, the same bytes each time", async () => {
    const embeddings = createOfflineEmbeddingProvider();
    const proj = join(dir, "units");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "units.js"), SOURCE);
    const registry = join(dir, "units.sqlite");
    expect(
      await shave([proj, "--offline", "--registry", registry], new CollectingLogger(), {
        embeddings,
      }),
    ).toBe(0);
    const run = async (out: string, strict: boolean) => {
      const logger = new CollectingLogger();
      const code = await emit(
        [
          "units/units.js#toMillis",
          "--target",
          "ts",
          ...(strict ? ["--strict"] : []),
          "-o",
          out,
          "--registry",
          registry,
        ],
        logger,
        { embeddings },
      );
      expect(code, logger.errLines.join("\n")).toBe(0);
      return readFileSync(join(out, "closure.ts"), "utf8");
    };
    const plain = await run(join(dir, "plain"), false);
    expect(strictErrors(plain).length).toBeGreaterThan(0);
    const strict = await run(join(dir, "strict-a"), true);
    expect(strictErrors(strict)).toEqual([]);
    expect(strict).toContain(": any");
    expect(await run(join(dir, "strict-b"), true)).toBe(strict);
    // A value used once is written where it is used: `n * minute` reads `minute`'s cell in place.
    // `n`, a `var` of the function written and read only inside the `try`, is a local since graph
    // format version 8 (#2877: a member store rebinds no name), where version 7 held it in a cell.
    expect(plain).toMatch(/[\w$]+ \* [\w$]+\.value/);
  });

  it("is refused for another target", async () => {
    const logger = new CollectingLogger();
    expect(await emit(["x", "--target", "llvm", "--strict"], logger)).toBe(1);
    expect(logger.errLines.join("\n")).toContain("--strict is for --target ts");
  });
});
