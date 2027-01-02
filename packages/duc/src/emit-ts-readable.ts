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
  BUDGET_SAID,
  LiftBackError,
  type StoredFunction,
  type StoredStatement,
  constAtLoad,
  destructuredParameters,
  inlineSingleUse,
  keepStatements,
  liftBack,
  passesToEnd,
  readableBudgetSpent,
  statementsLiftBack,
  storedStatementsOf,
  superAsThis,
  tryReturns,
  unbudgeted,
  undoDrift,
  valuesWrittenIn,
  withEmitted,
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
 * with each generic export's body under an implementation signature (genericsImplemented), then
 * the text without the joins written as returns and updates to a name (inlineSingleUse's
 * `joins: false`), then the emitter's, is the one written. The result must lift back to the
 * stored graphs (liftBack, statementsLiftBack), or this throws LiftBackError.
 */
export function readableText(
  text: string,
  path: string,
  stored: StoredFunction[],
  strict: boolean,
  report?: StrictReport,
): string {
  // The declarations a root's record gives (DEC-CONTRACT-DECLARATIONS-001), written above the
  // code, are no function's graph: the passes read the code without them, and the checker reads
  // them with it.
  const split = leadingDeclarations(text);
  // A module's statements as stored, which the written statements are checked against
  // (statementsLiftBack); carried apart, as the passes below filter the list of functions.
  const statements = storedStatementsOf(stored);
  if (split === undefined)
    return readableCode(text, path, stored, strict, (t) => t, report, statements);
  const declarations = declarationsIndented(split.declarations);
  const put = (t: string): string => withDeclarations(t, declarations);
  return put(readableCode(split.code, path, stored, strict, put, report, statements));
}

/**
 * What `--strict` wrote (the steward, #1667 12-28 19:45: a fallback is a strict refusal, counted
 * as one by every check that reads `--strict`). `fallback` is set, to the checker's error on the
 * readable text, where `tsc --strict` refused the readable text (and its generic exports written
 * as overloads) and the text written is one of the fallbacks: the text without its joins written
 * as returns, or the emitter's.
 */
