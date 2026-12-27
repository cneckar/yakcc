// SPDX-License-Identifier: Apache-2.0
// An assignment to a `const` throws when it runs; the lift refuses it rather than reading the
// binding as a cell, which lifts `const X = 1; X = 2;` to the graph of `let X = 1; X = 2;`
// (lane:native's report, the steward #1667 12-27 09:45 item 2). Refuse, do not guess.
import { Node as N, type Node, SyntaxKind, VariableDeclarationKind } from "ts-morph";

/** The names a binding pattern (or a plain name) binds. */
function boundNames(name: Node): string[] {
  if (N.isIdentifier(name)) return [name.getText()];
  if (N.isObjectBindingPattern(name) || N.isArrayBindingPattern(name))
    return name
      .getElements()
      .flatMap((e) => (N.isBindingElement(e) ? boundNames(e.getNameNode()) : []));
  return [];
}

/** How a scope binds a name, where it does: `const` (or an import), or any other binding. */
type Binding = "const" | "other" | undefined;

function isFunctionLike(n: Node): boolean {
  return (
    N.isFunctionDeclaration(n) ||
    N.isFunctionExpression(n) ||
    N.isArrowFunction(n) ||
    N.isMethodDeclaration(n) ||
    N.isConstructorDeclaration(n) ||
    N.isGetAccessorDeclaration(n) ||
    N.isSetAccessorDeclaration(n)
  );
}

/** A `var` anywhere in a function's body (or the file), not inside a nested function. */
function declaresVar(scope: Node, name: string): boolean {
  let found = false;
  const walk = (n: Node): void => {
    if (found) return;
    for (const c of n.getChildren()) {
      if (isFunctionLike(c) || N.isClassDeclaration(c) || N.isClassExpression(c)) continue;
      if (
        N.isVariableDeclarationList(c) &&
        c.getDeclarationKind() === VariableDeclarationKind.Var &&
        c.getDeclarations().some((d) => boundNames(d.getNameNode()).includes(name))
      ) {
        found = true;
        return;
      }
      walk(c);
    }
  };
  walk(scope);
  return found;
}

/** What a list of statements (a block, a case block, the file) binds the name to, lexically. */
function lexical(statements: readonly Node[], name: string): Binding {
  for (const st of statements) {
    if (N.isVariableStatement(st) && st.getDeclarationKind() !== VariableDeclarationKind.Var) {
      if (st.getDeclarations().some((d) => boundNames(d.getNameNode()).includes(name)))
        return st.getDeclarationKind() === VariableDeclarationKind.Const ? "const" : "other";
    } else if ((N.isFunctionDeclaration(st) || N.isClassDeclaration(st)) && st.getName() === name)
      return "other";
    else if (N.isImportDeclaration(st)) {
      const clause = st.getImportClause();
      const names = [
        clause?.getDefaultImport()?.getText(),
        clause?.getNamespaceImport()?.getText(),
        ...(clause?.getNamedImports() ?? []).map((s) => s.getAliasNode()?.getText() ?? s.getName()),
      ];
      if (names.includes(name)) return "const";
    }
  }
  return undefined;
}

/** What the scope `scope` binds the name to, if it binds it. */
function bindingIn(scope: Node, name: string): Binding {
  if (N.isSourceFile(scope)) {
    const b = lexical(scope.getStatements(), name);
    if (b !== undefined) return b;
    return declaresVar(scope, name) ? "other" : undefined;
  }
  if (N.isBlock(scope) || N.isModuleBlock(scope)) {
    const b = lexical(scope.getStatements(), name);
    if (b !== undefined) return b;
    // A function's body is its scope too: its parameters and its `var`s.
    const fn = scope.getParent();
    if (fn !== undefined && isFunctionLike(fn)) return bindingIn(fn, name);
    return undefined;
  }
  if (N.isCaseBlock(scope))
    return lexical(
      scope.getClauses().flatMap((c) => c.getStatements()),
      name,
    );
  if (N.isForStatement(scope) || N.isForInStatement(scope) || N.isForOfStatement(scope)) {
    const init = scope.getInitializer();
    if (
      init !== undefined &&
      N.isVariableDeclarationList(init) &&
      init.getDeclarationKind() !== VariableDeclarationKind.Var &&
      init.getDeclarations().some((d) => boundNames(d.getNameNode()).includes(name))
    )
      return init.getDeclarationKind() === VariableDeclarationKind.Const ? "const" : "other";
    return undefined;
  }
  if (N.isCatchClause(scope)) {
    const v = scope.getVariableDeclaration();
    return v !== undefined && boundNames(v.getNameNode()).includes(name) ? "other" : undefined;
  }
  if (isFunctionLike(scope)) {
    const params = (scope as unknown as { getParameters(): Node[] }).getParameters();
    if (
      params.some((p) =>
        boundNames((p as unknown as { getNameNode(): Node }).getNameNode()).includes(name),
      )
    )
      return "other";
    if (N.isFunctionExpression(scope) && scope.getName() === name) return "other";
    // An arrow's expression body has no statements of its own; a block body is its Block.
    const body = (scope as unknown as { getBody(): Node | undefined }).getBody();
    if (body !== undefined && N.isBlock(body)) {
      if (declaresVar(body, name)) return "other";
      // `function f() {}` inside its own body: the name is the function's.
    }
    return undefined;
  }
  return undefined;
}

