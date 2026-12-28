// SPDX-License-Identifier: Apache-2.0
//
// strict-fallback.mjs: the one strict check every reader of `--strict` uses (the steward, #1667
// 12-28 19:45). `yakcc emit --strict` writes the readable text where `tsc --strict` types it (its
// generic exports written as overloads where needed); where the checker refuses it, it writes a
// fallback (the text without its joins written as returns, typed `any` where the checker needs,
// or the emitter's) and says so on a line of its own. A fallback is a strict refusal: what the
// seed holds and a fetch writes for that root is not the readable text. emit-check.mjs,
// readable.mjs and fetch-is-emit.mjs read the line here and count it the same way.

/** The line `yakcc emit --strict` writes where its text is a fallback (cli's emit.ts). */
export const STRICT_FALLBACK = /^strict fallback: (.*)$/m;

/** The checker's reason, where `output` (emit's stdout and stderr) says the text is a fallback. */
export function strictFallback(output) {
  return output.match(STRICT_FALLBACK)?.[1];
}

/**
 * The pack's roots whose strict text is a fallback, recorded at what the check reads (the
 * steward's 19:45: recorded at whatever it reads, the bar flipped to 0 when it is 0). A root that
 * falls back and is not here, or one here that no longer does, fails fetch-is-emit.
 * - @nodii/retry's `applyJitter`: its `switch` falls off the end for a strategy the type
 *   excludes, so the join it returns is `number | undefined` against `d: number` (TS2322); the
 *   text without the joins types it, `any` on the join.
 */
export const EXPECTED_STRICT_FALLBACKS = ["@nodii/retry/dist/jitter.js#applyJitter"];
