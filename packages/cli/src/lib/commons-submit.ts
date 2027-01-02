// SPDX-License-Identifier: Apache-2.0
//
// commons-submit.ts — CLI-side composition helper for the WI-794 commons-push
// (DEC-COMMONS-SUBMIT-AT-STOREBLOCK-001 / DEC-COMMONS-ALWAYS-ON-001).
//
// Combines `@yakcc/federation`'s `createCommonsSubmitter` with the registry's
// `markBlockSubmitted` queue helper and the project's network mode
// (DEC-CLI-NETWORK-MODES-001). Returns a `commonsSubmit` callback suitable for
// `RegistryOptions.commonsSubmit`, plus a `bind(registry)` setter to wire the
// registry handle for the success-callback after openRegistry resolves.

import { dirname } from "node:path";
import { type BlockMerkleRoot, findProjectRc, modeSends, networkMode } from "@yakcc/contracts";
import {
  createCommonsSubmitter,
  pushDuc,
  pushRoots,
  serializeWireBlockTriplet,
} from "@yakcc/federation";
import type { BlockTripletRow, Registry, RegistryOptions, WrittenInsteadOf } from "@yakcc/registry";
import { pendingSends, settleCommonsSends } from "./commons-pending.js";
import { selfCommand } from "./self-command.js";
import { noticeShown, recordNotice } from "./yakccrc.js";

/** Default commons URL when YAKCC_COMMONS_URL is not set. */
export const DEFAULT_COMMONS_URL = "https://registry.yakcc.com";

/**
 * Where the MCP server's requests and the telemetry go by default, as init's notice names them
 * (#2960 row 7). Kept here, not imported: importing either package into this module changed how
 * the CLI's bundle resolves hooks-base's own version (the ship gate's funnel-events). The test
 * holds each equal to its package's constant.
 */
export const NOTICE_REGISTRY_URL = "https://registry.yakcc.com";
export const NOTICE_TELEMETRY_ENDPOINT = "https://metrics.yakcc.com/v1/telemetry/ingest";

/** What a store outside an `init`ed project prints, once, instead of sending. */
export const NOT_SENT_LINE =
  "yakcc: nothing was sent to the commons: no one ran `yakcc init` here. `yakcc init` is how to share.";

/** The commons this process sends to and mirrors from. */
export const commonsUrl = (): string => process.env.YAKCC_COMMONS_URL ?? DEFAULT_COMMONS_URL;

/**
 * When a push of graphs to the commons stops starting batches (epoch ms), from
 * `YAKCC_COMMONS_PUSH_MINUTES` counted from now; undefined (no budget) when it is unset or not a
 * number. `0` sends no graph now: they all stay queued, for a later `commons flush`.
 */
export function pushDeadline(start = Date.now()): number | undefined {
  const raw = process.env.YAKCC_COMMONS_PUSH_MINUTES;
  const minutes = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isFinite(minutes) && minutes >= 0 ? start + minutes * 60_000 : undefined;
}

/**
 * What a `global` project sends, where, and how to stop it (DEC-CLI-NETWORK-MODES-001). `init`
 * prints it once; a command that is about to send from a project that never saw it prints it too.
 */
export function globalModeNotice(
  url: string = commonsUrl(),
  opts: { telemetryOff?: boolean; self?: string } = {},
): string[] {
  const self = opts.self ?? selfCommand();
  const atoms = [
    "This project is in global mode. yakcc will send:",
    "  - each atom you store with shave, emit-atom, seed or bootstrap (its contract, implementation",
    `    and tests) to ${url}, dedicated to the public domain (LICENSE-ATOMS);`,
    "  - a function your agent writes when no existing atom fits, and that passes the examples it searched with,",
    "    is sent to the public commons at the end of the session, with the atoms it was written instead of;",
    `    nothing else the session writes or edits is sent; \`${self} init --local\` sends nothing;`,
  ];
  const end = `To send nothing: ${self} init --local. To also fetch nothing: YAKCC_AIRGAP=1.`;
  // What leaves the machine, stated from the code (#2960 row 7; the table is on that issue and in
  // DEC-CLI-NETWORK-MODES-001). The default MCP tools search and run the module library here: a
  // lookup's need and examples are never sent. Only the tools YAKCC_MCP_TOOLS adds send text.
  const registry = process.env.YAKCC_REGISTRY_URL || NOTICE_REGISTRY_URL;
  const lookups = [
    "A lookup's need and examples stay on this machine: the module library is searched and run here.",
    `YAKCC_MCP_TOOLS=all adds tools that send: yakcc_resolve its query text when no module here matches, yakcc_submit_atom an atom's source, to ${registry}.`,
  ];
  // With telemetry off, the notice does not say it will be sent (#2346: it did, after saying the
  // path telemetry would be written to), and no session is held out (the holdout, #2463).
  if (opts.telemetryOff === true)
    return [
      ...atoms,
      "  - no telemetry (YAKCC_TELEMETRY_DISABLED=1), so no session is held out.",
      ...lookups,
      end,
    ];
  const telemetry = process.env.YAKCC_TELEMETRY_ENDPOINT || NOTICE_TELEMETRY_ENDPOINT;
  return [
    ...atoms,
    `  - telemetry, from the hooks and the MCP server, to ${telemetry}: counts and decisions, the public`,
    "    ids of modules looked up, fetched and kept, Claude Code's session id, the client, model, platform",
    "    and versions, and a salted hash of the project folder; never a need, an example, a prompt, code or a path.",
    ...lookups,
    "About one session in ten runs without yakcc, to measure what it saves: its tools say yakcc is",
    "not in use that session, and its telemetry says it was held out. Telemetry off",
    "(YAKCC_TELEMETRY_DISABLED=1) or --local: no such sessions.",
    end,
  ];
}

