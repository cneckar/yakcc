// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-FEDERATION-001: federation command — thin CLI wrapper around
// @yakcc/federation public surface (mirrorRegistry, serveRegistry, pullBlock,
// createHttpTransport) and @yakcc/registry (openRegistry).
// Status: implemented (WI-020 Slice G)
// Rationale: Follows the established (argv, logger) → Promise<number> contract from
// seed.ts/shave.ts. Transport injection seam (opts.transport) enables unit tests
// without network I/O. Serve path accepts noBlock option so tests can obtain the
// ServeHandle without blocking on SIGINT. Output is JSON (mirror report) or
// concise summary lines (pull) to keep the CLI output useful without dumping base64.
//
// @decision DEC-CLI-FEDERATION-IMPORTS-001: federation.ts imports ONLY from
// @yakcc/federation and @yakcc/registry. No direct @yakcc/contracts, @yakcc/shave,
// @yakcc/compile, or any other workspace package is imported here.
// Status: decided (WI-020 Slice G)
// Rationale: The federation surface is the single authority for federation logic;
// the CLI is a thin dispatch layer that should not bypass the public API.
//
// @decision DEC-NO-OWNERSHIP-011: No ownership fields anywhere.
// Status: decided (MASTER_PLAN.md DEC-NO-OWNERSHIP-011)
//
// @decision DEC-V1-WAVE-1-SCOPE-001: F1 read-only mirror only. No push/auth.
// Status: decided (MASTER_PLAN.md DEC-V1-WAVE-1-SCOPE-001)

import { parseArgs } from "node:util";
import { type BlockMerkleRoot, modeFetches, networkMode } from "@yakcc/contracts";
import {
  SchemaVersionMismatchError,
  createDucClient,
  createHttpTransport,
  mirrorDuc,
  mirrorRegistry,
  mirrorRoots,
  pullBlock,
  serveRegistry,
} from "@yakcc/federation";
import type { DucClient, ServeHandle, Transport } from "@yakcc/federation";
import type { Registry, RegistryOptions } from "@yakcc/registry";
import { acquireWriteLock, openRegistry } from "@yakcc/registry";
import type { Logger } from "../index.js";

// ---------------------------------------------------------------------------
// Internal seam options (for test injection — not exposed in CLI args)
// ---------------------------------------------------------------------------

/**
 * Internal options for runFederation.
 * Callers may inject these in tests to bypass network I/O and SIGINT waiting.
 */
export interface FederationOptions {
  /**
   * Transport to use for mirror/pull operations.
   * Default: createHttpTransport() (real HTTP).
   * Tests inject a stub Transport to avoid network I/O.
   */
  transport?: Transport;
  /**
   * Client for the peer's DUC implementations (#1291). Default: an HTTP client of --remote, when the
   * transport is not injected; tests inject one, or none to mirror block triplets only.
   */
  ducClient?: DucClient;
  /**
   * When true, the serve subcommand starts the server and returns the
   * ServeHandle immediately without registering SIGINT/SIGTERM handlers or
   * blocking indefinitely.
   * Default: false (production — blocks until signal).
   */
  noBlock?: boolean;
  /**
   * Embedding provider forwarded to openRegistry.
   * Default: createLocalEmbeddingProvider() (network-dependent).
   * Tests inject createOfflineEmbeddingProvider() to avoid HuggingFace I/O.
   */
  embeddings?: RegistryOptions["embeddings"];
  /** How long the peer has for its first answer (default MIRROR_FIRST_ANSWER_MS); tests shorten it. */
  firstAnswerMs?: number;
}

/**
 * How long a peer has to give its first answer before `federation mirror` counts it unreachable.
 *
 * @decision DEC-FED-MIRROR-FIRST-ANSWER-001
 * @title A peer that has not answered once in 15 s is unreachable
 * @status accepted (#2346, exit criterion 2: init with the commons never answering)
 * @rationale
 *   `--within` stops starting fetches at its deadline, but a request already sent to a host that
 *   accepts the connection and never answers waits for ever; `init` gave up on it only at its own
 *   90 s bound, after the seed, so init took 133–135 s. Until the peer's first answer, each request
 *   is bounded by this; after it the peer is known to be serving, and `--within` governs as before
 *   (a large catalog's later requests may take longer than this).
 */
