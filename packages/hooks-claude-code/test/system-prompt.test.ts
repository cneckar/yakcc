/**
 * system-prompt.test.ts — Structural regression tests for docs/system-prompts/yakcc-discovery.md.
 *
 * The contract is DEC-V3-DISCOVERY-D4-001 revision 2 (#1569): route by size, search at module
 * size, a required PICK or NONE, decide by running examples, no score bands. Revision 1's rules
 * (query before any code, zoom in, the URL-parser descent, score bands) were measured as losses
 * by B11–B14 and are gone; the compose-by-reference and substitution paths below remain.
 *
 * These tests are structural: they verify the prompt file CONTAINS the required language and
 * EXCLUDES forbidden patterns. They do not execute an LLM against the prompt — that requires
 * a telemetry-driven eval (see the eval corpus fixtures below for the intent corpus).
 *
 * @decision DEC-WI578-HOOK-PROMPT-SPECIFIC-FIRST-001
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SYSTEM_PROMPT_PATH } from "../src/yakcc-resolve-tool.js";

// ---------------------------------------------------------------------------
// Load the canonical system prompt
// ---------------------------------------------------------------------------

// __dirname equivalent for ESM: the test file is at packages/hooks-claude-code/test/
const testDir = fileURLToPath(new URL(".", import.meta.url));
// Workspace root is three levels up from the test directory.
const workspaceRoot = join(testDir, "../../..");

const PROMPT_PATH = join(workspaceRoot, SYSTEM_PROMPT_PATH);
const prompt = readFileSync(PROMPT_PATH, "utf-8");
const promptLower = prompt.toLowerCase();
// Revision 4 (#1705): composition and atom emission are in the guide yakcc_emission_guide returns.
const guide = readFileSync(join(workspaceRoot, "docs/system-prompts/yakcc-emission.md"), "utf-8");

// ---------------------------------------------------------------------------
// DEC-V3-DISCOVERY-D4-001 revision 2 (#1569): the rules the B11–B14 measurements support
// ---------------------------------------------------------------------------

describe("route by size", () => {
  it("writes code of about 15 lines or fewer at once, calling no tool", () => {
    expect(prompt).toMatch(/about 15 lines of code or fewer/);
    expect(prompt).toMatch(/Do not call any yakcc tool for it/);
  });

  it("does not require a lookup before every piece of code", () => {
    expect(prompt).not.toMatch(/MUST query `yakcc_resolve` before writing ANY code/);
  });
});

describe("module-size search with a required pick", () => {
  it("searches whole modules by a described capability", () => {
    expect(prompt).toMatch(/yakcc_find_modules/);
    expect(promptLower).toMatch(/whole modules/);
  });

  it("requires PICK <n> or NONE after every search, before writing", () => {
    expect(prompt).toMatch(/PICK <n>/);
    expect(prompt).toMatch(/You MUST give this answer before writing the code/);
  });

  it("forbids widening a query to force a match", () => {
    expect(prompt).toMatch(/do not search again with\s+a broader query to force a match/);
  });
});

describe("decide by running", () => {
  it("passes example calls and acts on the tool's decision", () => {
    expect(prompt).toMatch(/examples/);
    expect(prompt).toMatch(/`decision`/);
  });

  it("never reuses a candidate that fails an example", () => {
    expect(prompt).toMatch(
      /You MUST NOT reuse as a drop-in a candidate that fails one of your examples/,
    );
  });

  it("has no score bands to act on", () => {
    const live = prompt.replace(/<!--[\s\S]*?-->/g, "");
    expect(live).not.toMatch(/score ≥ 0\.85|0\.70–0\.85|0\.50–0\.70/);
    expect(live).not.toMatch(/auto-accept|auto_accept/);
  });
});

describe("registry-offline fallback", () => {
  it("documents writing the code with a REGISTRY_UNREACHABLE note", () => {
    expect(prompt).toMatch(/REGISTRY_UNREACHABLE/);
  });
});

describe("ADR authority line", () => {
  it("references DEC-V3-DISCOVERY-D4-001 and its latest revision", () => {
    expect(prompt).toMatch(/DEC-V3-DISCOVERY-D4-001/);
    // The revision is read from the decision record, the last "## Revision N" heading, so the
    // prompt and the record cannot drift apart unnoticed (#1898).
    const record = readFileSync(
      join(workspaceRoot, "docs/decisions/DEC-V3-DISCOVERY-D4-001.md"),
      "utf-8",
    );
    const revisions = [...record.matchAll(/^## Revision (\d+)\b/gm)].map((m) => Number(m[1]));
    expect(revisions.length).toBeGreaterThan(0);
    const latest = Math.max(...revisions);
    expect(prompt).toMatch(new RegExp(`^# Revision: ${latest}\\b`, "m"));
  });
});

// ---------------------------------------------------------------------------
// Compose-by-reference reference-emit path (#1048 / DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001)
// ---------------------------------------------------------------------------

describe("compose-by-reference reference-emit path (WI-1048)", () => {
  it("references the yakcc_reference MCP tool by name", () => {
    expect(guide).toMatch(/yakcc_reference/);
  });

  it("uses .yakcc/manifest.json as the detection signal for reference path", () => {
    expect(guide).toMatch(/\.yakcc\/manifest\.json/);
  });

  it("instructs writing import_line to the target file", () => {
    expect(guide).toMatch(/import_line/);
  });

  it("references manifest_entry (appears in decision comments and legacy sequence)", () => {
    // manifest_entry still appears in the guide inside the decision annotations
    // and the legacy (non-apply) sequence block for reference; it is NOT a model
    // write instruction in Section A post-apply-mode.
    expect(guide).toMatch(/manifest_entry/);
  });

  it("references dts_ref (appears in decision comments and legacy sequence)", () => {
    // dts_ref still appears in the guide inside decision annotations and the
    // legacy non-apply sequence block; the model MUST NOT write it in either path.
    expect(guide).toMatch(/dts_ref/);
  });

  it("instructs NOT writing the .d.ts (yakcc build generates it)", () => {
    // #1062 fix: yakcc build (#1046) generates the .d.ts from the manifest;
    // apply-mode writes it as a side effect; the model must not emit it.
    expect(guide).toMatch(
      /MUST NOT write the \.d\.ts|do NOT write it.*yakcc build|yakcc build.*generates/i,
    );
  });

  it("contains a terseness directive forbidding narration on the reference path", () => {
    // #1062 fix: ~300–500 tokens of narration dominated the #1061 paid run.
    // The guide must explicitly forbid narration/prose/commentary.
    expect(guide).toMatch(/MUST NOT narrate|no narration|do not narrate|Emit ONLY/i);
  });

  it("forbids writing the atom implementation body on the reference path (imperative)", () => {
    expect(guide).toMatch(/You MUST NOT write the atom/);
  });

  it("instructs apply-mode: pass project_root to yakcc_reference so the tool records the manifest", () => {
    // #1062b (DEC-COMPOSE-BY-REF-REFERENCE-APPLY-001): the model passes project_root
    // to yakcc_reference; the tool writes the manifest entry + .d.ts as side effects.
    expect(guide).toMatch(/project_root/);
    expect(guide).toMatch(/applied.*true|apply.mode|side.effect/i);
  });

  it("forbids the model from appending the manifest entry (tool already applied it)", () => {
    // apply-mode: tool records manifest_entry when applied:true; model MUST NOT
    // append it again (would create duplicate). Assert the directive is present.
    expect(guide).toMatch(/MUST NOT append the manifest entry/);
  });

  it("describes exactly ONE write operation on the reference path (the import_line)", () => {
    // apply-mode reduces the model's task to exactly one write: the import_line.
    // The guide must describe this single-write constraint.
    expect(guide).toMatch(
      /exactly ONE write|ONE write operation|one.*write.*import_line|write.*only the.*import.line/i,
    );
  });

  it("preserves the verbatim yakcc_compile fallback path for non-reference projects", () => {
    expect(guide).toMatch(/yakcc_compile/);
    expect(promptLower).toContain("verbatim");
  });

  it("carries the DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001 annotation", () => {
    expect(guide).toMatch(/DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001/);
  });
});

// ---------------------------------------------------------------------------
// Forceful substitution directive (#1030 / DEC-BENCH-B4-V5-SUBSTITUTION-DIRECTIVE-001)
// ---------------------------------------------------------------------------

describe("forceful substitution directive (WI-1030)", () => {
  it("frames re-implementation as a protocol violation", () => {
    // The B4-v5 validated wording that flipped all 6 hooked cells.
    expect(guide).toContain("protocol violation");
  });

  it("instructs writing the compiled source verbatim", () => {
    expect(promptLower).toContain("verbatim");
  });

  it("carries the DEC-BENCH-B4-V5-SUBSTITUTION-DIRECTIVE-001 annotation", () => {
    expect(guide).toContain("DEC-BENCH-B4-V5-SUBSTITUTION-DIRECTIVE-001");
  });

  it("provides an explicit Do NOT list for the compile path", () => {
    expect(guide).toMatch(/Do NOT/);
  });
});
