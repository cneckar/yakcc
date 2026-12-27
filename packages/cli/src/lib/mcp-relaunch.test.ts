// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  MCP_HEAP_MB,
  MCP_RELAUNCHED_ENV,
  type McpRelaunch,
  mcpRelaunch,
  runMcpRelaunch,
} from "./mcp-relaunch.js";

const plan = (env: Record<string, string | undefined> = {}, args = ["mcp"], packaged = false) =>
  mcpRelaunch(args, env, ["--enable-source-maps"], "/x/bin.js", packaged);

describe("yakcc mcp runs itself again with its memory bounded (#1667 12-27 20:45)", () => {
  it("gives one malloc arena and a heap limit after the process's own flags", () => {
    const p = plan({ NODE_OPTIONS: "--max-old-space-size=8192" });
    expect(p?.argv).toEqual([
      "--enable-source-maps",
      `--max-old-space-size=${MCP_HEAP_MB}`,
      "/x/bin.js",
      "mcp",
    ]);
    expect(p?.env.MALLOC_ARENA_MAX).toBe("1");
    expect(p?.env[MCP_RELAUNCHED_ENV]).toBe("1");
    // The user's NODE_OPTIONS is passed on unchanged: the command line's limit wins over it.
    expect(p?.env.NODE_OPTIONS).toBe("--max-old-space-size=8192");
  });

  it("is not done for another command, a second time, or a packaged binary", () => {
    expect(plan({}, ["shave", "x"])).toBeUndefined();
    expect(plan({ [MCP_RELAUNCHED_ENV]: "1" })).toBeUndefined();
    expect(plan({}, ["mcp"], true)).toBeUndefined();
  });

  it("takes each setting from its variable, 0 or off turning it off", () => {
    expect(plan({ YAKCC_MCP_HEAP_MB: "768" })?.argv).toContain("--max-old-space-size=768");
    const noHeap = plan({ YAKCC_MCP_HEAP_MB: "0" });
    expect(noHeap?.argv.some((a) => a.startsWith("--max-old-space-size"))).toBe(false);
    expect(noHeap?.env.MALLOC_ARENA_MAX).toBe("1");
    const noArenas = plan({ YAKCC_MCP_MALLOC_ARENAS: "off" });
    expect(noArenas?.env.MALLOC_ARENA_MAX).toBeUndefined();
    expect(plan({ YAKCC_MCP_HEAP_MB: "0", YAKCC_MCP_MALLOC_ARENAS: "0" })).toBeUndefined();
  });

  it("refuses a setting that is not a positive whole number", () => {
    expect(() => plan({ YAKCC_MCP_HEAP_MB: "lots" })).toThrow(/YAKCC_MCP_HEAP_MB/);
    expect(() => plan({ YAKCC_MCP_MALLOC_ARENAS: "-1" })).toThrow(/YAKCC_MCP_MALLOC_ARENAS/);
  });

  it("ends with the second run's exit code, and passes a signal on to it", async () => {
    const exits: McpRelaunch = {
      argv: ["-e", "process.exit(Number(process.env.MALLOC_ARENA_MAX) + 6)"],
      env: { ...process.env, MALLOC_ARENA_MAX: "1" },
    };
    expect(await runMcpRelaunch(exits)).toBe(7);
    const waits: McpRelaunch = {
      argv: ["-e", "process.on('SIGTERM', () => process.exit(42)); setInterval(() => {}, 1000);"],
      env: { ...process.env },
    };
    const done = runMcpRelaunch(waits);
    await new Promise((r) => setTimeout(r, 500));
    process.emit("SIGTERM", "SIGTERM");
    expect(await done).toBe(42);
  }, 20_000);
});
