// SPDX-License-Identifier: Apache-2.0
// `yakcc hook-end` (#2029): session.end with the session's counts, and nothing it wrote.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { HOLDOUT_SHARE, holdoutPoint } from "@yakcc/contracts";
import { FunnelRecorder, _resetFunnelRecorder, fetchEntry, recordFetch } from "@yakcc/hooks-base";
import { describe, expect, it } from "vitest";
import { hookEnd, sessionCounts } from "./hook-end.js";

const assistant = (content: unknown[]) =>
  JSON.stringify({ type: "assistant", message: { content } });
const TRANSCRIPT = [
  JSON.stringify({ type: "user", message: { content: "write me a secret parser" } }),
  assistant([{ type: "text", text: "On it." }]),
  assistant([
    {
      type: "tool_use",
      name: "Write",
      input: {
        file_path: "a.ts",
        content: "// yakcc: NONE nothing-recalled\nexport const a = 1;\nexport const b = 2;\n",
      },
    },
  ]),
  assistant([
    {
      type: "tool_use",
      name: "Edit",
      input: { file_path: "b.ts", old_string: "x", new_string: "const y = 1;" },
    },
  ]),
  "not json",
].join("\n");

describe("the SessionEnd hook (#2029)", () => {
  it("counts writes, lines under a NONE and assistant turns", () => {
    expect(sessionCounts(TRANSCRIPT)).toEqual({
      writes: 2,
      noneWrites: 1,
      noneLines: 2,
      turns: 3,
      fetched: 0,
      fetchedNotReady: 0,
    });
  });

  it("counts the fetches answered not ready, from each yakcc_get_module call's answer (#1667 12-26 18:45)", () => {
    const call = (id: string) =>
      assistant([
        { type: "tool_use", id, name: "mcp__yakcc__yakcc_get_module", input: { id: "m/x#f" } },
      ]);
    const answer = (id: string, body: unknown) =>
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content: [{ type: "text", text: JSON.stringify(body) }],
            },
          ],
        },
      });
    const t = [
      call("c1"),
      answer("c1", { id: "m/x#f", ready: false, retryAfterSeconds: 40, note: "being prepared" }),
      call("c2"),
      answer("c2", { id: "m/x#f", wrote: "src/x.ts", written: "readable" }),
      // Another tool's answer that says ready: false is not a fetch's.
      assistant([
        { type: "tool_use", id: "c3", name: "mcp__yakcc__yakcc_find_modules", input: {} },
      ]),
      answer("c3", { ready: false }),
    ].join("\n");
    expect(sessionCounts(t)).toMatchObject({ fetched: 2, fetchedNotReady: 1, turns: 3 });
  });

  it("records session.end with those counts, and none of the session's words", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hook-end-"));
    const transcript = join(dir, "t.jsonl");
    writeFileSync(transcript, TRANSCRIPT);
    const funnel = new FunnelRecorder({ sessionId: "e1", dir, env: { YAKCC_LOCAL: "1" } });
    const code = await hookEnd({
      stdin: Readable.from([JSON.stringify({ transcript_path: transcript, reason: "exit" })]),
      funnel,
    });
    expect(code).toBe(0);
    const text = readFileSync(join(dir, "funnel", "e1.jsonl"), "utf8");
    const event = JSON.parse(text.trim()).events[0];
    // A session that fetched nothing says so, with its writes under a NONE (#2031).
    expect(event).toMatchObject({
      kind: "session.end",
      writes: 2,
      noneWrites: 1,
      noneLines: 2,
      turns: 3,
      fetched: 0,
    });
    expect(text).not.toContain("secret parser");
    expect(text).not.toContain("a.ts");
  });

  it("records what the session spent and did, numbers only (#2457)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hook-end-"));
    const transcript = join(dir, "t.jsonl");
    const usage = {
      input_tokens: 3,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 200,
      cache_creation: { ephemeral_1h_input_tokens: 200 },
      output_tokens: 40,
    };
    const said = (id: string, content: unknown[]) =>
      JSON.stringify({
        type: "assistant",
        timestamp: id === "m1" ? "2026-12-23T01:00:00Z" : "2026-12-23T01:01:00Z",
        message: { id, model: "claude-haiku-5-5", usage, content },
      });
    writeFileSync(
      transcript,
      [
        JSON.stringify({ type: "user", message: { content: "write me a secret parser" } }),
        said("m1", [
          {
            type: "tool_use",
            id: "t1",
            name: "Write",
            input: { file_path: "a.ts", content: "x;\ny;\n" },
          },
        ]),
        said("m2", [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "ls" } }]),
      ].join("\n"),
    );
    const funnel = new FunnelRecorder({ sessionId: "e4", dir, env: { YAKCC_LOCAL: "1" } });
    await hookEnd({
      stdin: Readable.from([JSON.stringify({ transcript_path: transcript })]),
      funnel,
    });
    const text = readFileSync(join(dir, "funnel", "e4.jsonl"), "utf8");
    expect(JSON.parse(text.trim()).events[0]).toMatchObject({
      kind: "session.end",
      usageKnown: true,
      inputTokens: 6,
      cacheReadTokens: 2000,
      cacheWriteTokens: 400,
      cacheWrite1hTokens: 400,
      outputTokens: 80,
      model: "claude-haiku-5-5",
      requests: 2,
      toolCalls: 2,
      seconds: 60,
      linesWritten: 2,
      filesTouched: 1,
    });
    expect(text).not.toContain("partial");
    expect(text).not.toContain("secret parser");
    expect(text).not.toContain("a.ts");
  });

  it("a held-out session reports the same session.end, under the arm holdout (#2457)", async () => {
    const held = Array.from({ length: 200 }, (_, i) => `held-${i}`).find(
      (i) => holdoutPoint(i) < HOLDOUT_SHARE,
    ) as string;
    const ended = async (mode: string) => {
      const dir = mkdtempSync(join(tmpdir(), "hook-end-holdout-"));
      writeFileSync(join(dir, ".yakccrc.json"), JSON.stringify({ mode }));
      const transcript = join(dir, "t.jsonl");
      writeFileSync(transcript, TRANSCRIPT);
      const funnel = new FunnelRecorder({
        sessionId: held,
        dir,
        cwd: dir,
        env: { YAKCC_TELEMETRY_ENDPOINT: `file://${join(dir, "sent.jsonl")}` },
      });
      await hookEnd({
        stdin: Readable.from([JSON.stringify({ transcript_path: transcript, reason: "exit" })]),
        funnel,
      });
      return JSON.parse(readFileSync(join(dir, "funnel", `${held}.jsonl`), "utf8").trim());
    };
    const global = await ended("global");
    expect(global.context.arm).toBe("holdout");
    expect(global.events[0]).toMatchObject({ kind: "session.end", writes: 2, turns: 3 });
    // A local project has no holdout.
    expect((await ended("local")).context.arm).toBeUndefined();
  });

  it("records under the session id Claude Code gives the hook, as the MCP server does", async () => {
    // One Claude Code session's hook and tool events join (#2032's finding): the hook takes the
    // payload's session_id, the MCP server CLAUDE_CODE_SESSION_ID, which Claude Code sets to it.
    const dir = mkdtempSync(join(tmpdir(), "hook-end-"));
    const saved = { dir: process.env.YAKCC_TELEMETRY_DIR, local: process.env.YAKCC_LOCAL };
    process.env.YAKCC_TELEMETRY_DIR = dir;
    process.env.YAKCC_LOCAL = "1";
    _resetFunnelRecorder();
    try {
      const code = await hookEnd({
        stdin: Readable.from([JSON.stringify({ session_id: "5f0c-join-1", reason: "exit" })]),
      });
      expect(code).toBe(0);
      const text = readFileSync(join(dir, "funnel", "5f0c-join-1.jsonl"), "utf8");
      expect(JSON.parse(text.trim()).sessionId).toBe("5f0c-join-1");
      const mcpSide = new FunnelRecorder({
        dir,
        env: { YAKCC_LOCAL: "1", CLAUDE_CODE_SESSION_ID: "5f0c-join-1" },
      });
      expect(mcpSide.sessionId).toBe("5f0c-join-1");
    } finally {
      _resetFunnelRecorder();
      if (saved.dir === undefined) Reflect.deleteProperty(process.env, "YAKCC_TELEMETRY_DIR");
      else process.env.YAKCC_TELEMETRY_DIR = saved.dir;
      if (saved.local === undefined) Reflect.deleteProperty(process.env, "YAKCC_LOCAL");
      else process.env.YAKCC_LOCAL = saved.local;
    }
  });

  it("exits 0 on input it cannot read", async () => {
    const funnel = new FunnelRecorder({
      sessionId: "e2",
      dir: mkdtempSync(join(tmpdir(), "hook-end-")),
      env: { YAKCC_LOCAL: "1" },
    });
    expect(await hookEnd({ stdin: Readable.from(["{not json"]), funnel })).toBe(0);
  });

  it("records kept for each module fetched: kept and called, or discarded (#2031)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hook-end-"));
    const project = join(dir, "project");
    mkdirSync(project);
    const bundle = "function slugify(s: string): string {\n  return s.toLowerCase();\n}";
    writeFileSync(join(project, "kept.ts"), `${bundle}\nexport const s = slugify("A B");\n`);
    writeFileSync(join(project, "dropped.ts"), "export const s = (x: string) => x;\n");
    const root = "slugify@2.0.0/index.js#slugify";
    recordFetch(project, fetchEntry(bundle, "slugify", { file: "kept.ts", root }));
    recordFetch(project, fetchEntry(bundle, "slugify", { file: "dropped.ts", root }));
    const transcript = join(dir, "t.jsonl");
    const fetch = (into: string) =>
      assistant([
        { type: "tool_use", name: "mcp__yakcc__yakcc_get_module", input: { id: root, into } },
      ]);
    writeFileSync(transcript, [TRANSCRIPT, fetch("kept.ts"), fetch("dropped.ts")].join("\n"));
    const funnel = new FunnelRecorder({ sessionId: "e3", dir, env: { YAKCC_LOCAL: "1" } });
    await hookEnd({
      stdin: Readable.from([JSON.stringify({ transcript_path: transcript, cwd: project })]),
      funnel,
    });
    const text = readFileSync(join(dir, "funnel", "e3.jsonl"), "utf8");
    const events = text
      .trim()
      .split("\n")
      .flatMap((l) => JSON.parse(l).events as Record<string, unknown>[]);
    expect(events.map((e) => e.kind)).toEqual(["kept", "kept", "session.end"]);
    expect(events[0]).toMatchObject({ root, verdict: "unchanged", called: true });
    expect(events[1]).toMatchObject({ root, verdict: "gone", called: false });
    // The spend report counts reuse from session.end: one kept, one removed (#2634 item 10).
    expect(events[2]).toMatchObject({
      kind: "session.end",
      fetched: 2,
      fetchedKept: 1,
      fetchedRemoved: 1,
    });
    expect(text).not.toContain("kept.ts");
    expect(text).not.toContain("toLowerCase");
  });

  it("counts the fetches that wrote a degraded text, by which (the fetch's ladder, #1667 12-26 17:45)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hook-end-"));
    const project = join(dir, "project");
    mkdirSync(project);
    const bundle = "function slugify(s: string): string {\n  return s.toLowerCase();\n}";
    const root = "slugify@2.0.0/index.js#slugify";
    for (const [file, written] of [
      ["a.ts", "readable"],
      ["b.ts", "types-unchecked"],
      ["c.ts", "emitter"],
      ["d.ts", "emitter"],
    ] as const) {
      writeFileSync(join(project, file), `${bundle}\n`);
      recordFetch(project, fetchEntry(bundle, "slugify", { file, root, written }));
    }
    const funnel = new FunnelRecorder({ sessionId: "e4", dir, env: { YAKCC_LOCAL: "1" } });
    await hookEnd({ stdin: Readable.from([JSON.stringify({ cwd: project })]), funnel });
    const events = readFileSync(join(dir, "funnel", "e4.jsonl"), "utf8")
      .trim()
      .split("\n")
      .flatMap((l) => JSON.parse(l).events as Record<string, unknown>[]);
    expect(events.filter((e) => e.kind === "kept").map((e) => e.written)).toEqual([
      "readable",
      "types-unchecked",
      "emitter",
      "emitter",
    ]);
    expect(events.at(-1)).toMatchObject({
      kind: "session.end",
      fetchedKept: 4,
      fetchedTypesUnchecked: 1,
      fetchedEmitter: 2,
    });
  });
});

