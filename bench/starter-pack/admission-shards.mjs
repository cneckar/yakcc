// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/admission-shards.mjs
//
// Which packages of admitted.json each shard of the nightly's admission job checks: split by the
// time each took, not every n-th package (the steward, #1667 01-01 04:25). By every 4th package,
// shard 1 drew pure-xxhash (945 s), diff (522 s), @visulima/string (439 s) and
// @magikmaker/email-validator (397 s): on 01-01 it reached its 60-minute limit with one package
// left, while shards 2 to 4 took 11 to 19 minutes. The longest package first, each to the shard
// with the least time so far (a tie to the lowest shard; equal times by name), so the split is the
// same on every machine. The times are admission-times.json's.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The time a package with no measured time counts as: a package the pin adds, or one a run did not
 * finish (@remix-run/route-pattern on 01-01, which ran at least 157 s before shard 1 was stopped).
 * Long, so an unmeasured package does not land on a shard that is already full.
 */
export const UNMEASURED_SECONDS = 600;

const HERE = dirname(fileURLToPath(import.meta.url));

/** admission-times.json's seconds by package. */
export function admissionTimes(file = join(HERE, "admission-times.json")) {
  return JSON.parse(readFileSync(file, "utf8")).seconds;
}

/**
 * The packages of shard `k` of `n` (k from 1), in the order they come in `packages`, and every
 * shard's total seconds (`load[k - 1]` is this one's).
 */
export function shardPackages(packages, times, k, n) {
  const cost = (p) => times[p] ?? UNMEASURED_SECONDS;
  const order = [...packages].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : a > b ? 1 : 0));
  const load = new Array(n).fill(0);
  const shardOf = new Map();
  for (const p of order) {
    let best = 0;
    for (let i = 1; i < n; i++) if (load[i] < load[best]) best = i;
    load[best] += cost(p);
    shardOf.set(p, best + 1);
  }
  return { packages: packages.filter((p) => shardOf.get(p) === k), load };
}
