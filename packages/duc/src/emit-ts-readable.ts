// SPDX-License-Identifier: Apache-2.0
//
// emit-ts-readable.ts: the TypeScript a user receives from a closure (#2348, the steward 12-25
// 19:45 on #1667). `yakcc emit --target ts` and `yakcc_get_module` both write this, through this
// one function, so a fetch writes the bytes emit writes. Until 12-25 the fetch wrote the raw
// lowering (one temporary per call) and every readability measure read a text no fetch delivered.

import { ts } from "ts-morph";
import type { GraphClosure } from "./emit-closure.js";
import { emitClosure, storedFunctions } from "./emit-closure.js";
import {
  type StoredFunction,
  constAtLoad,
  destructuredParameters,
  inlineSingleUse,
  keepStatements,
  liftBack,
  statementsLiftBack,
  tryReturns,
  undoDrift,
} from "./emit-ts-inline.js";
import { StrictTypeScriptError, strictTypeScript } from "./emit-ts-strict.js";
import { namedValues } from "./value-names.js";

/**
 * A lowered TypeScript file made readable (#2348): each single-use value written where it is used
 * (inlineSingleUse), checked against the stored graphs before anything is written:
 * - a try statement's blocks return as they did where it was lifted from (tryReturns);
 * - a function whose readable rewrites drifted from its stored graph is written as the emitter
 *   wrote it (undoDrift);
 * - where the module's statements drifted, they are written as the emitter wrote them, its
 *   functions kept readable (keepStatements);
 * - a module binding given its value once at load is written `const X = value;` (constAtLoad).
 * With `strict`, no `any` (strictTypeScript); where the checker cannot type the text, the text
 * without the joins written as returns and updates to a name (inlineSingleUse's `joins: false`),
 * then the emitter's, is the one written. The result must lift back to the
 * stored graphs (liftBack, statementsLiftBack), or this throws LiftBackError.
 */
export function readableText(
  text: string,
  path: string,
  stored: StoredFunction[],
  strict: boolean,
): string {
  // The declarations a root's record gives (DEC-CONTRACT-DECLARATIONS-001), written above the
  // code, are no function's graph: the passes read the code without them, and the checker reads
  // them with it.
  const split = leadingDeclarations(text);
  if (split === undefined) return readableCode(text, path, stored, strict, (t) => t);
  const put = (t: string): string => withDeclarations(t, split.declarations);
  return put(readableCode(split.code, path, stored, strict, put));
}

/**
 * A text's type declarations written as one block after its header comments, before any code:
 * the block, and the text without it. Undefined where it has none.
 */
export function leadingDeclarations(
  text: string,
): { declarations: string; code: string } | undefined {
  const sf = ts.createSourceFile("d.ts", text, ts.ScriptTarget.Latest, true);
  const block: ts.Statement[] = [];
  for (const st of sf.statements) {
    if (!ts.isTypeAliasDeclaration(st) && !ts.isInterfaceDeclaration(st)) break;
    block.push(st);
  }
  const first = block[0];
  const last = block[block.length - 1];
  if (first === undefined || last === undefined) return undefined;
  const start = first.getStart(sf);
  const end = last.getEnd();
  return {
    declarations: text.slice(start, end),
    code: `${text.slice(0, start)}${text.slice(end).replace(/^\n+/, "")}`,
  };
}

/** A text with a declarations block written after its header comments. */
function withDeclarations(text: string, declarations: string): string {
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length && /^\/\//.test(lines[i] as string)) i++;
  while (i < lines.length && (lines[i] as string).trim() === "") i++;
  return [...lines.slice(0, i), declarations, "", ...lines.slice(i)].join("\n");
}

function readableCode(
  text: string,
  path: string,
  stored: StoredFunction[],
  strict: boolean,
  withTypes: (text: string) => string,
): string {
  const raw = tryReturns(text, stored);
  // Values read twice are named last (namedValues): a name changes no graph, and the passes
  // before read the emitter's names.
  const readable = (joins: boolean): string =>
    destructuredParameters(
      namedValues(
        constAtLoad(
          keepStatements(
            undoDrift(tryReturns(inlineSingleUse(text, { joins, stored }), stored), raw, stored)
              .text,
            raw,
            stored,
          ),
          raw,
          stored,
        ),
      ),
      stored,
    );
  const inlined = readable(true);
  let final = inlined;
  if (strict) {
    // Where the checker cannot type the text, the text without the joins rewritten (a join's value
    // given back to a typed parameter may not be of its type, which a `let` the checker would
    // declare `any`), then the emitter's.
    const typed = (texts: readonly (() => string)[]): string => {
      for (const t of texts)
        try {
          return withoutTypes(strictTypeScript(withTypes(t()), path));
        } catch (e) {
          if (!(e instanceof StrictTypeScriptError)) throw e;
        }
      return withoutTypes(strictTypeScript(withTypes(raw), path));
    };
    const withoutTypes = (t: string): string =>
      withTypes(t) === t ? t : (leadingDeclarations(t)?.code ?? t);
    final = typed([() => inlined, () => readable(false)]);
  }
  liftBack(final, stored);
  statementsLiftBack(final, raw, stored);
  return final;
}

/**
 * The text with each name of an `export { a, b };` line written `export` on its own top-level
 * declaration (`export function a(…)`, `export const b = …`), as a person writes a module (the
 * steward, #2348 12-26 13:20: of the sessions that fetched and changed the root, every one added
 * this). The roots alone are exported, as before; a name with no such declaration (or exported as
 * another) stays in the line. An export is no part of any function's graph.
 */
export function exportedInPlace(text: string): string {
  let out = text;
  for (const m of [...text.matchAll(/^export \{ ([^}]*) \};\n?/gm)]) {
    const left: string[] = [];
    for (const name of (m[1] ?? "").split(",").map((n) => n.trim())) {
      const n = name.replace(/\$/g, "\\$");
      // Every top-level line declaring it: a function's overload signatures with its body, which
      // TypeScript has all exported or none (TS2383).
      const decl = new RegExp(
        `^(?=(?:async )?function\\*? ${n}(?![\\w$])|(?:const|let|class) ${n}(?![\\w$]))`,
        "gm",
      );
      if (!/^[A-Za-z_$][\w$]*$/.test(name) || !decl.test(out)) left.push(name);
      else out = out.replace(decl, "export ");
    }
    out = out.replace(m[0], left.length > 0 ? `export { ${left.join(", ")} };\n` : "");
  }
  return out;
}

/**
 * A closure's TypeScript as a user receives it: emitClosure's files, each `.ts` made readable
 * (readableText) against its own stored functions, its roots exported where they are declared
 * (exportedInPlace). Throws as readableText does.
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
          contents: exportedInPlace(
            readableText(
              f.contents,
              f.path,
              storedFunctions(f.from ?? closure),
              options.strict === true,
            ),
          ),
        }
      : f,
  );
}
