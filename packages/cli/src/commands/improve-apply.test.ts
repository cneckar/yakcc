// SPDX-License-Identifier: Apache-2.0
// `yakcc improve --apply` (#1694 phase 2): a project that references a block with a stored fix takes
// it as a substitution in its manifest, and `yakcc build` builds the fix in that block's place. The
// reference, its alias and its import path do not change.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addReference,
  emptyManifest,
  parseProjectManifest,
  serializeProjectManifest,
} from "@yakcc/compile";
import type { BlockMerkleRoot } from "@yakcc/contracts";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { build } from "./build.js";
import { audit, finding } from "./finding.js";
import { improve } from "./improve.js";
import { shave } from "./shave.js";

const root = mkdtempSync(join(tmpdir(), "yakcc-apply-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const embeddings = createOfflineEmbeddingProvider();
const registry = join(root, "r.sqlite");
const project = join(root, "project");

const source = (below: boolean) =>
  [
    "/**",
    " * Clamp a percentage.",
    " * @requires x >= -1000 && x <= 1000",
    " * @ensures result >= 0",
    " * @ensures result <= 100",
    " */",
    "export function clampPercent(x: number): number {",
    "  if (x > 100) return 100;",
    ...(below ? ["  if (x < 0) return 0;"] : []),
    "  return x;",
    "}",
    "",
  ].join("\n");

async function shaveAt(name: string, below: boolean): Promise<string> {
  const dir = join(root, name, "src");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.ts"), source(below));
  const logger = new CollectingLogger();
  expect(await shave([dir, "--offline", "--registry", registry], logger, { embeddings })).toBe(0);
  return logger.logLines.join("\n");
}

/** The block a graph root was stored with. */
async function blockOf(graphRoot: string): Promise<BlockMerkleRoot> {
  const r = await openRegistry(registry, { embeddings });
  try {
    const impls = await r.findDucImplementationsByRoot(graphRoot);
    return impls.find((i) => i.blockMerkleRoot)?.blockMerkleRoot as BlockMerkleRoot;
  } finally {
    await r.close();
  }
}

let brokenRoot: string;
let fixedRoot: string;

beforeAll(async () => {
  const filed = await shaveAt("broken", false);
  const id = /^ {4}([0-9a-f]{12}) Clamp-a-percentage/m.exec(filed)?.[1] as string;
  const r = await openRegistry(registry, { embeddings });
  try {
    brokenRoot = (await r.getFinding?.(id))?.subjects[0]?.graphRoot as string;
  } finally {
    await r.close();
  }
  await shaveAt("patched", true);
  const r2 = await openRegistry(registry, { embeddings });
  try {
    fixedRoot = (await r2.listRootNames()).find((x) => x.name === "clampPercent")
      ?.graphRoot as string;
  } finally {
    await r2.close();
  }
  expect(fixedRoot).not.toBe(brokenRoot);
  const fixed = new CollectingLogger();
  expect(
    await finding(["fix", id, fixedRoot, "--registry", registry], fixed, { embeddings }),
    fixed.errLines.join("\n"),
  ).toBe(0);
  // The project references the broken block, as `yakcc_reference` writes it.
  mkdirSync(join(project, ".yakcc"), { recursive: true });
  const { manifest } = addReference(emptyManifest(), {
    root: await blockOf(brokenRoot),
    symbol: "clampPercent",
  });
  writeFileSync(join(project, ".yakcc", "manifest.json"), serializeProjectManifest(manifest));
}, 240000);

const atomText = (): string => {
  const m = parseProjectManifest(readFileSync(join(project, ".yakcc", "manifest.json"), "utf8"));
  const path = join(project, ".yakcc", "atoms", `${m.references[0]?.alias}.ts`);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

describe("yakcc improve --apply (#1694 phase 2)", () => {
  it("builds the referenced block before; takes the fix as a substitution; builds the fix after, with the reference unchanged", async () => {
    const b1 = new CollectingLogger();
    expect(await build([project, "--registry", registry], b1, { embeddings })).toBe(0);
    expect(atomText()).toContain("if (x > 100) return 100;");
    expect(atomText()).not.toContain("if (x < 0) return 0;");
    const before = readFileSync(join(project, ".yakcc", "manifest.json"), "utf8");

    const applied = new CollectingLogger();
    expect(
      await improve(["--apply", "--registry", registry], applied, { embeddings, cwd: project }),
      applied.errLines.join("\n"),
    ).toBe(0);
    expect(applied.logLines.join("\n")).toMatch(
      /^took [0-9a-f]{12} → [0-9a-f]{12} {2}fix \(finding/m,
    );
    const m = parseProjectManifest(readFileSync(join(project, ".yakcc", "manifest.json"), "utf8"));
    expect(m.references).toEqual(parseProjectManifest(before).references);
    expect(m.substitutions).toEqual([
      expect.objectContaining({
        improves: await blockOf(brokenRoot),
        by: await blockOf(fixedRoot),
      }),
    ]);

    const b2 = new CollectingLogger();
    expect(await build([project, "--registry", registry], b2, { embeddings })).toBe(0);
    expect(atomText()).toContain("if (x < 0) return 0;");

    // Listed as taken; applying again takes nothing more.
    const listed = new CollectingLogger();
    await improve(["--registry", registry], listed, { embeddings, cwd: project });
    expect(listed.logLines.join("\n")).toMatch(
      /fix \(finding [0-9a-f]{12}\) \[checked\] \[taken\]/,
    );
    const again = new CollectingLogger();
    await improve(["--apply", "--registry", registry], again, { embeddings, cwd: project });
    expect(again.logLines.join("\n")).toMatch(/^0 improvements taken$/m);
    // The audit of the broken root still reports the finding, resolved.
    const audited = new CollectingLogger();
    await audit([brokenRoot, "--registry", registry, "--json"], audited, { embeddings });
    expect(JSON.parse(audited.logLines.join("\n")).findings[0].status).toBe("resolved");
  }, 240000);

  it("refuses an unknown kind or status, and roots given with --apply", async () => {
    const bad = new CollectingLogger();
    expect(
      await improve(["--apply", "--only", "speed", "--registry", registry], bad, {
        embeddings,
        cwd: project,
      }),
    ).toBe(1);
    expect(bad.errLines.join("\n")).toMatch(/unknown kind speed/);
    const given = new CollectingLogger();
    expect(
      await improve(["--apply", brokenRoot, "--registry", registry], given, {
        embeddings,
        cwd: project,
      }),
    ).toBe(1);
  });
});
