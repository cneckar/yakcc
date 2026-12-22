// SPDX-License-Identifier: Apache-2.0
//
// @decision #2348, the steward's (a) on #1667 (00:55 UTC 2026-12-22): sloppy-mode source is
// marked, and the emit refuses it. Every emit is strict-mode code. A CommonJS file with no
// `"use strict"` runs sloppy, and there some operations mean something else: a write to a member of
// a primitive or a read-only member is ignored rather than thrown, `this` in a function called
// plainly is the global object rather than undefined, `arguments` aliases the parameters, an
// assignment to an undeclared name makes a global, and a function declared in a block is hoisted.
// An atom whose source runs sloppy and does any of these is marked with the reason
// (DucImplementationRow.sloppy), and the emit refuses it (refuse, do not guess). The member-write
// test is narrowed: a write to an object the code itself made (a literal, `new`, a function it
// declares, the module's `exports`) cannot hit a primitive or a frozen object.

import { ts } from "ts-morph";

/** Whether a module's text runs strict: an ES module, or a `"use strict"` directive prologue. */
export function runsStrict(text: string, file = "m.js"): boolean {
  if (/\.(mjs|mts|ts|tsx|cts)$/.test(file)) return true;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const esm = sf.statements.some(
    (s) =>
      ts.isImportDeclaration(s) ||
      ts.isExportDeclaration(s) ||
      ts.isExportAssignment(s) ||
      (ts.canHaveModifiers(s) &&
        (ts.getModifiers(s) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)),
  );
  return esm || hasUseStrict(sf.statements);
}

function hasUseStrict(statements: readonly ts.Statement[]): boolean {
  for (const s of statements) {
    if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) return false;
    // A directive is the literal as written, escapes and all: `"use\x20strict"` is not one.
    if (s.expression.getText().slice(1, -1) === "use strict") return true;
  }
  return false;
}

const isFunctionWithBody = (
  n: ts.Node,
): n is ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isGetAccessorDeclaration(n) ||
  ts.isSetAccessorDeclaration(n);

/** Names a member of a function cannot be written: read-only in every function. */
const READ_ONLY_FUNCTION_MEMBERS = new Set(["name", "length"]);

/**
 * Whether an expression's value is an object it makes, extensible and with no read-only member: a
 * literal, `new`, a class, `Object.create(…)`, `Array(…)` or `RegExp(…)`, or an assignment whose
 * value is one of these (`var set = out[i] = {}`).
 */
function makesObject(e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return makesObject(e.expression);
  if (
    ts.isObjectLiteralExpression(e) ||
    ts.isArrayLiteralExpression(e) ||
    ts.isNewExpression(e) ||
    ts.isClassExpression(e)
  )
    return true;
  if (ts.isCallExpression(e)) {
    const callee = e.expression;
    if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "Object" &&
      callee.name.text === "create"
    )
      return true;
    if (ts.isIdentifier(callee) && (callee.text === "Array" || callee.text === "RegExp"))
      return true;
  }
  return (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    makesObject(e.right)
  );
}

type Kind = "made" | "fn" | "other";

/**
 * A scope's own bindings: each name a function (its parameters, its `var`s, functions and classes,
 * its blocks' `let` and `const`, not those of a function nested in it) or a file's top level
 * declares, by the kinds of its declarations; and every name assigned anywhere inside it, nested
 * functions included, since a closure may rebind it.
 */
interface Scope {
  readonly declared: ReadonlyMap<string, ReadonlySet<Kind>>;
  readonly assigned: ReadonlySet<string>;
  /**
   * Names whose value leaves the code's own member reads and writes (#2348): passed to a function,
   * aliased, stored, returned, thrown or spread. Such an object may be frozen (`Object.freeze(o)`,
   * or a helper that freezes), so a write to its member is not shown to be the same in both modes.
   */
  readonly escaped: ReadonlySet<string>;
}

const isScope = (n: ts.Node): boolean =>
  ts.isSourceFile(n) || isFunctionWithBody(n) || ts.isConstructorDeclaration(n);

