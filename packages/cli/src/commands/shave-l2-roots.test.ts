// SPDX-License-Identifier: Apache-2.0
//
// verify-l2 on named roots (DEC-FINDINGS-PHASE2-001 §1): a directory shave checks each root that
// links a callee with conditions, the callee's contract assumed at its call and its precondition an
// obligation there, and keeps the verdict by root and contract.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { finding } from "./finding.js";
import { shave } from "./shave.js";

const root = mkdtempSync(join(tmpdir(), "yakcc-l2-roots-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const embeddings = createOfflineEmbeddingProvider();

const HALF = [
  "/**",
  " * Half of a non-negative number.",
  " * @requires x >= 0",
  " * @ensures result >= 0",
  " */",
  "export function half(x: number): number {",
  "  return x / 2;",
  "}",
  "",
].join("\n");

const caller = (arg: string) =>
  [
    'import { half } from "./half.js";',
    "/**",
    " * Half of a number, shifted.",
    " * @ensures result >= -100",
    " */",
    "export function shifted(x: number): number {",
    `  return half(${arg});`,
    "}",
    "",
  ].join("\n");

async function shaveProject(name: string, arg: string) {
  const proj = join(root, name);
  mkdirSync(join(proj, "src"), { recursive: true });
  writeFileSync(join(proj, "src", "half.ts"), HALF);
  writeFileSync(join(proj, "src", "shifted.ts"), caller(arg));
  const registryPath = join(root, `${name}.sqlite`);
  const logger = new CollectingLogger();
  const code = await shave([join(proj, "src"), "--offline", "--registry", registryPath], logger, {
    embeddings,
  });
  return { code, logger, registryPath };
}

describe("verify-l2 on named roots (DEC-FINDINGS-PHASE2-001 §1)", () => {
  it("a call that can break its callee's precondition is found, and the verdict kept by root", async () => {
    const { code, logger, registryPath } = await shaveProject("breaks", "x - 10");
    expect(code).toBe(0);
    expect(logger.logLines).toContain(
      "  verify-l2: 1 root checked with its callees; 1 call can break a callee's precondition",
    );
    // Filed as a finding with smt_result evidence, checked by running verify-l2 again.
    expect(logger.logLines).toContain("  findings: 1 filed from verify-l2");
    expect(
      logger.logLines.some((l) =>
        /Half-of-a-number-shifted.*: verify-l2 disproves call_half_0_pre_0 \(half: x >= 0\) with \[-/.test(
          l,
        ),
      ),
    ).toBe(true);
    // Checks again from the stored rows alone, by running verify-l2.
    const id = /^ {4}([0-9a-f]{12}) Half-of-a-number-shifted/m.exec(
      logger.logLines.join("\n"),
    )?.[1];
    const checker = new CollectingLogger();
    expect(
      await finding(["check", id as string, "--registry", registryPath], checker, { embeddings }),
      checker.errLines.join("\n"),
    ).toBe(0);
    expect(checker.logLines.join("\n")).toMatch(
      /^reproduces: .*verify-l2 disproves call_half_0_pre_0/,
    );
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      const [row] = (await registry.listRootNames()).filter((r) => r.name === "shifted");
      const graphRoot = row?.graphRoot as string;
      // The root is an implementation of the contract its author stated, beside its own.
      const contracts = (await registry.findDucImplementationsByRoot(graphRoot)).map(
        (i) => i.specHash,
      );
      expect(contracts).toHaveLength(2);
      const disproven = await registry.listL2RootDisproven?.();
      expect(disproven).toEqual([{ graphRoot, specHash: contracts[1] }]);
      const [kept] = (await registry.getL2RootVerdicts?.(graphRoot, contracts[1] as string)) ?? [];
      expect(kept?.verdict).toBe("not-proven");
      expect(kept?.record).toMatch(
        /"id":"call_half_0_pre_0","kind":"[a-z-]+","outcome":"disproven"/,
      );
    } finally {
      await registry.close();
    }
  });

  it("a call that keeps its callee's precondition is proven there", async () => {
    const { code, logger, registryPath } = await shaveProject("keeps", "4");
    expect(code).toBe(0);
    expect(logger.logLines).toContain(
      "  verify-l2: 1 root checked with its callees; 0 calls can break a callee's precondition",
    );
    const registry = await openRegistry(registryPath, { embeddings });
    try {
      expect(await registry.listL2RootDisproven?.()).toEqual([]);
    } finally {
      await registry.close();
    }
  });
});
