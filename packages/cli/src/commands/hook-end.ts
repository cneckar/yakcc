// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc hook-end`: the SessionEnd hook (#2029, DEC-FIELD-FEEDBACK-001). When a session ends, it
 * records `session.end` with the session's counts, read from the transcript: how many writes,
 * how many lines were written under a NONE, how many assistant turns. Nothing the user or the
 * model wrote is recorded. It always exits 0 and prints nothing. (Claude Code's Stop event comes
 * after every reply, so it is not the end of a session.)
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { type FunnelRecorder, REUSE_GATE_NONE, codeLines, funnelRecorder } from "@yakcc/hooks-base";
import { FUNNEL_FLUSH_MS } from "./hook-prompt.js";

/** At most this much of the transcript's end is read. */
const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;

export interface HookEndOptions {
  readonly stdin?: NodeJS.ReadableStream;
  readonly funnel?: FunnelRecorder;
}

function tail(path: string): string {
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const n = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(n);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, n, size - n);
    return buf.toString("utf-8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The session's counts from a Claude Code transcript (JSON lines). */
export function sessionCounts(transcript: string): {
  writes: number;
  noneLines: number;
  turns: number;
} {
  let writes = 0;
  let noneLines = 0;
  let turns = 0;
  for (const line of transcript.split("\n")) {
    if (line.trim() === "") continue;
    let entry: { type?: unknown; message?: { content?: unknown } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "assistant") continue;
    turns++;
    const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
    for (const c of content as {
      type?: unknown;
      name?: unknown;
      input?: Record<string, unknown>;
    }[]) {
      if (c.type !== "tool_use" || !/^(Edit|Write|MultiEdit)$/.test(String(c.name))) continue;
      writes++;
      const input = c.input ?? {};
      const written = [input.content, input.new_string]
        .concat(
          Array.isArray(input.edits)
            ? (input.edits as { new_string?: unknown }[]).map((e) => e.new_string)
            : [],
        )
        .filter((t): t is string => typeof t === "string");
      for (const t of written) if (t.includes(REUSE_GATE_NONE)) noneLines += codeLines(t);
    }
  }
  return { writes, noneLines, turns };
}

export async function hookEnd(options?: HookEndOptions): Promise<number> {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of options?.stdin ?? process.stdin)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}") as {
      transcript_path?: unknown;
    };
    const counts =
      typeof payload.transcript_path === "string"
        ? sessionCounts(tail(payload.transcript_path))
        : undefined;
    const recorder = options?.funnel ?? funnelRecorder();
    recorder.record("session.end", counts ?? {});
    await recorder.flush(FUNNEL_FLUSH_MS);
  } catch {
    // Never in the way of the session ending.
  }
  return 0;
}
