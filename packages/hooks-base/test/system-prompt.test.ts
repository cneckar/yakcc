/**
 * system-prompt.test.ts — the discovery prompt's contract, DEC-V3-DISCOVERY-D4-001 revision 2
 * (#1569): route by size, search at module size, PICK or NONE, decide by running.
 *
 * Deterministic text assertions over the file on disk: the prompt is what every IDE integration
 * installs, and these keep an edit from reintroducing a rule the benchmarks measured as a loss
 * (query before any code, zoom in to the narrowest intent, accept at a score band).
 *
 * @decision DEC-HOOK-PROMPT-DESCENT-001 (superseded in part by D4 revision 2: the descent-and-
 *   compose loop and its self-check are gone; the compose-by-reference assertions remain)
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DISCOVERY_PROMPT_PATH, loadDiscoveryPrompt } from "../src/system-prompt.js";

// ---------------------------------------------------------------------------
// Workspace root resolution
// ---------------------------------------------------------------------------
// __dirname in ESM = directory of this file:
//   packages/hooks-base/test/
// Workspace root = ../../.. relative to that
const WORKSPACE_ROOT = resolve(import.meta.dirname ?? __dirname, "../../..");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function countOccurrences(text: string, pattern: RegExp): number {
  const matches = text.match(pattern);
  return matches ? matches.length : 0;
}

// ---------------------------------------------------------------------------
// Load the prompt once for all tests
// ---------------------------------------------------------------------------

const promptText = loadDiscoveryPrompt(WORKSPACE_ROOT);
// Revision 4 (#1705): composition and atom emission are in the guide yakcc_emission_guide returns.
const guideText = readFileSync(
  join(WORKSPACE_ROOT, "docs/system-prompts/yakcc-emission.md"),
  "utf-8",
);

// ---------------------------------------------------------------------------
// Test: file exists and is non-empty
// ---------------------------------------------------------------------------

describe("system-prompt file", () => {
  it("exists and is non-empty", () => {
    expect(promptText.length).toBeGreaterThan(100);
  });

  it("loadDiscoveryPrompt() returns same content as readFileSync direct read", () => {
    const direct = readFileSync(join(WORKSPACE_ROOT, DISCOVERY_PROMPT_PATH), "utf-8");
    expect(promptText).toBe(direct);
  });
});

// ---------------------------------------------------------------------------
// Test: D4 revision 2 — the rules the benchmarks support
// ---------------------------------------------------------------------------

describe("D4 revision 9: the rules cut to routing (#2347)", () => {
  // What a model reads: the decision records in HTML comments are left out (#1569).
  const live = promptText.replace(/<!--[\s\S]*?-->/g, "");

  it("is about 400 tokens: under 1,600 characters a model reads (the bar's overhead is 2,500)", () => {
    expect(live.trim().length).toBeLessThan(1600);
  });

  it("uses a shown module that does what is asked, whatever its size, by fetching it", () => {
    expect(live).toMatch(/yakcc modules listed and one does what is asked/);
    expect(live).toMatch(/yakcc_get_module\(\{ id, into, append \}\)/);
    expect(live).toMatch(/whatever its size/);
    expect(live).toMatch(/Do not copy it by hand/);
  });

  it("routes by size: a generic function over about 15 lines is looked up once, with examples", () => {
    expect(live).toMatch(/more than about 15 lines/);
    expect(live).toMatch(/call\s+`yakcc_lookup` once/);
    expect(live).toMatch(/two example calls taken from the task/);
    expect(live).toMatch(/`reuse` → fetch it/);
    // Revision 11 (#2346): a none writes no comment into the code.
    expect(live).toMatch(/`none` → write it, with no comment about yakcc\s+in the code\./);
    expect(live).not.toMatch(/yakcc: NONE/);
    expect(live).toMatch(/Do not search again with a broader query/);
  });

  it("asks for no check of the task's examples after a fetch: revision 10 (#2347, 12-22)", () => {
    // The glue lines cost B18's small tasks 10% (paired, interval above 1): sessions wrote and ran
    // a check file. The arm without them passed against the same-build control on both counts.
    expect(live).not.toMatch(/test that code with the task's examples/);
    expect(live).not.toMatch(/A fetched module is your base/);
  });

  it("keeps a fetched module and handles a case it differs in around the call (#2347, 12-22)", () => {
    expect(live).toMatch(/Do not rewrite a module you fetched\./);
    expect(live).toMatch(/handle that case in\s+your own code around the call\./);
  });

  it("writes small code and the project's own logic at once, and offers no bypass of the gate", () => {
    expect(live).toMatch(/write it now, with no yakcc call/);
    expect(live).not.toMatch(/When unsure, write/);
    expect(live).toMatch(/If the edit hook\s+holds a write, make the call it names\./);
    expect(live).toMatch(/name the standard in the need/);
    // #2347: B16 sessions wrote the national-ID checks under "// yakcc: skip" instead of fetching.
    expect(live).not.toMatch(/yakcc: skip/);
  });

  it("names only the lookup and the fetch, the compact surface's tools", () => {
    const tools = new Set(live.match(/yakcc_[a-z_]+/g));
    expect([...tools].sort()).toEqual(["yakcc_get_module", "yakcc_lookup"]);
  });

  it("has no score bands, no auto-accept on a score, and no zoom-in rule", () => {
    expect(live).not.toMatch(/0\.85|0\.70|0\.50/);
    expect(live).not.toMatch(/auto_accept|auto-accept/);
    expect(live).not.toMatch(/[Zz]oom in|zoom out/);
    expect(live).not.toMatch(/MUST query `yakcc_resolve` before writing ANY code/);
  });
});

// ---------------------------------------------------------------------------
// Test: forbidden soft-suggestion language
// ---------------------------------------------------------------------------

describe("forbidden soft-suggestion language (must be absent)", () => {
  it('does not contain "You SHOULD consider"', () => {
    expect(promptText).not.toMatch(/You SHOULD consider/);
  });

  it('does not contain "Try to"', () => {
    expect(promptText).not.toMatch(/Try to/);
  });

  it('does not contain "When possible"', () => {
    expect(promptText).not.toMatch(/When possible/);
  });

  it('does not contain "Reserve hand-written code"', () => {
    expect(promptText).not.toMatch(/Reserve hand-written code/);
  });
});

// ---------------------------------------------------------------------------
// Test: compose-by-reference path (#1048 / DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001)
// ---------------------------------------------------------------------------

describe("compose-by-reference reference-emit path (WI-1048)", () => {
  it("references the yakcc_reference MCP tool by name", () => {
    expect(guideText).toMatch(/yakcc_reference/);
  });

  it("uses .yakcc/manifest.json as the detection signal", () => {
    expect(guideText).toMatch(/\.yakcc\/manifest\.json/);
  });

  it("instructs writing import_line verbatim", () => {
    expect(guideText).toMatch(/import_line/);
  });

  it("references manifest_entry (appears in decision comments and legacy sequence)", () => {
    // manifest_entry still appears in the prompt inside the decision annotations
    // and the legacy (non-apply) sequence block for reference; it is NOT a model
    // write instruction in Section A post-apply-mode.
    expect(guideText).toMatch(/manifest_entry/);
  });

  it("references dts_ref (appears in decision comments and legacy sequence)", () => {
    // dts_ref still appears in the prompt inside decision annotations and the
    // legacy non-apply sequence block; the model MUST NOT write it in either path.
    expect(guideText).toMatch(/dts_ref/);
  });

  it("instructs NOT writing the .d.ts (yakcc build generates it)", () => {
    // #1062 fix: yakcc build (#1046) generates the .d.ts from the manifest;
    // apply-mode writes it as a side effect; the model must not emit it.
    expect(guideText).toMatch(
      /MUST NOT write the \.d\.ts|do NOT write it.*yakcc build|yakcc build.*generates/i,
    );
  });

  it("contains a terseness directive forbidding narration on the reference path", () => {
    // #1062 fix: ~300–500 tokens of narration dominated the #1061 paid run.
    // The prompt must explicitly forbid narration/prose/commentary.
    expect(guideText).toMatch(/MUST NOT narrate|no narration|do not narrate|Emit ONLY/i);
  });

  it("forbids writing the atom implementation body on reference path (imperative)", () => {
    expect(guideText).toMatch(/You MUST NOT write the atom/);
  });

  it("instructs apply-mode: pass project_root to yakcc_reference so the tool records the manifest", () => {
    // #1062b (DEC-COMPOSE-BY-REF-REFERENCE-APPLY-001): the model passes project_root
    // to yakcc_reference; the tool writes the manifest entry + .d.ts as side effects.
    expect(guideText).toMatch(/project_root/);
    expect(guideText).toMatch(/applied.*true|apply.mode|side.effect/i);
  });

  it("forbids the model from appending the manifest entry (tool already applied it)", () => {
    // apply-mode: tool records manifest_entry when applied:true; model MUST NOT
    // append it again (would create duplicate). Assert the directive is present.
    expect(guideText).toMatch(/MUST NOT append the manifest entry/);
  });

  it("describes exactly ONE write operation on the reference path (the import_line)", () => {
    // apply-mode reduces the model's task to exactly one write: the import_line.
    // The prompt must describe this single-write constraint.
    expect(guideText).toMatch(
      /exactly ONE write|ONE write operation|one.*write.*import_line|write.*only the.*import.line/i,
    );
  });

  it("preserves the verbatim yakcc_compile fallback path for non-reference projects", () => {
    // Section B must still instruct calling yakcc_compile and writing source verbatim.
    expect(guideText).toMatch(/yakcc_compile/);
    expect(guideText).toMatch(/verbatim/i);
  });

  it("carries the DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001 annotation", () => {
    expect(guideText).toMatch(/DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001/);
  });
});

// ---------------------------------------------------------------------------
// Test: structural invariants
// ---------------------------------------------------------------------------

describe("structural invariants", () => {
  it("begins with the D4 authority comment and names revisions 11 back to 3", () => {
    expect(promptText.startsWith("<!--\n# Authority: DEC-V3-DISCOVERY-D4-001")).toBe(true);
    expect(promptText).toMatch(/^# Revision: 11 \(#2346, steward 12-24 10:40\)/m);
    expect(promptText).toMatch(/Revision 10 \(#2347, steward 12-22 14:35 and 15:35\)/);
    expect(promptText).toMatch(/Revision 9 \(#2347\)/);
    for (const r of [
      /Revision 8 \(#1854 H4\)/,
      /Revision 7 \(#1854 H4\)/,
      /Revision 6 \(#1854\)/,
      /Revision 5 \(#1822\)/,
      /Revision 4 \(#1705\)/,
      /Revision 3 \(#1569\)/,
    ])
      expect(promptText).toMatch(r);
  });

  it("revision 4: composition and atom emission are in the guide yakcc_emission_guide returns", () => {
    expect(promptText).not.toMatch(/## LLM atom-triplet emission format/);
    expect(guideText).toMatch(/## LLM atom-triplet emission format/);
  });

  it("contains the REGISTRY_UNREACHABLE fallback instruction", () => {
    expect(promptText).toMatch(/REGISTRY_UNREACHABLE/);
  });

  it("the decision record it names exists", () => {
    expect(
      readFileSync(join(WORKSPACE_ROOT, "docs/decisions/DEC-V3-DISCOVERY-D4-001.md"), "utf-8"),
    ).toMatch(/revision 3/);
  });
});
