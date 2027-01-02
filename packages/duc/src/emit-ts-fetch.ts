// SPDX-License-Identifier: Apache-2.0
//
// emit-ts-fetch.ts: what `yakcc_get_module` writes when the strict readable text cannot be had (the
// steward, #1667 12-26 17:45, the fetch's ladder). A fetch refuses only what does not mean what the
// registry holds; everything else degrades, and says so. Built on readableText, unchanged: where the
// strict text is made, a fetch writes exactly what `yakcc emit --strict` writes, and the seed's
// texts (keyed by READABLE_VERSION) still serve. This file is not one of READABLE_SOURCES: it makes
// no readable text of its own.

import {
  type StoredFunction,
  liftBack,
  statementsLiftBack,
  storedStatementsOf,
  tryReturns,
  withEmitted,
} from "./emit-ts-inline.js";
import { type StrictReport, readableText } from "./emit-ts-readable.js";
import { StrictTypeScriptError } from "./emit-ts-strict.js";

/**
 * Rung 2: the strict readable text, as `yakcc emit --strict` writes it; where `tsc --strict` refuses
 * every form of it, the readable text without the declared types it could not check (what `yakcc
 * emit` without `--strict` writes), with the checker's diagnostic as `unchecked`. Either lifts back
 * to the stored graphs (readableText checks it), or this throws LiftBackError.
 */
export function readableFetchText(
  text: string,
  path: string,
  stored: StoredFunction[],
  undeclared?: string,
): {
  readonly text: string;
  readonly unchecked?: string;
  readonly undeclared?: string;
  readonly budget?: string;
} {
  const report: StrictReport = {};
  const said = <T extends object>(made: T): T & { budget?: string } =>
    report.budget === undefined ? made : { ...made, budget: report.budget };
  return said(fetchText(text, path, stored, report, undeclared));
}

function fetchText(
  text: string,
  path: string,
  stored: StoredFunction[],
  report: StrictReport,
  undeclared?: string,
): { readonly text: string; readonly unchecked?: string; readonly undeclared?: string } {
  try {
    return { text: readableText(text, path, stored, true, report) };
  } catch (e) {
    if (!(e instanceof StrictTypeScriptError)) throw e;
    // A surface from a declarations record the body does not type-check against: the text as its
    // contracts type it, as `yakcc emit --strict` writes it (DEC-CONTRACT-DECLARATIONS-001 point 6).
    if (undeclared !== undefined)
      try {
        return {
          text: readableText(undeclared, path, stored, true, report),
          undeclared: e.message,
        };
      } catch (e2) {
        if (!(e2 instanceof StrictTypeScriptError)) throw e2;
        return {
          text: readableText(undeclared, path, stored, false, report),
          unchecked: e2.message,
        };
      }
    return { text: readableText(text, path, stored, false, report), unchecked: e.message };
  }
}

/**
 * Rung 3: the emitter's own text, checked to lift back to the stored graphs: what a fetch writes when
 * the readable text is not ready within its budget. Its try statements return as they did where
 * they were lifted from (tryReturns), as readableText's own fallback writes them. Throws
 * LiftBackError where it does not lift back.
 */
export function emitterFetchText(text: string, given: StoredFunction[]): string {
  // A definition its module binds (storedFunctions' `bound`) is checked here as its module's
  // statement, by statementsLiftBack, as it was before #2912: read out of that statement's context
  // (an arrow's `this`, a name bound around it) it may lift to another graph, and readableCode adds
  // it to its check only where it agrees. Checking it alone refused the floor of 17 of the 252
  // pinned roots whose text had not changed (the steward, #1667 01-01 03:51).
  const stored = withEmitted(
    text,
    given.filter((s) => s.bound !== true),
  );
  const raw = tryReturns(text, stored, storedStatementsOf(given));
  liftBack(raw, stored);
  statementsLiftBack(raw, raw, stored);
  return raw;
}
