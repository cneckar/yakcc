// SPDX-License-Identifier: Apache-2.0
/**
 * Which function a session wrote for a lookup, if any (the steward, #1667 16:00 UTC 12-31): the
 * one a session's end may send to the commons as written instead of the lookup's candidates.
 *
 * A write is the session's code, not a contribution. Of a write made after a lookup with examples,
 * a function is taken only when all of these hold:
 * - it reproduces every one of the lookup's examples, each stating its result (`returns`) or that
 *   it throws, run in the lookup's own sandbox (`loadFunction`, `callMany`, `matchesReturns`);
 * - it is pure (`pureFunction`): not async or a generator, and everything it reads from outside
 *   itself is a global on a fixed list of pure ones (no `Math.random`, no `Date`, no I/O, no
 *   `globalThis`) or a top-level function or `const` of the same write that is pure in turn; it
 *   assigns nothing outside itself.
 * The text sent is that function with only the top-level helpers it reaches, so a second function
 * of the same file is not in it.
 */
import { ts } from "ts-morph";
import { callMany, loadFunction, matchesReturns } from "./behavior.js";

/** A lookup's example: arguments, and the result it states or that it throws. */
export interface StatedExample {
  readonly args: readonly unknown[];
  readonly returns?: unknown;
  readonly throws?: boolean;
}

/** Whether every example states what it expects (a result or a throw), and there is one. */
export function examplesStateResults(examples: readonly StatedExample[]): boolean {
  return (
    examples.length > 0 &&
    examples.every((e) => Array.isArray(e.args) && ("returns" in e || e.throws === true))
  );
}

/** Globals a pure function may read. Every other free name makes it impure. */
const PURE_GLOBALS: ReadonlySet<string> = new Set([
  "undefined",
  "NaN",
  "Infinity",
  "Math",
  "JSON",
  "Number",
  "String",
  "Boolean",
  "BigInt",
  "Symbol",
  "Array",
  "Object",
  "RegExp",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "decodeURIComponent",
  "encodeURI",
  "decodeURI",
  "Uint8Array",
  "Uint16Array",
  "Uint32Array",
  "Int8Array",
  "Int16Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "Uint8ClampedArray",
  "ArrayBuffer",
  "DataView",
  "TextEncoder",
  "TextDecoder",
]);

/** Members of a pure global that are not pure. */
const IMPURE_MEMBERS: ReadonlySet<string> = new Set(["Math.random"]);

interface TopLevel {
  readonly name: string;
  readonly node: ts.Node;
  readonly kind: "function" | "const" | "other";
  /** The function, for a `function` or a `const` bound to an arrow or function expression. */
  readonly fn?: ts.SignatureDeclaration;
  /** A variable's initializer. */
  readonly init?: ts.Expression;
}

function topLevels(file: ts.SourceFile): TopLevel[] {
  const out: TopLevel[] = [];
  for (const st of file.statements) {
    if (ts.isFunctionDeclaration(st) && st.name !== undefined) {
      out.push({ name: st.name.text, node: st, kind: "function", fn: st });
    } else if (ts.isVariableStatement(st)) {
      const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const init = d.initializer;
        const fn =
          init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
            ? init
            : undefined;
        out.push({
          name: d.name.text,
          node: st,
          kind: isConst ? "const" : "other",
          ...(fn !== undefined ? { fn } : {}),
          ...(init !== undefined ? { init } : {}),
        });
      }
    } else if (ts.isClassDeclaration(st) && st.name !== undefined) {
      out.push({ name: st.name.text, node: st, kind: "other" });
    }
  }
  return out;
}

/** The names a node declares inside itself (parameters, locals, inner functions, catch bindings). */
function declaredWithin(node: ts.Node): Set<string> {
  const names = new Set<string>();
  const bind = (n: ts.BindingName): void => {
    if (ts.isIdentifier(n)) names.add(n.text);
    else for (const e of n.elements) if (!ts.isOmittedExpression(e)) bind(e.name);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isBindingElement(n)) bind(n.name);
    if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) && n.name)
      names.add(n.name.text);
    if (ts.isClassDeclaration(n) && n.name) names.add(n.name.text);
    if (ts.isCatchClause(n) && n.variableDeclaration) bind(n.variableDeclaration.name);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return names;
}

/** An identifier that is a reference (not a declared name, a member name or a property key). */
function isReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (p === undefined) return true;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (
    (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) &&
    p.name === id
  )
    return false;
  if (ts.isShorthandPropertyAssignment(p)) return true;
  if (
    (ts.isParameter(p) ||
      ts.isVariableDeclaration(p) ||
      ts.isBindingElement(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isFunctionExpression(p) ||
      ts.isClassDeclaration(p)) &&
    p.name === id
  )
    return false;
  if (ts.isBindingElement(p) && p.propertyName === id) return false;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  if (ts.isTypeReferenceNode(p) || ts.isQualifiedName(p) || ts.isTypeQueryNode(p)) return false;
  if (
    ts.isTypeAliasDeclaration(p) ||
    ts.isInterfaceDeclaration(p) ||
    ts.isTypeParameterDeclaration(p)
  )
    return false;
  if (ts.isPropertySignature(p) || ts.isMethodSignature(p)) return false;
  return true;
}

