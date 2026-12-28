// SPDX-License-Identifier: Apache-2.0
import v8 from "node:v8";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { capWorkerHeap, heapFlagMb, newCappedWorker } from "./worker-cap.js";

const allocating = `
  const { parentPort } = require("node:worker_threads");
  const keep = [];
  setInterval(() => {
    for (let i = 0; i < 4; i++) { const a = []; for (let j = 0; j < 1 << 16; j++) a.push({ j }); keep.push(a); }
    parentPort.postMessage(keep.length);
  }, 5);
`;

describe("a worker's heap cap holds whatever the process's flags (#1667 12-27 14:45)", () => {
  it("ends a worker whose heap V8 did not cap once it passes the cap", async () => {
    // A heap limit far above the cap, as `--max-old-space-size=8192` in NODE_OPTIONS gives every
    // worker whatever its resourceLimits say.
    const worker = new Worker(allocating, {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: 2048 },
    });
    const ended = await new Promise<{ over: boolean; mb: number }>((resolve) => {
      capWorkerHeap(
        worker,
        64,
        async () => {
          const mb = (await worker.getHeapStatistics()).used_heap_size / 2 ** 20;
          // Settled before the worker ends: its exit would settle the promise first.
          resolve({ over: true, mb });
          await worker.terminate();
        },
        20,
      );
      worker.once("exit", () => resolve({ over: false, mb: 0 }));
    });
    expect(ended.over).toBe(true);
    // Ended near the cap, not at V8's own limit.
    expect(ended.mb).toBeLessThan(512);
  }, 30_000);

  it("leaves alone a worker whose heap V8 capped itself", async () => {
    const worker = new Worker("setTimeout(() => {}, 300);", {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    let over = false;
    capWorkerHeap(worker, 64, () => {
      over = true;
    });
    await new Promise((r) => worker.once("exit", r));
    // Where NODE_OPTIONS overrides the cap this case cannot be told apart; it passes either way.
    expect(over).toBe(false);
  });
});

describe("a capped worker's resourceLimits apply under a heap flag (lane:native, #1667 12-28 07:20)", () => {
  it("reads the last --max-old-space-size of NODE_OPTIONS and node's arguments", () => {
    expect(heapFlagMb([], "")).toBeUndefined();
    expect(heapFlagMb([], "--use-openssl-ca --max-old-space-size=8192")).toBe(8192);
    expect(heapFlagMb(["--max-old-space-size=1024"], "--max-old-space-size=8192")).toBe(1024);
    expect(heapFlagMb(["--max_old_space_size=640"], "")).toBe(640);
  });

  it("gives the worker its own limit, puts the flag back, and leaves the main heap", async () => {
    const limitOf = (w: Worker) =>
      new Promise<number>((resolve) =>
        w.once("message", (n: number) => {
          resolve(n / 2 ** 20);
          void w.terminate();
        }),
      );
    const probe = `require("node:worker_threads").parentPort.postMessage(require("node:v8").getHeapStatistics().heap_size_limit)`;
    const options = { eval: true, resourceLimits: { maxOldGenerationSizeMb: 128 } };
    const before = { env: process.env.NODE_OPTIONS, flag: heapFlagMb() };
    const mainLimit = v8.getHeapStatistics().heap_size_limit;
    // What NODE_OPTIONS=--max-old-space-size=4096 does to every isolate made after it.
    process.env.NODE_OPTIONS = "--max-old-space-size=4096";
    v8.setFlagsFromString("--max-old-space-size=4096");
    try {
      // Plain, the flag overrides resourceLimits.
      expect(await limitOf(new Worker(probe, options))).toBeGreaterThan(4000);
      // Capped, V8 applies the worker's 128 MB (plus its young generation).
      expect(await limitOf(newCappedWorker(probe, options))).toBeLessThan(256);
      // Once it ran, the flag is back for whatever starts next.
      expect(await limitOf(new Worker(probe, options))).toBeGreaterThan(4000);
      expect(v8.getHeapStatistics().heap_size_limit).toBe(mainLimit);

      // The fault: a worker that makes far more garbage than its cap but keeps little. Watched with
      // no limit in force, V8 lets the garbage pile up and the watch ends it as too large; with its
      // own limit, V8 collects and it finishes.
      const churning = `
        const { parentPort } = require("node:worker_threads");
        let keep = [];
        for (let round = 0; round < 30; round++) {
          keep = [];
          for (let j = 0; j < 1 << 19; j++) keep.push({ j, s: "x" + j });
        }
        parentPort.postMessage(keep.length);
      `;
      const outcome = (w: Worker) =>
        new Promise<string>((resolve) => {
          capWorkerHeap(
            w,
            128,
            () => {
              resolve("ended as too large");
              void w.terminate();
            },
            20,
          );
          w.once("message", () => {
            resolve("finished");
            void w.terminate();
          });
          w.once("error", (e) => resolve(`error ${e.message}`));
        });
      expect(await outcome(new Worker(churning, options))).toBe("ended as too large");
      expect(await outcome(newCappedWorker(churning, options))).toBe("finished");
    } finally {
      if (before.env === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = before.env;
      v8.setFlagsFromString(`--max-old-space-size=${before.flag ?? 0}`);
    }
  }, 30_000);
});
