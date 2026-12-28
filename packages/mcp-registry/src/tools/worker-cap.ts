// SPDX-License-Identifier: Apache-2.0
// A worker's heap cap that holds whatever flags the process was started with (the steward, #1667
// 12-27 14:45: "a cap that does not cap is a bug"). `resourceLimits.maxOldGenerationSizeMb` is
// overridden by a `--max-old-space-size` in NODE_OPTIONS, which sets every isolate's heap: with
// `--max-old-space-size=8192` a worker given 512 MB had a heap limit of 8,240 MB, and the readable
// passes on a 4,207-line text used 1,066 MB of it (the server at 1,425 MB) where, capped, they use
// 415 (758) and make the same text. Where V8 has not applied the cap, this reads the worker's heap
// and ends it past the cap, as V8 would have.
import type { Worker } from "node:worker_threads";

/**
 * Watches `worker`'s heap while it runs: if V8's own limit for it is above `capMb` (the cap was not
 * applied), calls `onOver` once the worker uses more than `capMb`. Returns a function that stops
 * watching; watching also stops when the worker exits.
 */
export function capWorkerHeap(
  worker: Worker,
  capMb: number,
  onOver: () => void,
  everyMs = 200,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
  const cap = capMb * 2 ** 20;
  const read = async () => {
    if (stopped) return;
    let used: number;
    let limit: number;
    try {
      const h = await worker.getHeapStatistics();
      used = h.used_heap_size;
      limit = h.heap_size_limit;
    } catch {
      return stop(); // the worker has ended
    }
    if (stopped) return;
    // V8 applied the cap (its limit is the old generation's plus the young's, under 2× the cap):
    // nothing to do.
    if (limit < 2 * cap) return stop();
    if (used > cap) {
      stop();
      onOver();
      return;
    }
    timer = setTimeout(read, everyMs);
    timer.unref?.();
  };
  worker.once("exit", stop);
  // A worker's heap can be read only once it runs: a read before that throws, which would end the
  // watch before it began.
  worker.once("online", () => void read());
  return stop;
}