/** Whether `id` is inside a type position (an annotation), which runs nothing. */
function inType(id: ts.Node): boolean {
  for (let n: ts.Node | undefined = id.parent; n !== undefined; n = n.parent) {
    if (ts.isTypeNode(n)) return true;
    if (ts.isStatement(n) || ts.isFunctionLike(n)) return false;
  }
  return false;
}

/**
 * Whether the top-level function `name` of `code` is pure, as this module's header says, and the
 * top-level declarations it reaches (its helpers), in source order.
 */
export function pureFunction(
  code: string,
  name: string,
): { pure: true; helpers: string[] } | { pure: false; why: string } {
  const file = ts.createSourceFile("w.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const tops = new Map(topLevels(file).map((t) => [t.name, t]));
  const seen = new Set<string>();
  const check = (t: TopLevel): string | undefined => {
    if (seen.has(t.name)) return undefined;
    seen.add(t.name);
    if (t.kind === "other") return `${t.name} is a let, var or class: state outside the function`;
    // A top-level const that is not a function is read only as a primitive: an array or an object
    // could be changed through a method (`push`), which this check cannot follow.
    if (t.fn === undefined && !primitiveLiteral(t.init))
      return `${t.name} is a top-level value that is not a primitive: state outside the function`;
    const body: ts.Node = t.fn ?? t.node;
    if (t.fn !== undefined) {
      const mods = ts.canHaveModifiers(t.fn) ? (ts.getModifiers(t.fn) ?? []) : [];
      if (mods.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return `${t.name} is async`;
      if ((ts.isFunctionDeclaration(t.fn) || ts.isFunctionExpression(t.fn)) && t.fn.asteriskToken)
        return `${t.name} is a generator`;
    }
    const local = declaredWithin(body);
    let why: string | undefined;
    const visit = (n: ts.Node): void => {
      if (why !== undefined) return;
      if (n.kind === ts.SyntaxKind.ThisKeyword && t.fn !== undefined && !ts.isArrowFunction(t.fn)) {
        // `this` inside the function's own scope is the caller's: not pure.
        why = `${t.name} reads this`;
        return;
      }
      if (ts.isAwaitExpression(n) || ts.isYieldExpression(n)) {
        why = `${t.name} awaits or yields`;
        return;
      }
      if (ts.isIdentifier(n) && isReference(n) && !inType(n)) {
        const id = n.text;
        if (!local.has(id)) {
          const top = tops.get(id);
          if (top !== undefined) {
            const w = check(top);
            if (w !== undefined) why = w;
          } else if (!PURE_GLOBALS.has(id)) {
            why = `${t.name} reads ${id}, outside it`;
          } else if (
            ts.isPropertyAccessExpression(n.parent) &&
            n.parent.expression === n &&
            IMPURE_MEMBERS.has(`${id}.${n.parent.name.text}`)
          ) {
            why = `${t.name} calls ${id}.${n.parent.name.text}`;
          } else if (assignsTo(n)) {
            why = `${t.name} changes ${id}`;
          }
        }
        if (why === undefined && tops.has(id) && !local.has(id) && assignsTo(n))
          why = `${t.name} changes ${id}, outside it`;
      }
      ts.forEachChild(n, visit);
    };
    visit(body);
    return why;
  };
  const root = tops.get(name);
  if (root === undefined || root.fn === undefined)
    return { pure: false, why: `${name} is not a top-level function` };
  const why = check(root);
  if (why !== undefined) return { pure: false, why };
  const helpers = [...seen].filter((n) => n !== name);
  return { pure: true, helpers };
}

/** A number, string, boolean, bigint, null, or a template without expressions; a sign allowed. */
function primitiveLiteral(e: ts.Expression | undefined): boolean {
  if (e === undefined) return false;
  if (ts.isPrefixUnaryExpression(e)) return primitiveLiteral(e.operand);
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e))
    return primitiveLiteral(e.expression);
  return (
    ts.isNumericLiteral(e) ||
    ts.isStringLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    ts.isNoSubstitutionTemplateLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  );
}

/** Whether an identifier (or a member chain starting at it) is assigned to or updated. */
function assignsTo(id: ts.Identifier): boolean {
  let n: ts.Node = id;
  while (
    n.parent !== undefined &&
    (ts.isPropertyAccessExpression(n.parent) || ts.isElementAccessExpression(n.parent)) &&
    n.parent.expression === n
  )
    n = n.parent;
  const p = n.parent;
  if (p === undefined) return false;
  if (ts.isBinaryExpression(p) && p.left === n) {
    const k = p.operatorToken.kind;
    return k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
  }
  if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && p.operand === n)
    return (
      p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken
    );
  if (ts.isDeleteExpression(p)) return true;
  return false;
}

