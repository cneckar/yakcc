// SPDX-License-Identifier: Apache-2.0
// `yakcc doctor` (#2957's install check; the steward, #1667 01-02 06:35).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { type DoctorHookRunner, doctor } from "./doctor.js";

let home: string;
let project: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yakcc-doctor-test-"));
  project = join(home, "work", "app");
  mkdirSync(join(project, ".yakcc"), { recursive: true });
  writeFileSync(join(project, ".yakccrc.json"), JSON.stringify({ version: 1, mode: "local" }));
  mkdirSync(join(project, ".claude"), { recursive: true });
  writeFileSync(
    join(project, ".claude", "settings.json"),
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Edit|Write|MultiEdit",
            hooks: [{ type: "command", command: "gate", _yakcc: "yakcc-hook-v1" }],
          },
        ],
      },
    }),
  );
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** A gate as installed today: it reads only `transcript_path` (cneckar/yakcc#2957). */
const mainOnly: DoctorHookRunner = (_command, _cwd, input) => {
  const p = JSON.parse(input) as { transcript_path: string };
  const looked = readFileSync(p.transcript_path, "utf8").includes('yakcc_get_module",');
  return {
    code: 0,
    out: looked ? "" : JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } }),
  };
};
/** A gate that also reads the calling subagent's own transcript, as #2957 asks. */
const bothRead: DoctorHookRunner = (command, cwd, input) => {
  const p = JSON.parse(input) as { transcript_path: string; session_id: string; agent_id?: string };
  if (p.agent_id !== undefined) {
    const own = join(
      p.transcript_path.replace(/\.jsonl$/, ""),
      "subagents",
      `agent-${p.agent_id}.jsonl`,
    );
    if (readFileSync(own, "utf8").includes('yakcc_get_module",')) return { code: 0, out: "" };
  }
  return mainOnly(command, cwd, input);
};

const run = async (runHook: DoctorHookRunner) => {
  const logger = new CollectingLogger();
  const code = await doctor(["--target", project], logger, { runHook, home, skipPathCheck: true });
  return { code, out: logger.logLines.join("\n") };
};

describe("yakcc doctor", () => {
  it("says there is no project when there is none", async () => {
    const logger = new CollectingLogger();
    const code = await doctor(["--target", join(home, "elsewhere")], logger, {
      home,
      skipPathCheck: true,
    });
    expect(code).toBe(1);
    expect(logger.logLines.join("\n")).toMatch(/^problem {2}no yakcc project at or above/);
  });

  it("flags an empty registry, a second install in a parent folder, and the gate holding a subagent", async () => {
    await (await openRegistry(join(project, ".yakcc", "registry.sqlite"))).close();
    writeFileSync(join(home, "work", ".yakccrc.json"), "{}");
    const { code, out } = await run(mainOnly);
    expect(code).toBe(1);
    expect(out).toMatch(/problem {2}the registry at .* holds no roots/);
    expect(out).toContain(
      `problem  a second yakcc install in a parent folder: ${join(home, "work")} (.yakccrc.json)`,
    );
    expect(out).toContain(
      "ok       the reuse gate, as the main session: held a code write before a look, released it after yakcc_get_module",
    );
    expect(out).toMatch(/problem {2}the reuse gate, as a subagent: held .*cneckar\/yakcc#2957/);
    expect(out).toContain("3 problem(s) found.");
  });

  it("says ok for a gate that reads the subagent's own look", async () => {
    const { out } = await run(bothRead);
    expect(out).toContain(
      "ok       the reuse gate, as a subagent: released a code write after the subagent's own yakcc_get_module",
    );
  });

  it("flags a project with no edit hook", async () => {
    writeFileSync(join(project, ".claude", "settings.json"), "{}");
    const { code, out } = await run(mainOnly);
    expect(code).toBe(1);
    expect(out).toContain("problem  no yakcc edit hook in .claude/settings.json");
  });
});
