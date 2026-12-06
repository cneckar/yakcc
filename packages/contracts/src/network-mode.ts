// SPDX-License-Identifier: Apache-2.0
/**
 * The network mode of a project (DEC-CLI-NETWORK-MODES-001): the one place that decides what
 * yakcc may fetch and what it may send.
 *
 * | Mode        | Fetches                               | Sends                                  |
 * |-------------|---------------------------------------|----------------------------------------|
 * | `global`    | seed, embedding model, the commons    | new atoms to the commons; telemetry    |
 * | `local`     | seed, embedding model                 | nothing                                |
 * | `airgapped` | nothing                               | nothing                                |
 *
 * Every command, the hook, the MCP server, telemetry and the embedding loader ask this function,
 * so they cannot disagree. Nothing else reads `mode`, `YAKCC_AIRGAP`, `YAKCC_AIRGAPPED` or
 * `YAKCC_LOCAL`.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type NetworkMode = "global" | "local" | "airgapped";

const RC = ".yakccrc.json";

/** The nearest `.yakccrc.json` at or above `dir`, or undefined. */
export function findProjectRc(dir: string): string | undefined {
  let at = resolve(dir);
  for (;;) {
    const rc = join(at, RC);
    if (existsSync(rc)) return rc;
    const up = dirname(at);
    if (up === at) return undefined;
    at = up;
  }
}

/**
 * The mode in force for work done in `dir`.
 *
 * `YAKCC_AIRGAP=1` (alias `YAKCC_AIRGAPPED=1`) is airgapped whatever the project says.
 * `YAKCC_LOCAL=1` is at least local: nothing is sent, whatever the project says, and the project
 * can still be airgapped. It is for a script that must not publish and has no project file, such
 * as a CI job that shaves. An environment variable only restricts; none makes a project send.
 * Otherwise the `mode` of the nearest `.yakccrc.json` at or above `dir`. A project with no such file, or
 * one that names no mode, is `global`, the default. A file that cannot be read, or a mode that is
 * not one of the three, is `local`: when what the user chose is unknown, nothing is sent.
 */
export function networkMode(
  dir: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
): NetworkMode {
  if (env.YAKCC_AIRGAP === "1" || env.YAKCC_AIRGAPPED === "1") return "airgapped";
  const project = projectMode(dir);
  return project === "global" && env.YAKCC_LOCAL === "1" ? "local" : project;
}

/** The mode the project file gives, with no environment applied. */
function projectMode(dir: string): NetworkMode {
  const rc = findProjectRc(dir);
  if (rc === undefined) return "global";
  try {
    const mode = (JSON.parse(readFileSync(rc, "utf-8")) as { mode?: unknown } | null)?.mode;
    if (mode === undefined || mode === "global") return "global";
    return mode === "airgapped" ? "airgapped" : "local";
  } catch {
    return "local";
  }
}

/** Whether this mode may send anything off the machine: atoms, telemetry, a search query. */
export const modeSends = (mode: NetworkMode): boolean => mode === "global";

/** Whether this mode may fetch anything: the seed, the embedding model, a mirror. */
export const modeFetches = (mode: NetworkMode): boolean => mode !== "airgapped";
