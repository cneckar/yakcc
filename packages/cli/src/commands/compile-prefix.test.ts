// SPDX-License-Identifier: Apache-2.0
// `yakcc compile <start of a root>`: the 12 characters `yakcc query` prints name the block
// (#1667 12-23 16:10 item 5: the docs' by-hand loop, find an atom then get it as source).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalize,
  blockMerkleRoot as computeBlockMerkleRoot,
  createOfflineEmbeddingProvider,
  canonicalAstHash as deriveCanonicalAstHash,
  specHash as deriveSpecHash,
} from "@yakcc/contracts";
import { type BlockTripletRow, type CanonicalAstHash, openRegistry } from "@yakcc/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { compile } from "./compile.js";

const embeddings = createOfflineEmbeddingProvider();
const dir = mkdtempSync(join(tmpdir(), "yakcc-compile-prefix-"));
const registryPath = join(dir, "registry.sqlite");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function row(name: string): BlockTripletRow {
  const spec = {
    name,
    behavior: `Behavior for ${name}`,
    inputs: [{ name: "x", type: "string" }],
    outputs: [{ name: "y", type: "string" }],
    preconditions: [] as string[],
    postconditions: [] as string[],
    invariants: [] as string[],
    effects: [] as string[],
    level: "L0" as const,
  };
  const implSource = `export function ${name}(x: string): string { return x; }`;
  const manifest = { artifacts: [{ kind: "property_tests" as const, path: "props.ts" }] };
  const artifacts = new Map<string, Uint8Array>([["props.ts", new TextEncoder().encode("// t")]]);
  return {
    blockMerkleRoot: computeBlockMerkleRoot({ spec, implSource, manifest, artifacts }),
    specHash: deriveSpecHash(spec),
    specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
    implSource,
    proofManifestJson: JSON.stringify(manifest),
    level: "L0",
    createdAt: Date.now(),
    canonicalAstHash: deriveCanonicalAstHash(implSource) as CanonicalAstHash,
    artifacts,
  };
}

const stored = [row("identityA"), row("identityB")];
beforeAll(async () => {
  const registry = await openRegistry(registryPath, { embeddings });
  for (const r of stored) await registry.storeBlock(r);
  await registry.close();
}, 120_000);

describe("yakcc compile with the start of a root", () => {
  it("compiles the one block whose root begins with the 12 characters query prints", async () => {
    const target = stored[0] as BlockTripletRow;
    const out = join(dir, "out");
    const logger = new CollectingLogger();
    const code = await compile(
      [target.blockMerkleRoot.slice(0, 12), "--registry", registryPath, "--out", out],
      logger,
      { embeddings },
    );
    expect(code, logger.errLines.join("\n")).toBe(0);
    expect(readFileSync(join(out, "module.ts"), "utf8")).toContain("identityA");
  }, 300_000);

  it("says when no root begins with it, and leaves a path or a short string to the file reader", async () => {
    const free = missingPrefix();
    const logger = new CollectingLogger();
    expect(await compile([free, "--registry", registryPath], logger, { embeddings })).toBe(1);
    expect(logger.errLines.join("\n")).toContain(`no atom's root begins with ${free}`);
    const short = new CollectingLogger();
    expect(await compile(["abc1234", "--registry", registryPath], short, { embeddings })).toBe(1);
    expect(short.errLines.join("\n")).toContain("cannot read spec file abc1234");
  });
});

/** Eight hex characters that begin neither stored root. */
function missingPrefix(): string {
  for (const c of "0123456789abcdef") {
    const p = c.repeat(8);
    if (!stored.some((r) => r.blockMerkleRoot.startsWith(p))) return p;
  }
  throw new Error("unreachable");
}
