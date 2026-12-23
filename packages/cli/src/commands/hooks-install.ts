// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-HOOKS-INSTALL-002
// title: Replace v0 CLAUDE.md facade with real settings.json hook wiring
// status: decided (WI-V05-CLI-INSTALL-RETIRE-FACADE #203)
// rationale:
//   Per DEC-HOOK-LAYER-001 (docs/archive/developer/adr/hook-layer-architecture.md):
//   D-HOOK-1 → Claude Code is the first IDE target.
//   D-HOOK-2 → tool-call interception via settings.json PreToolUse hook entry
//               for Edit|Write|MultiEdit tool calls.
//   The install command writes the yakcc PreToolUse block to .claude/settings.json
//   (idempotent read-modify-write) and removes the v0 .claude/CLAUDE.md stub
//   (Sacred Practice #12 — no parallel mechanisms may coexist).
//   The hook subprocess (yakcc hook-intercept) is provided by WI-HOOK-PHASE-1-MVP (#216).
//   Uninstall reads settings.json and strips the yakcc-marked entry, then writes back.
//
// Supersedes DEC-CLI-HOOKS-INSTALL-001 (v0 CLAUDE.md stub; WI-009).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Logger } from "../index.js";
import { hookCommand } from "../lib/hook-command.js";
import { removeLauncherIfUnused, writeLauncher } from "../lib/hook-launcher.js";
import { readRc } from "../lib/yakccrc.js";
import { RC_FILENAME, addInstalledHook, removeInstalledHook } from "../lib/yakccrc.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Claude Code settings.json hook event for pre-tool-call interception (D-HOOK-2). */
const HOOK_EVENT = "PreToolUse";

/** Tool names the yakcc hook intercepts (D-HOOK-2: Edit/Write/MultiEdit). */
const HOOK_MATCHER = "Edit|Write|MultiEdit";

/** Subprocess command Claude Code spawns per intercepted tool call.
 *  Implementation provided by WI-HOOK-PHASE-1-MVP (#216). */
const HOOK_COMMAND = hookCommand("hook-intercept");

/** Marker placed on the inner hook object so the installer can find and remove it. */
const YAKCC_MARKER = "yakcc-hook-v1";

/**
 * The prompt hook (#1705, DEC-CLI-HOOK-PROMPT-001): on each request, module candidates from the
 * registry go to the model as context. UserPromptSubmit entries take no matcher.
 */
const PROMPT_EVENT = "UserPromptSubmit";
const PROMPT_COMMAND = hookCommand("hook-prompt");

/**
 * The end-of-session hook (#2029, DEC-FIELD-FEEDBACK-001): records the session's end for field
 * feedback. SessionEnd entries take no matcher.
 */
const END_EVENT = "SessionEnd";
const END_COMMAND = hookCommand("hook-end");

/** Each yakcc hook: its event, matcher (none for UserPromptSubmit or SessionEnd) and command. */
const YAKCC_HOOKS: readonly { event: string; matcher?: string; command: string }[] = [
  { event: HOOK_EVENT, matcher: HOOK_MATCHER, command: HOOK_COMMAND },
  { event: PROMPT_EVENT, command: PROMPT_COMMAND },
  { event: END_EVENT, command: END_COMMAND },
];

// ---------------------------------------------------------------------------
// Types for the settings.json shape
// ---------------------------------------------------------------------------

interface YakccHookObject {
  type: string;
  command: string;
  _yakcc: string;
}

interface HookObject {
  type: string;
  command: string;
  _yakcc?: string | undefined;
}

interface HookEntry {
  matcher?: string;
  hooks: HookObject[];
}