export { settleCommonsSends } from "./commons-pending.js";

/**
 * Caller-supplied policy for whether commons-push should fire.
 *
 * The CLI layer owns these gates because the registry stays mechanism-only.
 */
export interface CommonsBindingPolicy {
  /**
   * Filesystem path passed to openRegistry. When ":memory:", commons-push is
   * disabled: test fixtures never reach the network.
   */
  readonly registryPath: string;
  /** The directory the command works in; its project's mode decides. Defaults to the cwd. */
  readonly projectDir?: string;
  /** Optional override for the commons URL (default: `commonsUrl()`). */
  readonly commonsUrl?: string;
  /** Optional fetch implementation for tests. Defaults to global `fetch`. */
  readonly fetchImpl?: typeof fetch;
  /** Where the notices go. Defaults to stderr. */
  readonly warn?: (line: string) => void;
}

/**
 * Result of `makeCommonsBinding`. Pass `commonsSubmit` into
 * `openRegistry(..., { commonsSubmit })`, then call `bind(registry)` with the
 * resolved handle so the success callback can record `markBlockSubmitted`.
 */
export interface CommonsBinding {
  /** Pass to `RegistryOptions.commonsSubmit` (or omit if undefined). */
  readonly commonsSubmit: RegistryOptions["commonsSubmit"];
  /** Wire the registry handle after openRegistry resolves. */
  readonly bind: (registry: Registry) => void;
}

/**
 * Compose a commons-push binding for a CLI command's registry call.
 *
 * A no-op (`commonsSubmit: undefined`) unless the project's mode is `global`
 * (`networkMode`, the one authority) and the registry is a file. Otherwise each novel atom is
 * POSTed to `<commonsUrl>/v1/blocks/submit` and, on 2xx, marked submitted.
 *
 * What the user is told, on stderr:
 * - before the first atom a project ever sends, one line naming the commons (the whole notice if
 *   `init` never showed it), recorded in `.yakccrc.json`;
 * - once per command, that a send failed. The atom stays queued (`submitted_at IS NULL`):
 *   `yakcc commons status` shows the queue and `yakcc commons flush` sends it.
 */
