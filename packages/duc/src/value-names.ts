// SPDX-License-Identifier: Apache-2.0
// A value the emitter wrote as `$vN` that is read twice or more is one value used twice: the lift
// reads `a.x + a.x` as two reads and `const b = a.x; b + b` as one, so the value cannot be written
// at each use. It is given a name from what it is (#2348, the steward's order of 12-26, item 2: "A
// value read twice that the source never named needs a name, not a `$v`"). Names feed no graph.

import { ts } from "ts-morph";

/**
 * An emitter name for a value (a `$vN`, or `$nK_vN` in a nested function); a join (`…$`) is not,
 * and neither is a cell (`…_cN`): a cell takes the source's name from the contract
 * (DEC-CONTRACT-SOURCE-NAMES-001) or keeps its own, and is counted (the steward, 12-26 07:40).
 */
const VALUE = /^\$(?:n\d+_)*v\d+$/;
/**
 * An emitter name of any kind, or the iterator protocol's (`__yk0_next`), which the lift writes for
 * a destructuring and the source never did: neither gives a word.
 */
const EMITTER = /^(?:\$(?:n\d+_)*v\d+(?:_c\d+)?\$?|__yk\w*)$/;

/** Words a binding may not take, or should not: reserved, strict mode's, and the globals' values. */
const RESERVED = new Set(
  [
    "break case catch class const continue debugger default delete do else enum export extends",
    "false finally for function if import in instanceof new null return super switch this throw",
    "true try typeof var void while with yield let static implements interface package private",
    "protected public await arguments eval undefined NaN Infinity async of get set",
  ]
    .join(" ")
    .split(" "),
);

/** A call's value named by its callee's own word, where the callee is one verb: `parse(x)` is `parsed`. */
const PARTICIPLES: Readonly<Record<string, string>> = {
  concat: "concatenated",
  decode: "decoded",
  encode: "encoded",
  filter: "filtered",
  find: "found",
  format: "formatted",
  join: "joined",
  map: "mapped",
  match: "matched",
  normalize: "normalized",
  parse: "parsed",
  parseFloat: "parsed",
  parseInt: "parsed",
  replace: "replaced",
  resolve: "resolved",
  reverse: "reversed",
  slice: "sliced",
  sort: "sorted",
  split: "parts",
  stringify: "stringified",
  substring: "sliced",
  trim: "trimmed",
  validate: "validated",
};

const upperFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** `Map` → `map`, `URLParser` → `urlParser`, `IPv4Addr` → `ipv4Addr`. */
function lowerFirst(s: string): string {
  const run = /^[A-Z]{2,}(?=[A-Z][a-z])/.exec(s) ?? /^[A-Z]{2,}(?=[a-z\d]|$)/.exec(s);
  if (run !== null) return run[0].toLowerCase() + s.slice(run[0].length);
  return s.charAt(0).toLowerCase() + s.slice(1);
}

const bare = (e: ts.Expression): ts.Expression => {
  let x = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  return x;
};

/** The word an operand gives: a name the source wrote, `self` for `this`, a member's property. */
function word(expr: ts.Expression): string | undefined {
  const e = bare(expr);
  if (ts.isIdentifier(e)) return EMITTER.test(e.text) ? undefined : e.text;
  if (e.kind === ts.SyntaxKind.ThisKeyword) return "self";
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) return e.name.text;
  if (
    ts.isElementAccessExpression(e) &&
    ts.isStringLiteral(e.argumentExpression) &&
    /^[A-Za-z_]\w*$/.test(e.argumentExpression.text)
  )
    return e.argumentExpression.text;
  return undefined;
}

const nullish = (e: ts.Expression): boolean =>
  bare(e).kind === ts.SyntaxKind.NullKeyword ||
  (ts.isIdentifier(bare(e)) && (bare(e) as ts.Identifier).text === "undefined") ||
  // `void 0`, which the lift writes for `undefined` (#1667).
  (ts.isVoidExpression(bare(e)) &&
    ts.isNumericLiteral(bare((bare(e) as ts.VoidExpression).expression)));

