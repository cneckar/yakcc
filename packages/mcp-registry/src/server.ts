// SPDX-License-Identifier: Apache-2.0
/**
 * The yakcc MCP server over stdio, as a function (#1653): the package's binary runs it, and so
 * does `yakcc mcp`, which is how `yakcc init` registers it. `@yakcc/mcp-registry` is not
 * published; `@yakcc/cli` bundles it, so the entry `init` writes starts without it.
 *
 * DEC-MCP-STDIO-TRANSPORT-002, DEC-MCP-STDERR-LOGGING-005 (stdout is the MCP wire),
 * DEC-MCP-ERROR-AS-CONTENT-004 and DEC-MCP-FETCH-ONE-CLIENT-006 apply as in index.ts.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { HOLDOUT_ANSWER, sessionHeldOut } from "@yakcc/contracts";
import {
  FunnelRecorder,
  appendSessionEvent,
  eventsSessionId,
  lookupEvent,
  settleFetches,
} from "@yakcc/hooks-base";
import { eventForCall } from "./funnel-events.js";
import { type HttpClient, createHttpClient } from "./http-client.js";
import { listedTools, servedTools } from "./tool-list.js";
import { TOOLS } from "./tools/index.js";
import { makeLookupTool } from "./tools/lookup.js";
import {
  type ModuleToolDeps,
  defaultModuleDeps,
  makeFindModulesTool,
  preEmitRoots,
} from "./tools/modules.js";

import { MCP_SERVER_VERSION } from "./version.js";

export { MCP_SERVER_VERSION };

export interface StartMcpServerOptions {
  /** The name the server reports. */
  readonly name?: string;
  /** The version the server reports; the package's by default. */
  readonly version?: string;
  /** Whether the session is held out (#2457); from the session id and project by default. */
  readonly heldOut?: boolean;
  /** Where funnel events go (#2029); one made from the environment by default. */
  readonly funnel?: FunnelRecorder;
  /**
   * Module-tool dependencies to add to the defaults, such as the CLI's specializer
   * (DEC-SPECIALIZE-001, #2022 step 3), which this package cannot import.
   */
  readonly moduleDeps?: Partial<ModuleToolDeps>;
  /**
   * Which tools to serve (#2347): "all", a comma list, or the default (the lookup and the fetch).
   * YAKCC_MCP_TOOLS when not given.
   */
  readonly tools?: string;
}

/** The longest a tool call waits for its funnel event to be sent. */
const FUNNEL_CALL_FLUSH_MS = 50;

/** The longest a server ended by a signal waits for its last events to be sent before it exits. */
export const FUNNEL_EXIT_FLUSH_MS = 1_000;

/**
 * What the server does when a signal ends it (#1667, steward 12-25 08:40): settle the fetches,
 * wait up to `capMs` for the events still being sent, then exit. A client ends its server with
 * SIGTERM right after the last answer (Claude Code at a session's end, the ship gate's
 * `mcpSession`), and Node exits on SIGTERM at once: a call's event still in flight after its 50 ms
 * wait was lost. The gate's `funnel-events` step lost its global `fetch` event that way on a loaded
 * runner, once in five there with four busy cores. A flush with nothing in flight returns at once,
 * so the exit is not delayed when there is nothing to send. A second signal does nothing more.
 */
export function exitAfterFlush(
  funnel: { flush(capMs?: number): Promise<void> },
  settle: () => void,
  exit: (code: number) => void,
  capMs: number = FUNNEL_EXIT_FLUSH_MS,
): (signal: NodeJS.Signals) => Promise<void> {
  let ending = false;
  return async (signal) => {
    if (ending) return;
    ending = true;
    settle();
    try {
      await funnel.flush(capMs);
    } catch {
      // Feedback never keeps the server from ending.
    }
    exit(signal === "SIGINT" ? 130 : 143);
  };
}