export interface StrictReport {
  fallback?: string;
  /** Set where the readable passes stopped at their budget (LIFT_BUDGET): what they had kept. */
  budget?: string;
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

/**
 * A declarations block with each declaration's lines after its first indented from column 0 by
 * two spaces a level (#2348, lane:c's edge 8 of 12-29). A package's `.d.ts` often declares its
 * types inside a namespace, so the text the record gives keeps that depth: `interface
 * BytesOptions {` at column 0 and its members at 8. A declaration's closing line sets level 0, the
 * least indented line between sets level 1, and each further step of that size is another level;
 * what is left over (a doc comment's ` *`) is kept. A declaration with a string or template that
 * spans lines is kept as it is.
 */
export function declarationsIndented(declarations: string): string {
  const sf = ts.createSourceFile("d.ts", declarations, ts.ScriptTarget.Latest, true);
  const edits: { pos: number; end: number; text: string }[] = [];
  for (const st of sf.statements) {
    let spans = false;
    const visit = (n: ts.Node): void => {
      if (
        (ts.isStringLiteral(n) ||
          ts.isNoSubstitutionTemplateLiteral(n) ||
          ts.isTemplateLiteralTypeNode(n) ||
          ts.isTemplateExpression(n)) &&
        n.getText(sf).includes("\n")
      )
        spans = true;
      ts.forEachChild(n, visit);
    };
    visit(st);
    if (spans) continue;
    const text = st.getText(sf);
    const lines = text.split("\n");
    if (lines.length < 3) continue;
    const indent = (l: string): number => l.length - l.trimStart().length;
    const base = indent(lines[lines.length - 1] as string);
    const inner = lines.slice(1, -1).filter((l) => l.trim() !== "");
    if (inner.some((l) => indent(l) < base)) continue;
    const step = Math.min(...inner.map((l) => indent(l) - base));
    if (!(step > 0) || (base === 0 && step === 2)) continue;
    const out = lines.map((l, i) => {
      if (i === 0 || l.trim() === "") return i === 0 ? l : "";
      const d = indent(l) - base;
      return `${" ".repeat(2 * Math.floor(d / step) + (d % step))}${l.trimStart()}`;
    });
    edits.push({ pos: st.getStart(sf), end: st.getEnd(), text: out.join("\n") });
  }
  let result = declarations;
  for (const e of edits.reverse())
    result = `${result.slice(0, e.pos)}${e.text}${result.slice(e.end)}`;
  return result;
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
  given: StoredFunction[],
  strict: boolean,
  withTypes: (text: string) => string,
  report?: StrictReport,
  statements: readonly StoredStatement[] = [],
): string {
  // A function read from an older graph format is held to what the emitter's text of it lifts to.
  const stored = withEmitted(text, given);
  // A definition its module binds (storedFunctions) is checked as stored only where that check
  // agrees with the one its module's statements get (statementsLiftBack): where the text written
  // without it already lifts back to its stored graph. There the typed check can only let more of
  // its values be written in (react-native-uuid's md5, its operands typed by its contract); where
  // it does not agree (the function read out of its module statement's context, magic-bytes'
  // filetypename), the text is written as before. So it refuses nothing the text passed before.
  const bound = stored.filter((s) => s.bound === true);
  if (bound.length === 0)
    return readableChecked(text, path, stored, strict, withTypes, report, stored, statements);
  const free = stored.filter((s) => s.bound !== true);
  const baseReport: StrictReport = {};
  // A try is written with its returns where that lifts back to any stored function, bound ones
  // included (tryReturns): semver-ts's `parse`, bound, lifts back only from its returns (#1667).
  const base = readableChecked(text, path, free, strict, withTypes, baseReport, stored, statements);
  const said = (from: StrictReport): void => {
    if (report === undefined) return;
    if (from.fallback !== undefined) report.fallback = from.fallback;
    if (from.budget !== undefined) report.budget = from.budget;
  };
  const agree = bound.filter((s) => liftsBack(base, [s]));
  if (agree.length === 0) {
    said(baseReport);
    return base;
  }
  const typedReport: StrictReport = {};
  try {
    const typed = readableChecked(
      text,
      path,
      [...free, ...agree],
      strict,
      withTypes,
      typedReport,
      [...free, ...agree],
      statements,
    );
    // Both texts lift back; the typed one is taken only where it writes no more code lines
    // (email-validator's editDistance keeps a `let` copy under the typed check), and no more of
    // the emitter's names (@qixian.cs/path-to-regexp's parse: a `const key` written inside a loop
    // took the source's name from the `let key` around it, 75 to 81).
    if (codeLines(typed) > codeLines(base) || emitterNames(typed) > emitterNames(base)) {
      said(baseReport);
      return base;
    }
    said(typedReport);
    return typed;
  } catch (e) {
    if (!(e instanceof LiftBackError) || !agree.some((s) => s.name === e.fn)) throw e;
    said(baseReport);
    return base;
  }
}

/** How many of the emitter's names (`$v3`, `$n1_v2`, `$v4$`) a text has, each counted once. */
function emitterNames(text: string): number {
  return new Set(text.match(/\$(?:n\d+_)*v\d+\$?/g) ?? []).size;
}

/** Lines that are neither blank nor only a comment. */
function codeLines(text: string): number {
  return text.split("\n").filter((l) => l.trim() !== "" && !/^\s*(\/\/|\/\*|\*)/.test(l)).length;
}

function readableChecked(
  text: string,
  path: string,
  stored: StoredFunction[],
  strict: boolean,
  withTypes: (text: string) => string,
  report?: StrictReport,
  tryStored: StoredFunction[] = stored,
  statements: readonly StoredStatement[] = [],
): string {
  const raw = tryReturns(text, tryStored, statements);
  // Values read twice are named last (namedValues): a name changes no graph, and the passes
  // before read the emitter's names.
  const readable = (joins: boolean): string =>
    destructuredParameters(
      namedValues(
        constAtLoad(
          keepStatements(
            undoDrift(
              tryReturns(
                inlineSingleUse(superAsThis(text), { joins, stored }),
                tryStored,
                statements,
              ),
              raw,
              stored,
            ).text,
            raw,
            stored,
          ),
          raw,
          stored,
        ),
      ),
      stored,
    );
  // The passes run to their end, not stopped at their budget, where a function lifts back only
  // from what they write: one the emitter's own text does not lift back (semver's `satisfies`), or
  // one that a text they stopped at the budget does not.
  const whole = !liftsBack(raw, stored);
  const passed = (joins: boolean): string => {
    const t = whole ? passesToEnd(() => readable(joins)) : readable(joins);
    return readableBudgetSpent() && !liftsBack(t, stored) ? unbudgeted(() => readable(joins)) : t;
  };
  // Then each stored function's values its contract leaves unordered, written in together; then
  // the values read once that are left are named too (a value named before is not written in).
  const inlined = namedValues(valuesWrittenIn(passed(true), stored), true);
  if (readableBudgetSpent() && report !== undefined) report.budget = BUDGET_SAID;
  let final = inlined;
  if (strict) {
    // Where the checker cannot type the text, the text without the joins rewritten (a join's value
    // given back to a typed parameter may not be of its type, which a `let` the checker would
    // declare `any`), then the emitter's.
    // The first `readables` candidates are the readable text; any after them is a fallback, and
    // `report` says so with the checker's error on the first.
    const typed = (texts: readonly (() => string)[], readables: number): string => {
      let first: StrictTypeScriptError | undefined;
      for (const [i, t] of texts.entries())
        try {
          const out = withoutTypes(strictTypeScript(withTypes(t()), path));
          if (i >= readables && report !== undefined)
            report.fallback = (first as StrictTypeScriptError).message;
          return out;
        } catch (e) {
          if (!(e instanceof StrictTypeScriptError)) throw e;
          first ??= e;
        }
      const out = withoutTypes(strictTypeScript(withTypes(raw), path));
      if (report !== undefined) report.fallback = (first as StrictTypeScriptError).message;
      return out;
    };
    const withoutTypes = (t: string): string =>
      withTypes(t) === t ? t : (leadingDeclarations(t)?.code ?? t);
    final = typed([() => inlined, () => genericsImplemented(inlined), () => passed(false)], 2);
  }
  liftBack(final, stored);
  statementsLiftBack(final, raw, stored, statements);
  return markersOmitted(final, raw);
}

/** Whether each stored function lifts back from the text (liftBack). */
function liftsBack(text: string, stored: readonly StoredFunction[]): boolean {
  try {
    liftBack(text, stored);
    return true;
  } catch (e) {
    if (e instanceof LiftBackError) return false;
    throw e;
  }
}

/**
 * Each exported generic function with a body and no overloads, written as its declared signature
 * (an overload) and an implementation signature that types its parameters and result `unknown`, as
 * its contract does (#2348, the miss stated on #2763): `--strict` cannot check a body against a
 * generic result it builds from a value of the type parameter's bound (parse-ms's
 * `return parseNumber(milliseconds);` for `TimeComponents<T>`), and TypeScript's own idiom for that
 * is the overload. Callers see the declared signature only. Parameter names, `?` and `...` are kept;
 * the text is the same where there is none.
 */
export function genericsImplemented(text: string): string {
  const sf = ts.createSourceFile("g.ts", text, ts.ScriptTarget.Latest, true);
  const count = new Map<string, number>();
  // Exported by its own `export` or by an `export { … }` list, as the emitter writes the roots.
  const listed = new Set<string>();
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name !== undefined)
      count.set(st.name.text, (count.get(st.name.text) ?? 0) + 1);
    if (ts.isExportDeclaration(st) && st.moduleSpecifier === undefined && st.exportClause)
      if (ts.isNamedExports(st.exportClause))
        for (const e of st.exportClause.elements) listed.add((e.propertyName ?? e.name).text);
  }
  // Each: the end of the declared head, where the body starts, and what goes between.
  const edits: { headEnd: number; bodyStart: number; text: string }[] = [];
  for (const st of sf.statements) {
    if (!ts.isFunctionDeclaration(st) || st.name === undefined || st.body === undefined) continue;
    if (st.typeParameters === undefined || count.get(st.name.text) !== 1) continue;
    const exported = (ts.getCombinedModifierFlags(st) & ts.ModifierFlags.Export) !== 0;
    if (!exported && !listed.has(st.name.text)) continue;
    // An overload declares no default value: a function with one keeps its form.
    if (st.parameters.some((p) => p.initializer !== undefined || !ts.isIdentifier(p.name)))
      continue;
    const params = st.parameters.map((p) => {
      const name = (p.name as ts.Identifier).text;
      if (p.dotDotDotToken !== undefined) return `...${name}: unknown[]`;
      return `${name}${p.questionToken === undefined ? "" : "?"}: unknown`;
    });
    const start = st.getStart(sf);
    const bodyStart = st.body.getStart(sf);
    const head = text.slice(start, bodyStart).trimEnd();
    const modifiers = head.slice(0, head.indexOf("function"));
    edits.push({
      headEnd: start + head.length,
      bodyStart,
      text: `;\n${modifiers}function ${st.name.text}(${params.join(", ")}): unknown `,
    });
  }
  let out = text;
  for (const e of edits.reverse())
    out = `${out.slice(0, e.headEnd)}${e.text}${out.slice(e.bodyStart)}`;
  return out;
}

