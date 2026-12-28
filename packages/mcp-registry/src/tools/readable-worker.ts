// SPDX-License-Identifier: Apache-2.0
// The readable passes of a fetch, off the MCP server's thread (the steward, #1667 12-26 17:45,
// rung 3 of the fetch's ladder): they take 44 to 140 s on a large root, and a client gives a tool
// 60 s, so the server answers within its budget with the emitter's text and this finishes the
// readable text for the next fetch. One job a worker: { text, path, stored } in, readableFetchText's
// result or the error's name and message out. Built beside modules.js (and, in the published CLI,
// beside bin.js: tsup's `readable-worker` entry).
import { parentPort } from "node:worker_threads";
import { readableFetchText } from "@yakcc/duc";

parentPort?.once(
  "message",
  (job: {
    text: string;
    path: string;
    stored: Parameters<typeof readableFetchText>[2];
    undeclared?: string;
  }) => {
    try {
      parentPort?.postMessage({
        made: readableFetchText(job.text, job.path, job.stored, job.undeclared),
      });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      parentPort?.postMessage({ error: { name: err.name, message: err.message } });
    }
  },
);
