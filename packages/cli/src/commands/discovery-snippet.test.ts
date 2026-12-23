// SPDX-License-Identifier: Apache-2.0
// The discovery instruction in .claude/settings.json is today's after any init (#1667 12-23 16:10).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeDiscoverySnippet } from "./discovery-snippet.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-snippet-"));
  mkdirSync(join(dir, ".claude"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const settings = () => JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));

describe("writeDiscoverySnippet", () => {
  it("rewrites 0.8.0-alpha.0's instruction, which named yakcc_resolve, and keeps the rest", () => {
    writeFileSync(
      join(dir, ".claude", "settings.json"),
      JSON.stringify({
        permissions: { allow: ["Bash(npm test)"] },
        "yakcc-discovery": {
          _marker: "yakcc-discovery-v1",
          promptRef: ".yakcc/discovery-prompt.md",
          instruction:
            "Before emitting any code (Edit/Write/MultiEdit), call the yakcc_resolve MCP tool with an IntentCard describing your intent. Full guidance in promptRef.",
        },
      }),
    );
    expect(writeDiscoverySnippet("claude-code", dir).alreadyInstalled).toBe(false);
    const s = settings();
    expect(s["yakcc-discovery"].instruction).toContain("yakcc_lookup");
    expect(s["yakcc-discovery"].instruction).not.toContain("yakcc_resolve");
    expect(s.permissions).toEqual({ allow: ["Bash(npm test)"] });
    // A second run finds today's instruction and writes nothing.
    expect(writeDiscoverySnippet("claude-code", dir).alreadyInstalled).toBe(true);
  });
});
