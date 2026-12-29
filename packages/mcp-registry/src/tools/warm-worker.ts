import { warmEmit } from "./warm-emit.js";
// SPDX-License-Identifier: Apache-2.0
// The server's warm-up emits (preEmitRoots), off its thread and under a capped heap (the steward,
// #1667 12-27 12:45): on a registry of two shaved packages the warm-up held 300–400 MB of garbage on
// the server's own heap for a minute, and a fetch inside that minute took the server to about
// 1.6 GB. Here the garbage stays in this process, started with its own heap cap (forkCapped,
// worker-cap.ts) and ended by the server at the warm-up's end and whenever a fetch starts. Start
// data: { path, cached } (the registry, and the keys the server already holds); each message
// { entry } is answered with warmEmit's { key, out } or { error }. Built beside modules.js (and, in
// the published CLI, beside bin.js: tsup's `warm-worker` entry).
import { jobPort } from "./worker-cap.js";

const port = jobPort();
if (port !== null) {
  const ready = port.data.then((data) => {
    const { path, cached } = data as { path: string; cached: readonly string[] };
    return {
      held: new Set(cached),
      registry: import("@yakcc/registry").then((r) => r.openRegistry(path)),
    };
  });
  port.on(async (message) => {
    const job = message as { entry: { pkg: string; sourceFile: string; name: string } };
    try {
      const { held, registry } = await ready;
      const made = await warmEmit(await registry, job.entry, (k) => held.has(k));
      held.add(made.key);
      port.post({ made });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      port.post({ error: { name: err.name, message: err.message } });
    }
  });
}
