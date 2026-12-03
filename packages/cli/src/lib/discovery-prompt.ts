// SPDX-License-Identifier: Apache-2.0
/**
 * The discovery prompt, copied into a project (#1653).
 *
 * `yakcc init` used to make CLAUDE.md and .claude/settings.json point at
 * `docs/system-prompts/yakcc-discovery.md`, a path that exists only in yakcc's own repository, so in
 * every other project the import dangled and the model never saw the prompt. The prompt now ships
 * in the CLI's package (`dist/yakcc-discovery.md`, copied by scripts/copy-discovery-prompt.mjs) and
 * `init` copies it to `.yakcc/discovery-prompt.md`, which is what the project's files refer to.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where the prompt lives in a project, relative to its root. */
export const PROJECT_PROMPT_PATH = ".yakcc/discovery-prompt.md";

const SHIPPED_NAME = "yakcc-discovery.md";
const REPO_PATH = join("docs", "system-prompts", SHIPPED_NAME);

/**
 * The prompt's text, from the installed package or, in a checkout, from the repository. Undefined
 * when neither has it.
 */
export function readShippedPrompt(): string | undefined {
  let dir = dirname(fileURLToPath(import.meta.url));
  // The bundle is dist/bin.js beside dist/yakcc-discovery.md; a checkout has the file some levels
  // up, under docs/.
  for (let depth = 0; depth < 8; depth++) {
    for (const candidate of [join(dir, SHIPPED_NAME), join(dir, REPO_PATH)]) {
      if (existsSync(candidate)) return readFileSync(candidate, "utf-8");
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/**
 * Write the prompt into the project. Returns false, writing nothing, when this install has no
 * prompt to copy: the caller must then not point anything at it.
 */
export function installProjectPrompt(targetDir: string): boolean {
  const text = readShippedPrompt();
  if (text === undefined) return false;
  const path = join(targetDir, PROJECT_PROMPT_PATH);
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path) || readFileSync(path, "utf-8") !== text) writeFileSync(path, text, "utf-8");
  return true;
}

/** Remove the project's copy. */
export function removeProjectPrompt(targetDir: string): void {
  rmSync(join(targetDir, PROJECT_PROMPT_PATH), { force: true });
}
