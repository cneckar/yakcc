// SPDX-License-Identifier: Apache-2.0
//
// agent-setup.ts — the files an agent other than Claude Code reads, written by `init --ide`
//
// @decision DEC-CLI-AGENT-SETUP-001
// title: an agent is set up by writing the MCP and rules files its current version reads
// status: accepted (#2793 P2, the steward on #1667 12-28 16:45)
// rationale:
//   The earlier installers wrote a `hooks.yakcc` key and a marker file that no agent reads, so an
//   agent "set up" by `init --ide` never saw yakcc (lane:c's report, #1667 12-28 16:45). What an
//   agent does read, from its own documentation as of 12-28: the project's MCP server file and a
//   project rules file. Each agent below is one entry: where its MCP file and its rules file are,
//   and the header its rules file needs. The MCP entry is Claude Code's (`YAKCC_MCP_ENTRY`), and
//   the rules are the discovery prompt `.yakcc/discovery-prompt.md` holds, so every agent is told
//   the same thing. Hooks are not written for these agents: none is shown to work in a gate step
//   yet, and an unproven hook would be read as low adherence (#2793).

import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { ARM_SETTINGS, type ArmSettings } from "@yakcc/contracts";
import type { Logger } from "../index.js";
import {
  discoveryPromptText,
  promptForArm,
  promptForModel,
  writeProjectPrompt,
} from "./discovery-prompt.js";
import { removeLauncherIfUnused } from "./hook-launcher.js";
import { YAKCC_MCP_ENTRY, removeMcpJsonEntry, writeMcpJsonEntry } from "./mcp-config.js";
import { RC_FILENAME, addInstalledHook, readRc, removeInstalledHook } from "./yakccrc.js";

/** The first line of a rules file yakcc wrote after its header: how uninstall knows it is ours. */
export const RULES_MARKER =
  "<!-- yakcc-discovery-rules-v1: written by `yakcc init`; `yakcc uninstall` removes it -->";

export interface AgentSetup {
  /** The agent's name as `--ide` takes it. */
  readonly ide: string;
  /** The agent as its users know it now, for messages. */
  readonly label: string;
  /** The project file its MCP servers are read from (`{ "mcpServers": { … } }`). */
  readonly mcpFile: string;
  /** The project rules file yakcc writes. */
  readonly rulesFile: string;
  /** What the rules file starts with, so the agent applies it to every request. */
  readonly rulesHeader: string;
  /**
   * The vendor documentation the paths rest on, and the date it was read (the steward, #1667
   * 12-28 17:45: an agent set up by its files is "set up, not run in the agent", with its source).
   */
  readonly docs: { readonly url: string; readonly read: string };
  /**
   * The first installer's stub, removed on install and uninstall: a `hooks.yakcc` entry carrying
   * `settingsMarker` in `<dir>/settings.json`, and the marker file `<dir>/<markerFile>`.
   */
  readonly legacy?: {
    readonly dir: string;
    readonly markerFile: string;
    readonly settingsMarker: string;
  };
}

/**
 * Windsurf, now Devin Desktop (Cascade was replaced by Devin Local on 2026-07-01): project MCP
 * servers in `.devin/mcp_config.json`, project rules in `.devin/rules/*.md`, with `trigger:
 * always_on` for a rule that applies to every request (docs.devin.ai/desktop, 12-28).
 */
export const WINDSURF_SETUP: AgentSetup = {
  ide: "windsurf",
  label: "Windsurf (Devin Desktop)",
  mcpFile: join(".devin", "mcp_config.json"),
  rulesFile: join(".devin", "rules", "yakcc.md"),
  rulesHeader: "---\ntrigger: always_on\n---\n",
  docs: { url: "https://docs.devin.ai/desktop", read: "2026-12-28" },
  legacy: {
    dir: ".windsurf",
    markerFile: "yakcc-windsurf-hook.json",
    settingsMarker: "yakcc-hook-v1-windsurf",
  },
};

/**
 * Cursor (Grok Build since 2026; its paths are unchanged): project MCP servers in
 * `.cursor/mcp.json`, project rules in `.cursor/rules/*.mdc`, with `alwaysApply: true` for a rule
 * that applies to every request (docs.grok.com/build, 12-28).
 */
export const CURSOR_SETUP: AgentSetup = {
  ide: "cursor",
  label: "Cursor (Grok Build)",
  mcpFile: join(".cursor", "mcp.json"),
  rulesFile: join(".cursor", "rules", "yakcc.mdc"),
  rulesHeader:
    "---\ndescription: How to look for existing code with yakcc before writing it\nalwaysApply: true\n---\n",
  legacy: {
    dir: ".cursor",
    markerFile: "yakcc-cursor-hook.json",
    settingsMarker: "yakcc-hook-v1-cursor",
  },
  docs: { url: "https://docs.grok.com/build", read: "2026-12-28" },
};

/**
 * The agents set up by their files, by `--ide` name: "set up, not run in the agent". Claude Code
 * is supported (run in the agent on every change) and set up by its own installer; the others are
 * not set up (#2793 P2).
 */
export const AGENT_SETUPS: Readonly<Record<string, AgentSetup>> = {
  cursor: CURSOR_SETUP,
  windsurf: WINDSURF_SETUP,
};

/** The rules text an agent is given: the project's discovery prompt, as Claude Code reads it. */
export function agentRulesText(setup: AgentSetup, settings: ArmSettings = ARM_SETTINGS): string {
  return `${setup.rulesHeader}${RULES_MARKER}\n\n${promptForModel(promptForArm(discoveryPromptText(), settings))}`;
}

