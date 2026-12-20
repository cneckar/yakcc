// SPDX-License-Identifier: Apache-2.0
/**
 * The hook's result reaches the agent (#1654): the foreground advises the model as PreToolUse
 * additionalContext within the cap, hands the substrate to a background process, and keeps the
 * session's state across processes.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { PROMPT_CONTEXT_MARKER } from "@yakcc/hooks-base";
import { openRegistry } from "@yakcc/registry";
import { seedRegistry } from "@yakcc/seeds";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectingLogger } from "../index.js";
import { hookIntercept } from "./hook-intercept.js";

let dir: string;
let registryPath: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-hook-advice-"));
  registryPath = join(dir, "registry.sqlite");
  const reg = await openRegistry(registryPath, { embeddings: createOfflineEmbeddingProvider() });
  await seedRegistry(reg);
  await reg.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A function of `lines` statements: over 15, it is looked up; 15 or fewer, it is written. */
const fn = (name: string, lines: number): string =>
  [
    `export function ${name}(input: string): number[] {`,
    ...Array.from({ length: lines }, (_, i) => `  const step${i} = input.length + ${i};`),
    "  return [];",
    "}",
  ].join("\n");

async function run(
  code: string,
  opts: {
    session: string;
    transcript?: string;
    timeout?: boolean;
    background?: boolean;
    substrate?: Parameters<typeof hookIntercept>[2] extends infer O
      ? O extends { executeSubstrateFn?: infer F }
        ? F
        : never
      : never;
  },
) {
  const out: string[] = [];
  const spawned: string[] = [];
  let transcriptPath: string | undefined;
  if (opts.transcript !== undefined) {
    transcriptPath = join(dir, `${opts.session}.jsonl`);
    writeFileSync(transcriptPath, opts.transcript);
  }
  const payload = JSON.stringify({
    session_id: opts.session,
    tool_name: "Write",
    tool_input: { file_path: "/p/x.ts", content: code },
    ...(transcriptPath !== undefined ? { transcript_path: transcriptPath } : {}),
  });
  const code_ = await hookIntercept(
    opts.background ? ["--background"] : [],
    new CollectingLogger(),
    {
      stdin: Readable.from([Buffer.from(payload)]),
      registryPath,
      telemetryDir: join(dir, "telemetry"),
      sessionsDir: join(dir, "sessions"),
      writeOut: (t) => out.push(t),
      spawnBackground: (p) => spawned.push(p),
      ...(opts.timeout ? { schedulerFn: async () => {} } : {}),
      ...(opts.substrate !== undefined
        ? { executeSubstrateFn: opts.substrate, substrate: "inline" as const }
        : {}),
    },
  );
  const session = JSON.parse(readFileSync(join(dir, "sessions", `${opts.session}.json`), "utf-8"));
  return { code: code_, out, spawned, payload, session };
}

const context = (out: string[]): string | undefined =>
  out.length === 0 ? undefined : JSON.parse(out[0] as string).hookSpecificOutput.additionalContext;

describe("the hook's advice reaches the model (#1654)", () => {
  it("hands the registry's candidates over for a PICK or NONE, and backgrounds the substrate", async () => {
    const r = await run(fn("parseCommaSeparatedIntegers", 20), { session: "a" });
    expect(r.code).toBe(0);
    expect(r.out).toHaveLength(1);
    const parsed = JSON.parse(r.out[0] as string);
    // No permission decision: the edit goes through the normal permission flow.
    expect(parsed.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(parsed.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    const text = context(r.out);
    expect(text).toMatch(/parseCommaSeparatedIntegers\(input: string\): number\[\]/);
    expect(text).toMatch(/1\. atom [0-9a-f]{8} /);
    expect(text).toMatch(/Answer PICK <n> or NONE/);
    expect(r.spawned).toEqual([r.payload]);
    expect(r.session.advisories).toBe(1);
  });

  it("says nothing about code of 15 lines or fewer", async () => {
    const r = await run(fn("parseCommaSeparatedIntegers", 8), { session: "b" });
    expect(r.out).toEqual([]);
    expect(r.spawned).toHaveLength(1);
  });

  it("advises to search once per session when nothing matched and nothing was searched", async () => {
    const first = await run(fn("zqxvBespokeWidgetFrobnicator", 50), {
      session: "c",
      transcript: "",
    });
    expect(context(first.out)).toMatch(/without having searched/);
    expect(first.session.advisedUnsearched).toBe(true);
    const second = await run(fn("zqxvBespokeWidgetFrobnicator", 50), {
      session: "c",
      transcript: "",
    });
    expect(second.out).toEqual([]);
  });

  it("does not advise to search when the transcript shows a search", async () => {
    const r = await run(fn("zqxvBespokeWidgetFrobnicator", 20), {
      session: "d",
      transcript: '{"type":"tool_use","name":"mcp__yakcc__yakcc_find_modules","input":{}}\n',
    });
    expect(r.out).toEqual([]);
  });

  it("says nothing when the cap is reached first", async () => {
    const r = await run(fn("parseCommaSeparatedIntegers", 20), { session: "e", timeout: true });
    expect(r.out).toEqual([]);
  });

  it("the background half runs the substrate with the code's description as the intent", async () => {
    const intents: string[] = [];
    const r = await run(fn("parseCommaSeparatedIntegers", 20), {
      session: "f",
      background: true,
      substrate: async (_reg, ctx) => {
        intents.push(ctx.intent);
        return { kind: "passthrough", substituted: false };
      },
    });
    expect(r.out).toEqual([]);
    expect(intents).toEqual([
      "parse comma separated integers from input parseCommaSeparatedIntegers(input: string): number[]",
    ]);
  });
});

describe("the reuse gate (#1822, DEC-HOOK-REUSE-GATE-001)", () => {
  const shown = `${JSON.stringify({ type: "attachment", content: `${PROMPT_CONTEXT_MARKER}; …` })}\n`;
  async function write(session: string, transcript: string) {
    const transcriptPath = join(dir, `${session}.jsonl`);
    writeFileSync(transcriptPath, transcript);
    const out: string[] = [];
    const spawned: string[] = [];
    const code = await hookIntercept([], new CollectingLogger(), {
      stdin: Readable.from([
        Buffer.from(
          JSON.stringify({
            session_id: session,
            tool_name: "Write",
            tool_input: { file_path: "/p/solution.ts", content: fn("solve", 20) },
            transcript_path: transcriptPath,
          }),
        ),
      ]),
      registryPath,
      telemetryDir: join(dir, "telemetry"),
      sessionsDir: join(dir, "sessions"),
      writeOut: (t) => out.push(t),
      spawnBackground: (p) => spawned.push(p),
    });
    return { code, out, spawned };
  }

  it("denies a code write after shown candidates, with how to proceed, and exits 0", async () => {
    const r = await write("g1", shown);
    expect(r.code).toBe(0);
    expect(r.out).toHaveLength(1);
    const o = JSON.parse(r.out[0] as string).hookSpecificOutput;
    expect(o.hookEventName).toBe("PreToolUse");
    expect(o.permissionDecision).toBe("deny");
    expect(o.permissionDecisionReason).toContain("yakcc_get_module");
    expect(r.spawned).toEqual([]);
  });

  it("lets the write through once a module was fetched", async () => {
    const fetched = `${JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "mcp__yakcc__yakcc_get_module", input: {} }] },
    })}\n`;
    const r = await write("g2", shown + fetched);
    expect(r.out.some((t) => t.includes('"deny"'))).toBe(false);
    expect(r.spawned).toHaveLength(1);
  });
});
