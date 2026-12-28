// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc mcp` runs itself again with its memory bounded (the steward, #1667 12-27 20:45), as
 * `yakcc shave` runs itself again for its young generation (bin.ts):
 *
 * - one malloc arena (`MALLOC_ARENA_MAX=1`): glibc gives each thread that allocates an arena of its
 *   own, and arenas outlive their threads, so the memory the warm-up's and the readable passes'
 *   workers allocated outside V8's heap stayed in the server after they ended. In the gate's
 *   `server-memory` step it held the idle server at 649 to 776 MB; with one arena, 494 to 506
 *   (#1667 12-27 19:53, 20:03). No effect off glibc.
 * - a heap limit for the main thread, given on the command line after NODE_OPTIONS is read, so a
 *   `--max-old-space-size` there cannot raise it (Node: options on the command line take
 *   precedence): under `--max-old-space-size=8192` the main thread kept enough garbage to put the
 *   server at 1,559 MB, over the 1.5 GB bar (#1667 12-27 20:15). The workers' own caps are held by
 *   the server itself (worker-cap.ts in @yakcc/mcp-registry).
 *
 * `YAKCC_MCP_MALLOC_ARENAS` and `YAKCC_MCP_HEAP_MB` set either, `0` turns either off; with both off
 * the server is not run again.
 */
import { spawn } from "node:child_process";

/** The main thread's heap limit unless `YAKCC_MCP_HEAP_MB` says otherwise, in MB (438 MB at most in the gate, #1667 12-27 21:00). */
export const MCP_HEAP_MB = 1024;

/** The malloc arenas unless `YAKCC_MCP_MALLOC_ARENAS` says otherwise. */
export const MCP_MALLOC_ARENAS = 1;

/** Set in the server run again, so it does not run itself a third time. */
export const MCP_RELAUNCHED_ENV = "YAKCC_MCP_RELAUNCHED";

export interface McpRelaunch {
  readonly argv: readonly string[];
  readonly env: Record<string, string | undefined>;
}

/** A positive whole number from `value`, `fallback` when unset, or undefined for `0` or `off`. */
function setting(value: string | undefined, fallback: number, name: string): number | undefined {
  if (value === undefined || value.trim() === "") return fallback;
  const v = value.trim().toLowerCase();
  if (v === "0" || v === "off") return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1)
    throw new Error(`${name} must be a positive whole number, or 0 or off (it is ${value})`);
  return n;
}

/**
 * How to run `yakcc mcp` again, or undefined when it is not to be: another command, the run that
 * is already the second, a packaged binary (whose Node takes no flags of its own), or both settings
 * off.
 */
export function mcpRelaunch(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  execArgv: readonly string[],
  entry: string,
  packaged: boolean,
): McpRelaunch | undefined {
  if (args[0] !== "mcp") return undefined;
  if (env[MCP_RELAUNCHED_ENV] !== undefined) return undefined;
  if (packaged) return undefined;
  const heap = setting(env.YAKCC_MCP_HEAP_MB, MCP_HEAP_MB, "YAKCC_MCP_HEAP_MB");
  const arenas = setting(env.YAKCC_MCP_MALLOC_ARENAS, MCP_MALLOC_ARENAS, "YAKCC_MCP_MALLOC_ARENAS");
  if (heap === undefined && arenas === undefined) return undefined;
  return {
    // After execArgv, so that the limit is the last one given.
    argv: [
      ...execArgv,
      ...(heap === undefined ? [] : [`--max-old-space-size=${heap}`]),
      entry,
      ...args,
    ],
    env: {
      ...env,
      ...(arenas === undefined ? {} : { MALLOC_ARENA_MAX: String(arenas) }),
      [MCP_RELAUNCHED_ENV]: "1",
    },
  };
}

/**
 * Runs the server again as `plan` says, its stdio the same as this process's, and resolves to the
 * exit code to end with; undefined when it could not start (the server then runs here, as before).
 * Not spawnSync: this process passes on the signals it gets (a client ending the server sends
 * SIGTERM), so the second server never outlives the first.
 */
export function runMcpRelaunch(plan: McpRelaunch): Promise<number | undefined> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, plan.argv, {
      stdio: "inherit",
      env: plan.env as NodeJS.ProcessEnv,
    });
    const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
    const pass = (s: NodeJS.Signals) => () => {
      child.kill(s);
    };
    const handlers = signals.map((s) => [s, pass(s)] as const);
    for (const [s, h] of handlers) process.on(s, h);
    let started = false;
    child.once("spawn", () => {
      started = true;
    });
    child.once("error", () => {
      if (!started) {
        for (const [s, h] of handlers) process.off(s, h);
        resolve(undefined);
      }
    });
    child.once("exit", (code, signal) => {
      for (const [s, h] of handlers) process.off(s, h);
      const n = signal === null ? 0 : { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 }[signal as string];
      resolve(code ?? 128 + (n ?? 1));
    });
  });
}