/** Well-known prefixes of keys and tokens, and the start of a PEM block. */
const CREDENTIAL_PREFIX =
  /(?:sk-|ghp_|gho_|ghu_|ghs_|github_pat_|AKIA|ASIA|xox[abposr]-|-----BEGIN)/;
/** A JWT: three base64url parts, the first a JSON header (`eyJ`). */
const JWT = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/;
/** A run of 32 or more key characters. */
const LONG_RUN = /[A-Za-z0-9+/=_-]{32,}/g;

/**
 * Why a string looks like a credential, or undefined (the steward, #2902 16:26 UTC 12-31). The rule:
 * - it contains a well-known prefix (`sk-`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `github_pat_`,
 *   `AKIA`, `ASIA`, `xoxb-` and the other Slack kinds, `-----BEGIN`), or a JWT shape; or
 * - it has a run of 32 or more characters from `A-Z a-z 0-9 + / = _ -` holding both a letter and
 *   a digit, unless no character in the run repeats: that is an alphabet table (base64's, base32's,
 *   a hex digit table), which lists each symbol once, where a key of that length drawn at random
 *   all but always repeats one.
 */
export function credentialShaped(text: string): string | undefined {
  const p = CREDENTIAL_PREFIX.exec(text);
  if (p !== null) return `a string starts like a credential (${p[0]})`;
  if (JWT.test(text)) return "a string is shaped like a JWT";
  for (const m of text.match(LONG_RUN) ?? []) {
    if (!/[A-Za-z]/.test(m) || !/[0-9]/.test(m)) continue;
    if (new Set(m).size === m.length) continue;
    return `a string holds ${m.length} characters of mixed letters and digits`;
  }
  return undefined;
}

/** The string literals and template texts in `code`. */
function stringTexts(code: string): string[] {
  const file = ts.createSourceFile("s.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateLiteralToken(n)) out.push(n.text);
    else if (ts.isRegularExpressionLiteral(n)) out.push(n.text);
    ts.forEachChild(n, visit);
  };
  visit(file);
  return out;
}

/** The function a write holds for a lookup, ready to store and send. */
export interface FittingFunction {
  readonly name: string;
  /** The function, exported, after the top-level helpers it reaches: nothing else of the write. */
  readonly source: string;
}

/**
 * The first top-level function of `code` that is pure and reproduces every example, or why none
 * does. The examples must each state a result or a throw (examplesStateResults).
 */
export function fittingFunction(
  code: string,
  examples: readonly StatedExample[],
): { fits: FittingFunction } | { why: string; refused?: true } {
  if (!examplesStateResults(examples))
    return { why: "the lookup's examples do not each state a result" };
  const file = ts.createSourceFile("w.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const tops = topLevels(file);
  const fns = tops.filter((t) => t.fn !== undefined);
  if (fns.length === 0) return { why: "no top-level function" };
  let why = "no function reproduces every example";
  for (const f of fns) {
    const pure = pureFunction(code, f.name);
    const loaded = (() => {
      try {
        return loadFunction(code, f.name);
      } catch {
        return undefined;
      }
    })();
    if (loaded === undefined) continue;
    const runs = callMany(
      loaded,
      examples.map((e) => e.args),
    );
    const all = examples.every((e, i) => {
      const run = runs[i];
      if (run === undefined) return false;
      if (e.throws === true) return !run.ok && run.error !== "timeout";
      return matchesReturns(run, e.returns);
    });
    if (!all) continue;
    if (!pure.pure) {
      why = `${f.name} reproduces the examples but is not pure: ${pure.why}`;
      continue;
    }
    const keep = new Set([f.name, ...pure.helpers]);
    const parts: string[] = [];
    const done = new Set<ts.Node>();
    for (const t of tops) {
      if (!keep.has(t.name) || done.has(t.node)) continue;
      done.add(t.node);
      // Its leading comment (a JSDoc the shave reads) kept, then the declaration itself.
      const lead = file.text
        .slice(t.node.getFullStart(), t.node.getStart(file))
        .replace(/^\s+/, "");
      // Only the chosen function is exported: a helper is part of its closure, not an atom of its own.
      const decl = t.node.getText(file).replace(/^export\s+(default\s+)?/, "");
      parts.push(`${lead}${t.name === f.name ? "export " : ""}${decl}`);
    }
    const source = `${parts.join("\n\n")}\n`;
    // Nothing that looks like a key leaves the machine: the function is refused, not trimmed.
    for (const text of stringTexts(source)) {
      const cred = credentialShaped(text);
      if (cred !== undefined) return { why: `${f.name} is not sent: ${cred}`, refused: true };
    }
    return { fits: { name: f.name, source } };
  }
  return { why };
}