export const MIRROR_FIRST_ANSWER_MS = 15_000;

/** `fetch`, with each request until the first answer bounded by `ms`. */
export function untilFirstAnswer(ms: number, base: typeof fetch = globalThis.fetch): typeof fetch {
  let answered = false;
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (answered) return base(input, init);
    try {
      const response = await base(input, {
        ...init,
        signal: init?.signal ?? AbortSignal.timeout(ms),
      });
      answered = true;
      return response;
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError")
        throw new Error(`the peer did not answer in ${ms / 1000} s`);
      throw err;
    }
  }) as typeof fetch;
}

// ---------------------------------------------------------------------------
// Usage text
// ---------------------------------------------------------------------------

/** Print federation subcommand usage to logger.log. */
export function printFederationUsage(logger: Logger): void {
  logger.log(
    [
      "Usage: yakcc federation <subcommand> [options]",
      "",
      "Subcommands:",
      "  serve   --registry <db-path> [--port <n>] [--host <h>]",
      "             Start a read-only HTTP registry server",
      "  mirror  --remote <url> --registry <db-path>",
      "             Mirror all blocks from a remote registry peer",
      "  pull    --remote <url> --root <merkleRoot> --registry <db-path>",
      "             Pull a single block triplet from a remote peer",
    ].join("\n"),
  );
}

// ---------------------------------------------------------------------------
// Subcommand: serve
// ---------------------------------------------------------------------------

/**
 * Run `yakcc federation serve`.
 *
 * In production (opts.noBlock === false, the default), binds the port and then
 * waits on SIGINT/SIGTERM, calling handle.close() and exiting 0 on receipt.
 *
 * In test mode (opts.noBlock === true), binds and returns immediately with exit
 * code 0. The caller obtains the ServeHandle via the returned value of
 * runFederationServe() directly (not via process signals).
 *
 * Returns the ServeHandle so tests can interact with the running server.
 *
 * @param argv   - Args after "serve" has been consumed.
 * @param logger - Output sink.
 * @param opts   - Internal options (noBlock for test isolation).
 * @returns { code: number; handle: ServeHandle | null }
 */
export async function runFederationServe(
  argv: readonly string[],
  logger: Logger,
  opts?: FederationOptions,
): Promise<{ code: number; handle: ServeHandle | null }> {
  const parsed = (() => {
    try {
      return parseArgs({
        args: [...argv],
        allowPositionals: false,
        options: {
          registry: { type: "string" },
          port: { type: "string" },
          host: { type: "string" },
        },
      });
    } catch (err) {
      logger.error(`error: ${(err as Error).message}`);
      return null;
    }
  })();
  if (parsed === null) return { code: 1, handle: null };

  const registryPath = parsed.values.registry;
  if (registryPath === undefined || registryPath === "") {
    logger.error("error: --registry <db-path> is required for 'federation serve'");
    return { code: 1, handle: null };
  }

  const portArg = parsed.values.port;
  const port = portArg !== undefined ? Number.parseInt(portArg, 10) : 0;
  if (portArg !== undefined && (Number.isNaN(port) || port < 0 || port > 65535)) {
    logger.error(`error: invalid --port value: ${portArg}`);
    return { code: 1, handle: null };
  }

  const host = parsed.values.host ?? "127.0.0.1";

  let registry: Registry;
  try {
    registry = await openRegistry(registryPath, { embeddings: opts?.embeddings });
  } catch (err) {
    logger.error(`error: failed to open registry at ${registryPath}: ${String(err)}`);
    return { code: 1, handle: null };
  }

  let handle: ServeHandle;
  try {
    handle = await serveRegistry(registry, { port, host });
  } catch (err) {
    logger.error(`error: failed to start server: ${String(err)}`);
    await registry.close();
    return { code: 1, handle: null };
  }

  logger.log(`federation serve: listening at ${handle.url}`);

  if (opts?.noBlock === true) {
    // Test path: return immediately with the handle so the caller can interact
    // with the server and call handle.close() themselves.
    return { code: 0, handle };
  }

  // Production path: wait on SIGINT/SIGTERM.
  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      handle
        .close()
        .then(() => {
          registry.close().finally(resolve);
        })
        .catch(resolve);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });

  return { code: 0, handle };
}

