// SPDX-License-Identifier: Apache-2.0
// Child processes for the session runners (B18's run.mjs, B16's session-arm.mjs).
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";

// Each child runs in its own process group, and the group is killed when the child closes and on
// any exit of this runner (12-26, #1667). A session's MCP server (npx → sh → `yakcc mcp`) outlived
// `claude`, kept writing into the project's .yakcc, made the cleanup's rmSync fail with ENOTEMPTY,
// which stopped the run, and was left orphaned at about 1 GB each: two runs lost.
const groups = new Set();
function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone.
  }
}
function killAllGroups() {
  for (const pid of groups) killGroup(pid, "SIGKILL");
  groups.clear();
}
process.on("exit", killAllGroups);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(sig, () => {
    killAllGroups();
    process.exit(128 + (sig === "SIGINT" ? 2 : sig === "SIGTERM" ? 15 : 1));
  });
process.on("uncaughtException", (e) => {
  killAllGroups();
  console.error(e);
  process.exit(1);
});

export function run(cmd, args, opts) {
  return new Promise((res) => {
    const p = spawn(cmd, args, { ...opts, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    groups.add(p.pid);
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      err += d;
    });
    const timer = setTimeout(() => killGroup(p.pid, "SIGTERM"), opts.timeoutMs ?? 15 * 60 * 1000);
    // What the child left running (its MCP servers) goes with it as soon as it exits: on "exit",
    // not "close", since a server holding the child's pipes holds "close" back.
    p.on("exit", () => {
      clearTimeout(timer);
      killGroup(p.pid, "SIGTERM");
      setTimeout(() => {
        killGroup(p.pid, "SIGKILL");
        groups.delete(p.pid);
      }, 500).unref();
    });
    p.on("close", (code) => {
      res({ code, out, err });
    });
  });
}

/** Remove a project; a leftover temp directory is reported, never a reason to stop the run. */
export function removeProject(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    console.error(`cleanup: left ${dir} (${e.code ?? e.message})`);
  }
}
