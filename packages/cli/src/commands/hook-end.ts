// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc hook-end`: the SessionEnd hook (#2029, DEC-FIELD-FEEDBACK-001). When a session ends, it
 * records `session.end` with the session's counts, read from the transcript: how many writes,
 * how many of them and how many lines were written under a NONE, how many assistant turns, how
 * many yakcc calls handed a module or an atom over; and what the session spent and did (#2457): its
 * tokens by kind, model, requests, tool calls, seconds, lines written and files touched. Before it, one `kept` for each module fetched (#2031): unchanged,
 * changed or gone, and whether it is called, from the project's fetch ledger (settleFetches).
 * Nothing the user or the model wrote is recorded, and no path. It always exits 0 and prints nothing. (Claude Code's Stop event comes
 * after every reply, so it is not the end of a session.)
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { transcriptSpend } from "@yakcc/contracts";
import {
  type FunnelRecorder,
  REUSE_GATE_NONE,
  type SessionEvent,
  codeLines,
  eventsSessionId,
  funnelRecorder,
  funnelSessionId,
  readSessionEvents,
  settleFetches,
} from "@yakcc/hooks-base";
import { FUNNEL_FLUSH_MS } from "./hook-prompt.js";
import {
  type ContributeOptions,
  projectSends,
  sessionWrittenInstead,
  spawnContribute,
} from "./written-instead-send.js";

/**
 * At most this much of the transcript's end is read. A longer one is counted from its end and the
 * event says `partial`: spend is summed over the whole record wherever it fits (#2457).
 */
const TRANSCRIPT_TAIL_BYTES = 64 * 1024 * 1024;

export interface HookEndOptions {
  readonly stdin?: NodeJS.ReadableStream;
  readonly funnel?: FunnelRecorder;
  /** `--contribute`: the detached process that sends what the session wrote instead of reusing. */
  readonly args?: readonly string[];
  /** Starts that process; by default `hook-end --contribute`, detached (spawnContribute). */
  readonly spawnContribute?: (payload: string) => void;
  /** Sends one atom with its links (the contributing process); by default sendWithLinks. */
  readonly send?: ContributeOptions["send"];
}

function tail(path: string): { text: string; partial: boolean } {
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const n = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(n);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, n, size - n);
    return { text: buf.toString("utf-8"), partial: n < size };
  } catch {
    return { text: "", partial: false };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The session's counts from a Claude Code transcript (JSON lines). */
export function sessionCounts(transcript: string): {
  writes: number;
  noneWrites: number;
  noneLines: number;
  turns: number;
  fetched: number;
} {
  return sessionRead(transcript).counts;
}

/** The session's counts, and the files it wrote (never recorded: where a fetch is looked for). */
export function sessionRead(transcript: string): {
  counts: {
    writes: number;
    noneWrites: number;
    noneLines: number;
    turns: number;
    fetched: number;
    fetchedNotReady: number;
    checks?: number;
    fetchedAfterCheck?: number;
  };
  written: string[];
  /** The roots fetched right after a `check` showed them (#2347 (ii)); never recorded as such. */
  afterCheck: string[];
} {
  let writes = 0;
  let noneWrites = 0;
  let noneLines = 0;
  let turns = 0;
  let fetched = 0;
  // Fetches answered "not ready yet, fetch again" (the fetch's ladder; the steward, #1667 12-26
  // 18:45): by the answer to each yakcc_get_module call, which nothing else records.
  let fetchedNotReady = 0;
  const getModuleCalls = new Set<string>();
  const written: string[] = [];
  // `check` answers and the fetches of a root one showed (#2347 (ii), the steward 00:45 UTC 12-28).
  const searchCalls = new Set<string>();
  let checks = 0;
  let checkShown = new Set<string>();
  const afterCheck: string[] = [];
  for (const line of transcript.split("\n")) {
    if (line.trim() === "") continue;
    let entry: { type?: unknown; message?: { content?: unknown } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type === "user") {
      const results = Array.isArray(entry.message?.content) ? entry.message.content : [];
      for (const r of results as { type?: unknown; tool_use_id?: unknown; content?: unknown }[]) {
        if (r.type !== "tool_result") continue;
        const id = String(r.tool_use_id);
        if (!getModuleCalls.has(id) && !searchCalls.has(id)) continue;
        const said =
          typeof r.content === "string"
            ? r.content
            : Array.isArray(r.content)
              ? (r.content as { text?: unknown }[]).map((c) => String(c.text ?? "")).join("")
              : "";
        if (searchCalls.has(id)) {
          // A search's answer: a `check` shows roots; any other answer clears them.
          const isCheck = /Decision — check:|"decision":\s*"check"/.test(said);
          if (isCheck) checks++;
          checkShown = new Set(isCheck ? (said.match(/[^\s"`(]+@[^\s"`]+#[\w$]+/g) ?? []) : []);
          continue;
        }
        if (/"ready":\s*false/.test(said)) fetchedNotReady++;
      }
      continue;
    }
    if (entry.type !== "assistant") continue;
    turns++;
    const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
    for (const c of content as {
      type?: unknown;
      id?: unknown;
      name?: unknown;
      input?: Record<string, unknown>;
    }[]) {
      if (c.type !== "tool_use") continue;
      if (/yakcc_get_module$/.test(String(c.name)) && typeof c.id === "string") {
        getModuleCalls.add(c.id);
        const root = c.input?.id;
        if (typeof root === "string" && checkShown.has(root)) afterCheck.push(root);
      }
      if (/yakcc_(lookup|find_modules)$/.test(String(c.name)) && typeof c.id === "string")
        searchCalls.add(c.id);
      // A yakcc tool that hands a module or an atom over, under any MCP server name.
      if (/yakcc_(get_module|compile|reference)$/.test(String(c.name))) fetched++;
      if (!/^(Edit|Write|MultiEdit)$/.test(String(c.name))) continue;
      writes++;
      const input = c.input ?? {};
      if (typeof input.file_path === "string") written.push(input.file_path);
      const texts = [input.content, input.new_string]
        .concat(
          Array.isArray(input.edits)
            ? (input.edits as { new_string?: unknown }[]).map((e) => e.new_string)
            : [],
        )
        .filter((t): t is string => typeof t === "string");
      const none = texts.filter((t) => t.includes(REUSE_GATE_NONE));
      if (none.length > 0) noneWrites++;
      for (const t of none) noneLines += codeLines(t);
    }
  }
  return {
    counts: {
      writes,
      noneWrites,
      noneLines,
      turns,
      fetched,
      fetchedNotReady,
      ...(checks > 0 ? { checks, fetchedAfterCheck: afterCheck.length } : {}),
    },
    written,
    afterCheck,
  };
}

/** The session's events (#2957), read by its id, when it has any. */
function sessionEvents(sessionId: unknown): SessionEvent[] | undefined {
  const id = eventsSessionId(sessionId);
  return id !== undefined ? readSessionEvents(id) : undefined;
}

export async function hookEnd(options?: HookEndOptions): Promise<number> {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of options?.stdin ?? process.stdin)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    const payloadText = Buffer.concat(chunks).toString("utf-8");
    const payload = JSON.parse(payloadText || "{}") as {
      transcript_path?: unknown;
      cwd?: unknown;
      session_id?: unknown;
    };
    const record =
      typeof payload.transcript_path === "string" ? tail(payload.transcript_path) : undefined;
    if (options?.args?.includes("--contribute") === true) {
      await contribute(payload, record?.text ?? "", options);
      return 0;
    }
    const read = record !== undefined ? sessionRead(record.text) : undefined;
    // Spend and work (#2457): the same function the collector's and the lab's analyses use.
    const spend = record !== undefined ? transcriptSpend(record.text) : undefined;
    const projectRoot = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
    const recorder =
      options?.funnel ?? funnelRecorder({ sessionId: funnelSessionId(payload.session_id) });
    // Recorded before the entries leave the ledger (the steward, #1667 12-28 11:40): nothing is
    // removed from it before what it stood for is written down.
    const kept = settleFetches(projectRoot, {
      ...(read ? { written: read.written } : {}),
      emit: (settled) => {
        for (const k of settled) recorder.record("kept", { ...k });
      },
    });
    // The fetches the session kept and the ones it removed (#2634 item 10): the spend report counts
    // reuse from this event, so a module fetched and then removed is not counted as reused.
    const removedCount = kept.filter((k) => k.verdict === "gone").length;
    // The fetches that wrote other than the strict readable text (the steward, #1667 12-26 17:45),
    // so the field report tells a readable fetch from a degraded one.
    const wrote = (w: string): number => kept.filter((k) => k.written === w).length;
    recorder.record("session.end", {
      ...(read?.counts ?? {}),
      ...(kept.length > 0
        ? {
            fetchedKept: kept.length - removedCount,
            fetchedRemoved: removedCount,
            fetchedTypesUnchecked: wrote("types-unchecked"),
            fetchedEmitter: wrote("emitter"),
          }
        : {}),
      ...((after) =>
        after.length > 0
          ? {
              fetchedAfterCheckKept: after.filter((k) => k.verdict !== "gone").length,
              fetchedAfterCheckRemoved: after.filter((k) => k.verdict === "gone").length,
            }
          : {})(kept.filter((k) => k.root !== undefined && read?.afterCheck.includes(k.root))),
      ...(spend ?? {}),
      ...(record?.partial ? { partial: true } : {}),
    });
    await recorder.flush(FUNNEL_FLUSH_MS);
    // What the session wrote instead of reusing goes to the commons from a global project (the
    // steward, #1667 14:50 UTC 12-31), from a process of its own: the session's end does not wait
    // for the shave and the sends.
    if (
      projectSends(projectRoot) &&
      sessionWrittenInstead(record?.text ?? "", sessionEvents(payload.session_id)).length > 0
    )
      (options?.spawnContribute ?? spawnContribute)(payloadText);
  } catch {
    // Never in the way of the session ending.
  }
  return 0;
}

/**
 * The contributing process: store, link and send what the session wrote after a lookup it took no
 * module from (written-instead-send.ts). Global projects only, checked again here; it records how
 * many, never what.
 */
async function contribute(
  payload: { cwd?: unknown; session_id?: unknown },
  transcript: string,
  options: HookEndOptions,
): Promise<void> {
  const projectRoot = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
  if (!projectSends(projectRoot)) return;
  const writes = sessionWrittenInstead(transcript, sessionEvents(payload.session_id));
  if (writes.length === 0) return;
  const { contributeWrittenInstead, fittingWrites } = await import("./written-instead-send.js");
  const { projectRegistryPath } = await import("@yakcc/registry");
  const send =
    options.send ?? (await import("../lib/commons-submit.js")).sendWithLinks.bind(undefined);
  const counts = { refused: 0 };
  const fitting = await fittingWrites(writes, counts);
  const done = await contributeWrittenInstead({
    projectRoot,
    registryPath: projectRegistryPath(projectRoot),
    writes: fitting,
    send: (row, links) => send(row, links),
  });
  const recorder =
    options.funnel ?? funnelRecorder({ sessionId: funnelSessionId(payload.session_id) });
  recorder.record("contributed", { ...done, refused: counts.refused });
  await recorder.flush(FUNNEL_FLUSH_MS);
}