function scopeOf(node: ts.Node): Scope {
  const declared = new Map<string, Set<Kind>>();
  const assigned = new Set<string>();
  const declare = (name: string, k: Kind): void => {
    const set = declared.get(name) ?? new Set<Kind>();
    set.add(k);
    declared.set(name, set);
  };
  if (!ts.isSourceFile(node)) {
    const fn = node as ts.FunctionLikeDeclaration;
    for (const p of fn.parameters) if (ts.isIdentifier(p.name)) declare(p.name.text, "other");
    if (ts.isFunctionExpression(fn) && fn.name) declare(fn.name.text, "fn");
  }
  const own = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      const init = n.initializer;
      declare(
        n.name.text,
        init !== undefined && makesObject(init)
          ? "made"
          : init !== undefined && (ts.isFunctionExpression(init) || ts.isArrowFunction(init))
            ? "fn"
            : "other",
      );
    } else if (ts.isBindingElement(n) && ts.isIdentifier(n.name)) declare(n.name.text, "other");
    else if (ts.isFunctionDeclaration(n) && n.name) declare(n.name.text, "fn");
    else if (ts.isClassDeclaration(n) && n.name) declare(n.name.text, "made");
    else if (
      ts.isCatchClause(n) &&
      n.variableDeclaration &&
      ts.isIdentifier(n.variableDeclaration.name)
    )
      declare(n.variableDeclaration.name.text, "other");
    // A nested function's declarations are its own; its name, if declared, is ours (above).
    if (n !== node && isScope(n)) return;
    ts.forEachChild(n, own);
  };
  ts.forEachChild(node, own);
  const writes = (n: ts.Node): void => {
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isIdentifier(n.left)
    )
      assigned.add(n.left.text);
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      ts.isIdentifier(n.operand)
    )
      assigned.add(n.operand.text);
    ts.forEachChild(n, writes);
  };
  writes(node);
  const escaped = new Set<string>();
  // Returned: out only after this call's own writes, unless a function inside keeps it (#2348).
  const returned = new Set<string>();
  const inner = new Set<string>();
  const uses = (n: ts.Node, nested: boolean): void => {
    if (ts.isIdentifier(n) && declared.has(n.text)) {
      if (nested) inner.add(n.text);
      if (!nested && inReturn(n, node)) returned.add(n.text);
      else if (escapes(n)) escaped.add(n.text);
    }
    ts.forEachChild(n, (c) => uses(c, nested || (c !== node && isScope(c))));
  };
  uses(node, false);
  for (const name of returned) if (inner.has(name)) escaped.add(name);
  return { declared, assigned, escaped };
}

/**
 * Whether a reference is part of what its scope returns (`return o`, `return { email, answer }`, an
 * arrow's expression body): it leaves only when the call ends, after the call's own writes.
 */
function inReturn(id: ts.Node, scope: ts.Node): boolean {
  for (let a: ts.Node | undefined = id; a !== undefined && a !== scope; a = a.parent) {
    const up: ts.Node | undefined = a.parent;
    if (up === undefined) return false;
    if (ts.isReturnStatement(up) && up.expression === a) return true;
    if (ts.isArrowFunction(up) && up.body === a && up === scope) return true;
    if (isScope(up) && up !== scope) return false;
  }
  return false;
}

/**
 * Whether this reference lets its value out: anything but a declaration, the object of a member
 * read or write, the target of an assignment, `typeof`, a comparison, `instanceof`, the right of
 * `in`, or a test. Conservative: a name an inner scope declares again counts as the outer's.
 */
