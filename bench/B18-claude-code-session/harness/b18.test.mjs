// SPDX-License-Identifier: Apache-2.0
// B18 self-test: the prompt carries no held-out test, both arms get one tool list, the stream
// reader counts what a session did, and a fetched id is matched to the task's target module.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { tasks } from "../../B14-module-reuse/tasks.mjs";
import {
  ALLOWED_TOOLS,
  HARNESS_TOOLS,
  OFFLINE_DISALLOWED,
  OFFLINE_SHELL,
  PROMPT_CONTEXT_MARKER,
  claudeArgs,
  fetchWrote,
  fetchedTarget,
  harness,
  hookTarball,
  installedCommands,
  lookupCandidates,
  outsideLooks,
  readStream,
  scoreSession,
  sessionEnv,
  shipped,
  summarize,
  taskPrompt,
} from "./session.mjs";

describe("B18", () => {
  it("records each lookup candidate's id, rank and checks passed, from the whole answer", () => {
    const answer = [
      "Decision — none: none of the candidates reproduces every example. Write it yourself",
      "1. fnv1a@1.1.1 › hash(s: string, h: number) → number   [pure]   23 lines",
      "   Generates 32 bit FNV-1a hash from the given string.",
      "   passes 5/6 of your examples",
      "   id: fnv1a@1.1.1/index.js#hash",
      "2. fnv1a-64@0.1.2 › fnv1a64Hex(str: string) → string   [pure]   up to 127 lines",
      "   could not run: its closure does not define TextEncoder",
      "   id: fnv1a-64@0.1.2/dist/index.mjs#fnv1a64Hex",
      `${"x".repeat(5000)}`,
      "3. late@1.0.0 › late(s: string) → number   [pure]   3 lines",
      "   passes 0/6 of your examples",
      "   id: late@1.0.0/index.js#late",
    ].join("\n");
    assert.deepEqual(lookupCandidates(answer), [
      { rank: 1, id: "fnv1a@1.1.1/index.js#hash", passes: "5/6" },
      { rank: 2, id: "fnv1a-64@0.1.2/dist/index.mjs#fnv1a64Hex", passes: null },
      { rank: 3, id: "late@1.0.0/index.js#late", passes: "0/6" },
    ]);
    assert.deepEqual(lookupCandidates("Decision — none: nothing in the registry fits."), []);
  });

  it("scores with the standard web globals, and nothing that does I/O", () => {
    const task = tasks.find((t) => t.id === "keep-valid-urls");
    const viaUrl = `export function solve(xs: string[]): string[] {
  return xs.filter((s) => { try { const u = new URL(s); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; } });
}`;
    // The scorer binds URL; whether this naive check passes the task's cases is beside the point,
    // only that it does not throw "URL is not defined".
    const r = scoreSession(task, viaUrl);
    assert.ok(!String(r.error).includes("URL is not defined"), r.error);
    const io =
      "export function solve(): string { return typeof process + typeof require + typeof fetch; }";
    const probe = scoreSession(
      { cases: [{ args: [], returns: "undefinedundefinedundefined" }] },
      io,
    );
    assert.equal(probe.pass, true, probe.error);
  });

  it("prompts with the task text only, and names the file", () => {
    for (const t of tasks) {
      const p = taskPrompt(t);
      assert.ok(p.startsWith(t.spec));
      assert.ok(p.includes("solution.ts"));
      // Past the task text, the same words for every task: nothing of its held-out test.
      assert.equal(p.slice(t.spec.length), taskPrompt({ spec: "" }));
    }
  });

  it("harness 1 gives both arms the same tools and no shell", () => {
    const a = claudeArgs({ prompt: "x", model: "m", mcpConfig: "c.json", tools: HARNESS_TOOLS[1] });
    const i = a.indexOf("--allowedTools");
    assert.deepEqual(a.slice(i + 1, i + 1 + ALLOWED_TOOLS.length), ALLOWED_TOOLS);
    assert.ok(!ALLOWED_TOOLS.some((t) => t.startsWith("Bash")));
    assert.ok(a.includes("--strict-mcp-config"));
  });

  it("harness 2, the default, adds running the session's own code and nothing broader (#2347)", () => {
    assert.equal(harness({}), 2);
    assert.equal(harness({ B18_HARNESS: "1" }), 1);
    assert.throws(() => harness({ B18_HARNESS: "3" }));
    const extra = HARNESS_TOOLS[2].filter((t) => !HARNESS_TOOLS[1].includes(t));
    assert.deepEqual(extra, ["Bash(node:*)", "Bash(mkdir:*)", "Bash(ls:*)"]);
    assert.ok(!HARNESS_TOOLS[2].includes("Bash"));
    const a = claudeArgs({ prompt: "x", model: "m", mcpConfig: "c.json", tools: HARNESS_TOOLS[2] });
    const i = a.indexOf("--allowedTools");
    assert.deepEqual(a.slice(i + 1, i + 1 + HARNESS_TOOLS[2].length), HARNESS_TOOLS[2]);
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
              id: "g1",
              name: "mcp__yakcc__yakcc_get_module",
              input: { id: "uuid@11.1.1/dist/cjs-browser/md5.js#md5" },
            },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "g1", content: "Wrote md5 into solution.ts" },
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

  it("counts a fetch as fetched only when it handed a module over (12-26, #1667)", () => {
    const use = (id, mid) => ({
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id, name: "mcp__yakcc__yakcc_get_module", input: { id: mid } },
        ],
      },
    });
    const res = (id, content, extra = {}) => ({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content, ...extra }] },
    });
    const sub = "semver@7.8.0/ranges/subset.js#subset";
    const lines = [
      use("a", sub),
      res("a", 'MCP server "yakcc" tool "yakcc_get_module" timed out after 60s', {
        is_error: true,
      }),
      use("b", sub),
      res("b", [
        {
          type: "text",
          text: '{"error":"refused","message":"tsc --strict refuses the emitted text"}',
        },
      ]),
      use("c", "semver@7.8.0/ranges/max-satisfying.js#maxSatisfying"),
      res("c", [{ type: "text", text: "Wrote maxSatisfying (40 lines) into solution.ts" }]),
      use("d", "uuid@11.1.1/dist/esm-browser/v5.js#v5"),
      { type: "result", subtype: "success", total_cost_usd: 0.01, num_turns: 4, usage: {} },
    ];
    const s = readStream(lines.map((l) => JSON.stringify(l)).join("\n"));
    assert.deepEqual(s.fetchAttempts, [
      sub,
      sub,
      "semver@7.8.0/ranges/max-satisfying.js#maxSatisfying",
      "uuid@11.1.1/dist/esm-browser/v5.js#v5",
    ]);
    assert.deepEqual(s.fetched, ["semver@7.8.0/ranges/max-satisfying.js#maxSatisfying"]);
    assert.equal(fetchWrote(undefined), false);
    const notReady = {
      type: "tool_result",
      content: [
        {
          type: "text",
          text: '{"id":"semver@7.8.0/ranges/subset.js#subset","ready":false,"retryAfterSeconds":40,"note":"being prepared"}',
        },
      ],
    };
    assert.equal(fetchWrote(notReady), false);
    assert.equal(
      fetchWrote({
        type: "tool_result",
        content: [{ type: "text", text: "written: types-unchecked" }],
      }),
      true,
    );
  });

  it("reads what each find_modules call decided from its tool result", () => {
    const use = (id, name) => ({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input: {} }] },
    });
    const result = (id, body) => ({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: [
              { type: "text", text: typeof body === "string" ? body : JSON.stringify(body) },
            ],
          },
        ],
      },
    });
    const lines = [
      use("a", "mcp__yakcc__yakcc_find_modules"),
      result("a", { decision: "none", candidates: [] }),
      use("b", "mcp__yakcc__yakcc_find_modules"),
      result("b", {
        decision: "reuse",
        id: "v@1/isHexText.js#isHexText",
        bound: { call: "isHexText(x, { upper_only: true })", specialized: { root: "r1" } },
        bindingSearch: { roots: 3, passing: 1, ms: 9 },
      }),
      use("c", "mcp__yakcc__yakcc_get_module"),
      result("c", { decision: "reuse", id: "not a search" }),
      use("d", "mcp__yakcc__yakcc_find_modules"),
      result("d", "Error: not json"),
      { type: "result", subtype: "success" },
    ];
    const s = readStream(lines.map((l) => JSON.stringify(l)).join("\n"));
    assert.deepEqual(s.decisions, [
      { decision: "none" },
      {
        decision: "reuse",
        id: "v@1/isHexText.js#isHexText",
        call: "isHexText(x, { upper_only: true })",
        specialized: "r1",
        bindingSearch: 1,
      },
      { decision: "unread" },
    ]);
  });

  it("reads yakcc_lookup's text decisions and counts writes made with the skip (#2347)", () => {
    const ev = (content, type = "assistant") => ({ type, message: { content: [content] } });
    const lines = [
      ev({ type: "tool_use", id: "l", name: "mcp__yakcc__yakcc_lookup", input: { need: "x" } }),
      ev(
        {
          type: "tool_result",
          tool_use_id: "l",
          content: [
            { type: "text", text: "Decision — reuse v@1/a.js#a: it passes 2 of 2.\nFetch it: …" },
          ],
        },
        "user",
      ),
      ev({ type: "tool_use", id: "m", name: "mcp__yakcc__yakcc_lookup", input: { need: "y" } }),
      ev(
        { type: "tool_result", tool_use_id: "m", content: "Decision — none: nothing fits." },
        "user",
      ),
      ev({
        type: "tool_use",
        id: "w",
        name: "Write",
        input: { content: "// yakcc: skip glue\nx" },
      }),
      ev({ type: "tool_use", id: "v", name: "Write", input: { content: "y" } }),
      { type: "result", subtype: "success" },
    ];
    const s = readStream(lines.map((l) => JSON.stringify(l)).join("\n"));
    assert.deepEqual(s.decisions, [{ decision: "reuse", id: "v@1/a.js#a" }, { decision: "none" }]);
    // Each lookup's input and answer, for a later offline reading (steward 12-23 03:40).
    assert.deepEqual(s.lookups, [
      {
        input: { need: "x" },
        answer: "Decision — reuse v@1/a.js#a: it passes 2 of 2.\nFetch it: …",
        candidates: [],
      },
      { input: { need: "y" }, answer: "Decision — none: nothing fits.", candidates: [] },
    ]);
    assert.equal(s.searched, true);
    assert.equal(s.skipped, 1);
  });

  it("points init's commands at the build, by absolute path or as shipped through npx (#1667)", () => {
    const written = JSON.stringify(
      {
        hooks: {
          PreToolUse: [{ hooks: [{ type: "command", command: "yakcc hook-intercept" }] }],
          UserPromptSubmit: [
            { hooks: [{ type: "command", command: "npx -y @yakcc/cli@0.9.0 hook-prompt" }] },
          ],
          SessionEnd: [
            {
              hooks: [
                {
                  type: "command",
                  command: "node .yakcc/hook.mjs hook-end || npx -y @yakcc/cli@0.9.0 hook-end",
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    );
    const mcp = { mcpServers: { yakcc: { command: "npx", args: ["-y", "@yakcc/cli", "mcp"] } } };
    const byPath = installedCommands(written, mcp, "/c/bin/yakcc", undefined);
    assert.match(byPath.settings, /"command": "\/c\/bin\/yakcc hook-intercept"/);
    assert.match(byPath.settings, /"command": "\/c\/bin\/yakcc hook-prompt"/);
    // The launcher form (#1667 12-23 20:40): the whole command, fallback included, is replaced.
    assert.match(byPath.settings, /"command": "\/c\/bin\/yakcc hook-end"/);
    assert.deepEqual(byPath.mcp.mcpServers.yakcc, { command: "/c/bin/yakcc", args: ["mcp"] });
    const shipped = installedCommands(written, mcp, "/c/bin/yakcc", "/p/yakcc-cli.tgz");
    assert.match(shipped.settings, /"command": "npx -y file:\/p\/yakcc-cli.tgz hook-intercept"/);
    assert.match(shipped.settings, /"command": "npx -y file:\/p\/yakcc-cli.tgz hook-prompt"/);
    // Shipped, the launcher stays as init wrote it: it runs the installed build (#2346 22:05).
    assert.match(
      shipped.settings,
      /"command": "node \.yakcc\/hook\.mjs hook-end \|\| npx -y @yakcc\/cli@0\.9\.0 hook-end"/,
    );
    assert.deepEqual(shipped.mcp.mcpServers.yakcc, {
      command: "npx",
      args: ["-y", "file:/p/yakcc-cli.tgz", "mcp"],
    });
    assert.deepEqual(mcp.mcpServers.yakcc.args, ["-y", "@yakcc/cli", "mcp"]);
    // The form written since #1667 12-24 17:40, with `--prefer-offline`, is replaced the same way.
    const offline = written.replaceAll("npx -y @yakcc", "npx -y --prefer-offline @yakcc");
    const control = installedCommands(offline, mcp, "/c/bin/yakcc", undefined);
    assert.match(control.settings, /"command": "\/c\/bin\/yakcc hook-prompt"/);
    assert.match(control.settings, /"command": "\/c\/bin\/yakcc hook-end"/);
  });

  it("installs hooks as shipped unless B18_HOOKS=shim, and takes a named tarball (#1667)", () => {
    assert.equal(hookTarball({ B18_HOOKS: "shim", B18_HOOKS_NPX: "/p/x.tgz" }), undefined);
    const env = { B18_HOOKS_NPX: "/p/x.tgz" };
    assert.equal(hookTarball(env), "/p/x.tgz");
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

describe("north stars from the sessions' funnel events (#2032)", () => {
  it("computes the field's ratios over the yakcc arm's recorded events only", async () => {
    const { northStars } = await import("./analyze.mjs");
    const env = (sessionId, events) => ({
      schemaVersion: 3,
      sessionId,
      emittedAt: 0,
      source: { cliVersion: "0", platform: "linux", nodeVersion: "v22" },
      context: {},
      events,
    });
    const search = (t, decision) => ({
      t,
      kind: "search",
      tool: "yakcc_find_modules",
      examples: 2,
      spec: false,
      decision,
      ms: 1,
    });
    const rows = [
      {
        arm: "yakcc",
        funnel: [
          env("a", [search(1, "reuse")]),
          env("a", [{ t: 2, kind: "fetch", tool: "yakcc_get_module", ok: true, ms: 1 }]),
        ],
      },
      { arm: "yakcc", funnel: [env("b", [search(1, "none")])] },
      { arm: "yakcc" },
      { arm: "plain", funnel: [env("c", [search(1, "reuse")])] },
    ];
    const n = northStars(rows);
    assert.equal(n.rows, 2);
    assert.equal(n.sessions, 2);
    assert.deepEqual(n.metrics["reuse.decided-per-search"], { num: 1, den: 2, value: 0.5 });
    assert.deepEqual(n.metrics["cheaper.fetched-per-request"], { num: 1, den: 2, value: 0.5 });
  });

  it("plain-offline: no web tools, and its shell goes through the offline prefix (#2876)", () => {
    const args = claudeArgs({ prompt: "p", model: "m", mcpConfig: "c", offline: true });
    const i = args.indexOf("--disallowedTools");
    assert.ok(i > 0);
    assert.deepEqual(args.slice(i + 1, i + 1 + OFFLINE_DISALLOWED.length), [
      "WebFetch",
      "WebSearch",
    ]);
    assert.equal(
      claudeArgs({ prompt: "p", model: "m", mcpConfig: "c" }).includes("--disallowedTools"),
      false,
    );
    assert.equal(sessionEnv("plain-offline", {}).CLAUDE_CODE_SHELL_PREFIX, OFFLINE_SHELL);
    assert.equal(sessionEnv("plain", {}).CLAUDE_CODE_SHELL_PREFIX, undefined);
    assert.equal(sessionEnv("yakcc", {}).CLAUDE_CODE_SHELL_PREFIX, undefined);
    assert.throws(() => sessionEnv("plain-online", {}), /unknown arm/);
  });

  it("the offline prefix runs a command with no network, and the command still runs", (t) => {
    try {
      execFileSync("unshare", ["-rn", "true"]);
    } catch {
      t.skip("unshare -rn is not available here");
      return;
    }
    assert.equal(execFileSync(OFFLINE_SHELL, ["echo ran"], { encoding: "utf8" }).trim(), "ran");
    const probe =
      'node -e \'require("dns").lookup("registry.npmjs.org",e=>console.log(e?"none":"net"))\'';
    assert.equal(execFileSync(OFFLINE_SHELL, [probe], { encoding: "utf8" }).trim(), "none");
  });

  it("shipped counts the solution, its package imports, deps added, installs and other files (#2876)", () => {
    const dir = mkdtempSync(join(tmpdir(), "b18-shipped-"));
    try {
      mkdirSync(join(dir, ".git"));
      mkdirSync(join(dir, ".yakcc-telemetry"));
      writeFileSync(join(dir, ".yakcc-telemetry", "e.json"), "{}");
      const code =
        'import { x } from "iban";\nimport y from "./local";\nimport { z } from "node:fs";\nexport const a = 1;\n';
      writeFileSync(join(dir, "solution.ts"), code);
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { iban: "1" }, devDependencies: { t: "1" } }),
      );
      mkdirSync(join(dir, "node_modules", "iban"), { recursive: true });
      writeFileSync(join(dir, "node_modules", "iban", "index.js"), "x".repeat(100));
      mkdirSync(join(dir, "node_modules", "@s", "p"), { recursive: true });
      writeFileSync(join(dir, "entities.json"), "y".repeat(50));
      const s = shipped(dir, code);
      assert.equal(s.solutionBytes, Buffer.byteLength(code));
      assert.deepEqual(s.imports, ["iban"]);
      assert.deepEqual(s.depsAdded.sort(), ["iban", "t"]);
      assert.equal(s.nodeModulesPackages, 2);
      assert.equal(s.nodeModulesBytes, 100);
      // package.json and the download; not the solution, the repository or the telemetry.
      assert.equal(s.extraFiles, 2);
      assert.equal(shipped(mkdtempSync(join(tmpdir(), "b18-empty-")), null).solutionBytes, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("outsideLooks lists file-tool calls and shell searches outside the project, not inside (#2876)", () => {
    const use = (name, input) =>
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "x", name, input }] },
      });
    const out = [
      use("Read", { file_path: "/p/solution.ts" }),
      use("Read", { file_path: "solution.ts" }),
      use("Read", { file_path: "/opt/node-tools/node_modules/mime-db/db.json" }),
      use("Glob", { pattern: "**/db.json", path: "/" }),
      use("Bash", { command: "node solution.ts" }),
      use("Bash", { command: "ls -la && find / -name db.json 2>/dev/null" }),
      use("Bash", { command: "ls /usr/lib/node_modules" }),
      "not json",
    ].join("\n");
    assert.deepEqual(outsideLooks(out, "/p"), [
      "Read /opt/node-tools/node_modules/mime-db/db.json",
      "Glob /",
      "Bash ls -la && find / -name db.json 2>/dev/null",
      "Bash ls /usr/lib/node_modules",
    ]);
  });
});
