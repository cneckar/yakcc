// SPDX-License-Identifier: Apache-2.0
// An assignment to a `const` throws when it runs; the lift refuses it rather than reading the
// binding as a cell, which lifts `const X = 1; X = 2;` to the graph of `let X = 1; X = 2;`
// (lane:native's report, the steward #1667 12-27 09:45 item 2). Refuse, do not guess.
//
// On TypeScript's own nodes, in one walk: a source of thousands of nested operands (binaryen's
// Emscripten exports) is read once, not once per kind of node and per name in it.
import { type Node, ts } from "ts-morph";

/** The names a binding pattern (or a plain name) binds. */
function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((e) => (ts.isBindingElement(e) ? boundNames(e.name) : []));
}

/** How a scope binds a name, where it does: `const` (or an import), or any other binding. */
type Binding = "const" | "other" | undefined;

const isFunctionLike = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isConstructorDeclaration(n) ||
  ts.isGetAccessorDeclaration(n) ||
  ts.isSetAccessorDeclaration(n);

const declarationKind = (l: ts.VariableDeclarationList): "var" | "let" | "const" =>
  l.flags & ts.NodeFlags.Const ? "const" : l.flags & ts.NodeFlags.Let ? "let" : "var";

/** The names a function body (or the file) declares with `var`, outside nested functions. */
function varNames(scope: ts.Node): Set<string> {
  const out = new Set<string>();
  const stack: ts.Node[] = [scope];
  while (stack.length > 0) {
    ts.forEachChild(stack.pop() as ts.Node, (c) => {
      if (isFunctionLike(c) || ts.isClassLike(c)) return;
      if (ts.isVariableDeclarationList(c) && declarationKind(c) === "var")
        for (const d of c.declarations) for (const x of boundNames(d.name)) out.add(x);
      stack.push(c);
    });
  }
  return out;
}

/** The names an import declaration binds: each is read-only, as a `const` is. */
function importNames(st: ts.ImportDeclaration): string[] {
  const clause = st.importClause;
  if (clause === undefined) return [];
  const out = clause.name !== undefined ? [clause.name.text] : [];
  const nb = clause.namedBindings;
  if (nb !== undefined) {
    if (ts.isNamespaceImport(nb)) out.push(nb.name.text);
    else for (const e of nb.elements) out.push(e.name.text);
  }
  return out;
}

/** What a list of statements (a block, a case block, the file) binds each name to, lexically. */
function lexical(statements: readonly ts.Statement[]): Map<string, Binding> {
  const out = new Map<string, Binding>();
  const set = (n: string, b: Binding) => {
    if (!out.has(n)) out.set(n, b);
  };
  for (const st of statements) {
    if (ts.isVariableStatement(st)) {
      const kind = declarationKind(st.declarationList);
      if (kind === "var") continue;
      for (const d of st.declarationList.declarations)
        for (const n of boundNames(d.name)) set(n, kind === "const" ? "const" : "other");
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name !== undefined)
      set(st.name.text, "other");
    else if (ts.isImportDeclaration(st)) for (const n of importNames(st)) set(n, "const");
  }
  return out;
}

/** Whether a node can bind a name. */
const isScope = (n: ts.Node): boolean =>
  ts.isSourceFile(n) ||
  ts.isBlock(n) ||
  ts.isModuleBlock(n) ||
  ts.isCaseBlock(n) ||
  ts.isForStatement(n) ||
  ts.isForInStatement(n) ||
  ts.isForOfStatement(n) ||
  ts.isCatchClause(n) ||
  isFunctionLike(n);

/**
 * Lookups over one source, cached: each node's nearest scope above it (a deep expression is walked
 * once, not once per name in it), and each scope's bindings.
 */
class Scopes {
  private readonly above = new Map<ts.Node, ts.Node | null>();
  private readonly bound = new Map<ts.Node, Map<string, Binding>>();