function escapes(id: ts.Identifier): boolean {
  const p = id.parent;
  if (p === undefined) return false;
  if (
    (ts.isVariableDeclaration(p) ||
      ts.isBindingElement(p) ||
      ts.isParameter(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isFunctionExpression(p) ||
      ts.isClassDeclaration(p) ||
      ts.isClassExpression(p)) &&
    p.name === id
  )
    return false;
  if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === id)
    return false;
  // A name of a member, a key, a label: not a reference.
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) && p.name === id) return false;
  if (ts.isTypeOfExpression(p)) return false;
  if (ts.isBinaryExpression(p)) {
    const op = p.operatorToken.kind;
    if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment && p.left === id)
      return false;
    if (
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.EqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken ||
      op === ts.SyntaxKind.InstanceOfKeyword ||
      (op === ts.SyntaxKind.InKeyword && p.right === id)
    )
      return false;
  }
  if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && p.operand === id)
    return false;
  if ((ts.isIfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) && p.expression === id)
    return false;
  if (ts.isConditionalExpression(p) && p.condition === id) return false;
  return true;
}

/**
 * A name's kind in a scope that declares it: made or a function only if every declaration is. Where
 * the code can freeze (`freezes`), an object it made counts only if it never escapes (#2348).
 */
function kindIn(scope: Scope, name: string, freezes = true): Kind | undefined {
  const kinds = scope.declared.get(name);
  if (kinds === undefined) return undefined;
  if (scope.assigned.has(name) || kinds.size !== 1) return "other";
  const kind = [...kinds][0];
  return kind === "made" && freezes && scope.escaped.has(name) ? "other" : kind;
}

/**
 * Whether a text can freeze an object: it names `freeze`, `seal` or `preventExtensions` (#2348). The
 * steward's rule: "never frozen by the module", checked from its own source. Where nothing can, a
 * made object is writable wherever it goes; where something can, only one that never escapes is.
 */
function canFreeze(text: string): boolean {
  return /\b(?:freeze|seal|preventExtensions)\b/.test(text);
}

/** The module an atom stands in: its top level's bindings, for an atom that is a piece of it. */
export interface SloppyContext {
  /** Every name the module declares anywhere. */
  readonly names: ReadonlySet<string>;
  /** Its top-level names bound to an object it makes, never rebound. */
  readonly made: ReadonlySet<string>;
  /** Its top-level names bound to a function, never rebound. */
  readonly functions: ReadonlySet<string>;
  /** Whether the module's text can freeze an object (#2348). */
  readonly freezes?: boolean;
}