/** The name a value takes from what it is; none where nothing in it gives a word. */
export function valueName(expr: ts.Expression): string | undefined {
  const e = bare(expr);
  if (ts.isAwaitExpression(e)) return valueName(e.expression);
  // A copy of a name (`const $v = onAbort`) would take that name's own word, written `onAbort2`,
  // which says nothing: it keeps the emitter's name, and is counted.
  if (ts.isIdentifier(e)) return undefined;
  const w = word(e);
  if (w !== undefined) return w;
  if (
    ts.isElementAccessExpression(e) &&
    ts.isNumericLiteral(e.argumentExpression) &&
    e.argumentExpression.text === "0"
  )
    return "first";
  // An element read by a key that is not a literal (`version1Tuples[i]`, `walk.lowLink[node]`):
  // its collection's word, singular where the word is a plural (`-s`, not `-ss`, `-us`, `-is`; #1667);
  // a member's property otherwise (`lowLink`), a name's entry (`statusEntry`).
  if (ts.isElementAccessExpression(e) && !ts.isLiteralExpression(e.argumentExpression)) {
    const of = word(e.expression);
    if (of === undefined || of === "self") return undefined;
    if (/[^sui]s$/.test(of) && of.length > 3) return of.slice(0, -1);
    // A name's own word would be the name again (`status2`): its entry, then.
    return ts.isIdentifier(bare(e.expression)) ? `${of}Entry` : of;
  }
  if (ts.isCallExpression(e)) {
    // `f.call(t, …)` and `f.apply(t, …)` call `f`: its word, not `call`'s.
    const target =
      ts.isPropertyAccessExpression(e.expression) &&
      (e.expression.name.text === "call" || e.expression.name.text === "apply")
        ? e.expression.expression
        : e.expression;
    const callee = word(target);
    if (callee === undefined || callee === "self") return undefined;
    const rest = /^(?:get|read)([A-Z].*)$/.exec(callee)?.[1];
    if (rest !== undefined) return lowerFirst(rest);
    // Its own entries only: a callee named as an `Object.prototype` member (`toString`) is not a
    // participle (#1667).
    return (
      (Object.hasOwn(PARTICIPLES, callee) ? PARTICIPLES[callee] : undefined) ?? `${callee}Result`
    );
  }
  if (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && !EMITTER.test(e.expression.text))
    return lowerFirst(e.expression.text);
  if (ts.isTypeOfExpression(e)) {
    const o = word(e.expression);
    return o === undefined ? undefined : `${o}Type`;
  }
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    const equal =
      op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
    const unequal =
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken;
    if (equal || unequal) {
      const [a, b] = nullish(e.left) ? [e.right, e.left] : [e.left, e.right];
      const o = nullish(b) ? word(a) : undefined;
      return o === undefined ? undefined : `${equal ? "no" : "has"}${upperFirst(o)}`;
    }
    if (
      op === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken ||
      op === ts.SyntaxKind.GreaterThanGreaterThanToken ||
      op === ts.SyntaxKind.LessThanLessThanToken
    ) {
      const o = word(e.left);
      return o === undefined ? undefined : `${o}Shifted`;
    }
    return undefined;
  }
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    const o = word(e.operand);
    return o === undefined ? undefined : `not${upperFirst(o)}`;
  }
  // (A `{ value: … }` cell the lift makes for a `let` a function captures and writes is not named
  // here: its name is the source's `let`'s, from the contract, the steward 12-26 07:40.)
  if (ts.isRegularExpressionLiteral(e)) return "pattern";
  return undefined;
}

const isFunctionLike = (n: ts.Node): boolean =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isConstructorDeclaration(n) ||
  ts.isGetAccessorDeclaration(n) ||
  ts.isSetAccessorDeclaration(n) ||
  ts.isClassStaticBlockDeclaration(n);