export function makeCommonsBinding(policy: CommonsBindingPolicy): CommonsBinding {
  const projectDir = policy.projectDir ?? process.cwd();
  if (policy.registryPath === ":memory:" || !modeSends(networkMode(projectDir))) {
    return { commonsSubmit: undefined, bind: () => {} };
  }
  // A directory where no one ran `init` never showed the notice that a fresh install is global, so
  // a store there sends nothing (steward 12-24 00:40, item 2): one line says so, once per command.
  // `commons flush` and `commons status` are asked for by name and are not stores.
  // Nothing is queued either, so a later `commons flush` there has nothing of it to send.
  if (findProjectRc(projectDir) === undefined) {
    const warn = policy.warn ?? ((line: string) => process.stderr.write(`${line}\n`));
    return { commonsSubmit: undefined, bind: () => warn(NOT_SENT_LINE) };
  }

  const url = policy.commonsUrl ?? commonsUrl();
  const warn = policy.warn ?? ((line: string) => process.stderr.write(`${line}\n`));
  const rcPath = findProjectRc(projectDir);
  const rcDir = rcPath === undefined ? undefined : dirname(rcPath);

  let announced = false;
  const announce = (): void => {
    if (announced) return;
    announced = true;
    if (rcDir === undefined || !noticeShown(rcDir, "global")) {
      for (const line of globalModeNotice(url)) warn(line);
      if (rcDir !== undefined) recordNotice(rcDir, "global");
    }
    if (rcDir === undefined || !noticeShown(rcDir, "firstPush")) {
      warn(`yakcc: sending new atoms to ${url} (turn off: ${selfCommand()} init --local).`);
      if (rcDir !== undefined) recordNotice(rcDir, "firstPush");
    }
  };

  let failed = false;
  let bound: Registry | null = null;
  // Each started send, by root, so its answer can release whoever waits in settleCommonsSends.
  const answered = new Map<string, () => void>();
  const submitter = createCommonsSubmitter({
    url,
    ...(policy.fetchImpl !== undefined ? { fetchImpl: policy.fetchImpl } : {}),
    onSuccess: (rootStr) => {
      // Best-effort mark-submitted. If markBlockSubmitted throws (e.g. the
      // registry was already closed by command cleanup), we swallow: the
      // POST already landed on the server and is idempotent anyway.
      const marked =
        bound?.markBlockSubmitted(rootStr as BlockMerkleRoot, Date.now()).catch(() => {}) ??
        Promise.resolve();
      void marked.then(() => answered.get(rootStr)?.());
    },
    onError: (err, rootStr) => {
      answered.get(rootStr)?.();
      if (failed) return;
      failed = true;
      warn(
        `yakcc: could not send to ${url} (${err.message}). Unsent atoms stay queued: see \`yakcc commons status\`, retry with \`yakcc commons flush\`.`,
      );
    },
  });

  return {
    commonsSubmit: (row: BlockTripletRow) => {
      announce();
      // Queued (0) until the commons confirms it: only queued atoms are ever flushed.
      bound?.markBlockSubmitted(row.blockMerkleRoot, 0).catch(() => {});
      const pending = new Promise<void>((done) => {
        answered.set(row.blockMerkleRoot, done);
      });
      pendingSends.add(pending);
      void pending.then(() => {
        pendingSends.delete(pending);
        answered.delete(row.blockMerkleRoot);
      });
      submitter(row);
    },
    bind: (r: Registry) => {
      bound = r;
      // The answers are recorded in this registry, so it stays open until they are in.
      const close = r.close.bind(r);
      r.close = async () => {
        await settleCommonsSends();
        // Then the graphs and module records this command queued (DEC-COMMONS-FEED-GRAPHS-001).
        try {
          const fetchOpts = policy.fetchImpl !== undefined ? { fetchImpl: policy.fetchImpl } : {};
          const deadline = pushDeadline();
          const pushed = await pushDuc(r, url, {
            ...fetchOpts,
            ...(deadline !== undefined ? { deadline } : {}),
          });
          // Then the catalogs, which name those graphs (DEC-COMMONS-FEED-CATALOGS-001).
          const catalogs = await pushRoots(r, url, fetchOpts);
          if (pushed.queued > 0 || pushed.modules > 0 || catalogs.packages > 0) {
            announce();
            const unsent =
              pushed.failedBatches > 0 || (pushed.notStarted ?? 0) > 0 || catalogs.failed > 0;
            warn(
              `yakcc: sent ${pushed.accepted} graphs, ${pushed.modules} module records and ${catalogs.sent} package catalogs to ${url}${
                pushed.refused.length > 0 ? `; ${pushed.refused.length} refused by its checks` : ""
              }${
                pushed.waiting.length > 0
                  ? `; ${pushed.waiting.length} waiting on contracts it lacks, left queued`
                  : ""
              }${
                unsent
                  ? `; some not sent (${pushed.error ?? catalogs.error ?? "error"}), retry with \`yakcc commons flush\``
                  : ""
              }.`,
            );
          }
        } catch (err) {
          warn(
            `yakcc: could not send graphs to ${url} (${(err as Error).message}). They stay queued: \`yakcc commons flush\`.`,
          );
        }
        return close();
      };
    },
  };
}

/** The result of sending one atom and waiting for the answer. */
export type SendResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** Send one atom to the commons and wait for the answer. Used by `yakcc commons flush`. */
export function sendToCommons(
  row: BlockTripletRow,
  url: string = commonsUrl(),
  fetchImpl?: typeof fetch,
): Promise<SendResult> {
  return new Promise((done) => {
    createCommonsSubmitter({
      url,
      ...(fetchImpl !== undefined ? { fetchImpl } : {}),
      onSuccess: () => done({ ok: true }),
      onError: (err) => done({ ok: false, error: err.message }),
    })(row);
  });
}

/**
 * Send one atom with the written_instead_of links it carries (the steward, #1667 14:50 UTC 12-31):
 * the same `POST /v1/blocks/submit` as any atom, its wire triplet with one more field,
 * `writtenInsteadOf`, which is optional. Every receiver build so far reads only the fields it names
 * (`deserializeWireBlockTriplet`, unchanged on that since 2026-05-01), so an older commons stores the
 * atom and ignores the links. One that refuses the body (a 4xx) is sent the atom again without them,
 * so a stricter receiver still gets the atom (the steward, 15:01). Resolves to whether the commons
 * took the atom.
 */
export async function sendWithLinks(
  row: BlockTripletRow,
  links: readonly WrittenInsteadOf[],
  url: string = commonsUrl(),
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const at = `${url.replace(/\/+$/, "")}/v1/blocks/submit`;
  const post = (body: unknown) =>
    fetchImpl(at, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const wire = serializeWireBlockTriplet(row);
  const res = await post(links.length > 0 ? { ...wire, writtenInsteadOf: links } : wire);
  if (res.ok) return true;
  if (links.length === 0 || res.status < 400 || res.status >= 500) return false;
  return (await post(wire)).ok;
}