/** Write the agent's MCP entry and rules file into the project. Returns the paths written. */
export function writeAgentSetup(
  targetDir: string,
  setup: AgentSetup,
  settings: ArmSettings = ARM_SETTINGS,
): string[] {
  writeMcpJsonEntry(targetDir, "yakcc", YAKCC_MCP_ENTRY, setup.mcpFile);
  const rules = join(targetDir, setup.rulesFile);
  mkdirSync(dirname(rules), { recursive: true });
  writeFileSync(rules, agentRulesText(setup, settings), "utf-8");
  return [setup.mcpFile, setup.rulesFile];
}

/** Whether the rules file at `path` is one yakcc wrote. */
function ownRules(path: string): boolean {
  return existsSync(path) && readFileSync(path, "utf-8").includes(RULES_MARKER);
}

/**
 * Remove what `writeAgentSetup` wrote: the `yakcc` MCP entry (the file too, when nothing else is
 * left in it) and the rules file, only if yakcc wrote it. Directories the agent made stay; one
 * yakcc made and left empty goes. Returns the paths removed.
 */
export function removeAgentSetup(targetDir: string, setup: AgentSetup): string[] {
  const removed: string[] = [];
  if (removeMcpJsonEntry(targetDir, "yakcc", setup.mcpFile)) removed.push(setup.mcpFile);
  const rules = join(targetDir, setup.rulesFile);
  if (ownRules(rules)) {
    rmSync(rules);
    removed.push(setup.rulesFile);
  }
  for (const file of [setup.rulesFile, setup.mcpFile]) removeEmptyParents(targetDir, file);
  return removed;
}

/** Remove the directories of `file` under `targetDir` that are now empty, innermost first. */
function removeEmptyParents(targetDir: string, file: string): void {
  let dir = dirname(file);
  while (dir !== "." && dir !== "") {
    const abs = join(targetDir, dir);
    try {
      rmdirSync(abs);
    } catch {
      // Not empty, or not there: what the agent or the user keeps stays.
      return;
    }
    dir = dirname(dir);
  }
}

/**
 * Remove the first installer's stub (`AgentSetup.legacy`): the `hooks.yakcc` key in
 * `<dir>/settings.json` (the file too, when nothing else is left in it), its marker file, and the
 * directory when the stub was all it held. Returns whether anything was removed.
 */
export function removeLegacyStub(targetDir: string, setup: AgentSetup): boolean {
  if (setup.legacy === undefined) return false;
  let removed = false;
  const dir = join(targetDir, setup.legacy.dir);
  const marker = join(dir, setup.legacy.markerFile);
  if (existsSync(marker)) {
    rmSync(marker);
    removed = true;
  }
  const settingsPath = join(dir, "settings.json");
  if (existsSync(settingsPath)) {
    let settings: Record<string, unknown> | null = null;
    try {
      settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    } catch {
      // Not JSON: not ours to touch.
    }
    const hooks = settings?.hooks as Record<string, unknown> | undefined;
    const entry = hooks?.yakcc as Record<string, unknown> | undefined;
    if (settings !== null && entry?._yakcc === setup.legacy.settingsMarker) {
      const { yakcc: _stub, ...rest } = hooks as Record<string, unknown>;
      const { hooks: _hooks, ...others } = settings;
      const next = Object.keys(rest).length > 0 ? { ...others, hooks: rest } : others;
      if (Object.keys(next).length === 0) rmSync(settingsPath);
      else writeFileSync(settingsPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
      removed = true;
    }
  }
  removeEmptyParents(targetDir, join(setup.legacy.dir, "settings.json"));
  return removed;
}

/**
 * `yakcc hooks <agent> install [--target <dir>] [--uninstall]` for an agent set up by its files.
 * Install writes the agent's MCP entry and rules (`writeAgentSetup`) and the project prompt, and
 * removes the first installer's stub; uninstall removes what install wrote. Both are idempotent,
 * and both record the agent in `.yakccrc.json`'s `installedHooks`.
 */
export async function agentInstall(
  argv: readonly string[],
  logger: Logger,
  setup: AgentSetup,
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
      removed = removeAgentSetup(targetDir, setup);
      if (removeLegacyStub(targetDir, setup)) removed.push(`${setup.legacy?.dir}/ stub`);
    } catch (err) {
      logger.error(`error: cannot remove yakcc's ${setup.label} set-up: ${String(err)}`);
      return 1;
    }
    logger.log(
      removed.length > 0
        ? `yakcc removed from ${setup.label}: ${removed.join(", ")}`
        : `yakcc is not set up for ${setup.label}: nothing to remove.`,
    );
    try {
      removeInstalledHook(targetDir, setup.ide);
      removeLauncherIfUnused(targetDir, readRc(targetDir)?.installedHooks ?? []);
    } catch (err) {
      logger.error(`warning: cannot update ${RC_FILENAME}: ${String(err)} — continuing`);
    }
    return 0;
  }

  let wrote: string[];
  try {
    wrote = writeAgentSetup(targetDir, setup);
    writeProjectPrompt(targetDir);
    removeLegacyStub(targetDir, setup);
  } catch (err) {
    logger.error(`error: cannot set up ${setup.label}: ${String(err)}`);
    return 1;
  }
  logger.log(`yakcc set up for ${setup.label}: ${wrote.join(", ")}`);
  try {
    addInstalledHook(targetDir, setup.ide);
  } catch (err) {
    logger.error(`warning: cannot update ${RC_FILENAME}: ${String(err)} — continuing`);
  }
  return 0;
}