/**
 * The name a top-level statement binds, where the shave's marker may stand by it: a `const` or `let`
 * of one name (the lifter writes a module's binding `let X;` and the readable text may write it
 * `const X = …`), or a named function or class declaration; of a function's overloads, the first.
 */
function markable(st: ts.Statement, previous: ts.Statement | undefined): string | undefined {
  if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name !== undefined) {
    const overload =
      ts.isFunctionDeclaration(st) &&
      previous !== undefined &&
      ts.isFunctionDeclaration(previous) &&
      previous.name?.text === st.name.text;
    return overload ? undefined : st.name.text;
  }
  if (!ts.isVariableStatement(st)) return undefined;
  const list = st.declarationList;
  if ((list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0) return undefined;
  const [d, ...more] = list.declarations;
  return d !== undefined && more.length === 0 && ts.isIdentifier(d.name) ? d.name.text : undefined;
}

/** `void 0;`, the statement the shave's marker lifts from. */
const isMarker = (st: ts.Statement): boolean =>
  ts.isExpressionStatement(st) &&
  ts.isVoidExpression(st.expression) &&
  ts.isNumericLiteral(st.expression.expression) &&
  st.expression.expression.text === "0";

/** A run of the shave's markers, each on its own line, by the binding it stands next to. */
interface MarkerRun {
  /** The binding's name and the side of it the run stands on. */
  readonly key: string;
  readonly count: number;
  /** The span the run's omission takes out. */
  readonly start: number;
  readonly end: number;
}

