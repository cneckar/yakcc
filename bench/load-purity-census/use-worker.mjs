// SPDX-License-Identifier: Apache-2.0
//
// bench/load-purity-census/use-worker.mjs
//
// One side of a package's use-shaped call (uses.mjs), in a worker thread check.mjs can end: the
// package as Node requires it, or the emitted closure's root the package exposes as its entry (or,
// for an entry that is an object, the emitted roots it holds by key). Posts the call's outcome.

import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { outcome } from "./outcome.mjs";
import { USES, useDir } from "./uses.mjs";

const { pkg, dir, side, runPath, direct, keys } = workerData;
const req = createRequire(join(dir, "x.js"));
const entry = async () => {
  if (side === "package") {
    const m = req(pkg);
    return m?.__esModule && "default" in m ? m.default : m;
  }
  const emitted = await import(pathToFileURL(runPath).href);
  if (direct !== null) return emitted[direct];
  return keys === null ? undefined : Object.fromEntries(keys.map((k) => [k, emitted[k]]));
};
parentPort.postMessage(
  await outcome(async () => USES[pkg].use(await entry(), { require: req, dir: useDir(dir) })),
);