/**
 * Listen for the signals that end the server, for as long as it runs (#2793 P2). Not `once`:
 * removing the listener gives the signal back its default action, ending the process at once, and
 * a server started by `npx` gets the client's SIGTERM twice, from the process group and again from
 * `npm exec`, which forwards it. The second came while the first was being handled and ended the
 * server before it settled its fetches: no `kept` and no `session.end`, the ledger left behind
 * (the gate's `windsurf-set-up`, two runs in three). `exitAfterFlush` already does nothing more on
 * a second signal.
 */
export function listenForEnd(
  proc: Pick<NodeJS.Process, "on">,
  onSignal: (signal: NodeJS.Signals) => Promise<void>,
): void {
  for (const sig of ["SIGTERM", "SIGINT"] as const) proc.on(sig, (s) => void onSignal(s));
}

/**
 * The session's events (#2957, DEC-HOOK-SESSION-EVENTS-001): each search and fetch is recorded
 * where the reuse gate and contribution read it, keyed by `CLAUDE_CODE_SESSION_ID`, which Claude
 * Code gives every stdio MCP server and which is the hooks' `session_id`. The server cannot tell
 * which agent called it; the gate does not need to.
 */
export function recordSessionEvent(
  name: string,
  args: Record<string, unknown>,
  content: readonly { type: string; text?: string }[] | undefined,
  params?: { _meta?: Record<string, unknown> | undefined },
  env: NodeJS.ProcessEnv = process.env,
): void {
  try {
    const sessionId = eventsSessionId(undefined, env);
    if (sessionId === undefined) return;
    const text = content?.[0]?.type === "text" ? (content[0].text ?? "") : "";
    const meta = params?._meta?.["claudecode/toolUseId"];
    const toolUseId = typeof meta === "string" ? meta : undefined;
    if (name === "yakcc_lookup" || name === "yakcc_find_modules")
      appendSessionEvent(sessionId, lookupEvent(name, args, text, toolUseId));
    else if (name === "yakcc_get_module")
      appendSessionEvent(sessionId, {
        e: "fetch",
        at: Date.now(),
        ...(typeof args.id === "string" ? { id: args.id } : {}),
        ...(typeof args.into === "string" ? { into: args.into } : {}),
      });
  } catch {
    // Recording never fails a tool call.
  }
}

/** The first content block's JSON, when it is JSON. */
/** The roots a search's `check` showed (#2347 (ii)); none for any other answer. */
export function checkIds(payload: unknown): Set<string> {
  const check = (payload as { decision?: unknown; check?: unknown } | undefined)?.check;
  if (
    (payload as { decision?: unknown } | undefined)?.decision !== "check" ||
    !Array.isArray(check)
  )
    return new Set();
  return new Set(
    check
      .map((c) => (c as { id?: unknown }).id)
      .filter((id): id is string => typeof id === "string"),
  );
}

function parsed(content: readonly { type: string; text?: string }[] | undefined): unknown {
  // yakcc_lookup answers in text and carries its search's result, unserialized, for the funnel.
  const carried = (content?.[0] as { funnel?: unknown } | undefined)?.funnel;
  if (carried !== undefined) return carried;
  const t = content?.[0]?.type === "text" ? content[0].text : undefined;
  if (t === undefined) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    const code = /^([a-z_]+):/.exec(t)?.[1];
    return code !== undefined ? { error: code } : undefined;
  }
}

/**
 * One lookup the server makes of itself when it starts, before any client call (#2347). A
 * session's first lookup ran cold: loading the type reader, compiling the first candidates and
 * the sandboxes took about 1.7 s more than a warm one (3.6-5.5 s against 1.9-2.0 s on held-out
 * set 2's registry), so the budget ran out with candidates unrun, and 150 of the default arm's 180
 * none-task lookups answered `unverified` where a warm server answers `none`. Sessions make one
 * lookup, about 6 s after the server starts; this one takes about 3.6 s. Its answer is discarded
 * and it is not a followed call: no funnel event, nothing fetched. YAKCC_MCP_WARM=0 turns it off.
 */
export const WARM_UP_ARGS = {
  need: "add two numbers",
  examples: [
    { args: [1, 2], returns: 3 },
    { args: [2, 2], returns: 4 },
  ],
} as const;