  /** The nearest scope strictly above `n`, or null; a function body's Block asks the function. */
  scopeAbove(n: ts.Node): ts.Node | null {
    const path: ts.Node[] = [];
    let cur = n;
    let found: ts.Node | null;
    for (;;) {
      const cached = this.above.get(cur);
      if (cached !== undefined) {
        found = cached;
        break;
      }
      path.push(cur);
      const p = cur.parent as ts.Node | undefined;
      if (p === undefined) {
        found = null;
        break;
      }
      if (isScope(p) && !(isFunctionLike(p) && ts.isBlock(cur))) {
        found = p;
        break;
      }
      cur = p;
    }
    for (const q of path) this.above.set(q, found);
    return found;
  }

  /** Every name the scope binds, and how. */
  private bindings(scope: ts.Node): Map<string, Binding> {
    const cached = this.bound.get(scope);
    if (cached !== undefined) return cached;
    let out = new Map<string, Binding>();
    const add = (n: string, b: Binding) => {
      if (!out.has(n)) out.set(n, b);
    };
    if (ts.isSourceFile(scope)) {
      out = lexical(scope.statements);
      for (const n of varNames(scope)) add(n, "other");
    } else if (ts.isBlock(scope) || ts.isModuleBlock(scope)) {
      out = lexical(scope.statements);
      // A function's body is its scope too: its parameters, its own name and its `var`s.
      const fn = scope.parent;
      if (fn !== undefined && isFunctionLike(fn) && fn.body === scope)
        for (const [n, b] of this.bindings(fn)) add(n, b);
    } else if (ts.isCaseBlock(scope)) {
      out = lexical(scope.clauses.flatMap((c) => [...c.statements]));
    } else if (
      ts.isForStatement(scope) ||
      ts.isForInStatement(scope) ||
      ts.isForOfStatement(scope)
    ) {
      const init = scope.initializer;
      if (init !== undefined && ts.isVariableDeclarationList(init)) {
        const kind = declarationKind(init);
        if (kind !== "var")
          for (const d of init.declarations)
            for (const n of boundNames(d.name)) add(n, kind === "const" ? "const" : "other");
      }
    } else if (ts.isCatchClause(scope)) {
      const v = scope.variableDeclaration;
      if (v !== undefined) for (const n of boundNames(v.name)) add(n, "other");
    } else if (isFunctionLike(scope)) {
      for (const p of scope.parameters) for (const n of boundNames(p.name)) add(n, "other");
      if (ts.isFunctionExpression(scope) && scope.name !== undefined) add(scope.name.text, "other");
      // An arrow's expression body has no statements of its own; a block body is its Block.
      if (scope.body !== undefined && ts.isBlock(scope.body))
        for (const n of varNames(scope.body)) add(n, "other");
    }
    this.bound.set(scope, out);
    return out;
  }

  /** The nearest scope above `at` that binds the name, or null. */
  bindingScope(at: ts.Node, name: string): ts.Node | null {
    for (let s = this.scopeAbove(at); s !== null; s = this.scopeAbove(s))
      if (this.bindings(s).has(name)) return s;
    return null;
  }

  /** The binding a name written at `at` refers to: the nearest scope that binds it. */
  bindingOf(at: ts.Node, name: string): Binding {
    for (let s = this.scopeAbove(at); s !== null; s = this.scopeAbove(s)) {
      const b = this.bindings(s).get(name);
      if (b !== undefined) return b;
    }
    return undefined;
  }
}

/** The identifiers an assignment target writes: a name, or the names in a destructuring. */
function written(target: ts.Node): ts.Identifier[] {
  if (ts.isParenthesizedExpression(target)) return written(target.expression);
  if (ts.isIdentifier(target)) return [target];
  if (ts.isObjectLiteralExpression(target))
    return target.properties.flatMap((p) => {
      if (ts.isShorthandPropertyAssignment(p)) return [p.name];
      if (ts.isPropertyAssignment(p)) return written(p.initializer);
      if (ts.isSpreadAssignment(p)) return written(p.expression);
      return [];
    });
  if (ts.isArrayLiteralExpression(target))
    return target.elements.flatMap((e) =>
      ts.isSpreadElement(e) ? written(e.expression) : ts.isOmittedExpression(e) ? [] : written(e),
    );
  // A default in a pattern (`[x = 1] = …`) writes its left side.
  if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return written(target.left);
  return [];
}

