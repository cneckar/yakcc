// SPDX-License-Identifier: Apache-2.0
/**
 * The project-local hook launcher (the steward's ruling 2 of 12-23 20:40 on #1667).
 *
 * `npx` costs 0.2 s a hook call on Linux and macOS and 0.7 s on Windows (the smoke's table of
 * 12-23 19:37), and the edit hook runs once per file write. `init` writes `.yakcc/hook.mjs`, which
 * runs the project's installed `@yakcc/cli` when it is the pinned version and otherwise
 * `npx -y @yakcc/cli@<pin>`. It locates and starts the CLI, nothing else: the installed one is
 * imported in this process (one Node start, not two).
 *
 * The hook command is `node .yakcc/hook.mjs <hook> || npx -y @yakcc/cli@<pin> <hook>`. The
 * launcher's path is relative to where the agent runs the hook, which is the project's root unless
 * the agent's working directory moved; then node cannot find the file, and the command falls back
 * to npx (in sh and in cmd.exe alike). A hook always exits 0, so the fallback never runs a hook
 * twice.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };

/** Where the launcher is, relative to the project's root. */
export const LAUNCHER_FILE = ".yakcc/hook.mjs";

/** The launcher's source for a pinned version. */
export function launcherSource(version: string = pkg.version): string {
  return `// Written by \`yakcc init\`: runs this project's @yakcc/cli ${version} if it is installed, and
// otherwise \`npx -y @yakcc/cli@${version}\`. It finds and starts the CLI; nothing else.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PIN = ${JSON.stringify(version)};
const project = join(dirname(fileURLToPath(import.meta.url)), "..");
let bin;
try {
  const dist = dirname(createRequire(join(project, "package.json")).resolve("@yakcc/cli"));
  const { version } = JSON.parse(readFileSync(join(dist, "..", "package.json"), "utf8"));
  if (version === PIN) bin = join(dist, "bin.js");
} catch {}
if (bin !== undefined) {
  process.argv[1] = bin; // the CLI runs when it is the entry point
  await import(pathToFileURL(bin).href);
} else {
  const win = process.platform === "win32";
  const args = ["-y", \`@yakcc/cli@\${PIN}\`, ...process.argv.slice(2)];
  const r = spawnSync(win ? "npx.cmd" : "npx", args, { stdio: "inherit", shell: win });
  process.exit(r.status ?? 1);
}
`;
}

/** The hook command an installer writes. */
export const launchedCommand = (sub: string, version: string = pkg.version): string =>
  `node ${LAUNCHER_FILE} ${sub} || npx -y @yakcc/cli@${version} ${sub}`;

/** Writes (or rewrites, when its pin differs) the project's launcher. Returns whether it wrote. */
export function writeLauncher(targetDir: string): boolean {
  const path = join(targetDir, LAUNCHER_FILE);
  const source = launcherSource();
  if (existsSync(path) && readFileSync(path, "utf8") === source) return false;
  mkdirSync(join(targetDir, ".yakcc"), { recursive: true });
  writeFileSync(path, source, "utf8");
  return true;
}

/** Removes the launcher once no IDE's hooks use it (`installedHooks` empty). */
export function removeLauncherIfUnused(targetDir: string, installedHooks: readonly string[]): void {
  if (installedHooks.length === 0) rmSync(join(targetDir, LAUNCHER_FILE), { force: true });
}
