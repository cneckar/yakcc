// SPDX-License-Identifier: Apache-2.0
// An empty registry at the corpus path is refused by name (#2853), not seeded as 0 atoms with
// success: a stale or half-written file there looked like a corpus that held nothing.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { seedYakccCorpus } from "./seed-yakcc.js";

describe("seedYakccCorpus on an empty registry at the corpus path (#2853)", () => {
  it("refuses it by name, and stores nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-seed-empty-"));
    const embeddings = createOfflineEmbeddingProvider();
    try {
      const corpusPath = join(dir, "yakcc.registry.sqlite");
      await (await openRegistry(corpusPath, { embeddings })).close();
      const target = await openRegistry(join(dir, "target.sqlite"), { embeddings });
      try {
        await expect(
          seedYakccCorpus(target, { corpusPath, embeddings }, new CollectingLogger()),
        ).rejects.toThrow(/holds nothing to seed/);
        expect(await target.exportManifest()).toHaveLength(0);
      } finally {
        await target.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
