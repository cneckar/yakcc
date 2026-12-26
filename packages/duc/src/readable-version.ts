// SPDX-License-Identifier: Apache-2.0
//
// readable-version.ts: what the readable TypeScript of a closure depends on beyond the closure
// itself (#2348, the steward 12-26 01:10). The seed carries each pinned root's readable text, keyed
// by readableKey; a fetch serves it only when the key it computes is the same, so a text an older
// emitter wrote is never served.
//
// READABLE_SOURCES are the files whose code makes the readable passes' output; READABLE_VERSION is
// the sha256 of their contents, and `readable-version.test.ts` fails when it is stale. After a
// change to one of them, run `node packages/duc/scripts/readable-version.mjs --write`. The lowering
// is covered by the raw text in the key, the graphs by the closure, and the lifter and the graph
// format by their own versions, which the identity rules already move (DEC-DUC-FORMAT-001).

import { createHash } from "node:crypto";
import { ts } from "ts-morph";
import { GRAPH_FORMAT_VERSION } from "./root.js";
import { LIFTER_VERSION } from "./store.js";

/** The file beside a project's registry where `yakcc init` writes the seed's readable texts. */
export const READABLE_SEED_FILE = "readable-seed.json";

/** The files, in `packages/duc/src`, whose code makes the readable passes' output. */
export const READABLE_SOURCES = [
  "base-set.ts",
  "branch-negation.ts",
  "by-meaning.ts",
  "emit-ts-inline.ts",
  "emit-ts-readable.ts",
  "emit-ts-strict.ts",
  "emit-ts-try.ts",
  "infer-types.ts",
  "params.ts",
  "value-names.ts",
] as const;

/** sha256 of READABLE_SOURCES' contents, in order (scripts/readable-version.mjs). */
export const READABLE_VERSION = "f72ea428aa4143ba40c36f3439f78a0df6de92f369ebaad9dcc861a53d219ee3";

/**
 * The key of a root's readable text: what the readable passes read (the root's name, the raw
 * lowering, the stored functions they check against, the closure) and what they are (their sources'
 * version, the lifter's, the graph format's, TypeScript's). The same key, the same text.
 */
export function readableKey(name: string, raw: string, stored: unknown, closure: unknown): string {
  return createHash("sha256")
    .update(
      [
        "readable strict",
        READABLE_VERSION,
        String(LIFTER_VERSION),
        String(GRAPH_FORMAT_VERSION),
        ts.version,
        name,
        raw,
        JSON.stringify(stored),
        JSON.stringify(closure),
      ].join("\0"),
    )
    .digest("hex");
}
