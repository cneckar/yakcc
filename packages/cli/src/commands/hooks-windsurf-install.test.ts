/**
 * hooks-windsurf-install.test.ts -- the Windsurf (Devin Desktop) set-up (#2793 P2).
 *
 * `hooksWindsurfInstall` writes the files the agent reads: `.devin/mcp_config.json` (the yakcc
 * server, merged with others) and `.devin/rules/yakcc.md` (the discovery prompt, always on), and
 * removes the first version's stub (`.windsurf/settings.json` `hooks.yakcc` and its marker file).
 * Uninstall removes what install wrote, and nothing else.
 *
 * @decision DEC-CLI-HOOKS-WINDSURF-INSTALL-001 (revised), DEC-CLI-AGENT-SETUP-001
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { CollectingLogger } from "../index.js";
import { RULES_MARKER } from "../lib/agent-setup.js";
import { readRc } from "../lib/yakccrc.js";
import { hooksWindsurfInstall } from "./hooks-windsurf-install.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "yakcc-windsurf-install-test-"));
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

const mcpFile = () => join(tmpDir, ".devin", "mcp_config.json");
const rulesFile = () => join(tmpDir, ".devin", "rules", "yakcc.md");
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf-8")) as Record<string, unknown>;

describe("hooksWindsurfInstall -- install", () => {
  it("writes the yakcc MCP server into .devin/mcp_config.json, as .mcp.json has it for Claude Code", async () => {
    expect(await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger())).toBe(0);
    const servers = readJson(mcpFile()).mcpServers as Record<
      string,
      { command: string; args: string[] }
    >;
    expect(servers.yakcc).toEqual({
      command: "npx",
      args: ["-y", "--prefer-offline", `@yakcc/cli@${pkg.version}`, "mcp"],
    });
  });

  it("writes the discovery prompt as an always-on rule in .devin/rules/yakcc.md", async () => {
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    const rules = readFileSync(rulesFile(), "utf-8");
    expect(rules.startsWith("---\ntrigger: always_on\n---\n")).toBe(true);
    expect(rules).toContain(RULES_MARKER);
    // The same prompt Claude Code is given, from .yakcc/discovery-prompt.md.
    const prompt = readFileSync(join(tmpDir, ".yakcc", "discovery-prompt.md"), "utf-8");
    expect(rules.endsWith(prompt)).toBe(true);
    expect(prompt).toContain("yakcc_lookup");
  });

  it("keeps the project's other MCP servers", async () => {
    mkdirSync(join(tmpDir, ".devin"), { recursive: true });
    writeFileSync(mcpFile(), JSON.stringify({ mcpServers: { other: { command: "other" } } }));
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    const servers = readJson(mcpFile()).mcpServers as Record<string, unknown>;
    expect(Object.keys(servers).sort()).toEqual(["other", "yakcc"]);
  });

  it("writes no hook, no stub and no marker", async () => {
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    expect(existsSync(join(tmpDir, ".windsurf"))).toBe(false);
    expect(existsSync(join(tmpDir, ".claude"))).toBe(false);
  });

  it("removes the first version's stub and marker, keeping the user's own settings", async () => {
    mkdirSync(join(tmpDir, ".windsurf"), { recursive: true });
    writeFileSync(
      join(tmpDir, ".windsurf", "settings.json"),
      JSON.stringify({
        "editor.fontSize": 14,
        hooks: { yakcc: { command: "yakcc hook-intercept", _yakcc: "yakcc-hook-v1-windsurf" } },
      }),
    );
    writeFileSync(join(tmpDir, ".windsurf", "yakcc-windsurf-hook.json"), "{}");
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    expect(existsSync(join(tmpDir, ".windsurf", "yakcc-windsurf-hook.json"))).toBe(false);
    expect(readJson(join(tmpDir, ".windsurf", "settings.json"))).toEqual({ "editor.fontSize": 14 });
  });

  it("is idempotent: a second install leaves the same files", async () => {
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    const first = [readFileSync(mcpFile(), "utf-8"), readFileSync(rulesFile(), "utf-8")];
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    expect([readFileSync(mcpFile(), "utf-8"), readFileSync(rulesFile(), "utf-8")]).toEqual(first);
  });
});

describe("hooksWindsurfInstall -- uninstall", () => {
  it("removes what install wrote, and the .devin/ it made", async () => {
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    expect(
      await hooksWindsurfInstall(["--target", tmpDir, "--uninstall"], new CollectingLogger()),
    ).toBe(0);
    expect(existsSync(join(tmpDir, ".devin"))).toBe(false);
  });

  it("keeps the user's other servers and rules", async () => {
    mkdirSync(join(tmpDir, ".devin", "rules"), { recursive: true });
    writeFileSync(mcpFile(), JSON.stringify({ mcpServers: { other: { command: "other" } } }));
    writeFileSync(join(tmpDir, ".devin", "rules", "team.md"), "Use tabs.\n");
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    await hooksWindsurfInstall(["--target", tmpDir, "--uninstall"], new CollectingLogger());
    expect(Object.keys(readJson(mcpFile()).mcpServers as object)).toEqual(["other"]);
    expect(readFileSync(join(tmpDir, ".devin", "rules", "team.md"), "utf-8")).toBe("Use tabs.\n");
    expect(existsSync(rulesFile())).toBe(false);
  });

  it("leaves a rules file yakcc did not write", async () => {
    mkdirSync(join(tmpDir, ".devin", "rules"), { recursive: true });
    writeFileSync(rulesFile(), "The team's own yakcc notes.\n");
    await hooksWindsurfInstall(["--target", tmpDir, "--uninstall"], new CollectingLogger());
    expect(readFileSync(rulesFile(), "utf-8")).toBe("The team's own yakcc notes.\n");
  });

  it("with nothing installed, exits 0 and says so", async () => {
    const logger = new CollectingLogger();
    expect(await hooksWindsurfInstall(["--target", tmpDir, "--uninstall"], logger)).toBe(0);
    expect(logger.logLines.join("\n")).toMatch(/nothing to remove/);
  });
});

describe("hooksWindsurfInstall -- WI-759 rc integration", () => {
  it("AC3: creates .yakccrc.json when absent", async () => {
    const code = await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    expect(code).toBe(0);
    const rc = readRc(tmpDir);
    expect(rc).not.toBeNull();
    expect(rc?.version).toBe(1);
  });

  it("AC1: install appends windsurf to installedHooks", async () => {
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    const rc = readRc(tmpDir);
    expect(rc?.installedHooks).toContain("windsurf");
  });

  it("AC4: second install does not duplicate windsurf in installedHooks", async () => {
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    const rc = readRc(tmpDir);
    const count = rc?.installedHooks?.filter((h) => h === "windsurf").length ?? 0;
    expect(count).toBe(1);
  });

  it("AC5: uninstall removes windsurf from installedHooks", async () => {
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    await hooksWindsurfInstall(["--target", tmpDir, "--uninstall"], new CollectingLogger());
    const rc = readRc(tmpDir);
    expect(rc?.installedHooks ?? []).not.toContain("windsurf");
  });

  it("AC9: install uninstall install round-trip: windsurf appears exactly once", async () => {
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    await hooksWindsurfInstall(["--target", tmpDir, "--uninstall"], new CollectingLogger());
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    const rc = readRc(tmpDir);
    const count = rc?.installedHooks?.filter((h) => h === "windsurf").length ?? 0;
    expect(count).toBe(1);
  });

  it("preserves other rc keys through install (EC-S2-I3)", async () => {
    writeFileSync(
      join(tmpDir, ".yakccrc.json"),
      JSON.stringify({ version: 1, mode: "local", registry: { path: ".yakcc/registry.sqlite" } }),
      "utf-8",
    );
    await hooksWindsurfInstall(["--target", tmpDir], new CollectingLogger());
    const rc = readRc(tmpDir);
    expect(rc?.mode).toBe("local");
    expect((rc?.registry as Record<string, unknown>)?.path).toBe(".yakcc/registry.sqlite");
    expect(rc?.installedHooks).toContain("windsurf");
  });
});