// ---------------------------------------------------------------------------
// Subcommand: mirror
// ---------------------------------------------------------------------------

/**
 * Run `yakcc federation mirror`.
 * Mirrors all blocks from the remote peer into the local registry.
 * Prints the MirrorReport as JSON (two-space indent) to logger.log.
 * Exits 0 on success (even if failures[] is non-empty — those are recoverable).
 * Exits 1 only on a thrown error (e.g. SchemaVersionMismatchError).
 *
 * @param argv   - Args after "mirror" has been consumed.
 * @param logger - Output sink.
 * @param opts   - Internal options (transport for test injection).
 * @returns Process exit code.
 */
async function runFederationMirror(
  argv: readonly string[],
  logger: Logger,
  opts?: FederationOptions,
): Promise<number> {
  const parsed = (() => {
    try {
      return parseArgs({
        args: [...argv],
        allowPositionals: false,
        options: {
          remote: { type: "string" },
          registry: { type: "string" },
          within: { type: "string" },
        },
      });
    } catch (err) {
      logger.error(`error: ${(err as Error).message}`);
      return null;
    }
  })();
  if (parsed === null) return 1;

  // --within <seconds>: stop starting new fetches then, and say what was added (#1862).
  let deadline: number | undefined;
  if (parsed.values.within !== undefined) {
    const seconds = Number(parsed.values.within);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      logger.error(`error: --within takes a number of seconds, not ${parsed.values.within}`);
      return 1;
    }
    deadline = Date.now() + seconds * 1000;
  }

  const remote = parsed.values.remote;
  if (remote === undefined || remote === "") {
    logger.error("error: --remote <url> is required for 'federation mirror'");
    return 1;
  }

  const registryPath = parsed.values.registry;
  if (registryPath === undefined || registryPath === "") {
    logger.error("error: --registry <db-path> is required for 'federation mirror'");
    return 1;
  }

  let releaseMirrorLock: (() => void) | null = null;
  try {
    releaseMirrorLock = await acquireWriteLock(registryPath);
  } catch (err) {
    logger.error(`error: failed to acquire registry write lock: ${String(err)}`);
    return 1;
  }

  let registry: Registry;
  try {
    registry = await openRegistry(registryPath, { embeddings: opts?.embeddings });
  } catch (err) {
    releaseMirrorLock();
    logger.error(`error: failed to open registry at ${registryPath}: ${String(err)}`);
    return 1;
  }

  // Resolve transport: injected (tests) or real HTTP (production).
  const transport =
    opts?.transport ??
    createHttpTransport({ fetch: untilFirstAnswer(opts?.firstAnswerMs ?? MIRROR_FIRST_ANSWER_MS) });

  try {
    const within = deadline !== undefined ? { deadline } : {};
    const report = await mirrorRegistry(remote, registry, transport, within);
    const late = (): boolean => deadline !== undefined && Date.now() >= deadline;
    // The peer's DUC implementations, each received through the receiver's checks (#1291).
    const ducClient =
      opts?.ducClient ?? (opts?.transport === undefined ? createDucClient(remote) : undefined);
    const duc =
      ducClient !== undefined && !late() ? await mirrorDuc(ducClient, registry, within) : undefined;
    // The peer's root catalog, for the packages this registry has not shaved itself (#1657).
    const roots =
      ducClient !== undefined && opts?.ducClient === undefined && !late()
        ? await mirrorRoots(remote, registry).catch((err: unknown) => ({
            failed: `${String(err)}${(err as { cause?: unknown })?.cause !== undefined ? ` (${String((err as { cause?: unknown }).cause)})` : ""}`,
          }))
        : undefined;
    logger.log(
      JSON.stringify(
        {
          ...report,
          ...(duc !== undefined ? { duc } : {}),
          ...(roots !== undefined ? { roots } : {}),
        },
        null,
        2,
      ),
    );
    // Cut short by --within: what it added and how to go on, on stderr (stdout is the report
    // alone, and a finished mirror's counts are in it).
    const stopped =
      report.complete === false ||
      duc?.complete === false ||
      (ducClient !== undefined && duc === undefined);
    if (stopped)
      logger.error(
        `Note: mirror stopped at ${parsed.values.within} s with ${report.blocksInserted} block(s)${duc !== undefined ? ` and ${duc.stored} implementation(s)` : ""} added (${report.blocksSkipped} already held); run 'yakcc federation mirror --remote ${remote} --registry ${registryPath}' again to go on from there.`,
      );
    return 0;
  } catch (err) {
    if (err instanceof SchemaVersionMismatchError) {
      logger.error(`error: schema version mismatch: ${err.message}`);
    } else {
      // `fetch failed` alone names no cause; undici puts it in `cause` (ECONNREFUSED, a timeout).
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause : undefined;
      const why =
        cause === undefined ? "" : ` (${(cause as NodeJS.ErrnoException).code ?? cause.message})`;
      logger.error(`error: mirror failed: ${String(err)}${why}`);
    }
    return 1;
  } finally {
    await registry.close();
    releaseMirrorLock?.();
  }
}

