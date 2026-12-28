// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-HOOKS-WINDSURF-INSTALL-001
// title: yakcc hooks windsurf install — the MCP and rules files Windsurf (Devin Desktop) reads
// status: revised (#2793 P2, the steward on #1667 12-28 16:45; first decided WI-687-S3)
// rationale:
//   The first version wrote a `hooks.yakcc` key in `.windsurf/settings.json` and a marker file,
//   "a stub configuration that documents the intended wiring". Windsurf never read either, so a
//   project set up for it never saw yakcc (lane:c's report, #1667 12-28 16:45). Windsurf is now
//   Devin Desktop, and reads project MCP servers from `.devin/mcp_config.json` and project rules
//   from `.devin/rules/*.md` (docs.devin.ai/desktop, 12-28). Those are written now
//   (DEC-CLI-AGENT-SETUP-001), with the discovery prompt in `.yakcc/discovery-prompt.md` as for
//   Claude Code, and the old stub and marker are removed wherever they are found. No hook is
//   written: none is shown to work for this agent in a gate step yet.

import { existsSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Logger } from "../index.js";
import { WINDSURF_SETUP, removeAgentSetup, writeAgentSetup } from "../lib/agent-setup.js";
import { writeProjectPrompt } from "../lib/discovery-prompt.js";
import { removeLauncherIfUnused } from "../lib/hook-launcher.js";
import { RC_FILENAME, addInstalledHook, readRc, removeInstalledHook } from "../lib/yakccrc.js";

/** The first version's marker file, in `.windsurf/`. */
const LEGACY_MARKER_FILENAME = "yakcc-windsurf-hook.json";

/** The first version's settings entry carried this. */
const LEGACY_SETTINGS_MARKER = "yakcc-hook-v1-windsurf";

/**
 * Remove the first version's stub: the `hooks.yakcc` key in `.windsurf/settings.json` (the file
 * too, when nothing else is left in it) and its marker file. Returns whether anything was removed.
 */
export function removeLegacyWindsurfStub(targetDir: string): boolean {
  let removed = false;
  const dir = join(targetDir, ".windsurf");
  const marker = join(dir, LEGACY_MARKER_FILENAME);
  if (existsSync(marker)) {
    rmSync(marker);
    removed = true;
  }
  const settingsPath = join(dir, "settings.json");
  if (existsSync(settingsPath)) {
    let settings: Record<string, unknown>;
    try {
      settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    } catch {
      return removed;
    }
    const hooks = settings.hooks as Record<string, unknown> | undefined;
    const entry = hooks?.yakcc as Record<string, unknown> | undefined;
    if (entry?._yakcc === LEGACY_SETTINGS_MARKER) {
      const { yakcc: _stub, ...rest } = hooks as Record<string, unknown>;
      const { hooks: _hooks, ...others } = settings;
      const next = Object.keys(rest).length > 0 ? { ...others, hooks: rest } : others;
      if (Object.keys(next).length === 0) rmSync(settingsPath);
      else writeFileSync(settingsPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
      removed = true;
    }
  }
  // The directory, when the stub was all it held.
  try {
    if (existsSync(dir)) rmdirSync(dir);
  } catch {
    // Not empty: the user's.
  }
  return removed;
}

/**
 * Handler for `yakcc hooks windsurf install [--target <dir>] [--uninstall]`.
 *
 * Install: writes `.devin/mcp_config.json` (the `yakcc` server, merged with any others),
 * `.devin/rules/yakcc.md` (the discovery prompt, always on) and `.yakcc/discovery-prompt.md`, and
 * removes the first version's stub. Uninstall: removes what install wrote. Both are idempotent.
 */
export async function hooksWindsurfInstall(
  argv: readonly string[],
  logger: Logger,
): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      target: { type: "string", short: "t" },
      uninstall: { type: "boolean" },
    },
    allowPositionals: false,
    strict: true,
  });
  const targetDir = values.target ?? ".";

  if (values.uninstall) {
    let removed: string[];
    try {
      removed = removeAgentSetup(targetDir, WINDSURF_SETUP);
      if (removeLegacyWindsurfStub(targetDir)) removed.push(".windsurf/ stub");
    } catch (err) {
      logger.error(`error: cannot remove yakcc's ${WINDSURF_SETUP.label} set-up: ${String(err)}`);
      return 1;
    }
    logger.log(
      removed.length > 0
        ? `yakcc removed from ${WINDSURF_SETUP.label}: ${removed.join(", ")}`
        : `yakcc is not set up for ${WINDSURF_SETUP.label}: nothing to remove.`,
    );
    try {
      removeInstalledHook(targetDir, "windsurf");
      removeLauncherIfUnused(targetDir, readRc(targetDir)?.installedHooks ?? []);
    } catch (err) {
      logger.error(`warning: cannot update ${RC_FILENAME}: ${String(err)} — continuing`);
    }
    return 0;
  }

  let wrote: string[];
  try {
    wrote = writeAgentSetup(targetDir, WINDSURF_SETUP);
    writeProjectPrompt(targetDir);
    removeLegacyWindsurfStub(targetDir);
  } catch (err) {
    logger.error(`error: cannot set up ${WINDSURF_SETUP.label}: ${String(err)}`);
    return 1;
  }
  logger.log(`yakcc set up for ${WINDSURF_SETUP.label}: ${wrote.join(", ")}`);
  try {
    addInstalledHook(targetDir, "windsurf");
  } catch (err) {
    logger.error(`warning: cannot update ${RC_FILENAME}: ${String(err)} — continuing`);
  }
  return 0;
}
