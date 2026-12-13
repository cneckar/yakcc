// SPDX-License-Identifier: Apache-2.0
/**
 * Fixed arguments a root's own source names (#2022 step 3, DEC-SPECIALIZE-001).
 *
 * When no candidate reproduces a need's examples as called, a general root called with one more
 * argument fixed may: validator's `isTaxID(s, "bg-BG")`, `isUUID(s, 4)`, `isNumeric(s, { no_symbols:
 * true })`, date-fns's `formatISO(d, { representation: "date" })`. The values tried come only from
 * the root's module, never from the need's examples:
 *
 * - literals the parameter, or a field of it, is compared with (`version === 4`, `format ===
 *   "extended"`, a `switch` case);
 * - keys of a table of the module indexed by it (`taxIdFormat[locale]`, `locale in taxIdFormat`);
 * - a field of it read as a condition (`options && options.no_symbols` gives `{ no_symbols: true }`);
 * - fields of a defaults object it is merged with, each boolean flipped (`merge(options,
 *   default_url_options)`).
 *
 * The parameter is the one just past the examples' arguments; one binding per call, no products.
 */
import type { ts as TS } from "ts-morph";

/** A literal a binding may hold (DEC-SPECIALIZE-001: JSON values only). */
export type BindingValue =
  | string
  | number
  | boolean
  | null
  | { readonly [k: string]: BindingValue };

/** One argument fixed at `position`, and where in the source its value was read. */
export interface Binding {
  readonly position: number;
  readonly value: BindingValue;
  readonly from: "comparison" | "table" | "condition" | "defaults";
}

/** At most this many bindings are read for one root (#2022: 16 a candidate). */
export const BINDINGS_PER_ROOT = 16;

/**
 * The bindings for the parameter at `position` of the function `name` in a module's source, in
 * the order the source gives them, without repeats; [] when the function or the parameter is not
 * found.
 */
