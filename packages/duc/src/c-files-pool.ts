// SPDX-License-Identifier: Apache-2.0
// A wave of a multi-file shave, its units made in parallel (#1897): run as a process of its own
// (node dist/c-files-pool.js), it reads the wave's units as JSON on stdin and shaves them on
// worker threads into YAKCC_UNIT_CACHE, where the shave reads each back, in its order, as it
// would have made it. A unit that fails here is left out of the cache: the shave makes it again,
// and fails as it would have. Built code: the package's dist, as `pnpm build` left it.
import { readFileSync } from "node:fs";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { type PoolUnit, resumableUnit } from "./c-files.js";

interface PoolInput {
  readonly units: readonly PoolUnit[];
  readonly jobs: number;
}

if (isMainThread) {
  const input = JSON.parse(readFileSync(0, "utf8")) as PoolInput;
  let next = 0;
  const workers = Math.max(1, Math.min(input.jobs, input.units.length));
  for (let w = 0; w < workers; w++) {
    const worker = new Worker(new URL(import.meta.url));
    const give = (): void => {
      const unit = input.units[next++];
      if (unit === undefined) void worker.terminate();
      else worker.postMessage(unit);
    };
    worker.on("message", give);
    // (A worker that dies, out of memory: its units are made again by the shave.)
    worker.on("error", (e) => console.error(`c-files-pool: ${String(e)}`));
    give();
  }
} else {
  parentPort?.on("message", (u: PoolUnit) => {
    try {
      resumableUnit(
        u.file,
        u.names,
        u.args,
        u.clang,
        u.statics,
        u.cxx,
        u.v8ApiLeaves,
        u.singleThreaded,
        u.unwound,
      );
    } catch {
      // (Refused as a whole: the shave makes it again, and refuses it there.)
    }
    parentPort?.postMessage("done");
  });
}
