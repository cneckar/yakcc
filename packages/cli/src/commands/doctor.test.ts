// SPDX-License-Identifier: Apache-2.0
// `yakcc doctor` (#2957's install check; the steward, #1667 01-02 06:35).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { type DoctorHookRunner, type DoctorLookup, doctor } from "./doctor.js";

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
        UserPromptSubmit: [
          { hooks: [{ type: "command", command: "prompt", _yakcc: "yakcc-hook-v1" }] },
        ],
      },
    }),
  );
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/**
 * Fakes of the installed hooks, over the sessions directory doctor gives them: the prompt hook
 * records cards, a lookup records itself under its session, the edit hook holds a write that has
 * cards and no lookup. `eventsGate` is the gate of #2958 (any agent's lookup counts);
 * `mainOnlyGate` the one before it, which never saw a subagent's look (cneckar/yakcc#2957).
 */
const log = (env: Readonly<Record<string, string>>, session: string, kind: string) => {
  const dir = env.YAKCC_SESSIONS_DIR as string;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${session}.log`), `${kind}\n`, { flag: "a" });
};
const kinds = (env: Readonly<Record<string, string>>, session: string): string[] => {
  try {
    return readFileSync(join(env.YAKCC_SESSIONS_DIR as string, `${session}.log`), "utf8").split(
      "\n",
    );
  } catch {
    return [];
  }
};
const gate =
  (subagentSeesLookups: boolean): DoctorHookRunner =>
  (command, _cwd, input, env) => {
    const p = JSON.parse(input) as { session_id: string; agent_id?: string };
    if (command === "prompt") {
      log(env, p.session_id, "cards");
      return { code: 0, out: '{"hookSpecificOutput":{"additionalContext":"cards"}}' };
    }
    const k = kinds(env, p.session_id);
    const looked = k.includes("lookup") && (p.agent_id === undefined || subagentSeesLookups);
    const hold = k.includes("cards") && !looked;
    return {
      code: 0,
      out: hold ? JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } }) : "",
    };
  };
const eventsGate = gate(true);
const mainOnlyGate = gate(false);
const lookup: DoctorLookup = async (_project, env) => {
  log(env, env.CLAUDE_CODE_SESSION_ID as string, "lookup");
  return undefined;
};
const seeded = async () => {
  const r = await openRegistry(join(project, ".yakcc", "registry.sqlite"));
  await r.close();
};

const run = async (runHook: DoctorHookRunner, roots = 1) => {
  const logger = new CollectingLogger();
  const code = await doctor(["--target", project], logger, {
    runHook,
    lookup,
    home,
    skipPathCheck: true,
    rootCount: roots,
  });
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

  it("flags an empty registry and a second install in a parent folder, and tries no gate", async () => {
    await seeded();
    writeFileSync(join(home, "work", ".yakccrc.json"), "{}");
    const { code, out } = await run(eventsGate, 0);
    expect(code).toBe(1);
    expect(out).toMatch(/problem {2}the registry at .* holds no roots/);
    expect(out).toContain(
      `problem  a second yakcc install in a parent folder: ${join(home, "work")} (.yakccrc.json)`,
    );
    expect(out).toContain("problem  the reuse gate was not tried");
  });

  it("says ok when the gate holds, then releases after a lookup, as the main session and as a subagent", async () => {
    await seeded();
    const { code, out } = await run(eventsGate);
    expect(out).toContain(
      "ok       the reuse gate, as the main session: held a code write before a lookup, released it after one through the project's MCP server",
    );
    expect(out).toContain(
      "ok       the reuse gate, as a subagent: held a code write before a lookup, released it after one through the project's MCP server",
    );
    expect(code).toBe(0);
  });

  it("says problem when a subagent's lookup does not release its write (cneckar/yakcc#2957)", async () => {
    await seeded();
    const { code, out } = await run(mainOnlyGate);
    expect(code).toBe(1);
    expect(out).toContain("ok       the reuse gate, as the main session");
    expect(out).toMatch(
      /problem {2}the reuse gate, as a subagent: held a code write before a lookup and held it after .*cneckar\/yakcc#2957/,
    );
  });

  it("flags a project with no edit hook", async () => {
    writeFileSync(join(project, ".claude", "settings.json"), "{}");
    const { code, out } = await run(eventsGate);
    expect(code).toBe(1);
    expect(out).toContain("problem  no yakcc edit hook in .claude/settings.json");
  });
});
