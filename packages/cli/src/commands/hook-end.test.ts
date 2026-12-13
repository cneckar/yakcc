// SPDX-License-Identifier: Apache-2.0
// `yakcc hook-end` (#2029): session.end with the session's counts, and nothing it wrote.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { FunnelRecorder } from "@yakcc/hooks-base";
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
    expect(sessionCounts(TRANSCRIPT)).toEqual({ writes: 2, noneLines: 2, turns: 3 });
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
    expect(event).toMatchObject({ kind: "session.end", writes: 2, noneLines: 2, turns: 3 });
    expect(text).not.toContain("secret parser");
    expect(text).not.toContain("a.ts");
  });

  it("exits 0 on input it cannot read", async () => {
    const funnel = new FunnelRecorder({
      sessionId: "e2",
      dir: mkdtempSync(join(tmpdir(), "hook-end-")),
      env: { YAKCC_LOCAL: "1" },
    });
    expect(await hookEnd({ stdin: Readable.from(["{not json"]), funnel })).toBe(0);
  });
});
