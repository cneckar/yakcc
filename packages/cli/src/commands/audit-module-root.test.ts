// SPDX-License-Identifier: Apache-2.0
// `yakcc audit <root>` of a function read from its module (#1651): its closure holds it as its
// module's atom, under the module's root, and a finding against the function is still reported, on
// the root itself; the caller's audit reports it with the chain down.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { audit } from "./finding.js";
import { shave } from "./shave.js";

const root = mkdtempSync(join(tmpdir(), "yakcc-audit-module-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const embeddings = createOfflineEmbeddingProvider();

describe("yakcc audit of a function its module holds (#1694)", () => {
  it("reports the finding against the function on the function's own audit, and on its caller's", async () => {
    const src = join(root, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(
      join(src, "index.ts"),
      [
        "/**",
        " * Clamp a percentage.",
        " * @requires x >= -1000 && x <= 1000",
        " * @ensures result >= 0",
        " * @ensures result <= 100",
        " */",
        "export function clampPercent(x: number): number {",
        "  if (x > 100) return 100;",
        "  return x;",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(src, "score.ts"),
      'import { clampPercent } from "./index.js";\n/** A score as a percentage. */\nexport function score(hits: number, total: number): number {\n  return clampPercent((hits * 100) / total);\n}\n',
    );
    const registryPath = join(root, "r.sqlite");
    const shaved = new CollectingLogger();
    expect(
      await shave([src, "--offline", "--registry", registryPath], shaved, { embeddings }),
    ).toBe(0);
    expect(shaved.logLines).toContain("  findings: 1 filed from verify-l2");
    const r = await openRegistry(registryPath, { embeddings });
    let clamp: string;
    let score: string;
    try {
      const names = await r.listRootNames();
      clamp = names.find((n) => n.name === "clampPercent")?.graphRoot as string;
      score = names.find((n) => n.name === "score")?.graphRoot as string;
    } finally {
      await r.close();
    }
    const auditOf = async (rootText: string) => {
      const l = new CollectingLogger();
      expect(await audit([rootText, "--registry", registryPath, "--json"], l, { embeddings })).toBe(
        0,
      );
      return JSON.parse(l.logLines.join("\n"));
    };
    const own = await auditOf(clamp);
    expect(own.findings).toHaveLength(1);
    expect(own.findings[0].subject).toMatchObject({ name: "clampPercent", graphRoot: clamp });
    expect(own.findings[0].chain).toEqual([{ name: "clampPercent", graphRoot: clamp }]);
    expect(own.findings[0].triggerable).toEqual({
      verdict: "yes",
      by: { kind: "parameter", index: 0 },
    });
    const caller = await auditOf(score);
    expect(caller.findings).toHaveLength(1);
    expect(caller.findings[0].chain.map((c: { name: string }) => c.name)).toEqual([
      "score",
      "clampPercent",
    ]);
  }, 120000);
});
