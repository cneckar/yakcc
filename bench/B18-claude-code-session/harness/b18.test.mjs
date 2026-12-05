// SPDX-License-Identifier: Apache-2.0
// B18 self-test: the prompt carries no held-out test, both arms get one tool list, the stream
// reader counts what a session did, and a fetched id is matched to the task's target module.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tasks } from "../../B14-module-reuse/tasks.mjs";
import {
  ALLOWED_TOOLS,
  PROMPT_CONTEXT_MARKER,
  claudeArgs,
  fetchedTarget,
  readStream,
  summarize,
  taskPrompt,
} from "./session.mjs";

describe("B18", () => {
  it("prompts with the task text only, and names the file", () => {
    for (const t of tasks) {
      const p = taskPrompt(t);
      assert.ok(p.startsWith(t.spec));
      assert.ok(p.includes("solution.ts"));
      // Past the task text, the same words for every task: nothing of its held-out test.
      assert.equal(p.slice(t.spec.length), taskPrompt({ spec: "" }));
    }
  });

  it("gives both arms the same tools and no shell", () => {
    const a = claudeArgs({ prompt: "x", model: "m", mcpConfig: "c.json" });
    const i = a.indexOf("--allowedTools");
    assert.deepEqual(a.slice(i + 1, i + 1 + ALLOWED_TOOLS.length), ALLOWED_TOOLS);
    assert.ok(!ALLOWED_TOOLS.includes("Bash"));
    assert.ok(a.includes("--strict-mcp-config"));
  });

  it("reads a session's stream", () => {
    const lines = [
      { type: "system", subtype: "init", mcp_servers: [{ name: "yakcc", status: "connected" }] },
      {
        type: "system",
        subtype: "hook_response",
        hook_event: "UserPromptSubmit",
        output: `{"hookSpecificOutput":{"additionalContext":"${PROMPT_CONTEXT_MARKER}; ..."}}`,
        stdout: `{"hookSpecificOutput":{"additionalContext":"${PROMPT_CONTEXT_MARKER}; ..."}}`,
      },
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: "mcp__yakcc__yakcc_get_module",
              input: { id: "uuid@11.1.1/dist/cjs-browser/md5.js#md5" },
            },
          ],
        },
      },
      {
        type: "system",
        subtype: "hook_response",
        hook_event: "PreToolUse",
        output: "exit 127, ...",
      },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: {} }] } },
      {
        type: "result",
        subtype: "success",
        total_cost_usd: 0.01,
        num_turns: 3,
        usage: { output_tokens: 100 },
      },
      "{ partial",
    ];
    const s = readStream(
      lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n"),
    );
    assert.equal(s.status, "success");
    assert.equal(s.dollars, 0.01);
    assert.equal(s.shown, true);
    assert.equal(s.yakccCalls, 1);
    assert.equal(s.toolCalls, 2);
    assert.equal(s.hookFailures, 1);
    assert.deepEqual(s.mcp, ["yakcc:connected"]);
    const md5 = tasks.find((t) => t.id === "md5-hex");
    assert.equal(fetchedTarget(md5, s.fetched), true);
    assert.equal(
      fetchedTarget(
        tasks.find((t) => t.id === "deep-copy"),
        s.fetched,
      ),
      false,
    );
  });

  it("summarizes dollars per passing session", () => {
    const row = (arm, pass, dollars) => ({
      arm,
      pass,
      dollars,
      turns: 2,
      ms: 1000,
      usage: { output_tokens: 10 },
      yakccCalls: 0,
      hookFailures: 0,
      status: "success",
    });
    const s = summarize([
      row("plain", true, 0.02),
      row("plain", false, 0.02),
      row("yakcc", true, 0.03),
    ]);
    assert.equal(s.plain.passRate, 0.5);
    assert.equal(s.plain.dollarsPerPass, 0.04);
    assert.equal(s.yakcc.dollarsPerPass, 0.03);
  });
});
