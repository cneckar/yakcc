// SPDX-License-Identifier: Apache-2.0
// Init's record of the project's own files, and uninstall writing them back (#1667 16:10 item 1).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ORIGINALS_FILE, recordOriginals, restoreOriginals, sameMeaning } from "./originals.js";

let dir: string;
let yakcc: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-originals-"));
  yakcc = join(dir, ".yakcc");
  mkdirSync(yakcc);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const COMPACT = '{"mcpServers":{"other":{"command":"other-mcp"}}}';

describe("originals (#1667 16:10 item 1)", () => {
  it("writes back the user's bytes when what is left means the same", () => {
    writeFileSync(join(dir, ".mcp.json"), COMPACT);
    writeFileSync(join(dir, "CLAUDE.md"), "# Project\n\nUse tabs.");
    recordOriginals(dir, yakcc);
    // As uninstall leaves them: yakcc's part removed, in yakcc's layout.
    writeFileSync(join(dir, ".mcp.json"), `${JSON.stringify(JSON.parse(COMPACT), null, 2)}\n`);
    writeFileSync(join(dir, "CLAUDE.md"), "# Project\n\nUse tabs.\n");
    expect(restoreOriginals(dir, yakcc).sort()).toEqual([".mcp.json", "CLAUDE.md"]);
    expect(readFileSync(join(dir, ".mcp.json"), "utf8")).toBe(COMPACT);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("# Project\n\nUse tabs.");
  });

  it("keeps a change the user made after init", () => {
    writeFileSync(join(dir, ".mcp.json"), COMPACT);
    recordOriginals(dir, yakcc);
    const changed =
      '{\n  "mcpServers": {\n    "other": { "command": "other-mcp", "args": ["-v"] }\n  }\n}\n';
    writeFileSync(join(dir, ".mcp.json"), changed);
    expect(restoreOriginals(dir, yakcc)).toEqual([]);
    expect(readFileSync(join(dir, ".mcp.json"), "utf8")).toBe(changed);
  });

  it("records once: a second init does not record the files the first one changed", () => {
    writeFileSync(join(dir, "CLAUDE.md"), "mine");
    recordOriginals(dir, yakcc);
    writeFileSync(join(dir, "CLAUDE.md"), "mine\n\n<!-- yakcc -->\n");
    writeFileSync(join(dir, ".mcp.json"), COMPACT); // created by the first init
    recordOriginals(dir, yakcc);
    const r = JSON.parse(readFileSync(join(yakcc, ORIGINALS_FILE), "utf8"));
    expect(Buffer.from(r.files["CLAUDE.md"], "base64").toString()).toBe("mine");
    expect(r.files[".mcp.json"]).toBeNull();
  });

  it("brings back a file that held nothing, which uninstall deleted as empty", () => {
    writeFileSync(join(dir, "CLAUDE.md"), "");
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.json"), '{"hooks":{}}');
    recordOriginals(dir, yakcc);
    rmSync(join(dir, "CLAUDE.md"));
    rmSync(join(dir, ".claude"), { recursive: true });
    expect(restoreOriginals(dir, yakcc).sort()).toEqual([".claude/settings.json", "CLAUDE.md"]);
    expect(readFileSync(join(dir, ".claude", "settings.json"), "utf8")).toBe('{"hooks":{}}');
    expect(existsSync(join(dir, "CLAUDE.md"))).toBe(true);
  });

  it("a file deleted that had content is not brought back, and no record restores nothing", () => {
    writeFileSync(join(dir, "CLAUDE.md"), "mine");
    recordOriginals(dir, yakcc);
    rmSync(join(dir, "CLAUDE.md"));
    expect(restoreOriginals(dir, yakcc)).toEqual([]);
    rmSync(join(yakcc, ORIGINALS_FILE));
    expect(restoreOriginals(dir, yakcc)).toEqual([]);
  });

  it("compares JSON by meaning and text up to trailing whitespace", () => {
    expect(sameMeaning("a.json", '{"b":1,"a":[1]}', '{ "a": [1], "b": 1 }\n')).toBe(true);
    expect(sameMeaning("a.json", '{"a":1}', '{"a":2}')).toBe(false);
    expect(sameMeaning("a.md", "x\n\n", "x")).toBe(true);
    expect(sameMeaning("a.md", " x", "x")).toBe(false);
  });
});