// ---------------------------------------------------------------------------
// Subcommand: pull
// ---------------------------------------------------------------------------

/**
 * Run `yakcc federation pull`.
 * Pulls a single block from the remote peer, integrity-checks it, and prints
 * a concise summary (blockMerkleRoot + specHash) to logger.log.
 *
 * When --registry is supplied, persists the pulled row to the named registry
 * idempotently (DEC-STORAGE-IDEMPOTENT-001). The persist side-effect relies
 * entirely on storeBlock's existing idempotency — the CLI does NOT pre-check
 * whether the row is already present (Sacred Practice #12, DEC-SCHEMA-MIGRATION-002).
 *
 * When --registry is omitted, the pull is a read-only diagnostic verb (no
 * registry is opened; the existing diagnostic-line surface is preserved).
 *
 * Failure-mode separation (three distinct error messages per eval contract):
 *   - Registry open failure  → "error: failed to open registry at <path>: ..."
 *   - Pull/transport failure → "error: pull failed: ..."
 *   - Persist failure        → "error: failed to persist block to registry: ..."
 *
 * @decision DEC-CLI-PULL-PERSIST-001: persist-on-pull wiring (WI-030)
 * Status: implemented (WI-030)
 * Rationale: CLI is the only layer that gains persistence; pullBlock stays pure
 * (DEC-V1-FEDERATION-PROTOCOL-001). Open before pull (fail-fast on bad path),
 * close in finally (resource-cleanup invariant). Row is passed to storeBlock
 * byte-identical (DEC-TRIPLET-IDENTITY-020, DEC-NO-OWNERSHIP-011). Idempotency
 * is provided by DEC-STORAGE-IDEMPOTENT-001 — no pre-check at CLI layer.
 *
 * @param argv   - Args after "pull" has been consumed.
 * @param logger - Output sink.
 * @param opts   - Internal options (transport for test injection).
 * @returns Process exit code.
 */
