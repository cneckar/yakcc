// SPDX-License-Identifier: Apache-2.0
/**
 * The commons sends this process started and that are not answered yet: commons-submit's, kept
 * apart from it so the hook-only entry can wait for them without loading `@yakcc/federation` (whose
 * index carries the native backend's tables) when nothing was sent (#1667 12-23 22:05, ruling 2).
 */

/** Sends that have been started and not answered, across every binding in this process. */
export const pendingSends = new Set<Promise<void>>();

/**
 * Wait, at most `capMs`, for every started send to be answered. A command ends with
 * `process.exit()`, which would cut them off: a registry bound to a binding waits here before it
 * closes (so the answer can still be recorded), and the CLI waits once more before exiting.
 * What is not answered in time stays queued for `yakcc commons flush`.
 */
export async function settleCommonsSends(capMs = 15_000): Promise<void> {
  if (pendingSends.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([...pendingSends]),
    new Promise<void>((done) => {
      timer = setTimeout(done, capMs);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
}
