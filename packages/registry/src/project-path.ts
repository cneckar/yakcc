// SPDX-License-Identifier: Apache-2.0
/**
 * Where a project's registry is (#1653): one answer for the CLI, the IDE hooks and the MCP server.
 *
 * @decision DEC-REGISTRY-PROJECT-PATH-001
 * @title A project's registry path: the environment, then `.yakccrc.json`, then `.yakcc/`
 * @status accepted (#1653)
 * @rationale
 *   `yakcc init` records `registry.path` in `.yakccrc.json`, but the hook and the MCP server
 *   used the working directory alone, so a project that moved its registry (or an agent started
 *   in a subdirectory) opened an empty one. The order:
 *     1. `YAKCC_REGISTRY_PATH`, for experiments and CI;
 *     2. `registry.path` in the nearest `.yakccrc.json` at or above the working directory,
 *        relative to the file's directory;
 *     3. `.yakcc/registry.sqlite` next to that `.yakccrc.json`, or in the working directory when
 *        there is none.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

/** The registry's file under a project root when nothing says otherwise. */
export const PROJECT_REGISTRY_SUBPATH = join(".yakcc", "registry.sqlite");

/** The project's rc file name. */
const RC_FILENAME = ".yakccrc.json";

/** The nearest directory at or above `start` that holds a `.yakccrc.json`, if any. */
export function findProjectRoot(start: string = process.cwd()): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, RC_FILENAME))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The registry path for the project around `cwd` (DEC-REGISTRY-PROJECT-PATH-001). */
export function projectRegistryPath(
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = env.YAKCC_REGISTRY_PATH;
  if (fromEnv !== undefined && fromEnv !== "") return resolve(cwd, fromEnv);
  const root = findProjectRoot(cwd);
  if (root === undefined) return resolve(cwd, PROJECT_REGISTRY_SUBPATH);
  try {
    const rc = JSON.parse(readFileSync(join(root, RC_FILENAME), "utf-8")) as {
      registry?: { path?: unknown };
    };
    const path = rc.registry?.path;
    if (typeof path === "string" && path !== "")
      return isAbsolute(path) ? path : resolve(root, path);
  } catch {
    // An unreadable rc file names no path: the default beside it.
  }
  return resolve(root, PROJECT_REGISTRY_SUBPATH);
}