describe("the SessionEnd hook counts `check` answers and the fetches that follow one (#2347 (ii))", () => {
  const result = (id: string, text: string) =>
    JSON.stringify({
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }],
      },
    });
  const lookup = (id: string) =>
    assistant([{ type: "tool_use", id, name: "mcp__yakcc__yakcc_lookup", input: { need: "x" } }]);
  const fetch = (id: string, root: string) =>
    assistant([
      { type: "tool_use", id, name: "mcp__yakcc__yakcc_get_module", input: { id: root } },
    ]);
  const CHECK =
    "Decision — check: no candidate reproduces your expected values, but these 2 return values of the same shape on your arguments.\n1. uuid@14.0.3/dist-node/v6ToV1.js#v6ToV1: uuid@14.0.3 › v6ToV1(uuid: string) → string\n2. uuid@14.0.3/dist-node/v1ToV6.js#v1ToV6: uuid@14.0.3 › v1ToV6(uuid: string) → string";

  it("a fetch of a root the last check showed is a fetch after a check", () => {
    const t = [
      lookup("L1"),
      result("L1", CHECK),
      fetch("G1", "uuid@14.0.3/dist-node/v6ToV1.js#v6ToV1"),
    ].join("\n");
    expect(sessionCounts(t)).toMatchObject({ checks: 1, fetchedAfterCheck: 1, fetched: 1 });
  });
  it("a later answer that is not a check clears what the check showed", () => {
    const t = [
      lookup("L1"),
      result("L1", CHECK),
      lookup("L2"),
      result("L2", "Decision — none: no candidate reproduces every example."),
      fetch("G1", "uuid@14.0.3/dist-node/v6ToV1.js#v6ToV1"),
    ].join("\n");
    expect(sessionCounts(t)).toMatchObject({ checks: 1, fetchedAfterCheck: 0 });
  });
  it("adds nothing when no lookup answered check", () => {
    expect(sessionCounts(TRANSCRIPT)).not.toHaveProperty("checks");
  });
});