/** The binding a name written at `at` refers to: the nearest scope that binds it. */
function bindingOf(at: Node, name: string): Binding {
  let prev: Node = at;
  for (let n = at.getParent(); n !== undefined; prev = n, n = n.getParent()) {
    // A function body's Block also asks the function (above): skip the function itself then.
    if (isFunctionLike(n) && N.isBlock(prev)) continue;
    const b = bindingIn(n, name);
    if (b !== undefined) return b;
  }
  return undefined;
}

/** The identifiers an assignment target writes: a name, or the names in a destructuring. */
function written(target: Node): Node[] {
  if (N.isParenthesizedExpression(target)) return written(target.getExpression());
  if (N.isIdentifier(target)) return [target];
  if (N.isObjectLiteralExpression(target))
    return target.getProperties().flatMap((p) => {
      if (N.isShorthandPropertyAssignment(p)) return [p.getNameNode()];
      if (N.isPropertyAssignment(p)) {
        const init = p.getInitializer();
        return init !== undefined ? written(init) : [];
      }
      if (N.isSpreadAssignment(p)) return written(p.getExpression());
      return [];
    });
  if (N.isArrayLiteralExpression(target))
    return target
      .getElements()
      .flatMap((e) =>
        N.isSpreadElement(e)
          ? written(e.getExpression())
          : N.isOmittedExpression(e)
            ? []
            : written(e),
      );
  // A default in a pattern (`[x = 1] = …`) writes its left side.
  if (
    N.isBinaryExpression(target) &&
    target.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  )
    return written(target.getLeft());
  return [];
}

const ASSIGNING = new Set([
  SyntaxKind.EqualsToken,
  SyntaxKind.PlusEqualsToken,
  SyntaxKind.MinusEqualsToken,
  SyntaxKind.AsteriskEqualsToken,
  SyntaxKind.AsteriskAsteriskEqualsToken,
  SyntaxKind.SlashEqualsToken,
  SyntaxKind.PercentEqualsToken,
  SyntaxKind.LessThanLessThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  SyntaxKind.AmpersandEqualsToken,
  SyntaxKind.BarEqualsToken,
  SyntaxKind.CaretEqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

/**
 * The first name the source assigns where it is bound `const` (or imported), or undefined: `x = …`,
 * `x += …`, `x ||= …`, `x++`, `--x`, a destructuring assignment, and a `for (x in/of …)` head.
 */
export function constAssigned(root: Node): string | undefined {
  const targets: Node[] = [];
  for (const b of root.getDescendantsOfKind(SyntaxKind.BinaryExpression))
    if (ASSIGNING.has(b.getOperatorToken().getKind()))
      targets.push(
        ...(b.getOperatorToken().getKind() === SyntaxKind.EqualsToken
          ? written(b.getLeft())
          : N.isIdentifier(b.getLeft())
            ? [b.getLeft()]
            : []),
      );
  for (const k of [SyntaxKind.PrefixUnaryExpression, SyntaxKind.PostfixUnaryExpression] as const)
    for (const u of root.getDescendantsOfKind(k)) {
      const op = u.getOperatorToken();
      if (op !== SyntaxKind.PlusPlusToken && op !== SyntaxKind.MinusMinusToken) continue;
      const operand = u.getOperand();
      targets.push(...written(operand));
    }
  for (const k of [SyntaxKind.ForInStatement, SyntaxKind.ForOfStatement] as const)
    for (const f of root.getDescendantsOfKind(k)) {
      const init = f.getInitializer();
      if (!N.isVariableDeclarationList(init)) targets.push(...written(init));
    }
  for (const id of targets) {
    const name = id.getText();
    if (bindingOf(id, name) === "const") return name;
  }
  return undefined;
}
