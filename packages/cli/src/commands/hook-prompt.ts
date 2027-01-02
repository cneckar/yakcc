// SPDX-License-Identifier: Apache-2.0
//
// hook-prompt.ts — `yakcc hook-prompt`: the UserPromptSubmit hook (#1705).
//
// @decision DEC-CLI-HOOK-PROMPT-001
// @title Every request is searched by the system; matching modules go to the model as context
// @status accepted (#1705)
// @rationale
//   DEC-HOOK-PROMPT-CONTEXT-001: a model left to judge when to search writes standard-defined code
//   itself. Claude Code runs this command on each request (UserPromptSubmit) with the prompt
//   on stdin. It searches the project registry's module catalog with the find tool
//   (DEC-MCP-PROMPT-SEARCH-001), and prints the top candidates as additionalContext. The model
//   then picks one (yakcc_get_module) or writes the code. When the catalog's index is not cached
//   yet, it prints nothing and builds the cache in a detached process (`--build`), so no request
//   waits on that. Like hook-intercept, it never fails a request: any error prints
//   nothing and exits 0. A search slower than the cap is dropped, also printing nothing.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { sessionHeldOut } from "@yakcc/contracts";
import {
  type FunnelRecorder,
  appendSessionEvent,
  contextForPrompt,
  eventsSessionId,
  funnelRecorder,
  funnelSessionId,
  isPersonsPrompt,
  shownIds,
} from "@yakcc/hooks-base";
import { projectRegistryPath } from "@yakcc/registry";
import type { Logger } from "../index.js";

/** The longest a request waits on the search. */
/** The prompt hook's one line while the project's module index is being built. */
export const PROMPT_INDEX_BUILDING =
  "yakcc's module index for this project is being built, so no modules are shown for this request; a yakcc_lookup asked before it is ready says so and when to ask again.";

export const PROMPT_HOOK_CAP_MS = 5000;

/** Where the module index of the registry at `registryPath` is cached. */
export const promptCacheFile = (registryPath: string): string =>
  join(dirname(registryPath), "module-index.cache.json");

export interface HookPromptOptions {
  /** Whether the session is held out (#2457); from its id and project by default. */
  readonly heldOut?: boolean;
  readonly stdin?: NodeJS.ReadableStream;
  readonly registryPath?: string;
  readonly writeOut?: (text: string) => void;
  /** Start the cache build in the background (default: a detached `yakcc hook-prompt --build`). */
  readonly startBuild?: (registryPath: string) => void;
  /** The search; default searchForPrompt over the cached index. Null: no usable cache. */
  readonly search?: (
    need: string,
    k: number,
  ) => Promise<readonly { id: string; module: string }[] | null>;
  readonly capMs?: number;
  /** Where funnel events go (#2029); the process's recorder by default. */
  readonly funnel?: FunnelRecorder;
}

/** The longest a hook waits to send its funnel events, as the edit hook's exit flush. */
export const FUNNEL_FLUSH_MS = 200;

function startDetachedBuild(registryPath: string): void {
  const entry = process.argv[1];
  if (entry === undefined) return;
  const child = spawn(process.execPath, [entry, "hook-prompt", "--build"], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, YAKCC_REGISTRY_PATH: registryPath },
  });
  child.on("error", () => {});
  child.unref();
}

export async function hookPrompt(
  argv: readonly string[],
  logger: Logger,
  options?: HookPromptOptions,
): Promise<number> {
  const registryPath = options?.registryPath ?? projectRegistryPath();
  const cacheFile = promptCacheFile(registryPath);
  if (argv.includes("--build")) {
    // The background build (or by hand: `yakcc hook-prompt --build`).
    if (!existsSync(registryPath)) {
      logger.error(`error: no registry at ${registryPath}`);
      return 1;
    }
    const { buildPromptIndex } = await import("@yakcc/mcp-registry/prompt-search");
    const n = await buildPromptIndex({ registryPath, cacheFile });
    logger.log(`indexed ${n} modules for the prompt hook at ${cacheFile}`);
    return 0;
  }
  const writeOut = options?.writeOut ?? ((t: string) => process.stdout.write(t));
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of options?.stdin ?? process.stdin)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}") as {
      prompt?: unknown;
      session_id?: unknown;
    };
    if (typeof payload.prompt !== "string") return 0;
    // A turn Claude Code started on its own (a subagent's report, another session's message) is
    // not a new request: no cards, so no new reuse gate (#1667, steward 06:20 UTC 01-02).
    if (!isPersonsPrompt(payload.prompt)) return 0;
    // A held-out session (#2457) is shown no card and starts no build.
    if (options?.heldOut ?? sessionHeldOut(payload.session_id)) return 0;
    if (options?.search === undefined && !existsSync(registryPath)) return 0;
    let missing = false;
    // Searched, and nothing near enough to show (the card floor).
    let nothingNear = false;
    const search =
      options?.search ??
      (async (need: string, k: number) => {
        const { searchForPrompt } = await import("@yakcc/mcp-registry/prompt-search");
        return searchForPrompt(need, k, { registryPath, cacheFile });
      });
    const context = await Promise.race([
      contextForPrompt({
        prompt: payload.prompt,
        search: async (need, k) => {
          const hits = await search(need, k);
          if (hits === null) missing = true;
          else if (hits.length === 0) nothingNear = true;
          return hits ?? [];
        },
      }),
      new Promise<undefined>((r) =>
        setTimeout(() => r(undefined), options?.capMs ?? PROMPT_HOOK_CAP_MS).unref(),
      ),
    ]);
    if (missing) (options?.startBuild ?? startDetachedBuild)(registryPath);
    // No index to search yet (a fresh clone, or the index deleted): one line saying so, nothing
    // ranked (the steward, #1667 12-28 13:40). It does not carry PROMPT_CONTEXT_MARKER, so the
    // edit hook holds no write for it.
    if (missing && context === undefined) {
      writeOut(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "UserPromptSubmit",
            additionalContext: PROMPT_INDEX_BUILDING,
          },
        }),
      );
      return 0;
    }
    // A request the library has nothing near (#2957): it starts no gate, and ends the one an
    // earlier request's cards started, so those cards hold none of its writes.
    if (context === undefined && nothingNear) {
      const eventsId = eventsSessionId(payload.session_id);
      if (eventsId !== undefined)
        appendSessionEvent(eventsId, { e: "cards", at: Date.now(), ids: [], shown: false });
    }
    if (context !== undefined) {
      writeOut(
        JSON.stringify({
          hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context },
        }),
      );
      // The cards start the request's reuse gate (#2957, DEC-HOOK-SESSION-EVENTS-001): recorded
      // where the edit hook reads them, whichever agent later writes.
      const eventsId = eventsSessionId(payload.session_id);
      if (eventsId !== undefined)
        appendSessionEvent(eventsId, { e: "cards", at: Date.now(), ids: shownIds(context) });
      // Field feedback (#2029): how many cards this request was shown, never its words.
      const recorder =
        options?.funnel ?? funnelRecorder({ sessionId: funnelSessionId(payload.session_id) });
      recorder.record("prompt.cards", {
        shown: context.split("\nfetch: yakcc_get_module(").length - 1,
      });
      await recorder.flush(FUNNEL_FLUSH_MS);
    }
  } catch {
    // Never fail a request (DEC-CLI-HOOK-INTERCEPT-FAIL-SILENT-001 applies here too).
  }
  return 0;
}
