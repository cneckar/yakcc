// SPDX-License-Identifier: Apache-2.0
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { capWorkerHeap } from "./worker-cap.js";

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
