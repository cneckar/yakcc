/**
 * The prompt init writes into a project (#1653): the live discovery prompt without the decision
 * records kept in its HTML comments (#1569).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoveryPromptText, promptForModel, writeProjectPrompt } from "./discovery-prompt.js";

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
});
