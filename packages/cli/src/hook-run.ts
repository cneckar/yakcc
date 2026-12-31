// SPDX-License-Identifier: Apache-2.0
/**
 * The hook commands' one dispatch, shared by the full CLI (index.ts) and the hook-only entry
 * (hook-bin.ts), so the two give the same output for the same payload (steward 12-23 22:05 on
 * #1667, ruling 2: one implementation, two entries, not a fork).
 */
import { HOOK_CHECK_ENV } from "./lib/hook-command.js";
import { recordRun } from "./lib/runs.js";

export const HOOK_COMMANDS = ["hook-intercept", "hook-prompt", "hook-end"] as const;
export type HookCommand = (typeof HOOK_COMMANDS)[number];

export function isHookCommand(command: string | undefined): command is HookCommand {
  return (HOOK_COMMANDS as readonly (string | undefined)[]).includes(command);
}

interface HookLogger {
  log(message: string): void;
  error(message: string): void;
}

/** Runs a hook command: `argv[0]` is the command, the rest its arguments. */
export async function runHook(argv: ReadonlyArray<string>, logger: HookLogger): Promise<number> {
  const [command, ...args] = argv;
  if (!isHookCommand(command)) throw new Error(`not a hook command: ${command}`);
  // Only the command's own code is loaded: hook-end does not load the prompt hook's search.
  const run = await loadHook(command);
  // `init` proving a hook command it wrote (HOOK_CHECK_ENV): the shell found and started this
  // version, and its code loaded. Nothing is read, recorded, searched or held.
  if (process.env[HOOK_CHECK_ENV] === "1") return 0;
  // Each hook run is recorded locally so `yakcc stats` can say in how many sessions no hook ran
  // (lib/runs.ts).
  let code: number;
  try {
    code = await run(args, logger);
  } catch (err) {
    recordRun({
      t: Date.now(),
      what: command,
      project: process.cwd(),
      failed: String(err).slice(0, 300),
    });
    throw err;
  }
  recordRun({
    t: Date.now(),
    what: command,
    project: process.cwd(),
    ...(code !== 0 ? { failed: `exited ${code}` } : {}),
  });
  return code;
}

type HookFn = (args: ReadonlyArray<string>, logger: HookLogger) => Promise<number>;

async function loadHook(command: HookCommand): Promise<HookFn> {
  switch (command) {
    case "hook-intercept": {
      // The PreToolUse hook (DEC-CLI-HOOK-INTERCEPT-001), for every Edit/Write/MultiEdit.
      const { hookIntercept } = await import("./commands/hook-intercept.js");
      return (args, logger) => hookIntercept([...args], logger);
    }
    case "hook-prompt": {
      // The UserPromptSubmit hook (#1705, DEC-CLI-HOOK-PROMPT-001): module candidates for the
      // request as additionalContext; `--build` caches the catalog's index.
      const { hookPrompt } = await import("./commands/hook-prompt.js");
      return (args, logger) => hookPrompt([...args], logger);
    }
    case "hook-end": {
      // The SessionEnd hook (#2029, DEC-FIELD-FEEDBACK-001): records session.end.
      const { hookEnd } = await import("./commands/hook-end.js");
      return (args) => hookEnd({ args });
    }
  }
}