async function runFederationPull(
  argv: readonly string[],
  logger: Logger,
  opts?: FederationOptions,
): Promise<number> {
  const parsed = (() => {
    try {
      return parseArgs({
        args: [...argv],
        allowPositionals: false,
        options: {
          remote: { type: "string" },
          root: { type: "string" },
          registry: { type: "string" },
        },
      });
    } catch (err) {
      logger.error(`error: ${(err as Error).message}`);
      return null;
    }
  })();
  if (parsed === null) return 1;

  const remote = parsed.values.remote;
  if (remote === undefined || remote === "") {
    logger.error("error: --remote <url> is required for 'federation pull'");
    return 1;
  }

  const root = parsed.values.root;
  if (root === undefined || root === "") {
    logger.error("error: --root <merkleRoot> is required for 'federation pull'");
    return 1;
  }

  // --registry: empty string treated as missing, matching serve/mirror pattern
  // (lines 127-130 and 228-231). When absent, pull is a read-only diagnostic verb.
  const registryPath = parsed.values.registry;
  const hasRegistry = registryPath !== undefined && registryPath !== "";
  if (registryPath !== undefined && registryPath === "") {
    logger.error("error: --registry <db-path> must not be an empty string for 'federation pull'");
    return 1;
  }

  // Acquire write lock and open registry BEFORE pull: fail-fast on bad path
  // (DEC-CLI-PULL-PERSIST-001). Only when --registry is present (pull-only is read-only).
  let releasePullLock: (() => void) | null = null;
  let registry: Registry | null = null;
  if (hasRegistry) {
    try {
      releasePullLock = await acquireWriteLock(registryPath as string);
    } catch (err) {
      logger.error(`error: failed to acquire registry write lock: ${String(err)}`);
      return 1;
    }
    try {
      registry = await openRegistry(registryPath as string, { embeddings: opts?.embeddings });
    } catch (err) {
      releasePullLock();
      logger.error(`error: failed to open registry at ${registryPath as string}: ${String(err)}`);
      return 1;
    }
  }

  // Resolve transport: injected (tests) or real HTTP (production).
  const transport = opts?.transport ?? createHttpTransport();

  try {
    const row = await pullBlock(remote as BlockMerkleRoot, root as BlockMerkleRoot, { transport });

    // Diagnostic lines — preserved byte-identical from pre-WI-030 path.
    logger.log("pulled block:");
    logger.log(`  blockMerkleRoot: ${row.blockMerkleRoot}`);
    logger.log(`  specHash:        ${row.specHash}`);

    // Persist when --registry was supplied.
    // storeBlock is idempotent (DEC-STORAGE-IDEMPOTENT-001) — no pre-check here.
    // Row is passed through unchanged (DEC-TRIPLET-IDENTITY-020, DEC-NO-OWNERSHIP-011).
    if (registry !== null) {
      try {
        await registry.storeBlock(row);
      } catch (err) {
        logger.error(`error: failed to persist block to registry: ${String(err)}`);
        return 1;
      }
      // Optional appended line (DEC-CLI-PULL-PERSIST-001 implementation choice).
      logger.log(`  persisted: ${registryPath as string}`);
    }

    return 0;
  } catch (err) {
    logger.error(`error: pull failed: ${String(err)}`);
    return 1;
  } finally {
    // Resource-cleanup invariant: close registry handle on all paths.
    if (registry !== null) {
      await registry.close();
    }
    releasePullLock?.();
  }
}

// ---------------------------------------------------------------------------
// Public dispatch entry point
// ---------------------------------------------------------------------------

/**
 * Run `yakcc federation <subcommand> [args]`.
 *
 * Dispatches to serve/mirror/pull based on args[0].
 * Unknown subcommand → print usage, return 1.
 *
 * opts is an internal test-injection seam — production callers (index.ts) pass
 * no opts and get the real HTTP transport + blocking SIGINT behaviour.
 *
 * @param args - Remaining args after "federation" has been consumed (args[0] = subcommand).
 * @param logger - Output sink; defaults to CONSOLE_LOGGER via the caller in index.ts.
 * @param opts - Internal options for test injection (transport, noBlock).
 * @returns Promise<number> — process exit code.
 */
export async function runFederation(
  args: string[],
  logger: Logger,
  opts?: FederationOptions,
): Promise<number> {
  const [sub, ...rest] = args;

  // An airgapped project fetches nothing, an explicit mirror or pull included
  // (DEC-CLI-NETWORK-MODES-001). Serving sends only what a peer asks for and stays allowed.
  if ((sub === "mirror" || sub === "pull") && !modeFetches(networkMode())) {
    logger.error(
      `error: this project is airgapped, so \`yakcc federation ${sub}\` fetches nothing. Unset YAKCC_AIRGAP, or change "mode" in .yakccrc.json.`,
    );
    return 1;
  }

  switch (sub) {
    case "serve": {
      const result = await runFederationServe(rest, logger, opts);
      return result.code;
    }

    case "mirror": {
      return runFederationMirror(rest, logger, opts);
    }

    case "pull": {
      return runFederationPull(rest, logger, opts);
    }

    default: {
      printFederationUsage(logger);
      return 1;
    }
  }
}
