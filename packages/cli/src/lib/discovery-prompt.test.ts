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
  NO_MARKER_PROMPT_EDITS,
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
    // Revision 9 (#2347) cut the rules to routing: about 400 tokens, from 2,530.
    expect(model).not.toMatch(/<!--|-->/);
    expect(model.length).toBeLessThan(1600);
    for (const rule of [
      /15 lines/,
      /yakcc_lookup/,
      /yakcc_get_module/,
      /yakcc: NONE/,
      /REGISTRY_UNREACHABLE/,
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

  it("the asks arm's edits apply to find_modules' lines, which revision 9 no longer has (#2034, #2347)", () => {
    // The asks arm (#2023, not adopted) changes find_modules' ask; its prompt edits rewrote the
    // revision-8 lines about find_modules' decisions. Revision 9 names only yakcc_lookup, so the
    // arm's prompt is the default's; the arm still changes what the tool asks.
    const full = discoveryPromptText();
    for (const e of ASKS_PROMPT_EDITS) expect(full.includes(e.from)).toBe(false);
    expect(promptForArm(full, { ...ARM_SETTINGS, asks: false })).toBe(full);
    expect(promptForArm(full, { ...ARM_SETTINGS, asks: true })).toBe(full);
    const dir = mkdtempSync(join(tmpdir(), "yakcc-prompt-"));
    try {
      expect(readFileSync(writeProjectPrompt(dir, { ...ARM_SETTINGS, asks: true }), "utf-8")).toBe(
        promptForModel(full),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the no-marker arm asks for no comment in the code on a none (#2346 item 2)", () => {
    const full = discoveryPromptText();
    for (const e of NO_MARKER_PROMPT_EDITS) expect(full.includes(e.from)).toBe(true);
    const arm = promptForModel(promptForArm(full, { ...ARM_SETTINGS, noMarker: true }));
    expect(arm).not.toMatch(/yakcc: NONE/);
    expect(arm).toMatch(/`none` → write it, with no comment about yakcc/);
    expect(promptForArm(full, ARM_SETTINGS)).toBe(full);
  });
});