const isAssigning = (k: ts.SyntaxKind): boolean =>
  k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;

/**
 * The first name the source assigns where it is bound `const` (or imported), or undefined: `x = …`,
 * `x += …`, `x ||= …`, `x++`, `--x`, a destructuring assignment, and a `for (x in/of …)` head.
 */
export function constAssigned(root: Node): string | undefined {
  const targets: ts.Identifier[] = [];
  // Only a name the source binds `const` or imports somewhere can be one: the rest need no lookup.
  const constNames = new Set<string>();
  // An explicit stack: a comma of thousands of operands nests as deep, past the call stack.
  const stack: ts.Node[] = [root.compilerNode as ts.Node];
  while (stack.length > 0) {
    const n = stack.pop() as ts.Node;
    if (ts.isBinaryExpression(n) && isAssigning(n.operatorToken.kind)) {
      if (n.operatorToken.kind === ts.SyntaxKind.EqualsToken) targets.push(...written(n.left));
      else if (ts.isIdentifier(n.left)) targets.push(n.left);
    } else if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    )
      targets.push(...written(n.operand));
    else if (
      (ts.isForInStatement(n) || ts.isForOfStatement(n)) &&
      !ts.isVariableDeclarationList(n.initializer)
    )
      targets.push(...written(n.initializer));
    else if (ts.isVariableDeclarationList(n) && declarationKind(n) === "const")
      for (const d of n.declarations) for (const x of boundNames(d.name)) constNames.add(x);
    else if (ts.isImportDeclaration(n)) for (const x of importNames(n)) constNames.add(x);
    const children: ts.Node[] = [];
    ts.forEachChild(n, (c) => {
      children.push(c);
    });
    for (let k = children.length - 1; k >= 0; k--) stack.push(children[k] as ts.Node);
  }
  const scopes = new Scopes();
  for (const id of targets)
    if (constNames.has(id.text) && scopes.bindingOf(id, id.text) === "const") return id.text;
  return undefined;
}

/**
 * Where a name stands as a reference to a binding (read or written) in an expression. The list
 * names positions only (an allow-list): a declaration's name, a property's name, a type or a label
 * is never one, so a declaration is never taken for a read.
 */
function isReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (p === undefined) return false;
  if (ts.isPropertyAccessExpression(p)) return p.expression === id;
  if (ts.isVariableDeclaration(p)) return p.initializer === id;
  if (ts.isPropertyAssignment(p)) return p.initializer === id;
  if (ts.isShorthandPropertyAssignment(p)) return p.name === id;
  if (ts.isBindingElement(p)) return p.initializer === id;
  if (ts.isParameter(p)) return p.initializer === id;
  return (
    ts.isBinaryExpression(p) ||
    ts.isCallExpression(p) ||
    ts.isNewExpression(p) ||
    ts.isElementAccessExpression(p) ||
    ts.isPrefixUnaryExpression(p) ||
    ts.isPostfixUnaryExpression(p) ||
    ts.isParenthesizedExpression(p) ||
    ts.isConditionalExpression(p) ||
    ts.isReturnStatement(p) ||
    ts.isExpressionStatement(p) ||
    ts.isArrayLiteralExpression(p) ||
    ts.isSpreadElement(p) ||
    ts.isSpreadAssignment(p) ||
    ts.isTemplateSpan(p) ||
    ts.isTypeOfExpression(p) ||
    ts.isVoidExpression(p) ||
    ts.isAwaitExpression(p) ||
    ts.isIfStatement(p) ||
    ts.isWhileStatement(p) ||
    ts.isDoStatement(p) ||
    ts.isThrowStatement(p) ||
    ts.isSwitchStatement(p) ||
    ts.isCaseClause(p) ||
    ts.isAsExpression(p) ||
    ts.isNonNullExpression(p) ||
    ts.isComputedPropertyName(p)
  );
}

