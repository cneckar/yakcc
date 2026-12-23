// SPDX-License-Identifier: Apache-2.0
// init proves the hook commands it wrote (the steward's ruling of 12-23 17:45 on #1667).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type HookRunner, verifyHooks, writtenHookCommands } from "./verify-hooks.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-verify-hooks-"));
  mkdirSync(join(dir, ".claude"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const settings = (commands: Record<string, string>, extra: object[] = []) =>
  writeFileSync(
    join(dir, ".claude", "settings.json"),
    JSON.stringify({
      hooks: Object.fromEntries(
        Object.entries(commands).map(([event, command]) => [
          event,
          [{ hooks: [{ type: "command", command, _yakcc: "yakcc-hook-v1" }] }, ...extra],
        ]),
      ),
    }),
  );

describe("verifyHooks", () => {
  it("reads only yakcc's own entries", () => {
    settings({ PreToolUse: "a hook-intercept", SessionEnd: "a hook-end" }, [
      { hooks: [{ type: "command", command: "./lint.sh" }] },
    ]);
    expect(writtenHookCommands(dir).map((c) => c.command)).toEqual([
      "a hook-intercept",
      "a hook-end",
    ]);
  });

  it("runs each distinct command once and says which did not run, and why", () => {
    settings({ PreToolUse: "good", UserPromptSubmit: "bad", SessionEnd: "good" });
    const ran: string[] = [];
    const run: HookRunner = (command) => {
      ran.push(command);
      return command === "good"
        ? { code: 0, out: "", timedOut: false }
        : { code: 127, out: "sh: 1: yakcc: not found\n", timedOut: false };
    };
    const checks = verifyHooks(dir, run);
    expect(ran).toEqual(["good", "bad"]);
    expect(checks.map((c) => c.ok)).toEqual([true, false, true]);
    expect(checks[1]?.why).toBe("exited 127: sh: 1: yakcc: not found");
  });

  it("runs the command through the shell with the check set, so the hook records nothing", () => {
    // Exits 0 only when HOOK_CHECK_ENV reached it.
    settings({
      SessionEnd: `node -e "process.exit(process.env.YAKCC_HOOK_CHECK === '1' ? 0 : 3)"`,
      UserPromptSubmit: "yakcc-no-such-command-anywhere hook-prompt",
    });
    const [end, prompt] = verifyHooks(dir);
    expect(end?.ok, end?.why).toBe(true);
    expect(prompt?.ok).toBe(false);
    if (process.platform !== "win32") expect(prompt?.why).toMatch(/^exited 127: /);
  });
});