/** Every name a text declares, at any depth. */
function allDeclared(sf: ts.Node): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(n) ||
        ts.isBindingElement(n) ||
        ts.isParameter(n) ||
        ts.isFunctionDeclaration(n) ||
        ts.isClassDeclaration(n) ||
        ts.isFunctionExpression(n) ||
        ts.isClassExpression(n)) &&
      n.name !== undefined &&
      ts.isIdentifier(n.name)
    )
      out.add(n.name.text);
    if (ts.isCatchClause(n) && n.variableDeclaration && ts.isIdentifier(n.variableDeclaration.name))
      out.add(n.variableDeclaration.name.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** A module text's bindings, for `sloppyReason` of its atoms. */
export function sloppyContextOf(moduleText: string): SloppyContext {
  const sf = ts.createSourceFile(
    "m.js",
    moduleText,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );
  const top = scopeOf(sf);
  const freezes = canFreeze(moduleText);
  const made = new Set<string>();
  const functions = new Set<string>();
  for (const name of top.declared.keys()) {
    const k = kindIn(top, name, freezes);
    if (k === "made") made.add(name);
    if (k === "fn") functions.add(name);
  }
  return { names: allDeclared(sf), made, functions, freezes };
}

/**
 * Whether `at` runs only where the global `name` exists: inside the branch of an `if` (or `?:`, or
 * the right of `&&`) whose test holds only then (`typeof name == "number"`, `typeof name !==
 * "undefined"`). Assigning an existing global is the same in both modes (core-js's
 * `if (typeof __g == 'number') __g = global;`).
 */
function existsWhere(name: string, at: ts.Node): boolean {
  const present = (test: ts.Expression): boolean => {
    let e = test;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (!ts.isBinaryExpression(e)) return false;
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return present(e.left) || present(e.right);
    const eq =
      op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
    const ne =
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken;
    if (!eq && !ne) return false;
    const sides = [e.left, e.right];
    const probe = sides.some(
      (x) =>
        ts.isTypeOfExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === name,
    );
    const text = sides.find((x) => ts.isStringLiteral(x)) as ts.StringLiteral | undefined;
    if (!probe || text === undefined) return false;
    return eq ? text.text !== "undefined" : text.text === "undefined";
  };
  for (let child = at, a = at.parent; a !== undefined; child = a, a = a.parent) {
    if (ts.isIfStatement(a) && a.thenStatement === child && present(a.expression)) return true;
    if (ts.isConditionalExpression(a) && a.whenTrue === child && present(a.condition)) return true;
    if (
      ts.isBinaryExpression(a) &&
      a.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      a.right === child &&
      present(a.left)
    )
      return true;
    // A function may run anywhere: a test outside it says nothing of where it runs.
    if (isScope(a)) return false;
  }
  return false;
}

/** The names CommonJS's module wrapper declares as its parameters. */
const COMMONJS_NAMES = ["exports", "module", "require", "__filename", "__dirname"];

/** The global object's names, whose members are writable but these. */
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window", "self"]);
const READ_ONLY_GLOBALS = new Set(["undefined", "NaN", "Infinity"]);

/**
 * Why an atom's source, run sloppy, means something its strict emit does not, or undefined when it
 * does not. `context` is its module's bindings (or only the names it declares at its top level),
 * which an assignment may write without making a global and whose objects a write may target.
 */
export function sloppyReason(
  source: string,
  context: SloppyContext | ReadonlySet<string> = new Set(),
): string | undefined {
  const sf = ts.createSourceFile("atom.js", source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  if (hasUseStrict(sf.statements)) return undefined;
  const ctx: SloppyContext =
    context instanceof Set
      ? { names: context, made: new Set(), functions: new Set() }
      : (context as SloppyContext);
  const freezes = ctx.freezes === true || canFreeze(source);
  // Every name the atom or its module declares anywhere: an assignment to any other is to an
  // undeclared name. Shadowing aside, this errs towards calling a write declared.
  // CommonJS's wrapper declares the module's `exports`, `module`, `require`, `__filename` and
  // `__dirname`: an assignment to one is to that parameter.
  const declared = new Set([...COMMONJS_NAMES, ...ctx.names, ...allDeclared(sf)]);
  const scopes = new Map<ts.Node, Scope>();
  const scope = (n: ts.Node): Scope => {
    let s = scopes.get(n);
    if (s === undefined) {
      s = scopeOf(n);
      scopes.set(n, s);
    }
    return s;
  };
  /** A name's kind where `at` reads it: the nearest scope declaring it, the atom's then the module's. */
  const kindAt = (name: string, at: ts.Node): Kind | undefined => {
    for (let a: ts.Node | undefined = at; a !== undefined; a = a.parent)
      if (isScope(a)) {
        const k = kindIn(scope(a), name, freezes);
        if (k !== undefined) return k;
      }
    if (name === "exports" || name === "module") return "made";
    if (ctx.made.has(name)) return "made";
    if (ctx.functions.has(name)) return "fn";
    return undefined;
  };

  const bare = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) ? bare(e.expression) : e;
  /** Whether a member written on `object` certainly can be: an object the code made, writable there. */
  const safeTarget = (
    target: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  ): boolean => {
    const object = bare(target.expression);
    const key = ts.isPropertyAccessExpression(target) ? target.name.text : undefined;
    if (ts.isObjectLiteralExpression(object) || ts.isArrayLiteralExpression(object)) return true;
    if (ts.isIdentifier(object)) {
      const k = kindAt(object.text, target);
      if (k === "made") return true;
      // A function's own members, but `name` and `length`.
      if (k === "fn") return key !== undefined && !READ_ONLY_FUNCTION_MEMBERS.has(key);
      // The global object's members, but the read-only ones.
      if (k === undefined && GLOBAL_OBJECTS.has(object.text) && !declared.has(object.text))
        return key !== undefined && !READ_ONLY_GLOBALS.has(key);
      return false;
    }
    // `module.exports.x = …`; a function's `prototype`'s members.
    if (ts.isPropertyAccessExpression(object) && ts.isIdentifier(object.expression)) {
      if (
        object.expression.text === "module" &&
        object.name.text === "exports" &&
        kindAt("module", target) === "made"
      )
        return true;
      if (object.name.text === "prototype" && kindAt(object.expression.text, target) === "fn")
        return true;
    }
    return false;
  };

  let reason: string | undefined;
  const found = (why: string): void => {
    reason ??= why;
  };
  /** `fn`: the innermost non-arrow function, or undefined at the atom's top level. */
  const visit = (n: ts.Node, fn: ts.Node | undefined): void => {
    if (reason !== undefined) return;
    // Class code is strict, and so is a function whose own body says so.
    if (ts.isClassLike(n)) return;
    if (
      isFunctionWithBody(n) &&
      n.body !== undefined &&
      ts.isBlock(n.body) &&
      hasUseStrict(n.body.statements)
    )
      return;
    // A function declared in a block is hoisted out of it under Annex B.
    if (ts.isFunctionDeclaration(n) && !ts.isSourceFile(n.parent) && !ts.isModuleBlock(n.parent)) {
      const body = n.parent;
      if (!(ts.isBlock(body) && body.parent !== undefined && isFunctionWithBody(body.parent)))
        found("it declares a function in a block, which sloppy mode hoists out of it");
    }
    // A write to a member, or its deletion.
    const writeTarget = (t: ts.Expression): void => {
      const e = bare(t);
      if ((ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) && !safeTarget(e))
        found(
          `it writes a member (${e.getText().slice(0, 60)}) of a value that may be a primitive or frozen, which sloppy mode ignores and strict mode throws for`,
        );
      if (
        ts.isIdentifier(e) &&
        !declared.has(e.text) &&
        e.text !== "undefined" &&
        !existsWhere(e.text, e)
      )
        found(`it assigns ${e.text}, a name it does not declare, which sloppy mode makes a global`);
    };
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      writeTarget(n.left);
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    )
      writeTarget(n.operand);
    if (ts.isDeleteExpression(n)) writeTarget(n.expression);
    // `this` in a function: the global object when it is called plainly, in sloppy mode.
    if (n.kind === ts.SyntaxKind.ThisKeyword && fn !== undefined)
      found(
        "it reads this in a function, which sloppy mode makes the global object when it is called plainly",
      );
    // `arguments.callee` and `.caller`: strict mode throws.
    if (
      ts.isPropertyAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "arguments" &&
      (n.name.text === "callee" || n.name.text === "caller")
    )
      found(`it reads arguments.${n.name.text}, which strict mode throws for`);
    const inner = isFunctionWithBody(n) && !ts.isArrowFunction(n) ? n : fn;
    if (inner !== fn && inner !== undefined) {
      // `arguments` aliases the parameters in sloppy mode: a write to either shows in the other.
      const params = new Set(
        (inner as ts.FunctionLikeDeclaration).parameters.flatMap((p) =>
          ts.isIdentifier(p.name) && p.initializer === undefined && p.dotDotDotToken === undefined
            ? [p.name.text]
            : [],
        ),
      );
      const simple = (inner as ts.FunctionLikeDeclaration).parameters.every(
        (p) =>
          ts.isIdentifier(p.name) && p.initializer === undefined && p.dotDotDotToken === undefined,
      );
      let readsArguments = false;
      let writesParameter = false;
      const scan = (m: ts.Node): void => {
        if (m !== inner && isFunctionWithBody(m) && !ts.isArrowFunction(m)) return;
        if (ts.isIdentifier(m) && m.text === "arguments") readsArguments = true;
        if (
          ts.isBinaryExpression(m) &&
          m.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          m.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          ts.isIdentifier(m.left) &&
          params.has(m.left.text)
        )
          writesParameter = true;
        ts.forEachChild(m, scan);
      };
      scan(inner);
      if (simple && readsArguments && writesParameter && params.size > 0)
        found("it reads arguments and writes a parameter, which sloppy mode aliases");
    }
    ts.forEachChild(n, (c) => visit(c, inner));
  };
  visit(sf, undefined);
  return reason;
}
