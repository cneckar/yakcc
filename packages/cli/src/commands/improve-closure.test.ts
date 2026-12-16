// SPDX-License-Identifier: Apache-2.0
// `yakcc improve <root>` lists what the root's closure could take (#1694, IMPROVEMENTS.md "Seeing and
// taking improvements"): an improvement of an atom it calls, with the chain of links down to it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { improvementId, openRegistry } from "@yakcc/registry";
import { afterAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { improve } from "./improve.js";
import { shave } from "./shave.js";

const root = mkdtempSync(join(tmpdir(), "yakcc-improve-closure-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const embeddings = createOfflineEmbeddingProvider();

describe("yakcc improve <root>: the closure's improvements (#1694)", () => {
  it("lists an improvement of a callee with the chain from the root, and none for the callee's callers it does not reach", async () => {
    const src = join(root, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(
      join(src, "half.ts"),
      "/** Half of a number. */\nexport function half(x: number): number {\n  return x / 2;\n}\n",
    );
    writeFileSync(
      join(src, "shifted.ts"),
      'import { half } from "./half.js";\n/** Half of a number, shifted. */\nexport function shifted(x: number): number {\n  return half(x - 10);\n}\n',
    );
    const registryPath = join(root, "r.sqlite");
    const shaved = new CollectingLogger();
    expect(
      await shave([src, "--offline", "--registry", registryPath], shaved, { embeddings }),
    ).toBe(0);
    const r = await openRegistry(registryPath, { embeddings });
    let halfRoot: string;
    let shiftedRoot: string;
    let id: string;
    try {
      const names = await r.listRootNames();
      halfRoot = names.find((n) => n.name === "half")?.graphRoot as string;
      shiftedRoot = names.find((n) => n.name === "shifted")?.graphRoot as string;
      const by = "f".repeat(64);
      const content = {
        improves: halfRoot,
        by,
        kinds: ["performance" as const],
        claims: { performance: { form: "measured", inputs: 4, slowerMs: 10, fasterMs: 1 } },
        evidence: { performance: { equivalence: { agreed: 4, ran: 4 } } },
      };
      id = improvementId(content);
      await r.storeImprovement?.({ id, ...content, status: "claimed" });
    } finally {
      await r.close();
    }

    const listed = new CollectingLogger();
    expect(await improve([shiftedRoot, "--registry", registryPath], listed, { embeddings })).toBe(
      0,
    );
    const text = listed.logLines.join("\n");
    expect(text).toContain(
      `${halfRoot.slice(0, 12)} → ffffffffffff  performance (measured: 10 ms → 1 ms on 4 inputs) [claimed]  id=${id.slice(0, 12)}  in ${shiftedRoot.slice(0, 12)}: shifted › half`,
    );
    expect(listed.logLines.at(-1)).toBe("1 improvement for 1 root");

    const json = new CollectingLogger();
    await improve([shiftedRoot.slice(0, 12), "--registry", registryPath, "--json"], json, {
      embeddings,
    });
    const out = JSON.parse(json.logLines.join("\n")).roots[0];
    expect(out.improvements).toEqual([]);
    expect(out.within).toEqual([
      expect.objectContaining({
        atom: { name: "half", graphRoot: halfRoot },
        chain: [
          { name: "shifted", graphRoot: shiftedRoot },
          { name: "half", graphRoot: halfRoot },
        ],
      }),
    ]);

    // half's own listing has it as its own, with nothing deeper.
    const own = new CollectingLogger();
    await improve([halfRoot, "--registry", registryPath], own, { embeddings });
    expect(own.logLines.join("\n")).not.toContain(" in ");
    expect(own.logLines.at(-1)).toBe("1 improvement for 1 root");
  }, 120000);
});