/** Whether an identifier names a binding, not a member or a key. */
function isBindingName(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (
    (ts.isPropertyAssignment(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isPropertySignature(p) ||
      ts.isMethodSignature(p) ||
      ts.isGetAccessorDeclaration(p) ||
      ts.isSetAccessorDeclaration(p) ||
      ts.isEnumMember(p)) &&
    p.name === id
  )
    return false;
  if (ts.isQualifiedName(p) && p.right === id) return false;
  return true;
}

/** A node whose statements are a scope of their own for a `const`. */
const isBlockLike = (n: ts.Node): boolean =>
  ts.isBlock(n) ||
  ts.isCaseClause(n) ||
  ts.isDefaultClause(n) ||
  ts.isForStatement(n) ||
  ts.isForOfStatement(n) ||
  ts.isForInStatement(n);

/**
 * Whether a function-like node declares `name` itself (a parameter or a local of its own), or a
 * block does in its own statements (not in a block within).
 */
function declaresItself(fn: ts.Node, name: string): boolean {
  let found = false;
  const block = !isFunctionLike(fn);
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (n !== fn && (isFunctionLike(n) || (block && isBlockLike(n)))) return;
    if (
      (ts.isVariableDeclaration(n) || ts.isParameter(n)) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name
    ) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return found;
}

/**
 * The text with each `const $vN = E` read twice or more named from what `E` is (valueName): the
 * word, then the word and 2, 3, …, never a reserved word (the word and `Value`). A name is free in
 * the value's function when no binding of that name is written in it (one it would shadow, or that
 * a function within would read in its place) and no value this names so is in a function around it
 * or within it; functions side by side each name their own (`self` in each method). A value read
 * once is the inliner's, and with `readOnce`, run after every pass that writes values in, it is
 * named too (#1667); a value read nowhere, or a join (`$vN$`), keeps its name.
 */
export function namedValues(code: string, readOnce = false): string {
  // A value's word can be a name this gives another (`undefined === $v82`, `$v82` named
  // `separator`, is `noSeparator`), so the pass runs again until it names nothing more.
  let text = code;
  for (let pass = 0; pass < 4; pass++) {
    const next = namedOnce(text, readOnce);
    if (next === text) break;
    text = next;
  }
  return text;
}

function namedOnce(code: string, readOnce: boolean): string {
  const sf = ts.createSourceFile("emitted.ts", code, ts.ScriptTarget.Latest, true);
  const ids: ts.Identifier[] = [];
  // Each binding name written in the file, where it is.
  const written = new Map<string, number[]>();
  const collect = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) {
      ids.push(n);
      if (isBindingName(n)) {
        const at = written.get(n.text);
        if (at === undefined) written.set(n.text, [n.getStart()]);
        else at.push(n.getStart());
      }
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);
  // The names this gives, with the function each value is in.
  const given = new Map<string, ts.Node[]>();
  const nests = (a: ts.Node, b: ts.Node): boolean =>
    (a.getStart() <= b.getStart() && b.getEnd() <= a.getEnd()) ||
    (b.getStart() <= a.getStart() && a.getEnd() <= b.getEnd());
  const free = (name: string, scope: ts.Node): boolean =>
    !(written.get(name) ?? []).some((at) => at >= scope.getStart() && at < scope.getEnd()) &&
    !(given.get(name) ?? []).some((other) => nests(other, scope));
  const byText = new Map<string, ts.Identifier[]>();
  for (const id of ids) {
    if (!VALUE.test(id.text)) continue;
    const list = byText.get(id.text);
    if (list === undefined) byText.set(id.text, [id]);
    else list.push(id);
  }
  const edits: { pos: number; end: number; text: string }[] = [];
  const visit = (n: ts.Node): void => {
    // `let $vN;` assigned once where it is first read (`($vN = E) >>> 24`, the inliner's
    // valueRuns): named as `const $vN = E` is.
    const assignedOnce = (d: ts.VariableDeclaration): ts.Expression | undefined => {
      // A `let` given a value and then only updated (`x ^= x >>> 13`, xxh32's `hash`): named by
      // the value it starts with.
      if (d.initializer !== undefined && ts.isIdentifier(d.name)) {
        const updates = (byText.get(d.name.text) ?? []).filter(
          (id) =>
            id !== d.name &&
            ((ts.isBinaryExpression(id.parent) &&
              id.parent.left === id &&
              id.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
              id.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
              ts.isPrefixUnaryExpression(id.parent) ||
              ts.isPostfixUnaryExpression(id.parent)),
        );
        const compound = (id: ts.Identifier) =>
          ts.isBinaryExpression(id.parent) &&
          id.parent.operatorToken.kind >= ts.SyntaxKind.FirstCompoundAssignment &&
          id.parent.operatorToken.kind <= ts.SyntaxKind.LastCompoundAssignment;
        return updates.length > 0 && updates.every(compound) ? d.initializer : undefined;
      }
      if (d.initializer !== undefined || !ts.isIdentifier(d.name)) return undefined;
      if (!ts.isVariableDeclarationList(d.parent) || (d.parent.flags & ts.NodeFlags.Let) === 0)
        return undefined;
      const name = d.name.text;
      const sets = (byText.get(name) ?? []).filter(
        (id) =>
          id !== d.name &&
          ts.isBinaryExpression(id.parent) &&
          id.parent.left === id &&
          id.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          id.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment,
      );
      const set = sets[0];
      if (sets.length !== 1 || set === undefined) return undefined;
      const b = set.parent as ts.BinaryExpression;
      if (
        b.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isParenthesizedExpression(b.parent)
      )
        return undefined;
      return b.right;
    };
    const value =
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      VALUE.test(n.name.text) &&
      ts.isVariableDeclarationList(n.parent)
        ? (n.parent.flags & ts.NodeFlags.Const) !== 0
          ? n.initializer
          : assignedOnce(n)
        : undefined;
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && value !== undefined) {
      const decl = n.name;
      let scope: ts.Node = n.parent;
      while (scope.parent !== undefined && !isFunctionLike(scope)) scope = scope.parent;
      // A `const` is its block's: the statement list it is in (each module statement the emitter
      // writes is a block of its own, each with its own `$v0`), or the `for` it heads.
      const declared = n.parent.parent;
      const block = ts.isVariableStatement(declared) ? declared.parent : declared;
      // Its reads: the name in its block, but in a block or function within that declares the name
      // itself.
      const refs = (byText.get(decl.text) ?? []).filter((id) => {
        if (id === decl || id.getStart() < block.getStart() || id.getEnd() > block.getEnd())
          return false;
        for (let p = id.parent; p !== undefined && p !== block; p = p.parent)
          if ((isFunctionLike(p) || isBlockLike(p)) && declaresItself(p, decl.text)) return false;
        return true;
      });
      const base = refs.length >= (readOnce ? 1 : 2) ? valueName(value) : undefined;
      // A shorthand key (`{ $v3 }`) would change the key with the name.
      if (base !== undefined && !refs.some((r) => ts.isShorthandPropertyAssignment(r.parent))) {
        const word = RESERVED.has(base) || !/^[A-Za-z_$][\w$]*$/.test(base) ? `${base}Value` : base;
        let name = word;
        for (let i = 2; !free(name, scope); i++) name = `${word}${i}`;
        const at = given.get(name);
        if (at === undefined) given.set(name, [scope]);
        else at.push(scope);
        for (const id of [decl, ...refs])
          edits.push({ pos: id.getStart(), end: id.getEnd(), text: name });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  edits.sort((a, b) => b.pos - a.pos);
  let text = code;
  for (const e of edits) text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  return text;
}
