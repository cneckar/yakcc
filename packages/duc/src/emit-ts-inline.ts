import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// SPDX-License-Identifier: Apache-2.0
/**
 * Emitted TypeScript with single-use values written where they are used (#2348). The emitter
 * writes every value of the graph as `const $vN = …;`. This pass writes such a value into the
 * statement right after it when that statement is its only use and moving it there changes
 * nothing the program does:
 *
 * - the use is evaluated exactly once, right after the declaration would have been: not inside a
 *   function, a nested statement, a loop's body, the right of `&&`, `||` or `??`, or an arm of
 *   `?:`;
 * - everything the statement evaluates before the use is a literal or a name nothing assigns, so
 *   the value's own evaluation cannot change it, nor can it change the value;
 * - a member read is not written as a callee (that would pass it as `this`), and a function or
 *   class only where it takes no name from where it is written: a call's argument or callee, a
 *   return, an array's element, an operand of `?:`, `||`, `&&` or `??`, a member's new value.
 *
 * Written so, the text lifts to the same graph: the value is the same expression at the same
 * point of evaluation. Names the emitter chose for the remaining values are left as they are.
 */
import {
  type BinaryExpression,
  type Block,
  type ExpressionStatement,
  type Identifier,
  type IfStatement,
  Node,
  type ParameterDeclaration,
  Project,
  type SourceFile,
  type Statement,
  type VariableDeclaration,
  type VariableDeclarationList,
  type VariableStatement,
  ts,
} from "ts-morph";
import { undoNegatedBranches } from "./branch-negation.js";
import { byMeaning } from "./by-meaning.js";
import { graphIdentity } from "./canonical.js";
import { tryReturnsWritten, tryValuesInlined } from "./emit-ts-try.js";
import type { Signature } from "./infer-types.js";
import { DECLARES, declaredPrimitive, liftAtom, wrappedNode } from "./lift.js";
import { PRIMITIVE_COMMENT, isPrimitiveParam, paramIndex } from "./params.js";
import type { DucGraph } from "./types.js";

const EMITTER_NAME = /^\$(?:n\d+_)*v\d+$/;
const MAX_ROUNDS = 256;
/** Rounds of `liftedMoves`: each moves a value into one that moves in the next. */
const MAX_MOVE_ROUNDS = 32;

// What a function (or the file) holds, read once a parse: every pass reads the same function's
// identifiers for each of its statements, which is quadratic in a long closure. Keyed by the
// compiler's node, which a new parse of the text replaces, so nothing outlives the text it read.
const identifierCache = new WeakMap<ts.Node, { all: Node[]; byName: Map<string, Node[]> }>();
const declarationCache = new WeakMap<ts.Node, Map<string, Node[]>>();

/**
 * The nodes under `n` that `keep` is true of, wrapped alone and in the order ts-morph gives them:
 * with `jsDoc`, `getDescendants()`' order (the compiler's `getChildren`, each node's JSDoc before
 * its children; the tokens it adds between them are neither identifiers nor declarations), else
 * `forEachDescendant`'s (`forEachChild`, no JSDoc). Those wrap every node they pass, and
 * `getChildren` scans each node's tokens: on validator's `csCzCheck` the walks below were a fifth
 * of the readable passes' time, for the few nodes they keep (#1667 01-02).
 */
function descendantsKept(n: Node, keep: (c: ts.Node) => boolean, jsDoc: boolean): Node[] {
  const sf = n.getSourceFile();
  const out: Node[] = [];
  // By a stack of its own, in order: a deep expression overflowed recursion (#1370).
  const pending: ts.Node[] = [];
  const pushChildren = (p: ts.Node): void => {
    const children: ts.Node[] = jsDoc ? [...((p as { jsDoc?: ts.Node[] }).jsDoc ?? [])] : [];
    ts.forEachChild(p, (c) => {
      children.push(c);
    });
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i] as ts.Node);
  };
  pushChildren(n.compilerNode);
  for (let c = pending.pop(); c !== undefined; c = pending.pop()) {
    if (keep(c)) out.push(wrappedNode(sf, c));
    pushChildren(c);
  }
  return out;
}

/** The identifiers in a node, in the text's order, and by name. */
function identifiersOf(n: Node): { all: Node[]; byName: Map<string, Node[]> } {
  let got = identifierCache.get(n.compilerNode);
  if (got === undefined) {
    const all = descendantsKept(n, (c) => c.kind === ts.SyntaxKind.Identifier, true);
    const byName = new Map<string, Node[]>();
    for (const id of all) {
      const t = id.getText();
      const list = byName.get(t);
      if (list === undefined) byName.set(t, [id]);
      else list.push(id);
    }
    got = { all, byName };
    identifierCache.set(n.compilerNode, got);
  }
  return got;
}

/** The identifiers in a node with one name, in the text's order. */
const identifiersNamed = (n: Node, name: string): Node[] => identifiersOf(n).byName.get(name) ?? [];

/** The kinds of a declaring node: a variable, parameter, function, class or binding element, which a name binds. */
const DECLARING_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.BindingElement,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ClassExpression,
]);

/** The declaring nodes in a node whose name's text is `name`, in the text's order. */
function declarationsNamed(n: Node, name: string): Node[] {
  let byName = declarationCache.get(n.compilerNode);
  if (byName === undefined) {
    byName = new Map();
    for (const z of descendantsKept(n, (c) => DECLARING_KINDS.has(c.kind), true)) {
      const t = (z as unknown as { getNameNode(): Node | undefined }).getNameNode()?.getText();
      if (t === undefined) continue;
      const list = byName.get(t);
      if (list === undefined) byName.set(t, [z]);
      else list.push(z);
    }
    declarationCache.set(n.compilerNode, byName);
  }
  return byName.get(name) ?? [];
}

/**
 * What a function of a file's text alone gave for each of the last texts it was asked about: the
 * passes ask again of an unchanged text (each a walk of every node through ts-morph's wrappers).
 */
function byText<T>(size: number, of: (file: SourceFile) => T): (file: SourceFile) => T {
  const kept = new Map<string, T>();
  return (file) => {
    const text = file.getFullText();
    const hit = kept.get(text);
    if (hit !== undefined) {
      kept.delete(text);
      kept.set(text, hit);
      return hit;
    }
    const value = of(file);
    kept.set(text, value);
    if (kept.size > size) kept.delete(kept.keys().next().value as string);
    return value;
  };
}

const assignedNamesOf = byText(32, assignedNamesUncached);
/** Names the text assigns anywhere after their declaration (a `let` given a value, a param set). */
function assignedNames(file: SourceFile): Set<string> {
  return new Set(assignedNamesOf(file));
}

function assignedNamesUncached(file: SourceFile): Set<string> {
  const out = new Set<string>();
  const target = (n: Node): void => {
    if (Node.isIdentifier(n)) out.add(n.getText());
    else if (Node.isParenthesizedExpression(n)) target(n.getExpression());
    else if (Node.isArrayLiteralExpression(n)) for (const e of n.getElements()) target(e);
    else if (Node.isObjectLiteralExpression(n))
      for (const p of n.getProperties()) {
        if (Node.isPropertyAssignment(p)) target(p.getInitializerOrThrow());
        else if (Node.isShorthandPropertyAssignment(p)) out.add(p.getName());
        else if (Node.isSpreadAssignment(p)) target(p.getExpression());
      }
    else if (Node.isSpreadElement(n)) target(n.getExpression());
  };
  for (const n of descendantsKept(file, (c) => ASSIGNING_KINDS.has(c.kind), false)) {
    if (Node.isBinaryExpression(n)) {
      const op = n.getOperatorToken().getKind();
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment)
        target(n.getLeft());
    } else if (Node.isPrefixUnaryExpression(n) || Node.isPostfixUnaryExpression(n)) {
      const op = n.getOperatorToken();
      if (op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken)
        target(n.getOperand());
    } else if (Node.isForInStatement(n) || Node.isForOfStatement(n)) {
      const init = n.getInitializer();
      if (!Node.isVariableDeclarationList(init)) target(init);
    } else if (Node.isVariableDeclaration(n)) {
      // A `let` or `var` declared without a value is given one later.
      const list = n.getParent();
      if (Node.isVariableDeclarationList(list) && list.getDeclarationKind() !== "const") {
        if (n.getInitializer() === undefined) out.add(n.getName());
      }
    }
  }
  return out;
}

/** The kinds assignedNamesUncached reads. */
const ASSIGNING_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BinaryExpression,
  ts.SyntaxKind.PrefixUnaryExpression,
  ts.SyntaxKind.PostfixUnaryExpression,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.VariableDeclaration,
]);

/** The kinds whose statements statementLists reads. */
const STATEMENT_LIST_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.Block,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.DefaultClause,
  ts.SyntaxKind.ModuleBlock,
]);

/** The statements a statement list holds, for a block, a file, a case clause or a module body. */
function statementLists(file: SourceFile): Node[][] {
  const lists: Node[][] = [file.getStatements()];
  for (const n of descendantsKept(file, (c) => STATEMENT_LIST_KINDS.has(c.kind), false))
    lists.push((n as Node & { getStatements(): Node[] }).getStatements());
  return lists;
}

/** Whether `ref`, inside statement `stmt`, is evaluated once, unconditionally, by the statement itself. */
function evaluatedOnce(ref: Node, stmt: Node, shortCircuits = false): boolean {
  let child: Node = ref;
  for (let n = ref.getParent(); n !== undefined; child = n, n = n.getParent()) {
    if (
      Node.isFunctionLikeDeclaration(n) ||
      Node.isClassDeclaration(n) ||
      Node.isClassExpression(n) ||
      Node.isArrowFunction(n) ||
      Node.isFunctionExpression(n)
    )
      return false;
    if (Node.isBinaryExpression(n) && n.getRight() === child) {
      const op = n.getOperatorToken().getKind();
      if (
        (!shortCircuits &&
          (op === ts.SyntaxKind.AmpersandAmpersandToken ||
            op === ts.SyntaxKind.BarBarToken ||
            op === ts.SyntaxKind.QuestionQuestionToken)) ||
        // Of the compound assignments only `&&=`, `||=` and `??=` may skip their value; `h ^=
        // E` evaluates `E` each time (fnv1a's `h ^= s.charCodeAt(i)`).
        (!shortCircuits &&
          (op === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
            op === ts.SyntaxKind.BarBarEqualsToken ||
            op === ts.SyntaxKind.QuestionQuestionEqualsToken))
      )
        return false;
    }
    if (!shortCircuits && Node.isConditionalExpression(n) && n.getCondition() !== child)
      return false;
    // An optional chain skips what follows it when its head is nullish.
    if (
      (Node.isPropertyAccessExpression(n) ||
        Node.isElementAccessExpression(n) ||
        Node.isCallExpression(n)) &&
      n.getExpression() !== child &&
      ts.isOptionalChain(n.compilerNode)
    )
      return false;
    if (n === stmt) {
      if (Node.isExpressionStatement(n) || Node.isReturnStatement(n) || Node.isThrowStatement(n))
        return true;
      if (Node.isVariableStatement(n)) return true;
      if (Node.isIfStatement(n)) return n.getExpression() === child;
      if (Node.isSwitchStatement(n)) return n.getExpression() === child;
      if (Node.isForOfStatement(n) || Node.isForInStatement(n)) return n.getExpression() === child;
      return false;
    }
    if (Node.isStatement(n) || Node.isCaseClause(n) || Node.isDefaultClause(n)) return false;
  }
  return false;
}

/**
 * Whether everything `stmt` evaluates before `ref` is a literal or a name nothing assigns: a
 * value evaluated in place of `ref` cannot change it, and it cannot change the value.
 */
function inertBefore(ref: Node, stmt: Node, assigned: Set<string>): boolean {
  const start = ref.getStart();
  let ok = true;
  const visit = (n: Node): void => {
    if (!ok || n.getStart() >= start) return;
    if (n.getEnd() <= start) {
      // A name assigned to with `=` is not read: what it binds is fixed by where it is written.
      const p = n.getParent();
      if (
        Node.isIdentifier(n) &&
        Node.isBinaryExpression(p) &&
        p.getLeft() === n &&
        p.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken
      )
        return;
      // A method's callee or a member write's target on a name: the lift reads it as part of the
      // call or the write, after the arguments (`o.m(x)`, `o[k](x)`, `o.p = x`), so it is inert.
      if (
        (Node.isPropertyAccessExpression(n) || Node.isElementAccessExpression(n)) &&
        inert(n.getExpression(), assigned) &&
        (Node.isPropertyAccessExpression(n) || inert(n.getArgumentExpressionOrThrow(), assigned)) &&
        ((Node.isCallExpression(p) && p.getExpression() === n) ||
          (Node.isBinaryExpression(p) &&
            p.getLeft() === n &&
            p.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken)) &&
        !n.hasQuestionDotToken()
      )
        return;
      // Wholly before the use: every evaluating node in it must be inert.
      if (!inert(n, assigned)) ok = false;
      return;
    }
    // Contains the use: check its parts in turn.
    n.forEachChild(visit);
  };
  stmt.forEachChild(visit);
  return ok;
}

/** An operator on two numbers that gives a number and calls nothing on numbers. */
function arithmetic(op: ts.SyntaxKind): boolean {
  return [
    ts.SyntaxKind.PlusToken,
    ts.SyntaxKind.MinusToken,
    ts.SyntaxKind.AsteriskToken,
    ts.SyntaxKind.SlashToken,
    ts.SyntaxKind.PercentToken,
    ts.SyntaxKind.AsteriskAsteriskToken,
    ts.SyntaxKind.LessThanLessThanToken,
    ts.SyntaxKind.GreaterThanGreaterThanToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
    ts.SyntaxKind.AmpersandToken,
    ts.SyntaxKind.BarToken,
    ts.SyntaxKind.CaretToken,
  ].includes(op);
}

function inert(n: Node, assigned: Set<string>): boolean {
  if (Node.isIdentifier(n)) return !assigned.has(n.getText());
  if (
    Node.isStringLiteral(n) ||
    Node.isNumericLiteral(n) ||
    Node.isNoSubstitutionTemplateLiteral(n) ||
    Node.isTrueLiteral(n) ||
    Node.isFalseLiteral(n) ||
    Node.isNullLiteral(n) ||
    Node.isBigIntLiteral(n) ||
    Node.isRegularExpressionLiteral(n) ||
    Node.isThisExpression(n)
  )
    return true;
  if (Node.isParenthesizedExpression(n)) return inert(n.getExpression(), assigned);
  // An object's entry under a plain key: evaluating it evaluates its value (bytes' `map`).
  if (Node.isPropertyAssignment(n) && !Node.isComputedPropertyName(n.getNameNode())) {
    const v = n.getInitializer();
    return v !== undefined && inert(v, assigned);
  }
  // Arithmetic on numbers written as literals (`1 << 10`): it can do nothing but give its value.
  if (Node.isBinaryExpression(n)) {
    const op = n.getOperatorToken().getKind();
    const numeric = (e: Node): boolean =>
      Node.isNumericLiteral(e) ||
      (Node.isParenthesizedExpression(e) && numeric(e.getExpression())) ||
      (Node.isBinaryExpression(e) &&
        arithmetic(e.getOperatorToken().getKind()) &&
        numeric(e.getLeft()) &&
        numeric(e.getRight()));
    return arithmetic(op) && numeric(n);
  }
  const k = n.getKind();
  // Syntax that evaluates nothing: keywords, punctuation, declared names, modifiers.
  if (k >= ts.SyntaxKind.FirstPunctuation && k <= ts.SyntaxKind.LastPunctuation) return true;
  if (k >= ts.SyntaxKind.FirstKeyword && k <= ts.SyntaxKind.LastKeyword) return true;
  if (Node.isVariableDeclarationList(n) || Node.isVariableDeclaration(n))
    return n.getChildren().every((c) => inert(c, assigned));
  if (Node.isSyntaxList(n)) return n.getChildren().every((c) => inert(c, assigned));
  return false;
}

/**
 * Whether evaluating `e` can do nothing but give its value: names, literals, member reads of
 * them, and the operators of comparison, arithmetic, `typeof` and `void` over those. Such a value is
 * the same where it is evaluated only when a short circuit takes its side (narrowedMoves).
 */
function effectFree(e: Node): boolean {
  if (Node.isParenthesizedExpression(e)) return effectFree(e.getExpression());
  if (
    Node.isIdentifier(e) ||
    Node.isStringLiteral(e) ||
    Node.isNumericLiteral(e) ||
    Node.isNoSubstitutionTemplateLiteral(e) ||
    Node.isTrueLiteral(e) ||
    Node.isFalseLiteral(e) ||
    Node.isNullLiteral(e) ||
    Node.isBigIntLiteral(e)
  )
    return true;
  if (Node.isPropertyAccessExpression(e)) return effectFree(e.getExpression());
  if (Node.isTypeOfExpression(e) || Node.isVoidExpression(e)) return effectFree(e.getExpression());
  if (Node.isPrefixUnaryExpression(e))
    return (
      [ts.SyntaxKind.ExclamationToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(
        e.getOperatorToken(),
      ) && effectFree(e.getOperand())
    );
  if (Node.isBinaryExpression(e)) {
    const op = e.getOperatorToken().getKind();
    const ops = [
      ts.SyntaxKind.LessThanToken,
      ts.SyntaxKind.LessThanEqualsToken,
      ts.SyntaxKind.GreaterThanToken,
      ts.SyntaxKind.GreaterThanEqualsToken,
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
      ts.SyntaxKind.PlusToken,
      ts.SyntaxKind.MinusToken,
      ts.SyntaxKind.AsteriskToken,
      ts.SyntaxKind.SlashToken,
      ts.SyntaxKind.PercentToken,
    ];
    return ops.includes(op) && effectFree(e.getLeft()) && effectFree(e.getRight());
  }
  return false;
}

/** `[]` or `{}`: a new value whose making runs nothing. */
const freshEmpty = (e: Node): boolean =>
  (Node.isArrayLiteralExpression(e) && e.getElements().length === 0) ||
  (Node.isObjectLiteralExpression(e) && e.getProperties().length === 0) ||
  (Node.isParenthesizedExpression(e) && freshEmpty(e.getExpression()));

const isFunctionValue = (e: Node): boolean =>
  Node.isArrowFunction(e) ||
  Node.isFunctionExpression(e) ||
  Node.isClassExpression(e) ||
  (Node.isParenthesizedExpression(e) && isFunctionValue(e.getExpression())) ||
  (Node.isBinaryExpression(e) && e.getOperatorToken().getKind() === ts.SyntaxKind.CommaToken);

/**
 * An arrow or function expression, bare or kept nameless by `(0, f)`: the function itself, which
 * evaluates nothing as it is made. Undefined for anything else.
 */
function anonymousFunction(e: Node): Node | undefined {
  if (Node.isArrowFunction(e) || Node.isFunctionExpression(e)) return e;
  if (Node.isParenthesizedExpression(e)) return anonymousFunction(e.getExpression());
  if (
    Node.isBinaryExpression(e) &&
    e.getOperatorToken().getKind() === ts.SyntaxKind.CommaToken &&
    Node.isNumericLiteral(e.getLeft())
  ) {
    const right = e.getRight();
    return Node.isArrowFunction(right) || Node.isFunctionExpression(right) ? right : undefined;
  }
  return undefined;
}

const isMemberRead = (e: Node): boolean =>
  Node.isPropertyAccessExpression(e) ||
  Node.isElementAccessExpression(e) ||
  (Node.isParenthesizedExpression(e) && isMemberRead(e.getExpression())) ||
  Node.isNonNullExpression(e);

/** The text to write in place of `ref` for value `e`, or undefined where it may not go there. */
function replacement(ref: Node, e: Node): string | undefined {
  const parent = ref.getParentOrThrow();
  const asCallee =
    ((Node.isCallExpression(parent) || Node.isNewExpression(parent)) &&
      parent.getExpression() === ref) ||
    (Node.isTaggedTemplateExpression(parent) && parent.getTag() === ref);
  if (asCallee && isMemberRead(e)) return undefined;
  const asArgument =
    (Node.isCallExpression(parent) || Node.isNewExpression(parent)) &&
    (parent.getArguments() as Node[]).includes(ref);
  // Where a function is not named by where it is written: an argument, a call's callee (`(() =>
  // ..)()`), a return, an array's element, an arm of `?:`, `||`, `&&` or `??`, the value assigned
  // to a member (`o.p = ..`; a name, `x = ..`, names it).
  const calledHere = Node.isCallExpression(parent) && parent.getExpression() === ref;
  const unnamed =
    asArgument ||
    calledHere ||
    (Node.isReturnStatement(parent) && parent.getExpression() === ref) ||
    Node.isArrayLiteralExpression(parent) ||
    Node.isConditionalExpression(parent) ||
    (Node.isBinaryExpression(parent) &&
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(parent.getOperatorToken().getKind())) ||
    (Node.isBinaryExpression(parent) &&
      parent.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
      parent.getRight() === ref &&
      isMemberRead(parent.getLeft()));
  // There `(0, (x) => ..)` is `(x) => ..`.
  const fn = unnamed ? anonymousFunction(e) : undefined;
  if (fn !== undefined) return calledHere ? `(${fn.getText()})` : fn.getText();
  if (isFunctionValue(e) && !asArgument) return undefined;
  // A shorthand property `{ $v3 }` names its key by the value's name.
  if (Node.isShorthandPropertyAssignment(parent)) return undefined;
  const text = e.getText();
  const bare =
    Node.isIdentifier(e) ||
    Node.isLiteralExpression(e) ||
    Node.isTrueLiteral(e) ||
    Node.isFalseLiteral(e) ||
    Node.isNullLiteral(e) ||
    Node.isThisExpression(e) ||
    Node.isParenthesizedExpression(e) ||
    ((asArgument ||
      Node.isArrayLiteralExpression(parent) ||
      (Node.isPropertyAssignment(parent) && parent.getInitializer() === ref)) &&
      !(
        Node.isBinaryExpression(e) && e.getOperatorToken().getKind() === ts.SyntaxKind.CommaToken
      )) ||
    ((Node.isCallExpression(e) ||
      Node.isPropertyAccessExpression(e) ||
      Node.isElementAccessExpression(e) ||
      // A `new` with its arguments binds as a call does (#2348, item 8).
      (Node.isNewExpression(e) && e.compilerNode.arguments !== undefined)) &&
      !(Node.isNewExpression(parent) && parent.getExpression() === ref) &&
      !ts.isOptionalChain(e.compilerNode)) ||
    // A `typeof` is an operand of any binary operator but the left of `**` (#2348, item 8).
    (Node.isTypeOfExpression(e) &&
      Node.isBinaryExpression(parent) &&
      !(
        parent.getOperatorToken().getKind() === ts.SyntaxKind.AsteriskAsteriskToken &&
        parent.getLeft() === ref
      )) ||
    ((Node.isVariableDeclaration(parent) || Node.isReturnStatement(parent)) &&
      !Node.isObjectLiteralExpression(e)) ||
    // A condition is written in its own parentheses.
    ((Node.isIfStatement(parent) ||
      Node.isWhileStatement(parent) ||
      Node.isDoStatement(parent) ||
      Node.isSwitchStatement(parent)) &&
      parent.getExpression() === ref) ||
    (Node.isBinaryExpression(parent) &&
      parent.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
      parent.getRight() === ref) ||
    // An assignment's value binds loosest, `h += a + b`, but for a comma.
    (Node.isBinaryExpression(parent) &&
      parent.getOperatorToken().getKind() >= ts.SyntaxKind.FirstCompoundAssignment &&
      parent.getOperatorToken().getKind() <= ts.SyntaxKind.LastCompoundAssignment &&
      parent.getRight() === ref &&
      !(
        Node.isBinaryExpression(e) && e.getOperatorToken().getKind() === ts.SyntaxKind.CommaToken
      )) ||
    // An element's key is written in its own brackets (#2348, item 8).
    (Node.isElementAccessExpression(parent) && parent.getArgumentExpression() === ref) ||
    // The left of an operator of its own level that groups to the left (`a + b + c`).
    (Node.isBinaryExpression(parent) &&
      Node.isBinaryExpression(e) &&
      parent.getLeft() === ref &&
      sameLevel(parent.getOperatorToken().getKind(), e.getOperatorToken().getKind()));
  return bare ? text : `(${text})`;
}

/** Operators that group to the left, by level. */
const LEFT_LEVELS: readonly (readonly ts.SyntaxKind[])[] = [
  [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken],
  [ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.PercentToken],
  [ts.SyntaxKind.AmpersandAmpersandToken],
  [ts.SyntaxKind.BarBarToken],
  [ts.SyntaxKind.AmpersandToken],
  [ts.SyntaxKind.BarToken],
  [ts.SyntaxKind.CaretToken],
];
/** Whether `(a x b) y c` is `a x b y c`: `x` and `y` of one level that groups to the left. */
function sameLevel(outer: ts.SyntaxKind, inner: ts.SyntaxKind): boolean {
  return LEFT_LEVELS.some((level) => level.includes(outer) && level.includes(inner));
}

/** An expression of literals and operators only, which the lifter may fold where it is written. */
/**
 * Whether a value made of literals alone stays a name: a literal, or one holding a select the lifter
 * folds (`&&`, `||`, `??`, `?:`, `!`).
 */
function foldable(e: Node): boolean {
  let inner = e;
  while (Node.isParenthesizedExpression(inner)) inner = inner.getExpression();
  if (!Node.isBinaryExpression(inner) && !Node.isPrefixUnaryExpression(inner)) return true;
  if (
    Node.isPrefixUnaryExpression(inner) &&
    inner.getOperatorToken() === ts.SyntaxKind.MinusToken
  ) {
    const o = inner.getOperand();
    if (Node.isNumericLiteral(o) || Node.isBigIntLiteral(o)) return true;
  }
  return [inner, ...inner.getDescendants()].some((n) => {
    const k = n.getKind();
    return (
      k === ts.SyntaxKind.AmpersandAmpersandToken ||
      k === ts.SyntaxKind.BarBarToken ||
      k === ts.SyntaxKind.QuestionQuestionToken ||
      k === ts.SyntaxKind.ConditionalExpression ||
      k === ts.SyntaxKind.ExclamationToken ||
      k === ts.SyntaxKind.ObjectLiteralExpression ||
      k === ts.SyntaxKind.ArrayLiteralExpression
    );
  });
}

function constant(e: Node): boolean {
  if (Node.isIdentifier(e)) return e.getText() === "undefined";
  if (Node.isThisExpression(e)) return false;
  if (
    Node.isLiteralExpression(e) ||
    Node.isTrueLiteral(e) ||
    Node.isFalseLiteral(e) ||
    Node.isNullLiteral(e)
  )
    return true;
  if (Node.isTemplateExpression(e) || Node.isCallExpression(e) || Node.isNewExpression(e))
    return false;
  if (Node.isFunctionLikeDeclaration(e) || Node.isArrowFunction(e) || Node.isClassExpression(e))
    return false;
  // `{ k: v }`: a key written bare is a key, not a name read (#2348, item 8).
  if (Node.isPropertyAssignment(e)) {
    const key = e.getNameNode();
    const value = e.getInitializer();
    const keyConstant = Node.isComputedPropertyName(key) ? constant(key.getExpression()) : true;
    return keyConstant && value !== undefined && constant(value);
  }
  return e.getChildren().every((c) => {
    const k = c.getKind();
    if (k >= ts.SyntaxKind.FirstPunctuation && k <= ts.SyntaxKind.LastPunctuation) return true;
    if (k >= ts.SyntaxKind.FirstKeyword && k <= ts.SyntaxKind.LastKeyword) return true;
    return Node.isSyntaxList(c) ? c.getChildren().every(constant) : constant(c);
  });
}

/** A `let` or `var` declaring names with no value, `undefined` or a literal (`null`, `true` and `false` included). */
function evaluatesNothing(stmt: Node, assigned?: Set<string>): boolean {
  if (!Node.isVariableStatement(stmt)) return false;
  // A const holding a name nothing assigns, an alias: reading it evaluates nothing (#2348).
  if (stmt.getDeclarationKind() === "const")
    return (
      assigned !== undefined &&
      stmt.getDeclarations().every((d) => {
        const init = d.getInitializer();
        return (
          Node.isIdentifier(d.getNameNode()) &&
          init !== undefined &&
          Node.isIdentifier(init) &&
          !assigned.has(init.getText())
        );
      })
    );
  return stmt.getDeclarations().every((d) => {
    const init = d.getInitializer();
    return (
      Node.isIdentifier(d.getNameNode()) &&
      (init === undefined ||
        (Node.isIdentifier(init) && init.getText() === "undefined") ||
        Node.isLiteralExpression(init) ||
        Node.isNullLiteral(init) ||
        Node.isTrueLiteral(init) ||
        Node.isFalseLiteral(init))
    );
  });
}

interface TextEdit {
  readonly pos: number;
  readonly end: number;
  readonly text: string;
}

/**
 * The writes of one round: each value whose next statement is its one use, written in. A statement
 * takes part in one write a round (as the declaration or as the use), so the writes do not overlap;
 * a chain of values is written in over several rounds.
 */
function inlineRound(file: SourceFile): TextEdit[] {
  const assigned = assignedNames(file);
  const uses = new Map<string, Node[]>();
  file.forEachDescendant((n) => {
    if (Node.isIdentifier(n) && EMITTER_NAME.test(n.getText())) {
      const at = uses.get(n.getText());
      if (at === undefined) uses.set(n.getText(), [n]);
      else at.push(n);
    }
  });
  const text = file.getFullText();
  const edits: TextEdit[] = [];
  const touched = new Set<Node>();
  for (const list of statementLists(file)) {
    for (let i = 0; i + 1 < list.length; i++) {
      const decl = list[i] as Node;
      if (touched.has(decl)) continue;
      if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "const") continue;
      const decls = decl.getDeclarations();
      if (decls.length !== 1) continue;
      const d = decls[0] as import("ts-morph").VariableDeclaration;
      const name = d.getNameNode();
      if (
        !Node.isIdentifier(name) ||
        !EMITTER_NAME.test(name.getText()) ||
        d.getTypeNode() !== undefined
      )
        continue;
      const init = d.getInitializer();
      // An object or array of literals alone (a table) is made where it is used (#2348): making it
      // evaluates nothing, and nothing else holds it, so it may move past any statement, as a
      // function may.
      const table =
        init !== undefined &&
        (Node.isObjectLiteralExpression(init) || Node.isArrayLiteralExpression(init)) &&
        constant(init);
      const movable = table || (init !== undefined && anonymousFunction(init) !== undefined);
      // Any other value made of literals alone stays a name where the lifter would fold it written
      // in (a select: `false && x`), or where it is a literal; arithmetic on literals (`1 << 10`,
      // bytes' `map`) the lifter keeps as it is, so it is written in.
      if (init === undefined || (!movable && constant(init) && foldable(init))) continue;
      // `super(..)`'s value is `this`, but TypeScript types the call `void`: it stays a name.
      if (
        Node.isCallExpression(init) &&
        init.getExpression().getKind() === ts.SyntaxKind.SuperKeyword
      )
        continue;
      // Declarations that evaluate nothing may stand between the value and its use.
      let j = i + 1;
      while (j + 1 < list.length && evaluatesNothing(list[j] as Node, assigned)) j++;
      // A function or a table made where it is used may move past any statement: making it
      // observes nothing.
      if (movable) {
        const at = (uses.get(name.getText()) ?? []).find((n) => n.getStart() >= decl.getEnd());
        const k =
          at === undefined
            ? -1
            : list.findIndex(
                (st, n) => n > i && st.getStart() <= at.getStart() && at.getEnd() <= st.getEnd(),
              );
        if (k > j) j = k;
      }
      const stmt = list[j] as Node;
      if (touched.has(stmt)) continue;
      const blockEnd = (list[list.length - 1] as Node).getEnd();
      const refs = (uses.get(name.getText()) ?? []).filter(
        (n) => n.getStart() >= decl.getEnd() && n.getEnd() <= blockEnd,
      );
      if (refs.length !== 1) continue;
      const ref = refs[0] as Node;
      if (ref.getStart() < stmt.getStart() || ref.getEnd() > stmt.getEnd()) continue;
      // A function made where it is used reads nothing as it is made (it holds its names, not their
      // values), so what is read before its use may be read before it is made.
      // A function may be made in one arm of a choice (tslib's `__createBinding = Object.create ?
      // function … : function …`): making it evaluates nothing, so making it only where it is used
      // is the same.
      const fnValue = init !== undefined && anonymousFunction(init) !== undefined;
      if (!evaluatedOnce(ref, stmt) && !(fnValue && evaluatedOnce(ref, stmt, true))) continue;
      // Past what is not inert, in a block of the file's own (`let X; { … X = …; }`, the lifter's
      // binding of a module's name), only where the whole file lifts the same (bytes' `map`).
      const inModuleBlock =
        Node.isBlock(decl.getParent()) && Node.isSourceFile(decl.getParent()?.getParent());
      const notInert = !movable && !inertBefore(ref, stmt, assigned);
      if (notInert && !inModuleBlock) continue;
      const written = replacement(ref, init);
      if (written === undefined) continue;
      // A write inside another this round (a closure's value written in while its body is) waits
      // for the next round: the outer one copies the text it holds.
      const overlaps = (pos: number, end: number): boolean =>
        edits.some((e) => pos < Math.max(e.end, e.pos + 1) && e.pos < end);
      if (overlaps(decl.getStart(), decl.getEnd()) || overlaps(ref.getStart(), ref.getEnd()))
        continue;
      // The declaration goes with its line when the line holds nothing else.
      let pos = decl.getStart();
      let end = decl.getEnd();
      const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
      const lineEnd = text.indexOf("\n", end);
      if (
        text.slice(lineStart, pos).trim() === "" &&
        lineEnd >= 0 &&
        text.slice(end, lineEnd).trim() === ""
      ) {
        pos = lineStart;
        end = lineEnd + 1;
      }
      const pair: TextEdit[] = [
        { pos: ref.getStart(), end: ref.getEnd(), text: written },
        { pos, end, text: "" },
      ];
      // A function moved past statements is kept only where its function lifts the same: the
      // lifter makes a closure where it is written, ordered against what its captures read (#2348).
      if (movable && !table && j > i + 1 && !keepsGraph(decl, text, pair)) continue;
      if (notInert && !keepsGraph(decl, text, pair)) continue;
      edits.push(...pair);
      touched.add(decl);
      touched.add(stmt);
    }
  }
  return edits;
}

/**
 * The emitted text with each single-use `$vN` written into its one use where that is exact. With
 * `joins: false`, a join is not written as returns or as updates to a name (resultReturns,
 * updatesOnName): the text readableText writes where the checker cannot type the one with them.
 */
export function inlineSingleUse(
  code: string,
  options: { readonly joins?: boolean; readonly stored?: readonly StoredFunction[] } = {},
): string {
  liftsLeft = LIFT_BUDGET;
  budgetSpent = false;
  postfixLeft.left = POSTFIX_LIFTS;
  reassignedLeft.left = REASSIGNED_LIFTS;
  negatedLeft.left = NEGATED_LIFTS;
  emptyLeft.left = EMPTY_LIFTS;
  patternsLeft.left = PATTERNS_LIFTS;
  undefinedLeft.left = UNDEFINED_LIFTS;
  copiedLeft.left = COPIED_LIFTS;
  selfLeft.left = SELF_LIFTS;
  sourceNames = new Map(
    (options.stored ?? []).flatMap((s) => (s.names !== undefined ? [[s.name, s.names]] : [])),
  );
  let once = inlineStages(code, options.joins, undefined);
  // The stages again on what they wrote, while that changes (#1667): a pass's pattern may appear
  // only once a later stage has run (cronlint's `let $v49$ = i; $v49$++; i = $v49$;`, copiedUpdates'
  // case, left by the joins after it). No allowance is reset, so what the passes may lift is the
  // budget stated above. Not where the first run reached it: there the text stays the first run's,
  // which a second run left byte for byte the same on validator's `csCzCheck` at 1.43 times the time.
  for (let again = 0; again < STAGES_AGAIN && !budgetSpent; again++) {
    const next = inlineStages(once, options.joins, undefined);
    if (next === once) break;
    once = next;
  }
  const stored = options.stored;
  if (stored === undefined) return once;
  // A function that drifted (#2348, the steward's 03:45 order, item 4): the passes run again, each
  // pass's rewrite of that function kept only where the function still lifts back after it, so
  // one pass that drifts costs that pass's rewrite, not the function's every rewrite (undoDrift).
  const failing = notLiftingBack(once, stored);
  if (failing.size === 0) return once;
  const fine = notLiftingBack(code, stored);
  const watched = stored.filter((s) => failing.has(s.name) && !fine.has(s.name));
  if (watched.length === 0) return once;
  return inlineStages(code, options.joins, watched);
}

/** How many more times inlineSingleUse runs its stages on their own text while it changes. */
const STAGES_AGAIN = 2;

/**
 * The work the passes of one inlineSingleUse may do (the steward, #1667 12-29 18:45: "the readable
 * passes for one root stop after a stated total of work, keep what they have, and say so"): the
 * characters of the texts they lift to decide a rewrite, counted whether or not a cache answers,
 * so what is written does not depend on what was lifted before. Past it, each rewrite still to
 * decide is refused: the text is what the passes had kept. The checks of the text written
 * (liftBack, statementsLiftBack) are not counted. Measured (cneckar/yakcc#2836): validator's isTaxID
 * closure (165 KB, `csCzCheck`) lifts 7.9 million without it, its passes then 1.6 times main's; at
 * 4 million, 1.16 times. Of the 200 pinned roots four lift more and stop at it: pure-xxhash's
 * `xxh64` and `xxh64Pair` (10.3 million, 155 s), diff's `applyPatches` (8.6) and glob-to-regex's
 * `toRegex` (5.3).
 */
export const LIFT_BUDGET = 4_000_000;

/** What a text written at the budget says (StrictReport.budget, a fetch's note). */
export const BUDGET_SAID = `the readable passes stopped at their budget (${LIFT_BUDGET.toLocaleString("en-US")} characters lifted to decide rewrites): the text is what they had made readable by then`;
let liftsLeft = LIFT_BUDGET;
let budgetSpent = false;

/** Whether `n` more characters may be lifted; false once the budget is spent (and stays spent). */
function spent(n: number): boolean {
  if (unbounded) return true;
  if (own !== undefined) {
    if (n > own.left) return false;
    own.left -= n;
    return true;
  }
  if (budgetSpent || n > liftsLeft) {
    budgetSpent = true;
    return false;
  }
  liftsLeft -= n;
  return true;
}

let unbounded = false;
let toEnd = false;

/**
 * postfixCarries' own allowance, apart from LIFT_BUDGET: it lifts only functions with a postfix
 * chain, and runs after passes that spend the budget on a large closure (pure-xxhash's `xxh64`
 * holds `encodeToScratch`'s chains). Past it, its rewrites still to decide are refused. Measured
 * on the 195 pinned roots (#1309): the most one root's pass lifts is stated on the PR.
 */
const POSTFIX_LIFTS = 400_000;
const postfixLeft = { left: POSTFIX_LIFTS };
let own: { left: number } | undefined;

/**
 * namesReassigned's own allowance, apart from LIFT_BUDGET, as postfixCarries': it lifts only
 * functions with a name the emitter left split, and runs after the passes that spend the budget.
 * Measured on the 205 pinned roots (#1309): the most one root's pass lifts is stated on the PR.
 */
const REASSIGNED_LIFTS = 400_000;
const reassignedLeft = { left: REASSIGNED_LIFTS };
/**
 * doubleNegatedTests' own allowance, as namesReassigned's: it runs last, where the readable budget
 * is often spent, and lifts only functions with a test that negates a negation.
 */
const NEGATED_LIFTS = 200_000;
const negatedLeft = { left: NEGATED_LIFTS };
/** emptyThenArms' own allowance, as doubleNegatedTests'. */
const EMPTY_LIFTS = 200_000;
const emptyLeft = { left: EMPTY_LIFTS };
/** parameterPatterns' own allowance, as emptyThenArms'. */
const PATTERNS_LIFTS = 200_000;
const patternsLeft = { left: PATTERNS_LIFTS };
/**
 * The last selfAssignments' own allowance, as undefinedStarts': it runs after namesReassigned, where
 * the readable budget is spent on a large closure (diff's `applyPatches`, whose `parsePatch` the
 * names pass leaves with 24 `result = result;`, #2896).
 */
const SELF_LIFTS = 400_000;
const selfLeft = { left: SELF_LIFTS };
/** undefinedStarts' own allowance, as parameterPatterns'. */
const UNDEFINED_LIFTS = 200_000;
const undefinedLeft = { left: UNDEFINED_LIFTS };
/** copiedUpdates' own allowance, as undefinedStarts'. */
const COPIED_LIFTS = 200_000;
const copiedLeft = { left: COPIED_LIFTS };

/** The source's names of each stored function's values, by its name (StoredFunction's `names`). */
let sourceNames = new Map<string, Readonly<Record<string, string>>>();

/** The passes left out past the budget under passesToEnd: those added since it was set (#2836). */
const BUDGETED: ReadonlySet<(project: Project, text: string) => string> = new Set([
  sameJoins,
  logicalJoins,
  storesThrough,
  elementUpdates,
  postfixUpdates,
  doubleNegatedTests,
  emptyThenArms,
  parameterPatterns,
  cellLets,
  valueRuns,
  usesMovedUp,
  literalsInPlace,
  doWhiles,
  joinCopies,
  literalJoins,
  nullishForms,
  postfixCarries,
  unusedLets,
  carriedWriteBacks,
  namedWriteBacks,
  defaultsAtParameter,
  loopHeadPatterns,
  joinsOnName,
  guardConditions,
  aliasCopies,
  namesReassigned,
]);

/**
 * `f` with the passes, past their budget, not stopped: the ones added since it was set are left
 * out and the others run to their end. For a text whose functions lift back only from what the
 * passes write, not from the emitter's own text (semver's `satisfies` and `maxSatisfying`): the
 * text the passes before cneckar/yakcc#2836 made lifted back, and so does this one, in about their
 * time.
 */
export function passesToEnd<T>(f: () => T): T {
  const was = toEnd;
  toEnd = true;
  try {
    return f();
  } finally {
    toEnd = was;
  }
}

/**
 * `f` with the passes not stopped at their budget: where a text the passes stopped at it does not
 * lift back (a function the emitter's own text does not lift back either, that only the passes
 * complete: semver's `satisfies`, whose closure lifts 12.3 million), the passes run to their end,
 * not the function refused. The lifts the stopped run made are the cache's, so they run again fast.
 */
export function unbudgeted<T>(f: () => T): T {
  const was = unbounded;
  unbounded = true;
  try {
    return f();
  } finally {
    unbounded = was;
  }
}

/** Whether the last inlineSingleUse stopped at its budget (LIFT_BUDGET), its text what it had kept. */
export function readableBudgetSpent(): boolean {
  return budgetSpent;
}

/**
 * The text after a pass with each watched function that the pass made stop lifting back written as
 * it was before the pass (inlineSingleUse's second run).
 */
export function guarded(before: string, after: string, watched: readonly StoredFunction[]): string {
  if (after === before) return after;
  const broke = [...notLiftingBack(after, watched)].filter(
    (n) =>
      !notLiftingBack(
        before,
        watched.filter((s) => s.name === n),
      ).has(n),
  );
  if (broke.length === 0) return after;
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const now = project.createSourceFile("after.ts", after, { overwrite: true });
  const was = project.createSourceFile("before.ts", before, { overwrite: true });
  const edits: TextEdit[] = [];
  for (const name of broke) {
    const a = declaredFunction(now, name);
    const b = declaredFunction(was, name);
    if (a === undefined || b === undefined) return before;
    edits.push({ pos: a.getStart(), end: a.getEnd(), text: b.getText() });
  }
  const next = edited(after, 0, edits);
  // Kept only where nothing else the pass wrote now fails (a module statement the function's
  // rewrite moved with it): else the pass is not taken at all.
  const still = notLiftingBack(next, watched);
  return [...still].some((n) => !notLiftingBack(before, watched).has(n)) ? before : next;
}

function inlineStages(
  code: string,
  joinsOn: boolean | undefined,
  watched: readonly StoredFunction[] | undefined,
): string {
  const options = { joins: joinsOn };
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const g =
    watched === undefined
      ? (f: (t: string) => string) => f
      : (f: (t: string) => string) => (t: string) => guarded(t, f(t), watched);
  // Copies of a name given its last value (`const t = t$;`) go only in the last rounds: the passes
  // before them read a counted loop's step and a loop's joins in that form.
  const rounds = (from: string, copies = false): string => {
    let text = from;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
      let edits = inlineRound(file);
      if (edits.length === 0) edits = unreadValues(file);
      if (edits.length === 0) edits = aliases(file, copies);
      edits.sort((a, b) => b.pos - a.pos);
      if (edits.length === 0) break;
      for (const e of edits) text = text.slice(0, e.pos) + e.text + text.slice(e.end);
    }
    return text;
  };
  // An early return moves a branch's values to the function's own statements, where their uses
  // may be next to them: the rounds run again on what it writes. (Each pass through `g`, which on
  // inlineSingleUse's second run keeps a pass's rewrite of a watched function only where it still
  // lifts back.)
  // Past the budget, where the passes must end for the text to lift back (toEnd): the passes added
  // since the budget was set (BUDGETED) are left out, the others run to their end.
  const p = (f: (project: Project, t: string) => string) =>
    g((t: string) => {
      if (!budgetSpent || !toEnd) return f(project, t);
      return BUDGETED.has(f) ? t : unbudgeted(() => f(project, t));
    });
  const r = (copies = false) => g((t: string) => rounds(t, copies));
  const once = p(earlyReturns)(
    p(loopJumps)(p(elseIfChains)(p(forLoops)(r()(p(carriedWrites)(r()(p(writesThrough)(code))))))),
  );
  const joins = (text: string): string =>
    options.joins === false
      ? text
      : p(unusedLets)(
          p(elseAfterExit)(
            p(resultReturns)(
              p(returnStates)(
                p(resultReturns)(
                  p(sameJoins)(
                    p(logicalJoins)(
                      p(storesThrough)(
                        p(elementUpdates)(
                          p(postfixUpdates)(
                            p(postfixCarries)(
                              p(cellLets)(
                                p(updatesOnName)(
                                  p(carriedWriteBacks)(
                                    p(namedWriteBacks)(
                                      p(defaultsAtParameter)(
                                        p(loopHeadPatterns)(
                                          p(joinsOnName)(p(guardConditions)(p(aliasCopies)(text))),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
  const earlyJoins = (text: string): string =>
    options.joins === false ? text : p(earlyReturns)(p(elseAfterExit)(p(resultReturns)(text)));
  // A return state taken in an `else` arm, once the rounds have written its condition's value in
  // place, leaves that arm one `if`: written `else if`.
  // A name the source assigns in turn, last: what the passes before write in place is in place.
  // Then a join it named as its value leaves `x = x;`, which goes (#2896: graph format 9 writes a
  // branch's joins in another order, and bytes' `parse` kept `floatValue = floatValue;`).
  // Its removal can leave an arm empty or holding one `if`: the empty arm and the `else if` passes
  // run once more after it (#2896: 9 roots kept `else { if … }` and 3 an empty block).
  return p(elseIfChains)(
    p(emptyThenArms)(
      p(lastSelfAssignments)(
        p(namesReassigned)(
          p(undefinedStarts)(
            p(copiedUpdates)(
              p(parameterPatterns)(
                p(emptyThenArms)(
                  p(doubleNegatedTests)(
                    p(elseIfChains)(
                      r(true)(
                        p(valueRuns)(
                          p(usesMovedUp)(
                            p(doWhiles)(
                              p(literalsInPlace)(
                                p(selfAssignments)(
                                  p(joinCopies)(
                                    p(exhaustiveSwitches)(
                                      joins(
                                        r(true)(
                                          p(negatedBranches)(
                                            earlyJoins(
                                              p(elseIfChains)(
                                                p(literalJoins)(
                                                  p(armStarts)(
                                                    p(onceBindings)(
                                                      p(keyNamedFunctions)(
                                                        p(moduleBindings)(
                                                          p(liftedMoves)(
                                                            r(true)(
                                                              p(destructurings)(
                                                                r(true)(r()(p(nullishForms)(once))),
                                                              ),
                                                            ),
                                                          ),
                                                        ),
                                                      ),
                                                    ),
                                                  ),
                                                ),
                                              ),
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/** The last statement an arm runs: a block's last, or the statement itself; none for `{}`. */
function lastRun(st: Node): Node | undefined {
  if (!Node.isBlock(st)) return st;
  const list = st.getStatements();
  return list[list.length - 1];
}

/**
 * A join that is returned, written as the returns it joins (#2348, the steward's 03:45 order,
 * item 1): where `r` is a `let` of the statement list that ends `return r;` and nothing else reads
 * it and the source gave it no name (a `$` join), each `r = E;` from which control goes straight to that return (the last statement of an arm
 * of an `if` that does) is written `return E;`, where every path then returns and no other write is
 * left; the `let` and the final return go. A copy into the join (`r = s$;`) becomes `return s$;`,
 * whose join the next round writes the same way. Kept where the lift keeps the graph (keptByLift):
 * `if (c) { return a; } return b;` lifts as the join of `a` and `b` does.
 */
function resultReturns(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    for (const list of statementLists(file))
      for (let k = 1; k < list.length; k++) {
        const ret = list[k] as Node;
        if (!Node.isReturnStatement(ret)) continue;
        const e = ret.getExpression();
        if (e === undefined || !Node.isIdentifier(e)) continue;
        const name = e.getText();
        // A join the source named keeps its name (`let unit; if (…) { unit = "PB"; } … return unit;`).
        if (!name.startsWith("$")) continue;
        const di = list.slice(0, k).findIndex((st) => {
          if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "let") return false;
          const ds = st.getDeclarations();
          return ds.length === 1 && ds[0]?.getName() === name && ds[0]?.getTypeNode() === undefined;
        });
        if (di < 0 || di === k - 1) continue;
        const declSt = list[di] as Node;
        const fn = enclosingFunction(ret);
        // Read by the return alone; written only by statements `name = …;` between, in this function.
        const between = (n: Node) => n.getStart() > declSt.getEnd() && n.getEnd() < ret.getStart();
        const writes: Node[] = [];
        let other = false;
        for (const ref of identifiersNamed(fn, name)) {
          if (ref === e) continue;
          const p = ref.getParent();
          if (
            Node.isVariableDeclaration(p) &&
            p.getNameNode() === ref &&
            p.getParent()?.getParent() === declSt
          )
            continue;
          const st = p?.getParent();
          if (
            p !== undefined &&
            Node.isBinaryExpression(p) &&
            p.getLeft() === ref &&
            p.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
            st !== undefined &&
            Node.isExpressionStatement(st) &&
            enclosingFunction(st) === fn &&
            between(st)
          ) {
            writes.push(st);
            continue;
          }
          other = true;
        }
        if (other || writes.length === 0) continue;
        const edits: TextEdit[] = [];
        let allReturn = true;
        const visit = (st: Node | undefined): void => {
          if (st === undefined) {
            allReturn = false;
            return;
          }
          if (Node.isReturnStatement(st) || Node.isThrowStatement(st)) return;
          if (Node.isBlock(st)) {
            visit(lastRun(st));
            return;
          }
          if (Node.isIfStatement(st)) {
            visit(lastRun(st.getThenStatement()));
            const o = st.getElseStatement();
            if (o === undefined) allReturn = false;
            else visit(lastRun(o));
            return;
          }
          if (writes.includes(st)) {
            const x = (st as import("ts-morph").ExpressionStatement).getExpression();
            const right = (x as import("ts-morph").BinaryExpression).getRight().getText();
            edits.push({ pos: st.getStart(), end: st.getEnd(), text: `return ${right};` });
            return;
          }
          allReturn = false;
        };
        visit(list[k - 1]);
        // Whole or not at all: a join left with some of its writes (`if (c) { return a; } return r$;`)
        // is no easier to read, and the try pass reads the join's shape (tryReturns).
        if (!allReturn || edits.length !== writes.length) continue;
        byFn.set(fn, [
          ...(byFn.get(fn) ?? []),
          {
            key: String(ret.getStart()),
            edits: [...edits, removal(text, ret), removal(text, declSt)],
          },
        ]);
      }
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/** A name the emitter gives a value it makes (`$v4`, `$n23_v30$`): the source named none of these. */
const machineNamed = (name: string): boolean => name.startsWith("$");

/** `n` is a statement's whole test, or the expression of a parenthesized expression. */
function testOrParenthesized(n: Node): boolean {
  const p = n.getParent();
  if (p === undefined) return false;
  if (Node.isParenthesizedExpression(p)) return true;
  return (
    (Node.isIfStatement(p) || Node.isWhileStatement(p) || Node.isDoStatement(p)) &&
    p.getExpression() === n
  );
}

/** `n` is in a loop of its own function: a `return` there is a loop's return state. */
function inLoop(n: Node): boolean {
  const fn = enclosingFunction(n);
  return n
    .getAncestors()
    .some(
      (a) =>
        enclosingFunction(a) === fn &&
        a !== fn &&
        (Node.isForStatement(a) ||
          Node.isForOfStatement(a) ||
          Node.isForInStatement(a) ||
          Node.isWhileStatement(a) ||
          Node.isDoStatement(a)),
    );
}

/** The literals a return state holds where nothing has returned. */
const STATE_LITERALS: ReadonlySet<string> = new Set(["undefined", "false", "true", "null"]);

/** `e` without its parentheses. */
function bare(e: Node): Node {
  let x = e;
  while (Node.isParenthesizedExpression(x)) x = x.getExpression();
  return x;
}

/**
 * The early returns a function's return state stands for, written back (the steward's read of
 * 12-27 07:45, third item). The lifter writes a `return X;` that is not the function's last
 * statement as a return state: a value `V = done ? V : X` and a flag that is `true` after it, the
 * flag joined after a branch as `c ? true : done`, and the statements after it under
 * `if (!done)` (`recordPartialReturn`, `guardTail`). parse-ms's `switch` with returns came back as
 * `$v4$` and `$v26$` and `if (!$v26$) throw`, fnv1a's `if (utf8Buffer) return …;` as `$v34$` and
 * `$v37$`, email-validator's runs of checks as one flag threaded through three. So, in a function:
 * - an `if (c) { …; T = E; }` whose last statement sets a `$` join `T` that only that statement
 *   sets, to `E` (or to `F ? A : E` for a `$` flag `F`), with a later `c ? true : G` in the
 *   statements after the `if`, is `if (c) { …; return E; }`: after it `c` was false, so each
 *   `c ? true : G` is `G` and each read of `T` is `T`'s value before (its initializer);
 * - then a `$` binding that only ever holds one literal (`false`, `undefined`) is that literal,
 *   a conditional or an `if` on a literal is its arm, and a binding nothing reads goes.
 * Whole functions, innermost first; each kept only where it lifts to the graph the function did,
 * with the negations undone (the `if (!done)` guards go, which DEC-EMIT-NEGATED-BRANCH-001's
 * undo reads as the branches they are).
 */
function returnStates(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    const candidates = file
      .getDescendants()
      .filter(
        (n) =>
          Node.isFunctionDeclaration(n) ||
          Node.isFunctionExpression(n) ||
          Node.isArrowFunction(n) ||
          Node.isMethodDeclaration(n),
      )
      .filter(
        (fn) =>
          returnPoints(fn).length > 0 ||
          elseReturnPoints(fn).length > 0 ||
          selectPoints(fn).length > 0,
      );
    // Innermost first: a function holding another candidate waits for a later round.
    const chosen = candidates.filter(
      (fn) =>
        !candidates.some(
          (o) => o !== fn && o.getStart() >= fn.getStart() && o.getEnd() <= fn.getEnd(),
        ),
    );
    for (const fn of chosen) {
      const body = (fn as unknown as { getBody(): Node | undefined }).getBody();
      if (body === undefined || !Node.isBlock(body)) continue;
      const written = writtenBack(project, body.getText());
      if (written === undefined || written === body.getText()) continue;
      byFn.set(fn, [
        {
          key: `states:${fn.getStart()}`,
          edits: [{ pos: body.getStart(), end: body.getEnd(), text: written }],
        },
      ]);
    }
    const kept = keptByLift(text, file, byFn, new Set(), NEGATIONS_UNDONE, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/** The graph with its negated branches undone, counting none: the rewrite keeps the graph. */
const NEGATIONS_UNDONE: Undo = Object.defineProperty(
  (g: DucGraph) => ({ graph: undoNegatedBranches(g).graph, undone: 0 }),
  "name",
  { value: "negationsUndone" },
);

/** The `if (c) { …; T = E; }` statements of `scope` that stand for a return (see returnStates). */
function returnPoints(scope: Node): Node[] {
  const out: Node[] = [];
  const own = (n: Node) =>
    enclosingFunction(n) === (Node.isBlock(scope) ? enclosingFunction(scope) : scope);
  for (const st of scope.getDescendantsOfKind(ts.SyntaxKind.IfStatement)) {
    // An `else` arm stays as it is: the return ends the then-arm (dag's `cycleWithin`).
    if (!own(st)) continue;
    const c = st.getExpression();
    if (!Node.isIdentifier(c)) continue;
    const then = st.getThenStatement();
    if (!Node.isBlock(then)) continue;
    const last = then.getStatements().at(-1);
    if (last === undefined || !Node.isExpressionStatement(last)) continue;
    const x = last.getExpression();
    if (!Node.isBinaryExpression(x) || x.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken)
      continue;
    const t = x.getLeft();
    if (!Node.isIdentifier(t) || !machineNamed(t.getText())) continue;
    if (!t.getText().endsWith("$") && !inLoop(st)) continue;
    // A later `c ? true : G` in the statements after the `if`.
    const after = laterStatements(st);
    const flagged = after.some((a) =>
      a
        .getDescendantsOfKind(ts.SyntaxKind.ConditionalExpression)
        .some((q) => isFlagOf(q, c.getText())),
    );
    if (flagged) out.push(st);
  }
  return out;
}

/**
 * The `if (c) { … } else { …; T = E; }` statements of `scope` that stand for a return in the else
 * arm (see oneStep's rule 1c): as returnPoints, with a later `c ? G : true`, the flag set where `c`
 * is false (pnpm's semverDiff, whose loop returns where two tuples differ, #1667).
 */
function elseReturnPoints(scope: Node): Node[] {
  const out: Node[] = [];
  const own = (n: Node) =>
    enclosingFunction(n) === (Node.isBlock(scope) ? enclosingFunction(scope) : scope);
  for (const st of scope.getDescendantsOfKind(ts.SyntaxKind.IfStatement)) {
    if (!own(st)) continue;
    const c = st.getExpression();
    if (!Node.isIdentifier(c)) continue;
    const other = st.getElseStatement();
    if (other === undefined || !Node.isBlock(other)) continue;
    const last = other.getStatements().at(-1);
    if (last === undefined || !Node.isExpressionStatement(last)) continue;
    const x = last.getExpression();
    if (!Node.isBinaryExpression(x) || x.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken)
      continue;
    const t = x.getLeft();
    if (!Node.isIdentifier(t) || !machineNamed(t.getText())) continue;
    if (!t.getText().endsWith("$") && !inLoop(st)) continue;
    const flagged = laterStatements(st).some((a) =>
      a
        .getDescendantsOfKind(ts.SyntaxKind.ConditionalExpression)
        .some((q) => isFlagOfNot(q, c.getText())),
    );
    if (flagged) out.push(st);
  }
  return out;
}

/** `q` is `c ? G : true`. */
function isFlagOfNot(q: Node, c: string): boolean {
  if (!Node.isConditionalExpression(q)) return false;
  return (
    bare(q.getCondition()).getText() === c &&
    bare(q.getWhenFalse()).getKind() === ts.SyntaxKind.TrueKeyword
  );
}

/** A return the lifter wrote as selects (see oneStep's rule 1b). */
interface SelectPoint {
  /** The statement `F = c ? true : G;`. */
  readonly flag: Statement;
  readonly cond: string;
  /** `X` of a `T = c ? X : U;` beside it, the value returned. */
  readonly value: string | undefined;
  /** `F = G;`, what the flag statement leaves after the return. */
  readonly rest: string;
  /** `T = U;` in the place of the value's select. */
  readonly carried: TextEdit | undefined;
}

function selectPoints(scope: Node): SelectPoint[] {
  const out: SelectPoint[] = [];
  const own = (n: Node) =>
    enclosingFunction(n) === (Node.isBlock(scope) ? enclosingFunction(scope) : scope);
  const selectOf = (st: Node | undefined) => {
    if (st === undefined || !Node.isExpressionStatement(st)) return undefined;
    const x = st.getExpression();
    if (!Node.isBinaryExpression(x) || x.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken)
      return undefined;
    const t = x.getLeft();
    const q = bare(x.getRight());
    if (!Node.isIdentifier(t) || !machineNamed(t.getText())) return undefined;
    // A function's return state is a cell (`$v4$`); a loop's is the loop's carry (`$v30`).
    if (!t.getText().endsWith("$") && !inLoop(st)) return undefined;
    if (!Node.isConditionalExpression(q)) return undefined;
    return { st, t: t.getText(), q };
  };
  for (const st of scope.getDescendantsOfKind(ts.SyntaxKind.ExpressionStatement)) {
    if (!own(st)) continue;
    const f = selectOf(st);
    if (f === undefined || bare(f.q.getWhenTrue()).getKind() !== ts.SyntaxKind.TrueKeyword)
      continue;
    const parent = st.getParent();
    if (!Node.isBlock(parent)) continue;
    const c = bare(f.q.getCondition());
    const list = parent.getStatements();
    const at = list.indexOf(st as Statement);
    // The value's select beside it, on the same condition (a name: it is read twice).
    let carried: TextEdit | undefined;
    let value: string | undefined;
    for (const other of [list[at - 1], list[at + 1]]) {
      const v = selectOf(other);
      if (v === undefined || v.t === f.t || !Node.isIdentifier(c)) continue;
      if (bare(v.q.getCondition()).getText() !== c.getText()) continue;
      value = bare(v.q.getWhenTrue()).getText();
      carried = {
        pos: v.st.getStart(),
        end: v.st.getEnd(),
        text: `${v.t} = ${bare(v.q.getWhenFalse()).getText()};`,
      };
      break;
    }
    out.push({
      flag: st as Statement,
      cond: c.getText(),
      value,
      rest: `${f.t} = ${bare(f.q.getWhenFalse()).getText()};`,
      carried,
    });
  }
  return out;
}

/** `q` is `c ? true : G`. */
function isFlagOf(q: Node, c: string): boolean {
  if (!Node.isConditionalExpression(q)) return false;
  return (
    bare(q.getCondition()).getText() === c &&
    bare(q.getWhenTrue()).getKind() === ts.SyntaxKind.TrueKeyword
  );
}

/** The statements control reaches after `st` within its function: its later siblings, then its block's. */
function laterStatements(st: Node): Node[] {
  const out: Node[] = [];
  let at: Node | undefined = st;
  while (at !== undefined) {
    const parent: Node | undefined = at.getParent();
    if (parent === undefined) break;
    if (Node.isBlock(parent) || Node.isSourceFile(parent)) {
      const list = parent.getStatements();
      out.push(...list.slice(list.indexOf(at as Statement) + 1));
      if (Node.isSourceFile(parent)) break;
      const fnLike = parent.getParent();
      if (
        fnLike === undefined ||
        Node.isFunctionDeclaration(fnLike) ||
        Node.isFunctionExpression(fnLike) ||
        Node.isArrowFunction(fnLike) ||
        Node.isMethodDeclaration(fnLike)
      )
        break;
    }
    at = parent;
  }
  return out;
}

/**
 * A function body with its return points written as returns and its return state folded away
 * (returnStates), or undefined where some step cannot be taken.
 */
function writtenBack(project: Project, body: string): string | undefined {
  let text = body;
  const parse = (t: string) =>
    project.createSourceFile("states.ts", `function __s()${t}`, { overwrite: true });
  const unwrap = (t: string) => t.slice("function __s()".length);
  for (let step = 0; step < 4 * MAX_ROUNDS; step++) {
    const sf = parse(text);
    const edits = oneStep(sf);
    if (edits === undefined) break;
    text = unwrap(edited(sf.getFullText(), 0, edits));
  }
  return text;
}

/** The edits of one step of writtenBack, or undefined where none is left. */
function oneStep(sf: SourceFile): TextEdit[] | undefined {
  const text = sf.getFullText();
  const fn = sf.getStatements()[0] as Node;
  // 1. A return point.
  const [point] = returnPoints(fn);
  if (point !== undefined && Node.isIfStatement(point)) {
    const c = point.getExpression().getText();
    const then = point.getThenStatement() as Block;
    const last = then.getStatements().at(-1) as ExpressionStatement;
    const set = last.getExpression() as BinaryExpression;
    const t = set.getLeft().getText();
    let e = bare(set.getRight());
    if (
      Node.isConditionalExpression(e) &&
      Node.isIdentifier(bare(e.getCondition())) &&
      machineNamed(bare(e.getCondition()).getText())
    )
      e = bare(e.getWhenFalse());
    const decl = fn
      .getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)
      .find((d) => d.getName() === t);
    if (decl === undefined) return undefined;
    const before = decl.getInitializer()?.getText() ?? "undefined";
    const edits: TextEdit[] = [
      { pos: last.getStart(), end: last.getEnd(), text: `return ${e.getText()};` },
    ];
    for (const a of laterStatements(point)) {
      for (const q of a.getDescendantsOfKind(ts.SyntaxKind.ConditionalExpression))
        if (
          isFlagOf(q, c) &&
          !q.getAncestors().some((p) => Node.isConditionalExpression(p) && isFlagOf(p, c))
        )
          edits.push({
            pos: q.getStart(),
            end: q.getEnd(),
            text: bare(q.getWhenFalse()).getText(),
          });
      for (const id of a.getDescendantsOfKind(ts.SyntaxKind.Identifier))
        if (id.getText() === t && !isWrite(id) && !insideAny(id, edits))
          edits.push({ pos: id.getStart(), end: id.getEnd(), text: before });
    }
    // Another write of `T` than this one: not a join only the return sets.
    if (
      fn
        .getDescendantsOfKind(ts.SyntaxKind.Identifier)
        .some((id) => id.getText() === t && isWrite(id) && id !== set.getLeft())
    )
      return undefined;
    return dropOverlaps(edits);
  }
  // 1c. A return point in an else arm (elseReturnPoints): the arm's last statement is
  // `return E;`, and after it `c` was true, so each `c ? G : true` is `G`. Each read of `T` after
  // it is `T`'s value before, its initializer, where nothing else writes `T`; where a later
  // statement does (semverDiff's `if (!F) { T = Y; }` after its loop), the reads stay: on the path
  // past the arm `T` still holds that value, and rule 3 then writes `T = Y; return T;` as a return.
  const [elsePoint] = elseReturnPoints(fn);
  if (elsePoint !== undefined && Node.isIfStatement(elsePoint)) {
    const c = elsePoint.getExpression().getText();
    const other = elsePoint.getElseStatement() as Block;
    const last = other.getStatements().at(-1) as ExpressionStatement;
    const set = last.getExpression() as BinaryExpression;
    const t = set.getLeft().getText();
    const decl = fn
      .getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)
      .find((d) => d.getName() === t);
    if (decl === undefined) return undefined;
    const writes = fn
      .getDescendantsOfKind(ts.SyntaxKind.Identifier)
      .filter((id) => id.getText() === t && isWrite(id) && id !== set.getLeft());
    const later = laterStatements(elsePoint);
    // Every other write of `T` is after the point, outside the loop it returns from.
    if (
      writes.some(
        (w) => !later.some((a) => a.getStart() <= w.getStart() && w.getEnd() <= a.getEnd()),
      )
    )
      return undefined;
    const before = decl.getInitializer()?.getText() ?? "undefined";
    const edits: TextEdit[] = [
      {
        pos: last.getStart(),
        end: last.getEnd(),
        text: `return ${bare(set.getRight()).getText()};`,
      },
    ];
    for (const a of later) {
      for (const q of a.getDescendantsOfKind(ts.SyntaxKind.ConditionalExpression))
        if (
          isFlagOfNot(q, c) &&
          !q.getAncestors().some((p) => Node.isConditionalExpression(p) && isFlagOfNot(p, c))
        )
          edits.push({ pos: q.getStart(), end: q.getEnd(), text: bare(q.getWhenTrue()).getText() });
      if (writes.length === 0)
        for (const id of a.getDescendantsOfKind(ts.SyntaxKind.Identifier))
          if (id.getText() === t && !isWrite(id) && !insideAny(id, edits))
            edits.push({ pos: id.getStart(), end: id.getEnd(), text: before });
    }
    return dropOverlaps(edits);
  }
  // 1b. A return alone in its arm, which the lifter writes as selects with no `if`:
  // `F = c ? true : G;` and, where it returns a value, `T = c ? X : U;` beside it.
  const [sel] = selectPoints(fn);
  if (sel !== undefined) {
    const { flag, cond, value, rest, carried } = sel;
    const lineStart = text.lastIndexOf("\n", flag.getStart() - 1) + 1;
    const pad = text.slice(lineStart, flag.getStart()).replace(/\S.*$/, "");
    const ret = value === undefined ? "return;" : `return ${value};`;
    const edits: TextEdit[] = [
      {
        pos: flag.getStart(),
        end: flag.getEnd(),
        text: `if (${cond}) {\n${pad}  ${ret}\n${pad}}\n${pad}${rest}`,
      },
    ];
    if (carried !== undefined) edits.push(carried);
    // `if (c) continue;` (or `break;`) right after the selects, the lifter's way past the rest of
    // the loop's body on the return: nothing reaches it once the return is written.
    const list = (flag.getParent() as Block).getStatements();
    const after = list
      .slice(list.indexOf(flag) + 1)
      .find((st) => carried === undefined || st.getStart() > carried.end);
    if (
      after !== undefined &&
      Node.isIfStatement(after) &&
      after.getElseStatement() === undefined &&
      bare(after.getExpression()).getText() === cond &&
      (Node.isContinueStatement(after.getThenStatement()) ||
        Node.isBreakStatement(after.getThenStatement())) &&
      inLoop(after)
    )
      edits.push(removal(text, after));
    return edits;
  }
  // 2. A `$` binding that only ever holds one literal is that literal.
  for (const d of fn.getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)) {
    const name = d.getName();
    if (!machineNamed(name) || !Node.isIdentifier(d.getNameNode())) continue;
    const init = d.getInitializer();
    const refs = fn
      .getDescendantsOfKind(ts.SyntaxKind.Identifier)
      .filter((id) => id.getText() === name && id !== d.getNameNode());
    const writes = refs.filter(isWrite);
    const values = new Set<string>([
      ...(init === undefined ? [] : [bare(init).getText()]),
      ...writes
        .map((w) => {
          const p = w.getParent();
          return Node.isBinaryExpression(p) &&
            p.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken
            ? bare(p.getRight()).getText()
            : "?";
        })
        // `F = F;`, what a loop's return state leaves once its return is written (1b), holds
        // nothing new.
        .filter((v) => v !== name),
    ]);
    if (values.size !== 1) continue;
    const [value] = values;
    if (value === undefined || !STATE_LITERALS.has(value)) continue;
    const st = d.getParent()?.getParent();
    if (st === undefined || !Node.isVariableStatement(st) || st.getDeclarations().length !== 1)
      continue;
    const edits: TextEdit[] = [removal(text, st)];
    for (const w of writes) {
      const ws = w.getParent()?.getParent();
      if (ws === undefined || !Node.isExpressionStatement(ws)) return undefined;
      edits.push(removal(text, ws));
    }
    for (const r of refs)
      if (!isWrite(r)) edits.push({ pos: r.getStart(), end: r.getEnd(), text: value });
    return dropOverlaps(edits);
  }
  // 3. `T = X; return T;` for a `$` let read nowhere else, whose initializer is a literal: `return X;`.
  for (const ret of fn.getDescendantsOfKind(ts.SyntaxKind.ReturnStatement)) {
    const r = ret.getExpression();
    if (r === undefined || !Node.isIdentifier(r) || !machineNamed(r.getText())) continue;
    const parent = ret.getParent();
    if (!Node.isBlock(parent)) continue;
    const list = parent.getStatements();
    const prev = list[list.indexOf(ret) - 1];
    if (prev === undefined || !Node.isExpressionStatement(prev)) continue;
    const x = prev.getExpression();
    if (!Node.isBinaryExpression(x) || x.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken)
      continue;
    if (x.getLeft().getText() !== r.getText()) continue;
    const decl = fn
      .getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)
      .find((d) => d.getName() === r.getText());
    const st = decl?.getParent()?.getParent();
    if (
      decl === undefined ||
      st === undefined ||
      !Node.isVariableStatement(st) ||
      st.getDeclarations().length !== 1
    )
      continue;
    if (!STATE_LITERALS.has(decl.getInitializer()?.getText() ?? "undefined")) continue;
    const refs = fn
      .getDescendantsOfKind(ts.SyntaxKind.Identifier)
      .filter((id) => id.getText() === r.getText());
    if (refs.length !== 3) continue;
    return [
      removal(text, st),
      removal(text, prev),
      { pos: ret.getStart(), end: ret.getEnd(), text: `return ${x.getRight().getText()};` },
    ];
  }
  // 4. A statement after one that returns or throws on every path, which nothing reaches.
  for (const b of [fn, ...fn.getDescendantsOfKind(ts.SyntaxKind.Block)]) {
    const list = Node.isBlock(b)
      ? b.getStatements()
      : ((
          (b as import("ts-morph").FunctionDeclaration).getBody() as Block | undefined
        )?.getStatements() ?? []);
    const i = list.findIndex((st) => leaves(st));
    const dead = i >= 0 ? list.slice(i + 1) : [];
    if (dead.length > 0 && !dead.some((st) => Node.isFunctionDeclaration(st)))
      return dead.map((st) => removal(text, st));
  }
  // 5. A conditional, a negation or an `if` on a literal.
  for (const n of fn.getDescendants()) {
    if (Node.isConditionalExpression(n)) {
      const k = bare(n.getCondition()).getText();
      if (k === "false" || k === "undefined" || k === "null")
        return [{ pos: n.getStart(), end: n.getEnd(), text: paren(bare(n.getWhenFalse())) }];
      if (k === "true")
        return [{ pos: n.getStart(), end: n.getEnd(), text: paren(bare(n.getWhenTrue())) }];
    }
    if (
      Node.isPrefixUnaryExpression(n) &&
      n.getOperatorToken() === ts.SyntaxKind.ExclamationToken
    ) {
      const k = bare(n.getOperand()).getText();
      if (k === "false" || k === "undefined" || k === "null")
        return [{ pos: n.getStart(), end: n.getEnd(), text: "true" }];
      if (k === "true") return [{ pos: n.getStart(), end: n.getEnd(), text: "false" }];
    }
    if (Node.isParenthesizedExpression(n) && STATE_LITERALS.has(bare(n).getText()))
      return [{ pos: n.getStart(), end: n.getEnd(), text: bare(n).getText() }];
    // A loop's test on its return state once that is `false`: `true && T` is `T`.
    if (Node.isBinaryExpression(n)) {
      const op = n.getOperatorToken().getKind();
      const k = bare(n.getLeft()).getText();
      if (
        (op === ts.SyntaxKind.AmpersandAmpersandToken && k === "true") ||
        (op === ts.SyntaxKind.BarBarToken && (k === "false" || k === "undefined" || k === "null"))
      )
        return [
          {
            pos: n.getStart(),
            end: n.getEnd(),
            // Bare where the fold is the whole test or already in parentheses.
            text: testOrParenthesized(n) ? bare(n.getRight()).getText() : paren(bare(n.getRight())),
          },
        ];
    }
    if (Node.isIfStatement(n)) {
      const k = bare(n.getExpression()).getText();
      const arm =
        k === "true"
          ? n.getThenStatement()
          : k === "false" || k === "undefined" || k === "null"
            ? n.getElseStatement()
            : null;
      if (arm === null) continue;
      if (arm === undefined) return [removal(text, n)];
      return [{ pos: n.getStart(), end: n.getEnd(), text: unwrapped(text, n, arm) }];
    }
  }
  return undefined;
}

/** An expression written where a conditional stood: parenthesized unless it is one token. */
function paren(e: Node): string {
  return Node.isIdentifier(e) ||
    Node.isLiteralExpression(e) ||
    STATE_LITERALS.has(e.getText()) ||
    Node.isCallExpression(e) ||
    Node.isPropertyAccessExpression(e) ||
    Node.isObjectLiteralExpression(e)
    ? e.getText()
    : `(${e.getText()})`;
}

/** The statements of `arm` written in place of `st`, a level out. */
function unwrapped(text: string, st: Node, arm: Node): string {
  if (!Node.isBlock(arm)) return arm.getText();
  const inner = arm.getStatements();
  const first = inner[0];
  const last = inner.at(-1);
  if (first === undefined || last === undefined) return "";
  const pad =
    /[ \t]*$/.exec(text.slice(text.lastIndexOf("\n", st.getStart() - 1) + 1, st.getStart()))?.[0] ??
    "";
  return text
    .slice(first.getStart(), last.getEnd())
    .split("\n")
    .map((line, i) => (i > 0 && line.startsWith(`${pad}  `) ? line.slice(2) : line))
    .join("\n");
}

/** `id` is written: the left of an assignment, or counted up or down. */
function isWrite(id: Node): boolean {
  const p = id.getParent();
  if (Node.isBinaryExpression(p) && p.getLeft() === id) {
    const k = p.getOperatorToken().getKind();
    return k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
  }
  return (
    (Node.isPrefixUnaryExpression(p) || Node.isPostfixUnaryExpression(p)) &&
    [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(p.getOperatorToken())
  );
}

const insideAny = (n: Node, edits: readonly TextEdit[]) =>
  edits.some((e) => n.getStart() >= e.pos && n.getEnd() <= e.end);

/** The edits without one that lies inside an earlier one. */
function dropOverlaps(edits: TextEdit[]): TextEdit[] {
  const out: TextEdit[] = [];
  for (const e of edits) if (!out.some((o) => e.pos < o.end && o.pos < e.end)) out.push(e);
  return out;
}

/** Whether control never goes on past a statement: it returns or throws on every path. */
function leaves(st: Node | undefined): boolean {
  if (st === undefined) return false;
  if (Node.isReturnStatement(st) || Node.isThrowStatement(st)) return true;
  if (Node.isBlock(st)) return leaves(lastRun(st));
  if (Node.isIfStatement(st)) return leaves(st.getThenStatement()) && leaves(st.getElseStatement());
  return false;
}

/**
 * An `else` after an arm that leaves (#2348, item 1): `if (c) { …; return a; } else { S }` is
 * `if (c) { …; return a; } S`, as a source writes a run of early returns (lukeed/ms's `format`:
 * `if (abs < SEC) return …; if (abs < MIN) return …;`), which the joins written as returns
 * (resultReturns) otherwise leave nested `else { if … }`. Where the `if` is a statement of a block,
 * the else declares no function or class of its own, and nothing else in that block is named as a
 * declaration of the else is, and not within a `try` block of the same function. Kept where the
 * lift keeps the graph (keptByLift).
 */
function elseAfterExit(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    let last = -1;
    for (const n of file.getDescendantsOfKind(ts.SyntaxKind.IfStatement)) {
      const other = n.getElseStatement();
      const parent = n.getParent();
      if (other === undefined || n.getStart() < last) continue;
      if (!Node.isBlock(parent) && !Node.isSourceFile(parent)) continue;
      if (!leaves(n.getThenStatement())) continue;
      // Not within a `try` of the same function: the try pass reads the shape of its blocks'
      // completions (tryReturns), and `if (c) { throw e; } else { return a; }` in a `try` lifts
      // apart from `if (c) { throw e; } return a;` there (the gate's emit-super-in-try).
      const fn = enclosingFunction(n);
      if (
        n
          .getAncestors()
          .some(
            (a) =>
              Node.isTryStatement(a) &&
              a.getTryBlock().containsRange(n.getPos(), n.getEnd()) &&
              enclosingFunction(a) === fn,
          )
      )
        continue;
      const own = Node.isBlock(other) ? other.getStatements() : [other];
      const names: string[] = [];
      let refuse = false;
      for (const st of own) {
        if (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) refuse = true;
        if (Node.isVariableStatement(st))
          for (const d of st.getDeclarations()) {
            const nm = d.getNameNode();
            if (Node.isIdentifier(nm)) names.push(nm.getText());
            else refuse = true;
          }
      }
      if (refuse) continue;
      const outside = (id: Node) =>
        id.getStart() < other.getStart() || id.getEnd() > other.getEnd();
      if (names.some((nm) => identifiersNamed(parent, nm).some(outside))) continue;
      const lineStart = text.lastIndexOf("\n", n.getStart()) + 1;
      const indent = text.slice(lineStart, n.getStart());
      if (indent.trim() !== "") continue;
      let rest: string;
      if (Node.isBlock(other)) {
        const lines = text.slice(other.getStart() + 1, other.getEnd() - 1).split("\n");
        while (lines.length > 0 && (lines[0] ?? "").trim() === "") lines.shift();
        while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") lines.pop();
        if (lines.length === 0 || lines.some((l) => l.length > 0 && !l.startsWith(`${indent}  `)))
          continue;
        rest = lines.map((l) => l.slice(2)).join("\n");
      } else rest = `${indent}${other.getText()}`;
      const then = n.getThenStatement();
      byFn.set(enclosingFunction(n), [
        ...(byFn.get(enclosingFunction(n)) ?? []),
        {
          key: String(n.getStart()),
          edits: [{ pos: then.getEnd(), end: n.getEnd(), text: `\n${rest}` }],
        },
      ]);
      last = n.getEnd();
    }
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A join that starts as a name the function assigns, written as updates to that name (#2348, the
 * steward's 03:45 order, item 1; crc32's `if (what < 0) what = 0xFFFFFFFF + what + 1`):
 * `let t$ = n; … t$ = e; … t$ …` is `… n = e; … n …`, where `n` is a parameter or a `let` of the
 * function (or a `const` alone in its statement, then written `let`; bytes' `unit`), no function within reads it (one that declares its own `n` reads that), the function
 * reads no `arguments`, and nothing reads `n` between the first write of `t$` and the last `n = t$;`
 * (the copy written back, which goes), nor in a loop the copy is not made in, nor, where nothing
 * writes it back, ahead of the copy in the loop it is made in. Kept where the lift keeps the graph
 * (keptByLift).
 */
function updatesOnName(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    const taken = new Set<string>();
    for (const st of file.getDescendantsOfKind(ts.SyntaxKind.VariableStatement)) {
      if (st.getDeclarationKind() !== "let") continue;
      const ds = st.getDeclarations();
      const d = ds[0];
      if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
      const temp = d.getName();
      const init = d.getInitializer();
      if (!/^\$/.test(temp) || init === undefined || !Node.isIdentifier(init)) continue;
      const n = init.getText();
      // A `$` name is taken where it is a `let` (a counter, diff's `trailingWs`), not a value.
      const valueName = /^\$/.test(n);
      // In the file's own statements too (uuid's `for` in a module block): the rewrite is then kept
      // where the whole file lifts the same (keptByLift).
      const fn = enclosingFunction(st);
      if (!Node.isBlock(st.getParent())) continue;
      if (fn !== file && identifiersNamed(fn, "arguments").length > 0) continue;
      // `n` is the function's own parameter or `let`, written nowhere but by it.
      const own = declarationsNamed(fn, n).filter(
        (z) => enclosingFunction(z) === fn || z.getParent() === fn,
      );
      const isParam = own.some((z) => Node.isParameterDeclaration(z) && z.getParent() === fn);
      const isLet = own.some((z) => {
        if (!Node.isVariableDeclaration(z)) return false;
        const list = z.getParent();
        return Node.isVariableDeclarationList(list) && list.getDeclarationKind() !== "const";
      });
      // A `const` alone in its statement is written `let` once the copy's writes are its own.
      const constList = own
        .map((z) => z.getParent())
        .find(
          (list): list is VariableDeclarationList =>
            list !== undefined &&
            Node.isVariableDeclarationList(list) &&
            list.getDeclarationKind() === "const" &&
            list.getDeclarations().length === 1 &&
            Node.isVariableStatement(list.getParent()),
        );
      if (own.length !== 1 || !(isParam || isLet || constList !== undefined)) continue;
      // Not a join (`$v3$`), which the returns read as one, but where nothing reads it after the
      // copy (fnv1a's `h ^= …; h += …;`, written `let a$ = h; a$ ^= …; let b$ = a$; b$ += …; h =
      // b$;`): the copy is then the join's last use, and the join goes on in its name.
      // Read after the copy only up to the copy's first write (whose value reads `n` as the copy),
      // and written nowhere after it.
      // The copy's own reads and writes: those its declaration binds, in its block, not those of
      // another block's copy of the same name (version 8 writes each member store of a module's
      // binding as a block of its own, each with its `let $v1$`: cidr-regex's `.v4` and `.v6`).
      // A use is the declaration's whose scope (the block or function it is declared in) is the
      // nearest of those enclosing it.
      const scopeOf = (z: Node): Node | undefined =>
        z.getAncestors().find((a) => Node.isBlock(a) || Node.isSourceFile(a) || isFunctionNode(a));
      const decls = declarationsNamed(fn, temp).map((z) => ({
        z,
        scope: scopeOf(z),
      }));
      const ownTemps = identifiersNamed(fn, temp).filter((r) => {
        let best: Node | undefined;
        let depth = -1;
        const up = r.getAncestors();
        for (const { z, scope } of decls) {
          const at = scope === undefined ? -1 : up.indexOf(scope);
          if (at !== -1 && (depth === -1 || at < depth)) {
            best = z;
            depth = at;
          }
        }
        return best === d;
      });
      const firstWrite = ownTemps
        .filter((r) => r !== d.getNameNode() && written(r))
        .map((r) => r.getParentOrThrow())[0];
      const deadAfter = identifiersNamed(fn, n).every(
        (r) =>
          r.getStart() < st.getStart() ||
          (!written(r) && firstWrite !== undefined && r.getEnd() <= firstWrite.getEnd()),
      );
      // Only where the copy is made in a loop, whose turn the chain of copies is.
      const carried = st.getAncestors().some((a) => Node.isIterationStatement(a));
      // A const copied to be updated at once (xxh32's `let t$ = $v; t$ ^= $v >>> 13;`, the
      // source's `h ^= h >>> 13`): the copy's first write is the next statement, a compound
      // assignment, and the const is read after the copy only there.
      const next = st.getNextSibling();
      const updatedAtOnce =
        constList !== undefined &&
        deadAfter &&
        next !== undefined &&
        Node.isExpressionStatement(next) &&
        firstWrite === next.getExpression() &&
        Node.isBinaryExpression(firstWrite) &&
        firstWrite.getOperatorToken().getKind() >= ts.SyntaxKind.FirstCompoundAssignment &&
        firstWrite.getOperatorToken().getKind() <= ts.SyntaxKind.LastCompoundAssignment;
      if (
        valueName &&
        (!isLet || n.endsWith("$")) &&
        !(isLet && n.endsWith("$") && deadAfter && carried) &&
        !updatedAtOnce
      )
        continue;
      // A function within that declares its own `n` reads that one, not this.
      const declares = (g: Node) =>
        declarationsNamed(g, n).some((z) => enclosingFunction(z) === g || z.getParent() === g);
      const shadowed = (r: Node) => {
        for (let g = enclosingFunction(r); g !== fn && g !== file; g = enclosingFunction(g))
          if (declares(g)) return true;
        return false;
      };
      const all = identifiersNamed(fn, n).filter((r) => !shadowed(r));
      if (all.some((r) => enclosingFunction(r) !== fn && r.getParent() !== fn)) continue;
      const temps = ownTemps.filter((r) => r !== d.getNameNode());
      if (temps.some((r) => enclosingFunction(r) !== fn)) continue;
      // `n = t$;`, the copy written back: `n = n;`, which goes.
      const backs = temps
        .map((r) => r.getParent()?.getParent())
        .filter((x): x is Node => {
          if (x === undefined || !Node.isExpressionStatement(x)) return false;
          const b = x.getExpression();
          return (
            Node.isBinaryExpression(b) &&
            b.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
            b.getLeft().getText() === n &&
            b.getRight().getText() === temp
          );
        });
      const inBack = (r: Node) =>
        backs.some((b) => r.getStart() >= b.getStart() && r.getEnd() <= b.getEnd());
      const refs = all.filter((r) => !inBack(r));
      const renamed = temps.filter((r) => !inBack(r));
      // Read after the copy only before the copy is first written, until then `n` is its value, or
      // after the last write back, from then on `n` is the copy's.
      const writes = renamed
        .filter((r) => {
          const p = r.getParent();
          return (
            (Node.isBinaryExpression(p) &&
              p.getLeft() === r &&
              p.getOperatorToken().getKind() >= ts.SyntaxKind.FirstAssignment &&
              p.getOperatorToken().getKind() <= ts.SyntaxKind.LastAssignment) ||
            Node.isPostfixUnaryExpression(p) ||
            Node.isPrefixUnaryExpression(p)
          );
        })
        // The write takes effect once its value is made: a read in that value reads `n`.
        .map((r) => r.getParent() as Node);
      // A write in one arm of an `if` and a read in the other do not both run (diff's `segment`,
      // whose array is copied each turn, stored to in one arm and pushed to in the other).
      const exclusive = (w: Node, r: Node): boolean => {
        for (let a = w.getParent(); a !== undefined && a !== fn; a = a.getParent()) {
          if (!Node.isIfStatement(a)) continue;
          const t = a.getThenStatement();
          const e = a.getElseStatement();
          if (e === undefined) continue;
          const inT = (x: Node) => x.getStart() >= t.getStart() && x.getEnd() <= t.getEnd();
          const inE = (x: Node) => x.getStart() >= e.getStart() && x.getEnd() <= e.getEnd();
          if ((inT(w) && inE(r)) || (inE(w) && inT(r))) return true;
        }
        return false;
      };
      const lastBack = Math.max(-1, ...backs.map((b) => b.getEnd()));
      // A later `n = E;` in the copy's block, after the copy's last use or with it in `E`, gives
      // `n` its value again (@sindresorhus/fnv1a's `hash ^= …; hash = BigInt.asUintN(size, hash *
      // fnvPrime);`): what reads `n` after it reads that value, as it did.
      const tempEnd = Math.max(...temps.map((r) => r.getEnd()));
      const kill = st
        .getParentOrThrow()
        .getChildSyntaxList()
        ?.getChildren()
        .find((x) => {
          if (x.getStart() <= st.getStart() || !Node.isExpressionStatement(x)) return false;
          const b = x.getExpression();
          return (
            Node.isBinaryExpression(b) &&
            b.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
            b.getLeft().getText() === n &&
            tempEnd <= x.getEnd() &&
            !backs.includes(x)
          );
        });
      const killed = (r: Node) =>
        kill !== undefined &&
        (r.getStart() >= kill.getEnd() ||
          (r === (kill as ExpressionStatement).getExpression().getChildAtIndex(0) &&
            backs.length === 0));
      if (
        refs.some(
          (r) =>
            !killed(r) &&
            writes.some((w) => w.getEnd() <= r.getStart() && !exclusive(w, r)) &&
            (backs.length === 0 || r.getStart() < lastBack),
        )
      )
        continue;
      // A loop that reads `n`: the copy is made in it each turn, and where nothing writes it back, a
      // read ahead of the copy in the loop would read the last turn's write.
      const loopOf = (x: Node) =>
        x.getAncestors().find((a) => a === fn || Node.isIterationStatement(a));
      const within = (x: Node, l: Node) => x.getAncestors().includes(l);
      if (
        refs.some((r) => {
          const l = loopOf(r);
          if (l === undefined || l === fn) return false;
          if (!within(st, l)) return r.getStart() > init.getEnd();
          // `n` declared in the loop is the turn's own: a read ahead of the copy reads this turn's.
          if (own.some((z) => within(z, l))) return false;
          return backs.length === 0 && r.getStart() < st.getStart();
        })
      )
        continue;
      const key = `${fn.getStart()}:${n}`;
      if (taken.has(key)) continue;
      taken.add(key);
      byFn.set(fn, [
        ...(byFn.get(fn) ?? []),
        {
          key: String(st.getStart()),
          edits: [
            removal(text, st),
            // A copy only read and stored through (cidr-regex's `$v1$.v4 = v4`) leaves the name
            // `const`: nothing assigns it.
            ...(constList === undefined || firstWrite === undefined
              ? []
              : [{ pos: constList.getStart(), end: constList.getStart() + 5, text: "let" }]),
            ...backs.map((b) => removal(text, b)),
            ...renamed.map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: n })),
          ],
        },
      ]);
    }
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * An element updated through a copy, written as the update (#2348, the steward's 01:40 on 12-29,
 * item 2; diff's `segment`, whose `parts[parts.length - 1] += segment` came out as four
 * statements): `let t$ = X[K]; t$ op= E; X[K] = t$;`, where `X` and `K` are names or `K` a
 * literal, `E` names neither, and nothing else refers to `t$`, is `X[K] op= E;`: the element read,
 * `E`, the operation and the store, in that order either way. Kept where the lift keeps the
 * function's graph (keptByLift).
 */
function elementUpdates(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    const taken: [number, number][] = [];
    for (const list of statementLists(file))
      for (let k = 0; k + 2 < list.length; k++) {
        const [s0, s1, s2] = [list[k], list[k + 1], list[k + 2]] as Node[];
        if (!Node.isVariableStatement(s0) || s0.getDeclarationKind() !== "let") continue;
        const ds = s0.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
        const t = d.getName();
        const init = d.getInitializer();
        if (!t.startsWith("$") || init === undefined || !Node.isElementAccessExpression(init))
          continue;
        const x = init.getExpression();
        const key = init.getArgumentExpression();
        if (!Node.isIdentifier(x) || key === undefined) continue;
        if (!Node.isIdentifier(key) && !Node.isLiteralExpression(key)) continue;
        if (!Node.isExpressionStatement(s1) || !Node.isExpressionStatement(s2)) continue;
        const u = s1.getExpression();
        if (!Node.isBinaryExpression(u)) continue;
        const op = u.getOperatorToken().getKind();
        if (
          op < ts.SyntaxKind.FirstCompoundAssignment ||
          op > ts.SyntaxKind.LastCompoundAssignment ||
          u.getLeft().getText() !== t
        )
          continue;
        const e = u.getRight();
        if (
          identifiersNamed(e, x.getText()).length > 0 ||
          (Node.isIdentifier(key) && identifiersNamed(e, key.getText()).length > 0)
        )
          continue;
        const st = s2.getExpression();
        if (
          !Node.isBinaryExpression(st) ||
          st.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
          st.getRight().getText() !== t ||
          st.getLeft().getText() !== init.getText()
        )
          continue;
        const fn = enclosingFunction(s0);
        if (fn === file || functionAtom(fn, "") === undefined) continue;
        if (identifiersNamed(fn, t).length !== 3) continue;
        if (taken.some(([a, b]) => s0.getStart() < b && a < s2.getEnd())) continue;
        taken.push([s0.getStart(), s2.getEnd()]);
        byFn.set(fn, [
          ...(byFn.get(fn) ?? []),
          {
            key: String(s0.getStart()),
            edits: [
              {
                pos: s0.getStart(),
                end: s2.getEnd(),
                text: `${init.getText()} ${u.getOperatorToken().getText()} ${e.getText()};`,
              },
            ],
          },
        ]);
      }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A cell written as the variable it is (#2348, the steward's 01:40 on 12-29, item 3; @orcish/dag's
 * `tarjanSCC`, whose `nextIndex` came out `const $v10 = { value: 0 }`): `const c = { value: E };`,
 * where every other reference to `c`, in closures too, is `c.value`, is `let c = E;` with each
 * `c.value` written `c`. The lift makes a cell of a variable a closure assigns, so the text lifts
 * back to the cell; kept where the lift keeps the function's graph (keptByLift).
 */
function cellLets(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const st of file.getDescendantsOfKind(ts.SyntaxKind.VariableStatement)) {
    if (st.getDeclarationKind() !== "const") continue;
    const ds = st.getDeclarations();
    const d = ds[0];
    if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
    const init = d.getInitializer();
    if (init === undefined || !Node.isObjectLiteralExpression(init)) continue;
    const props = init.getProperties();
    const p = props[0];
    if (props.length !== 1 || p === undefined || !Node.isPropertyAssignment(p)) continue;
    if (p.getName() !== "value") continue;
    const value = p.getInitializer();
    if (value === undefined) continue;
    const fn = enclosingFunction(st);
    if (fn === file || functionAtom(fn, "") === undefined) continue;
    const c = d.getName();
    // A function within that declares its own `c` reads that one.
    if (declarationsNamed(fn, c).length !== 1) continue;
    const refs = identifiersNamed(fn, c).filter((r) => r !== d.getNameNode());
    const reads = refs.map((r) => {
      const a = r.getParent();
      return a !== undefined &&
        Node.isPropertyAccessExpression(a) &&
        a.getExpression() === r &&
        a.getName() === "value"
        ? a
        : undefined;
    });
    if (reads.length === 0 || reads.some((a) => a === undefined)) continue;
    byFn.set(fn, [
      ...(byFn.get(fn) ?? []),
      {
        key: String(st.getStart()),
        edits: [
          {
            pos: st.getStart(),
            end: st.getEnd(),
            text: `let ${c} = ${value.getText()};`,
          },
          ...reads.map((a) => ({
            pos: (a as Node).getStart(),
            end: (a as Node).getEnd(),
            text: c,
          })),
        ],
      },
    ]);
  }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * A name the source gives several values of one function, written as the source writes it: one
 * `let` the values are assigned to in turn (#1309 item 3, lane:native's 12-30 19:40; pure-xxhash's
 * `stripes64`, whose `inputLow`, `lowLimb`, `highByLow` each take a lane's value in turn in one loop
 * body). The emitter writes such values as one variable only where they are a join's or a loop
 * carry's (emitFunction's `variables`); else the first value keeps the name and the rest are
 * written `$vN`, which valueNames then names from what each is (`int32`, `imulResult2`). Here, for a
 * name of a stored function's (StoredFunction's `names`) that more than one of the values written
 * in the function have, the declaration whose block holds every read of them, before them all, is
 * the name's `let` (else the first of them, where they are all in one statement list), each other
 * `const X = E` is `name = E`, and every read of one is a read of the name. Kept where the lift
 * keeps the function's graph (keptByLift): a value read after the name is assigned again refuses
 * it, as a function that captures one does.
 */
function namesReassigned(project: Project, code: string): string {
  if (sourceNames.size === 0) return code;
  const was = own;
  own = reassignedLeft;
  try {
    return namesReassignedIn(project, code);
  } finally {
    own = was;
  }
}

function namesReassignedIn(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const st of file.getStatements()) {
    const name = Node.isFunctionDeclaration(st)
      ? st.getName()
      : Node.isVariableStatement(st)
        ? st.getDeclarations()[0]?.getName()
        : undefined;
    const names = name === undefined ? undefined : sourceNames.get(name);
    if (names === undefined) continue;
    // Each function the statement makes, its inner ones and its methods included: the names of
    // each are those of the values it makes, written in it and not in a function inside it.
    const fns = [st, ...st.getDescendants()].filter(isFunctionNode);
    for (const fn of fns) {
      const byName = new Map<string, Identifier[]>();
      const inner = new Set<string>();
      for (const id of fn.getDescendantsOfKind(ts.SyntaxKind.Identifier)) {
        const t = id.getText();
        if (enclosingFunction(id) !== fn) {
          inner.add(t);
          continue;
        }
        const a = byName.get(t);
        if (a === undefined) byName.set(t, [id]);
        else a.push(id);
      }
      // A join's value is written through its temporary, `$vN$`, where the value is not a variable
      // of its own (emitFunction's joins): the temporary is the value's name's too.
      const sourceOf = (key: string): string | undefined =>
        Object.hasOwn(names, key)
          ? names[key]
          : key.endsWith("$") && Object.hasOwn(names, key.slice(0, -1))
            ? names[key.slice(0, -1)]
            : undefined;
      const groups = new Map<string, string[]>();
      for (const key of byName.keys()) {
        const source = sourceOf(key);
        if (source !== undefined && source !== key)
          groups.set(source, [...(groups.get(source) ?? []), key]);
      }
      const items: Checked[] = [];
      for (const [source, keys] of groups) {
        const members = byName.has(source) ? [source, ...keys] : keys;
        if (members.length < 2) continue;
        // Read in a function made in it: that function reads the variable as it is when called.
        if (members.some((m) => inner.has(m))) continue;
        const edits = reassignedEdits(code, fn, source, members, byName);
        if (edits !== undefined) items.push({ key: `${name}:${fn.getStart()}:${source}`, edits });
      }
      if (items.length > 0) byFn.set(fn, items);
    }
  }
  if (byFn.size === 0) return code;
  const kept = keptByLift(code, file, byFn, new Set(), ITSELF, 0);
  return kept.length === 0 ? code : edited(code, 0, kept);
}

/**
 * The edits writing `members` (identifiers of one function `fn`, each declared once by a `const` or
 * `let` of one declaration, with or without a value) as the one `let` named `source`, or undefined
 * where they are not so declared or where one names a parameter, a function or a binding element
 * (namesReassigned). The `let` is in the innermost block that holds every one of them: the first
 * declaration where it is that block's and comes before them all, else `let source;` before the
 * block's statement that holds the first of them.
 */
function reassignedEdits(
  code: string,
  fn: Node,
  source: string,
  members: readonly string[],
  byName: ReadonlyMap<string, readonly Identifier[]>,
): TextEdit[] | undefined {
  const decls: { name: Identifier; decl: VariableDeclaration; st: Node }[] = [];
  for (const m of members) {
    const own = (byName.get(m) ?? []).filter((id) => {
      const d = id.getParent();
      return Node.isVariableDeclaration(d) && d.getNameNode() === id;
    });
    if (own.length !== 1) return undefined;
    const id = own[0] as Identifier;
    const decl = id.getParent() as VariableDeclaration;
    const list = decl.getParent();
    const st = list?.getParent();
    if (!Node.isVariableDeclarationList(list) || !Node.isVariableStatement(st)) return undefined;
    if (list.getDeclarations().length !== 1) return undefined;
    // Not the name of anything else: a parameter, a function, a binding element.
    for (const id2 of byName.get(m) ?? []) {
      const p = id2.getParent();
      if (
        id2 !== id &&
        (Node.isParameterDeclaration(p) || Node.isBindingElement(p) || isFunctionNode(p))
      )
        return undefined;
    }
    decls.push({ name: id, decl, st });
  }
  decls.sort((a, b) => a.st.getStart() - b.st.getStart());
  const occurrences = members
    .flatMap((m) => byName.get(m) ?? [])
    .sort((a, b) => a.getStart() - b.getStart());
  const firstAt = occurrences[0];
  if (firstAt === undefined) return undefined;
  // The innermost block (or function body, or the file) holding every one of them.
  const blockHolds = (b: Node): boolean =>
    occurrences.every((id) => id.getStart() >= b.getStart() && id.getEnd() <= b.getEnd());
  let block: Node | undefined = firstAt.getParent();
  while (
    block !== undefined &&
    !((Node.isBlock(block) || Node.isSourceFile(block)) && blockHolds(block))
  )
    block = block === fn ? undefined : block.getParent();
  if (block === undefined) return undefined;
  const statements = Node.isBlock(block)
    ? block.getStatements()
    : (block as SourceFile).getStatements();
  const holder = statements.find(
    (st) => firstAt.getStart() >= st.getStart() && firstAt.getEnd() <= st.getEnd(),
  );
  if (holder === undefined) return undefined;
  const first = decls[0] as (typeof decls)[0];
  const firstIsLet = first.st === holder && first.name === firstAt;
  const edits: TextEdit[] = [];
  if (!firstIsLet)
    edits.push({ pos: holder.getStart(), end: holder.getStart(), text: `let ${source};\n` });
  // A value that is a copy of another of the name's (`let $v5 = twoBack;`, which a later pass left
  // out as an alias) is the name already: its statement goes, not `twoBack = twoBack;`.
  const copies = new Set(
    decls.filter((d) => {
      const init = d.decl.getInitializer();
      return (
        (d !== first || !firstIsLet) && Node.isIdentifier(init) && members.includes(init.getText())
      );
    }),
  );
  for (const d of decls) {
    const init = d.decl.getInitializer();
    if (copies.has(d) || (init === undefined && !(d === first && firstIsLet))) {
      edits.push(removal(code, d.st));
      continue;
    }
    if (init === undefined) {
      edits.push({ pos: d.st.getStart(), end: d.st.getEnd(), text: `let ${source};` });
      continue;
    }
    const head = { pos: d.st.getStart(), end: init.getStart() };
    edits.push({ ...head, text: d === first && firstIsLet ? `let ${source} = ` : `${source} = ` });
  }
  const removed = (id: Node): boolean =>
    decls.some(
      (d) =>
        (copies.has(d) || d.decl.getInitializer() === undefined) &&
        id.getStart() >= d.st.getStart() &&
        id.getEnd() <= d.st.getEnd(),
    );
  for (const id of occurrences) {
    if (decls.some((d) => d.name === id) || removed(id)) continue;
    if (id.getText() !== source) edits.push({ pos: id.getStart(), end: id.getEnd(), text: source });
  }
  return edits;
}

/**
 * An update written through a copy, written on what it updates (#1667, the steward's 14:26:
 * semver-diff's `let $v66$ = i; $v66$++; same.push(version1Tuples[i]); i = $v66$;`, graph-sequencer's
 * `let $v17$ = walk.nextDiscovery; $v17$++; walk.nextDiscovery = $v17$;`). In a statement list,
 * `let T = V;` with `T` a `$` name, then updates of `T` alone (`T++`, `--T`, `T += E`), then
 * statements that name `T` nowhere and assign `V` nowhere (none where `V` is a member `o.p` or
 * `o[k]`), then `V = T;`: the copy and its updates go and the write-back is the updates on `V`
 * (`same.push(version1Tuples[i]); i++;`). `T` named anywhere else, in the function or a function in
 * it, refuses. Kept where the lift keeps the function's graph (keptByLift).
 */
function copiedUpdates(project: Project, code: string): string {
  const was = own;
  own = copiedLeft;
  try {
    return copiedUpdatesIn(project, code);
  } finally {
    own = was;
  }
}

/** The text an update statement of `t` is when written on `v`, or undefined. */
function updateOn(st: Node, t: string, v: string): string | undefined {
  if (!Node.isExpressionStatement(st)) return undefined;
  const e = st.getExpression();
  if (Node.isPostfixUnaryExpression(e) || Node.isPrefixUnaryExpression(e)) {
    const op = e.getOperatorToken();
    if (op !== ts.SyntaxKind.PlusPlusToken && op !== ts.SyntaxKind.MinusMinusToken)
      return undefined;
    if (e.getOperand().getText() !== t) return undefined;
    return `${v}${op === ts.SyntaxKind.PlusPlusToken ? "++" : "--"};`;
  }
  if (Node.isBinaryExpression(e)) {
    const k = e.getOperatorToken().getKind();
    if (k <= ts.SyntaxKind.FirstCompoundAssignment - 1 || k > ts.SyntaxKind.LastCompoundAssignment)
      return undefined;
    if (e.getLeft().getText() !== t) return undefined;
    const right = e.getRight();
    if ([right, ...right.getDescendants()].some((n) => Node.isIdentifier(n) && n.getText() === t))
      return undefined;
    return `${v} ${e.getOperatorToken().getText()} ${right.getText()};`;
  }
  return undefined;
}

/**
 * Whether the name `y` holds the value of the name `v` where `st` is (copiedUpdates): going out
 * from `st` through blocks and the branches of `if`s only, an earlier statement of a block is
 * `let y = v;` or `y = v;`, and no statement passed over, nor the test of an `if` gone out of,
 * writes `y` or `v` (writesNames). The lift decides in the end (keptByLift).
 */
function heldCopy(st: Node, y: string, v: string): boolean {
  const names = new Set([y, v]);
  let cur: Node = st;
  for (;;) {
    const parent = cur.getParent();
    if (parent === undefined) return false;
    if (Node.isBlock(parent)) {
      const sts = parent.getStatements();
      for (let i = sts.indexOf(cur as Statement) - 1; i >= 0; i--) {
        const p = sts[i] as Node;
        if (copies(p, y, v)) return true;
        if (writesNames(p, names)) return false;
      }
    } else if (Node.isIfStatement(parent)) {
      if (writesNames(parent.getExpression(), names)) return false;
    } else return false;
    cur = parent;
  }
}

/** Whether a statement is `let y = v;` or `y = v;`. */
function copies(p: Node, y: string, v: string): boolean {
  if (Node.isVariableStatement(p)) {
    const ds = p.getDeclarations();
    return ds.length === 1 && ds[0]?.getName() === y && ds[0]?.getInitializer()?.getText() === v;
  }
  if (!Node.isExpressionStatement(p)) return false;
  const e = p.getExpression();
  return (
    Node.isBinaryExpression(e) &&
    e.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
    e.getLeft().getText() === y &&
    e.getRight().getText() === v
  );
}

/**
 * Whether a node assigns or updates one of the names, or holds a function that names one (which
 * may write it when called).
 */
function writesNames(node: Node, names: ReadonlySet<string>): boolean {
  return [node, ...node.getDescendants()].some((n) => {
    if (isFunctionNode(n))
      return n.getDescendantsOfKind(ts.SyntaxKind.Identifier).some((i) => names.has(i.getText()));
    if (Node.isBinaryExpression(n)) {
      const kk = n.getOperatorToken().getKind();
      return (
        kk >= ts.SyntaxKind.FirstAssignment &&
        kk <= ts.SyntaxKind.LastAssignment &&
        names.has(bare(n.getLeft()).getText())
      );
    }
    if (Node.isPostfixUnaryExpression(n) || Node.isPrefixUnaryExpression(n)) {
      const op = n.getOperatorToken();
      return (
        (op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken) &&
        names.has(bare(n.getOperand()).getText())
      );
    }
    return false;
  });
}

function copiedUpdatesIn(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const list of statementLists(file)) {
    for (let at = 0; at < list.length; at++) {
      const st = list[at] as Node;
      if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "let") continue;
      const [d, ...more] = st.getDeclarations();
      const init = d?.getInitializer();
      if (d === undefined || more.length > 0 || init === undefined || d.getTypeNode()) continue;
      if (!Node.isIdentifier(d.getNameNode()) || !d.getName().startsWith("$")) continue;
      const t = d.getName();
      // `V`: a name, or a member of a name (or `this`) by a name or a literal.
      const target = bare(init);
      const member =
        Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target);
      if (member) {
        const obj = target.getExpression();
        if (!Node.isIdentifier(obj) && !Node.isThisExpression(obj)) continue;
        if (Node.isElementAccessExpression(target)) {
          const k = target.getArgumentExpression();
          if (
            k === undefined ||
            !(Node.isIdentifier(k) || Node.isNumericLiteral(k) || Node.isStringLiteral(k))
          )
            continue;
        }
      } else if (!Node.isIdentifier(target)) continue;
      const v = target.getText();
      const fn = enclosingFunction(st);
      if (fn === file) continue;
      const updates: { st: Node; text: string }[] = [];
      let k = at + 1;
      for (; k < list.length; k++) {
        const text = updateOn(list[k] as Node, t, v);
        if (text === undefined) break;
        updates.push({ st: list[k] as Node, text });
      }
      if (updates.length === 0) continue;
      // The write-back `V = T;`, or `Y = T;` onto a name `Y` that holds `V` there (heldCopy:
      // semver-ts's `format`, `let fullVersion = version; if (…) { let $v = version; $v += E;
      // fullVersion = $v; }`, the source's `fullVersion += E`).
      let back = -1;
      let onto = v;
      for (let j = k; j < list.length; j++) {
        const w = list[j] as Node;
        if (Node.isExpressionStatement(w)) {
          const e = w.getExpression();
          if (
            Node.isBinaryExpression(e) &&
            e.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
            e.getRight().getText() === t &&
            (e.getLeft().getText() === v ||
              (!member &&
                Node.isIdentifier(e.getLeft()) &&
                !e.getLeft().getText().startsWith("$") &&
                heldCopy(st, e.getLeft().getText(), v)))
          ) {
            back = j;
            onto = e.getLeft().getText();
            break;
          }
        }
        if (member) break;
      }
      if (back < 0) continue;
      if (onto !== v) for (const u of updates) u.text = updateOn(u.st, t, onto) as string;
      const between = list.slice(k, back);
      // `T` named only by its declaration, its updates and its write-back.
      if (identifiersNamed(fn, t).length !== 2 + updates.length) continue;
      // Nothing between assigns `V`, nor reads `V` in a function made there.
      const names = new Set(
        [target, ...target.getDescendants()]
          .filter((n) => Node.isIdentifier(n))
          .map((n) => n.getText()),
      );
      names.add(onto);
      const writesV = between.some((b) =>
        [b, ...b.getDescendants()].some((n) => {
          if (isFunctionNode(n))
            return n
              .getDescendantsOfKind(ts.SyntaxKind.Identifier)
              .some((i) => names.has(i.getText()));
          if (Node.isBinaryExpression(n)) {
            const kk = n.getOperatorToken().getKind();
            return (
              kk >= ts.SyntaxKind.FirstAssignment &&
              kk <= ts.SyntaxKind.LastAssignment &&
              names.has(bare(n.getLeft()).getText())
            );
          }
          if (Node.isPostfixUnaryExpression(n) || Node.isPrefixUnaryExpression(n)) {
            const op = n.getOperatorToken();
            return (
              (op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken) &&
              names.has(bare(n.getOperand()).getText())
            );
          }
          return false;
        }),
      );
      if (writesV) continue;
      const w = list[back] as Node;
      const lineStart = code.lastIndexOf("\n", w.getStart() - 1) + 1;
      const ind = code.slice(lineStart, w.getStart());
      const edits: TextEdit[] = [
        removal(code, st),
        ...updates.map((u) => removal(code, u.st)),
        { pos: w.getStart(), end: w.getEnd(), text: updates.map((u) => u.text).join(`\n${ind}`) },
      ];
      byFn.set(fn, [...(byFn.get(fn) ?? []), { key: `copied:${st.getStart()}:${t}`, edits }]);
      at = back;
    }
  }
  if (byFn.size === 0) return code;
  const kept = keptByLift(code, file, byFn, new Set(), ITSELF, 0);
  return kept.length === 0 ? code : edited(code, 0, kept);
}

/**
 * A `let` with no value that only starts others, written as theirs (#1667; cookie-es's
 * `let $v59; … let start: any = $v59; let lastComma: any = $v59;`): a `let U;` of a function that
 * nothing assigns, read only as the whole value of `let X = U;` declarations of the same function,
 * goes, and each of those is `let X;`. `let X = undefined;` is not written: the lift reads that
 * literal as a value of its own. Kept where the lift keeps the function's graph (keptByLift).
 */
function undefinedStarts(project: Project, code: string): string {
  const was = own;
  own = undefinedLeft;
  try {
    return undefinedStartsIn(project, code);
  } finally {
    own = was;
  }
}

function undefinedStartsIn(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const decl of file.getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)) {
    const st = decl.getParent()?.getParent();
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "let") continue;
    if (st.getDeclarations().length !== 1 || decl.getInitializer() !== undefined) continue;
    if (decl.getTypeNode() !== undefined || !Node.isIdentifier(decl.getNameNode())) continue;
    const fn = enclosingFunction(st);
    if (fn === file) continue;
    const u = decl.getName();
    const uses = identifiersNamed(fn, u).filter((id) => id !== decl.getNameNode());
    if (uses.length === 0) continue;
    const starts: VariableDeclaration[] = [];
    let ok = true;
    for (const id of uses) {
      const d = id.getParent();
      const dl = d?.getParent();
      if (
        !Node.isVariableDeclaration(d) ||
        d.getInitializer() !== id ||
        !Node.isVariableDeclarationList(dl) ||
        dl.getDeclarationKind() !== "let" ||
        enclosingFunction(d) !== fn
      ) {
        ok = false;
        break;
      }
      starts.push(d);
    }
    if (!ok) continue;
    const edits: TextEdit[] = [removal(code, st)];
    for (const d of starts) {
      const name = d.getNameNode();
      const end = (d.getTypeNode() ?? name).getEnd();
      edits.push({ pos: end, end: d.getEnd(), text: "" });
    }
    byFn.set(fn, [...(byFn.get(fn) ?? []), { key: `undef:${st.getStart()}:${u}`, edits }]);
  }
  if (byFn.size === 0) return code;
  const kept = keptByLift(code, file, byFn, new Set(), ITSELF, 0);
  return kept.length === 0 ? code : edited(code, 0, kept);
}

/**
 * A postfix update whose copy carries on, written on its name (#1309, lane:native's 12-30 00:45,
 * pure-xxhash's `scratch[offset++] = c`): `const i = -(-A); let t$ = i; t$++;`, where `-(-A)` is the
 * update's value, `A` a `let` of the function (or a parameter) and `t$` a `$` let nothing assigns
 * again, is `const i = A++;` with each later read of `t$` reading `A`. A chain of them (each next
 * step's value `-(-t$)` read from the last copy) is one rewrite, taken whole: the lift keeps the
 * graph of the chain written on `A`, not of one written half on `A` and half on copies. Kept where
 * the lift keeps the function's graph (keptByLift): a later read of `A` that wanted its old value
 * refuses it.
 */
function postfixCarries(project: Project, code: string): string {
  const was = own;
  own = postfixLeft;
  try {
    return postfixCarriesIn(project, code);
  } finally {
    own = was;
  }
}

function postfixCarriesIn(project: Project, code: string): string {
  // Where the lift refuses a chain whole, its first steps are tried, one fewer each round: the rest
  // starts a chain of its own once they are taken.
  const allowed = new Map<string, number>();
  let text = code;
  for (let round = 0; round < 16; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    for (const list of statementLists(file)) {
      const links = list.map((_, k) => postfixLink(list, k));
      const inChain = new Set<number>();
      for (let k = 0; k < list.length; k++) {
        const head = links[k];
        if (head === undefined || inChain.has(k)) continue;
        const fn = enclosingFunction(head.s0);
        if (fn === file || functionAtom(fn, "") === undefined) continue;
        // `A` a let of the function (or a parameter), not of another one, and not a step's copy.
        const target = head.a.getSymbol()?.getDeclarations()[0];
        if (target === undefined || enclosingFunction(target) !== fn) continue;
        if (Node.isVariableDeclaration(target)) {
          const decls = target.getParent();
          if (!Node.isVariableDeclarationList(decls) || decls.getDeclarationKind() !== "let")
            continue;
          if (Node.isIdentifier(target.getInitializer())) continue;
        } else if (!Node.isParameterDeclaration(target)) continue;
        const name = head.a.getText();
        const key = `${name}:${head.i.getName()}`;
        const steps: { edits: TextEdit[]; reads: Node[] }[] = [];
        let link: PostfixLink | undefined = head;
        let at = k;
        while (link !== undefined && steps.length < (allowed.get(key) ?? 64)) {
          const { s0, s1, s2, m, i, t, up, op }: PostfixLink = link;
          // What is between the value and its copy names neither `A` nor the copy read; where it
          // names the value (crc32's `while (i--)`, its test `!v`), the update is written where
          // the value was, not where the copy was.
          const between = list.slice(at + 1, at + m);
          const names = (ns: ReadonlySet<string>) =>
            between.some((st) =>
              st.getDescendantsOfKind(ts.SyntaxKind.Identifier).some((id) => ns.has(id.getText())),
            );
          if (names(new Set([name, link.a.getText()]))) break;
          const atValue = m === 1 || names(new Set([i.getName()]));
          // `t$` read only, after its update, never written.
          const reads: Node[] = fn
            .getDescendantsOfKind(ts.SyntaxKind.Identifier)
            .filter(
              (id) =>
                id.getText() === t.getName() && id !== t.getNameNode() && id.getParent() !== up,
            );
          if (reads.some((id) => id.getStart() < s2.getEnd() || writes(id))) break;
          const sign = op === ts.SyntaxKind.PlusPlusToken ? "++" : "--";
          steps.push({
            edits: [
              // The value read where the copy was made, as the update is: what is between does
              // not name `A`, so it reads the same.
              ...(atValue
                ? [
                    {
                      pos: s0.getStart(),
                      end: s0.getEnd(),
                      text: `const ${i.getName()} = ${name}${sign};`,
                    },
                    removal(text, s1),
                  ]
                : [
                    removal(text, s0),
                    {
                      pos: s1.getStart(),
                      end: s1.getEnd(),
                      text: `const ${i.getName()} = ${name}${sign};`,
                    },
                  ]),
              removal(text, s2),
            ],
            reads,
          });
          // The next step: the copy's one read the value of a link after it.
          const next: number =
            reads.length === 1
              ? links.findIndex(
                  (l, n) => n > at && l !== undefined && l.a === reads[0] && !inChain.has(n),
                )
              : -1;
          if (next < 0) break;
          inChain.add(next);
          at = next;
          link = links[next];
        }
        const last = steps[steps.length - 1];
        if (last === undefined) continue;
        allowed.set(key, steps.length);
        const edits = [
          ...steps.flatMap((st) => st.edits),
          ...last.reads.map((id) => ({ pos: id.getStart(), end: id.getEnd(), text: name })),
        ];
        byFn.set(fn, [...(byFn.get(fn) ?? []), { key, edits }]);
      }
    }
    writtenBackAfter(file, text, byFn, allowed);
    if (byFn.size === 0) break;
    const refused = new Set<string>();
    const kept = keptByLift(text, file, byFn, refused, ITSELF, 0);
    for (const key of refused) {
      const n = allowed.get(key) ?? 1;
      allowed.set(key, n - 1);
    }
    if (kept.length === 0 && [...refused].every((key) => (allowed.get(key) ?? 0) <= 0)) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * postfixCarries' other form: the update written back after the value's reads, `const v = -(-A);
 * …; A = v; A++;` with nothing between naming `A` (fnv1a's `str.charCodeAt(i++)`, dag's
 * `queue[head++]`), is `const v = A++;` with the write-back left out.
 */
function writtenBackAfter(
  file: SourceFile,
  text: string,
  byFn: Map<Node, Checked[]>,
  refused: ReadonlyMap<string, number>,
): void {
  for (const list of statementLists(file))
    for (let k = 0; k < list.length; k++) {
      const s0 = list[k] as Node;
      if (!Node.isVariableStatement(s0) || s0.getDeclarationKind() !== "const") continue;
      const ds = s0.getDeclarations();
      if (ds.length !== 1) continue;
      const v = ds[0] as VariableDeclaration;
      if (!Node.isIdentifier(v.getNameNode())) continue;
      const a = negatedTwice(v.getInitializer());
      if (a === undefined || !Node.isIdentifier(a)) continue;
      const name = a.getText();
      const fn = enclosingFunction(s0);
      if (fn === file || functionAtom(fn, "") === undefined) continue;
      const target = a.getSymbol()?.getDeclarations()[0];
      if (target === undefined || enclosingFunction(target) !== fn) continue;
      if (Node.isVariableDeclaration(target)) {
        const decls = target.getParent();
        if (!Node.isVariableDeclarationList(decls) || decls.getDeclarationKind() !== "let")
          continue;
      } else if (!Node.isParameterDeclaration(target)) continue;
      // The first statement after it that names `A`: `A = v;`, then `A++;`.
      const n = list.findIndex(
        (st, j) =>
          j > k &&
          st.getDescendantsOfKind(ts.SyntaxKind.Identifier).some((id) => id.getText() === name),
      );
      const back = list[n];
      const up = list[n + 1];
      if (back === undefined || up === undefined) continue;
      if (
        !Node.isExpressionStatement(back) ||
        back.getExpression().getText() !== `${name} = ${v.getName()}`
      )
        continue;
      if (!Node.isExpressionStatement(up)) continue;
      const u = up.getExpression();
      if (!Node.isPostfixUnaryExpression(u) && !Node.isPrefixUnaryExpression(u)) continue;
      const op = u.getOperatorToken();
      if (op !== ts.SyntaxKind.PlusPlusToken && op !== ts.SyntaxKind.MinusMinusToken) continue;
      if (u.getOperand().getText() !== name) continue;
      const sign = op === ts.SyntaxKind.PlusPlusToken ? "++" : "--";
      const key = `${name}:${v.getName()}:back`;
      if (refused.get(key) === 0) continue;
      byFn.set(fn, [
        ...(byFn.get(fn) ?? []),
        {
          key,
          edits: [
            {
              pos: s0.getStart(),
              end: s0.getEnd(),
              text: `const ${v.getName()} = ${name}${sign};`,
            },
            removal(text, back),
            removal(text, up),
          ],
        },
      ]);
    }
}

/** `A` of `-(-A)`, parentheses read through. */
function negatedTwice(e: Node | undefined): Node | undefined {
  if (e === undefined || !Node.isPrefixUnaryExpression(e)) return undefined;
  if (e.getOperatorToken() !== ts.SyntaxKind.MinusToken) return undefined;
  let inner: Node = e.getOperand();
  while (Node.isParenthesizedExpression(inner)) inner = inner.getExpression();
  if (!Node.isPrefixUnaryExpression(inner) || inner.getOperatorToken() !== ts.SyntaxKind.MinusToken)
    return undefined;
  return inner.getOperand();
}

/** An identifier written: assigned, or updated by `++`/`--`. */
function writes(id: Node): boolean {
  const parent = id.getParent();
  if (
    Node.isBinaryExpression(parent) &&
    parent.getLeft() === id &&
    parent.getOperatorToken().getKind() >= ts.SyntaxKind.FirstAssignment &&
    parent.getOperatorToken().getKind() <= ts.SyntaxKind.LastAssignment
  )
    return true;
  if (Node.isPostfixUnaryExpression(parent)) return true;
  return (
    Node.isPrefixUnaryExpression(parent) &&
    (parent.getOperatorToken() === ts.SyntaxKind.PlusPlusToken ||
      parent.getOperatorToken() === ts.SyntaxKind.MinusMinusToken)
  );
}

/** One step of postfixCarries: `const i = -(-A);`, its copy `let t$ = i;` up to five statements on, then `t$++;`. */
interface PostfixLink {
  readonly s0: Node;
  readonly s1: Node;
  readonly s2: Node;
  readonly m: number;
  readonly i: VariableDeclaration;
  readonly t: VariableDeclaration;
  readonly a: Node;
  readonly up: Node;
  readonly op: ts.SyntaxKind;
}

function postfixLink(list: readonly Node[], k: number): PostfixLink | undefined {
  const s0 = list[k];
  if (s0 === undefined || !Node.isVariableStatement(s0) || s0.getDeclarationKind() !== "const")
    return undefined;
  const d0 = s0.getDeclarations();
  if (d0.length !== 1) return undefined;
  const i = d0[0] as VariableDeclaration;
  if (!Node.isIdentifier(i.getNameNode())) return undefined;
  const neg = i.getInitializer();
  if (neg === undefined || !Node.isPrefixUnaryExpression(neg)) return undefined;
  if (neg.getOperatorToken() !== ts.SyntaxKind.MinusToken) return undefined;
  let inner: Node = neg.getOperand();
  while (Node.isParenthesizedExpression(inner)) inner = inner.getExpression();
  if (!Node.isPrefixUnaryExpression(inner) || inner.getOperatorToken() !== ts.SyntaxKind.MinusToken)
    return undefined;
  const a = inner.getOperand();
  if (!Node.isIdentifier(a)) return undefined;
  const m = [1, 2, 3, 4, 5].find((d) => {
    const c = list[k + d];
    if (c === undefined || !Node.isVariableStatement(c) || c.getDeclarationKind() !== "let")
      return false;
    const ds = c.getDeclarations();
    return ds.length === 1 && ds[0]?.getInitializer()?.getText() === i.getName();
  });
  if (m === undefined) return undefined;
  const s1 = list[k + m];
  const s2 = list[k + m + 1];
  if (s1 === undefined || s2 === undefined || !Node.isVariableStatement(s1)) return undefined;
  const t = s1.getDeclarations()[0] as VariableDeclaration;
  if (!Node.isIdentifier(t.getNameNode()) || !t.getName().startsWith("$")) return undefined;
  if (!Node.isExpressionStatement(s2)) return undefined;
  const up = s2.getExpression();
  if (!Node.isPostfixUnaryExpression(up) && !Node.isPrefixUnaryExpression(up)) return undefined;
  const op = up.getOperatorToken();
  if (op !== ts.SyntaxKind.PlusPlusToken && op !== ts.SyntaxKind.MinusMinusToken) return undefined;
  if (up.getOperand().getText() !== t.getName()) return undefined;
  return { s0, s1, s2, m, i, t, a, up, op };
}

/**
 * A test that negates a negation, written as what it negates (#2348, the readable bar's double
 * negations): `if (!(!E))`, `if (!!E)`, `while (!!E)`, is `if (E)`. A test reads its value as a
 * boolean, so the two negations change nothing it does; the emitter writes them where the source
 * wrote `if (!c) continue;` or `return` in a loop (@orcish/dag's `if (!(!$v66)) break;`). Kept where
 * the function lifts to the same graph with N undone, two negations fewer each (keptByLift); a `!!x`
 * read as a value is not a test and stays.
 */
/**
 * A parameter the source wrote as a pattern, which the lifter reads as a `$` parameter and
 * statements at the top of the body that take it apart, written as the pattern (#2348, `$`
 * parameters): `($p) => { const [a, b] = $p; … }` is `([a, b]) => { … }`, and
 * `($p) => { const from = $p.from; const t = $p.to; … }` is `({ from, to: t }) => { … }`, where
 * nothing else reads the parameter, in an arrow function or a function expression (a declared
 * function's parameters are its signature's). Kept where the function lifts to the same graph.
 * Its own allowance, as emptyThenArms'.
 */
export function parameterPatterns(project: Project, code: string): string {
  const was = own;
  own = patternsLeft;
  try {
    return parameterPatternsIn(project, code);
  } finally {
    own = was;
  }
}

function parameterPatternsIn(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  const fns = file.getDescendants().filter(
    // A callback's: a declared function's parameter is its signature's, named by its contract,
    // and a destructuring its source wrote as a statement stays one.
    (n) => Node.isArrowFunction(n) || Node.isFunctionExpression(n),
  ) as (import("ts-morph").ArrowFunction | import("ts-morph").FunctionExpression)[];
  for (const fn of fns) {
    const body = fn.getBody();
    if (body === undefined || !Node.isBlock(body)) continue;
    const params = fn.getParameters();
    const names = new Set(
      params
        .map((p) => p.getNameNode())
        .filter((n) => Node.isIdentifier(n) && machineNamed(n.getText()))
        .map((n) => n.getText()),
    );
    if (names.size === 0) continue;
    // The statements at the top of the body that take a `$` parameter apart.
    interface Part {
      st: Node;
      param: string;
      array?: string;
      key?: string;
      local?: string;
    }
    const parts: Part[] = [];
    for (const st of body.getStatements()) {
      if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "const") break;
      const decls = st.getDeclarations();
      if (decls.length !== 1) break;
      const d = decls[0];
      if (d === undefined) break;
      const init = d.getInitializer();
      if (init === undefined || d.getTypeNode() !== undefined) break;
      const nameNode = d.getNameNode();
      if (
        Node.isArrayBindingPattern(nameNode) &&
        Node.isIdentifier(init) &&
        names.has(init.getText())
      ) {
        parts.push({ st, param: init.getText(), array: nameNode.getText() });
        continue;
      }
      if (
        Node.isIdentifier(nameNode) &&
        Node.isPropertyAccessExpression(init) &&
        !init.hasQuestionDotToken() &&
        Node.isIdentifier(init.getExpression()) &&
        names.has(init.getExpression().getText()) &&
        Node.isIdentifier(init.getNameNode())
      ) {
        parts.push({
          st,
          param: init.getExpression().getText(),
          key: init.getName(),
          local: nameNode.getText(),
        });
        continue;
      }
      break;
    }
    if (parts.length === 0) continue;
    const edits: TextEdit[] = [];
    for (const p of params) {
      const n = p.getNameNode();
      const name = n.getText();
      if (!names.has(name) || p.getInitializer() !== undefined || p.isRestParameter()) continue;
      const mine = parts.filter((x) => x.param === name);
      if (mine.length === 0) continue;
      // One array pattern, or only property reads, each key once.
      const arrays = mine.filter((x) => x.array !== undefined);
      if (arrays.length > 0 && (arrays.length > 1 || mine.length > 1)) continue;
      const keys = mine.map((x) => x.key);
      if (arrays.length === 0 && new Set(keys).size !== keys.length) continue;
      // Nothing else reads the parameter.
      const inParts = (id: Node) =>
        mine.some((x) => id.getStart() >= x.st.getStart() && id.getEnd() <= x.st.getEnd());
      const reads = fn
        .getDescendantsOfKind(ts.SyntaxKind.Identifier)
        .filter((id) => id.getText() === name && id !== n);
      if (reads.some((id) => !inParts(id))) continue;
      const pattern =
        arrays.length === 1
          ? (arrays[0]?.array as string)
          : `{ ${mine.map((x) => (x.key === x.local ? x.key : `${x.key}: ${x.local}`)).join(", ")} }`;
      edits.push({ pos: n.getStart(), end: n.getEnd(), text: pattern });
      for (const x of mine) edits.push(removal(code, x.st));
    }
    if (edits.length === 0) continue;
    // Checked as the function whose lift can be taken alone: this one, or the one around it.
    let at: Node = fn;
    while (at !== file && functionAtom(at, "") === undefined)
      at = enclosingFunction(at.getParent() as Node);
    if (at === file) continue;
    byFn.set(at, [...(byFn.get(at) ?? []), { key: String(fn.getStart()), edits }]);
  }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * An `if` whose then-arm is empty and whose `else` is a block, written on the negated test with the
 * `else` as its arm: `if (c) {} else { B }` is `if (!c) { B }`, and `if (!x) {} else { B }` is
 * `if (x) { B }` (#2348, empty blocks). With N undone (DEC-EMIT-NEGATED-BRANCH-001) a branch on a
 * fresh negation is the branch with its arms swapped, one negation undone, so each test written on
 * a negation is held to exactly one more undone, and each written on what a negation negates to
 * exactly one fewer. Its own allowance, as doubleNegatedTests'.
 */
export function emptyThenArms(project: Project, code: string): string {
  const was = own;
  own = emptyLeft;
  try {
    return emptyThenArmsIn(project, emptyThenArmsIn(project, code, false), true);
  } finally {
    own = was;
  }
}

function emptyThenArmsIn(project: Project, code: string, onNegation: boolean): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const st of file.getDescendantsOfKind(ts.SyntaxKind.IfStatement)) {
    const then = st.getThenStatement();
    const els = st.getElseStatement();
    if (!Node.isBlock(then) || then.getStatements().length > 0) continue;
    if (els === undefined || !Node.isBlock(els) || els.getStatements().length === 0) continue;
    // A comment in the empty arm is the source's: it stays where it is.
    if (then.getText().replace(/\s/g, "") !== "{}") continue;
    const test = bare(st.getExpression());
    const operand =
      Node.isPrefixUnaryExpression(test) &&
      test.getOperatorToken() === ts.SyntaxKind.ExclamationToken
        ? test.getOperand()
        : undefined;
    if ((operand !== undefined) !== onNegation) continue;
    const fn = enclosingFunction(st);
    if (fn === file || functionAtom(fn, "") === undefined) continue;
    const cond =
      operand !== undefined
        ? bare(operand).getText()
        : Node.isIdentifier(test) ||
            Node.isCallExpression(test) ||
            Node.isPropertyAccessExpression(test) ||
            Node.isElementAccessExpression(test)
          ? `!${test.getText()}`
          : `!(${test.getText()})`;
    byFn.set(fn, [
      ...(byFn.get(fn) ?? []),
      {
        key: String(st.getStart()),
        edits: [{ pos: st.getStart(), end: st.getEnd(), text: `if (${cond}) ${els.getText()}` }],
      },
    ]);
  }
  if (byFn.size === 0) return code;
  // Format 9 (#2896, R1): a branch on a negation is the branch on what it negates with its arms
  // swapped, in the graph's canonical form, so the text is held to the graph itself.
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

function doubleNegatedTests(project: Project, code: string): string {
  const was = own;
  own = negatedLeft;
  try {
    return doubleNegatedTestsIn(project, code);
  } finally {
    own = was;
  }
}

function doubleNegatedTestsIn(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  const bare = (e: Node): Node => {
    let x = e;
    while (Node.isParenthesizedExpression(x)) x = x.getExpression();
    return x;
  };
  const negated = (e: Node): Node | undefined =>
    Node.isPrefixUnaryExpression(e) && e.getOperatorToken() === ts.SyntaxKind.ExclamationToken
      ? e.getOperand()
      : undefined;
  const tests = [
    ...file.getDescendantsOfKind(ts.SyntaxKind.IfStatement),
    ...file.getDescendantsOfKind(ts.SyntaxKind.WhileStatement),
    ...file.getDescendantsOfKind(ts.SyntaxKind.DoStatement),
  ];
  for (const st of tests) {
    const test = st.getExpression();
    const once = negated(bare(test));
    const twice = once === undefined ? undefined : negated(bare(once));
    if (twice === undefined) continue;
    const fn = enclosingFunction(st);
    if (fn === file || functionAtom(fn, "") === undefined) continue;
    byFn.set(fn, [
      ...(byFn.get(fn) ?? []),
      {
        key: String(test.getStart()),
        edits: [{ pos: test.getStart(), end: test.getEnd(), text: bare(twice).getText() }],
      },
    ]);
  }
  if (byFn.size === 0) return code;
  // Format 9 (#2896, R1): a branch on `!(!E)` is the branch on `E` in the graph's canonical form,
  // so the text is held to the graph itself (DEC-EMIT-NEGATED-BRANCH-001 counted the negations).
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * A postfix update the lift wrote out, written as one (#2348, the steward's 01:40 on 12-29, item
 * 3; `const i = nextIndex++;`): `const i = -(-A); let t$ = i; t$++; A = t$;`, where `-(-A)` is the
 * update's value (`A` as a number, or a BigInt) and nothing else refers to `t$`, is
 * `const i = A++;` (or `--`); so is `const i = -(-A); A = i; A--;`, the same once its copy is written
 * back to the name (crc32's `if (!(k--)) break;`). Kept where the lift keeps the function's graph
 * (keptByLift).
 */
function postfixUpdates(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  // The update written back to its name first (namedWriteBacks): `const i = -(-A); A = i; A--;`.
  for (const list of statementLists(file))
    for (let k = 0; k + 2 < list.length; k++) {
      const [s0, s1, s2] = [list[k], list[k + 1], list[k + 2]] as Node[];
      if (!Node.isVariableStatement(s0) || s0.getDeclarationKind() !== "const") continue;
      if (!Node.isExpressionStatement(s1) || !Node.isExpressionStatement(s2)) continue;
      const d0 = s0.getDeclarations();
      const i = d0[0];
      if (d0.length !== 1 || i === undefined || !Node.isIdentifier(i.getNameNode())) continue;
      const neg = i.getInitializer();
      if (neg === undefined || !Node.isPrefixUnaryExpression(neg)) continue;
      if (neg.getOperatorToken() !== ts.SyntaxKind.MinusToken) continue;
      let inner: Node = neg.getOperand();
      while (Node.isParenthesizedExpression(inner)) inner = inner.getExpression();
      if (
        !Node.isPrefixUnaryExpression(inner) ||
        inner.getOperatorToken() !== ts.SyntaxKind.MinusToken
      )
        continue;
      const a = inner.getOperand();
      if (!Node.isIdentifier(a)) continue;
      const back = s1.getExpression();
      if (
        !Node.isBinaryExpression(back) ||
        back.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
        back.getLeft().getText() !== a.getText() ||
        back.getRight().getText() !== i.getName()
      )
        continue;
      const up = s2.getExpression();
      if (!Node.isPostfixUnaryExpression(up) && !Node.isPrefixUnaryExpression(up)) continue;
      const op = up.getOperatorToken();
      if (op !== ts.SyntaxKind.PlusPlusToken && op !== ts.SyntaxKind.MinusMinusToken) continue;
      if (up.getOperand().getText() !== a.getText()) continue;
      const fn = enclosingFunction(s0);
      if (fn === file || functionAtom(fn, "") === undefined) continue;
      const sign = op === ts.SyntaxKind.PlusPlusToken ? "++" : "--";
      byFn.set(fn, [
        ...(byFn.get(fn) ?? []),
        {
          key: String(s0.getStart()),
          edits: [
            {
              pos: s0.getStart(),
              end: s0.getEnd(),
              text: `const ${i.getName()} = ${a.getText()}${sign};`,
            },
            removal(code, s1),
            removal(code, s2),
          ],
        },
      ]);
    }
  for (const list of statementLists(file))
    for (let k = 0; k + 3 < list.length; k++) {
      const [s0, s1, s2, s3] = [list[k], list[k + 1], list[k + 2], list[k + 3]] as Node[];
      if (!Node.isVariableStatement(s0) || !Node.isVariableStatement(s1)) continue;
      const d0 = s0.getDeclarations();
      const d1 = s1.getDeclarations();
      if (d0.length !== 1 || d1.length !== 1 || s1.getDeclarationKind() !== "let") continue;
      const i = d0[0] as VariableDeclaration;
      const t = d1[0] as VariableDeclaration;
      const neg = i.getInitializer();
      if (neg === undefined || !Node.isPrefixUnaryExpression(neg)) continue;
      if (neg.getOperatorToken() !== ts.SyntaxKind.MinusToken) continue;
      let inner: Node = neg.getOperand();
      while (Node.isParenthesizedExpression(inner)) inner = inner.getExpression();
      if (
        !Node.isPrefixUnaryExpression(inner) ||
        inner.getOperatorToken() !== ts.SyntaxKind.MinusToken
      )
        continue;
      const a = inner.getOperand();
      if (!Node.isIdentifier(a) && !Node.isPropertyAccessExpression(a)) continue;
      if (t.getInitializer()?.getText() !== i.getName() || !t.getName().startsWith("$")) continue;
      if (!Node.isExpressionStatement(s2) || !Node.isExpressionStatement(s3)) continue;
      const up = s2.getExpression();
      if (!Node.isPostfixUnaryExpression(up) && !Node.isPrefixUnaryExpression(up)) continue;
      const op = up.getOperatorToken();
      if (op !== ts.SyntaxKind.PlusPlusToken && op !== ts.SyntaxKind.MinusMinusToken) continue;
      if (up.getOperand().getText() !== t.getName()) continue;
      const back = s3.getExpression();
      if (
        !Node.isBinaryExpression(back) ||
        back.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
        back.getLeft().getText() !== a.getText() ||
        back.getRight().getText() !== t.getName()
      )
        continue;
      const fn = enclosingFunction(s0);
      if (fn === file || functionAtom(fn, "") === undefined) continue;
      if (identifiersNamed(fn, t.getName()).length !== 3) continue;
      const kw = s0.getDeclarationKind();
      const sign = op === ts.SyntaxKind.PlusPlusToken ? "++" : "--";
      byFn.set(fn, [
        ...(byFn.get(fn) ?? []),
        {
          key: String(s0.getStart()),
          edits: [
            {
              pos: s0.getStart(),
              end: s0.getEnd(),
              text: `${kw} ${i.getName()} = ${a.getText()}${sign};`,
            },
            removal(code, s1),
            removal(code, s2),
            removal(code, s3),
          ],
        },
      ]);
    }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * A `do … while` the lift carried with a flag, written as one (#2348, the steward's 01:40 on 12-29,
 * item 3; @orcish/dag's `recordSCC`): `let f = true; while (f || c) { f = false; … }`, where
 * nothing else refers to `f`, is `do { … } while (c);`: the body runs once before the test, and
 * then while `c` holds, a `continue` going to the test either way. Kept where the lift keeps the
 * function's graph (keptByLift).
 */
function doWhiles(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const list of statementLists(file))
    for (let k = 0; k + 1 < list.length; k++) {
      const decl = list[k] as Node;
      const loop = list[k + 1] as Node;
      if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") continue;
      if (!Node.isWhileStatement(loop)) continue;
      const ds = decl.getDeclarations();
      const d = ds[0];
      if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
      const f = d.getName();
      const exitAtEnd = atEnd(code, decl, loop, f);
      if (exitAtEnd !== undefined) {
        const fn = enclosingFunction(decl);
        if (fn === file || functionAtom(fn, "") === undefined) continue;
        byFn.set(fn, [...(byFn.get(fn) ?? []), { key: String(decl.getStart()), edits: exitAtEnd }]);
        continue;
      }
      if (d.getInitializer()?.getText() !== "true") continue;
      let test: Node = loop.getExpression();
      while (Node.isParenthesizedExpression(test)) test = test.getExpression();
      if (
        !Node.isBinaryExpression(test) ||
        test.getOperatorToken().getKind() !== ts.SyntaxKind.BarBarToken ||
        test.getLeft().getText() !== f
      )
        continue;
      const body = loop.getStatement();
      if (!Node.isBlock(body)) continue;
      const first = body.getStatements()[0];
      if (first === undefined || first.getText() !== `${f} = false;`) continue;
      const fn = enclosingFunction(decl);
      if (fn === file || functionAtom(fn, "") === undefined) continue;
      if (identifiersNamed(fn, f).length !== 3) continue;
      const lineStart = code.lastIndexOf("\n", loop.getStart() - 1) + 1;
      const indent = code.slice(lineStart, loop.getStart());
      const rest = code.slice(first.getEnd(), body.getEnd() - 1).replace(/^[ \t]*\n/, "\n");
      const cond = test.getRight().getText();
      byFn.set(fn, [
        ...(byFn.get(fn) ?? []),
        {
          key: String(decl.getStart()),
          edits: [
            removal(code, decl),
            {
              pos: loop.getStart(),
              end: loop.getEnd(),
              text: `do {${rest.replace(/\n[ \t]*$/, "")}\n${indent}} while (${cond});`,
            },
          ],
        },
      ]);
    }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * A literal the emitter named because it has more than one use, written in place at each (#2896:
 * graph format 9's exit flag starts as a literal its loop also reads, and magic-bytes' `merge` came
 * out `const $n1_v69 = false; let $n1_v41$ = $n1_v69; if (!$n1_v69) …`): `const $x = L;`, where `L`
 * is `true`, `false`, `null`, `undefined`, a number or a string, and every reference to `$x` is a
 * read, is `L` at each. A literal is made nowhere, and the lift takes equal literals as one value.
 * Kept where the lift keeps the function's graph (keptByLift).
 */
function literalsInPlace(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const list of statementLists(file))
    for (const decl of list) {
      if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "const") continue;
      const ds = decl.getDeclarations();
      const d = ds[0];
      if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
      const x = d.getName();
      if (!EMITTER_NAME.test(x)) continue;
      const init = d.getInitializer();
      if (init === undefined) continue;
      const k = init.getKind();
      const literal =
        k === ts.SyntaxKind.TrueKeyword ||
        k === ts.SyntaxKind.FalseKeyword ||
        k === ts.SyntaxKind.NullKeyword ||
        k === ts.SyntaxKind.NumericLiteral ||
        k === ts.SyntaxKind.StringLiteral ||
        (Node.isIdentifier(init) && init.getText() === "undefined");
      if (!literal) continue;
      const fn = enclosingFunction(decl);
      if (fn === file || functionAtom(fn, "") === undefined) continue;
      const refs = identifiersNamed(fn, x).filter((r) => r !== d.getNameNode());
      if (refs.length < 2) continue;
      if (refs.some((r) => Node.isShorthandPropertyAssignment(r.getParent()))) continue;
      byFn.set(fn, [
        ...(byFn.get(fn) ?? []),
        {
          key: String(decl.getStart()),
          edits: [
            removal(code, decl),
            ...refs.map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: init.getText() })),
          ],
        },
      ]);
    }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * The loop with its exit at the end, as graph format 9 stores a `do … while` (#2896, R4): `let f =
 * false; while (!f) { …; f = C ? f : true; }`, where nothing else refers to `f`, is `do { … } while
 * (C);` (and `f = C ? true : f` is `while (!(C))`). The edits, or undefined where it is not so.
 */
function atEnd(code: string, decl: Node, loop: Node, f: string): TextEdit[] | undefined {
  if (!Node.isVariableStatement(decl) || !Node.isWhileStatement(loop)) return undefined;
  if (decl.getDeclarations()[0]?.getInitializer()?.getText() !== "false") return undefined;
  if (loop.getExpression().getText() !== `!${f}`) return undefined;
  const body = loop.getStatement();
  if (!Node.isBlock(body)) return undefined;
  const sts = body.getStatements();
  const last = sts[sts.length - 1];
  if (last === undefined || sts.length < 2 || !Node.isExpressionStatement(last)) return undefined;
  const e = last.getExpression();
  if (!Node.isBinaryExpression(e) || e.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken)
    return undefined;
  if (e.getLeft().getText() !== f) return undefined;
  let set: Node = e.getRight();
  while (Node.isParenthesizedExpression(set)) set = set.getExpression();
  if (!Node.isConditionalExpression(set)) return undefined;
  const t = set.getWhenTrue().getText();
  const w = set.getWhenFalse().getText();
  const c = set.getCondition().getText();
  const cond = t === f && w === "true" ? c : t === "true" && w === f ? `!(${c})` : undefined;
  if (cond === undefined) return undefined;
  const fn = enclosingFunction(decl);
  if (identifiersNamed(fn, f).length !== 4) return undefined;
  const lineStart = code.lastIndexOf("\n", loop.getStart() - 1) + 1;
  const indent = code.slice(lineStart, loop.getStart());
  const rest = code.slice(body.getStart() + 1, last.getStart()).replace(/\n[ \t]*$/, "");
  return [
    removal(code, decl),
    { pos: loop.getStart(), end: loop.getEnd(), text: `do {${rest}\n${indent}} while (${cond});` },
  ];
}

/**
 * A value's one use moved up to it, where making the use reads nothing else (#2348, the steward's
 * 01:40 on 12-29, item 1; bytes' `const thousandsSeparator = $v68 || ""`, made after the read of
 * `unitSeparator` that the source makes after it): `const $x = E; …; const n = F;`, where `F` reads
 * `$x` and otherwise only literals and names nothing assigns, with operators that call nothing (no
 * member read, no call), is written with `const n = F;` right after `$x`'s, where the rounds then
 * write `$x` in. Kept where the lift keeps the function's graph (keptByLift).
 */
function usesMovedUp(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const assigned = assignedNames(file);
  const byFn = new Map<Node, Checked[]>();
  const taken: [number, number][] = [];
  for (const list of statementLists(file))
    for (let i = 0; i + 2 < list.length; i++) {
      const decl = list[i] as Node;
      if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "const") continue;
      const ds = decl.getDeclarations();
      const d = ds[0];
      if (ds.length !== 1 || d === undefined) continue;
      const x = d.getName();
      if (!EMITTER_NAME.test(x)) continue;
      const fn = enclosingFunction(decl);
      if (fn === file || functionAtom(fn, "") === undefined) continue;
      const refs = identifiersNamed(fn, x).filter((r) => r !== d.getNameNode());
      if (refs.length !== 1) continue;
      const ref = refs[0] as Node;
      const k = list.findIndex(
        (st, n) => n > i + 1 && st.getStart() <= ref.getStart() && ref.getEnd() <= st.getEnd(),
      );
      if (k < 0) continue;
      const use = list[k] as Node;
      if (!Node.isVariableStatement(use) || use.getDeclarationKind() !== "const") continue;
      const uds = use.getDeclarations();
      const u = uds[0];
      const init = u?.getInitializer();
      if (uds.length !== 1 || u === undefined || init === undefined) continue;
      if (!Node.isIdentifier(u.getNameNode())) continue;
      const reads = [init, ...init.getDescendants()];
      if (
        reads.some(
          (n) =>
            Node.isPropertyAccessExpression(n) ||
            Node.isElementAccessExpression(n) ||
            Node.isCallExpression(n) ||
            Node.isNewExpression(n) ||
            Node.isTaggedTemplateExpression(n) ||
            Node.isTemplateExpression(n) ||
            isFunctionNode(n) ||
            (Node.isIdentifier(n) && n.getText() !== x && assigned.has(n.getText())),
        )
      )
        continue;
      // Each name it reads is bound before `$x` (not by the statements it moves past).
      const between = list.slice(i + 1, k);
      const names = new Set(
        reads.filter((n) => Node.isIdentifier(n) && n.getText() !== x).map((n) => n.getText()),
      );
      if (
        between.some((st) =>
          Node.isVariableStatement(st)
            ? st.getDeclarations().some((dd) => names.has(dd.getName()))
            : Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st),
        )
      )
        continue;
      if (taken.some(([a, b]) => decl.getStart() < b && a < use.getEnd())) continue;
      taken.push([decl.getStart(), use.getEnd()]);
      const lineStart = code.lastIndexOf("\n", decl.getStart() - 1) + 1;
      const indent = code.slice(lineStart, decl.getStart());
      byFn.set(fn, [
        ...(byFn.get(fn) ?? []),
        {
          key: String(use.getStart()),
          edits: [
            { pos: decl.getEnd(), end: decl.getEnd(), text: `\n${indent}${use.getText()}` },
            removal(code, use),
          ],
        },
      ]);
    }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * Copies of one object written as the object (#2348, the steward's ranked list, loop copies:
 * @tinyhttp/cookie's `parse`, whose `obj[key] = …` in a loop came out `let obj$ = $v14; if (…) {
 * let $v48$ = $v14; $v48$[key] = …; obj$ = $v48$; } const obj = obj$; $v14 = obj;`). A set of
 * names that start as a name `X` (a parameter, or declared with a value) and are only ever
 * assigned one another, `X` included, always hold the same object as `X`: each is written `X`,
 * their declarations and the assignments among them go, and `X` takes a source's name among them
 * (`obj`) where it has none and the name is no other binding's. Kept where the lift keeps the
 * function's graph (keptByLift).
 */
/**
 * `let $v;` that nothing in its function reads or writes, left where the passes before took every
 * use of the value (@orcish/dag's `kahn`, the `undefined` a destructuring's joins started from):
 * left out, where the text lifts to the same graph (#2348).
 */
function unusedLets(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const drop: Node[] = [];
  for (const st of file.getDescendantsOfKind(ts.SyntaxKind.VariableStatement)) {
    const list = st.getDeclarationList();
    if (!(list.getFlags() & ts.NodeFlags.Let)) continue;
    const ds = list.getDeclarations();
    const d = ds[0];
    if (ds.length !== 1 || d === undefined || d.getInitializer() !== undefined) continue;
    const id = d.getNameNode();
    if (!Node.isIdentifier(id) || !id.getText().startsWith("$")) continue;
    const name = id.getText();
    const scope = enclosingFunction(st);
    const uses = scope
      .getDescendantsOfKind(ts.SyntaxKind.Identifier)
      .filter((x) => x.getText() === name && x !== id);
    if (uses.length === 0) drop.push(st);
  }
  let text = code;
  for (const st of drop.sort((a, b) => b.getStart() - a.getStart())) {
    let end = st.getEnd();
    if (text[end] === "\n") end++;
    let start = st.getStart();
    while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t")) start--;
    text = text.slice(0, start) + text.slice(end);
  }
  return text;
}

function aliasCopies(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    const fns = file
      .getDescendants()
      .filter(
        (f) =>
          Node.isFunctionDeclaration(f) ||
          Node.isFunctionExpression(f) ||
          Node.isArrowFunction(f) ||
          Node.isMethodDeclaration(f),
      );
    const bare = (e: Node): Node => {
      let x = e;
      while (Node.isParenthesizedExpression(x) || Node.isAsExpression(x)) x = x.getExpression();
      return x;
    };
    for (const fn of fns) {
      // One function of a nest a round: their edits would overlap.
      const nested = (x: Node, y: Node) => x.getStart() <= y.getStart() && y.getEnd() <= x.getEnd();
      if ([...byFn.keys()].some((f) => nested(f, fn) || nested(fn, f))) continue;
      // Declarations of the function's own, by name: one declarator with an identifier.
      const decls = new Map<string, VariableDeclaration>();
      const twice = new Set<string>();
      for (const d of fn.getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)) {
        if (enclosingFunction(d) !== fn || !Node.isIdentifier(d.getNameNode())) continue;
        const list = d.getParent();
        if (!Node.isVariableDeclarationList(list) || list.getDeclarations().length !== 1) continue;
        if (!Node.isVariableStatement(list.getParent())) continue;
        if (decls.has(d.getName())) twice.add(d.getName());
        decls.set(d.getName(), d);
      }
      for (const n of twice) decls.delete(n);
      const params = new Set(
        (Node.isFunctionLikeDeclaration(fn) || Node.isArrowFunction(fn) ? fn.getParameters() : [])
          .filter((q) => Node.isIdentifier(q.getNameNode()))
          .map((q) => q.getName()),
      );
      const writesOf = (n: string): Node[] =>
        identifiersNamed(fn, n).filter((r) => {
          const p = r.getParent();
          return (
            (Node.isBinaryExpression(p) &&
              p.getLeft() === r &&
              p.getOperatorToken().getKind() >= ts.SyntaxKind.FirstAssignment &&
              p.getOperatorToken().getKind() <= ts.SyntaxKind.LastAssignment) ||
            Node.isPostfixUnaryExpression(p) ||
            Node.isPrefixUnaryExpression(p)
          );
        });
      // `a = b;` as a statement, both names: the value assigned, else undefined.
      const copied = (w: Node): string | undefined => {
        const p = w.getParent();
        if (!Node.isBinaryExpression(p) || !Node.isExpressionStatement(p.getParent()))
          return undefined;
        if (p.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken) return undefined;
        const r = bare(p.getRight());
        return Node.isIdentifier(r) ? r.getText() : undefined;
      };
      for (const [root, rd] of [
        ...decls.entries(),
        ...[...params].map((q) => [q, undefined] as const),
      ]) {
        if (rd !== undefined && rd.getInitializer() === undefined) continue;
        const set = new Set([root]);
        for (let grew = true; grew; ) {
          grew = false;
          for (const [n, d] of decls) {
            if (set.has(n) || params.has(n)) continue;
            const init = d.getInitializer();
            if (init === undefined) continue;
            const v = bare(init);
            if (!Node.isIdentifier(v) || !set.has(v.getText())) continue;
            if (!writesOf(n).every((w) => set.has(copied(w) ?? "\u0000"))) continue;
            set.add(n);
            grew = true;
          }
        }
        if (set.size < 2) continue;
        if (!writesOf(root).every((w) => set.has(copied(w) ?? "\u0000"))) continue;
        // A source's name among them for `root`, where it has none and the name binds nothing else.
        const named = [...set].find(
          (n) =>
            n !== root &&
            !n.includes("$") &&
            file
              .getDescendantsOfKind(ts.SyntaxKind.Identifier)
              .every((i) => i.getText() !== n || memberName(i) || enclosingFunction(i) === fn),
        );
        const to = root.includes("$") && named !== undefined ? named : root;
        const edits: TextEdit[] = [];
        const gone: Node[] = [];
        for (const n of set) {
          for (const w of writesOf(n)) {
            const st = w.getParentOrThrow().getParentOrThrow();
            gone.push(st);
            edits.push(removal(text, st));
          }
          if (n !== root) {
            const d = decls.get(n);
            if (d !== undefined) {
              const st = d.getParentOrThrow().getParentOrThrow();
              gone.push(st);
              edits.push(removal(text, st));
            }
          }
        }
        const inGone = (r: Node) =>
          gone.some((g) => r.getStart() >= g.getStart() && r.getEnd() <= g.getEnd());
        for (const n of set) {
          if (n === to) continue;
          for (const r of identifiersNamed(fn, n)) {
            if (inGone(r) || memberName(r)) continue;
            const p = r.getParent();
            if (Node.isShorthandPropertyAssignment(p)) {
              edits.push({ pos: r.getStart(), end: r.getEnd(), text: `${n}: ${to}` });
              continue;
            }
            edits.push({ pos: r.getStart(), end: r.getEnd(), text: to });
          }
        }
        // The root, no longer written, is a const.
        if (rd !== undefined) {
          const list = rd.getParentOrThrow();
          if (Node.isVariableDeclarationList(list) && list.getDeclarationKind() === "let")
            edits.push({ pos: list.getStart(), end: list.getStart() + 3, text: "const" });
        }
        byFn.set(fn, [{ key: `${fn.getStart()}:${root}`, edits }]);
        break;
      }
    }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A `for … of` whose value the body only takes apart, first thing, takes it apart in its head
 * (#2348, the steward's ranked list: @statewalker's `for (const [name, uri] of
 * Object.entries(modulesMap))`, which came out `for (const $v of …) { const [$n$, uri] = $v;`):
 * `const P = V;`, or `const a = V.a; const b = V.b;` run of reads of `V`'s keys, as the first
 * statements of the body, with `V` a `$` name read nowhere else, is `for (const P of E)`. A `$` name
 * the pattern binds that is read once, as the value of a key `k` (`{ name: $n$ }`), is written `k`
 * where `k` binds nothing in the file. Kept where the lift keeps the function's graph (keptByLift).
 */
function loopHeadPatterns(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    // `k` names nothing the loop can see: no declaration whose scope holds the loop, and no
    // read of it in the loop (a global's).
    const visible = (k: string, loop: Node) =>
      file.getDescendantsOfKind(ts.SyntaxKind.Identifier).some((i) => {
        if (i.getText() !== k || memberName(i)) return false;
        const p = i.getParent();
        if (Node.isPropertyAssignment(p) && p.getNameNode() === i) return false;
        if (i.getStart() >= loop.getStart() && i.getEnd() <= loop.getEnd()) return true;
        const decl =
          (Node.isVariableDeclaration(p) ||
            Node.isParameterDeclaration(p) ||
            Node.isFunctionDeclaration(p) ||
            Node.isBindingElement(p) ||
            Node.isClassDeclaration(p)) &&
          p.getNameNode() === i;
        if (!decl) return false;
        const scope = p
          .getAncestors()
          .find(
            (x) =>
              Node.isBlock(x) ||
              Node.isSourceFile(x) ||
              Node.isForOfStatement(x) ||
              Node.isForStatement(x) ||
              Node.isForInStatement(x),
          );
        return (
          scope !== undefined &&
          scope.getStart() <= loop.getStart() &&
          loop.getEnd() <= scope.getEnd()
        );
      });
    for (const loop of file.getDescendantsOfKind(ts.SyntaxKind.ForOfStatement)) {
      const fn = enclosingFunction(loop);
      if (byFn.has(fn)) continue;
      const init = loop.getInitializer();
      if (!Node.isVariableDeclarationList(init) || init.getDeclarationKind() !== "const") continue;
      const vd = init.getDeclarations();
      const v = vd[0];
      if (vd.length !== 1 || v === undefined || v.getTypeNode() !== undefined) continue;
      if (!Node.isIdentifier(v.getNameNode()) || !v.getName().startsWith("$")) continue;
      const body = loop.getStatement();
      if (!Node.isBlock(body)) continue;
      const sts = body.getStatements();
      const name = v.getName();
      const reads = identifiersNamed(loop, name).filter((r) => r !== v.getNameNode());
      if (identifiersNamed(fn, name).length !== reads.length + 1) continue;
      // `const P = V;` first: the pattern itself.
      const single = (st: Node | undefined): VariableDeclaration | undefined => {
        if (st === undefined || !Node.isVariableStatement(st)) return undefined;
        if (st.getDeclarationKind() !== "const") return undefined;
        const ds = st.getDeclarations();
        const d = ds[0];
        return ds.length === 1 && d !== undefined && d.getTypeNode() === undefined ? d : undefined;
      };
      const edits: TextEdit[] = [];
      let head: string | undefined;
      const first = single(sts[0]);
      const firstInit = first?.getInitializer();
      if (
        first !== undefined &&
        firstInit !== undefined &&
        Node.isIdentifier(firstInit) &&
        firstInit.getText() === name &&
        reads.length === 1 &&
        (Node.isArrayBindingPattern(first.getNameNode()) ||
          Node.isObjectBindingPattern(first.getNameNode()))
      ) {
        head = first.getNameNode().getText();
        edits.push(removal(text, sts[0] as Node));
        // A `$` element read once as the value of a key is written by the key.
        const pattern = first.getNameNode();
        for (const el of pattern.getDescendantsOfKind(ts.SyntaxKind.BindingElement)) {
          const en = el.getNameNode();
          if (!Node.isIdentifier(en) || !en.getText().startsWith("$")) continue;
          if (el.getPropertyNameNode() !== undefined) continue;
          const uses = identifiersNamed(fn, en.getText()).filter((r) => r !== en);
          const u = uses[0];
          if (uses.length !== 1 || u === undefined) continue;
          const pa = u.getParent();
          if (!Node.isPropertyAssignment(pa) || pa.getInitializer() !== u) continue;
          const key = pa.getNameNode();
          if (!Node.isIdentifier(key) || visible(key.getText(), loop)) continue;
          const k = key.getText();
          head = head.replace(new RegExp(`${en.getText().replace(/\$/g, "\\$")}(?![\\w$])`), k);
          edits.push({ pos: pa.getStart(), end: pa.getEnd(), text: k });
        }
      } else {
        // `const a = V.a; const b = V.b;` first, every read of `V` among them.
        const parts: string[] = [];
        let n = 0;
        for (; n < sts.length; n++) {
          const d = single(sts[n]);
          const di = d?.getInitializer();
          if (d === undefined || di === undefined || !Node.isIdentifier(d.getNameNode())) break;
          if (!Node.isPropertyAccessExpression(di)) break;
          const obj = di.getExpression();
          if (!Node.isIdentifier(obj) || obj.getText() !== name) break;
          const key = di.getName();
          parts.push(key === d.getName() ? key : `${key}: ${d.getName()}`);
        }
        if (n === 0 || n !== reads.length) continue;
        head = `{ ${parts.join(", ")} }`;
        for (let k = 0; k < n; k++) edits.push(removal(text, sts[k] as Node));
      }
      edits.push({ pos: v.getNameNode().getStart(), end: v.getNameNode().getEnd(), text: head });
      byFn.set(fn, [{ key: String(loop.getStart()), edits }]);
    }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A join whose value is only written back to a name, right after the choice that makes it, is that
 * name (#2348, the steward's ranked list: @tinyhttp/cookie's `switch (sameSite) { case "lax": str
 * += "; SameSite=Lax"; … }`, which came out `let $j$; if (…) { let c$ = str; c$ += …; $j$ = c$; }
 * … str = $j$;`): `let J; S N = J;`, where `J` is read nowhere else and no read of `N` in an arm
 * of `S` comes after that arm's write of `J`, is `S` with `J` written `N`. The copies in the arms
 * are then updates on `N` (updatesOnName). Kept where the lift keeps the function's graph
 * (keptByLift).
 */
function joinsOnName(project: Project, code: string): string {
  let text = code;
  const within = (x: Node, l: Node) => x.getAncestors().includes(l);
  // The arm of `choice`'s chain of `if`s that `x` is in: its innermost block within the chain.
  const arm = (x: Node, choice: Node) =>
    x.getAncestors().find((y) => Node.isBlock(y) && within(y, choice));
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    for (const list of statementLists(file))
      for (let i = 0; i + 2 < list.length; i++) {
        const decl = list[i] as Node;
        const choice = list[i + 1] as Node;
        const back = list[i + 2] as Node;
        if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") continue;
        const ds = decl.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
        if (!Node.isIdentifier(d.getNameNode()) || !d.getName().startsWith("$")) continue;
        const init = d.getInitializer();
        if (init !== undefined && init.getText() !== "undefined") continue;
        if (!Node.isIfStatement(choice) || !Node.isExpressionStatement(back)) continue;
        const b = back.getExpression();
        if (
          !Node.isBinaryExpression(b) ||
          b.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken
        )
          continue;
        const j = d.getName();
        const right = b.getRight();
        const left = b.getLeft();
        if (!Node.isIdentifier(right) || right.getText() !== j || !Node.isIdentifier(left))
          continue;
        const n = left.getText();
        const fn = enclosingFunction(decl);
        if (byFn.has(fn)) continue;
        const js = identifiersNamed(fn, j).filter((r) => r !== d.getNameNode());
        // `J` written in the choice and read only by the write back.
        const writesJ = js.filter((r) => r !== right);
        if (writesJ.length === 0) continue;
        if (writesJ.some((r) => !written(r) || !within(r, choice) || enclosingFunction(r) !== fn))
          continue;
        // `N` is the function's own, and no arm reads it after its write of `J`.
        const own = declarationsNamed(fn, n).filter(
          (z) => enclosingFunction(z) === fn || z.getParent() === fn,
        );
        if (own.length !== 1) continue;
        const ns = identifiersNamed(choice, n);
        if (ns.some((r) => enclosingFunction(r) !== fn)) continue;
        if (
          ns.some((r) =>
            writesJ.some((w) => w.getStart() < r.getStart() && arm(w, choice) === arm(r, choice)),
          )
        )
          continue;
        byFn.set(fn, [
          {
            key: String(decl.getStart()),
            edits: [
              removal(text, decl),
              removal(text, back),
              ...writesJ.map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: n })),
            ],
          },
        ]);
      }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A loop that tests its condition first thing is a `while` on it (#2348, the steward's ranked
 * list: @statewalker's `while (prefix && !strings[i]?.startsWith(prefix))`, which came out `while
 * (true) { const $c$ = prefix && …; if (!$c$) break; … }`): `while (true) { if (!(C)) break; … }`,
 * or the same with `const X = C;` before the test and `X` read nowhere else, is `while (C) { … }`.
 * Kept where the lift keeps the function's graph (keptByLift).
 */
function guardConditions(project: Project, code: string): string {
  let text = code;
  const bare = (e: Node): Node => {
    let x = e;
    while (Node.isParenthesizedExpression(x)) x = x.getExpression();
    return x;
  };
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    for (const loop of file.getDescendantsOfKind(ts.SyntaxKind.WhileStatement)) {
      if (loop.getExpression().getKind() !== ts.SyntaxKind.TrueKeyword) continue;
      const body = loop.getStatement();
      if (!Node.isBlock(body)) continue;
      const fn = enclosingFunction(loop);
      if (byFn.has(fn)) continue;
      const sts = body.getStatements();
      // `if (!(T)) break;`, unlabelled, with no else.
      const guard = (st: Node | undefined): Node | undefined => {
        if (st === undefined || !Node.isIfStatement(st) || st.getElseStatement() !== undefined)
          return undefined;
        const then = st.getThenStatement();
        const brk = Node.isBlock(then)
          ? then.getStatements().length === 1
            ? then.getStatements()[0]
            : undefined
          : then;
        if (brk === undefined || !Node.isBreakStatement(brk) || brk.getLabel() !== undefined)
          return undefined;
        const t = bare(st.getExpression());
        if (
          !Node.isPrefixUnaryExpression(t) ||
          t.getOperatorToken() !== ts.SyntaxKind.ExclamationToken
        )
          return undefined;
        return t.getOperand();
      };
      let cond: string | undefined;
      let drop = 0;
      const g0 = guard(sts[0]);
      if (g0 !== undefined) {
        cond = bare(g0).getText();
        drop = 1;
      } else {
        const s0 = sts[0];
        const g1 = guard(sts[1]);
        if (s0 === undefined || !Node.isVariableStatement(s0) || g1 === undefined) continue;
        const ds = s0.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
        const init = d.getInitializer();
        const x = bare(g1);
        if (init === undefined || !Node.isIdentifier(d.getNameNode()) || !Node.isIdentifier(x))
          continue;
        if (x.getText() !== d.getName()) continue;
        if (identifiersNamed(fn, d.getName()).length !== 2) continue;
        cond = init.getText();
        drop = 2;
      }
      const first = sts[0] as Node;
      const last = sts[drop - 1] as Node;
      const head = loop.getExpression();
      byFn.set(fn, [
        {
          key: String(loop.getStart()),
          edits: [
            { pos: head.getStart(), end: head.getEnd(), text: cond },
            removal(text, first),
            ...(drop === 2 ? [removal(text, last)] : []),
          ],
        },
      ]);
    }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A loop's carry written its next value where that value is made (#2348, fnv1a-64's lanes:
 * `t0 = v0 * 435;` came out `const t0 = v0 * 435; … $v55 = t0;`). In a loop's block that ends in
 * write-backs `C = N;`, where `N` is declared by a statement of that block and read only in it, `C`
 * is a `let` around the loop, and nothing in the block reads or writes `C` after `N` is made but the
 * write-back (nor any function in it, nor a jump between), `N`'s declaration assigns `C`, the
 * write-back goes, and both are one name: the source's, where one of them has it. Kept only where
 * the lift keeps the graph.
 */
function carriedWriteBacks(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    for (const body of file.getDescendantsOfKind(ts.SyntaxKind.Block)) {
      const fn = enclosingFunction(body);
      if (Node.isSourceFile(fn)) continue;
      const sts = body.getStatements();
      const pairs: { c: string; n: string; back: Node }[] = [];
      for (const st of sts) {
        if (!Node.isExpressionStatement(st)) continue;
        const e = st.getExpression();
        if (
          !Node.isBinaryExpression(e) ||
          e.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken
        )
          continue;
        if (Node.isIdentifier(e.getLeft()) && Node.isIdentifier(e.getRight()))
          pairs.push({ c: e.getLeft().getText(), n: e.getRight().getText(), back: st });
      }
      const seen = new Map<string, number>();
      for (const p of pairs) for (const x of [p.c, p.n]) seen.set(x, (seen.get(x) ?? 0) + 1);
      const within = (r: Node, a: Node, b: Node): boolean =>
        a.getStart() <= r.getStart() && r.getEnd() <= b.getEnd();
      const jumps = body
        .getDescendants()
        .filter(
          (d) =>
            Node.isBreakStatement(d) ||
            Node.isContinueStatement(d) ||
            Node.isReturnStatement(d) ||
            Node.isThrowStatement(d),
        );
      for (const { c, n, back } of pairs) {
        if (c === n || seen.get(c) !== 1 || seen.get(n) !== 1) continue;
        if (!c.startsWith("$") && !n.startsWith("$")) continue;
        const nDecl = sts.find((s) => {
          if (!Node.isVariableStatement(s) || s.getStart() > back.getStart()) return false;
          const ds = s.getDeclarations();
          return ds.length === 1 && ds[0]?.getName() === n;
        });
        if (nDecl === undefined || !Node.isVariableStatement(nDecl)) continue;
        const nd = nDecl.getDeclarations()[0];
        if (nd === undefined || nd.getTypeNode() !== undefined || nd.getInitializer() === undefined)
          continue;
        const nameNode = nd.getNameNode();
        if (!Node.isIdentifier(nameNode)) continue;
        const cDecls = declarationsNamed(fn, c);
        const cd = cDecls[0];
        if (cDecls.length !== 1 || cd === undefined || !Node.isVariableDeclaration(cd)) continue;
        const cSt = cd.getParent()?.getParent();
        if (!Node.isVariableStatement(cSt) || cSt.getDeclarationKind() !== "let") continue;
        if (cSt.getDeclarations().length !== 1 || cSt.getStart() > nDecl.getStart()) continue;
        const around = cSt.getParent();
        if (around === undefined || !within(body, around, around)) continue;
        // A carry: a loop between the write-back and `C`'s declaration.
        let carried = false;
        for (let a = body as Node | undefined; a !== undefined && a !== around; a = a.getParent())
          if (
            Node.isWhileStatement(a) ||
            Node.isForStatement(a) ||
            Node.isForOfStatement(a) ||
            Node.isForInStatement(a) ||
            Node.isDoStatement(a)
          )
            carried = true;
        if (!carried) continue;
        // `N` is read only in its block, after its declaration; past the write-back that is `C`,
        // which nothing in the block touches after it.
        const nRefs = identifiersNamed(fn, n).filter((r) => !memberName(r));
        if (nRefs.some((r) => !within(r, nDecl, body) || enclosingFunction(r) !== fn)) continue;
        if (declarationsNamed(fn, n).length !== 1) continue;
        const cRefs = identifiersNamed(fn, c).filter((r) => !memberName(r));
        if (cRefs.some((r) => enclosingFunction(r) !== fn)) continue;
        const left = (back as unknown as { getExpression(): Node }).getExpression();
        const leftOf = (r: Node): boolean =>
          left.getStart() <= r.getStart() && r.getEnd() <= left.getEnd();
        // Nothing reads or writes `C` between `N`'s declaration and the write-back.
        if (cRefs.some((r) => within(r, nDecl, back) && !leftOf(r))) continue;
        // Past the write-back `N` is `C`: so no read of `N` after a later write of `C`.
        const writes = (r: Node): boolean => {
          const q = r.getParent();
          if (Node.isBinaryExpression(q) && q.getLeft() === r) {
            const op = q.getOperatorToken().getKind();
            return op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
          }
          return (
            (Node.isPrefixUnaryExpression(q) || Node.isPostfixUnaryExpression(q)) &&
            (q.getOperatorToken() === ts.SyntaxKind.PlusPlusToken ||
              q.getOperatorToken() === ts.SyntaxKind.MinusMinusToken)
          );
        };
        const rewrite = cRefs.find((r) => r.getStart() >= back.getEnd() && writes(r));
        if (rewrite !== undefined && nRefs.some((r) => r.getStart() > rewrite.getStart())) continue;
        if (jumps.some((j) => j.getStart() > nDecl.getStart() && j.getStart() < back.getStart()))
          continue;
        const name = c.startsWith("$") ? n : c;
        const edits: TextEdit[] = [
          { pos: nDecl.getStart(), end: nameNode.getEnd(), text: name },
          removal(text, back),
        ];
        if (name !== c)
          for (const r of cRefs)
            if (!leftOf(r)) edits.push({ pos: r.getStart(), end: r.getEnd(), text: name });
        if (name !== n)
          for (const r of nRefs)
            if (r !== nameNode && !within(r, back, back))
              edits.push({ pos: r.getStart(), end: r.getEnd(), text: name });
        byFn.set(fn, [...(byFn.get(fn) ?? []), { key: `${back.getStart()}`, edits }]);
      }
    }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A value the source named, written back to a `$` let and read nowhere else, is the let's own name
 * (#2348, the steward's ranked list, loop-carried lets: @sindresorhus/fnv1a's `hash = BigInt.asUintN
 * (size, hash * fnvPrime);` in a loop, which came out `const hash = BigInt.asUintN(…); $v17 =
 * hash;`): `const N = E; X = N;` is `X = E;` and `X` is written `N`, where `N` binds nothing else
 * in the file. Kept where the lift keeps the function's graph (keptByLift).
 */
function namedWriteBacks(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    for (const list of statementLists(file))
      for (let i = 0; i + 1 < list.length; i++) {
        const decl = list[i] as Node;
        const back = list[i + 1] as Node;
        if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "const") continue;
        const ds = decl.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
        if (!Node.isIdentifier(d.getNameNode())) continue;
        const name = d.getName();
        const value = d.getInitializer();
        if (name.includes("$") || value === undefined) continue;
        if (!Node.isExpressionStatement(back)) continue;
        const b = back.getExpression();
        if (
          !Node.isBinaryExpression(b) ||
          b.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken
        )
          continue;
        if (b.getRight().getText() !== name || !Node.isIdentifier(b.getLeft())) continue;
        const x = b.getLeft().getText();
        if (!x.startsWith("$")) continue;
        const fn = enclosingFunction(decl);
        if (byFn.has(fn) || Node.isSourceFile(fn)) continue;
        // `N` is this const and its one read, nowhere else in the function (another function's
        // `N` is its own).
        if (identifiersNamed(fn, name).filter((r) => !memberName(r)).length !== 2) continue;
        const xs = identifiersNamed(fn, x);
        if (xs.some((r) => enclosingFunction(r) !== fn)) continue;
        const own = declarationsNamed(fn, x);
        if (own.length !== 1) continue;
        byFn.set(fn, [
          {
            key: String(decl.getStart()),
            edits: [
              removal(text, decl),
              { pos: b.getRight().getStart(), end: b.getRight().getEnd(), text: value.getText() },
              ...xs.map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: name })),
            ],
          },
        ]);
      }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A store through a copy nothing else reads, written to the name (#2348; react-native-uuid's
 * `_byteToHex[i] = …` in the module's loop, which came out `let $v23$ = _byteToHex; $v23$[i] = …;`):
 * `let t$ = X; t$[k] = v;` (or `t$.p = v`), where nothing else refers to `t$`, is `X[k] = v;`.
 * Unlike writesThrough it may be in a loop: it is kept only where the lift keeps the graph
 * (keptByLift), the function's, or the whole file's for a statement of the file.
 */
function storesThrough(project: Project, code: string): string {
  let text = code;
  // A rewrite the lift refused is not tried again in a later round: by its statements' text, since
  // the rounds' edits move its position. (On validator's 4,207-line closure a second round lifted
  // the whole file 65 times to refuse the 33 the first had refused; the lifter keeps what it lifts.)
  const refused = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    const taken: [number, number][] = [];
    for (const list of statementLists(file))
      for (let i = 0; i + 1 < list.length; i++) {
        const s0 = list[i] as Node;
        const s1 = list[i + 1] as Node;
        if (!Node.isVariableStatement(s0) || s0.getDeclarationKind() !== "let") continue;
        const ds = s0.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined) continue;
        const t = d.getName();
        if (!t.startsWith("$")) continue;
        const base = d.getInitializer();
        if (base === undefined) continue;
        if (!Node.isIdentifier(base) && base.getKind() !== ts.SyntaxKind.ThisKeyword) continue;
        if (!Node.isExpressionStatement(s1)) continue;
        const w = s1.getExpression();
        if (!Node.isBinaryExpression(w)) continue;
        const op = w.getOperatorToken().getKind();
        if (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) continue;
        const target = w.getLeft();
        if (!Node.isPropertyAccessExpression(target) && !Node.isElementAccessExpression(target))
          continue;
        const obj = target.getExpression();
        if (!Node.isIdentifier(obj) || obj.getText() !== t) continue;
        const fn = enclosingFunction(s0);
        if (identifiersNamed(fn, t).length !== 2) continue;
        const key = `${s0.getText()}\n${s1.getText()}`;
        if (refused.has(key)) continue;
        if (taken.some(([a, b]) => s0.getStart() < b && a < s1.getEnd())) continue;
        taken.push([s0.getStart(), s1.getEnd()]);
        byFn.set(fn, [
          ...(byFn.get(fn) ?? []),
          {
            key,
            edits: [
              removal(text, s0),
              { pos: obj.getStart(), end: obj.getEnd(), text: base.getText() },
            ],
          },
        ]);
      }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, refused, ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A short circuit the emitter wrote as a join, written as one (#2348, the steward's 01:40 on 12-29:
 * ini-simple-parser's `inferNumber`, "one four-way test written as three named booleans and a
 * flag"): `let j$ = c; if (c) { j$ = d; }` is `const j$ = c && d;`, and `let j$ = c; if (!c) { j$ =
 * d; }` is `const j$ = c || d;` (`c` a name), where nothing else writes `j$`: the value is `c`
 * unless the test takes the arm, which evaluates `d` as the operator does. The rounds then write
 * it where it is used. Kept where the lift keeps the function's graph (keptByLift).
 */
function logicalJoins(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    const taken: [number, number][] = [];
    for (const list of statementLists(file))
      for (let i = 0; i + 1 < list.length; i++) {
        const decl = list[i] as Node;
        const ifs = list[i + 1] as Node;
        if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") continue;
        if (!Node.isIfStatement(ifs) || ifs.getElseStatement() !== undefined) continue;
        const ds = decl.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
        const j = d.getName();
        const c = d.getInitializer();
        if (!j.startsWith("$") || c === undefined || !Node.isIdentifier(c)) continue;
        let test: Node = ifs.getExpression();
        while (Node.isParenthesizedExpression(test)) test = test.getExpression();
        let op: "&&" | "||";
        if (Node.isIdentifier(test) && test.getText() === c.getText()) op = "&&";
        else if (
          Node.isPrefixUnaryExpression(test) &&
          test.getOperatorToken() === ts.SyntaxKind.ExclamationToken &&
          test.getOperand().getText() === c.getText()
        )
          op = "||";
        else continue;
        const arm = ifs.getThenStatement();
        const only = Node.isBlock(arm) ? arm.getStatements() : [arm];
        const st = only[0];
        if (only.length !== 1 || st === undefined || !Node.isExpressionStatement(st)) continue;
        const w = st.getExpression();
        if (
          !Node.isBinaryExpression(w) ||
          w.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
          w.getLeft().getText() !== j
        )
          continue;
        const fn = enclosingFunction(decl);
        if (fn === file || functionAtom(fn, "") === undefined) continue;
        // Written only here.
        if (identifiersNamed(fn, j).filter((r) => written(r)).length !== 1) continue;
        if (identifiersNamed(w.getRight(), j).length > 0) continue;
        if (taken.some(([a, b]) => decl.getStart() < b && a < ifs.getEnd())) continue;
        taken.push([decl.getStart(), ifs.getEnd()]);
        const right = w.getRight();
        const wrap = (e: Node) =>
          Node.isBinaryExpression(e) || Node.isConditionalExpression(e)
            ? `(${e.getText()})`
            : e.getText();
        byFn.set(fn, [
          ...(byFn.get(fn) ?? []),
          {
            key: String(decl.getStart()),
            edits: [
              {
                pos: decl.getStart(),
                end: decl.getEnd(),
                text: `const ${j} = ${c.getText()} ${op} ${wrap(right)};`,
              },
              removal(text, ifs),
            ],
          },
        ]);
      }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A nullish test the emitter wrote as a select, written as the operator (#2348, the steward's
 * ranked list: email-validator's kickbox record, `domain: answer.domain ?? domainPart(…)`):
 * `(x == null) ? a : x` is `x ?? a`, and `(x == null) ? undefined : x.p` (or `x[k]`, `x.m(…)`) is
 * `x?.p`, `x` a name. Each is the same test and the same arms; with the name read once, the
 * rounds write its value where it is read and the values ordered before it can follow. Kept where
 * the lift keeps the function's graph (keptByLift).
 */
function nullishForms(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    file.forEachDescendant((n) => {
      if (!Node.isConditionalExpression(n)) return;
      let test: Node = n.getCondition();
      while (Node.isParenthesizedExpression(test)) test = test.getExpression();
      if (!Node.isBinaryExpression(test)) return;
      if (test.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsEqualsToken) return;
      const [l, r] = [test.getLeft(), test.getRight()];
      const x =
        r.getKind() === ts.SyntaxKind.NullKeyword
          ? l
          : l.getKind() === ts.SyntaxKind.NullKeyword
            ? r
            : undefined;
      if (x === undefined || !Node.isIdentifier(x)) return;
      const name = x.getText();
      const whenNull = n.getWhenTrue();
      let other: Node = n.getWhenFalse();
      while (Node.isParenthesizedExpression(other)) other = other.getExpression();
      let replacement: string | undefined;
      if (Node.isIdentifier(other) && other.getText() === name) {
        const a = whenNull.getText();
        const plain =
          Node.isIdentifier(whenNull) ||
          Node.isLiteralExpression(whenNull) ||
          Node.isCallExpression(whenNull) ||
          Node.isPropertyAccessExpression(whenNull) ||
          Node.isElementAccessExpression(whenNull) ||
          Node.isNewExpression(whenNull) ||
          Node.isParenthesizedExpression(whenNull);
        replacement = `(${name} ?? ${plain ? a : `(${a})`})`;
      } else if (whenNull.getText() === "undefined" || whenNull.getText() === "void 0") {
        // `x.p`, `x[k]`, `x.m(…)`: the chain's first link reads `x` itself.
        let base: Node = other;
        if (Node.isCallExpression(base)) base = base.getExpression();
        if (!(Node.isPropertyAccessExpression(base) || Node.isElementAccessExpression(base)))
          return;
        const obj = base.getExpression();
        if (!Node.isIdentifier(obj) || obj.getText() !== name) return;
        if (Node.isPropertyAccessExpression(base) && base.hasQuestionDotToken()) return;
        const rest = other.getText().slice(obj.getEnd() - other.getStart());
        replacement = `${name}?${rest.startsWith(".") ? "" : "."}${rest}`;
      }
      if (replacement === undefined) return;
      const fn = enclosingFunction(n);
      if (fn === file || functionAtom(fn, "") === undefined) return;
      // An inner select first: its edit inside an outer one's would overlap.
      if (n.getAncestors().some((a) => Node.isConditionalExpression(a))) return;
      byFn.set(fn, [
        ...(byFn.get(fn) ?? []),
        {
          key: String(n.getStart()),
          edits: [{ pos: n.getStart(), end: n.getEnd(), text: replacement }],
        },
      ]);
    });
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A run of values written into the statement that reads them, together (#2348, the steward's
 * ranked list: single-use values, the construct in most files): the lift orders reads against
 * each other, so `const $a = o.a; const $b = o.b; return { a: $a, b: $b };` keeps its order only
 * when both are written in, and the rounds, which move one value at a time, keep both names. Here
 * the run of `const`s just before a statement, each read once and only there, goes in at once
 * (the longest run first, then shorter ones nearer the statement), kept where the lift keeps the
 * function's graph. A value the source did not name (`$vN`) goes in, and one named by the key it
 * is the value of (`{ domain: domain ?? … }`, email-validator's kickbox record), whose name the key
 * still shows.
 */
function valueRuns(project: Project, code: string): string {
  let text = code;
  const failed = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const edits: TextEdit[] = [];
    const overlaps = (pos: number, end: number): boolean =>
      edits.some((e) => pos < Math.max(e.end, e.pos + 1) && e.pos < end);
    for (const list of statementLists(file)) {
      for (let k = 1; k < list.length; k++) {
        const stmt = list[k] as Node;
        const fn = enclosingFunction(stmt);
        if (Node.isSourceFile(fn)) continue;
        // The run: each a `const` read once, there, where it may be written.
        const run: { decl: Node; ref: Node; written: string; assign?: string }[] = [];
        for (let i = k - 1; i >= 0; i--) {
          const decl = list[i] as Node;
          // A `let` with no value (one an earlier run assigns where first read) evaluates nothing.
          if (
            Node.isVariableStatement(decl) &&
            decl.getDeclarationKind() === "let" &&
            decl.getDeclarations().every((x) => x.getInitializer() === undefined)
          )
            continue;
          if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "const") break;
          const ds = decl.getDeclarations();
          const d = ds[0];
          if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) break;
          const nameNode = d.getNameNode();
          const init = d.getInitializer();
          if (!Node.isIdentifier(nameNode) || init === undefined) break;
          if (anonymousFunction(init) !== undefined) break;
          const name = nameNode.getText();
          // A key or a member's name is not a read of the value.
          const refs = identifiersNamed(fn, name).filter((r) => {
            const p = r.getParent();
            return (
              r !== nameNode &&
              !(Node.isPropertyAssignment(p) && p.getNameNode() === r) &&
              !(Node.isPropertyAccessExpression(p) && p.getNameNode() === r)
            );
          });
          const ref = refs[0];
          if (ref === undefined) break;
          if (ref.getStart() < stmt.getStart() || ref.getEnd() > stmt.getEnd()) break;
          // A value read again after: assigned where it is first read, as the source writes it
          // (uuid's `(v = parseInt(…)) >>> 24`), so the values before it may go in with it.
          if (refs.length > 1) {
            if (!evaluatedOnce(ref, stmt) || d.getTypeNode() !== undefined) break;
            const p = ref.getParent();
            if (Node.isShorthandPropertyAssignment(p)) break;
            run.unshift({ decl, ref, written: `(${name} = ${init.getText()})`, assign: name });
            continue;
          }
          const keyed = ref.getAncestors().find((a) => Node.isPropertyAssignment(a) || a === stmt);
          const byKey =
            keyed !== undefined &&
            Node.isPropertyAssignment(keyed) &&
            keyed.getName() === name &&
            keyed.getInitializer() !== undefined &&
            keyed.getInitializerOrThrow().getStart() <= ref.getStart();
          if (!EMITTER_NAME.test(name) && !byKey) break;
          if (!evaluatedOnce(ref, stmt)) break;
          const written = replacement(ref, init);
          if (written === undefined) break;
          run.unshift({ decl, ref, written });
        }
        if (run.length === 0 || !run.some((v) => EMITTER_NAME.test(v.ref.getText()))) continue;
        const fnText = fn.getText();
        for (let s = 0; s < run.length; s++) {
          const part = run.slice(s);
          if (!part.some((v) => EMITTER_NAME.test(v.ref.getText()))) break;
          // An assignment only where a value before it goes in with it.
          const lastAssign = part.map((v) => v.assign !== undefined).lastIndexOf(true);
          if (
            lastAssign >= 0 &&
            !part
              .slice(0, lastAssign)
              .some((v) => v.assign === undefined && EMITTER_NAME.test(v.ref.getText()))
          )
            continue;
          const key = `${fnText}\u0000${part[0]?.decl.getStart()}`;
          if (failed.has(key)) continue;
          const pair: TextEdit[] = part.flatMap((v) => [
            { pos: v.ref.getStart(), end: v.ref.getEnd(), text: v.written },
            v.assign === undefined
              ? removal(text, v.decl)
              : { pos: v.decl.getStart(), end: v.decl.getEnd(), text: `let ${v.assign};` },
          ]);
          if (pair.some((e) => overlaps(e.pos, e.end))) break;
          if (keepsGraph(stmt, text, pair)) {
            edits.push(...pair);
            break;
          }
          failed.add(key);
        }
      }
    }
    if (edits.length === 0) break;
    text = edited(text, 0, edits);
  }
  return text;
}

/**
 * A parameter's default written as the parameter's own (#2348, the steward's ranked list: fnv1a's
 * `function hash(s, h = hash.BASE)`, which came out `h = undefined` and `const $v = (undefined ===
 * h) ? hash.BASE : h;`). The emitter writes a default as the parameter's only where evaluating it
 * there cannot change (a literal, `{}`); here a select the function's first statement makes, of a
 * parameter written `= undefined` that nothing else reads, is written as that parameter's default,
 * and its value as the parameter. Kept where the function lifts to the same graph (keepsGraph).
 */
function defaultsAtParameter(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    let done = false;
    for (const fn of file.getDescendants()) {
      if (done) break;
      if (
        !Node.isFunctionDeclaration(fn) &&
        !Node.isFunctionExpression(fn) &&
        !Node.isArrowFunction(fn)
      )
        continue;
      const body = fn.getBody();
      if (body === undefined || !Node.isBlock(body)) continue;
      for (const first of body.getStatements()) {
        if (done) break;
        if (!Node.isVariableStatement(first)) continue;
        if (first.getDeclarationKind() !== "const") continue;
        const ds = first.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
        const value = d.getNameNode();
        let init = d.getInitializer();
        while (init !== undefined && Node.isParenthesizedExpression(init))
          init = init.getExpression();
        if (!Node.isIdentifier(value) || init === undefined || !Node.isConditionalExpression(init))
          continue;
        let test = init.getCondition();
        while (Node.isParenthesizedExpression(test)) test = test.getExpression();
        if (!Node.isBinaryExpression(test)) continue;
        if (test.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsEqualsEqualsToken) continue;
        if (test.getLeft().getText() !== "undefined") continue;
        const name = test.getRight().getText();
        if (init.getWhenFalse().getText() !== name) continue;
        const param = fn
          .getParameters()
          .find((q) => q.getName() === name && q.getInitializer()?.getText() === "undefined");
        if (param === undefined) continue;
        let fallback: Node = init.getWhenTrue();
        // A default the emitter bound to a const of the body read only here (`const $v15 = {
        // decode: decodeURIComponent };`) is written as its value, the const gone.
        const extra: TextEdit[] = [];
        if (Node.isIdentifier(fallback)) {
          const held = fallback.getText();
          const hd = body
            .getStatements()
            .filter((x): x is VariableStatement => Node.isVariableStatement(x))
            .flatMap((x) =>
              x.getDeclarations().length === 1 && x.getDeclarationKind() === "const"
                ? x.getDeclarations()
                : [],
            )
            .find((x) => x.getName() === held && x.getTypeNode() === undefined);
          const hv = hd?.getInitializer();
          if (hd !== undefined && hv !== undefined && identifiersNamed(fn, held).length === 2) {
            extra.push(removal(text, hd.getParentOrThrow().getParentOrThrow()));
            fallback = hv;
          }
        }
        // The parameter read nowhere else, and nothing in the default reads a later parameter.
        const reads = identifiersNamed(fn, name).filter((r) => r !== param.getNameNode());
        if (reads.length !== 2) continue;
        const later = fn.getParameters().slice(fn.getParameters().indexOf(param) + 1);
        if (later.some((q) => identifiersNamed(fallback, q.getName()).length > 0)) continue;
        const refs = identifiersNamed(fn, value.getText()).filter((r) => r !== value);
        if (refs.some((r) => enclosingFunction(r) !== fn)) continue;
        // The default reads no name the body declares: at the parameter that is another binding.
        const declared = new Set(
          body.getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration).flatMap((x) => {
            const nn = x.getNameNode();
            return Node.isIdentifier(nn)
              ? [nn.getText()]
              : nn.getDescendantsOfKind(ts.SyntaxKind.Identifier).map((i) => i.getText());
          }),
        );
        if (
          [fallback, ...fallback.getDescendantsOfKind(ts.SyntaxKind.Identifier)].some(
            (x) => Node.isIdentifier(x) && !memberName(x) && declared.has(x.getText()),
          )
        )
          continue;
        const pInit = param.getInitializerOrThrow();
        const edits: TextEdit[] = [
          { pos: pInit.getStart(), end: pInit.getEnd(), text: fallback.getText() },
          removal(text, first),
          ...extra,
          ...refs.map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: name })),
        ];
        if (!keepsGraph(first, text, edits)) continue;
        text = edited(text, 0, edits);
        done = true;
      }
    }
    if (!done) break;
  }
  return text;
}

/**
 * A join that only ever takes one name's value, written as that name (#2348, the steward's ranked
 * list, `let` joins: cidr-regex's `if (!exact) re.lastIndex = 0; return re;`, which came out `let
 * $b$ = $a$; if (!exact) { $a$.lastIndex = 0; $b$ = $a$; } return $b$;`): where every write of
 * the join `j$` is `j$ = x;` (its declaration's too) and nothing writes `x` after the declaration,
 * `j$` reads `x` wherever it is read. And a value tested where a join starts (`const $v = E; let
 * j$ = $v; if (!$v) { … }`, cidr-regex's `let re = cache[index]; if (!re)`), read nowhere else,
 * written as the join (`let j$ = E; if (!j$)`): nothing writes the join before the test. Each kept
 * where the lift keeps the function's graph (keptByLift).
 */
function sameJoins(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    const taken: [number, number][] = [];
    const add = (fn: Node, c: Checked) => {
      const span: [number, number] = [
        Math.min(...c.edits.map((e) => e.pos)),
        Math.max(...c.edits.map((e) => e.end)),
      ];
      if (taken.some(([a, b]) => span[0] < b && a < span[1])) return;
      taken.push(span);
      byFn.set(fn, [...(byFn.get(fn) ?? []), c]);
    };
    for (const list of statementLists(file))
      for (let i = 0; i < list.length; i++) {
        const decl = list[i] as Node;
        if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") continue;
        const ds = decl.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined) continue;
        const j = d.getName();
        const x = d.getInitializer();
        if (x === undefined || !Node.isIdentifier(x)) continue;
        const isJoin = /^\$.*\$$/.test(j);
        const fn = enclosingFunction(decl);
        if (Node.isSourceFile(fn) || functionAtom(fn, "") === undefined) continue;
        const xs = x.getText();
        const refs = identifiersNamed(fn, j).filter((r) => r !== d.getNameNode());
        const writes = refs.filter((r) => written(r));
        // (a) Every write `j$ = x;`, and nothing writes `x` after the declaration.
        const sameWrites = writes.every((w) => {
          const b = w.getParent();
          return (
            Node.isBinaryExpression(b) &&
            b.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
            b.getRight().getText() === xs &&
            Node.isExpressionStatement(b.getParent())
          );
        });
        const xWritten = identifiersNamed(fn, xs).some(
          (r) => r.getStart() > decl.getEnd() && written(r),
        );
        if (isJoin && sameWrites && !xWritten && declarationsNamed(fn, xs).length <= 1) {
          add(fn, {
            key: `s${decl.getStart()}`,
            edits: [
              removal(text, decl),
              ...writes.map((w) => removal(text, w.getParentOrThrow().getParentOrThrow())),
              ...refs
                .filter((r) => !written(r))
                .map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: xs })),
            ],
          });
          continue;
        }
        // (c) A join named by the name copied into it (cidr-regex's `re`): `const re = E; … j$ =
        // re;` in one block, every `re` of the file between the two and no `j$` between them, is
        // `re = E; …` with `j$` named `re` throughout.
        if (isJoin && EMITTER_NAME.test(j.slice(0, -1))) {
          let found: { before: Node; st: Node; init: Node; n: string } | undefined;
          for (const w of writes) {
            const b = w.getParentOrThrow();
            const st = b.getParent();
            if (!Node.isBinaryExpression(b) || st === undefined || !Node.isExpressionStatement(st))
              continue;
            const r = b.getRight();
            if (!Node.isIdentifier(r) || r.getText().startsWith("$")) continue;
            const n = r.getText();
            const sl = st.getParent();
            if (!Node.isBlock(sl)) continue;
            const before = sl
              .getStatements()
              .find(
                (x) =>
                  x.getEnd() <= st.getStart() &&
                  Node.isVariableStatement(x) &&
                  x.getDeclarationKind() === "const" &&
                  x.getDeclarations().length === 1 &&
                  x.getDeclarations()[0]?.getName() === n &&
                  x.getDeclarations()[0]?.getTypeNode() === undefined,
              );
            if (before === undefined || !Node.isVariableStatement(before)) continue;
            const init = before.getDeclarations()[0]?.getInitializer();
            if (init === undefined) continue;
            const inSpan = (x: Node) =>
              x.getStart() >= before.getStart() && x.getEnd() <= st.getEnd();
            if (!identifiersNamed(file, n).every(inSpan)) continue;
            if (refs.some((x) => x !== w && inSpan(x))) continue;
            found = { before, st, init, n };
            break;
          }
          if (found !== undefined) {
            const { before, st, init, n } = found;
            add(fn, {
              key: `c${decl.getStart()}`,
              edits: [
                { pos: before.getStart(), end: init.getStart(), text: `${n} = ` },
                removal(text, st),
                ...[d.getNameNode(), ...refs]
                  .filter((r) => r.getStart() < before.getStart() || r.getStart() >= st.getEnd())
                  .map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: n })),
              ],
            });
            continue;
          }
        }
        // (b) `const $v = E; let j$ = $v; if (T($v)) …`, `$v` read nowhere else.
        const prev = list[i - 1] as Node | undefined;
        const next = list[i + 1] as Node | undefined;
        if (prev === undefined || next === undefined || !Node.isIfStatement(next)) continue;
        if (!Node.isVariableStatement(prev) || prev.getDeclarationKind() !== "const") continue;
        const pd = prev.getDeclarations();
        const v = pd[0];
        if (pd.length !== 1 || v === undefined || v.getName() !== xs || !EMITTER_NAME.test(xs))
          continue;
        if (v.getTypeNode() !== undefined) continue;
        const e = v.getInitializer();
        if (e === undefined) continue;
        const test = next.getExpression();
        const vRefs = identifiersNamed(fn, xs).filter((r) => r !== v.getNameNode() && r !== x);
        if (vRefs.length === 0) continue;
        if (!vRefs.every((r) => r.getStart() >= test.getStart() && r.getEnd() <= test.getEnd()))
          continue;
        if (identifiersNamed(test, j).length > 0) continue;
        add(fn, {
          key: `v${decl.getStart()}`,
          edits: [
            removal(text, prev),
            { pos: x.getStart(), end: x.getEnd(), text: e.getText() },
            ...vRefs.map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: j })),
          ],
        });
      }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/** The function (or the file) a node is in, and whether an arrow is the nearest one. */
function enclosingFunction(n: Node): Node {
  for (let p = n.getParent(); p !== undefined; p = p.getParent())
    if (isFunctionNode(p) || Node.isSourceFile(p)) return p;
  return n.getSourceFile();
}

/** The `this` a node reads: that of the nearest function that is not an arrow (or the file). */
function thisScope(n: Node): Node {
  for (let p = n.getParent(); p !== undefined; p = p.getParent())
    if (
      (isFunctionNode(p) && !Node.isArrowFunction(p)) ||
      Node.isClassDeclaration(p) ||
      Node.isClassExpression(p) ||
      Node.isSourceFile(p)
    )
      return p;
  return n.getSourceFile();
}

/**
 * A write through a reassignable copy of a name, written to the name (#2348):
 * `let t$ = o; t$.p = v; const t = t$;` is `o.p = v;`, and `t` after it is `o`. The emitter writes
 * a member write so, as it writes every write; the lift gives `o` after the write the written
 * object either way, so the text lifts to the same graph where nothing reads `o` after the write
 * but by `t`, the copy is read only there, the write is in no loop (where `o` would be carried),
 * and nothing in the function declares another `o` (or, for `this`, no function between makes
 * another `this`).
 */
function writesThrough(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const edits: TextEdit[] = [];
    const done = new Set<Node>();
    for (const list of statementLists(file))
      for (let i = 0; i + 2 < list.length; i++) {
        const [s0, s1, s2] = [list[i], list[i + 1], list[i + 2]] as [Node, Node, Node];
        if (!Node.isVariableStatement(s0) || !Node.isVariableStatement(s2)) continue;
        if (s0.getDeclarationKind() !== "let" || s2.getDeclarationKind() !== "const") continue;
        const [d0, ...m0] = s0.getDeclarations();
        const [d2, ...m2] = s2.getDeclarations();
        if (d0 === undefined || d2 === undefined || m0.length > 0 || m2.length > 0) continue;
        if (d0.getTypeNode() !== undefined || d2.getTypeNode() !== undefined) continue;
        const base = d0.getInitializer();
        const temp = d0.getNameNode();
        const after = d2.getNameNode();
        if (base === undefined || !Node.isIdentifier(temp) || !Node.isIdentifier(after)) continue;
        if (!(Node.isIdentifier(base) || base.getKind() === ts.SyntaxKind.ThisKeyword)) continue;
        if (d2.getInitializer()?.getText() !== temp.getText()) continue;
        if (!Node.isExpressionStatement(s1)) continue;
        const write = s1.getExpression();
        if (!Node.isBinaryExpression(write)) continue;
        const op = write.getOperatorToken().getKind();
        if (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) continue;
        const target = write.getLeft();
        if (!(Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target)))
          continue;
        if (target.getExpression().getText() !== temp.getText()) continue;
        const fn = enclosingFunction(s0);
        if (done.has(fn)) continue;
        // In no loop between the write and its function.
        let looped = false;
        for (
          let p: Node | undefined = s0.getParent();
          p !== undefined && p !== fn;
          p = p.getParent()
        )
          if (
            Node.isForStatement(p) ||
            Node.isForOfStatement(p) ||
            Node.isForInStatement(p) ||
            Node.isWhileStatement(p) ||
            Node.isDoStatement(p)
          )
            looped = true;
        // (A write in a loop is written on the name too: a store rebinds no name, so the loop carries
        // no copy of it, format version 8, #2348.)
        void looped;
        const named = (name: string) => identifiersNamed(fn, name);
        // The copy is read only in the three statements.
        if (named(temp.getText()).length !== 3) continue;
        const end = s2.getEnd();
        // The reads of the const after it: in the block that declares it. A module's statements are
        // blocks of one file, each numbering its own values, so another block's `$v15` is another
        // value (react-native-uuid's `utils.js`, format 8).
        const block = s2.getParentOrThrow();
        const afterUses = named(after.getText()).filter(
          (x) => x !== after && x.getStart() >= block.getStart() && x.getEnd() <= block.getEnd(),
        );
        let ok: boolean;
        let written = base.getText();
        // A copy of a const that holds `this`, read nowhere after: the write is to `this`, which a
        // write does not rebind, as it does not rebind the const's value the copy was made from.
        const alias = Node.isIdentifier(base) ? thisAlias(base) : undefined;
        if (alias !== undefined && afterUses.length === 0 && thisScope(alias) === thisScope(s0)) {
          ok = true;
          written = "this";
        } else if (Node.isIdentifier(base)) {
          const b = base.getText();
          const own = new Set(base.getSymbol()?.getDeclarations() ?? []);
          // Nothing reads the name after the write, and nothing in the function declares it again.
          // (A read of the name after the write reads the written object: a store rebinds no name,
          // format version 8, #2348.)
          ok =
            !declarationsNamed(fn, b).some(
              (x) => !Node.isFunctionExpression(x) && !Node.isClassExpression(x) && !own.has(x),
            ) && !named(after.getText()).some((x) => x.getStart() < s2.getStart());
        } else {
          const own = thisScope(s0);
          ok =
            !fn
              .getDescendantsOfKind(ts.SyntaxKind.ThisKeyword)
              .some((x) => x !== base && x.getStart() > s0.getStart() && thisScope(x) === own) &&
            afterUses.every((x) => thisScope(x) === own);
        }
        if (!ok) continue;
        done.add(fn);
        const b = written;
        edits.push({
          pos: s0.getStart(),
          end,
          text: `${b}${s1.getText().slice(temp.getText().length)}`,
        });
        for (const x of afterUses)
          if (x.getStart() > end) edits.push({ pos: x.getStart(), end: x.getEnd(), text: b });
      }
    // A `const X = this` nothing reads any longer.
    if (edits.length === 0)
      for (const d of file.getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)) {
        const st = d.getVariableStatement();
        if (
          st === undefined ||
          st.getDeclarations().length !== 1 ||
          thisAlias(d.getNameNode()) !== d
        )
          continue;
        const name = d.getName();
        const scope = enclosingFunction(st);
        if (identifiersNamed(scope, name).length === 1)
          edits.push({ pos: st.getStartLinePos(), end: st.getEnd() + 1, text: "" });
      }
    if (edits.length === 0) break;
    for (const e of edits.sort((a, c) => c.pos - a.pos))
      text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  }
  return text;
}

/**
 * A member write through a copy of a name a loop carries, written to the name (#2348):
 * `let t$ = W; t$[k] = v; W = t$;` is `W[k] = v;`. The copy is the name's own value, and assigning
 * it back binds what was bound: the text lifts to the same graph, where the copy is read only in
 * the three statements.
 */
function carriedWrites(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const edits: TextEdit[] = [];
  for (const list of statementLists(file))
    for (let i = 0; i + 2 < list.length; i++) {
      const [s0, s1, s2] = [list[i], list[i + 1], list[i + 2]] as [Node, Node, Node];
      if (!Node.isVariableStatement(s0) || s0.getDeclarationKind() !== "let") continue;
      const [d0, ...more] = s0.getDeclarations();
      if (d0 === undefined || more.length > 0 || d0.getTypeNode() !== undefined) continue;
      const base = d0.getInitializer();
      const temp = d0.getNameNode();
      if (base === undefined || !Node.isIdentifier(base) || !Node.isIdentifier(temp)) continue;
      if (!Node.isExpressionStatement(s1) || !Node.isExpressionStatement(s2)) continue;
      const write = s1.getExpression();
      const back = s2.getExpression();
      if (!Node.isBinaryExpression(write) || !Node.isBinaryExpression(back)) continue;
      const op = write.getOperatorToken().getKind();
      if (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) continue;
      const target = write.getLeft();
      if (!(Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target)))
        continue;
      if (target.getExpression().getText() !== temp.getText()) continue;
      if (
        back.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
        back.getLeft().getText() !== base.getText() ||
        back.getRight().getText() !== temp.getText()
      )
        continue;
      const fn = enclosingFunction(s0);
      const reads = identifiersNamed(fn, temp.getText());
      if (reads.length !== 3) continue;
      edits.push({
        pos: s0.getStart(),
        end: s2.getEnd(),
        text: `${base.getText()}${s1.getText().slice(temp.getText().length)}`,
      });
      i += 2;
    }
  let text = code;
  for (const e of edits.sort((a, c) => c.pos - a.pos))
    text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  return text;
}

/**
 * A value nothing reads (#2348): an alias of a name or a literal goes, and a call or `new` is
 * written as a statement. Neither binding is an operation, so the text lifts to the same graph.
 */
function unreadValues(file: SourceFile): TextEdit[] {
  const edits: TextEdit[] = [];
  const text = file.getFullText();
  for (const st of file.getDescendantsOfKind(ts.SyntaxKind.VariableStatement)) {
    if (st.getDeclarationKind() !== "const") continue;
    const decls = st.getDeclarations();
    if (decls.length !== 1) continue;
    const d = decls[0] as import("ts-morph").VariableDeclaration;
    const name = d.getNameNode();
    const init = d.getInitializer();
    if (!Node.isIdentifier(name) || !EMITTER_NAME.test(name.getText()) || init === undefined)
      continue;
    const parent = st.getParent();
    if (
      !(
        Node.isBlock(parent) ||
        Node.isSourceFile(parent) ||
        Node.isCaseClause(parent) ||
        Node.isDefaultClause(parent)
      )
    )
      continue;
    // A `const` is its block's: in a block, a name read outside it is another binding (a module's
    // statements are each a block, and many bind `$v8`).
    const scope = Node.isBlock(parent) ? parent : enclosingFunction(st);
    const reads = identifiersNamed(scope, name.getText());
    if (reads.length !== 1) continue;
    // One edit a round where they would overlap (a value inside a call written as a statement).
    if (edits.some((e) => st.getStart() < e.end && e.pos < st.getEnd())) continue;
    let pos = st.getStart();
    let end = st.getEnd();
    if (
      Node.isIdentifier(init) ||
      Node.isLiteralExpression(init) ||
      Node.isNullLiteral(init) ||
      Node.isTrueLiteral(init) ||
      Node.isFalseLiteral(init)
    ) {
      const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
      const lineEnd = text.indexOf("\n", end);
      if (
        text.slice(lineStart, pos).trim() === "" &&
        lineEnd >= 0 &&
        text.slice(end, lineEnd).trim() === ""
      ) {
        pos = lineStart;
        end = lineEnd + 1;
      }
      edits.push({ pos, end, text: "" });
    } else if (
      (Node.isCallExpression(init) &&
        init.getExpression().getKind() !== ts.SyntaxKind.SuperKeyword) ||
      Node.isNewExpression(init)
    )
      edits.push({ pos, end, text: `${init.getText()};` });
  }
  return edits;
}

/**
 * A counted loop written as a `for` (#2348): `let i = A; while (c) { let t$ = i; t$++; const t =
 * t$; …; i = t; }` is `for (let i = A; c; i++) { … }`, which lifts to the same graph where nothing
 * in the body continues the loop (a `continue` there skips `i = t`, and in a `for` runs `i++`) and
 * the copies are read only there. Where `i` is read after the loop or a function in the loop reads
 * it (a `for`'s `let` is one binding each turn), the `let` stays before it: `for (; c; i++)`.
 */
function forLoops(project: Project, code: string): string {
  // A loop inside another is written in a later pass: two edits must not overlap.
  for (let text = code; ; ) {
    const next = forLoopsOnce(project, text);
    if (next === text) return text;
    text = next;
  }
}

function forLoopsOnce(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const edits: TextEdit[] = [];
  for (const list of statementLists(file))
    for (let i = 0; i + 1 < list.length; i++) {
      const [s0, loop] = [list[i], list[i + 1]] as [Node, Node];
      if (!Node.isVariableStatement(s0) || s0.getDeclarationKind() !== "let") continue;
      const [d0, ...more] = s0.getDeclarations();
      if (d0 === undefined || more.length > 0 || d0.getTypeNode() !== undefined) continue;
      const v = d0.getNameNode();
      const init = d0.getInitializer();
      if (!Node.isIdentifier(v) || init === undefined) continue;
      if (!Node.isWhileStatement(loop)) continue;
      const body = loop.getStatement();
      if (!Node.isBlock(body)) continue;
      const st = body.getStatements();
      if (st.length < 4) continue;
      // The step may stand anywhere in the body: the lift reads the copy's value where `i = t`
      // assigns it either way.
      const at = st.findIndex(
        (n, k) =>
          k + 1 < st.length - 1 &&
          Node.isVariableStatement(n) &&
          n.getDeclarationKind() === "let" &&
          n.getDeclarations().length === 1 &&
          n.getDeclarations()[0]?.getInitializer()?.getText() === v.getText(),
      );
      if (at < 0) continue;
      const [b0, b1, b2] = [st[at], st[at + 1], st[at + 2]] as [Node, Node, Node];
      const last = st[st.length - 1] as Node;
      // let t$ = i; t$++; const t = t$; … i = t;
      if (!Node.isVariableStatement(b0) || b0.getDeclarationKind() !== "let") continue;
      const [t0] = b0.getDeclarations();
      if (b0.getDeclarations().length !== 1 || t0 === undefined) continue;
      const tmp = t0.getNameNode();
      if (!Node.isIdentifier(tmp) || t0.getInitializer()?.getText() !== v.getText()) continue;
      if (!Node.isExpressionStatement(b1)) continue;
      const step = b1.getExpression();
      // `t$++`, `t$--`, or `t$ += k` (any compound assignment) with `k` reading no copy.
      let upd: string;
      if (Node.isPostfixUnaryExpression(step) || Node.isPrefixUnaryExpression(step)) {
        if (step.getOperand().getText() !== tmp.getText()) continue;
        const op = step.getOperatorToken();
        if (op !== ts.SyntaxKind.PlusPlusToken && op !== ts.SyntaxKind.MinusMinusToken) continue;
        upd = `${v.getText()}${op === ts.SyntaxKind.PlusPlusToken ? "++" : "--"}`;
      } else if (Node.isBinaryExpression(step)) {
        const k = step.getOperatorToken().getKind();
        if (
          k <= ts.SyntaxKind.EqualsToken ||
          k > ts.SyntaxKind.LastAssignment ||
          step.getLeft().getText() !== tmp.getText() ||
          step
            .getRight()
            .getDescendantsOfKind(ts.SyntaxKind.Identifier)
            .some((x) => x.getText() === tmp.getText()) ||
          !inert(step.getRight(), assignedNames(file))
        )
          continue;
        upd = `${v.getText()} ${step.getOperatorToken().getText()} ${step.getRight().getText()}`;
      } else continue;
      // `const t = t$;` after the step, or none: the rounds may have written `i = t$` already, where
      // nothing stood between the step and the write back (an outer loop whose inner loop was
      // written first, format 8).
      const [t1] = Node.isVariableStatement(b2) ? b2.getDeclarations() : [];
      const held =
        Node.isVariableStatement(b2) &&
        b2.getDeclarationKind() === "const" &&
        b2.getDeclarations().length === 1 &&
        t1 !== undefined &&
        Node.isIdentifier(t1.getNameNode()) &&
        t1.getInitializer()?.getText() === tmp.getText();
      const after = held && t1 !== undefined ? t1.getNameNode() : tmp;
      if (!Node.isExpressionStatement(last)) continue;
      const back = last.getExpression();
      if (
        !Node.isBinaryExpression(back) ||
        back.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
        back.getLeft().getText() !== v.getText() ||
        back.getRight().getText() !== after.getText()
      )
        continue;
      const fn = enclosingFunction(s0);
      const named = (n: string) => identifiersNamed(fn, n);
      if (held ? named(after.getText()).length !== 2 : false) continue;
      if (named(tmp.getText()).length !== 3) continue;
      // Nothing in the body continues this loop, and nothing else in it assigns `i`.
      const inner = [...st.slice(0, at), ...st.slice(at + (held ? 3 : 2), -1)];
      let ok = true;
      for (const n of inner)
        n.forEachDescendant((x, t) => {
          if (isFunctionNode(x)) return t.skip();
          if (
            Node.isForStatement(x) ||
            Node.isForOfStatement(x) ||
            Node.isForInStatement(x) ||
            Node.isWhileStatement(x) ||
            Node.isDoStatement(x)
          ) {
            // A `continue` inside another loop is that loop's, unless it is labelled.
            for (const c of x.getDescendantsOfKind(ts.SyntaxKind.ContinueStatement))
              if (c.getLabel() !== undefined) ok = false;
            return t.skip();
          }
          if (Node.isContinueStatement(x) || Node.isLabeledStatement(x)) ok = false;
          if (Node.isBinaryExpression(x)) {
            const k = x.getOperatorToken().getKind();
            if (
              k >= ts.SyntaxKind.FirstAssignment &&
              k <= ts.SyntaxKind.LastAssignment &&
              x.getLeft().getText() === v.getText()
            )
              ok = false;
          }
          if (
            (Node.isPostfixUnaryExpression(x) || Node.isPrefixUnaryExpression(x)) &&
            x.getOperand().getText() === v.getText()
          )
            ok = false;
        });
      if (!ok) continue;
      const end = loop.getEnd();
      const readAfter = named(v.getText()).some((x) => x.getStart() >= end);
      const captured = loop
        .getDescendants()
        .some(
          (x) =>
            isFunctionNode(x) &&
            x
              .getDescendantsOfKind(ts.SyntaxKind.Identifier)
              .some((y) => y.getText() === v.getText()),
        );
      const cond = loop.getExpression();
      const c = Node.isParenthesizedExpression(cond)
        ? cond.getExpression().getText()
        : cond.getText();
      const indent = body.getText().match(/\n([ \t]*)\}$/)?.[1] ?? "";
      const lines = inner.map((n) => n.getText());
      const block = `{\n${lines.map((l) => `${indent}  ${l}`).join("\n")}\n${indent}}`;
      const head =
        readAfter || captured
          ? `${s0.getText()}\n${indent}for (; ${c}; ${upd}) `
          : `for (let ${v.getText()} = ${init.getText()}; ${c}; ${upd}) `;
      // Kept only where the function lifts the same (#2348): the rule above is not all of it.
      const edit = { pos: s0.getStart(), end, text: `${head}${block}` };
      if (!keepsGraph(s0, code, edit)) continue;
      edits.push(edit);
      i += 1;
    }
  // The outermost of overlapping loops goes first; the others wait for the next pass.
  const kept: TextEdit[] = [];
  for (const e of edits.sort((a, c) => a.pos - c.pos || c.end - a.end))
    if (kept.every((k) => e.pos >= k.end || e.end <= k.pos)) kept.push(e);
  let text = code;
  for (const e of kept.sort((a, c) => c.pos - a.pos))
    text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  return text;
}

/**
 * A name that only holds another (#2348): `let $v6 = items;` where nothing assigns either is
 * `items` wherever `$v6` is read. A binding is no operation, so the text lifts to the same graph.
 * Not where another binding of the held name stands in the function, or a read is a shorthand
 * property, or the binding is typed.
 */
function aliases(file: SourceFile, copies: boolean): TextEdit[] {
  const assigned = assignedNames(file);
  const edits: TextEdit[] = [];
  const text = file.getFullText();
  const used = new Set<string>();
  for (const st of file.getDescendantsOfKind(ts.SyntaxKind.VariableStatement)) {
    const decls = st.getDeclarations();
    if (decls.length !== 1) continue;
    const d = decls[0] as import("ts-morph").VariableDeclaration;
    const name = d.getNameNode();
    const init = d.getInitializer();
    if (!Node.isIdentifier(name) || !EMITTER_NAME.test(name.getText())) continue;
    if (init === undefined || !Node.isIdentifier(init) || d.getTypeNode() !== undefined) continue;
    const x = name.getText();
    const y = init.getText();
    if (y === "undefined" || assigned.has(x) || used.has(x) || used.has(y)) continue;
    const parent = st.getParent();
    if (
      !(
        Node.isBlock(parent) ||
        Node.isSourceFile(parent) ||
        Node.isCaseClause(parent) ||
        Node.isDefaultClause(parent)
      )
    )
      continue;
    const fn = enclosingFunction(st);
    const reads = identifiersNamed(fn, x).filter((i) => i !== name);
    if (reads.some((r) => Node.isShorthandPropertyAssignment(r.getParent()))) continue;
    // Reads outside the statement's block would be of another binding.
    if (reads.some((r) => r.getStart() < st.getEnd() || r.getEnd() > parent.getEnd())) continue;
    const declares = (n: string) => declarationsNamed(fn, n).length > 0;
    // Within the function, the held name is not bound again (nor the alias's twice).
    const own = new Set(init.getSymbol()?.getDeclarations() ?? []);
    if (declarationsNamed(fn, y).some((z) => !own.has(z))) continue;
    if (identifiersNamed(fn, x).length === 0 || !declares(x)) continue;
    if (declarationsNamed(fn, x).filter((z) => Node.isVariableDeclaration(z)).length !== 1)
      continue;
    // A held name assigned is held only where it is given its last value before the alias, in
    // this function, and the alias is read here, not in a function made here that could read the
    // name after (`const $v15 = $v15$;` after `$v15$++;`).
    if (assigned.has(y) && !(copies && lastWrittenBefore(fn, y, st, reads))) continue;
    used.add(x);
    used.add(y);
    let pos = st.getStart();
    let end = st.getEnd();
    const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
    const lineEnd = text.indexOf("\n", end);
    if (
      text.slice(lineStart, pos).trim() === "" &&
      lineEnd >= 0 &&
      text.slice(end, lineEnd).trim() === ""
    ) {
      pos = lineStart;
      end = lineEnd + 1;
    }
    edits.push({ pos, end, text: "" });
    for (const r of reads) edits.push({ pos: r.getStart(), end: r.getEnd(), text: y });
  }
  return edits;
}

/**
 * Whether `y`, a `let` of `fn`'s own, is written only by plain writes in `fn` itself that all come
 * before `st`, and each of `reads` is in `fn` itself.
 */
function lastWrittenBefore(fn: Node, y: string, st: Node, reads: Node[]): boolean {
  const decls = declarationsNamed(fn, y);
  if (decls.length !== 1) return false;
  const decl = decls[0] as Node;
  if (!Node.isVariableDeclaration(decl) || enclosingFunction(decl) !== fn) return false;
  if (reads.some((r) => enclosingFunction(r) !== fn)) return false;
  for (const id of identifiersNamed(fn, y)) {
    if (id === decl.getNameNode()) continue;
    let e: Node = id;
    while (Node.isParenthesizedExpression(e.getParent())) e = e.getParent() as Node;
    const p = e.getParent();
    const write =
      (Node.isBinaryExpression(p) &&
        p.getLeft() === e &&
        p.getOperatorToken().getKind() >= ts.SyntaxKind.FirstAssignment &&
        p.getOperatorToken().getKind() <= ts.SyntaxKind.LastAssignment) ||
      ((Node.isPrefixUnaryExpression(p) || Node.isPostfixUnaryExpression(p)) &&
        (p.getOperatorToken() === ts.SyntaxKind.PlusPlusToken ||
          p.getOperatorToken() === ts.SyntaxKind.MinusMinusToken));
    if (write) {
      if (enclosingFunction(id) !== fn || id.getEnd() > st.getStart()) return false;
      // A try's value, `let t$; try { t$ = [1, v]; } catch { … } const t = t$;`, is the try as the
      // lifter reads it, the copy included.
      if (id.getFirstAncestor((a) => Node.isTryStatement(a) || a === fn) !== fn) return false;
      continue;
    }
    // Written as part of a pattern, or by a loop's head: not a plain write.
    if (
      Node.isArrayLiteralExpression(p) ||
      Node.isObjectLiteralExpression(p) ||
      Node.isShorthandPropertyAssignment(p) ||
      Node.isSpreadElement(p) ||
      Node.isSpreadAssignment(p) ||
      ((Node.isForInStatement(p) || Node.isForOfStatement(p)) && p.getInitializer() === e)
    )
      return false;
    if (Node.isPropertyAssignment(p) && p.getInitializer() === e) {
      // `{ k: y }` is a read unless the object is a pattern; take no chance.
      return false;
    }
  }
  return true;
}

/** The `const X = this` a name is, if it is one. */
function thisAlias(name: Node): Node | undefined {
  const decls = name.getSymbol()?.getDeclarations() ?? [];
  const [d, ...more] = decls;
  if (d === undefined || more.length > 0 || !Node.isVariableDeclaration(d)) return undefined;
  const list = d.getParent();
  if (!Node.isVariableDeclarationList(list) || list.getDeclarationKind() !== "const")
    return undefined;
  return d.getInitializer()?.getKind() === ts.SyntaxKind.ThisKeyword ? d : undefined;
}

/** The names a block's own statements declare, or undefined for one that declares a pattern. */
function ownNames(arm: Node[]): Set<string> | undefined {
  const own = new Set<string>();
  for (const st of arm)
    if (Node.isVariableStatement(st))
      for (const v of st.getDeclarations()) {
        if (!Node.isIdentifier(v.getNameNode())) return undefined;
        own.add(v.getName());
      }
    else if (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) {
      const n = st.getName();
      if (n === undefined) return undefined;
      own.add(n);
    }
  return own;
}

const isFunctionNode = (n: Node): boolean =>
  Node.isFunctionLikeDeclaration(n) || Node.isFunctionExpression(n);

/**
 * Whether `branch`, a function's last statement, is `if (c) {} else { … }` that can be written
 * `if (c) { return; } …`: an arm with nothing but its statements, no `return`
 * of a value in the function itself (its result is undefined either way), and no name of the
 * arm's that the function uses elsewhere.
 */
function voidEarlyReturn(branch: Node, fn: Node, text: string): boolean {
  if (!Node.isIfStatement(branch)) return false;
  const then = branch.getThenStatement();
  const other = branch.getElseStatement();
  if (!Node.isBlock(then) || then.getStatements().length > 0 || !Node.isBlock(other)) return false;
  if (text.slice(then.getStart() + 1, then.getEnd() - 1).trim() !== "") return false;
  const arm = other.getStatements();
  if (arm.length === 0) return false;
  const inside = text.slice(other.getStart() + 1, other.getEnd() - 1);
  if (
    inside.replace(/\s+/g, "") !==
    arm
      .map((st) => st.getText())
      .join("")
      .replace(/\s+/g, "")
  )
    return false;
  const returnsValue = fn
    .getDescendantsOfKind(ts.SyntaxKind.ReturnStatement)
    .some((r) => r.getExpression() !== undefined && r.getFirstAncestor(isFunctionNode) === fn);
  if (returnsValue) return false;
  const own = ownNames(arm);
  if (own === undefined) return false;
  return !fn
    .getDescendantsOfKind(ts.SyntaxKind.Identifier)
    .some(
      (i) =>
        own.has(i.getText()) && (i.getStart() < other.getStart() || i.getEnd() > other.getEnd()),
    );
}

/** Whether an identifier is a member's name or a property's key (`o.length`, `{ length: 1 }`), not a reference. */
function memberName(i: Node): boolean {
  const p = i.getParent();
  return (
    (Node.isPropertyAccessExpression(p) && p.getNameNode() === i) ||
    (Node.isPropertyAssignment(p) && p.getNameNode() === i)
  );
}

/**
 * A function's result chosen by an `if` with an empty arm, written as an early return (#2348,
 * steward 12-23 06:45). The emitter writes `if (c) return A; …; return B;` as a join:
 *
 *     let r = A;
 *     if (c) {
 *     } else {
 *       …
 *       r = B;
 *     }
 *     return r;
 *
 * Where that is the end of a function's body, nothing else reads or writes `r`, the `let` comes
 * right before the `if`, `A` evaluates nothing the condition could change or that could change
 * it (a literal, or a name nothing assigns), and the else arm declares no name the function uses
 * elsewhere, it is written `if (c) { return A; } … return B;`. The same statement, which lifts to
 * the same graph; the arm's lines move out one level. Repeated, so a join inside the arm is
 * written so too.
 */
function earlyReturns(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const assigned = assignedNames(file);
    const edits: TextEdit[] = [];
    file.forEachDescendant((body) => {
      const parent = body.getParent();
      if (
        !Node.isBlock(body) ||
        !(Node.isFunctionLikeDeclaration(parent) || Node.isFunctionExpression(parent))
      )
        return;
      const fn = body.getParentOrThrow();
      const list = body.getStatements();
      const indentOf = (st: Node): string => " ".repeat(st.getStart() - st.getStartLinePos());
      const movedOut = (arm: Node[], indent: string): string =>
        arm
          .map((st) => {
            const ls = st.getText().split("\n");
            return [ls[0], ...ls.slice(1).map((l) => (l.startsWith("  ") ? l.slice(2) : l))].join(
              "\n",
            );
          })
          .map((t) => `${indent}${t}\n`)
          .join("");
      // A function that ends `if (c) {} else { … }` and returns nothing: `if (c) { return; } …`.
      const end = list[list.length - 1];
      if (end !== undefined && Node.isIfStatement(end) && voidEarlyReturn(end, fn, text)) {
        const other = end.getElseStatement();
        if (!Node.isBlock(other)) return;
        const indent = indentOf(end);
        edits.push({
          pos: end.getStart(),
          end: end.getEnd(),
          text: `if (${end.getExpression().getText()}) {\n${indent}  return;\n${indent}}\n${movedOut(other.getStatements(), indent).trimEnd()}`,
        });
        return;
      }
      const [decl, branch, ret] = list.slice(-3);
      if (decl === undefined || branch === undefined || ret === undefined) return;
      if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") return;
      const [d, ...more] = decl.getDeclarations();
      const init = d?.getInitializer();
      if (d === undefined || more.length > 0 || init === undefined) return;
      if (!Node.isIdentifier(d.getNameNode()) || d.getTypeNode() !== undefined) return;
      const name = d.getName();
      if (!Node.isReturnStatement(ret) || ret.getExpression()?.getText() !== name) return;
      if (!Node.isIfStatement(branch)) return;
      const then = branch.getThenStatement();
      const other = branch.getElseStatement();
      if (!Node.isBlock(then) || !Node.isBlock(other)) return;
      // The then arm is empty, or ends in a throw (#2348: `if (n < 0) { throw … } else { … }`):
      // no path through it reaches the return, so it stays as it is and the else arm moves out.
      const thrown = then.getStatements();
      const throws = thrown.length > 0;
      if (throws && !Node.isThrowStatement(thrown[thrown.length - 1])) return;
      // Nothing but whitespace in the empty arm: no comment to lose.
      if (!throws && text.slice(then.getStart() + 1, then.getEnd() - 1).trim() !== "") return;
      const arm = other.getStatements();
      const last = arm[arm.length - 1];
      if (last === undefined || !Node.isExpressionStatement(last)) return;
      const set = last.getExpression();
      if (
        !Node.isBinaryExpression(set) ||
        set.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
        set.getLeft().getText() !== name
      )
        return;
      const cond = branch.getExpression();
      if (!inert(init, assigned) && !constant(init)) return;
      // `r` is read and written nowhere else in the function.
      const uses = identifiersNamed(fn, name);
      if (uses.length !== 3) return;
      // The arm's own names are no other name of the function.
      const own = ownNames(arm);
      if (own === undefined) return;
      const outside = fn
        .getDescendantsOfKind(ts.SyntaxKind.Identifier)
        .filter(
          (i) =>
            own.has(i.getText()) &&
            !memberName(i) &&
            (i.getStart() < other.getStart() || i.getEnd() > other.getEnd()),
        );
      if (outside.length > 0) return;
      const inside = text.slice(other.getStart() + 1, other.getEnd() - 1);
      // The arm holds its statements and nothing else: no comment to lose.
      const stripped = arm.map((st) => st.getText()).join("");
      if (inside.replace(/\s+/g, "") !== stripped.replace(/\s+/g, "")) return;
      const indent = indentOf(decl);
      const moved = movedOut(arm.slice(0, -1), indent);
      edits.push({
        pos: decl.getStart(),
        end: ret.getEnd(),
        text: throws
          ? `if (${cond.getText()}) ${then.getText()}\n${moved}${indent}return ${set.getRight().getText()};`
          : `if (${cond.getText()}) {\n${indent}  return ${init.getText()};\n${indent}}\n${moved}${indent}return ${set.getRight().getText()};`,
      });
    });
    if (edits.length === 0) break;
    // One write per function body a round: the outermost first, inner ones the next round.
    const kept: TextEdit[] = [];
    for (const e of edits.sort((a, b) => a.pos - b.pos))
      if (!kept.some((k) => e.pos < k.end && k.pos < e.end)) kept.push(e);
    for (const e of kept.sort((a, b) => b.pos - a.pos))
      text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  }
  return text;
}

/**
 * A function's text, lifted, as one atom: a declaration as it is, an arrow or function expression
 * or a method as the value of a statement. Undefined for another kind of function, or a file.
 */
function functionAtom(fn: Node, text: string): string | undefined {
  if (Node.isFunctionDeclaration(fn)) return text.replace(/^export\s+(default\s+)?/, "");
  if (Node.isArrowFunction(fn) || Node.isFunctionExpression(fn))
    return `const __yakccFn = ${text};\nvoid 0;`;
  if (Node.isMethodDeclaration(fn)) return `const __yakccFn = { ${text} };\nvoid 0;`;
  // A constructor in a class of its own with the same base, both sides alike: its `super(..)` and
  // `this` mean what they meant (#2348: route-pattern's error class, whose reads before `super`
  // were never written in, as no edit in a constructor could be checked).
  if (Node.isConstructorDeclaration(fn)) {
    const cls = fn.getParent();
    const base =
      Node.isClassDeclaration(cls) || Node.isClassExpression(cls)
        ? cls.getExtends()?.getExpression().getText()
        : undefined;
    return `const __yakccFn = class${base === undefined ? "" : ` extends (${base})`} { ${text} };\nvoid 0;`;
  }
  return undefined;
}

/**
 * Whether edits inside a function keep the function's graph (the file's, for a statement of the
 * file's own): lifted before and after, the same identity. False where either does not lift.
 */
function keepsGraph(at: Node, code: string, edit: TextEdit | readonly TextEdit[]): boolean {
  const all: readonly TextEdit[] = "pos" in edit ? [edit] : edit;
  const fn = enclosingFunction(at);
  if (Node.isSourceFile(fn)) {
    if (!spent(2 * code.length)) return false;
    try {
      return (
        graphIdentity(liftAtom(flatAtom(code))) ===
        graphIdentity(liftAtom(flatAtom(edited(code, 0, all))))
      );
    } catch {
      return false;
    }
  }
  if (!all.every((e) => fn.getStart() <= e.pos && e.end <= fn.getEnd())) return false;
  const was = code.slice(fn.getStart(), fn.getEnd());
  return sameGraph(fn, was, edited(was, fn.getStart(), all));
}

/** Whether two texts of one function lift to the same graph (false where either does not lift). */
function sameGraph(fn: Node, before: string, after: string): boolean {
  const a = functionAtom(fn, before);
  const b = functionAtom(fn, after);
  if (a === undefined || b === undefined || !spent(a.length + b.length)) return false;
  try {
    return graphIdentity(liftAtom(a)) === graphIdentity(liftAtom(b));
  } catch {
    return false;
  }
}

/**
 * A function's text as one atom to lift. A name it reads that is bound outside it and that the file
 * assigns is a binding the lifter reads as a cell where it is assigned after the function is made,
 * ordered against what may assign it (a call); alone, the name would be free, read as a constant.
 * So each such name is bound before the function and assigned after it, the order at least as
 * strict as where the function stands.
 */
function functionAtomIn(fn: Node, text: string, cells: readonly string[]): string | undefined {
  const atom = functionAtom(fn, text);
  if (atom === undefined || cells.length === 0) return atom;
  return `let ${cells.join(", ")};\n${atom.replace(/\nvoid 0;$/, "")}\n${cells.map((c) => `${c} = 0;`).join("\n")}\nvoid 0;`;
}

/** The names `fn` reads that are bound outside it and that the file assigns. */
function outerCells(fn: Node, assigned: ReadonlySet<string>): string[] {
  const file = fn.getSourceFile();
  const out: string[] = [];
  for (const [name] of identifiersOf(fn).byName) {
    if (!assigned.has(name)) continue;
    const outside = declarationsNamed(file, name).some(
      (z) => !(fn.getStart() <= z.getStart() && z.getEnd() <= fn.getEnd()),
    );
    if (outside) out.push(name);
  }
  return out.sort();
}

/** A rewrite the lift decides: its key, by which one refused is not tried again, and its edits. */
interface Checked {
  readonly key: string;
  readonly edits: readonly TextEdit[];
}

/** What a pass undoes on a lifted graph before it is compared, and how many it undid. */
type Undo = (g: DucGraph) => { graph: DucGraph; undone: number };

/** No rewrite to undo: the text must lift to the graph itself. */
const ITSELF: Undo = (g) => ({ graph: g, undone: 0 });

/** A text lifted, with the pass's rewrites undone: the graph's identity and how many were undone. */
function liftedAs(
  atom: string,
  undo: Undo,
  tag: string = undo === ITSELF ? "itself" : undo.name,
  // A check of the text written (liftBack) is not a rewrite's decision: not counted (LIFT_BUDGET).
  charged = true,
): { id: string; undone: number } | undefined {
  if (charged && !spent(atom.length)) return undefined;
  const file = liftCacheFile(atom, tag);
  if (file !== undefined) {
    try {
      const got = JSON.parse(readFileSync(file, "utf8")) as { id: string; undone: number } | null;
      return got ?? undefined;
    } catch {
      // Not decided before: lifted below.
    }
  }
  let out: { id: string; undone: number } | undefined;
  try {
    const u = undo(liftAtom(atom));
    out = { id: graphIdentity(u.graph), undone: u.undone };
  } catch {
    out = undefined;
  }
  if (file !== undefined) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(out ?? null));
    renameSync(tmp, file);
  }
  return out;
}

/**
 * Where `YAKCC_READABLE_CACHE` names a directory, each text the readable passes lift is decided once:
 * its graph's identity and undone count, by the text, the undo and this build of the package (a
 * hash of its files), so a build that lifts differently reads none of another's. The roots of one
 * package emit the same functions again and again; their checks are read back, and the text written
 * is the same either way.
 */
const READABLE_CACHE = process.env.YAKCC_READABLE_CACHE;
let buildId: string | undefined;
function liftCacheFile(atom: string, tag: string): string | undefined {
  if (READABLE_CACHE === undefined || READABLE_CACHE === "") return undefined;
  if (buildId === undefined) {
    const dir = dirname(fileURLToPath(import.meta.url));
    const h = createHash("sha256");
    for (const f of readdirSync(dir)
      .filter((f) => f.endsWith(".js"))
      .sort())
      h.update(f)
        .update("\0")
        .update(readFileSync(join(dir, f)));
    buildId = h.digest("hex");
  }
  const key = createHash("sha256")
    .update(buildId)
    .update("\0")
    .update(tag)
    .update("\0")
    .update(atom)
    .digest("hex");
  return join(READABLE_CACHE, key.slice(0, 2), `${key}.json`);
}

/** The emitted text as one atom, its exports written as declarations. */
const flatAtom = (text: string): string =>
  `${text.replace(/^export \{[^}]*\};?$/gm, "").replace(/^export (default )?/gm, "")}\nvoid 0;`;

/** `text` with edits made, its positions starting at `offset` in the edits' text. */
function edited(text: string, offset: number, edits: readonly TextEdit[]): string {
  let t = text;
  for (const e of [...edits].sort((a, b) => b.pos - a.pos))
    t = t.slice(0, e.pos - offset) + e.text + t.slice(e.end - offset);
  return t;
}

/**
 * The edits of the rewrites the lift keeps (#2348). Each function is lifted with its rewrites, each
 * of which undoes `per` times under `undo` (a move none, a written negation once); they are kept
 * where, undone, the graph is the function's and `per` were undone for each. Where a function
 * stands also says what it reads (a function the file declares, a binding it assigns), so the
 * rewrites the functions keep are kept only where the whole text lifts the same way too. A set that
 * does not is tried in halves, down to one rewrite, which is then refused.
 */
function keptByLift(
  text: string,
  file: SourceFile,
  byFn: ReadonlyMap<Node, readonly Checked[]>,
  refused: Set<string>,
  undo: Undo,
  per: number,
): TextEdit[] {
  // Names bound as liftBack binds them: a binding only the file's start gives values is read as a
  // constant, not a cell, so the lift does not order its reads (`byteToHex[arr[i]]`, uuid's).
  const assigned = assignedNames(file);
  for (const name of initializedAtStart(file)) assigned.delete(name);
  const decide = (
    items: readonly Checked[],
    lifts: (cs: readonly Checked[]) => { id: string; undone: number } | undefined,
  ): Checked[] => {
    const was = lifts([]);
    if (was === undefined) return [];
    const kept: Checked[] = [];
    const tryItems = (cs: readonly Checked[]): void => {
      if (cs.length === 0) return;
      const all = [...kept, ...cs];
      const now = lifts(all);
      if (now !== undefined && now.id === was.id && now.undone === was.undone + per * all.length) {
        kept.push(...cs);
        return;
      }
      if (cs.length === 1) {
        refused.add((cs[0] as Checked).key);
        return;
      }
      const half = Math.ceil(cs.length / 2);
      tryItems(cs.slice(0, half));
      tryItems(cs.slice(half));
    };
    tryItems(items);
    return kept;
  };
  const passed: Checked[] = [];
  const own = new Set<Checked>();
  for (const [fn, items] of byFn) {
    // A statement of the file's own: the whole file is its lift.
    if (fn === file) {
      passed.push(...items);
      for (const c of items) own.add(c);
      continue;
    }
    const cells = outerCells(fn, assigned);
    const start = fn.getStart();
    const before = text.slice(start, fn.getEnd());
    passed.push(
      ...decide(items, (cs) => {
        const atom = functionAtomIn(
          fn,
          edited(
            before,
            start,
            cs.flatMap((c) => c.edits),
          ),
          cells,
        );
        return atom === undefined ? undefined : liftedAs(atom, undo);
      }),
    );
  }
  // The whole text lifted as written; then, for what that refuses, with the bindings only the file's
  // start assigns read as liftBack reads them: the lifter orders a read of a binding the text
  // assigns against the function's other reads, which liftBack's check does not for one only the
  // file's start assigns. Only a function's own rewrites are tried so: a module statement's
  // rewrite changes the binding itself (`const X = f` for `let X; { X = ({ X: f })["X"]; }`, or a
  // `const` the lift reads apart from the cell a function reads), which the freed text hides.
  const whole = (cs: readonly Checked[]) =>
    liftedAs(
      flatAtom(
        edited(
          text,
          0,
          cs.flatMap((c) => c.edits),
        ),
      ),
      undo,
    );
  const kept = decide(passed, whole);
  const constants = new Set(initializedAtStart(file));
  if (constants.size === 0 || kept.length === passed.length) return kept.flatMap((c) => c.edits);
  const rest = passed.filter((c) => !kept.includes(c) && !own.has(c));
  for (const c of rest) refused.delete(c.key);
  const freed = decide(rest, (cs) =>
    liftedAs(
      flatAtom(
        withConstantsFree(
          edited(
            text,
            0,
            [...kept, ...cs].flatMap((c) => c.edits),
          ),
          constants,
        ),
      ),
      undo,
    ),
  );
  return [...kept, ...freed].flatMap((c) => c.edits);
}

/**
 * The text with each named binding left free: its declaration and the statements that give it a
 * value (as initializedAtStart finds them: the file's own, run once) write only the values they
 * evaluate (`void (v);`), so a function reads the name as it reads a global. Only what the lift of
 * the whole text is compared with: the text written is not this one.
 */
function withConstantsFree(text: string, names: ReadonlySet<string>): string {
  if (names.size === 0) return text;
  const sf = ts.createSourceFile("t.ts", text, ts.ScriptTarget.Latest, true);
  const edits: TextEdit[] = [];
  const statement = (st: ts.Statement): void => {
    if (ts.isVariableStatement(st)) {
      const ds = st.declarationList.declarations;
      if (!ds.every((d) => ts.isIdentifier(d.name) && names.has(d.name.text))) return;
      const values = ds.flatMap((d) => (d.initializer === undefined ? [] : [d.initializer]));
      edits.push({
        pos: st.getStart(sf),
        end: st.getEnd(),
        text: values.map((v) => `void (${v.getText(sf)});`).join(" "),
      });
    } else if (
      ts.isExpressionStatement(st) &&
      ts.isBinaryExpression(st.expression) &&
      st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(st.expression.left) &&
      names.has(st.expression.left.text)
    ) {
      edits.push({
        pos: st.getStart(sf),
        end: st.getEnd(),
        text: `void (${st.expression.right.getText(sf)});`,
      });
    } else if (ts.isBlock(st)) for (const inner of st.statements) statement(inner);
  };
  for (const st of sf.statements) statement(st);
  return edited(text, 0, edits);
}

/**
 * A value read once written where it is read, past the statements between (#2348). Whether the
 * lifter orders the value's operations against theirs depends on what it knows of the values
 * (arithmetic on a parameter typed a primitive is ordered against nothing; a member read is ordered
 * against a call), so no rule on the text alone is exact: the moves are kept where the lift keeps
 * the graph (`keptByLift`). Only a value read in its own block, by a statement that evaluates the
 * read once (not in a loop, a function or an arm), and whose value holds no function, is tried;
 * or read on the side of a short circuit (`&&`, `||`, `??`, `?:`) that may not be taken, where
 * evaluating the value can do nothing but give it (effectFree).
 */
function liftedMoves(project: Project, code: string): string {
  let text = code;
  const refused = new Set<string>();
  const retried = new Set<string>();
  for (let round = 0; round < MAX_MOVE_ROUNDS; round++) {
    let displaced = false;
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<
      Node,
      { st: Node; use: Node; at: Node; displacer: boolean; item: Checked }[]
    >();
    for (const st of file.getDescendantsOfKind(ts.SyntaxKind.VariableStatement)) {
      if (st.getDeclarationKind() !== "const") continue;
      const decls = st.getDeclarations();
      if (decls.length !== 1) continue;
      const d = decls[0] as import("ts-morph").VariableDeclaration;
      const name = d.getNameNode();
      const init = d.getInitializer();
      if (!Node.isIdentifier(name) || !EMITTER_NAME.test(name.getText())) continue;
      // A value of literals alone moves too: where the lifter folds it (`false && x`), the lift
      // check refuses the move.
      if (init === undefined || d.getTypeNode() !== undefined) continue;
      if (isFunctionValue(init) || init.getFirstDescendant((n) => isFunctionNode(n)) !== undefined)
        continue;
      if (
        Node.isCallExpression(init) &&
        init.getExpression().getKind() === ts.SyntaxKind.SuperKeyword
      )
        continue;
      const parent = st.getParent();
      if (!Node.isBlock(parent)) continue;
      const fn = enclosingFunction(st);
      if (functionAtom(fn, "") === undefined) continue;
      const ids = identifiersNamed(parent, name.getText());
      if (ids.length !== 2 || ids[0] !== name) continue;
      const use = ids[1] as Node;
      const list = parent.getStatements();
      const at = list.find((x) => x.getStart() <= use.getStart() && use.getEnd() <= x.getEnd());
      if (at === undefined || at === st || at.getStart() < st.getEnd()) continue;
      // A value only a short circuit's taken side reads moves there too where it can do nothing
      // but give its value (the lift then reads a value the test narrows where the source wrote
      // it: `ch !== undefined && ch >= "0"`, #2348 B29's `isDigit`).
      // So does a fresh empty array or object (`state.out.get(k) ?? []`, @orcish/dag, #1667): made
      // at most once where it was made once, it is new each time it is made, and its one reader
      // is the only one to see it.
      if (
        !evaluatedOnce(use, at) &&
        !(evaluatedOnce(use, at, true) && (effectFree(init) || freshEmpty(init)))
      )
        continue;
      const rep = replacement(use, init);
      const key = `${name.getText()}\u0000${init.getText()}`;
      if (rep === undefined || refused.has(key)) continue;
      // Moves that do not touch each other's text. Where a value is read in another's statement,
      // the reader moves first and the value in a later round: the reader keeps its place among
      // the calls only by moving with the values beside it (parse-ms's `parseNumber`, whose
      // `Math.trunc(totalNanoseconds / 1000)` is the last of an object's seven calls, #2348).
      const moves = byFn.get(fn) ?? [];
      const inside = (n: Node, m: { st: Node }) =>
        m.st.getStart() <= n.getStart() && n.getEnd() <= m.st.getEnd();
      if (moves.some((m) => inside(use, m))) continue;
      let displacer = false;
      for (let k = moves.length - 1; k >= 0; k--)
        if (inside((moves[k] as { use: Node }).use, { st })) {
          moves.splice(k, 1);
          displacer = true;
        }
      displaced ||= displacer;
      const edits = [removal(text, st), { pos: use.getStart(), end: use.getEnd(), text: rep }];
      moves.push({ st, use, at, displacer, item: { key, edits } });
      byFn.set(fn, moves);
    }
    const kept = keptByLift(
      text,
      file,
      new Map([...byFn].map(([fn, ms]) => [fn, ms.map((m) => m.item)])),
      refused,
      ITSELF,
      0,
    );
    // A value its refused reader displaced is tried in the next round, the reader left refused.
    if (kept.length === 0) {
      if (displaced) continue;
      break;
    }
    // A value refused beside one its reader's statement took is tried again: it may move once
    // that one has (parse-ms's `days` to `milliseconds`, refused beside `microseconds`). A reader
    // that displaced its values and was refused is tried once more, as it was before its values
    // moved or were refused (pure-xxhash's `lane4High`).
    const took = new Set(kept);
    for (const ms of byFn.values()) {
      const ats = new Set(ms.filter((m) => took.has(m.item.edits[0] as TextEdit)).map((m) => m.at));
      for (const m of ms) {
        if (ats.has(m.at)) refused.delete(m.item.key);
        else if (m.displacer && !retried.has(m.item.key)) {
          retried.add(m.item.key);
          refused.delete(m.item.key);
        }
      }
    }
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * A `switch` whose cases each return and that has no `default` (@nodii/retry's `applyJitter`,
 * `switch (strategy) { case "none": return d; … }` over a union it covers), which the lift writes
 * as a run of tests on the name, the last a join of `undefined` for the value none of them takes:
 *
 *     if (x === L1) { …; return A; }
 *     …
 *     let r = undefined;
 *     if (x === Ln) { …; r = B; }
 *     return r;
 *
 * written again as the `switch`, its last case `{ …; return B; }` and nothing after it, as the
 * source wrote it (#2348). The checker then knows a `switch` over all of a union's members leaves
 * no way out without a return, which it does not know of the run of `if`s, whose join it types
 * `B | undefined`. Where the run ends the function's body, has two or more tests, each `x === L`
 * on the same name with a different literal, each arm before the last ends in a return, nothing
 * else reads or writes `r`, and the function lifts to the same graph (keptByLift).
 */
function exhaustiveSwitches(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  const tested = (st: Node): { name: string; literal: string; arm: Node[] } | undefined => {
    if (!Node.isIfStatement(st) || st.getElseStatement() !== undefined) return undefined;
    const c = st.getExpression();
    const then = st.getThenStatement();
    if (!Node.isBlock(then) || !Node.isBinaryExpression(c)) return undefined;
    if (c.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsEqualsEqualsToken) return undefined;
    const l = c.getLeft();
    const r = c.getRight();
    if (!Node.isIdentifier(l) || !(Node.isStringLiteral(r) || Node.isNumericLiteral(r)))
      return undefined;
    return { name: l.getText(), literal: r.getText(), arm: then.getStatements() };
  };
  for (const body of file.getDescendantsOfKind(ts.SyntaxKind.Block)) {
    const fn = body.getParent();
    if (
      fn === undefined ||
      !(
        Node.isFunctionDeclaration(fn) ||
        Node.isFunctionExpression(fn) ||
        Node.isArrowFunction(fn) ||
        Node.isMethodDeclaration(fn)
      )
    )
      continue;
    if (functionAtom(fn, "") === undefined) continue;
    const list = body.getStatements();
    const [decl, last, ret] = list.slice(-3);
    if (decl === undefined || last === undefined || ret === undefined) continue;
    if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") continue;
    const [d, ...more] = decl.getDeclarations();
    if (d === undefined || more.length > 0 || !Node.isIdentifier(d.getNameNode())) continue;
    if (d.getInitializer()?.getText() !== "undefined" || d.getTypeNode() !== undefined) continue;
    const r = d.getName();
    if (!Node.isReturnStatement(ret) || ret.getExpression()?.getText() !== r) continue;
    const tail = tested(last);
    if (tail === undefined) continue;
    const set = tail.arm[tail.arm.length - 1];
    if (set === undefined || !Node.isExpressionStatement(set)) continue;
    const e = set.getExpression();
    if (
      !Node.isBinaryExpression(e) ||
      e.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
      e.getLeft().getText() !== r
    )
      continue;
    if (identifiersNamed(fn, r).length !== 3) continue;
    // The run before it: tests on the same name, each arm ending in a return.
    const run: { literal: string; arm: Node[] }[] = [];
    for (let k = list.length - 4; k >= 0; k--) {
      const t = tested(list[k] as Node);
      if (t === undefined || t.name !== tail.name) break;
      const end = t.arm[t.arm.length - 1];
      if (end === undefined || !Node.isReturnStatement(end)) break;
      run.unshift(t);
    }
    if (run.length === 0) continue;
    const literals = [...run.map((t) => t.literal), tail.literal];
    if (new Set(literals).size !== literals.length) continue;
    const first = list[list.length - 3 - run.length] as Node;
    const indent = " ".repeat(first.getStart() - first.getStartLinePos());
    const lines = (arm: Node[], at: string): string =>
      arm
        .map((st) => {
          const ls = st.getText().split("\n");
          const base = " ".repeat(st.getStart() - st.getStartLinePos());
          return ls
            .map((l, n) =>
              n === 0
                ? `${at}${l}`
                : `${at}${l.startsWith(base) ? l.slice(base.length) : l.trimStart()}`,
            )
            .join("\n");
        })
        .join("\n");
    const caseOf = (literal: string, arm: Node[]): string =>
      arm.length === 1
        ? `${indent}  case ${literal}:\n${lines(arm, `${indent}    `)}`
        : `${indent}  case ${literal}: {\n${lines(arm, `${indent}    `)}\n${indent}  }`;
    const lastArm = [
      ...tail.arm.slice(0, -1),
      {
        getText: () => `return ${e.getRight().getText()};`,
        getStart: () => 0,
        getStartLinePos: () => 0,
      },
    ] as unknown as Node[];
    const text = `switch (${tail.name}) {\n${[...run.map((t) => caseOf(t.literal, t.arm)), caseOf(tail.literal, lastArm)].join("\n")}\n${indent}}`;
    const item: Checked = {
      key: String(first.getStart()),
      edits: [{ pos: first.getStart(), end: ret.getEnd(), text }],
    };
    byFn.set(fn, [...(byFn.get(fn) ?? []), item]);
  }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * A name assigned its own value, `x = x;` (#2348, the steward's 18:40 on #1667): the statement a
 * join leaves when the rounds have written its value and the name's as one. It does nothing, but
 * the checker reads it as a new value of `x`'s declared type, so what an `if` had narrowed
 * (`state.msecs` given a number when it was `undefined`, uuid's `updateV7State`) is widened
 * again and `tsc --strict` refuses the read after it. The statement goes, where the lift keeps the
 * function's graph.
 */
function selfAssignments(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const s of file.getDescendantsOfKind(ts.SyntaxKind.ExpressionStatement)) {
    const e = s.getExpression();
    if (!Node.isBinaryExpression(e) || e.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken)
      continue;
    const left = e.getLeft();
    const right = e.getRight();
    if (!Node.isIdentifier(left) || !Node.isIdentifier(right) || left.getText() !== right.getText())
      continue;
    const fn = enclosingFunction(s);
    if (functionAtom(fn, "") === undefined) continue;
    // The line goes with it, where the statement is alone on it.
    const nl = code.lastIndexOf("\n", s.getStart() - 1);
    const pos = nl >= 0 && code.slice(nl, s.getStart()).trim() === "" ? nl : s.getStart();
    const item: Checked = {
      key: String(s.getStart()),
      edits: [{ pos, end: s.getEnd(), text: "" }],
    };
    byFn.set(fn, [...(byFn.get(fn) ?? []), item]);
  }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/** selfAssignments after namesReassigned, on its own allowance (SELF_LIFTS). */
function lastSelfAssignments(project: Project, code: string): string {
  const was = own;
  own = selfLeft;
  try {
    return selfAssignments(project, code);
  } finally {
    own = was;
  }
}

/**
 * Joins whose first value is a literal, written as the branches the source had (#2348, the
 * steward's 01:40 on 12-29, item 1; bytes' `format`, whose unit choice came out a five-deep ladder
 * of `let $a = "PB"; if (!(mag >= map.pb)) { let $b = "TB"; … $a = $b; }`). Two rewrites, which
 * the rounds repeat, each kept where the lift keeps the function's graph (keptByLift):
 * - `let $a = L; if (c) {} else { …; $a = E; }`, where `L` is a literal and the arm reads and
 *   writes `$a` only in its last statement, is `let $a; if (c) { $a = L; } else { …; $a = E; }`:
 *   the join of `L` and `E` on `c` either way (a literal is no operation and is made nowhere).
 *   It runs before the negated branches (Rewrite N), which would write the empty arm away.
 * - `let $b; if (…) { … } …; $a = $b;` (joinCopies, after the passes that read an arm's last
 *   `$a = …;`: early returns, returned joins, switches), where the `if` refers to `$b` only by statements `$b = …;`
 *   of this function and not to `$a` at all, and nothing else refers to `$b`, writes `$a` in the
 *   `if` instead: a copy of a join is no operation. The arms then hold one `if`, written `else if`
 *   (elseIfChains); the join the source named takes its name back (updatesOnName).
 */
/** The second of literalJoins' rewrites, after the passes that read a join's last copy. */
function joinCopies(project: Project, code: string): string {
  return literalJoins(project, code, true);
}

function literalJoins(project: Project, code: string, copies = false): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const byFn = new Map<Node, Checked[]>();
    const taken: [number, number][] = [];
    const free = (a: number, b: number) => !taken.some(([x, y]) => a < y && x < b);
    const add = (fn: Node, from: Node, to: Node, edits: TextEdit[]) => {
      taken.push([from.getStart(), to.getEnd()]);
      byFn.set(fn, [...(byFn.get(fn) ?? []), { key: String(from.getStart()), edits }]);
    };
    // `name = …;` as a statement of its own.
    const assignmentTo = (st: Node | undefined, name: string): Node | undefined => {
      if (st === undefined || !Node.isExpressionStatement(st)) return undefined;
      const e = st.getExpression();
      return Node.isBinaryExpression(e) &&
        e.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
        Node.isIdentifier(e.getLeft()) &&
        e.getLeft().getText() === name
        ? e
        : undefined;
    };
    for (const list of statementLists(file))
      for (let k = 0; k + 1 < list.length; k++) {
        const decl = list[k] as Node;
        const ifs = list[k + 1] as Node;
        if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") continue;
        if (!Node.isIfStatement(ifs)) continue;
        const ds = decl.getDeclarations();
        const d = ds[0];
        if (ds.length !== 1 || d === undefined || d.getTypeNode() !== undefined) continue;
        const name = d.getName();
        if (!name.startsWith("$")) continue;
        const fn = enclosingFunction(decl);
        if (fn === file || functionAtom(fn, "") === undefined) continue;
        const init = d.getInitializer();
        const then = ifs.getThenStatement();
        const els = ifs.getElseStatement();
        if (init !== undefined) {
          if (copies) continue;
          if (!Node.isLiteralExpression(init) && !Node.isNoSubstitutionTemplateLiteral(init))
            continue;
          if (!Node.isBlock(then) || then.getStatements().length > 0) continue;
          if (els === undefined || !Node.isBlock(els)) continue;
          const last = els.getStatements()[els.getStatements().length - 1];
          const write = assignmentTo(last, name);
          if (write === undefined) continue;
          const refs = identifiersNamed(ifs, name);
          if (refs.length !== 1 || refs[0] !== (write as Node & { getLeft(): Node }).getLeft())
            continue;
          if (!free(decl.getStart(), ifs.getEnd())) continue;
          const lineStart = text.lastIndexOf("\n", ifs.getStart() - 1) + 1;
          const indent = text.slice(lineStart, ifs.getStart());
          add(fn, decl, ifs, [
            { pos: d.getNameNode().getEnd(), end: init.getEnd(), text: "" },
            {
              pos: then.getStart(),
              end: then.getEnd(),
              text: `{\n${indent}  ${name} = ${init.getText()};\n${indent}}`,
            },
          ]);
          continue;
        }
        if (!copies) continue;
        const copySt = list[k + 2];
        if (copySt === undefined || !Node.isExpressionStatement(copySt)) continue;
        const ce = copySt.getExpression();
        if (
          !Node.isBinaryExpression(ce) ||
          ce.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
          !Node.isIdentifier(ce.getLeft()) ||
          ce.getRight().getText() !== name
        )
          continue;
        const target = ce.getLeft().getText();
        if (target === name || identifiersNamed(ifs, target).length > 0) continue;
        const inIf = identifiersNamed(ifs, name);
        if (identifiersNamed(fn, name).length !== inIf.length + 2) continue;
        if (
          !inIf.every((r) => {
            const b = r.getParent();
            return (
              b !== undefined &&
              enclosingFunction(r) === fn &&
              assignmentTo(b.getParent(), name) === b
            );
          })
        )
          continue;
        if (!free(decl.getStart(), copySt.getEnd())) continue;
        add(fn, decl, copySt, [
          removal(text, decl),
          removal(text, copySt),
          ...inIf.map((r) => ({ pos: r.getStart(), end: r.getEnd(), text: target })),
        ]);
      }
    if (byFn.size === 0) break;
    const kept = keptByLift(text, file, byFn, new Set(), ITSELF, 0);
    if (kept.length === 0) break;
    text = edited(text, 0, kept);
  }
  return text;
}

/**
 * Rewrite N (DEC-EMIT-NEGATED-BRANCH-001): a branch on `c` whose then-arm is empty, `if (c) {}
 * else { … }`, written as a branch on `!c` with the arms swapped, `if (!c) { … }`. `!` converts
 * `c` to a boolean as the branch does, once, and does nothing else, so it is exact whatever `c` is;
 * but the negation is an operation of its own, so the text lifts to another graph: a branch is
 * written so where its function and the whole text, lifted again with N undone
 * (`undoNegatedBranches`), give the graph, with one negation undone for each branch written.
 */
function negatedBranches(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const s of file.getDescendantsOfKind(ts.SyntaxKind.IfStatement)) {
    const then = s.getThenStatement();
    const other = s.getElseStatement();
    if (!Node.isBlock(then) || !Node.isBlock(other)) continue;
    if (code.slice(then.getStart() + 1, then.getEnd() - 1).trim() !== "") continue;
    const fn = enclosingFunction(s);
    if (functionAtom(fn, "") === undefined) continue;
    const c = s.getExpression();
    const bare =
      Node.isIdentifier(c) ||
      Node.isPropertyAccessExpression(c) ||
      Node.isElementAccessExpression(c) ||
      Node.isCallExpression(c) ||
      Node.isParenthesizedExpression(c) ||
      (Node.isPrefixUnaryExpression(c) && c.getOperatorToken() === ts.SyntaxKind.ExclamationToken);
    const negation = bare ? `!${c.getText()}` : `!(${c.getText()})`;
    const item: Checked = {
      key: String(s.getStart()),
      edits: [{ pos: s.getStart(), end: other.getStart(), text: `if (${negation}) ` }],
    };
    byFn.set(fn, [...(byFn.get(fn) ?? []), item]);
  }
  // Format 9 (#2896, R1): the canonical form holds the branch on `!c` with its arms swapped to the
  // branch on `c`, so the text is held to the graph itself.
  const kept = keptByLift(code, file, byFn, new Set(), ITSELF, 0);
  return edited(code, 0, kept);
}

/**
 * An array destructuring, `const [a, b] = E;`, which the lifter reads as the iteration protocol
 * (`const it = E[Symbol.iterator](); const next = it.next; …` for each element, then `it.return`
 * where the iterator is not done), written as itself (#2348). The span runs from the iterator's
 * `const` to the `if` that calls its `return`, in one block; the elements are, in order, what at
 * its top level is read after it, each in the place of the step (the `if` that calls `next`) that
 * assigns it, a step that assigns none a hole: a `const` that copies one of its `let`s, or the `let` itself
 * (bound by `let` where it is written after), then a rest element, the array made just before the
 * iterator that the protocol's loop pushes to. A `let` with no value, or a `const` of no call,
 * that only the span reads goes with it. The rewrite is kept where
 * the lift keeps the graph (`keptByLift`), so a span that is not exactly a destructuring (a hole, a
 * default, a rest, an element bound by `let`) stays as it is.
 */
/** Whether an identifier is written there: an assignment's target, or `++` or `--` on it. */
function written(n: Node): boolean {
  const p = n.getParent();
  if (Node.isBinaryExpression(p) && p.getLeft() === n) {
    const op = p.getOperatorToken().getKind();
    return op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
  }
  if (Node.isPrefixUnaryExpression(p) || Node.isPostfixUnaryExpression(p)) {
    const op = p.getOperatorToken();
    return op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken;
  }
  return false;
}

/**
 * A binding of the file written with its value (#2348): the lifter writes a statement that binds a
 * module's name as `let X; { const $v1 = E; X = $v1; }`, and a statement it reads as running
 * nothing (`void 0;`) where the module's text had one. `const X = E;` (`let` where something else
 * writes X) is written for the first, or else `let X; X = E;` (the lift reads a declaration's value
 * apart from a cell set after it), and the second is not written, each only where the whole file
 * lifts to the same graph.
 */
function moduleBindings(project: Project, code: string, split = false): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const assigned = assignedNames(file);
  const items: Checked[] = [];
  const statements = file.getStatements();
  const reads = (name: string): number =>
    file.getDescendantsOfKind(ts.SyntaxKind.Identifier).filter((x) => x.getText() === name).length;
  for (const [i, st] of statements.entries()) {
    if (
      Node.isExpressionStatement(st) &&
      Node.isVoidExpression(st.getExpression()) &&
      st.getExpression().getText() === "void 0"
    ) {
      items.push({
        key: `void:${st.getStart()}`,
        edits: [{ pos: st.getFullStart(), end: st.getEnd(), text: "" }],
      });
      continue;
    }
    const block = statements[i + 1];
    if (!Node.isVariableStatement(st) || block === undefined || !Node.isBlock(block)) continue;
    const [decl, ...more] = st.getDeclarations();
    if (
      decl === undefined ||
      more.length > 0 ||
      st.getDeclarationKind() !== "let" ||
      decl.getInitializer() !== undefined ||
      !Node.isIdentifier(decl.getNameNode())
    )
      continue;
    const name = decl.getName();
    const body = block.getStatements();
    const last = body[body.length - 1];
    if (last === undefined || !Node.isExpressionStatement(last)) continue;
    const set = last.getExpression();
    if (
      !Node.isBinaryExpression(set) ||
      set.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
      set.getLeft().getText() !== name
    )
      continue;
    // The value: the right side, or the one const of the block it names.
    let value = set.getRight();
    const consts = body.slice(0, -1);
    if (
      !consts.every(
        (c) =>
          Node.isVariableStatement(c) &&
          c.getDeclarationKind() === "const" &&
          c.getDeclarations().length === 1 &&
          Node.isIdentifier(c.getDeclarations()[0]?.getNameNode() as Node),
      )
    )
      continue;
    const declOf = (c: Node): VariableDeclaration =>
      (c as VariableStatement).getDeclarations()[0] as VariableDeclaration;
    let holder: Node | undefined;
    if (Node.isIdentifier(value)) {
      const held = value.getText();
      holder = consts.find((c) => declOf(c).getName() === held);
      const init = holder === undefined ? undefined : declOf(holder).getInitializer();
      if (holder !== undefined) {
        if (init === undefined || reads(held) !== 2) continue;
        value = init;
      }
    }
    // The block's other values, read nowhere, are statements of their own; one that evaluates
    // nothing is not written.
    const others: string[] = [];
    let plain = true;
    for (const c of consts) {
      if (c === holder) continue;
      const d = declOf(c);
      const init = d.getInitializer();
      if (init === undefined || reads(d.getName()) !== 1) {
        plain = false;
        break;
      }
      const text = init.getText();
      if (/^(?:void 0|undefined|null|true|false|-?\d[\d.e+]*|"[^"\\]*")$/.test(text)) continue;
      others.push(
        /^(?:\{|function\b|class\b|let\s*\[|async\s+function\b)/.test(text)
          ? `(${text});`
          : `${text};`,
      );
    }
    if (!plain) continue;
    items.push({
      key: `bind:${name}`,
      edits: [
        {
          pos: st.getStart(),
          end: block.getEnd(),
          text: [
            ...others,
            ...(split
              ? [`let ${name};`, `${name} = ${value.getText()};`]
              : [`${assigned.has(name) ? "let" : "const"} ${name} = ${value.getText()};`]),
          ].join("\n"),
        },
      ],
    });
  }
  if (items.length === 0) return code;
  const kept = keptByLift(code, file, new Map([[file, items]]), new Set(), ITSELF, 0);
  const next = edited(code, 0, kept);
  // Where the lift reads the declaration apart from the cell the block set (a function declared
  // in the file reads the value), the cell set after it.
  // What one kept may make another's lift agree: the split form is tried until none is kept.
  return split && kept.length === 0 ? next : moduleBindings(project, next, true);
}

/**
 * A binding of the file given its value once, written `const` (#2348, item 6 of the 17:29 read): a
 * top-level `let X = E;` that nothing assigns again, in any scope (`assignedNames`), is
 * `const X = E;`, with its type where it has one. Kept where the whole file lifts to the same graph.
 */
function onceBindings(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const assigned = assignedNames(file);
  const items: Checked[] = [];
  for (const st of file.getStatements()) {
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "let") continue;
    const decls = st.getDeclarations();
    if (
      decls.length === 0 ||
      !decls.every(
        (d) =>
          Node.isIdentifier(d.getNameNode()) &&
          d.getInitializer() !== undefined &&
          !assigned.has(d.getName()),
      )
    )
      continue;
    const list = st.getDeclarationList();
    const at = list.getStart();
    if (code.slice(at, at + 3) !== "let") continue;
    items.push({ key: `once:${at}`, edits: [{ pos: at, end: at + 3, text: "const" }] });
  }
  if (items.length === 0) return code;
  return edited(code, 0, keptByLift(code, file, new Map([[file, items]]), new Set(), ITSELF, 0));
}

/**
 * A function named by an object key only to be bound by that name (#2348, item 8):
 * `const parse = ({ "parse": (uuid) => { … } })["parse"];` is `const parse = (uuid) => { … };`, and
 * so is an assignment `parse = …`. ECMAScript names an anonymous function or arrow bound to a name,
 * or assigned to one, by that name, as it names one by its key. Kept where the lift gives the same
 * graph (the file's, for a statement of the file; the function's, for one in a function).
 */
function keyNamedFunctions(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const access of file.getDescendantsOfKind(ts.SyntaxKind.ElementAccessExpression)) {
    const key = access.getArgumentExpression();
    if (key === undefined || !Node.isStringLiteral(key)) continue;
    const name = key.getLiteralValue();
    let target: Node = access.getExpression();
    while (Node.isParenthesizedExpression(target)) target = target.getExpression();
    if (!Node.isObjectLiteralExpression(target)) continue;
    const [entry, ...more] = target.getProperties();
    if (entry === undefined || more.length > 0 || !Node.isPropertyAssignment(entry)) continue;
    const entryKey = entry.getNameNode();
    const keyName = Node.isStringLiteral(entryKey)
      ? entryKey.getLiteralValue()
      : Node.isIdentifier(entryKey)
        ? entryKey.getText()
        : undefined;
    if (keyName !== name) continue;
    const fn = entry.getInitializer();
    const anonymous =
      Node.isArrowFunction(fn) || (Node.isFunctionExpression(fn) && fn.getName() === undefined);
    if (fn === undefined || !anonymous) continue;
    // Bound to the name, or assigned to it: where ECMAScript gives the function that name.
    const parent = access.getParent();
    const bound =
      (Node.isVariableDeclaration(parent) &&
        parent.getInitializer() === access &&
        Node.isIdentifier(parent.getNameNode()) &&
        parent.getName() === name) ||
      (Node.isBinaryExpression(parent) &&
        parent.getRight() === access &&
        parent.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
        Node.isIdentifier(parent.getLeft()) &&
        parent.getLeft().getText() === name);
    if (!bound) continue;
    const owner = enclosingFunction(access);
    if (owner !== file && functionAtom(owner, "") === undefined) continue;
    const item: Checked = {
      key: `named:${access.getStart()}`,
      edits: [{ pos: access.getStart(), end: access.getEnd(), text: fn.getText() }],
    };
    byFn.set(owner, [...(byFn.get(owner) ?? []), item]);
  }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

/**
 * A join's start written in the arm that keeps it (#2348, item 5 of the 17:29 read: bytes'
 * `format`, `if (mag >= map.pb) { unit = 'PB'; } else if …`): `let J = L; if (c) {} else { …; J = X; }`
 * with `L` a literal is `let J; if (c) { J = L; } else { …; J = X; }`, and an arm's last
 * `J = c ? A : B;` is `if (c) { J = A; } else { J = B; }`, so that a chain of them is written as
 * `else if`s (`elseIfChains`). Each is kept where the function lifts to the same graph.
 */
function armStarts(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  const add = (at: Node, item: Checked): void => {
    const fn = enclosingFunction(at);
    if (fn === file || functionAtom(fn, "") === undefined) return;
    byFn.set(fn, [...(byFn.get(fn) ?? []), item]);
  };
  const indentOf = (n: Node): string => {
    const lineStart = code.lastIndexOf("\n", n.getStart() - 1) + 1;
    return code.slice(lineStart, n.getStart());
  };
  const isLiteral = (e: Node): boolean =>
    Node.isLiteralExpression(e) ||
    Node.isNoSubstitutionTemplateLiteral(e) ||
    Node.isTrueLiteral(e) ||
    Node.isFalseLiteral(e) ||
    Node.isNullLiteral(e);
  // `J = c ? A : B;`, the conditional's assignment an arm ends with.
  const selectOf = (st: Node | undefined): string | undefined => {
    if (!Node.isExpressionStatement(st)) return undefined;
    const set = st.getExpression();
    if (
      !Node.isBinaryExpression(set) ||
      set.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
      !Node.isIdentifier(set.getLeft())
    )
      return undefined;
    let right = set.getRight();
    while (Node.isParenthesizedExpression(right)) right = right.getExpression();
    return Node.isConditionalExpression(right) ? set.getLeft().getText() : undefined;
  };
  // `J = L;`, a literal assigned.
  const startOf = (st: Node | undefined): string | undefined => {
    if (!Node.isExpressionStatement(st)) return undefined;
    const set = st.getExpression();
    return Node.isBinaryExpression(set) &&
      set.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
      Node.isIdentifier(set.getLeft()) &&
      isLiteral(set.getRight())
      ? set.getLeft().getText()
      : undefined;
  };
  // The other arm of a chain on `name`: one `if`, the conditional's assignment, or `J = L;` and an
  // `if`, each what one `else if` is written from.
  const chainArm = (other: Node, name: string): boolean => {
    if (!Node.isBlock(other)) return false;
    const list = other.getStatements();
    if (list.length === 1) return Node.isIfStatement(list[0]) || selectOf(list[0]) === name;
    return list.length === 2 && startOf(list[0]) === name && Node.isIfStatement(list[1]);
  };
  const moveInto = (
    st: Node,
    next: Node,
    name: string,
    value: Node,
    drop: TextEdit[],
    link = false,
  ): void => {
    if (!Node.isIfStatement(next)) return;
    const then = next.getThenStatement();
    const other = next.getElseStatement();
    if (!Node.isBlock(then) || then.getStatements().length > 0 || other === undefined) return;
    if (!chainArm(other, name)) return;
    // A chain's head (`let J = L;`) moves only where the next arm continues it, `J = L2;` and an
    // `if`: a lone conditional after it stays the conditional.
    if (link && !(Node.isBlock(other) && other.getStatements().length === 2)) return;
    if (code.slice(then.getStart() + 1, then.getEnd() - 1).trim() !== "") return;
    const inner = indentOf(next);
    add(st, {
      key: `start:${st.getStart()}`,
      edits: [
        ...drop,
        {
          pos: then.getStart(),
          end: then.getEnd(),
          text: `{\n${inner}  ${name} = ${value.getText()};\n${inner}}`,
        },
      ],
    });
  };
  for (const list of statementLists(file)) {
    for (const [i, st] of list.entries()) {
      const next = list[i + 1];
      // `J = L;` before the if: the statement goes into the arm.
      if (Node.isExpressionStatement(st) && next !== undefined) {
        const name = startOf(st);
        const set = st.getExpression();
        if (name !== undefined && Node.isBinaryExpression(set))
          moveInto(st, next, name, set.getRight(), [removal(code, st)]);
        continue;
      }
      if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "let") continue;
      if (next === undefined || !Node.isIfStatement(next)) continue;
      const [d, ...more] = st.getDeclarations();
      const init = d?.getInitializer();
      if (d === undefined || more.length > 0 || init === undefined || !isLiteral(init)) continue;
      if (!Node.isIdentifier(d.getNameNode()) || d.getTypeNode() !== undefined) continue;
      moveInto(
        st,
        next,
        d.getName(),
        init,
        [{ pos: init.getFullStart() - 2, end: init.getEnd(), text: "" }],
        true,
      );
    }
  }
  // An arm's last statement `J = c ? A : B;` written as an if.
  for (const st of file.getDescendantsOfKind(ts.SyntaxKind.ExpressionStatement)) {
    const set = st.getExpression();
    const block = st.getParent();
    if (!Node.isBlock(block) || !Node.isIfStatement(block.getParent())) continue;
    const stmts = block.getStatements();
    const owner = block.getParent();
    if (stmts.length !== 1 || !Node.isIfStatement(owner) || owner.getElseStatement() !== block)
      continue;
    const before = owner.getPreviousSibling();
    if (startOf(before) !== selectOf(st)) continue;
    if (
      !Node.isBinaryExpression(set) ||
      set.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
      !Node.isIdentifier(set.getLeft())
    )
      continue;
    let right = set.getRight();
    while (Node.isParenthesizedExpression(right)) right = right.getExpression();
    if (!Node.isConditionalExpression(right)) continue;
    const name = set.getLeft().getText();
    const ind = indentOf(st);
    const strip = (e: Node): string => {
      let x = e;
      while (Node.isParenthesizedExpression(x)) x = x.getExpression();
      return x.getText();
    };
    add(st, {
      key: `select:${st.getStart()}`,
      edits: [
        {
          pos: st.getStart(),
          end: st.getEnd(),
          text: [
            `if (${strip(right.getCondition())}) {`,
            `${ind}  ${name} = ${right.getWhenTrue().getText()};`,
            `${ind}} else {`,
            `${ind}  ${name} = ${right.getWhenFalse().getText()};`,
            `${ind}}`,
          ].join("\n"),
        },
      ],
    });
  }
  if (byFn.size === 0) return code;
  return edited(code, 0, keptByLift(code, file, byFn, new Set(), ITSELF, 0));
}

function destructurings(project: Project, code: string): string {
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const byFn = new Map<Node, Checked[]>();
  for (const st of file.getDescendantsOfKind(ts.SyntaxKind.VariableStatement)) {
    if (st.getDeclarationKind() !== "const") continue;
    const decls = st.getDeclarations();
    if (decls.length !== 1) continue;
    const it = (decls[0] as import("ts-morph").VariableDeclaration).getNameNode();
    const init = (decls[0] as import("ts-morph").VariableDeclaration).getInitializer();
    if (!Node.isIdentifier(it) || init === undefined || !Node.isCallExpression(init)) continue;
    if (init.getArguments().length !== 0) continue;
    const callee = init.getExpression();
    if (!Node.isElementAccessExpression(callee)) continue;
    // `Symbol.iterator`, or a name bound to it that the rounds have not yet written in.
    const key = callee.getArgumentExpression();
    const iterator = (k: Node | undefined): boolean =>
      k?.getText() === "Symbol.iterator" ||
      (k !== undefined &&
        Node.isIdentifier(k) &&
        declarationsNamed(enclosingFunction(k), k.getText()).some(
          (z) =>
            Node.isVariableDeclaration(z) && z.getInitializer()?.getText() === "Symbol.iterator",
        ));
    if (!iterator(key)) continue;
    const block = st.getParent();
    if (!Node.isBlock(block)) continue;
    const list = block.getStatements();
    const i = list.indexOf(st as never);
    const j = list.findIndex(
      (x, k) =>
        k > i &&
        Node.isIfStatement(x) &&
        identifiersNamed(x, it.getText()).some((n) => {
          const p = n.getParent();
          return Node.isPropertyAccessExpression(p) && p.getName() === "return";
        }),
    );
    if (j < 0) continue;
    // A rest element: an array made before the iterator that the protocol's loop pushes to, past
    // `const`s of no call that only the protocol reads (`Symbol.iterator`, `!false`).
    const readOnlyBefore = (x: Node | undefined): boolean =>
      x !== undefined &&
      Node.isVariableStatement(x) &&
      x.getDeclarationKind() === "const" &&
      x.getDeclarations().every((d) => {
        const n = d.getNameNode();
        const v = d.getInitializer();
        return (
          Node.isIdentifier(n) &&
          v !== undefined &&
          !Node.isCallExpression(v) &&
          !Node.isNewExpression(v) &&
          v.getFirstDescendant((c) => Node.isCallExpression(c) || Node.isNewExpression(c)) ===
            undefined &&
          identifiersNamed(block, n.getText()).every(
            (r) => r === n || r.getEnd() <= (list[j] as Node).getEnd(),
          )
        );
      });
    let skip = 0;
    while (skip < 3 && readOnlyBefore(list[i - 1 - skip])) skip++;
    const prev = list[i - 1 - skip];
    const rest =
      prev !== undefined &&
      Node.isVariableStatement(prev) &&
      prev.getDeclarations().length === 1 &&
      prev.getDeclarations()[0]?.getInitializer()?.getText() === "[]"
        ? prev.getDeclarations()[0]?.getName()
        : undefined;
    const pushed =
      rest !== undefined &&
      list.slice(i - skip, j).some((x) => x.getText().includes(`${rest}.push(`));
    const first = pushed ? (prev as Node) : st;
    const span = list.slice(i, j + 1);
    const after = (n: Node) => n.getStart() > (list[j] as Node).getEnd();
    const lets = new Set<string>();
    const elements: string[] = [];
    // An element's `const` and the `let` it copies.
    const copied = new Map<string, string>();
    const later: import("ts-morph").VariableStatement[] = [];
    const ahead: import("ts-morph").VariableStatement[] = [];
    let bound = "const";
    let other = false;
    // A `const` of the span read after it, of a value that is not a copy of one of its `let`s, is
    // written after the destructuring (the lifter may set it before the iterator's `return`): what
    // it reads counts as read after.
    const spanLets = new Set(
      span.flatMap((x) =>
        Node.isVariableStatement(x) && x.getDeclarationKind() === "let"
          ? x.getDeclarations().map((d) => d.getName())
          : [],
      ),
    );
    for (const x of span) {
      if (!Node.isVariableStatement(x) || x.getDeclarationKind() !== "const") continue;
      const ds = x.getDeclarations();
      const d = ds[0];
      const name = d?.getNameNode();
      const v = d?.getInitializer();
      if (ds.length !== 1 || name === undefined || !Node.isIdentifier(name) || v === undefined)
        continue;
      if (!identifiersNamed(block, name.getText()).some(after)) continue;
      if (Node.isIdentifier(v) && spanLets.has(v.getText())) continue;
      later.push(x);
    }
    const inLater = (n: Node) =>
      later.some((x) => x.getStart() <= n.getStart() && n.getEnd() <= x.getEnd());
    for (const x of span) {
      if (!Node.isVariableStatement(x) || later.includes(x)) continue;
      for (const d of x.getDeclarations()) {
        const name = d.getNameNode();
        if (!Node.isIdentifier(name)) {
          other = true;
          continue;
        }
        const readAfter = identifiersNamed(block, name.getText()).some(
          (n) => after(n) || inLater(n),
        );
        const v = d.getInitializer();
        if (x.getDeclarationKind() === "let") {
          lets.add(name.getText());
          // The lifter's `undefined`, a `let` with no value nothing writes, read after too: it
          // stays, ahead of the destructuring.
          if (
            readAfter &&
            d.getInitializer() === undefined &&
            x.getDeclarations().length === 1 &&
            !identifiersNamed(block, name.getText()).some(written)
          ) {
            ahead.push(x);
            continue;
          }
          if (readAfter) {
            elements.push(name.getText());
            if (identifiersNamed(block, name.getText()).some((n) => after(n) && written(n)))
              bound = "let";
          }
        } else if (readAfter) {
          if (v !== undefined && Node.isIdentifier(v) && lets.has(v.getText())) {
            elements.push(name.getText());
            copied.set(name.getText(), v.getText());
          } else other = true;
        }
      }
    }
    // What a later `const` reads of what the span declares must be an element.
    const declared = new Set(
      span.flatMap((x) =>
        Node.isVariableStatement(x) ? x.getDeclarations().map((d) => d.getName()) : [],
      ),
    );
    const bindings = new Set(elements);
    for (const x of later) {
      const reads = x.getDescendantsOfKind(ts.SyntaxKind.Identifier).map((n) => n.getText());
      if (
        reads.some(
          (r) => declared.has(r) && !bindings.has(r) && r !== x.getDeclarations()[0]?.getName(),
        )
      )
        other = true;
    }
    if (other || elements.length === 0) continue;
    // Each element in the place of the step that assigns it: a step is an `if` of the span that
    // calls the iterator's `next`; a step that binds nothing is a hole (`const [, b] = E;`).
    const steps = span.filter(
      (x) =>
        Node.isIfStatement(x) && x !== list[j] && x.getText().includes(`.call(${it.getText()})`),
    );
    const places = elements.map((e) => {
      const assigned = copied.get(e) ?? e;
      return steps.findIndex((x) => identifiersNamed(x, assigned).some(written));
    });
    if (places.some((k) => k < 0) || new Set(places).size !== places.length) continue;
    const pattern: string[] = steps.map(() => "");
    places.forEach((k, n) => {
      pattern[k] = elements[n] as string;
    });
    // A trailing hole is written with a comma after it (`[a, ,]` takes two).
    if (pattern[pattern.length - 1] === "") pattern.push("");
    if (pushed) pattern.push(`...${rest}`);
    const fn = enclosingFunction(st);
    if (functionAtom(fn, "") === undefined) continue;
    // A `let` with no value (the lifter's `undefined`), or a `const` of no call, that only the
    // span reads goes with it.
    const inSpan = (n: Node) =>
      n.getStart() >= first.getStart() && n.getEnd() <= (list[j] as Node).getEnd();
    const unset = fn
      .getDescendantsOfKind(ts.SyntaxKind.VariableStatement)
      .filter((v) => {
        if (inSpan(v)) return false;
        const ds = v.getDeclarations();
        if (ds.length !== 1) return false;
        const d = ds[0] as import("ts-morph").VariableDeclaration;
        const value = d.getInitializer();
        if (v.getDeclarationKind() === "let" ? value !== undefined : value === undefined)
          return false;
        const call = (x: Node) => Node.isCallExpression(x) || Node.isNewExpression(x);
        if (value !== undefined && (call(value) || value.getFirstDescendant(call))) return false;
        const n = d.getNameNode();
        if (!Node.isIdentifier(n) || enclosingFunction(v) !== fn) return false;
        const refs = identifiersNamed(fn, n.getText()).filter((r) => r !== n);
        return refs.length > 0 && refs.every(inSpan);
      })
      .map((v) => removal(code, v));
    const item: Checked = {
      key: String(st.getStart()),
      edits: [
        ...unset,
        {
          pos: first.getStart(),
          end: (list[j] as Node).getEnd(),
          text: [
            ...ahead.map((x) => x.getText()),
            `${bound} [${pattern.join(", ")}] = ${callee.getExpression().getText()};`,
            ...later.map((x) => x.getText()),
          ].join(`\n${code.slice(code.lastIndexOf("\n", st.getStart() - 1) + 1, st.getStart())}`),
        },
      ],
    };
    byFn.set(fn, [...(byFn.get(fn) ?? []), item]);
  }
  const kept = keptByLift(code, file, byFn, new Set(), ITSELF, 0);
  if (kept.length === 0) return code;
  // Two in a function may each hold what the other's lift needs: what was refused is tried again
  // on the text with what was kept.
  return destructurings(project, edited(code, 0, kept));
}

/** The edit that removes a statement, with its line where the line holds nothing else. */
function removal(text: string, st: Node): TextEdit {
  let pos = st.getStart();
  let end = st.getEnd();
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const lineEnd = text.indexOf("\n", end);
  if (
    text.slice(lineStart, pos).trim() === "" &&
    lineEnd >= 0 &&
    text.slice(end, lineEnd).trim() === ""
  ) {
    pos = lineStart;
    end = lineEnd + 1;
  }
  return { pos, end, text: "" };
}

/**
 * A loop body whose last if has an empty arm and the rest of the pass in its other arm, written
 * with a jump (#2348): `if (x) continue;` (@tinyhttp/cookie's `if (eqIdx < 0) continue;`), or
 * `if (x) break;` where the lifter carried its break as a flag, `while (!d)` with
 * `const d2 = x ? true : d;` and `d = d2;` (@allex/crc32's `for (var k = 8; k--;)`, whose header is
 * then `for (;;)`, or `while (c)` for `while (!d && c)`).
 *
 * After the if, the pass gives each carried name its value: `c = j$;` of a join `let j$ = c;`
 * that the arm sets last (`j$ = v;`, written `c = v;` at the arm's end), or `c = y;` of a value
 * from before, written ahead of the jump. On the path that skips the arm a join keeps the value
 * the name has, so nothing after the if does anything there. A statement after the if that is
 * neither (it reads nothing the arm makes) is written ahead of the jump too; whether the order of
 * operations it then has is the graph's is the lifter's to say, so the function is lifted again,
 * before and after, and is written so only where the graph is the same.
 */
function loopJumps(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const edits: TextEdit[] = [];
    file.forEachDescendant((body) => {
      const loop = body.getParent();
      if (!Node.isBlock(body) || loop === undefined) return;
      if (
        !(
          Node.isForOfStatement(loop) ||
          Node.isForInStatement(loop) ||
          Node.isWhileStatement(loop) ||
          Node.isForStatement(loop)
        ) ||
        loop.getStatement() !== body
      )
        return;
      const list = body.getStatements();
      let at = list.length - 1;
      while (at >= 0 && !Node.isIfStatement(list[at])) at--;
      const branch = list[at];
      if (branch === undefined || !Node.isIfStatement(branch)) return;
      const then = branch.getThenStatement();
      const otherwise = branch.getElseStatement();
      const empty = (b: Node | undefined): boolean =>
        b === undefined ||
        (Node.isBlock(b) &&
          b.getStatements().length === 0 &&
          text.slice(b.getStart() + 1, b.getEnd() - 1).trim() === "");
      // `if (c) {} else { A }` jumps on `c`. `if (c) { A }`, the flag's if in graph format 9 (#2896,
      // R1: the flag set as `c ? d : true`), breaks on `!c`; only with its flag (below).
      const onNegation = Node.isBlock(then) && !empty(then) && empty(otherwise);
      const other = onNegation ? then : otherwise;
      if (!Node.isBlock(then) || !Node.isBlock(other) || (!onNegation && !empty(then))) return;
      const inside = text.slice(other.getStart() + 1, other.getEnd() - 1);
      const arm = other.getStatements();
      const stripped = arm.map((st) => st.getText()).join("");
      if (inside.replace(/\s+/g, "") !== stripped.replace(/\s+/g, "")) return;
      const test = branch.getExpression();
      const setOn = test.getText();
      const cond = !onNegation
        ? setOn
        : Node.isPrefixUnaryExpression(test) &&
            test.getOperatorToken() === ts.SyntaxKind.ExclamationToken
          ? test.getOperand().getText()
          : Node.isIdentifier(test) ||
              Node.isCallExpression(test) ||
              Node.isPropertyAccessExpression(test) ||
              Node.isElementAccessExpression(test) ||
              Node.isParenthesizedExpression(test)
            ? `!${setOn}`
            : `!(${setOn})`;
      const fn = enclosingFunction(loop);
      // Before the if: `let j$ = c;` for each join, one after another.
      const starts = new Map<string, string>();
      let first = at;
      for (; first > 0; first--) {
        const d = list[first - 1] as Node;
        if (!Node.isVariableStatement(d) || d.getDeclarationKind() !== "let") break;
        const [v, ...more] = d.getDeclarations();
        const init = v?.getInitializer();
        if (v === undefined || more.length > 0 || init === undefined) break;
        if (!Node.isIdentifier(v.getNameNode()) || v.getTypeNode() !== undefined) break;
        if (!Node.isIdentifier(init) || !v.getName().endsWith("$")) break;
        starts.set(v.getName(), init.getText());
      }
      // The break flag, if the loop carries one for this if.
      let flag: { name: string; next: string; header: string; decl: Node; sel: Node } | undefined;
      if (Node.isWhileStatement(loop)) {
        let h = loop.getExpression();
        while (Node.isParenthesizedExpression(h)) h = h.getExpression();
        let negated: Node = h;
        let rest: string | undefined;
        if (
          Node.isBinaryExpression(h) &&
          h.getOperatorToken().getKind() === ts.SyntaxKind.AmpersandAmpersandToken
        ) {
          negated = h.getLeft();
          rest = h.getRight().getText();
        }
        while (Node.isParenthesizedExpression(negated)) negated = negated.getExpression();
        if (
          Node.isPrefixUnaryExpression(negated) &&
          negated.getOperatorToken() === ts.SyntaxKind.ExclamationToken &&
          Node.isIdentifier(negated.getOperand())
        ) {
          const d = negated.getOperand().getText();
          const sel = list.find((st) => {
            if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "const") return false;
            const [v, ...more] = st.getDeclarations();
            const init = v?.getInitializer();
            return (
              more.length === 0 &&
              init !== undefined &&
              Node.isConditionalExpression(init) &&
              init.getCondition().getText() === setOn &&
              init.getWhenTrue().getText() === (onNegation ? d : "true") &&
              init.getWhenFalse().getText() === (onNegation ? "true" : d)
            );
          });
          const holder = loop.getParent();
          const decl = Node.isBlock(holder)
            ? holder.getStatements().find((st) => {
                if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "let")
                  return false;
                const [v, ...more] = st.getDeclarations();
                return (
                  more.length === 0 &&
                  v?.getName() === d &&
                  v.getInitializer()?.getText() === "false" &&
                  st.getEnd() <= loop.getStart()
                );
              })
            : undefined;
          if (sel !== undefined && decl !== undefined && Node.isVariableStatement(sel)) {
            const next = sel.getDeclarations()[0]?.getName() ?? "";
            if (identifiersNamed(fn, d).length === 4 && identifiersNamed(fn, next).length === 2)
              flag = {
                name: d,
                next,
                header: rest !== undefined ? `while (${rest}) ` : "for (;;) ",
                decl,
                sel,
              };
          }
        }
      }
      // The statements after the if.
      const aliases = new Map<string, string>();
      const writes: { carried: string; value: string }[] = [];
      const moved: Node[] = [];
      for (const st of list.slice(at + 1)) {
        if (st === flag?.sel) continue;
        if (Node.isVariableStatement(st) && st.getDeclarationKind() === "const") {
          const [v, ...more] = st.getDeclarations();
          const init = v?.getInitializer();
          if (
            v !== undefined &&
            more.length === 0 &&
            init !== undefined &&
            Node.isIdentifier(v.getNameNode()) &&
            Node.isIdentifier(init) &&
            starts.has(init.getText())
          ) {
            aliases.set(v.getName(), init.getText());
            continue;
          }
        }
        if (Node.isExpressionStatement(st)) {
          const e = st.getExpression();
          if (
            Node.isBinaryExpression(e) &&
            e.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
            Node.isIdentifier(e.getLeft()) &&
            Node.isIdentifier(e.getRight())
          ) {
            writes.push({ carried: e.getLeft().getText(), value: e.getRight().getText() });
            continue;
          }
        }
        moved.push(st);
      }
      if (flag !== undefined) {
        const k = writes.findIndex((w) => w.carried === flag?.name && w.value === flag.next);
        if (k < 0) flag = undefined;
        else writes.splice(k, 1);
      }
      if (onNegation && flag === undefined) return;
      const jump = flag !== undefined ? "break" : "continue";
      // Each write: a join's (through its alias or not), or a value from before the if.
      const joinOf = (value: string): string | undefined => {
        const j = aliases.get(value) ?? value;
        return starts.has(j) ? j : undefined;
      };
      const joined = writes.filter((t) => joinOf(t.value) !== undefined);
      const before = writes.filter((t) => joinOf(t.value) === undefined);
      if (joined.some((t) => starts.get(joinOf(t.value) as string) !== t.carried)) return;
      if (joined.length !== starts.size) return;
      const carried = new Set(writes.map((t) => t.carried));
      if (carried.size !== writes.length) return;
      // What the arm reads and makes; what a statement written ahead of the jump may not read.
      const armNames = new Set(
        other.getDescendantsOfKind(ts.SyntaxKind.Identifier).map((i) => i.getText()),
      );
      const own = ownNames(arm);
      if (own === undefined) return;
      const condNames = new Set(
        [branch.getExpression(), ...branch.getExpression().getDescendants()]
          .filter((n) => Node.isIdentifier(n))
          .map((n) => n.getText()),
      );
      for (const t of before)
        if (
          carried.has(t.value) ||
          armNames.has(t.value) ||
          armNames.has(t.carried) ||
          condNames.has(t.carried) ||
          aliases.has(t.value)
        )
          return;
      const made = new Set([...own, ...starts.keys(), ...aliases.keys()]);
      for (const st of moved) {
        if (
          Node.isReturnStatement(st) ||
          st.getDescendantsOfKind(ts.SyntaxKind.ReturnStatement).length > 0 ||
          st.getDescendantsOfKind(ts.SyntaxKind.BreakStatement).length > 0 ||
          st.getDescendantsOfKind(ts.SyntaxKind.ContinueStatement).length > 0
        )
          return;
        const reads = st.getDescendantsOfKind(ts.SyntaxKind.Identifier).map((i) => i.getText());
        if (reads.some((r) => made.has(r) || carried.has(r))) return;
        const declares = ownNames([st]);
        if (declares === undefined || [...declares].some((n) => armNames.has(n))) return;
      }
      // The arm ends with `j$ = v;` for each join.
      const values = new Map<string, Node>();
      for (const st of arm.slice(arm.length - starts.size)) {
        if (starts.size === 0) break;
        if (!Node.isExpressionStatement(st)) return;
        const e = st.getExpression();
        if (
          !Node.isBinaryExpression(e) ||
          e.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
          !starts.has(e.getLeft().getText())
        )
          return;
        values.set(e.getLeft().getText(), e.getRight());
      }
      if (values.size !== starts.size) return;
      // Written in the tail's order, a value reads no carried name a write before it has set.
      const set = new Set<string>();
      for (const t of joined) {
        const v = values.get(joinOf(t.value) as string) as Node;
        const reads = [v, ...v.getDescendants()].filter((n) => Node.isIdentifier(n));
        if (reads.some((n) => set.has(n.getText()))) return;
        set.add(t.carried);
      }
      // Each `j$` is its declaration, its write and its read (or its alias's), and nothing else in
      // the function; each alias is its declaration and its read.
      for (const j of starts.keys()) if (identifiersNamed(fn, j).length !== 3) return;
      for (const a of aliases.keys()) if (identifiersNamed(fn, a).length !== 2) return;
      // The arm's own names are no other name of the function.
      const outside = fn
        .getDescendantsOfKind(ts.SyntaxKind.Identifier)
        .filter(
          (i) =>
            own.has(i.getText()) &&
            (i.getStart() < other.getStart() || i.getEnd() > other.getEnd()),
        );
      if (outside.length > 0) return;
      const start = list[first] as Node;
      const indent = " ".repeat(start.getStart() - start.getStartLinePos());
      const out = (st: Node, by: number): string => {
        const ls = st.getText().split("\n");
        const pad = " ".repeat(by);
        return [ls[0], ...ls.slice(1).map((l) => (l.startsWith(pad) ? l.slice(by) : l))].join("\n");
      };
      const lines = [
        ...moved.map((st) => out(st, 0)),
        ...before.map((t) => `${t.carried} = ${t.value};`),
        `if (${cond}) ${jump};`,
        ...arm.slice(0, arm.length - starts.size).map((st) => out(st, 2)),
        ...joined.map((t) => `${t.carried} = ${values.get(joinOf(t.value) as string)?.getText()};`),
      ];
      // The whole of it, the flag's declaration and the header with it, as one write.
      const sub: TextEdit[] = [
        {
          pos: start.getStart(),
          end: (list[list.length - 1] as Node).getEnd(),
          text: lines.join(`\n${indent}`),
        },
      ];
      if (flag !== undefined) {
        sub.push({ pos: loop.getStart(), end: body.getStart(), text: flag.header });
        sub.push({ pos: flag.decl.getFullStart(), end: flag.decl.getEnd(), text: "" });
        // The flag's next value made before the if goes with it (after it, it is in no line).
        if (flag.sel.getEnd() <= branch.getStart())
          sub.push({ pos: flag.sel.getFullStart(), end: flag.sel.getEnd(), text: "" });
      }
      const pos = Math.min(...sub.map((e) => e.pos));
      const end = Math.max(...sub.map((e) => e.end));
      let piece = text.slice(pos, end);
      for (const e of sub.sort((x, y) => y.pos - x.pos))
        piece = piece.slice(0, e.pos - pos) + e.text + piece.slice(e.end - pos);
      // What it moves ahead of the jump keeps the graph's order: the function lifts the same.
      if (moved.length > 0 || flag !== undefined) {
        if (!(fn.getStart() <= pos && end <= fn.getEnd())) return;
        const was = text.slice(fn.getStart(), fn.getEnd());
        const now = text.slice(fn.getStart(), pos) + piece + text.slice(end, fn.getEnd());
        if (!sameGraph(fn, was, now)) return;
      }
      edits.push({ pos, end, text: piece });
    });
    if (edits.length === 0) break;
    // One write per loop a round: the outermost first, inner ones the next round.
    const kept: TextEdit[] = [];
    for (const e of edits.sort((a, b) => a.pos - b.pos))
      if (!kept.some((k) => e.pos < k.end && k.pos < e.end)) kept.push(e);
    for (const e of kept.sort((a, b) => b.pos - a.pos))
      text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  }
  return text;
}

/**
 * An `else` whose block is one `if` statement and nothing else, written `else if` (#2348): the
 * same statement, which lifts to the same graph. The inner statement's lines move out one level.
 */
function elseIfChains(project: Project, code: string): string {
  let text = code;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
    const edits: { pos: number; end: number; text: string }[] = [];
    let last = -1;
    file.forEachDescendant((n) => {
      if (!Node.isIfStatement(n)) return;
      const block = n.getElseStatement();
      if (block === undefined || !Node.isBlock(block) || block.getStart() < last) return;
      const [only, ...rest] = block.getStatements();
      if (only === undefined || rest.length > 0 || !Node.isIfStatement(only)) return;
      // Nothing but the statement in the block: no comment to lose.
      const inside = text.slice(block.getStart() + 1, block.getEnd() - 1);
      if (inside.trim() !== only.getText()) return;
      const lines = only.getText().split("\n");
      if (lines.slice(1).some((l) => l.length > 0 && !l.startsWith("  "))) return;
      edits.push({
        pos: block.getStart(),
        end: block.getEnd(),
        text: [lines[0], ...lines.slice(1).map((l) => l.slice(2))].join("\n"),
      });
      last = block.getEnd();
    });
    if (edits.length === 0) break;
    for (const e of edits.sort((a, b) => b.pos - a.pos))
      text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  }
  return text;
}

/**
 * A statement of a module stored as its statements that binds one name (storedFunctions'
 * `statements`): its name, its stored graph, and its types, by which the shave chose its operations.
 * Where the emitter's text of it lifts to this graph, the written text must too (statementsLiftBack).
 */
export interface StoredStatement {
  readonly name: string;
  readonly graph: DucGraph;
  readonly meaning?: Signature;
}

/** The stored statements storedFunctions carries on the list it returns (`statements`). */
export function storedStatementsOf(stored: readonly StoredFunction[]): readonly StoredStatement[] {
  return (stored as { readonly statements?: readonly StoredStatement[] }).statements ?? [];
}

/**
 * A function of the closure as the written file must lift back to it (#2348): its name in the
 * file, its stored graph, and its contract's types, by which the shave chose its operations.
 */
export interface StoredFunction {
  readonly name: string;
  readonly graph: DucGraph;
  readonly meaning?: Signature;
  /**
   * The names it reads that an ES module imports, by the emitter's read of each (`<module>.b.<name>`,
   * `<module>.exports`, `<module>.exports.<name>`): the local name (storedFunctions).
   */
  readonly reads?: Readonly<Record<string, string>>;
  /**
   * The source's names for its values, its inner functions' included, by the emitter's names (the
   * atom's `names`): what namesReassigned writes a name the emitter left split as.
   */
  readonly names?: Readonly<Record<string, string>>;
  /**
   * Read from a graph format before the current one (storedAtOlderFormat): the current lift need
   * not give its stored identity, so a text of it is held to what `emitted`, the emitter's own text
   * of it, lifts to under the current rules (DEC-DUC-FORMAT-001, version 8).
   */
  readonly older?: true;
  /** The emitter's text the function is in, for one read from an older format (`older`). */
  readonly emitted?: string;
  /**
   * A definition its module binds (storedFunctions): checked where its module's statement writes
   * it as a function, and passed over where it writes another value.
   */
  readonly bound?: true;
}

/**
 * An older-format stored function (`older`) with the emitter's text it is held to; the others as
 * they are.
 */
export function withEmitted(text: string, stored: StoredFunction[]): StoredFunction[] {
  return stored.some((s) => s.older === true)
    ? stored.map((s) => (s.older === true ? { ...s, emitted: text } : s))
    : stored;
}

/**
 * The text with each `$` value of a stored function that has a contract written into its one use,
 * all of the function's at once, where the function then lifts back to its stored graph under its
 * contract (liftBack). The passes before keep a move only where the raw lift gives the same graph,
 * and the raw lift orders an operator on values it does not know the type of (`%` on what
 * `Math.trunc` returns) against the calls around it, so a run of values that only the contract's
 * types leave unordered stays as the emitter wrote it. liftBack reads the function as the shave
 * stored it, with its contract applied (byMeaning), so the source's order holds there: format-duration's
 * `parseMs` is its one object literal again (lane:core's read of 12-29 09:22). Each function is
 * taken whole where it can be, then whole but for one value, then one value at a time.
 */
export function valuesWrittenIn(text: string, stored: readonly StoredFunction[]): string {
  let out = text;
  for (const s of stored) {
    if (s.meaning === undefined) continue;
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { allowJs: true },
    });
    const file = project.createSourceFile("written.ts", out, { overwrite: true });
    const fns = declaredFunctions(file, s.name);
    const fn = fns[0];
    if (fns.length !== 1 || fn === undefined) continue;
    const start = fn.getStart();
    const before = out.slice(0, start);
    const after = out.slice(fn.getEnd());
    const lifts = (body: string): boolean => {
      try {
        liftBack(`${before}${body}${after}`, [s]);
        return true;
      } catch (e) {
        if (e instanceof LiftBackError) return false;
        throw e;
      }
    };
    // All at once, which keeps the values' order among themselves: one check a function.
    const all = writtenIn(project, fn.getText(), new Set(), false);
    if (all.moved.length === 0) continue;
    if (lifts(all.text)) {
      out = `${before}${all.text}${after}`;
      continue;
    }
    // Where the function is not taken whole: all of its values but one, which keeps the others'
    // order among themselves, for the first one whose leaving out lets the function lift back.
    let found: string | undefined;
    for (const name of all.moved.slice(0, ONE_AT_A_TIME)) {
      const rest = writtenIn(project, fn.getText(), new Set([name]), false);
      if (rest.moved.length > 0 && lifts(rest.text)) {
        found = rest.text;
        break;
      }
    }
    if (found !== undefined) {
      out = `${before}${found}${after}`;
      continue;
    }
    // Otherwise its values one at a time, each kept only where the function still lifts back: one
    // value that cannot be written in no longer keeps all the others out (react-native-uuid's md5,
    // version 8).
    let body = fn.getText();
    let changed = false;
    const skip = new Set<string>();
    for (let tries = 0; tries < ONE_AT_A_TIME; tries++) {
      const one = writtenIn(project, body, skip, true);
      const name = one.moved[0];
      if (name === undefined) break;
      if (lifts(one.text)) {
        body = one.text;
        changed = true;
      } else skip.add(name);
    }
    if (changed) out = `${before}${body}${after}`;
  }
  return out;
}

/**
 * The most values of one function valuesWrittenIn tries leaving out, and then writing in one at a
 * time: each try lifts the whole function back, so more costs more than it gives (pure-xxhash's
 * xxh64, 50 s to 267 s at 96 tries; 64 s at 8, md5 the same).
 */
const ONE_AT_A_TIME = 8;

/** Whether `n`, read where it stands, is evaluated once each time its statement list `list` runs. */
function evaluatedOnceThere(n: Node, list: Node | undefined): boolean {
  let child: Node = n;
  for (let p = n.getParent(); p !== undefined && p !== list; child = p, p = p.getParent()) {
    if (
      isFunctionNode(p) ||
      Node.isForStatement(p) ||
      Node.isForOfStatement(p) ||
      Node.isForInStatement(p) ||
      Node.isWhileStatement(p) ||
      Node.isDoStatement(p) ||
      Node.isCaseClause(p) ||
      Node.isDefaultClause(p) ||
      Node.isCatchClause(p)
    )
      return false;
    if (Node.isIfStatement(p) && child !== p.getExpression()) return false;
    if (Node.isConditionalExpression(p) && child !== p.getCondition()) return false;
    if (Node.isBinaryExpression(p)) {
      const k = p.getOperatorToken().getKind();
      if (
        (k === ts.SyntaxKind.AmpersandAmpersandToken ||
          k === ts.SyntaxKind.BarBarToken ||
          k === ts.SyntaxKind.QuestionQuestionToken) &&
        child === p.getRight()
      )
        return false;
    }
    if (Node.isTryStatement(p)) return false;
  }
  return true;
}

/**
 * A function's text with its single-use `$` consts written into their uses, until none is left
 * (`once`: the first alone), past those in `skip`; and the names written in.
 */
function writtenIn(
  project: Project,
  fnText: string,
  skip: ReadonlySet<string>,
  once: boolean,
): { text: string; moved: string[] } {
  let text = fnText;
  const moved: string[] = [];
  for (let round = 0; round < (once ? 1 : 64); round++) {
    const file = project.createSourceFile("fn.ts", `(${text});`, { overwrite: true });
    const top = file.getStatements()[0];
    if (top === undefined) return { text: fnText, moved: [] };
    let done = false;
    for (const st of top.getDescendantsOfKind(ts.SyntaxKind.VariableStatement)) {
      if (st.getDeclarationKind() !== "const") continue;
      const ds = st.getDeclarations();
      const d = ds[0];
      if (ds.length !== 1 || d === undefined) continue;
      const nameNode = d.getNameNode();
      const init = d.getInitializer();
      if (!Node.isIdentifier(nameNode) || init === undefined) continue;
      const name = nameNode.getText();
      if (!name.startsWith("$") || skip.has(name)) continue;
      const fnOf = enclosingFunction(st);
      const refs = top
        .getDescendantsOfKind(ts.SyntaxKind.Identifier)
        .filter((r) => r !== nameNode && r.getText() === name && !memberName(r));
      const use = refs[0];
      if (refs.length !== 1 || use === undefined) continue;
      if (enclosingFunction(use) !== fnOf || use.getStart() < st.getEnd()) continue;
      // Not into a loop, a function, an arm or the right of a short circuit: there it would be made
      // another number of times, which the check refuses after a lift of the whole function.
      if (!evaluatedOnceThere(use, st.getParent())) continue;
      const parent = use.getParent();
      const bare =
        Node.isIdentifier(init) ||
        Node.isPropertyAccessExpression(init) ||
        Node.isElementAccessExpression(init) ||
        Node.isCallExpression(init) ||
        Node.isParenthesizedExpression(init) ||
        Node.isLiteralExpression(init) ||
        Node.isNoSubstitutionTemplateLiteral(init) ||
        Node.isTemplateExpression(init) ||
        Node.isArrayLiteralExpression(init) ||
        init.getKind() === ts.SyntaxKind.TrueKeyword ||
        init.getKind() === ts.SyntaxKind.FalseKeyword ||
        init.getKind() === ts.SyntaxKind.NullKeyword ||
        (parent !== undefined &&
          ((Node.isPropertyAssignment(parent) && parent.getInitializer() === use) ||
            (Node.isCallExpression(parent) && parent.getArguments().includes(use)) ||
            Node.isReturnStatement(parent) ||
            Node.isArrayLiteralExpression(parent) ||
            Node.isTemplateSpan(parent) ||
            (Node.isVariableDeclaration(parent) && parent.getInitializer() === use) ||
            Node.isParenthesizedExpression(parent)));
      if (Node.isObjectLiteralExpression(init) && !bare) continue;
      const value = bare ? init.getText() : `(${init.getText()})`;
      const all = `(${text});`;
      const edits = [
        { pos: use.getStart(), end: use.getEnd(), text: value },
        removal(all, st),
      ].sort((a, b) => b.pos - a.pos);
      let next = all;
      for (const e of edits) next = `${next.slice(0, e.pos)}${e.text}${next.slice(e.end)}`;
      text = next.slice(1, next.length - 2);
      moved.push(name);
      done = true;
      break;
    }
    if (!done) return { text, moved };
  }
  return { text, moved };
}

/** An emit refused because a function of the text about to be written is not its stored graph. */
export class LiftBackError extends Error {
  constructor(
    readonly fn: string,
    readonly reason: string,
  ) {
    super(`refused: ${fn} ${reason}`);
    this.name = "LiftBackError";
  }
}

/**
 * Checks the bytes about to be written against the stored graphs (#2348, steward 12-25 06:45):
 * each stored function, found in the text by its name, lifted with the names it reads that the
 * file assigns bound as `keptByLift` binds them, and with its operations chosen by its contract's
 * types as the shave chose them, must have its stored graph's identity. Throws LiftBackError
 * naming the first function that does not lift or lifts to another graph, or that the text does
 * not declare. Lifts are cached as the readable passes' are (`YAKCC_READABLE_CACHE`).
 */
export function liftBack(text: string, stored: readonly StoredFunction[]): void {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("written.ts", text, { overwrite: true });
  const assigned = assignedNames(file);
  for (const name of initializedAtStart(file)) assigned.delete(name);
  for (const s of stored) {
    const fns = declaredFunctions(file, s.name);
    if (fns.length === 0 && s.bound === true) continue;
    if (fns.length === 0)
      throw new LiftBackError(s.name, "is not declared as a function in the text");
    // Where two modules' loaders each declare the name, one of them is this function.
    let refusal: LiftBackError | undefined;
    for (const fn of fns) {
      try {
        liftsBack(fn, s, assigned);
        refusal = undefined;
        break;
      } catch (e) {
        if (!(e instanceof LiftBackError)) throw e;
        refusal ??= e;
      }
    }
    if (refusal !== undefined) throw refusal;
  }
}

/** Checks one declaration against a stored function, as liftBack does; throws LiftBackError. */
function liftsBack(fn: Node, s: StoredFunction, assigned: ReadonlySet<string>): void {
  // Read first with the names the file assigns as cells, each read where it stands, then alone, as
  // the shave lifted the function: a name it assigns through a `binding` (a module's `let` it counts
  // up), and a name only other code assigns free (Babel's `_typeof`, which reassigns itself). Read
  // alone, that free name's reads are not ordered against calls, as the stored graph does not order
  // them; the readable rewrites keep their order by their own checks, which read it as a cell.
  const cells = fileCells(fn, assigned);
  let refusal: LiftBackError | undefined;
  for (const read of cells.length === 0 ? [cells] : [cells, []]) {
    try {
      liftsBackWith(fn, s, read);
      return;
    } catch (e) {
      if (!(e instanceof LiftBackError)) throw e;
      refusal ??= e;
    }
  }
  if (refusal !== undefined) throw refusal;
}

function liftsBackWith(fn: Node, s: StoredFunction, cells: readonly string[]): void {
  {
    const atom = declarationAtom(fn, s.name, cells);
    if (atom === undefined) throw new LiftBackError(s.name, "is not a function the lift reads");
    const meaning = s.meaning;
    // The negations the emitter writes (`if (!c)`, DEC-EMIT-NEGATED-BRANCH-001) are undone on both
    // sides: one the source wrote is in the stored graph and is undone there too.
    // A name the function imports is read as free on both sides: the emitter links it to the
    // binding it names (its closure, checked where it runs), so the text declares no import.
    const undo: Undo = (g) =>
      undoNegatedBranches(
        literalTokensDropped(
          importsFree(
            moduleNamesFree(meaning !== undefined ? byMeaning(g, meaning) : g, s.graph, s.reads),
          ),
        ),
      );
    // A graph read from an older format: what the emitter's text of it lifts to, the same way.
    const emittedAs = (u: Undo, key: string): Set<string> | undefined =>
      s.emitted === undefined ? undefined : emittedIdentities(s, u, key);
    const want = graphIdentity(
      undoNegatedBranches(literalTokensDropped(importsFree(unlinked(s.graph)))).graph,
    );
    const text = withStoredParameters(moduleNamesRead(atom), s.name, s.graph);
    const key = `stored ${JSON.stringify(meaning ?? null)} imports free`;
    const got = liftedAs(text, undo, key, false);
    const wanted = emittedAs(undo, key);
    if (wanted !== undefined ? got !== undefined && wanted.has(got.id) : got?.id === want) return;
    // A graph stored as lifted, not with its contract's types applied (`yakcc emit-atom`, a
    // registry from before the shave applied them): the text lifted the same way.
    if (meaning !== undefined) {
      const plainUndo: Undo = (g) =>
        undoNegatedBranches(
          literalTokensDropped(importsFree(moduleNamesFree(g, s.graph, s.reads))),
        );
      const plain = liftedAs(text, plainUndo, "stored null imports free", false);
      const plainWanted = emittedAs(plainUndo, "stored null imports free");
      if (
        plainWanted !== undefined
          ? plain !== undefined && plainWanted.has(plain.id)
          : plain?.id === want
      )
        return;
    }
    if (got === undefined) throw new LiftBackError(s.name, "does not lift");
    if (wanted !== undefined)
      throw new LiftBackError(
        s.name,
        `lifts to graph ${got.id.slice(0, 12)}, not the graph the emitter's text of it lifts to (stored at an older format)`,
      );
    throw new LiftBackError(
      s.name,
      `lifts to graph ${got.id.slice(0, 12)}, not its stored graph ${want.slice(0, 12)}`,
    );
  }
}

/**
 * What the emitter's text (`emitted`) of an older-format stored function lifts to, each declaration
 * of its name read both ways liftsBack reads one (with the file's cells and alone), as liftsBackWith
 * lifts the text it checks. Kept per text, function and reading.
 */
function emittedIdentities(s: StoredFunction, undo: Undo, key: string): Set<string> {
  const text = s.emitted as string;
  const cacheKey = `${s.name}\u0000${key}\u0000${text}`;
  const hit = emittedCache.get(cacheKey);
  if (hit !== undefined) return hit;
  const out = new Set<string>();
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
  const assigned = assignedNames(file);
  for (const name of initializedAtStart(file)) assigned.delete(name);
  for (const fn of declaredFunctions(file, s.name)) {
    const cells = fileCells(fn, assigned);
    for (const read of cells.length === 0 ? [cells] : [cells, []]) {
      const atom = declarationAtom(fn, s.name, read);
      if (atom === undefined) continue;
      const lifted = liftedAs(
        withStoredParameters(moduleNamesRead(atom), s.name, s.graph),
        undo,
        key,
        false,
      );
      if (lifted !== undefined) out.add(lifted.id);
    }
  }
  if (emittedCache.size > 256) emittedCache.delete(emittedCache.keys().next().value as string);
  emittedCache.set(cacheKey, out);
  return out;
}
const emittedCache = new Map<string, Set<string>>();

/** The stored functions a text does not lift back to (liftBack), by name. */
function notLiftingBack(text: string, stored: readonly StoredFunction[]): Set<string> {
  const out = new Set<string>();
  for (const s of stored)
    try {
      liftBack(text, [s]);
    } catch (e) {
      if (!(e instanceof LiftBackError)) throw e;
      out.add(s.name);
    }
  return out;
}

/**
 * The stored statements (StoredStatement) the text writes that do not lift to their stored graphs,
 * each read as the shave reads a statement (liftsToStatement), keyed `statement <name>`; a statement the
 * text does not write as one binding of its name is not counted. Undefined where the text's
 * statements do not lift.
 */
function offStoredStatements(
  text: string,
  stored: readonly StoredFunction[],
  statements: readonly StoredStatement[],
): Set<string> | undefined {
  const out = new Set<string>();
  if (statements.length === 0) return out;
  const units = statementUnits(text, stored);
  if (units === undefined) return undefined;
  for (const s of statements) {
    const k = units.nodes.findIndex((n) => bindsOnly(n, s.name));
    if (k === -1) continue;
    if (!liftsToStatement(units.units[k] as string, s)) out.add(`statement ${s.name}`);
  }
  return out;
}

/**
 * A try statement written with the returns it was lifted from (#2348, tryReturnsWritten), where
 * that is what makes its function lift back to its stored graph: the emitter's `try` (#2124) writes
 * each block's completion to the statement's result, which lifts to a cell, not to the try
 * primitive's call. Taken where no function then fails to lift back that did before, and one that
 * failed does not: the stored graphs decide, not the rewrite.
 */
export function tryReturns(
  text: string,
  stored: readonly StoredFunction[],
  statements: readonly StoredStatement[] = [],
): string {
  const next = tryReturnsWritten(text);
  let before: Set<string> | undefined;
  // The functions that do not lift back to their stored graphs, and the module's statements that
  // do not lift to theirs (offStoredStatements); undefined where the text's statements do not lift.
  const failing = (t: string): Set<string> | undefined => {
    const off = offStoredStatements(t, stored, statements);
    return off === undefined ? undefined : new Set([...notLiftingBack(t, stored), ...off]);
  };
  const better = (candidate: string): boolean => {
    before ??= failing(text) ?? new Set();
    if (before.size === 0) return false;
    const after = failing(candidate);
    if (after === undefined) return false;
    const was = before;
    return ![...after].some((n) => !was.has(n)) && after.size < was.size;
  };
  if (next !== text && better(next)) return next;
  // The emitter's own text (lane:c's fetch ladder, rung 3): each value the dispatch reads named on
  // its own line, put where it is read first (tryValuesInlined), and a join an `if` returns written
  // as its returns (earlyReturns, the same statement), so the try reaches its function's end; taken
  // only with the try written.
  const values = tryValuesInlined(text);
  const inlined =
    values === text
      ? text
      : earlyReturns(
          new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } }),
          values,
        );
  if (inlined === text) return text;
  const written = tryReturnsWritten(inlined);
  return written !== inlined && better(written) ? written : text;
}

/**
 * The readable text with each function that does not lift back to its stored graph (liftBack)
 * written as the emitter wrote it (#2348, the steward 12-25 07:40): the check is against the stored
 * graph, at the end, and a function whose rewrites drifted has them undone, taken whole from the
 * emitter's text where that lifts back. The functions so undone are named.
 */
export function undoDrift(
  text: string,
  emitted: string,
  stored: readonly StoredFunction[],
): { readonly text: string; readonly undone: readonly string[] } {
  const failing = notLiftingBack(text, stored);
  if (failing.size === 0) return { text, undone: [] };
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const now = project.createSourceFile("written.ts", text, { overwrite: true });
  const was = project.createSourceFile("emitted.ts", emitted, { overwrite: true });
  const fine = notLiftingBack(emitted, stored);
  const edits: TextEdit[] = [];
  const undone: string[] = [];
  for (const name of failing) {
    if (fine.has(name)) continue;
    // The whole function, its parameters with it: the emitter's body reads the emitter's names.
    const a = declaredFunction(now, name);
    const b = declaredFunction(was, name);
    if (a === undefined || b === undefined) continue;
    edits.push({ pos: a.getStart(), end: a.getEnd(), text: b.getText() });
    undone.push(name);
  }
  if (edits.length === 0) return { text, undone: [] };
  const next = edited(text, 0, edits);
  // Taken where nothing that lifted back no longer does.
  const after = notLiftingBack(next, stored);
  if ([...after].some((n) => !failing.has(n))) return { text, undone: [] };
  return { text: next, undone: undone.filter((n) => !after.has(n)) };
}

/**
 * The module's statements of a text, apart from its stored functions (#2348, the steward 12-25
 * 07:40 item 2): the whole text lifted as one atom, each stored function written with no parameters
 * and an empty body (each is checked on its own against its stored graph, liftBack). Undefined
 * where it does not lift.
 */
function statementsIdentity(text: string, stored: readonly StoredFunction[]): string | undefined {
  const erased = erasedStatements(text, stored);
  if (erased === undefined) return undefined;
  try {
    return graphIdentity(undoNegatedBranches(liftAtom(flatAtom(erased))).graph);
  } catch {
    return undefined;
  }
}

/**
 * The stored statements whose statement, read alone as the shave reads it (statementReads), lifts
 * to the stored graph in the emitter's text and not in the written one, or is not written.
 */
function statementsLeavingStored(
  written: string,
  emitted: string,
  stored: readonly StoredFunction[],
  statements: readonly StoredStatement[],
): string[] {
  if (statements.length === 0) return [];
  const before = statementUnits(emitted, stored);
  if (before === undefined) return [];
  const after = statementUnits(written, stored);
  const asStored = (
    units: { units: string[]; nodes: Node[] } | undefined,
    s: StoredStatement,
  ): boolean => {
    const k = units === undefined ? -1 : units.nodes.findIndex((n) => bindsOnly(n, s.name));
    return k !== -1 && liftsToStatement(units?.units[k] as string, s);
  };
  // `let x;`, which the emitter assigns in a statement of its own after it (as `exports.x = …;` is
  // stored apart from `let x;`), written as one `let x = v;`: no one stored statement is that text,
  // and the two are checked together, as the module's statements (below).
  const joined = (s: StoredStatement): boolean => {
    const d = before.nodes.find((n) => bindsOnly(n, s.name));
    const w = after?.nodes.find((n) => bindsOnly(n, s.name));
    if (d === undefined || w === undefined) return false;
    if (!Node.isVariableStatement(d) || d.getDeclarations()[0]?.getInitializer() !== undefined)
      return false;
    if (!Node.isVariableStatement(w) || w.getDeclarations()[0]?.getInitializer() === undefined)
      return false;
    return before.nodes.some((n) => {
      if (!Node.isExpressionStatement(n)) return false;
      const e = n.getExpression();
      return (
        Node.isBinaryExpression(e) &&
        e.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
        e.getLeft().getText() === s.name
      );
    });
  };
  return statements
    .filter((s) => asStored(before, s) && !asStored(after, s) && !joined(s))
    .map((s) => s.name);
}

/** Whether a statement binds exactly the one name: `const x = …;` or `function x() {}`. */
function bindsOnly(n: Node, name: string): boolean {
  if (Node.isFunctionDeclaration(n)) return n.getName() === name;
  if (!Node.isVariableStatement(n)) return false;
  const ds = n.getDeclarations();
  return ds.length === 1 && ds[0]?.getName() === name;
}

/**
 * Whether a statement lifts to the stored one as the shave reads a statement: its text alone, or
 * followed by `void 0;` as a statement whose value is a function is read (unitGraph), each with the
 * operations its types choose where it has them (byMeaning).
 */
function liftsToStatement(unit: string, s: StoredStatement): boolean {
  const id = storedIdentity(s);
  for (const g of [shaveRead(unit), unitGraph(unit)]) {
    if (g === undefined) continue;
    if (graphIdentity(g) === id) return true;
    if (s.meaning === undefined) continue;
    try {
      if (graphIdentity(byMeaning(g, s.meaning)) === id) return true;
    } catch {
      // A reading its types do not apply to is not this one.
    }
  }
  return false;
}

/** A statement's text lifted alone (program.ts moduleOf), or undefined where it does not lift. */
function shaveRead(unit: string): DucGraph | undefined {
  try {
    return liftAtom(unit.replace(/^export (default )?/, ""));
  } catch {
    return undefined;
  }
}

/** A stored statement's identity, computed once. */
const storedIdentities = new WeakMap<StoredStatement, string>();
function storedIdentity(s: StoredStatement): string {
  let id = storedIdentities.get(s);
  if (id === undefined) {
    id = graphIdentity(s.graph);
    storedIdentities.set(s, id);
  }
  return id;
}

/**
 * The module's statements of a text, each as the shave reads one (program.ts lifts each module
 * statement alone): each stored function written without parameters or body (liftBack checks
 * it), the types erased, and a block of statements (a module run as a block where it first runs)
 * read as its own statements. Undefined where the text does not parse as written.
 */
function statementUnits(
  text: string,
  stored: readonly StoredFunction[],
): { units: string[]; nodes: Node[] } | undefined {
  const erased = erasedStatements(text, stored);
  if (erased === undefined) return undefined;
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const js = project.createSourceFile("erased.js", erased, { overwrite: true });
  const units: string[] = [];
  const nodes: Node[] = [];
  const add = (sts: readonly Node[]): void => {
    for (const st of sts)
      if (Node.isBlock(st)) add(st.getStatements());
      else if (!Node.isEmptyStatement(st)) {
        units.push(st.getText());
        nodes.push(st);
      }
  };
  add(js.getStatements());
  return { units, nodes };
}

/** The text with each stored function written without parameters or body, its types erased. */
function erasedStatements(text: string, stored: readonly StoredFunction[]): string | undefined {
  const marked = primitivesMarked(text);
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("written.ts", marked, { overwrite: true });
  const edits: TextEdit[] = [];
  for (const s of stored) {
    // Its parameters with its body: both are checked with the function (`--strict` writes `: any`
    // on a parameter the lift reads as a primitive, which liftBack reads as the stored graph has it).
    const fn = declaredFunction(file, s.name);
    if (fn === undefined) continue;
    const open = fn.getFirstChildByKind(ts.SyntaxKind.OpenParenToken);
    if (Node.isFunctionDeclaration(fn) || Node.isFunctionExpression(fn)) {
      const body = fn.getBody();
      if (open !== undefined && body !== undefined)
        edits.push({ pos: open.getStart(), end: body.getEnd(), text: "() {}" });
    } else if (Node.isArrowFunction(fn))
      edits.push({ pos: fn.getStart(), end: fn.getEnd(), text: "() => {}" });
  }
  try {
    // Read with its types erased (`--strict`'s annotations and `as any` are types only), by
    // TypeScript's own transpiler, comments kept: a parameter's primitive mark is one.
    return ts.transpileModule(edited(marked, 0, edits), {
      compilerOptions: {
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        removeComments: false,
      },
    }).outputText;
  } catch {
    return undefined;
  }
}

/** A unit's graph, lifted alone as the shave lifts a statement, with N undone; or undefined. */
function unitGraph(unit: string): DucGraph | undefined {
  if (unitGraphs.has(unit)) return unitGraphs.get(unit);
  let g: DucGraph | undefined;
  try {
    g = undoNegatedBranches(liftAtom(flatAtom(unit))).graph;
  } catch {
    g = undefined;
  }
  unitGraphs.set(unit, g);
  return g;
}

/** The units lifted during one statementsLiftBack, by text (the groups try a unit many times). */
const unitGraphs = new Map<string, DucGraph | undefined>();

/** A file's identifiers by name, made once a file. */
const identifiersByName = new WeakMap<Node, Map<string, Node[]>>();

function unitIdentity(unit: string): string | undefined {
  const g = unitGraph(unit);
  return g === undefined ? undefined : graphIdentity(g);
}

/** The names a graph's atom declares at its top level. */
function declaredNames(g: DucGraph): string[] {
  return g.nodes.flatMap((n) =>
    n.label?.startsWith(DECLARES) === true
      ? (JSON.parse(n.label.slice(DECLARES.length)) as string[])
      : [],
  );
}

/** The graph with `names` left out of what its atom declares (each with its value). */
function withoutDeclared(g: DucGraph, names: ReadonlySet<string>): DucGraph {
  if (names.size === 0) return g;
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      if (n.label?.startsWith(DECLARES) !== true) return n;
      const declared = JSON.parse(n.label.slice(DECLARES.length)) as string[];
      const keep = declared.map((d) => !names.has(d));
      return {
        ...n,
        label: `${DECLARES}${JSON.stringify(declared.filter((_, k) => keep[k]))}`,
        inputs: n.inputs.filter((_, k) => keep[k]),
      };
    }),
  };
}

/**
 * Whether one of `run` declares `name` with `const` or `let`, and every reference to that binding
 * in its file is in `run`.
 */
function onlyReadIn(name: string, run: readonly Node[]): boolean {
  const inRun = (n: Node): boolean =>
    run.some((r) => r.getStart() <= n.getStart() && n.getEnd() <= r.getEnd());
  for (const st of run) {
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() === "var") continue;
    const decl = st.getDeclarations().find((d) => d.getName() === name);
    const symbol = decl?.getNameNode().getSymbol();
    if (symbol === undefined) continue;
    const file = st.getSourceFile();
    let byName = identifiersByName.get(file);
    if (byName === undefined) {
      byName = new Map();
      for (const id of file.getDescendantsOfKind(ts.SyntaxKind.Identifier))
        byName.set(id.getText(), [...(byName.get(id.getText()) ?? []), id]);
      identifiersByName.set(file, byName);
    }
    return (byName.get(name) ?? []).filter((id) => id.getSymbol() === symbol).every(inRun);
  }
  return false;
}

/**
 * A module binding given its value once, at load, written `const X = value;` (the steward's read of
 * 12-27 07:45, #1667, second item): the emitter declares such a binding and assigns it in the next
 * statement (`let X;` then `X = value;`, or a block that ends `X = value;`, `const t = value; X = t;`
 * in it, the block's only other statement). Taken where nothing else in the file assigns it, and
 * where the module's statements still lift back, read with the stated undo (constsAsLets), and no
 * function stops lifting back.
 */
export function constAtLoad(
  text: string,
  emitted: string,
  stored: readonly StoredFunction[],
): string {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("written.ts", text, { overwrite: true });
  const writes = new Map<string, number>();
  file.forEachDescendant((n) => {
    if (Node.isBinaryExpression(n)) {
      const op = n.getOperatorToken().getKind();
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) {
        const l = n.getLeft();
        const name = Node.isIdentifier(l) ? l.getText() : undefined;
        // A destructuring write counts as many as it might: never once.
        if (name !== undefined) writes.set(name, (writes.get(name) ?? 0) + 1);
        else
          for (const id of l.getDescendantsOfKind(ts.SyntaxKind.Identifier))
            writes.set(id.getText(), 2);
      }
    } else if (Node.isPrefixUnaryExpression(n) || Node.isPostfixUnaryExpression(n)) {
      const id = n.getOperand();
      if (Node.isIdentifier(id)) writes.set(id.getText(), 2);
    } else if (Node.isForInStatement(n) || Node.isForOfStatement(n)) {
      const init = n.getInitializer();
      if (Node.isIdentifier(init)) writes.set(init.getText(), 2);
      else if (!Node.isVariableDeclarationList(init))
        for (const id of init.getDescendantsOfKind(ts.SyntaxKind.Identifier))
          writes.set(id.getText(), 2);
    }
  });
  const assignment = (st: Node | undefined, name: string): Node | undefined => {
    if (!Node.isExpressionStatement(st)) return undefined;
    const e = st.getExpression();
    return Node.isBinaryExpression(e) &&
      e.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
      Node.isIdentifier(e.getLeft()) &&
      e.getLeft().getText() === name
      ? e.getRight()
      : undefined;
  };
  const edits: TextEdit[] = [];
  const sts = file.getStatements();
  sts.forEach((st, i) => {
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "let") return;
    const [d, ...more] = st.getDeclarations();
    if (d === undefined || more.length > 0 || d.getInitializer() !== undefined) return;
    if (!Node.isIdentifier(d.getNameNode())) return;
    const name = d.getName();
    if (writes.get(name) !== 1) return;
    const next = sts[i + 1];
    const carried = carriedFunction(sts, i, name, assignment, new Set(writes.keys()));
    if (carried !== undefined) {
      edits.push(carried);
      return;
    }
    let value: Node | undefined = assignment(next, name);
    if (value === undefined && Node.isBlock(next)) {
      const inner = next.getStatements();
      if (inner.length === 1) value = assignment(inner[0], name);
      else if (inner.length === 2 && Node.isVariableStatement(inner[0])) {
        const [t, ...others] = (inner[0] as VariableStatement).getDeclarations();
        const v = assignment(inner[1], name);
        if (
          t !== undefined &&
          others.length === 0 &&
          (inner[0] as VariableStatement).getDeclarationKind() === "const" &&
          Node.isIdentifier(t.getNameNode()) &&
          t.getInitializer() !== undefined &&
          v !== undefined &&
          Node.isIdentifier(v) &&
          v.getText() === t.getName()
        )
          value = t.getInitializer();
      }
    }
    if (value === undefined || next === undefined) return;
    const type = d.getTypeNode();
    edits.push({
      pos: st.getStart(),
      end: next.getEnd(),
      text: `${st.hasExportKeyword() ? "export " : ""}const ${name}${type !== undefined ? `: ${type.getText()}` : ""} = ${value.getText()};`,
    });
  });
  if (edits.length === 0) return text;
  const next = edited(text, 0, edits);
  try {
    statementsLiftBack(next, emitted, stored);
  } catch (e) {
    if (!(e instanceof LiftBackError)) throw e;
    return text;
  }
  const before = notLiftingBack(text, stored);

  return [...notLiftingBack(next, stored)].every((n) => before.has(n)) ? next : text;
}

/**
 * A function that reads itself by its own name, as the emitter carries it out of its block (#1667
 * 12-29, magic-bytes' `createComplexNode`): `let C; { const f = <function>; C = f; }` then
 * `let f = C;` (or `const`), the block's only statements, written `const f = <function>;`, whose own reads of
 * `f` are of that `const`, as in the source. The edit, from `let C;` to the `const f = C;` after the
 * block, or undefined where the three statements are not of that shape.
 */
function carriedFunction(
  sts: readonly Node[],
  i: number,
  carrier: string,
  assignment: (st: Node | undefined, name: string) => Node | undefined,
  written: ReadonlySet<string> = new Set(),
): TextEdit | undefined {
  const [block, after] = [sts[i + 1], sts[i + 2]];
  if (!/^__yakccDeclared\d+$/.test(carrier) || !Node.isBlock(block)) return undefined;
  if (!Node.isVariableStatement(after) || after.getDeclarationKind() === "var") return undefined;
  const inner = block.getStatements();
  if (inner.length < 2 || inner.length > 3 || !Node.isVariableStatement(inner[0])) return undefined;
  const made = inner[0] as VariableStatement;
  const [f, ...others] = made.getDeclarations();
  const value = f?.getInitializer();
  if (f === undefined || others.length > 0 || made.getDeclarationKind() !== "const")
    return undefined;
  if (!Node.isIdentifier(f.getNameNode()) || value === undefined) return undefined;
  if (!Node.isArrowFunction(value) && !Node.isFunctionExpression(value)) return undefined;
  // `C = f;`, or through the emitter's one temporary, `const $v = f; C = $v;`.
  let given = assignment(inner[inner.length - 1], carrier);
  if (inner.length === 3) {
    const held = Node.isVariableStatement(inner[1])
      ? (inner[1] as VariableStatement).getDeclarations()
      : [];
    const v = held.length === 1 ? held[0]?.getInitializer() : undefined;
    if (!Node.isIdentifier(v) || v.getText() !== f.getName()) return undefined;
    if (!Node.isIdentifier(given) || given.getText() !== held[0]?.getName()) return undefined;
    given = v;
  }
  if (!Node.isIdentifier(given) || given.getText() !== f.getName()) return undefined;
  // Written nowhere else: as a `const`, a write would throw.
  if (written.has(f.getName())) return undefined;
  const [g, ...more] = after.getDeclarations();
  const read = g?.getInitializer();
  if (g === undefined || more.length > 0 || g.getName() !== f.getName()) return undefined;
  if (!Node.isIdentifier(read) || read.getText() !== carrier) return undefined;
  const type = g.getTypeNode() ?? f.getTypeNode();
  return {
    pos: sts[i]?.getStart() ?? 0,
    end: after.getEnd(),
    text: `${after.hasExportKeyword() ? "export " : ""}const ${f.getName()}${type !== undefined ? `: ${type.getText()}` : ""} = ${value.getText()};`,
  };
}

/**
 * The names the emitter carries out of their blocks, each with its carrier and the keyword it
 * declares the name with: `let C;`, a block, then `let f = C;` (or `const`) gives f → [C, let].
 */
function carriersOf(text: string): Map<string, readonly [string, string]> {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
  const sts = file.getStatements();
  const out = new Map<string, readonly [string, string]>();
  sts.forEach((st, i) => {
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "let") return;
    const [d, ...more] = st.getDeclarations();
    if (d === undefined || more.length > 0 || d.getInitializer() !== undefined) return;
    if (!/^__yakccDeclared\d+$/.test(d.getName()) || !Node.isBlock(sts[i + 1])) return;
    const after = sts[i + 2];
    if (!Node.isVariableStatement(after)) return;
    const [g, ...others] = after.getDeclarations();
    const read = g?.getInitializer();
    if (g === undefined || others.length > 0 || !Node.isIdentifier(read)) return;
    if (read.getText() === d.getName())
      out.set(g.getName(), [d.getName(), after.getDeclarationKind()]);
  });
  return out;
}

/**
 * A function bound to a `const` that reads that binding in its body (deep-object-diff's
 * `addedDiff`, which calls itself from the callback it passes to `reduce`), written to read it once
 * as its body starts, `const <self> = f;`, each read in the body (in a function inside it too) a
 * read of `<self>`. The emitter writes the function's capture of its own binding that way, while
 * the readable text, as the source, reads it where it calls it; inside a closure the lift reads the
 * binding the closure captures and not the value. The two are the same program: evaluating
 * `const f = <function>` creates the function without running it and then binds `f`, which nothing
 * changes after, so whenever the body runs `f` is bound to that function. Only for the statements
 * check; where the body declares the name again (a parameter, a local), it is left as written.
 */
function selfReadsAtEntry(text: string): string {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("self.ts", text, { overwrite: true });
  const edits: TextEdit[] = [];
  for (const d of file.getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)) {
    const list = d.getParent();
    if (!Node.isVariableDeclarationList(list) || list.getDeclarationKind() !== "const") continue;
    if (!Node.isIdentifier(d.getNameNode())) continue;
    const fn = d.getInitializer();
    if (fn === undefined || !(Node.isArrowFunction(fn) || Node.isFunctionExpression(fn))) continue;
    const body = fn.getBody();
    if (body === undefined || !Node.isBlock(body)) continue;
    const name = d.getName();
    const ids = body
      .getDescendantsOfKind(ts.SyntaxKind.Identifier)
      .filter((i) => i.getText() === name);
    if (ids.length === 0) continue;
    // Declared again inside (a parameter, a local, a property name or key): left as written.
    const declares =
      fn.getParameters().some((p) => p.getName() === name) ||
      ids.some((i) => {
        const p = i.getParent();
        return (
          (Node.isVariableDeclaration(p) && p.getNameNode() === i) ||
          (Node.isParameterDeclaration(p) && p.getNameNode() === i) ||
          (Node.isFunctionDeclaration(p) && p.getNameNode() === i) ||
          Node.isBindingElement(p) ||
          (Node.isPropertyAccessExpression(p) && p.getNameNode() === i) ||
          (Node.isPropertyAssignment(p) && p.getNameNode() === i) ||
          Node.isShorthandPropertyAssignment(p) ||
          (Node.isBinaryExpression(p) &&
            p.getLeft() === i &&
            p.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken)
        );
      });
    if (declares) continue;
    const self = `__yk_self_${name}`;
    const open = body.getFirstChildByKind(ts.SyntaxKind.OpenBraceToken);
    if (open === undefined) continue;
    edits.push({ pos: open.getEnd(), end: open.getEnd(), text: `\nconst ${self} = ${name};` });
    for (const i of ids) edits.push({ pos: i.getStart(), end: i.getEnd(), text: self });
  }
  return edits.length === 0 ? text : edited(text, 0, edits);
}

/**
 * carriedFunction's undo: each top-level `const f = <function>;` whose name the emitter carried,
 * written as the emitter writes it, `let C;`, then `{ const f = <function>; C = f; }`, then
 * `let f = C;` (or `const`, as the emitter declared it).
 */
function functionsCarried(
  text: string,
  carriers: ReadonlyMap<string, readonly [string, string]>,
): string {
  if (carriers.size === 0) return text;
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("written.ts", text, { overwrite: true });
  const declared = new Set(
    file
      .getStatements()
      .flatMap((st) =>
        Node.isVariableStatement(st) ? st.getDeclarations().map((d) => d.getName()) : [],
      ),
  );
  const edits: TextEdit[] = [];
  for (const st of file.getStatements()) {
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "const") continue;
    const [d, ...more] = st.getDeclarations();
    const value = d?.getInitializer();
    if (d === undefined || more.length > 0 || value === undefined) continue;
    if (!Node.isArrowFunction(value) && !Node.isFunctionExpression(value)) continue;
    const [carrier, kind] = carriers.get(d.getName()) ?? [];
    if (carrier === undefined || declared.has(carrier)) continue;
    const type = d.getTypeNode();
    const typed = type !== undefined ? `: ${type.getText()}` : "";
    edits.push({
      pos: st.getStart(),
      end: st.getEnd(),
      text: `let ${carrier};\n{\n  const ${d.getName()}${typed} = ${value.getText()};\n  ${carrier} = ${d.getName()};\n}\n${st.hasExportKeyword() ? "export " : ""}${kind} ${d.getName()} = ${carrier};`,
    });
  }
  return edits.length === 0 ? text : edited(text, 0, edits);
}

/** The names the text declares at its top level with `let` and no value (`let X;`). */
function declaredUnset(text: string): Set<string> {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("emitted.ts", text, { overwrite: true });
  const out = new Set<string>();
  for (const st of file.getStatements())
    if (Node.isVariableStatement(st) && st.getDeclarationKind() === "let")
      for (const d of st.getDeclarations())
        if (d.getInitializer() === undefined && Node.isIdentifier(d.getNameNode()))
          out.add(d.getName());
  return out;
}

/**
 * constAtLoad's undo: each top-level `const X = value;` whose name is in `names` (bindings the
 * emitter declared with no value) written as the emitter writes it, `let X;` then `X = value;`.
 */
function constsAsLets(text: string, names: ReadonlySet<string>): string {
  if (names.size === 0) return text;
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("written.ts", text, { overwrite: true });
  // A name the text assigns anywhere is not undone: written `const`, the assignment throws, which
  // the emitter's `let` would not.
  const assigned = assignedNames(file);
  const edits: TextEdit[] = [];
  for (const st of file.getStatements()) {
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "const") continue;
    const [d, ...more] = st.getDeclarations();
    const value = d?.getInitializer();
    if (d === undefined || more.length > 0 || value === undefined) continue;
    if (!Node.isIdentifier(d.getNameNode()) || !names.has(d.getName())) continue;
    if (assigned.has(d.getName())) continue;
    const type = d.getTypeNode();
    const exported = st.hasExportKeyword() ? "export " : "";
    edits.push({
      pos: st.getStart(),
      end: st.getEnd(),
      text: `${exported}let ${d.getName()}${type !== undefined ? `: ${type.getText()}` : ""};\n${d.getName()} = ${value.getText()};`,
    });
  }
  return edits.length === 0 ? text : edited(text, 0, edits);
}

/**
 * Checks the module's statements of the text about to be written (statementsIdentity) against the
 * emitter's text, whose statements are written from the stored ones: the readable rewrites change
 * no statement's graph. Read as one atom, a module's binding another statement writes is a cell,
 * so the check is stricter than the shave's statement by statement. Throws LiftBackError.
 */
export function statementsLiftBack(
  written: string,
  emitted: string,
  stored: readonly StoredFunction[],
  statements: readonly StoredStatement[] = [],
): void {
  // A statement the emitter writes so that it lifts to its stored statement is written so still
  // (the steward, #1667 01-02 03:30): criterion 6a's claim that a text lifts back to what the shave
  // stored is checked for a module's statements, not only against the emitter's own text.
  for (const name of statementsLeavingStored(written, emitted, stored, statements))
    throw new LiftBackError(
      `statement ${name}`,
      "lifts to its stored statement as the emitter wrote it, and not as written",
    );
  let text = written;
  // Read as one atom first: the module's bindings are its own, and one another statement writes
  // is a cell. Where that gives the emitter's graph, the statements are the same.
  const flat = statementsIdentity(emitted, stored);
  if (flat === undefined)
    throw new LiftBackError("the module's statements", "do not lift as the emitter wrote them");
  // A binding the emitter declared and gave its value at load, written `const` (constAtLoad), is
  // read as the emitter wrote it: declared, then assigned.
  text = constsAsLets(text, declaredUnset(emitted));
  // A function carried out of its block, written `const f = <function>;` (carriedFunction), is read
  // as the emitter wrote it, in its block.
  text = functionsCarried(text, carriersOf(emitted));
  // A function's reads of its own `const` binding, read once as its body starts, as the emitter
  // writes the capture (selfReadsAtEntry).
  text = selfReadsAtEntry(text);
  if (statementsIdentity(text, stored) === flat) return;
  // Else read as the shave read them, each statement alone (what it reads of another statement a
  // free name). Either reading is the lifter's exact one, so the same graph under either is the
  // same behaviour.
  unitGraphs.clear();
  try {
    statementsAlone(emitted, text, stored);
  } finally {
    unitGraphs.clear();
  }
}

/** The statements of two texts compared as the shave read them, each alone (statementsLiftBack). */
function statementsAlone(emitted: string, text: string, stored: readonly StoredFunction[]): void {
  const wu = statementUnits(emitted, stored);
  const gu = statementUnits(text, stored);
  if (wu === undefined || gu === undefined)
    throw new LiftBackError("the module's statements", "do not lift");
  const [want, got] = [wu.units, gu.units];
  // The statements the two texts write alike are the same; each run between them is compared as
  // the shave reads statements: one by one where both write as many, else the run lifted as one
  // atom (a statement the readable text wrote into its one use is read with that use).
  for (const [w, g, from] of differingRuns(want, got)) {
    const nodes = wu.nodes.slice(from, from + w.length);
    if (inGroups(w, nodes, g) || runAgrees(w, nodes, g)) continue;
    throw new LiftBackError(
      `the module's statements (${firstLine(g[0] ?? w[0] ?? "")})`,
      "lift to another graph than the emitter's, read as one atom and statement by statement",
    );
  }
}

/**
 * Whether the emitter's statements `w` (`nodes` in its text) lift as the readable `g` do, each
 * side as one atom, as the shave reads statements. Left out of the emitter's side: a binding it
 * declares that the readable side does not and that nothing outside `w` reads (the emitter's own
 * temporary, written into its one use, which no stored part has), and a `const x = y;` copy that
 * nothing reads (an unread value: reading a name does nothing).
 */
function runAgrees(w: readonly string[], nodes: readonly Node[], g: readonly string[]): boolean {
  const unread = (n: Node): boolean => {
    if (!Node.isVariableStatement(n) || n.getDeclarationKind() !== "const") return false;
    const [d, ...more] = n.getDeclarations();
    return (
      d !== undefined &&
      more.length === 0 &&
      Node.isIdentifier(d.getNameNode()) &&
      d.getInitializer() !== undefined &&
      Node.isIdentifier(d.getInitializer() as Node) &&
      onlyReadIn(d.getName(), [n])
    );
  };
  const kept = w.filter((_, k) => !unread(nodes[k] as Node));
  const gg = unitGraph(g.join("\n"));
  const wg = unitGraph(kept.join("\n"));
  if (gg === undefined || wg === undefined) return false;
  const declared = new Set(declaredNames(gg));
  const inlined = new Set(
    declaredNames(wg).filter((name) => !declared.has(name) && onlyReadIn(name, nodes)),
  );
  return graphIdentity(withoutDeclared(wg, inlined)) === graphIdentity(gg);
}

/**
 * Whether each readable statement of `g`, in order, lifts as a group of the emitter's statements
 * next to each other in `w` does (runAgrees): a statement the readable text wrote as one, from the
 * emitter's temporaries, read with them alone.
 */
function inGroups(w: readonly string[], nodes: readonly Node[], g: readonly string[]): boolean {
  const memo = new Map<string, boolean>();
  const from = (i: number, k: number): boolean => {
    if (i === w.length || k === g.length) return i === w.length && k === g.length;
    const key = `${i},${k}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let ok = false;
    for (let n = 1; !ok && n <= 6 && i + n <= w.length; n++)
      ok =
        runAgrees(w.slice(i, i + n), nodes.slice(i, i + n), [g[k] as string]) && from(i + n, k + 1);
    memo.set(key, ok);
    return ok;
  };
  return from(0, 0);
}

/**
 * The runs of statements two lists write differently, between the longest common subsequence of
 * statements written alike: [the emitter's run, the readable text's run, where the emitter's run
 * starts], in order.
 */
function differingRuns(a: readonly string[], b: readonly string[]): [string[], string[], number][] {
  const [n, m] = [a.length, b.length];
  const len = new Int32Array((n + 1) * (m + 1));
  const at = (i: number, j: number): number => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      len[at(i, j)] =
        a[i] === b[j]
          ? (len[at(i + 1, j + 1)] as number) + 1
          : Math.max(len[at(i + 1, j)] as number, len[at(i, j + 1)] as number);
  const runs: [string[], string[], number][] = [];
  let run: [string[], string[], number] = [[], [], 0];
  let [i, j] = [0, 0];
  const close = (): void => {
    if (run[0].length > 0 || run[1].length > 0) runs.push(run);
    run = [[], [], 0];
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      close();
      i++;
      j++;
    } else if (
      j >= m ||
      (i < n && (len[at(i + 1, j)] as number) >= (len[at(i, j + 1)] as number))
    ) {
      if (run[0].length === 0) run[2] = i;
      run[0].push(a[i++] as string);
    } else run[1].push(b[j++] as string);
  }
  close();
  return runs;
}

const firstLine = (t: string): string => {
  const l = t.split("\n")[0] ?? "";
  return l.length > 60 ? `${l.slice(0, 57)}...` : l;
};

/**
 * The readable text, or where its module statements drifted (statementsLiftBack), the emitter's text
 * with each stored function taken from the readable one: the statements as the emitter wrote them,
 * the functions as readable as they lift back. The emitter's text where that does not lift back.
 */
export function keepStatements(
  text: string,
  emitted: string,
  stored: readonly StoredFunction[],
): string {
  // The statements lift back, and no function the emitter's text lifts back to its stored graph
  // stops doing so (one neither text lifts back is not this check's to decide).
  const unverified = notLiftingBack(emitted, stored);
  const passes = (t: string): boolean => {
    try {
      statementsLiftBack(t, emitted, stored);
    } catch (e) {
      if (!(e instanceof LiftBackError)) throw e;
      return false;
    }
    return [...notLiftingBack(t, stored)].every((n) => unverified.has(n));
  };
  if (passes(text)) return text;
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const now = project.createSourceFile("written.ts", text, { overwrite: true });
  const was = project.createSourceFile("emitted.ts", emitted, { overwrite: true });
  const edits: TextEdit[] = [];
  for (const s of stored) {
    const a = declaredFunction(now, s.name);
    const b = declaredFunction(was, s.name);
    if (a !== undefined && b !== undefined)
      edits.push({ pos: b.getStart(), end: b.getEnd(), text: a.getText() });
  }
  let next = edited(emitted, 0, edits);
  if (!passes(next)) return emitted;
  // Then each other function the module binds (a statement's, read where it is bound), taken from
  // the readable text one at a time, where the statements still lift back with it.
  const storedNames = new Set(stored.map((s) => s.name));
  for (const name of boundFunctionNames(was)) {
    if (storedNames.has(name)) continue;
    const base = project.createSourceFile("next.ts", next, { overwrite: true });
    const a = declaredFunction(now, name);
    const b = declaredFunction(base, name);
    if (a === undefined || b === undefined || a.getText() === b.getText()) continue;
    const tried = edited(next, 0, [{ pos: b.getStart(), end: b.getEnd(), text: a.getText() }]);
    if (passes(tried)) next = tried;
  }
  return next;
}

/**
 * The names a file's module statements bind to a function, in order: its top-level statements', and
 * those of each block a module not written flat runs as (deep-object-diff's `addedDiff`, bound in
 * the block of the module that `detailed.js` requires), not those inside a function.
 */
function boundFunctionNames(file: SourceFile): string[] {
  const out: string[] = [];
  const visit = (statements: readonly Node[]): void => {
    for (const st of statements) {
      if (Node.isBlock(st)) visit(st.getStatements());
      if (Node.isFunctionDeclaration(st)) {
        const n = st.getName();
        if (n !== undefined) out.push(n);
      }
      if (Node.isVariableStatement(st))
        for (const d of st.getDeclarations()) {
          const init = d.getInitializer();
          if (init !== undefined && (Node.isArrowFunction(init) || Node.isFunctionExpression(init)))
            out.push(d.getName());
        }
    }
  };
  visit(file.getStatements());
  return out;
}

/**
 * A function the file binds to `name` as the atom the shave lifted, a declaration of `name`: a
 * function expression as the declaration it is the value of, an arrow as a function whose body is
 * the arrow's (the lift reads neither `this` nor `arguments` of an arrow, which a function that
 * reads them would change: such an arrow is not checked here but refused). With the cells
 * `functionAtomIn` binds around it.
 */
function declarationAtom(fn: Node, name: string, cells: readonly string[]): string | undefined {
  let decl: string;
  if (Node.isFunctionDeclaration(fn)) decl = fn.getText().replace(/^export\s+(default\s+)?/, "");
  else if (Node.isFunctionExpression(fn)) {
    if (fn.getName() !== undefined) return undefined;
    const head = `${fn.isAsync() ? "async " : ""}function${fn.isGenerator() ? "*" : ""} ${name}`;
    const params = fn.getFirstChildByKind(ts.SyntaxKind.OpenParenToken);
    if (params === undefined) return undefined;
    decl = head + fn.getText().slice(params.getStart() - fn.getStart());
  } else if (Node.isArrowFunction(fn)) {
    if (
      fn.getFirstDescendant(
        (n) =>
          n.getKind() === ts.SyntaxKind.ThisKeyword ||
          (Node.isIdentifier(n) && n.getText() === "arguments"),
      ) !== undefined
    )
      return undefined;
    const open = fn.getFirstChildByKind(ts.SyntaxKind.OpenParenToken);
    const arrow = fn.getEqualsGreaterThan();
    const body = fn.getBody();
    const params =
      open !== undefined
        ? fn
            .getText()
            .slice(open.getStart() - fn.getStart(), arrow.getStart() - fn.getStart())
            .trimEnd()
        : `(${fn.getParameters()[0]?.getText() ?? ""})`;
    decl = `${fn.isAsync() ? "async " : ""}function ${name}${params} ${
      Node.isBlock(body) ? body.getText() : `{\n  return ${body.getText()};\n}`
    }`;
  } else return undefined;
  if (cells.length === 0) return decl;
  return `let ${cells.join(", ")};\n${decl}\n${cells.map((c) => `${c} = 0;`).join("\n")}\nvoid 0;`;
}

/** The prefixes moduleNamesRead writes a module's name under, and between module and member. */
const MODULE_NAME = "__yk_module_name_";
const MODULE_EXPORTS = "__yk_module_exports_";
const LINK = "__";

/**
 * The emitter's read of a module's name through the module's object (`__yk_run_M().b["x"]`,
 * `M.b.x`), as the name, and of the module's object whole (`M.exports`, `M.exports["x"]`) as a
 * name that keeps the module. The stored graph reads the name free, linked to its module (its `spec`,
 * which `unlinked` leaves out); the emitter resolves that link to the module's object, which the
 * closure checks where it runs. The name is written under a prefix and read back without it
 * (`moduleNamesFree`), so a module's `self` lifts free, as the shave read it, not as the platform's.
 */
function moduleNamesRead(text: string): string {
  const at = "(?<![\\w$])(?:__yk_run_|__yk_read_|__yk_load_)?module_([0-9a-f]+)(?:\\(\\))?";
  const key = '\\["([A-Za-z_$][\\w$]*)"\\]';
  return text
    .replace(
      new RegExp(`${at}\\.exports(?:${key})?(?![\\w$[]|\\s*=[^=])`, "g"),
      (_t, hex: string, name: string | undefined) =>
        `${MODULE_EXPORTS}${hex}${name === undefined ? "" : `${LINK}${name}`}`,
    )
    .replace(
      new RegExp(`${at}\\.b(?:\\.([A-Za-z_$][\\w$]*)|${key})`, "g"),
      (t, hex: string, dot: string | undefined, quoted: string | undefined) => {
        const name = dot ?? quoted ?? "";
        return name === "default" ? t : `${MODULE_NAME}${hex}${LINK}${name}`;
      },
    );
}

/**
 * A lifted graph with each module name moduleNamesRead wrote read as the name itself. A module's
 * object read whole (`M.exports`, what a `require` binding reads) is the name the stored graph links
 * to that module, where it links one name to it; otherwise it stays as written, another graph.
 */
function moduleNamesFree(
  g: DucGraph,
  stored: DucGraph,
  reads: Readonly<Record<string, string>> | undefined,
): DucGraph {
  const linked = new Map<string, Set<string>>();
  const collect = (h: DucGraph): void => {
    for (const n of h.nodes) {
      const { reason, symbol, spec } = n.diamond ?? {};
      if (reason === "free-identifier" && symbol !== undefined && spec !== undefined) {
        const names = linked.get(spec) ?? new Set<string>();
        names.add(symbol);
        linked.set(spec, names);
      }
      if (n.closure !== undefined) collect(n.closure);
    }
  };
  collect(stored);
  // A `require` binding's read: the one name the stored graph links to the module required.
  const exportsOf = (hex: string): string | undefined => {
    const names = [...linked].filter(([spec]) => spec.startsWith(hex)).flatMap(([, n]) => [...n]);
    return names.length === 1 ? names[0] : undefined;
  };
  const boundIn = (hex: string, name: string): boolean =>
    [...linked].some(([spec, names]) => spec.startsWith(hex) && names.has(name));
  const named = (symbol: string): string | undefined => {
    for (const [prefix, read] of [
      [MODULE_NAME, "b"],
      [MODULE_EXPORTS, "exports"],
    ] as const) {
      if (!symbol.startsWith(prefix)) continue;
      const rest = symbol.slice(prefix.length);
      const cut = rest.indexOf(LINK);
      const hex = cut < 0 ? rest : rest.slice(0, cut);
      const name = cut < 0 ? undefined : rest.slice(cut + LINK.length);
      const imported = reads?.[`module_${hex}.${read}${name === undefined ? "" : `.${name}`}`];
      if (imported !== undefined) return imported;
      // A module's own binding, read as the name it binds where the stored graph links that name
      // to that module; its object read whole, by `require`. Anything else stays the placeholder,
      // a name the stored graph does not read, so it is refused.
      if (read === "b") return name !== undefined && boundIn(hex, name) ? name : undefined;
      return name === undefined ? exportsOf(hex) : undefined;
    }
    return undefined;
  };
  const free = (h: DucGraph): DucGraph => ({
    ...h,
    nodes: h.nodes.map((n) => {
      let m = n;
      const symbol = n.diamond?.reason === "free-identifier" ? n.diamond.symbol : undefined;
      const name = symbol === undefined ? undefined : named(symbol);
      if (name !== undefined && n.diamond !== undefined)
        m = { ...m, diamond: { ...n.diamond, symbol: name } };
      if (n.closure !== undefined) m = { ...m, closure: free(n.closure) };
      return m;
    }),
  });
  return free(g);
}

/**
 * A graph with no operation ordered after a literal (#2348): a literal does nothing to order
 * against, so an operation that is is ordered after nothing, as the lift writes the first one. A
 * specialized graph has them where a condition it decided was the token (`if (options.no_symbols)`
 * become `true`); the literal goes where nothing else reads it.
 */
function literalTokensDropped(g: DucGraph): DucGraph {
  const literal = new Set(
    g.nodes.filter((n) => n.kind === "literal-source").flatMap((n) => n.outputs),
  );
  const dropped = new Set<string>();
  let nodes = g.nodes.map((n) => {
    let m = n;
    const last = n.inputs.at(-1);
    if (n.order === 1 && last !== undefined && literal.has(last)) {
      const { order: _order, ...rest } = n;
      m = { ...rest, inputs: n.inputs.slice(0, -1) };
      dropped.add(last);
    }
    return m.closure === undefined ? m : { ...m, closure: literalTokensDropped(m.closure) };
  });
  if (dropped.size > 0) {
    const kept = new Set([...nodes.flatMap((n) => n.inputs), ...g.obs]);
    const gone = new Set(
      nodes
        .filter((n) => n.kind === "literal-source" && n.outputs.every((v) => !kept.has(v)))
        .flatMap((n) => n.outputs)
        .filter((v) => dropped.has(v)),
    );
    nodes = nodes.filter((n) => !n.outputs.some((v) => gone.has(v)));
    return { ...g, nodes, values: g.values.filter((v) => !gone.has(v)) };
  }
  return { ...g, nodes };
}

/** A graph with each name read from an import (`unlinked-reference`) read as a free name. */
function importsFree(g: DucGraph): DucGraph {
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      let m = n;
      if (n.diamond?.reason === "unlinked-reference") {
        const { module: _module, ...diamond } = n.diamond;
        m = { ...m, diamond: { ...diamond, reason: "free-identifier" } };
      }
      if (n.closure !== undefined) m = { ...m, closure: importsFree(n.closure) };
      return m;
    }),
  };
}

/**
 * A stored graph without its links (the contract each free name was linked to): a text names what
 * it reads, not what that was linked to, so its lift has none.
 */
function unlinked(g: DucGraph): DucGraph {
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      let m = n;
      if (n.diamond?.spec !== undefined) {
        const { spec: _spec, ...diamond } = n.diamond;
        m = { ...m, diamond };
      }
      if (n.closure !== undefined) m = { ...m, closure: unlinked(n.closure) };
      return m;
    }),
  };
}

/**
 * The names `fn` reads that the file's own statements declare, that it does not declare itself, and
 * that the file assigns: a module's binding another statement may change, read as a cell.
 */
function fileCells(fn: Node, assigned: ReadonlySet<string>): string[] {
  const file = fn.getSourceFile();
  const top = new Set<string>();
  for (const st of file.getStatements()) {
    if (Node.isVariableStatement(st))
      for (const d of st.getDeclarations())
        for (const id of Node.isIdentifier(d.getNameNode())
          ? [d.getNameNode()]
          : d.getNameNode().getDescendantsOfKind(ts.SyntaxKind.Identifier))
          top.add(id.getText());
    else if (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) {
      const name = st.getName();
      if (name !== undefined) top.add(name);
    }
  }
  const out: string[] = [];
  for (const [name] of identifiersOf(fn).byName) {
    if (!assigned.has(name) || !top.has(name)) continue;
    const inside = declarationsNamed(file, name).some(
      (z) => fn.getStart() <= z.getStart() && z.getEnd() <= fn.getEnd(),
    );
    if (!inside) out.push(name);
  }
  return out.sort();
}

/**
 * The file's own bindings that only statements the file runs once give values (`x = …;`, of its
 * own or in its blocks): the way the emitter writes a module's values as it starts, and how R writes
 * an export's (`exports.x = void 0; … exports.x = v`). No function changes them, so a function reads
 * them as R's round trip and the shave's lift of each statement do, as constants. Not cells.
 */
const initializedAtStartOf = byText(32, initializedAtStartUncached);
function initializedAtStart(file: SourceFile): string[] {
  return [...initializedAtStartOf(file)];
}

function initializedAtStartUncached(file: SourceFile): string[] {
  const declared = new Set<string>();
  for (const st of file.getStatements())
    if (Node.isVariableStatement(st))
      for (const d of st.getDeclarations())
        if (Node.isIdentifier(d.getNameNode())) declared.add(d.getName());
  const writes = new Map<string, Node[]>();
  file.forEachDescendant((n) => {
    let target: Node | undefined;
    if (Node.isBinaryExpression(n)) {
      const op = n.getOperatorToken().getKind();
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment)
        target = n.getLeft();
    } else if (Node.isPrefixUnaryExpression(n) || Node.isPostfixUnaryExpression(n)) {
      const op = n.getOperatorToken();
      if (op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken)
        target = n.getOperand();
    }
    if (target === undefined) return;
    // A destructuring write counts once for each name in it; any other target is no binding.
    for (const id of Node.isIdentifier(target)
      ? [target]
      : target.getDescendantsOfKind(ts.SyntaxKind.Identifier))
      writes.set(id.getText(), [...(writes.get(id.getText()) ?? []), n]);
  });
  return [...declared].filter((name) =>
    (writes.get(name) ?? []).every(
      (w) =>
        Node.isBinaryExpression(w) &&
        w.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
        Node.isExpressionStatement(w.getParent()) &&
        runsOnce(w.getParent() as Node, file),
    ),
  );
}

/**
 * A function's atom with its types erased and its parameters marked as the stored graph has them:
 * the types written are its contract's, which the shave chose its operations by (`byMeaning`, undone
 * with the same contract), and a parameter the source declared a primitive is marked
 * `PRIMITIVE_COMMENT`, as the emitter writes it where it writes no type. So the text lifts as the
 * source did, parameter for parameter.
 */
function withStoredParameters(atom: string, name: string, graph: DucGraph): string {
  const prim = new Set(
    graph.nodes
      .filter((n) => n.kind === "param-source" && isPrimitiveParam(n.label))
      .map((n) => paramIndex(n.label)),
  );
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("atom.ts", atom, { overwrite: true });
  const fn = file.getFunction(name);
  if (fn === undefined) return atom;
  const edits: TextEdit[] = [];
  const returnType = fn.getReturnTypeNode();
  if (returnType !== undefined) {
    const colon = returnType.getPreviousSiblingIfKind(ts.SyntaxKind.ColonToken);
    edits.push({ pos: (colon ?? returnType).getStart(), end: returnType.getEnd(), text: "" });
  }
  for (const [i, p] of fn.getParameters().entries()) {
    // From the name to its type's end: `?`, the type, and a mark already written.
    const name = p.getNameNode();
    const end = Math.max(
      name.getEnd(),
      p.getQuestionTokenNode()?.getEnd() ?? 0,
      p.getTypeNode()?.getEnd() ?? 0,
      ...name
        .getTrailingCommentRanges()
        .filter((c) => c.getText() === PRIMITIVE_COMMENT)
        .map((c) => c.getEnd()),
    );
    edits.push({ pos: name.getEnd(), end, text: prim.has(i) ? ` ${PRIMITIVE_COMMENT}` : "" });
  }
  return edited(atom, 0, edits);
}

/** Whether a statement is the file's own or in blocks of the file's own: run once, as the file runs. */
function runsOnce(st: Node, file: SourceFile): boolean {
  for (let p = st.getParent(); p !== undefined; p = p.getParent()) {
    if (p === file) return true;
    if (!Node.isBlock(p)) return false;
  }
  return false;
}

/** The function a file's own statement binds to `name`: a declaration, or a `const`/`let` of one. */
function declaredFunction(file: SourceFile, name: string): Node | undefined {
  const all = declaredFunctions(file, name);
  return all.length === 1 ? all[0] : undefined;
}

/**
 * Each function the file binds to `name`: its top-level declaration, or where it has none, each
 * declaration inside a module's loader function (a module not written flat), as two modules may
 * each declare the name.
 */
function declaredFunctions(file: SourceFile, name: string): Node[] {
  const index = functionIndex(file);
  const top = index.top.get(name);
  if (top !== undefined) return top;
  index.nested ??= nestedFunctions(file, index.top);
  return index.nested.get(name) ?? [];
}

/** What a statement binds to each name: a function with a body, or a `const`/`let` of one. */
function boundFunctions(st: Node, add: (name: string, fn: Node) => void): void {
  // An overload's signature (`function f(a: string): number;`) has no body: the function is the
  // one that has one.
  if (Node.isFunctionDeclaration(st)) {
    const n = st.getName();
    if (n !== undefined && st.getBody() !== undefined) add(n, st);
  } else if (Node.isVariableStatement(st)) {
    const seen = new Set<string>();
    for (const d of st.getDeclarations()) {
      const init = d.getInitializer();
      const n = d.getName();
      if (
        !seen.has(n) &&
        init !== undefined &&
        (Node.isArrowFunction(init) || Node.isFunctionExpression(init))
      ) {
        seen.add(n);
        add(n, init);
      }
    }
  }
}

/**
 * The functions declaredFunctions gives, for the file's text as it stands: the names the file's
 * own statements bind (each the first), and, built only when a name is not among them, each
 * declaration inside a module's loader function, in the file's order. Kept until the text changes,
 * since the passes ask for one name after another (a walk of every descendant each, before, most
 * of `readableText`'s time on a large module).
 */
interface FunctionIndex {
  readonly text: string;
  readonly top: Map<string, Node[]>;
  nested?: Map<string, Node[]>;
}
const functionIndexes = new WeakMap<SourceFile, FunctionIndex>();
function functionIndex(file: SourceFile): FunctionIndex {
  const text = file.getFullText();
  const kept = functionIndexes.get(file);
  const live = (m: Map<string, Node[]> | undefined): boolean =>
    m === undefined || ![...m.values()].some((fns) => fns.some((fn) => fn.wasForgotten()));
  if (kept !== undefined && kept.text === text && live(kept.top) && live(kept.nested)) return kept;
  const top = new Map<string, Node[]>();
  for (const st of file.getStatements())
    boundFunctions(st, (n, fn) => {
      if (!top.has(n)) top.set(n, [fn]);
    });
  const index: FunctionIndex = { text, top };
  functionIndexes.set(file, index);
  return index;
}

function nestedFunctions(file: SourceFile, top: ReadonlyMap<string, Node[]>): Map<string, Node[]> {
  // The raw tree is walked, and only a function found is wrapped: wrapping every node of the file
  // through ts-morph was most of the walk's time.
  const sf = file.compilerNode;
  const found: [string, ts.Node][] = [];
  const isFunction = (e: ts.Node | undefined): e is ts.ArrowFunction | ts.FunctionExpression =>
    e !== undefined && (ts.isArrowFunction(e) || ts.isFunctionExpression(e));
  const visit = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n)) {
      if (n.name !== undefined && n.body !== undefined) found.push([n.name.text, n]);
    } else if (ts.isVariableStatement(n)) {
      const seen = new Set<string>();
      for (const d of n.declarationList.declarations) {
        // The name as ts-morph's getName() gives it: the text of the binding.
        const name = d.name.getText(sf);
        if (!seen.has(name) && isFunction(d.initializer)) {
          seen.add(name);
          found.push([name, d.initializer]);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(sf, visit);
  const wrapped = (raw: ts.Node): Node => {
    const at = file.getDescendantAtStartWithWidth(raw.getStart(sf), raw.getWidth(sf));
    const node =
      at === undefined
        ? undefined
        : at.compilerNode === raw
          ? at
          : at.getFirstAncestor((a) => a.compilerNode === raw);
    if (node === undefined) throw new Error("nestedFunctions: a function not found in its file");
    return node;
  };
  const nested = new Map<string, Node[]>();
  for (const [n, raw] of found) {
    if (top.has(n)) continue;
    const list = nested.get(n);
    if (list === undefined) nested.set(n, [wrapped(raw)]);
    else list.push(wrapped(raw));
  }
  return nested;
}

/**
 * A parameter the function reads only by its first statements' `const x = p.x;` written as the
 * pattern it was lifted from, `{ x }: T` (the steward, #1667 12-27 20:45: rfc6902's
 * `isDestructive({ op }: Operation)`; `arg0` is not a name). The lowering reads a pattern so; the
 * stored graph decides: taken for each function only where no function then fails to lift back that
 * did before.
 */
/**
 * `const $v = super(..);` in a constructor, `$v` read only where `this` is the constructor's: the
 * call's value is `this`, so it is written `super(..);`, and `this` where `$v` was (#2348:
 * route-pattern's `MatcherResourceError`, `$v.name = …` for the source's `this.name = …`). Each
 * rewrite keeps the constructor's graph, or it is not made.
 */
export function superAsThis(text: string): string {
  if (!/\bconst \$[\w$]* = super\(/.test(text)) return text;
  let current = text;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { allowJs: true },
    });
    const file = project.createSourceFile("written.ts", current, { overwrite: true });
    let next: string | undefined;
    for (const d of file.getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)) {
      const name = d.getNameNode();
      const init = d.getInitializer();
      if (
        !Node.isIdentifier(name) ||
        !EMITTER_NAME.test(name.getText()) ||
        !Node.isCallExpression(init) ||
        init.getExpression().getKind() !== ts.SyntaxKind.SuperKeyword
      )
        continue;
      const st = d.getVariableStatement();
      if (st === undefined || st.getDeclarations().length !== 1) continue;
      const ctor = enclosingFunction(st);
      if (!Node.isConstructorDeclaration(ctor)) continue;
      const uses = identifiersNamed(ctor, name.getText()).filter((id) => id !== name);
      // `this` only where it is the constructor's, and never a shorthand property (`{ $v }`).
      if (
        uses.some((u) => thisScope(u) !== ctor || Node.isShorthandPropertyAssignment(u.getParent()))
      )
        continue;
      const edits: TextEdit[] = [
        { pos: st.getStart(), end: st.getEnd(), text: `${init.getText()};` },
        ...uses.map((u) => ({ pos: u.getStart(), end: u.getEnd(), text: "this" })),
      ];
      if (!keepsGraph(st, current, edits)) continue;
      next = edited(current, 0, edits);
      break;
    }
    if (next === undefined) return current;
    current = next;
  }
  return current;
}

export function destructuredParameters(text: string, stored: readonly StoredFunction[]): string {
  const candidates = destructuringCandidates(text);
  if (candidates.length === 0) return text;
  let current = text;
  let before = notLiftingBack(current, stored);
  for (const index of candidates) {
    const next = destructuredAt(current, index);
    if (next === undefined || next === current) continue;
    const after = notLiftingBack(next, stored);
    if ([...after].some((n) => !before.has(n))) continue;
    current = next;
    before = after;
  }
  return current;
}

/** The top-level functions' functions, in order, as destructuredAt counts them. */
function topFunctions(file: SourceFile): Node[] {
  const out: Node[] = [];
  for (const st of file.getStatements()) {
    if (Node.isFunctionDeclaration(st) && st.getBody() !== undefined) out.push(st);
    else if (Node.isVariableStatement(st))
      for (const d of st.getDeclarations()) {
        const init = d.getInitializer();
        if (Node.isArrowFunction(init) || Node.isFunctionExpression(init)) out.push(init);
      }
  }
  return out;
}

/** The indexes (topFunctions) of the functions destructuredAt would rewrite. */
function destructuringCandidates(text: string): number[] {
  if (!/\bconst [A-Za-z_$][\w$]* = [A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*;/.test(text)) return [];
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("written.ts", text, { overwrite: true });
  return topFunctions(file).flatMap((fn, i) => (destructuring(fn) === undefined ? [] : [i]));
}

/** The text with the index'th top-level function's parameters destructured, or undefined. */
function destructuredAt(text: string, index: number): string | undefined {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("written.ts", text, { overwrite: true });
  const fn = topFunctions(file)[index];
  const plan = fn === undefined ? undefined : destructuring(fn);
  if (plan === undefined) return undefined;
  const edits: TextEdit[] = [];
  for (const { param, reads } of plan) {
    const name = param.getNameNode();
    const pattern = reads
      .map(({ key, local }) => (key === local ? key : `${key}: ${local}`))
      .join(", ");
    edits.push({ pos: name.getStart(), end: name.getEnd(), text: `{ ${pattern} }` });
    for (const { statement } of reads)
      edits.push({ pos: statement.getFullStart(), end: statement.getEnd(), text: "" });
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.pos - a.pos))
    out = out.slice(0, e.pos) + e.text + out.slice(e.end);
  return out;
}

interface Destructuring {
  readonly param: ParameterDeclaration;
  readonly reads: readonly { key: string; local: string; statement: Node }[];
}

/**
 * For each plain parameter (a name, no default, not optional, not rest) read only by the body's
 * leading `const x = p.k;` statements, those reads; undefined where no parameter is.
 */
function destructuring(fn: Node): Destructuring[] | undefined {
  if (
    !Node.isFunctionDeclaration(fn) &&
    !Node.isArrowFunction(fn) &&
    !Node.isFunctionExpression(fn)
  )
    return undefined;
  const body = fn.getBody();
  if (body === undefined || !Node.isBlock(body)) return undefined;
  const leading: { param: string; key: string; local: string; statement: Node }[] = [];
  for (const st of body.getStatements()) {
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "const") break;
    const [d, ...more] = st.getDeclarations();
    const init = d?.getInitializer();
    if (
      d === undefined ||
      more.length > 0 ||
      !Node.isIdentifier(d.getNameNode()) ||
      !Node.isPropertyAccessExpression(init) ||
      !Node.isIdentifier(init.getExpression())
    )
      break;
    leading.push({
      param: init.getExpression().getText(),
      key: init.getName(),
      local: d.getName(),
      statement: st,
    });
  }
  const out: Destructuring[] = [];
  for (const param of fn.getParameters()) {
    const nameNode = param.getNameNode();
    if (
      !Node.isIdentifier(nameNode) ||
      param.getInitializer() !== undefined ||
      param.hasQuestionToken() ||
      param.isRestParameter()
    )
      continue;
    const name = nameNode.getText();
    const reads = leading.filter((r) => r.param === name);
    if (reads.length === 0) continue;
    // Read nowhere but those statements, and each key once.
    const uses = body
      .getDescendantsOfKind(ts.SyntaxKind.Identifier)
      .filter((id) => id.getText() === name).length;
    if (uses !== reads.length || new Set(reads.map((r) => r.key)).size !== reads.length) continue;
    out.push({ param, reads });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * The text with each parameter the lifter reads as a primitive by its type (`x: number`) also
 * marked so in a comment (PRIMITIVE_COMMENT), which erasing the types keeps: TypeScript's transpiler
 * drops the annotation, and with it what the lift reads of the parameter. A function the readable
 * text writes typed from its contract then lifts, types erased, as the emitter's untyped text does.
 * Which types those are is the lifter's own rule (lift.ts's declaredPrimitive).
 */
export function primitivesMarked(text: string): string {
  if (!text.includes(":")) return text;
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  const file = project.createSourceFile("marked.ts", text, { overwrite: true });
  const at: number[] = [];
  for (const param of file.getDescendantsOfKind(ts.SyntaxKind.Parameter)) {
    const name = param.getNameNode();
    if (
      Node.isIdentifier(name) &&
      param.getTypeNode() !== undefined &&
      declaredPrimitive(param) &&
      !name.getTrailingCommentRanges().some((c) => c.getText() === PRIMITIVE_COMMENT)
    )
      at.push(name.getEnd());
  }
  let out = text;
  for (const p of at.sort((a, b) => b - a))
    out = `${out.slice(0, p)} ${PRIMITIVE_COMMENT}${out.slice(p)}`;
  return out;
}
