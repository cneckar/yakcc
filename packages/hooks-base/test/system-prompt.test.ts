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

describe("D4 revision 2: route by size, search at module size, decide by running (#1569)", () => {
  it("routes first: write code of about 15 lines or fewer at once, with no lookup", () => {
    expect(promptText).toMatch(/15 lines/);
    expect(promptText).toMatch(/write it now/i);
    expect(promptText).toMatch(/Do not call any yakcc tool for it/);
  });

  it("revision 3: writes what it knows from memory, searches what it would have to work out", () => {
    expect(promptText).toMatch(/^# Revision: 9 .*Revision 3 \(#1569\)/m);
    expect(promptText).toMatch(/an algorithm you can write from memory/);
    expect(promptText).toMatch(/When unsure, write it\./);
  });

  it("revision 9: a whole request that decides none is searched part by part (#2008)", () => {
    expect(promptText).toMatch(/spec-search each part that one library call could do/);
    expect(promptText).toMatch(/whatever its size, before you write that part/);
    expect(promptText).toMatch(/If your need has parts one library call could do/);
  });

  it("revision 3: a `none` decision may still be a component, wrapped with a conversion", () => {
    expect(promptText).toMatch(/does the heavy lifting with other inputs or outputs/);
    expect(promptText).toMatch(/PICK it and write the conversion around it/);
  });

  it("names the capability with no code, and searches whole modules with examples", () => {
    expect(promptText).toMatch(/one or two sentences/);
    expect(promptText).toMatch(/yakcc_find_modules\(\{ need: .*examples/);
    expect(promptText).toMatch(/returns: value/);
    expect(promptText).toMatch(/throws: true/);
  });

  it("makes PICK or NONE a required step before writing, and forbids widening a query", () => {
    expect(promptText).toMatch(/PICK <n>/);
    expect(promptText).toMatch(/`NONE`/);
    expect(promptText).toMatch(/You MUST give this answer before writing the code/);
    expect(promptText).toMatch(/do not search again with\s+a broader query/);
  });

  it("decides by running the examples, never by score", () => {
    expect(promptText).toMatch(/Decide by running, not by score/);
    for (const decision of ["reuse", "ambiguous", "none", "unverified"])
      expect(promptText).toContain(`\`${decision}\``);
    expect(promptText).toMatch(
      /You MUST NOT reuse as a drop-in a candidate that fails one of your examples/,
    );
    expect(promptText).toMatch(/A retrieval score is not a decision/);
  });

  it("has no score bands, no auto-accept on a score, and no zoom-in rule", () => {
    // Outside the decision records kept in HTML comments, which state the history.
    const live = promptText.replace(/<!--[\s\S]*?-->/g, "");
    expect(live).not.toMatch(/0\.85|0\.70|0\.50/);
    expect(live).not.toMatch(/auto_accept|auto-accept/);
    expect(live).not.toMatch(/[Zz]oom in|zoom out/);
    expect(live).not.toMatch(/MUST query `yakcc_resolve` before writing ANY code/);
  });

  it("keeps yakcc_resolve for a single function, reused only on its contract", () => {
    expect(promptText).toMatch(/`yakcc_resolve` searches single functions/);
    expect(promptText).toMatch(/orders candidates; it does not decide/);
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
  it("begins with the D4 authority comment and names revisions 9, 8, 7, 6, 5 and 4", () => {
    expect(promptText.startsWith("# Authority: DEC-V3-DISCOVERY-D4-001")).toBe(true);
    expect(promptText).toMatch(/# Revision: 9 \(#2008\)/);
    expect(promptText).toMatch(/Revision 8 \(#1854 H4\)/);
    expect(promptText).toMatch(/Revision 7 \(#1854 H4\)/);
    expect(promptText).toMatch(/Revision 6 \(#1854\)/);
    expect(promptText).toMatch(/Revision 5 \(#1822\)/);
    expect(promptText).toMatch(/Revision 4 \(#1705\)/);
  });

  it("revision 5: a shown module that does what is asked is used at any size, before the size rule", () => {
    expect(promptText).toMatch(/a module that does what is asked is used, whatever its size/);
    expect(promptText).toMatch(
      /yakcc_get_module\(\{ id, into: "<your file>", append: "<your code that calls it>" \}\)/,
    );
    expect(promptText).toMatch(/`\/\/ yakcc: NONE <the reason>`/);
    expect(promptText.indexOf("## Modules shown with the request")).toBeLessThan(
      promptText.indexOf("## Route first"),
    );
  });

  it("revision 6: when the shown modules do not settle it, search by need-spec", () => {
    expect(promptText).toMatch(
      /yakcc_find_modules\(\{ spec: \{ need, examples, postconditions \} \}\)/,
    );
    expect(promptText).toMatch(/`returns` only where you\s+are certain of the value/);
    expect(promptText).toMatch(/a NONE said without a spec search is held too/);
    // NONE only after a spec search: the shown modules came from the words of the request.
    expect(promptText).toMatch(
      /If the spec search decides none does it, the request is likely more than one module does/,
    );
    expect(promptText).toMatch(/a part no module does starting with the comment/);
  });

  it("revision 4: composition and atom emission are fetched with yakcc_emission_guide", () => {
    expect(promptText).toMatch(/Call `yakcc_emission_guide` once in a session/);
    expect(promptText).not.toMatch(/## LLM atom-triplet emission format/);
    expect(promptText).not.toMatch(/### Section B/);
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