interface ClaudeSettings {
  hooks?: Record<string, HookEntry[]>;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Settings helpers
// ---------------------------------------------------------------------------

function readSettings(settingsPath: string): ClaudeSettings {
  if (!existsSync(settingsPath)) return {};
  try {
    return JSON.parse(readFileSync(settingsPath, "utf-8")) as ClaudeSettings;
  } catch {
    // Corrupt or non-JSON settings — start fresh rather than aborting.
    return {};
  }
}

function writeSettings(settingsPath: string, settings: ClaudeSettings): void {
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf-8");
}

function buildYakccHookObject(command: string): YakccHookObject {
  return { type: "command", command, _yakcc: YAKCC_MARKER };
}

function isYakccEntry(entry: HookEntry): boolean {
  return entry.hooks.some((h) => h._yakcc === YAKCC_MARKER);
}

// ---------------------------------------------------------------------------
// Install / uninstall logic
// ---------------------------------------------------------------------------

function applyInstall(settings: ClaudeSettings): {
  settings: ClaudeSettings;
  alreadyInstalled: boolean;
} {
  const hooks: Record<string, HookEntry[]> = { ...(settings.hooks ?? {}) };
  let added = false;
  for (const h of YAKCC_HOOKS) {
    const eventHooks = hooks[h.event] ?? [];
    if (eventHooks.some(isYakccEntry)) {
      // An earlier version's command (a bare `yakcc ...`, which a shell finds only after a global
      // install): today's, in place (#1667 12-23 16:10 item 3).
      const stale = eventHooks.some((e) =>
        e.hooks.some((x) => x._yakcc === YAKCC_MARKER && x.command !== h.command),
      );
      if (stale) {
        hooks[h.event] = eventHooks.map((e) =>
          isYakccEntry(e)
            ? {
                ...e,
                hooks: e.hooks.map((x) =>
                  x._yakcc === YAKCC_MARKER ? { ...x, command: h.command } : x,
                ),
              }
            : e,
        );
        added = true;
      }
      continue;
    }
    const entry: HookEntry = {
      ...(h.matcher !== undefined ? { matcher: h.matcher } : {}),
      hooks: [buildYakccHookObject(h.command)],
    };
    hooks[h.event] = [...eventHooks, entry];
    added = true;
  }
  return added
    ? { settings: { ...settings, hooks }, alreadyInstalled: false }
    : { settings, alreadyInstalled: true };
}

function applyUninstall(settings: ClaudeSettings): {
  settings: ClaudeSettings;
  wasInstalled: boolean;
} {
  const hooks: Record<string, HookEntry[]> = { ...(settings.hooks ?? {}) };
  let wasInstalled = false;
  for (const event of new Set(YAKCC_HOOKS.map((h) => h.event))) {
    const eventHooks = hooks[event] ?? [];
    const filtered = eventHooks.filter((e) => !isYakccEntry(e));
    if (filtered.length === eventHooks.length) continue;
    wasInstalled = true;
    if (filtered.length === 0) delete hooks[event];
    else hooks[event] = filtered;
  }
  if (!wasInstalled) return { settings, wasInstalled: false };
  const newSettings: ClaudeSettings =
    Object.keys(hooks).length > 0
      ? { ...settings, hooks }
      : (({ hooks: _h, ...rest }) => rest)(settings as ClaudeSettings & { hooks: unknown });
  return { settings: newSettings, wasInstalled: true };
}

// ---------------------------------------------------------------------------
// Command handler
// ---------------------------------------------------------------------------

/**
 * Handler for `yakcc hooks claude-code install [--target <dir>] [--uninstall]`.
 *
 * Install: writes a yakcc PreToolUse hook entry to .claude/settings.json
 *   and removes the v0 .claude/CLAUDE.md stub if present.
 * Uninstall: removes the yakcc hook entry from .claude/settings.json.
 * Both paths are idempotent.
 *
 * @param argv - Remaining argv after `hooks claude-code install` has been consumed.
 * @param logger - Output sink.
 * @returns Process exit code (0 = success, 1 = error).
 */
export async function hooksClaudeCodeInstall(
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
  const claudeDir = join(targetDir, ".claude");
  const settingsPath = join(claudeDir, "settings.json");

  try {
    mkdirSync(claudeDir, { recursive: true });
  } catch (err) {
    logger.error(`error: cannot create ${claudeDir}: ${String(err)}`);
    return 1;
  }

  // --- Uninstall path ---
  if (values.uninstall) {
    const { settings: updated, wasInstalled } = applyUninstall(readSettings(settingsPath));
    if (!wasInstalled) {
      logger.log("yakcc hook not installed — nothing to uninstall.");
      return 0;
    }
    try {
      writeSettings(settingsPath, updated);
    } catch (err) {
      logger.error(`error: cannot write ${settingsPath}: ${String(err)}`);
      return 1;
    }
    logger.log(`yakcc hook removed from ${settingsPath}`);
    // --- WI-759: update .yakccrc.json.installedHooks ---
    try {
      removeInstalledHook(targetDir, "claude-code");
      removeLauncherIfUnused(targetDir, readRc(targetDir)?.installedHooks ?? []);
    } catch (err) {
      logger.error(`warning: cannot update ${RC_FILENAME}: ${String(err)} — continuing`);
    }
    return 0;
  }

  // --- Install path ---
  const { settings: updated, alreadyInstalled } = applyInstall(readSettings(settingsPath));
  try {
    writeSettings(settingsPath, updated);
  } catch (err) {
    logger.error(`error: cannot write ${settingsPath}: ${String(err)}`);
    return 1;
  }

  // `.claude/CLAUDE.md` is left alone (#1653). An earlier version deleted it here as a "v0 stub",
  // with no check of what it held; it is a file Claude Code reads and a user may have written.

  const telemetryDir = process.env.YAKCC_TELEMETRY_DIR ?? join(homedir(), ".yakcc", "telemetry");
  if (alreadyInstalled) {
    logger.log(`yakcc hook already installed at ${settingsPath} (idempotent).`);
  } else {
    // In plain words (#2346, the outside developer's path): the hook events and commands are in
    // the settings file for whoever wants them; what a person needs is what changes.
    const telemetry =
      process.env.YAKCC_TELEMETRY_DISABLED === "1"
        ? "telemetry is off (YAKCC_TELEMETRY_DISABLED=1)"
        : `its telemetry (counts and hashes, never source) goes to ${telemetryDir}`;
    logger.log(
      `yakcc hook installed at ${settingsPath}: Claude Code now runs yakcc on each prompt, before each file write and at session end; ${telemetry}.`,
    );
  }
  // --- WI-759: update .yakccrc.json.installedHooks ---
  try {
    addInstalledHook(targetDir, "claude-code");
    writeLauncher(targetDir);
  } catch (err) {
    logger.error(`warning: cannot update ${RC_FILENAME}: ${String(err)} — continuing`);
  }
  return 0;
}
