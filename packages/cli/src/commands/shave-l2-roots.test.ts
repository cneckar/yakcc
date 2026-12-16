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
import { emitAtom } from "./emit-atom.js";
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

async function shaveProject(
  name: string,
  arg: string,
  before?: (registryPath: string) => Promise<void>,
) {
  const proj = join(root, name);
  mkdirSync(join(proj, "src"), { recursive: true });
  writeFileSync(join(proj, "src", "half.ts"), HALF);
  writeFileSync(join(proj, "src", "shifted.ts"), caller(arg));
  const registryPath = join(root, `${name}.sqlite`);
  await before?.(registryPath);
  const logger = new CollectingLogger();
  const code = await shave([join(proj, "src"), "--offline", "--registry", registryPath], logger, {
    embeddings,
  });
  return { code, logger, registryPath };
}

describe("verify-l2 on named roots (DEC-FINDINGS-PHASE2-001 §1)", () => {
  it("an atom written for another spec.yak with the callee's graph does not hide the callee's precondition (#1693)", async () => {
    // halfOf has half's graph and states only a postcondition: the callee's root then implements two
    // contracts, and the call is still checked against the precondition half's author stated.
    const atom = join(root, "halfOf");
    mkdirSync(join(atom, "proof"), { recursive: true });
    writeFileSync(
      join(atom, "spec.yak"),
      JSON.stringify({
        name: "halfOf",
        inputs: [{ name: "x", type: "number" }],
        outputs: [{ name: "result", type: "number" }],
        preconditions: [],
        postconditions: ["result * 2 === x"],
        invariants: [],
        effects: [],
        level: "L0",
        behavior: "Half of a number.",
        guarantees: [],
        errorConditions: [],
        nonFunctional: { purity: "pure", threadSafety: "safe" },
        propertyTests: [],
      }),
    );
    writeFileSync(
      join(atom, "impl.ts"),
      "export function halfOf(x: number): number {\n  return x / 2;\n}\n",
    );
    writeFileSync(
      join(atom, "proof", "manifest.json"),
      JSON.stringify({ artifacts: [{ kind: "property_tests", path: "tests.fast-check.ts" }] }),
    );
    writeFileSync(join(atom, "proof", "tests.fast-check.ts"), "");
    const { code, logger } = await shaveProject("shared-graph", "x - 10", async (registryPath) => {
      const emitted = new CollectingLogger();
      expect(
        await emitAtom([atom, "--registry", registryPath, "--skip-tests"], emitted, { embeddings }),
        emitted.errLines.join(" | "),
      ).toBe(0);
      expect(emitted.logLines.some((l) => /^graph: [0-9a-f]{64}$/.test(l))).toBe(true);
    });
    expect(code, [...logger.logLines, ...logger.errLines].join(" | ").slice(-1500)).toBe(0);
    expect(logger.logLines).toContain(
      "  verify-l2: 1 root checked with its callees; 1 call can break a callee's precondition",
    );
  }, 120000);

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

  it("a caller that no longer breaks the precondition, shaved from patched source, is stored as a fix (#1694 phase 3)", async () => {
    const { registryPath, logger } = await shaveProject("fixable", "x - 10");
    const id = /^ {4}([0-9a-f]{12}) Half-of-a-number-shifted/m.exec(
      logger.logLines.join("\n"),
    )?.[1] as string;
    // The patched source, shaved into the same registry: the same contract under another name.
    const proj = join(root, "fixable-patched");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "src", "half.ts"), HALF);
    writeFileSync(join(proj, "src", "shifted.ts"), caller("x >= 10 ? x - 10 : 0"));
    const patched = new CollectingLogger();
    expect(
      await shave([join(proj, "src"), "--offline", "--registry", registryPath], patched, {
        embeddings,
      }),
    ).toBe(0);
    expect(patched.logLines).toContain(
      "  verify-l2: 1 root checked with its callees; 0 calls can break a callee's precondition",
    );
    // The catalog keeps the latest shave's row for the name; the finding names the broken root.
    const registry = await openRegistry(registryPath, { embeddings });
    let broken: string;
    let fixed: string;
    try {
      fixed = (await registry.listRootNames()).find((r) => r.name === "shifted")
        ?.graphRoot as string;
      broken = (await registry.getFinding?.(id))?.subjects[0]?.graphRoot as string;
    } finally {
      await registry.close();
    }
    expect(fixed).not.toBe(broken);
    const run = async (by: string) => {
      const l = new CollectingLogger();
      const code = await finding(["fix", id, by, "--registry", registryPath], l, { embeddings });
      return { code, out: [...l.logLines, ...l.errLines].join("\n") };
    };
    expect((await run(broken)).out).toMatch(/it is the finding's own subject/);
    const stored = await run(fixed);
    expect(stored.code, stored.out).toBe(0);
    expect(stored.out).toMatch(/^stored fix [0-9a-f]{64}: .*verify-l2 proves every obligation on/);
  }, 120000);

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