/**
 * The runs of the shave's statement marker `text` writes at its top level: one `void 0;` or more,
 * each on its own line, keyed by the binding the run directly precedes (`before:X`), or else the
 * binding it directly follows (`after:X`). A run by no binding, or one that a name keys twice, is
 * not counted.
 */
function markerRuns(text: string): Map<string, MarkerRun> {
  const sf = ts.createSourceFile("m.ts", text, ts.ScriptTarget.Latest, true);
  const list = sf.statements;
  const out = new Map<string, MarkerRun>();
  const twice = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    if (!isMarker(list[i] as ts.Statement)) continue;
    let k = i;
    while (k + 1 < list.length && isMarker(list[k + 1] as ts.Statement)) k++;
    const count = k - i + 1;
    const [first, last] = [list[i] as ts.Statement, list[k] as ts.Statement];
    const [prev, next] = [list[i - 1], list[k + 1]];
    const nextName = next !== undefined ? markable(next, last) : undefined;
    const prevName = prev !== undefined ? markable(prev, list[i - 2]) : undefined;
    let run: MarkerRun | undefined;
    if (next !== undefined && nextName !== undefined) {
      const [start, end] = [first.getStart(sf), next.getStart(sf)];
      if (text.slice(start, end) === "void 0;\n".repeat(count))
        run = { key: `before:${nextName}`, count, start, end };
    } else if (prev !== undefined && prevName !== undefined) {
      const [start, end] = [prev.getEnd(), last.getEnd()];
      if (text.slice(start, end) === "\nvoid 0;".repeat(count))
        run = { key: `after:${prevName}`, count, start, end };
    }
    i = k;
    if (run === undefined) continue;
    if (out.has(run.key)) twice.add(run.key);
    out.set(run.key, run);
  }
  for (const key of twice) out.delete(key);
  return out;
}

/**
 * The shave's statement markers put back (the undo of markersOmitted): for each run `runs` keys,
 * `count` lines of `void 0;` before the top-level binding it names (`before:X`) or after it
 * (`after:X`).
 */
export function markersRestored(text: string, runs: ReadonlyMap<string, number>): string {
  const sf = ts.createSourceFile("r.ts", text, ts.ScriptTarget.Latest, true);
  const list = sf.statements;
  let out = text;
  for (let i = list.length - 1; i >= 0; i--) {
    const st = list[i] as ts.Statement;
    const name = markable(st, list[i - 1]);
    if (name === undefined) continue;
    const after = runs.get(`after:${name}`);
    if (after !== undefined)
      out = `${out.slice(0, st.getEnd())}${"\nvoid 0;".repeat(after)}${out.slice(st.getEnd())}`;
    const before = runs.get(`before:${name}`);
    if (before !== undefined) {
      const at = st.getStart(sf);
      out = `${out.slice(0, at)}${"void 0;\n".repeat(before)}${out.slice(at)}`;
    }
  }
  return out;
}

/**
 * The text without the shave's statement marker (the steward, #1667 12-27 08:45 and 12-31 17:40):
 * the shave stores a module's bindings with a `void 0;` statement, so that a function-bound one lifts
 * as a statement and not as a function atom (#2128). The emitter's text `raw` writes those markers
 * in runs by the bindings, before one or after a root's function written where its statement was
 * (cidr-regex's `v4`, typescript-slugify's `slugify`). The markers stay in the graph and leave the
 * text: each run `text` writes by a binding where `raw` writes the same run is omitted, and the
 * undo (markersRestored) puts back every run `raw` keys. Kept only where that undo gives back
 * `text` byte for byte, the text liftBack and statementsLiftBack checked; otherwise `text` as it
 * is.
 */
export function markersOmitted(text: string, raw: string): string {
  const marked = markerRuns(raw);
  if (marked.size === 0) return text;
  const counts = new Map([...marked].map(([key, run]) => [key, run.count]));
  let out = text;
  for (const [key, at] of [...markerRuns(text)].sort((a, b) => b[1].start - a[1].start))
    if (marked.get(key)?.count === at.count) out = out.slice(0, at.start) + out.slice(at.end);
  return markersRestored(out, counts) === text ? out : text;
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
