// SPDX-License-Identifier: Apache-2.0
// Whether a module's text is machine-shaped (criterion 6b, the steward, #1667 14:26 UTC 12-31): every
// module served is verified, but some of their texts read as the emitter wrote them. The lookup card
// and the fetched file's header say so in one line; nothing is said of a readable one.
//
// The rule is the instrument's (bench/starter-pack/readable.mjs, `isReadable` over `measure`), on the
// same text it measures, the one a fetch writes: a variable declared under a name that begins with
// `$` is an emitter's name, and more than three of them in the file, or a module replayed whole (a
// `module_<12 hex>` variable), is machine-shaped (14:26); so is a top-level binding nothing reads, a
// statement that does nothing (`void 0;`), or a module value written as `let X; X = void 0;
// { X = … }` (the steward's third read, #1667 17:29 UTC 12-31). The nightly's mark-agrees step holds
// the two to the same mark on every pinned root. TypeScript comes from ts-morph, as in duc: the
// published CLI carries ts-morph, and `typescript` only as a development dependency.

import { ts } from "ts-morph";

/** More generated names than this in a file is machine-shaped (the steward, 14:26). */
export const GENERATED_NAMES_ALLOWED = 3;

/** What the instrument counts in a text. */
export interface TextShape {
  readonly generatedNames: number;
  readonly wrapper: boolean;
  /** Top-level bindings nothing reads, the exported function aside. */
  readonly unreadBindings: number;
  /** Statements that do nothing: `void 0;`, a bare name or number. */
  readonly noopStatements: number;
  /** Module values written as `let X; X = void 0; { X = … }`. */
  readonly voidThenSet: number;
  readonly machineShaped: boolean;
}

/** Whether an expression statement does nothing (a string is left out: it may be a directive). */
function isNoop(expression: ts.Expression): boolean {
  let e = expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isVoidExpression(e)) {
    let o: ts.Expression = e.expression;
    while (ts.isParenthesizedExpression(o)) o = o.expression;
    return ts.isNumericLiteral(o) || ts.isIdentifier(o);
  }
  return ts.isNumericLiteral(e) || ts.isIdentifier(e);
}

/**
 * The text's shape, by the instrument's rule. `name` is the root's function, which is not an unread
 * binding however little the file reads it; nor is any exported binding.
 */
export function textShape(text: string, name?: string): TextShape {
  const sf = ts.createSourceFile(
    "module.ts",
    text,
    ts.ScriptTarget.Latest,
    true, // parents, for the reads below
    ts.ScriptKind.TS,
  );
  let generatedNames = 0;
  let wrapper = false;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.name.text.startsWith("$")) generatedNames++;
      if (/^module_[0-9a-f]{12}$/.test(node.name.text)) wrapper = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  // Top-level bindings, each read somewhere: an identifier of its name that is neither the
  // declaration, the target of a plain assignment statement, nor a member or key name.
  // An exported binding is the module's surface, the root's own function: read by its caller.
  const top: string[] = [];
  for (const st of sf.statements) {
    const exported = ts.canHaveModifiers(st)
      ? (ts.getModifiers(st) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      : false;
    if (exported) continue;
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name)) top.push(d.name.text);
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
      top.push(st.name.text);
    }
  }
  const reads = new Map<string, number>();
  let noopStatements = 0;
  const count = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      const named =
        (ts.isPropertyAccessExpression(p) && p.name === node) ||
        (ts.isPropertyAssignment(p) && p.name === node) ||
        (ts.isVariableDeclaration(p) && p.name === node) ||
        ((ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p)) && p.name === node) ||
        (ts.isBinaryExpression(p) &&
          p.left === node &&
          p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isExpressionStatement(p.parent));
      if (!named) reads.set(node.text, (reads.get(node.text) ?? 0) + 1);
    }
    if (ts.isExpressionStatement(node) && isNoop(node.expression)) noopStatements++;
    ts.forEachChild(node, count);
  };
  count(sf);
  const unreadBindings = top.filter((t) => t !== name && (reads.get(t) ?? 0) === 0).length;

  // `let X;` at the top level, then a top-level `X = void 0;`.
  const bare = new Set<string>();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Let) !== 0)
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer === undefined) bare.add(d.name.text);
  let voidThenSet = 0;
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st)) continue;
    const e = st.expression;
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(e.left) &&
      bare.has(e.left.text) &&
      ts.isVoidExpression(e.right)
    ) {
      voidThenSet++;
      bare.delete(e.left.text);
    }
  }

  return {
    generatedNames,
    wrapper,
    unreadBindings,
    noopStatements,
    voidThenSet,
    machineShaped:
      wrapper ||
      generatedNames > GENERATED_NAMES_ALLOWED ||
      unreadBindings > 0 ||
      noopStatements > 0 ||
      voidThenSet > 0,
  };
}

/**
 * The one line a card and a fetched file's header carry for a machine-shaped text; undefined for a
 * readable one, of which nothing is said.
 */
export function machineShapedLine(shape: TextShape | undefined): string | undefined {
  if (shape === undefined || !shape.machineShaped) return undefined;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const why = [
    ...(shape.wrapper ? ["a module replayed whole"] : []),
    ...(shape.generatedNames > GENERATED_NAMES_ALLOWED || shape.wrapper
      ? [plural(shape.generatedNames, "generated name", "generated names")]
      : []),
    ...(shape.unreadBindings > 0
      ? [plural(shape.unreadBindings, "value it never reads", "values it never reads")]
      : []),
    ...(shape.noopStatements > 0
      ? [plural(shape.noopStatements, "statement that does nothing", "statements that do nothing")]
      : []),
    ...(shape.voidThenSet > 0
      ? [plural(shape.voidThenSet, "value set in two steps", "values set in two steps")]
      : []),
  ];
  return `verified; its text is machine-shaped: ${why.join(", ")}`;
}
