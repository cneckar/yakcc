// SPDX-License-Identifier: Apache-2.0
// A worker's heap cap that holds whatever flags the process was started with (the steward, #1667
// 12-27 14:45: "a cap that does not cap is a bug"). `resourceLimits.maxOldGenerationSizeMb` is
// overridden by a `--max-old-space-size` in NODE_OPTIONS, which sets every isolate's heap: with
// `--max-old-space-size=8192` a worker given 512 MB had a heap limit of 8,240 MB, and the readable
// passes on a 4,207-line text used 1,066 MB of it (the server at 1,425 MB) where, capped, they use
// 415 (758) and make the same text. Where V8 has not applied the cap, this reads the worker's heap
// and ends it past the cap, as V8 would have.
//
// Watching was not enough (lane:native, #1667 12-28 07:20): with no limit in force V8 does not
// collect, so a worker on `xxh64`'s 1,387 lines reached 1,135 MB, mostly garbage, and was ended as
// too large, where under its limit it peaks at 416 MB and makes the text. So `newCappedWorker` lets
// the worker's `resourceLimits` apply: V8 reads `--max-old-space-size` when it creates an isolate,
// and a value of 0 means none, so the flag is 0 while a capped worker starts and is put back once it
// runs. The main thread's heap was sized when it started and does not change. The watch stays,
// for a limit V8 still does not apply.
import v8 from "node:v8";
import { Worker, type WorkerOptions } from "node:worker_threads";

/** The last `--max-old-space-size` among `node`'s own arguments and NODE_OPTIONS, in MB. */
export function heapFlagMb(
  execArgv: readonly string[] = process.execArgv,
  nodeOptions: string | undefined = process.env.NODE_OPTIONS,
): number | undefined {
  let mb: number | undefined;
  for (const arg of [...(nodeOptions ?? "").split(/\s+/), ...execArgv]) {
    const m = /^--max[-_]old[-_]space[-_]size=(\d+)$/.exec(arg);
    if (m !== null) mb = Number(m[1]);
  }
  return mb;
}

let starting = 0;

/**
 * `new Worker(url, options)`, with `options.resourceLimits` in force even where a
 * `--max-old-space-size` in NODE_OPTIONS or `node`'s arguments would override it.
 */
export function newCappedWorker(url: string | URL, options: WorkerOptions): Worker {
  const flag = heapFlagMb();
  if (flag === undefined || options.resourceLimits?.maxOldGenerationSizeMb === undefined)
    return new Worker(url, options);
  if (starting++ === 0) v8.setFlagsFromString("--max-old-space-size=0");
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (--starting === 0) v8.setFlagsFromString(`--max-old-space-size=${flag}`);
  };
  let worker: Worker;
  try {
    worker = new Worker(url, options);
  } catch (err) {
    release();
    throw err;
  }
  // The isolate exists once the worker runs; an error or exit before that also ends the start.
  worker.once("online", release);
  worker.once("error", release);
  worker.once("exit", release);
  return worker;
}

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
