/** yakcc_emission_guide (#1705): returns the guide, and the generated text matches the markdown. */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EMISSION_GUIDE } from "./emission-guide-text.js";
import { emissionGuideTool } from "./emission-guide.js";

const repo = resolve(__dirname, "../../../..");

describe("yakcc_emission_guide (#1705)", () => {
  it("is registered and returns the composition and triplet guidance", async () => {
    expect(emissionGuideTool.name).toBe("yakcc_emission_guide");
    const [c] = await emissionGuideTool.handler({}, undefined as never);
    const text = (c as { text: string }).text;
    expect(text).toMatch(/^## Compose by reference/);
    expect(text).toMatch(/yakcc_reference\(\{ atom_id, project_root \}\)/);
    expect(text).toMatch(/## LLM atom-triplet emission format/);
    expect(text).not.toMatch(/<!--|@decision/);
  });

  it("matches docs/system-prompts/yakcc-emission.md (run scripts/sync-emission-guide.mjs)", async () => {
    const { guideForModel } = await import(join(repo, "scripts/sync-emission-guide.mjs"));
    const md = readFileSync(join(repo, "docs/system-prompts/yakcc-emission.md"), "utf8");
    expect(EMISSION_GUIDE).toBe(guideForModel(md));
  });
});
