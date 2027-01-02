import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { FunnelRecorder, PROMPT_CONTEXT_MARKER, readSessionEvents } from "@yakcc/hooks-base";
import { afterAll, describe, expect, it } from "vitest";
/**
 * `yakcc hook-prompt` (#1705, DEC-CLI-HOOK-PROMPT-001): the UserPromptSubmit hook prints the
 * module candidates for a request as additionalContext, starts the cache build when there is no
 * cache, and never fails a request.
 */
import pkg from "../../package.json" with { type: "json" };
import { CollectingLogger } from "../index.js";
import { PROMPT_INDEX_BUILDING, hookPrompt, promptCacheFile } from "./hook-prompt.js";
import { hooksClaudeCodeInstall } from "./hooks-install.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-hook-prompt-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
// The session events the hook records (#2957) go here, not under the home directory.
process.env.YAKCC_SESSIONS_DIR = join(dir, "sessions");

const PROMPT = "Write a function that returns the md5 hex digest of a string";
const stdin = (o: unknown) => Readable.from([Buffer.from(JSON.stringify(o))]);
const funnelDir = mkdtempSync(join(tmpdir(), "hook-prompt-funnel-"));
const funnel = new FunnelRecorder({ sessionId: "p1", dir: funnelDir, env: { YAKCC_LOCAL: "1" } });

async function run(
  payload: unknown,
  search: (need: string, k: number) => Promise<{ id: string; module: string }[] | null>,
  capMs?: number,
  heldOut = false,
) {
  const out: string[] = [];
  const builds: string[] = [];
  const code = await hookPrompt([], new CollectingLogger(), {
    stdin: stdin(payload),
    registryPath: "/nonexistent/registry.sqlite",
    writeOut: (t) => out.push(t),
    startBuild: (p) => builds.push(p),
    search,
    funnel,
    heldOut,
    ...(capMs !== undefined ? { capMs } : {}),
  });
  return { code, out, builds };
}

describe("yakcc hook-prompt (#1705)", () => {
  it("prints the candidates as UserPromptSubmit additionalContext", async () => {
    const asked: [string, number][] = [];
    const r = await run({ prompt: PROMPT, session_id: "s" }, async (need, k) => {
      asked.push([need, k]);
      return [{ id: "uuid/md5.js#md5", module: "uuid › md5(bytes)" }];
    });
    expect(r.code).toBe(0);
    expect(asked).toEqual([[PROMPT, 3]]);
    const o = JSON.parse(r.out.join(""));
    expect(o.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(o.hookSpecificOutput.additionalContext).toContain(
      '1. uuid › md5(bytes)\nfetch: yakcc_get_module({ id: "uuid/md5.js#md5"',
    );
    expect(r.builds).toEqual([]);
  });

  it("records the cards in the session's events, and a request with nothing near as shown none (#2957)", async () => {
    const card = [{ id: "uuid/md5.js#md5", module: "uuid › md5(bytes)" }];
    await run({ prompt: PROMPT, session_id: "ev1" }, async () => card);
    await run({ prompt: "build me a cli chess game please", session_id: "ev1" }, async () => []);
    // A short reply is not a new request: nothing recorded.
    await run({ prompt: "yes, go on", session_id: "ev1" }, async () => []);
    const events = readSessionEvents("ev1", join(dir, "sessions"));
    expect(events?.map((e) => (e.e === "cards" ? [e.ids, e.shown] : e.e))).toEqual([
      [["uuid/md5.js#md5"], undefined],
      [[], false],
    ]);
  });

  it("records how many cards were shown, and not the request (#2029)", async () => {
    await run({ prompt: PROMPT, session_id: "s" }, async () => [
      { id: "uuid/md5.js#md5", module: "uuid › md5(bytes)" },
      { id: "md5@2.3.0/md5.js#md5", module: "md5 › md5(message)" },
    ]);
    const text = readFileSync(join(funnelDir, "funnel", "p1.jsonl"), "utf8");
    const last = JSON.parse(text.trim().split("\n").at(-1) ?? "{}").events[0];
    expect(last).toMatchObject({ kind: "prompt.cards", shown: 2 });
    expect(text).not.toContain("md5 hex digest");
  });

  it("with no cache, says in one line that the index is being built, shows nothing ranked, and starts the build (#1667 12-28 13:40)", async () => {
    const r = await run({ prompt: PROMPT }, async () => null);
    expect(r.code).toBe(0);
    expect(r.builds).toEqual(["/nonexistent/registry.sqlite"]);
    const o = JSON.parse(r.out.join(""));
    expect(o.hookSpecificOutput.additionalContext).toBe(PROMPT_INDEX_BUILDING);
    // Not a card: the edit hook holds no write for it.
    expect(o.hookSpecificOutput.additionalContext).not.toContain(PROMPT_CONTEXT_MARKER);
    expect(o.hookSpecificOutput.additionalContext).not.toContain("yakcc_get_module(");
  });

  it("prints nothing for a short reply, a bad payload, a failing or a slow search", async () => {
    const hit = async () => [{ id: "a#b", module: "a › b" }];
    expect((await run({ prompt: "yes go ahead" }, hit)).out).toEqual([]);
    expect((await run({ nope: 1 }, hit)).out).toEqual([]);
    const failing = await run({ prompt: PROMPT }, async () => {
      throw new Error("boom");
    });
    expect(failing).toEqual({ code: 0, out: [], builds: [] });
    const slow = await run(
      { prompt: PROMPT },
      () => new Promise((r) => setTimeout(() => r([{ id: "a#b", module: "a › b" }]), 200)),
      20,
    );
    expect(slow.out).toEqual([]);
  });

  it("caches next to the registry", () => {
    expect(promptCacheFile("/p/.yakcc/registry.sqlite")).toBe("/p/.yakcc/module-index.cache.json");
  });

  it("is installed as a UserPromptSubmit hook beside PreToolUse, and uninstalled with it", async () => {
    const target = join(dir, "proj");
    expect(await hooksClaudeCodeInstall(["--target", target], new CollectingLogger())).toBe(0);
    const settings = JSON.parse(readFileSync(join(target, ".claude", "settings.json"), "utf8"));
    expect(settings.hooks.UserPromptSubmit).toEqual([
      {
        hooks: [
          {
            type: "command",
            command: `node .yakcc/hook.mjs hook-prompt || npx -y --prefer-offline @yakcc/cli@${pkg.version} hook-prompt`,
            _yakcc: "yakcc-hook-v1",
          },
        ],
      },
    ]);
    expect(settings.hooks.PreToolUse[0].matcher).toBe("Edit|Write|MultiEdit");
    expect(
      await hooksClaudeCodeInstall(["--target", target, "--uninstall"], new CollectingLogger()),
    ).toBe(0);
    const after = JSON.parse(readFileSync(join(target, ".claude", "settings.json"), "utf8"));
    expect(after.hooks).toBeUndefined();
  });

  it("shows a held-out session no card and starts no build (#2457)", async () => {
    let searched = 0;
    const r = await run(
      { prompt: PROMPT, session_id: "s" },
      async () => {
        searched++;
        return [{ id: "m1", module: "pkg@1.0.0/index.js#f" }];
      },
      undefined,
      true,
    );
    expect(r.code).toBe(0);
    expect(r.out).toEqual([]);
    expect(r.builds).toEqual([]);
    expect(searched).toBe(0);
  });
});
