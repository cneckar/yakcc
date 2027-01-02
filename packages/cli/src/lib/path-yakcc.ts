// SPDX-License-Identifier: Apache-2.0
/**
 * Another `yakcc` first on the PATH (#1667 01-02 05:30). The owner's first install of the candidate
 * ran `npx @yakcc/cli init` while an older global install was first on the PATH; whatever runs a
 * bare `yakcc` afterwards (the user, a script, an agent) got the older CLI, whose `init` asked for
 * a seed release that no longer exists. `init` names it, so the user can remove or update it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The first `yakcc` on `PATH`, or undefined. */
export function yakccOnPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const names = process.platform === "win32" ? ["yakcc.cmd", "yakcc.exe", "yakcc"] : ["yakcc"];
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir === "") continue;
    for (const n of names) {
      const p = join(dir, n);
      try {
        if (existsSync(p) && statSync(p).isFile()) return p;
      } catch {
        // unreadable: not this one
      }
    }
  }
  return undefined;
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * The `yakcc` first on the PATH when it is not this CLI's version: its path and the version it
 * gives (`unknown` when `--version` did not answer in 15 s). Undefined when there is none, when it
 * is this very script, or when it gives this version.
 */
export function otherYakccOnPath(
  version: string,
  self: string | undefined = process.argv[1],
  env: NodeJS.ProcessEnv = process.env,
): { path: string; version: string } | undefined {
  const found = yakccOnPath(env);
  if (found === undefined) return undefined;
  if (self !== undefined && self !== "" && real(found) === real(self)) return undefined;
  const r = spawnSync(found, ["--version"], {
    encoding: "utf-8",
    timeout: 15_000,
    env: { ...env, YAKCC_TELEMETRY_DISABLED: "1" },
    shell: process.platform === "win32",
  });
  const lines = `${r.stdout ?? ""}`.trim().split("\n").filter(Boolean);
  const theirs = r.status === 0 && lines.length > 0 ? (lines.at(-1) ?? "").trim() : "unknown";
  return theirs === version ? undefined : { path: found, version: theirs };
}