export async function bindingsFromSource(
  source: string,
  name: string,
  position: number,
  limit = BINDINGS_PER_ROOT,
): Promise<Binding[]> {
  const { ts } = await import("ts-morph");
  const file = ts.createSourceFile("module.js", source, ts.ScriptTarget.Latest, true);
  type Node = TS.Node;
  type Fn = TS.FunctionLikeDeclarationBase & Node;

  // Top-level object literals by name: the module's tables and defaults.
  const objects = new Map<string, TS.ObjectLiteralExpression>();
  let found: Fn | undefined;
  const isFn = (n: Node | undefined): n is Fn =>
    n !== undefined && (ts.isFunctionExpression(n) || ts.isArrowFunction(n));
  for (const st of file.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body) found ??= st;
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || d.initializer === undefined) continue;
        if (ts.isObjectLiteralExpression(d.initializer)) objects.set(d.name.text, d.initializer);
        if (d.name.text === name && isFn(d.initializer)) found ??= d.initializer;
      }
  }
  if (found?.body === undefined) return [];
  const body = found.body;

  // The parameter's names: as declared, or Babel's `var x = arguments.length > i && arguments[i]
  // !== undefined ? arguments[i] : d` for a defaulted one.
  const names = new Set<string>();
  const declared = found.parameters[position];
  if (declared !== undefined && declared.dotDotDotToken === undefined) {
    if (!ts.isIdentifier(declared.name)) return [];
    names.add(declared.name.text);
  }
  const argumentsAt = (n: Node): boolean =>
    ts.isElementAccessExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "arguments" &&
    ts.isNumericLiteral(n.argumentExpression) &&
    Number(n.argumentExpression.text) === position;
  const visitAll = (n: Node, f: (n: Node) => void): void => {
    f(n);
    n.forEachChild((c) => visitAll(c, f));
  };
  visitAll(body, (n) => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer !== undefined &&
      ts.isConditionalExpression(n.initializer) &&
      argumentsAt(n.initializer.whenTrue)
    )
      names.add(n.name.text);
  });
  if (names.size === 0) return [];

  const unwrap = (n: Node): Node => {
    let e = n;
    while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
    return e;
  };
  const isParam = (n: Node): boolean => {
    const e = unwrap(n);
    return ts.isIdentifier(e) && names.has(e.text);
  };
  // `p.f`, `p?.f`, `p["f"]`, `(p || {}).f`: the field's name, else undefined.
  const fieldOf = (n: Node): string | undefined => {
    const e = unwrap(n);
    const objectIsParam = (o: Node): boolean => {
      const u = unwrap(o);
      if (isParam(u)) return true;
      return (
        ts.isBinaryExpression(u) &&
        (u.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          u.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
        isParam(u.left) &&
        ts.isObjectLiteralExpression(unwrap(u.right))
      );
    };
    if (ts.isPropertyAccessExpression(e) && objectIsParam(e.expression)) return e.name.text;
    if (
      ts.isElementAccessExpression(e) &&
      objectIsParam(e.expression) &&
      ts.isStringLiteral(e.argumentExpression)
    )
      return e.argumentExpression.text;
    return undefined;
  };
  // Locals that hold a field: `const format = options?.format ?? "extended"`.
  const fieldLocals = new Map<string, string>();
  visitAll(body, (n) => {
    if (!ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name) || n.initializer === undefined)
      return;
    let init = unwrap(n.initializer);
    if (
      ts.isBinaryExpression(init) &&
      (init.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        init.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    )
      init = unwrap(init.left);
    const f = fieldOf(init);
    if (f !== undefined) fieldLocals.set(n.name.text, f);
  });
  // What an expression is: the parameter itself, one of its fields, or neither.
  type Ref = { readonly field?: string } | undefined;
  const refOf = (n: Node): Ref => {
    if (isParam(n)) return {};
    const f = fieldOf(n);
    if (f !== undefined) return { field: f };
    const e = unwrap(n);
    if (ts.isIdentifier(e)) {
      const local = fieldLocals.get(e.text);
      if (local !== undefined) return { field: local };
    }
    return undefined;
  };
  const literalOf = (n: Node): { ok: true; v: BindingValue } | { ok: false } => {
    const e = unwrap(n);
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))
      return { ok: true, v: e.text };
    if (ts.isNumericLiteral(e)) return { ok: true, v: Number(e.text) };
    if (
      ts.isPrefixUnaryExpression(e) &&
      e.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(e.operand)
    )
      return { ok: true, v: -Number(e.operand.text) };
    if (e.kind === ts.SyntaxKind.TrueKeyword) return { ok: true, v: true };
    if (e.kind === ts.SyntaxKind.FalseKeyword) return { ok: true, v: false };
    if (e.kind === ts.SyntaxKind.NullKeyword) return { ok: true, v: null };
    return { ok: false };
  };
  const keyOf = (p: TS.ObjectLiteralElementLike): BindingValue | undefined => {
    if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) return undefined;
    const k = p.name;
    if (ts.isNumericLiteral(k)) return Number(k.text);
    if (ts.isStringLiteral(k) || ts.isIdentifier(k)) return k.text;
    return undefined;
  };

  const out: Binding[] = [];
  const seen = new Set<string>();
  const add = (ref: NonNullable<Ref>, v: BindingValue, from: Binding["from"]): void => {
    const value: BindingValue = ref.field === undefined ? v : { [ref.field]: v };
    const key = JSON.stringify(value);
    if (seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push({ position, value, from });
  };
  const tableKeys = (table: Node, ref: NonNullable<Ref>): void => {
    const t = unwrap(table);
    if (!ts.isIdentifier(t)) return;
    const o = objects.get(t.text);
    if (o === undefined) return;
    for (const p of o.properties) {
      const k = keyOf(p);
      if (k !== undefined) add(ref, k, "table");
    }
  };
  const equality = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ]);
  // Fields read as a condition: an `if`, a ternary's test, or an operand of && / || / !.
  const asCondition = (n: Node): void => {
    const e = unwrap(n);
    if (
      ts.isBinaryExpression(e) &&
      (e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        e.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      asCondition(e.left);
      asCondition(e.right);
      return;
    }
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
      asCondition(e.operand);
      return;
    }
    const r = refOf(e);
    if (r?.field !== undefined) add(r, true, "condition");
  };

  visitAll(body, (n) => {
    if (ts.isBinaryExpression(n)) {
      if (equality.has(n.operatorToken.kind)) {
        for (const [a, b] of [
          [n.left, n.right],
          [n.right, n.left],
        ] as const) {
          const r = refOf(a);
          const lit = literalOf(b);
          // null and undefined are the parameter's absence, not a value to fix.
          if (r !== undefined && lit.ok && lit.v !== null) add(r, lit.v, "comparison");
        }
      } else if (n.operatorToken.kind === ts.SyntaxKind.InKeyword) {
        const r = refOf(n.left);
        if (r !== undefined) tableKeys(n.right, r);
      }
    } else if (ts.isElementAccessExpression(n)) {
      const r = refOf(n.argumentExpression);
      if (r !== undefined) tableKeys(n.expression, r);
    } else if (ts.isSwitchStatement(n)) {
      const r = refOf(n.expression);
      if (r !== undefined)
        for (const c of n.caseBlock.clauses)
          if (ts.isCaseClause(c)) {
            const lit = literalOf(c.expression);
            if (lit.ok && lit.v !== null) add(r, lit.v, "comparison");
          }
    } else if (ts.isIfStatement(n)) asCondition(n.expression);
    else if (ts.isConditionalExpression(n)) asCondition(n.condition);
    else if (ts.isCallExpression(n) && n.arguments.some((a) => isParam(a))) {
      // merge(options, defaults): each boolean default flipped.
      for (const a of n.arguments) {
        const e = unwrap(a);
        const o = ts.isIdentifier(e) ? objects.get(e.text) : undefined;
        if (o === undefined) continue;
        for (const p of o.properties) {
          if (!ts.isPropertyAssignment(p)) continue;
          const k = keyOf(p);
          const lit = literalOf(p.initializer);
          if (typeof k === "string" && lit.ok && typeof lit.v === "boolean")
            add({ field: k }, !lit.v, "defaults");
        }
      }
    }
  });
  return out;
}

/** How a binding reads in a call: `isNumeric(s, {"no_symbols":true})`. */
export function bindingCall(name: string, arity: number, b: Binding): string {
  const args = Array.from({ length: arity }, (_, i) => (arity === 1 ? "x" : `x${i + 1}`));
  args.splice(b.position, 0, JSON.stringify(b.value));
  return `${name}(${args.join(", ")})`;
}
