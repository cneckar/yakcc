// SPDX-License-Identifier: Apache-2.0
/**
 * The discovery prompt a project gets from `yakcc init` (#1653).
 *
 * @decision DEC-CLI-DISCOVERY-PROMPT-IN-PROJECT-001
 * @title init copies the discovery prompt into the project; CLAUDE.md and settings point at the copy
 * @status accepted (#1653)
 * @rationale
 *   CLAUDE.md imported `docs/system-prompts/yakcc-discovery.md` and settings named the same path,
 *   which exists only in this repository: in a user's project both dangled. init now writes the
 *   prompt to `.yakcc/discovery-prompt.md` and points both at it. The text comes from the
 *   package: `dist/discovery-prompt.md` when published (scripts/sync-publish-assets.mjs), the
 *   repository's own file in a workspace build. The prompt's body is governed by
 *   DEC-V3-DISCOVERY-D4-001.
 *
 *   The copy leaves out the file's HTML comments (#1569): they are the decision records kept for
 *   maintainers, about a fifth of the file, and a model reads them on every turn for nothing.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ARM_SETTINGS, type ArmSettings } from "@yakcc/contracts";

/** Where init writes the prompt, relative to the project root. */
export const PROJECT_PROMPT_PATH = ".yakcc/discovery-prompt.md";

/** The prompt's text as this package ships it. */
export function discoveryPromptText(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    for (const candidate of [
      join(dir, "discovery-prompt.md"),
      join(dir, "docs", "system-prompts", "yakcc-discovery.md"),
    ])
      if (existsSync(candidate)) return readFileSync(candidate, "utf-8");
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("the discovery prompt is not in this package (dist/discovery-prompt.md)");
}

/** The prompt as a model reads it: without HTML comments, and with no run of blank lines. */
export function promptForModel(text: string): string {
  return `${text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
}

/**
 * What the `asks` arm changes in the prompt (#2023's revision 9, #2034): the ambiguous decision
 * answers the tool's ask, and a need that reads as several parts is answered part by part, once.
 * Each is the default prompt's line it replaces, and the arm's text.
 */
export const ASKS_PROMPT_EDITS: readonly { readonly from: string; readonly to: string }[] = [
  {
    from: "  - `ambiguous`: several do. Add an example that tells them apart, and search again.\n",
    to:
      "  - `ambiguous`: several do. The result's `ask.distinguish` lists inputs on which they differ and\n" +
      "    which candidate gives which result. Add the result your task wants for each as an example,\n" +
      "    from the task, not from a candidate, and call again with the same need and `round: 2`.\n",
  },
  {
    from: "- **You MUST NOT reuse as a drop-in a candidate that fails one of your examples**",
    to:
      "- When the result has `ask.parts`, your need reads as several parts. For each part you would\n" +
      "  otherwise write, give its need, signature and two or more examples:\n" +
      "  `yakcc_find_modules({ parts: [{ need, signature, examples }], round: 2 })`. Each part comes back\n" +
      "  with its own decision; reuse a part decided `reuse`, and write the rest and the code joining them.\n" +
      "- Answer an ask once. A call with `round: 2` asks nothing more; if it is still undecided, decide by\n" +
      "  reading.\n" +
      "- **You MUST NOT reuse as a drop-in a candidate that fails one of your examples**",
  },
];

/** What the `no-marker` arm changes in the prompt (#2346 item 2): a `none` writes no marker. */
export const NO_MARKER_PROMPT_EDITS: readonly { readonly from: string; readonly to: string }[] = [
  {
    from: "`none` → write it, starting with\n   `// yakcc: NONE <the reason>`.",
    to: "`none` → write it, with no comment about yakcc\n   in the code.",
  },
];

/** The prompt for a project's experiment arm (#2034): the default's, with the arm's edits. */
export function promptForArm(text: string, settings: ArmSettings = ARM_SETTINGS): string {
  let out = text;
  if (settings.asks) for (const e of ASKS_PROMPT_EDITS) out = out.replace(e.from, e.to);
  if (settings.noMarker) for (const e of NO_MARKER_PROMPT_EDITS) out = out.replace(e.from, e.to);
  return out;
}

/**
 * Write the prompt into the project (`.yakcc/discovery-prompt.md`), as the project's arm has it;
 * returns its path.
 */
export function writeProjectPrompt(
  targetDir: string,
  settings: ArmSettings = ARM_SETTINGS,
): string {
  const path = join(targetDir, PROJECT_PROMPT_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, promptForModel(promptForArm(discoveryPromptText(), settings)), "utf-8");
  return path;
}
