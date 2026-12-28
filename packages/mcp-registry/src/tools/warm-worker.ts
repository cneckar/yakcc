// SPDX-License-Identifier: Apache-2.0
// The server's warm-up emits (preEmitRoots), off its thread and under a capped heap (the steward,
// #1667 12-27 12:45): on a registry of two shaved packages the warm-up held 300–400 MB of garbage on
// the server's own heap for a minute, and a fetch inside that minute took the server to about
// 1.6 GB. Here the garbage stays on this worker's heap, which is freed when the server ends the
// worker: at the warm-up's end, and whenever a fetch starts. workerData: { path, cached } (the
// registry, and the keys the server already holds); each message { entry } is answered with
// warmEmit's { key, out } or { error }. Built beside modules.js (and, in the published CLI, beside
// bin.js: tsup's `warm-worker` entry).
import { parentPort, workerData } from "node:worker_threads";
import { warmEmit } from "./warm-emit.js";

const { path, cached } = workerData as { path: string; cached: readonly string[] };
const held = new Set(cached);
const registry = import("@yakcc/registry").then((r) => r.openRegistry(path));

parentPort?.on(
  "message",
  async (job: { entry: { pkg: string; sourceFile: string; name: string } }) => {
    try {
      const made = await warmEmit(await registry, job.entry, (k) => held.has(k));
      held.add(made.key);
      parentPort?.postMessage({ made });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      parentPort?.postMessage({ error: { name: err.name, message: err.message } });
    }
  },
);