/** Tool calls this server is answering, and when the last one ended (callsQuiet). */
let callsRunning = 0;
let lastCallEnded = 0;

/**
 * Resolves once no tool call has run for `quietMs` on end (at most `maxMs`): the warm-up starts
 * there. Its lookup cannot yield midway, and at connect it shared the event loop with a session's
 * first calls: a fetch at the server's first second took 3.5 s at a 1 s budget (1.0 s from its
 * fifth), and a warm-up started under a session's lookups held the next one to 6.3 s against
 * lookup-large-project's 4.5 s (lane:c, #1667 12-27).
 */
export async function callsQuiet(quietMs = 2_000, maxMs = 60_000): Promise<void> {
  const until = Date.now() + maxMs;
  let quietSince = Math.max(Date.now(), lastCallEnded);
  while (Date.now() < until) {
    if (callsRunning > 0) quietSince = Date.now();
    else quietSince = Math.max(quietSince, lastCallEnded);
    if (callsRunning === 0 && Date.now() - quietSince >= quietMs) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

export function warmUp(
  tools: readonly {
    name: string;
    handler: (args: unknown, http: HttpClient) => Promise<unknown>;
  }[],
  http: HttpClient,
  env: Record<string, string | undefined> = process.env,
  // Then every root emitted once (#2347): the gate's first-lookup-runs-all failed on CI with 11
  // candidates unrun after the warm-up, each lookup emitting every candidate again.
  after: () => Promise<unknown> = () => preEmitRoots(undefined, http),
  // First a quiet moment with no call: a session's calls are not held behind the warm-up.
  quiet: () => Promise<void> = () => callsQuiet(),
): Promise<void> | undefined {
  if (env.YAKCC_MCP_WARM === "0") return undefined;
  const lookup = tools.find((t) => t.name === "yakcc_lookup");
  if (lookup === undefined) return undefined;
  return quiet()
    .then(() => lookup.handler({ ...WARM_UP_ARGS }, http))
    .then(
      () => undefined,
      () => undefined,
    )
    .then(after)
    .then(
      () => undefined,
      () => undefined,
    );
}

/** Serve the yakcc tools over stdio until the client closes the stream. */
export async function startMcpServer(options: StartMcpServerOptions = {}): Promise<void> {
  // exactOptionalPropertyTypes: omit baseUrl when the variable is unset, so the client falls
  // back to DEFAULT_REGISTRY_URL (DEC-MCP-FETCH-ONE-CLIENT-006).
  const httpOpts: { baseUrl?: string; timeoutMs: number } = { timeoutMs: 30_000 };
  const envUrl = process.env.YAKCC_REGISTRY_URL;
  if (envUrl !== undefined) httpOpts.baseUrl = envUrl;
  const http = createHttpClient(httpOpts);

  const server = new Server(
    { name: options.name ?? "@yakcc/mcp-registry", version: options.version ?? MCP_SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  // Field feedback (DEC-FIELD-FEEDBACK-001, #2029): every followed tool call is one event,
  // recorded on this machine and sent only as the network mode allows. Never in the way of a
  // call: the recorder catches its own errors.
  const funnel =
    options.funnel ?? new FunnelRecorder({ version: options.version ?? MCP_SERVER_VERSION });
  // The roots the session's last search showed in a `check` (#2347 (ii)).
  let checkShownIds = new Set<string>();
  server.oninitialized = () => {
    const client = server.getClientVersion();
    if (client?.name)
      funnel.setContext({
        client: {
          name: client.name.slice(0, 200),
          ...(client.version ? { version: client.version.slice(0, 200) } : {}),
        },
      });
    funnel.record("session.start");
    void funnel.flush();
  };
  const follow = async (
    name: string,
    args: Record<string, unknown>,
    started: number,
    result: { content: { type: string; text?: string }[]; isError?: boolean },
  ) => {
    try {
      const payload = parsed(result.content);
      for (const e of eventForCall(
        name,
        args,
        payload,
        Date.now() - started,
        result.isError === true,
      )) {
        // A fetch of a root the last `check` showed is marked (#2347 (ii), the steward 00:45 UTC
        // 12-28), so the field can count how often a `check` ends in a kept module.
        if (e.kind === "search") checkShownIds = checkIds(payload);
        const fields =
          e.kind === "fetch" &&
          typeof e.fields.root === "string" &&
          checkShownIds.has(e.fields.root)
            ? { ...e.fields, afterCheck: true }
            : e.fields;
        funnel.record(e.kind, fields);
      }
      // A short wait (#2347): step 0 measured a lookup at 127 ms in the tool and 351 ms at the
      // client, the difference this wait, then a quarter second, where the endpoint does not
      // answer. Not waiting at all lost the events of a client that ends the server right after
      // its last call (the ship gate's funnel-events step, and Claude Code at a session's end), so
      // the answer waits up to FUNNEL_CALL_FLUSH_MS: enough for an endpoint that answers, and what
      // is still in flight is flushed when the client closes.
      await funnel.flush(FUNNEL_CALL_FLUSH_MS);
    } catch {
      // Feedback never fails a tool call.
    }
  };

  // The module search with the caller's added dependencies; every other tool as registered.
  const all =
    options.moduleDeps === undefined
      ? TOOLS
      : TOOLS.map((t) =>
          t.name === "yakcc_find_modules"
            ? makeFindModulesTool({ ...defaultModuleDeps, ...options.moduleDeps })
            : t.name === "yakcc_lookup"
              ? makeLookupTool({ ...defaultModuleDeps, ...options.moduleDeps })
              : t,
        );
  const tools = servedTools(all, options.tools ?? process.env.YAKCC_MCP_TOOLS);

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listedTools(tools) }));

  // A held-out session (#2457, about one in ten): every tool answers that yakcc is not in use, and
  // nothing is searched or fetched. The tools are still listed, so the session's setup is the same.
  let heldOut = false;
  try {
    heldOut = options.heldOut ?? sessionHeldOut(undefined);
  } catch {
    heldOut = false;
  }

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (heldOut) return { content: [{ type: "text", text: HOLDOUT_ANSWER }] };
    const tool = tools.find((t) => t.name === req.params.name);
    if (!tool) {
      return {
        content: [{ type: "text", text: `unknown tool: ${req.params.name}` }],
        isError: true,
      };
    }
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    const started = Date.now();
    callsRunning++;
    try {
      const content = await tool.handler(args, http);
      recordSessionEvent(tool.name, args, content as { type: string; text?: string }[], req.params);
      await follow(tool.name, args, started, {
        content: content as { type: string; text?: string }[],
      });
      return { content };
    } catch (err) {
      // Tool handlers map errors to content (DEC-MCP-ERROR-AS-CONTENT-004); this is the
      // fail-safe for a bug in one.
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[mcp-registry] tool ${req.params.name} threw: ${msg}\n`);
      const failed = {
        content: [{ type: "text", text: `internal_error: ${msg}` }],
        isError: true,
      };
      await follow(tool.name, args, started, failed);
      return failed;
    } finally {
      callsRunning--;
      lastCallEnded = Date.now();
    }
  });

  const transport = new StdioServerTransport();
  // What became of each module fetched into a file (#2031), for a client with no SessionEnd hook;
  // whichever of the two comes first settles an entry, once.
  const settle = () => {
    try {
      // Recorded and written before the ledger loses the entries (#2763's `kept: none`, 12-28):
      // a server stopped between the two would otherwise leave neither the entries nor events.
      settleFetches(process.cwd(), {
        emit: (kept) => {
          for (const k of kept) funnel.record("kept", { ...k });
          void funnel.flush(0);
        },
      });
    } catch {
      // Feedback never fails the server.
    }
  };
  server.onclose = () => {
    settle();
    void funnel.flush();
  };
  const onSignal = exitAfterFlush(funnel, settle, (code) => process.exit(code));
  listenForEnd(process, onSignal);
  await server.connect(transport);
  process.stderr.write("[mcp-registry] ready\n");
  // A held-out session searches nothing, so it warms nothing.
  if (!heldOut) void warmUp(tools, http);
}
