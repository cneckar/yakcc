// SPDX-License-Identifier: Apache-2.0
//
// emit-ts-readable.ts: the TypeScript a user receives from a closure (#2348, the steward 12-25
// 19:45 on #1667). `yakcc emit --target ts` and `yakcc_get_module` both write this, through this
// one function, so a fetch writes the bytes emit writes. Until 12-25 the fetch wrote the raw
// lowering (one temporary per call) and every readability measure read a text no fetch delivered.

import type { GraphClosure } from "./emit-closure.js";
import { emitClosure, storedFunctions } from "./emit-closure.js";
import {
  type StoredFunction,
  inlineSingleUse,
  keepStatements,
  liftBack,
  statementsLiftBack,
  tryReturns,
  undoDrift,
} from "./emit-ts-inline.js";
import { StrictTypeScriptError, strictTypeScript } from "./emit-ts-strict.js";

/**
 * A lowered TypeScript file made readable (#2348): each single-use value written where it is used
 * (inlineSingleUse), checked against the stored graphs before anything is written:
 * - a try statement's blocks return as they did where it was lifted from (tryReturns);
 * - a function whose readable rewrites drifted from its stored graph is written as the emitter
 *   wrote it (undoDrift);
 * - where the module's statements drifted, they are written as the emitter wrote them, its
 *   functions kept readable (keepStatements).
 * With `strict`, no `any` (strictTypeScript); where the checker cannot type an inlined expression it
 * could type as a named value, the named text is the one written. The result must lift back to the
 * stored graphs (liftBack, statementsLiftBack), or this throws LiftBackError.
 */
export function readableText(
  text: string,
  path: string,
  stored: StoredFunction[],
  strict: boolean,
): string {
  const raw = tryReturns(text, stored);
  const drifted = undoDrift(tryReturns(inlineSingleUse(text), stored), raw, stored).text;
  const inlined = keepStatements(drifted, raw, stored);
  let final = inlined;
  if (strict)
    try {
      final = strictTypeScript(inlined, path);
    } catch (e) {
      if (!(e instanceof StrictTypeScriptError)) throw e;
      final = strictTypeScript(raw, path);
    }
  liftBack(final, stored);
  statementsLiftBack(final, raw, stored);
  return final;
}

/**
 * A closure's TypeScript as a user receives it: emitClosure's files, each `.ts` made readable
 * (readableText) against its own stored functions. Throws as readableText does.
 */
export function readableTypeScript(
  closure: GraphClosure,
  options: { readonly name?: string; readonly strict?: boolean } = {},
): ReturnType<typeof emitClosure> {
  const files = emitClosure(
    closure,
    "ts",
    options.name !== undefined ? { name: options.name } : {},
  );
  return files.map((f) =>
    f.path.endsWith(".ts") && typeof f.contents === "string"
      ? {
          ...f,
          contents: readableText(
            f.contents,
            f.path,
            storedFunctions(f.from ?? closure),
            options.strict === true,
          ),
        }
      : f,
  );
}
