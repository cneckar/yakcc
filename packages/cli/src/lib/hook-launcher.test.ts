// SPDX-License-Identifier: Apache-2.0
// The project-local hook launcher (steward 12-23 20:40, ruling 2), run for real: it starts the
// project's installed CLI when that is the pinned version, and otherwise npx (a stand-in on PATH).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import {
  COMPILE_CACHE_DIR,
  LAUNCHER_FILE,
  launchedCommand,
  removeLauncherIfUnused,
  writeLauncher,
} from "./hook-launcher.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-launcher-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A fake installed @yakcc/cli whose bin prints how it was started. */
function install(version: string): void {
  const p = join(dir, "node_modules", "@yakcc", "cli");
  mkdirSync(join(p, "dist"), { recursive: true });
  writeFileSync(
    join(p, "package.json"),
    JSON.stringify({ name: "@yakcc/cli", version, exports: { ".": "./dist/index.js" } }),
  );
  writeFileSync(join(p, "dist", "index.js"), "");
  writeFileSync(
    join(p, "dist", "bin.js"),
    'console.log("full", process.argv[1].endsWith("bin.js"), process.argv.slice(2).join(" "));\n',
  );
  writeFileSync(
    join(p, "dist", "hook.js"),
    'console.log("installed", process.argv[1].endsWith("hook.js"), process.argv.slice(2).join(" "));\n',
  );
}

/** A stand-in npx on PATH that prints its arguments. */
function fakeNpx(): string {
  const bin = join(dir, "fakebin");
  mkdirSync(bin);
  if (process.platform === "win32") writeFileSync(join(bin, "npx.cmd"), "@echo npx %*\r\n");
  else {
    writeFileSync(join(bin, "npx"), '#!/bin/sh\necho npx "$@"\n');
    chmodSync(join(bin, "npx"), 0o755);
  }
  return bin;
}

const launch = (path: string) =>
  spawnSync(process.execPath, [join(dir, LAUNCHER_FILE), "hook-prompt"], {
    cwd: dir,
    encoding: "utf8",
    // Without the test runner's NODE_PATH (pnpm's .bin sets it to the workspace), which would
    // resolve this repository's own @yakcc/cli from anywhere.
    env: { ...process.env, NODE_PATH: "", PATH: `${path}${delimiter}${process.env.PATH}` },
  });

describe("the hook launcher", () => {
  it("runs the installed CLI's hook entry in its own process when it is the pinned version", () => {
    writeLauncher(dir);
    install(pkg.version);
    const r = launch(fakeNpx());
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("installed true hook-prompt");
    // Anything but a hook runs the whole CLI.
    const v = spawnSync(process.execPath, [join(dir, LAUNCHER_FILE), "--version"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, NODE_PATH: "" },
    });
    expect(v.stdout.trim()).toBe("full true --version");
  });

  it("falls back to npx of the pinned version when another version, or none, is installed", () => {
    writeLauncher(dir);
    const path = fakeNpx();
    expect(launch(path).stdout.trim()).toBe(
      `npx -y --prefer-offline @yakcc/cli@${pkg.version} hook-prompt`,
    );
    install("0.0.1");
    expect(launch(path).stdout.trim()).toBe(
      `npx -y --prefer-offline @yakcc/cli@${pkg.version} hook-prompt`,
    );
  });

  it("is written once, rewritten for another pin, and removed when no IDE uses it", () => {
    expect(writeLauncher(dir)).toBe(true);
    expect(writeLauncher(dir)).toBe(false);
    // The compile cache beside it keeps itself out of git.
    expect(readFileSync(join(dir, COMPILE_CACHE_DIR, ".gitignore"), "utf8")).toBe("*\n");
    removeLauncherIfUnused(dir, ["cursor"]);
    expect(existsSync(join(dir, LAUNCHER_FILE))).toBe(true);
    removeLauncherIfUnused(dir, []);
    expect(existsSync(join(dir, LAUNCHER_FILE))).toBe(false);
    expect(existsSync(join(dir, COMPILE_CACHE_DIR))).toBe(false);
    expect(launchedCommand("hook-end", "9.9.9")).toBe(
      "node .yakcc/hook.mjs hook-end || npx -y --prefer-offline @yakcc/cli@9.9.9 hook-end",
    );
  });
});
