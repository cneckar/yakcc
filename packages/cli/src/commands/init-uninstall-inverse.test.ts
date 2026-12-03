// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc uninstall --purge` is the exact inverse of `yakcc init` (#1653): the project tree after
 * both is the tree before, byte for byte, whether the project was empty or already had its own
 * CLAUDE.md, .mcp.json and .claude/settings.json.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { PROJECT_PROMPT_PATH } from "../lib/discovery-prompt.js";
import { YAKCC_MCP_ENTRY } from "../lib/mcp-config.js";
import { init } from "./init.js";
import { uninstall } from "./uninstall.js";

/** Every file and directory under `root`, with each file's text. */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const key = relative(root, path);
      if (statSync(path).isDirectory()) {
        out[`${key}/`] = "";
        walk(path);
      } else out[key] = readFileSync(path, "utf-8");
    }
  };
  walk(root);
  return out;
}

const made: string[] = [];
const temp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** init for Claude Code (no network, no seed), then uninstall --purge. */
async function initThenUninstall(project: string, home: string): Promise<void> {
  const logger = new CollectingLogger();
  const code = await init(
    ["--target", project, "--ide", "claude-code", "--airgapped", "--no-seed"],
    logger,
    { overrideHome: home },
  );
  expect(code, logger.errLines.join("\n")).toBe(0);
  // What init wrote, before it is undone.
  const mcp = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf-8")) as {
    mcpServers: Record<string, unknown>;
  };
  expect(mcp.mcpServers.yakcc).toEqual(YAKCC_MCP_ENTRY);
  expect(readFileSync(join(project, PROJECT_PROMPT_PATH), "utf-8")).toContain("yakcc_resolve");
  expect(readFileSync(join(project, "CLAUDE.md"), "utf-8")).toContain(`@${PROJECT_PROMPT_PATH}`);
  const settings = JSON.parse(readFileSync(join(project, ".claude", "settings.json"), "utf-8"));
  expect(settings["yakcc-discovery"].promptRef).toBe(PROJECT_PROMPT_PATH);

  expect(
    await uninstall(["--target", project, "--purge"], new CollectingLogger(), {
      overrideHome: home,
    }),
  ).toBe(0);
}

describe("uninstall --purge undoes init (#1653)", () => {
  it("returns an empty project to empty", async () => {
    const project = temp("yakcc-inverse-");
    const home = temp("yakcc-home-");
    mkdirSync(join(home, ".claude"));
    const before = tree(project);
    await initThenUninstall(project, home);
    expect(tree(project)).toEqual(before);
  });

  it("returns a project with its own CLAUDE.md, .mcp.json and settings to what it was", async () => {
    const project = temp("yakcc-inverse-");
    const home = temp("yakcc-home-");
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(project, "CLAUDE.md"), "# My project\n\nUse tabs.\n");
    writeFileSync(
      join(project, ".mcp.json"),
      `${JSON.stringify({ mcpServers: { other: { command: "other-server" } } }, null, 2)}\n`,
    );
    mkdirSync(join(project, ".claude"));
    writeFileSync(
      join(project, ".claude", "settings.json"),
      `${JSON.stringify({ permissions: { allow: ["Bash(ls)"] } }, null, 2)}\n`,
    );
    writeFileSync(join(project, "package.json"), '{ "name": "p" }\n');
    const before = tree(project);
    await initThenUninstall(project, home);
    expect(tree(project)).toEqual(before);
  });
});