/** The `let`, `const` or class declaration a scope makes of a name, if it makes one. */
function lexicalDeclaration(scope: ts.Node, name: string): ts.Node | undefined {
  const statements =
    ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isModuleBlock(scope)
      ? scope.statements
      : ts.isCaseBlock(scope)
        ? scope.clauses.flatMap((c) => [...c.statements])
        : undefined;
  const ofList = (l: ts.VariableDeclarationList): ts.Node | undefined =>
    declarationKind(l) === "var"
      ? undefined
      : l.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
  if (statements !== undefined) {
    for (const st of statements) {
      if (ts.isVariableStatement(st)) {
        const d = ofList(st.declarationList);
        if (d !== undefined) return d;
      } else if (ts.isClassDeclaration(st) && st.name?.text === name) return st;
    }
    return undefined;
  }
  if (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) {
    const init = scope.initializer;
    if (init !== undefined && ts.isVariableDeclarationList(init)) return ofList(init);
  }
  return undefined;
}

/**
 * The first name the source reads or writes in its temporal dead zone, or undefined: a `let`,
 * `const` or class binding referred to before its declaration has run, outside any function or
 * class that would run later (`let x = 1; { const x = x + 1; }`, `{ f(y); let y; }`). JavaScript
 * throws there; the lift refuses rather than reading the name as the outer binding of the same
 * name, which gave a graph that answers where the source throws (#2895). A read before its
 * declaration inside a function, which runs when it is called, is left as it is.
 */
export function deadZoneReference(root: Node): string | undefined {
  // The end of the last `let`, `const` or class declaration of each name: a name past every
  // declaration of it cannot be in a dead zone, which is nearly every name.
  const lastEnd = new Map<string, number>();
  const ids: ts.Identifier[] = [];
  const stack: ts.Node[] = [root.compilerNode as ts.Node];
  while (stack.length > 0) {
    const n = stack.pop() as ts.Node;
    if (ts.isIdentifier(n)) ids.push(n);
    else if (ts.isVariableDeclarationList(n) && declarationKind(n) !== "var") {
      for (const d of n.declarations)
        for (const x of boundNames(d.name)) lastEnd.set(x, Math.max(lastEnd.get(x) ?? 0, d.end));
    } else if (ts.isClassDeclaration(n) && n.name !== undefined)
      lastEnd.set(n.name.text, Math.max(lastEnd.get(n.name.text) ?? 0, n.end));
    ts.forEachChild(n, (c) => {
      stack.push(c);
    });
  }
  if (lastEnd.size === 0) return undefined;
  const scopes = new Scopes();
  for (const id of ids) {
    const end = lastEnd.get(id.text);
    if (end === undefined || id.pos >= end || !isReference(id)) continue;
    const scope = scopes.bindingScope(id, id.text);
    if (scope === null) continue;
    const decl = lexicalDeclaration(scope, id.text);
    if (decl === undefined) continue;
    // A function or a class between the name and its scope runs later, or has its own binding.
    let later = false;
    for (let p = id.parent as ts.Node | undefined; p !== undefined && p !== scope; p = p.parent)
      if (isFunctionLike(p) || ts.isArrowFunction(p) || ts.isClassLike(p)) {
        later = true;
        break;
      }
    if (later) continue;
    const start = id.getStart();
    if (ts.isClassDeclaration(decl)) {
      if (start < decl.getStart()) return id.text;
      continue;
    }
    const d = decl as ts.VariableDeclaration;
    const init = d.initializer;
    if (
      start < d.name.getStart() ||
      (init !== undefined && start >= init.getStart() && id.end <= init.end)
    )
      return id.text;
  }
  return undefined;
}
