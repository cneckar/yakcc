/**
 * The prompt init writes into a project (#1653): the live discovery prompt without the decision
 * records kept in its HTML comments (#1569).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARM_SETTINGS } from "@yakcc/contracts";
import { describe, expect, it } from "vitest";
import {
  ASKS_PROMPT_EDITS,
  discoveryPromptText,
  promptForArm,
  promptForModel,
  writeProjectPrompt,
} from "./discovery-prompt.js";

describe("the project's discovery prompt", () => {
  it("drops HTML comments and runs of blank lines, and keeps the rules", () => {
    expect(promptForModel("a\n<!-- x\ny -->\n\n\n\nb\n")).toBe("a\n\nb\n");
    const full = discoveryPromptText();
    const model = promptForModel(full);
    // Revision 4 (#1705) moved the sections that carried the decision records (and most of the
    // length) into the guide yakcc_emission_guide returns; the prompt is now about a quarter.
    expect(model).not.toMatch(/<!--|-->/);
    expect(model.length).toBeLessThan(8000);
    for (const rule of [
      /15 lines/,
      /PICK <n>/,
      /Decide by running, not by score/,
      /yakcc_reference/,
    ])
      expect(model).toMatch(rule);
  });

  it("is what init writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-prompt-"));
    try {
      expect(readFileSync(writeProjectPrompt(dir), "utf-8")).toBe(
        promptForModel(discoveryPromptText()),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the asks arm's prompt makes each of its edits once, and the default arm's is unchanged (#2034)", () => {
    const full = discoveryPromptText();
    for (const e of ASKS_PROMPT_EDITS) expect(full.split(e.from)).toHaveLength(2);
    expect(promptForArm(full, { ...ARM_SETTINGS, asks: false })).toBe(full);
    const asks = promptForArm(full, { ...ARM_SETTINGS, asks: true });
    expect(asks).toContain("ask.distinguish");
    expect(asks).toContain("round: 2");
    expect(asks).not.toContain("Add an example that tells them apart, and search again.");
    const dir = mkdtempSync(join(tmpdir(), "yakcc-prompt-"));
    try {
      expect(readFileSync(writeProjectPrompt(dir, { ...ARM_SETTINGS, asks: true }), "utf-8")).toBe(
        promptForModel(asks),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
