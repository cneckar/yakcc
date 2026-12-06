// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc commons status` and `yakcc commons flush`: the queue of atoms a global project started
 * to send and the commons has not confirmed (DEC-CLI-NETWORK-MODES-001).
 *
 * Only queued atoms are flushed. An atom stored while the project was `local` or `airgapped` was
 * never offered and is not in the queue, so changing the mode later does not publish it.
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { modeSends, networkMode } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import type { Logger } from "../index.js";
import { commonsUrl, sendToCommons } from "../lib/commons-submit.js";

/** No project queues more than this in one command; status says so when it is reached. */
const QUEUE_LIMIT = 100_000;

export interface CommonsOptions {
  /** Fetch implementation for tests. */
  readonly fetchImpl?: typeof fetch;
  /** The project directory whose mode decides. Defaults to the cwd. */
  readonly projectDir?: string;
}

export async function commons(
  argv: readonly string[],
  logger: Logger,
  opts?: CommonsOptions,
): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub !== "status" && sub !== "flush") {
    logger.error("Usage: yakcc commons status [--registry <p>]");
    logger.error("       yakcc commons flush  [--registry <p>]");
    return 1;
  }
  let registryPath: string;
  try {
    const parsed = parseArgs({
      args: [...rest],
      options: { registry: { type: "string", short: "r" } },
      allowPositionals: false,
      strict: true,
    });
    registryPath = resolve(parsed.values.registry ?? ".yakcc/registry.sqlite");
  } catch (err) {
    logger.error(`error: ${(err as Error).message}`);
    return 1;
  }

  const mode = networkMode(opts?.projectDir);
  const url = commonsUrl();
  let registry: Awaited<ReturnType<typeof openRegistry>>;
  try {
    registry = await openRegistry(registryPath);
  } catch (err) {
    logger.error(`error: failed to open registry at ${registryPath}: ${(err as Error).message}`);
    return 1;
  }
  try {
    const queued = await registry.listUnsubmittedBlocks(QUEUE_LIMIT, "queued");
    const count = queued.length === QUEUE_LIMIT ? `${QUEUE_LIMIT} or more` : `${queued.length}`;

    if (sub === "status") {
      logger.log(`Mode: ${mode}.`);
      logger.log(
        modeSends(mode)
          ? `Commons: ${url}`
          : "Commons: not contacted. Nothing is sent from this project.",
      );
      logger.log(`Queued, not confirmed sent: ${count} atoms.`);
      if (queued.length > 0 && modeSends(mode)) logger.log("Send them with: yakcc commons flush");
      return 0;
    }

    if (!modeSends(mode)) {
      logger.error(
        `error: this project is in ${mode} mode and sends nothing. ${count} atoms stay queued.`,
      );
      return 1;
    }
    let sent = 0;
    for (const root of queued) {
      const row = await registry.getBlock(root);
      if (row === null) continue;
      const result = await sendToCommons(row, url, opts?.fetchImpl);
      if (!result.ok) {
        logger.error(
          `error: could not send to ${url} (${result.error}). Sent ${sent}; ${queued.length - sent} stay queued.`,
        );
        return 1;
      }
      await registry.markBlockSubmitted(root, Date.now());
      sent++;
    }
    logger.log(`Sent ${sent} atoms to ${url}.`);
    return 0;
  } finally {
    await registry.close();
  }
}
