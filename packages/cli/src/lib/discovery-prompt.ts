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

/** Write the prompt into the project (`.yakcc/discovery-prompt.md`); returns its path. */
export function writeProjectPrompt(targetDir: string): string {
  const path = join(targetDir, PROJECT_PROMPT_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, promptForModel(discoveryPromptText()), "utf-8");
  return path;
}
