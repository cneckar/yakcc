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
// test is narrowed: a write to an object the code itself made (a literal, `new` of a built-in, a
// class, a function it declares, the module's `exports`) cannot hit a primitive or a frozen object.
// It can still hit a member with a getter and no setter, or a read-only one (a literal's or a
// class's getter, `Map`'s `size`, a typed array's `length`, a class's `prototype`), which sloppy
// mode ignores too: each made object carries the members a write must keep clear of (Shape), and a
// computed key must be shown to be a number where one could name them.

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
 * What a write may meet on an object the code makes: the member names that may be read-only or
 * have a getter and no setter on it or its prototypes, where sloppy mode ignores a write and strict
 * mode throws (#2348). `computed` says which computed keys a write may use: any, only one whose value
 * is a number (it cannot name one of those members), or none.
 */
interface Shape {
  readonly closed: ReadonlySet<string>;
  readonly computed: "any" | "numeric" | "none";
  /** An array or typed array: `fill(…)` returns it. */
  readonly fills?: boolean;
}

const OPEN: Shape = { closed: new Set(), computed: "any" };
const ARRAY: Shape = { closed: new Set(), computed: "any", fills: true };
const TYPED_ARRAYS = new Set([
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
]);
/** A typed array's getters with no setter, and its read-only `BYTES_PER_ELEMENT`. */
const TYPED_ARRAY: Shape = {
  closed: new Set(["length", "byteLength", "byteOffset", "buffer", "BYTES_PER_ELEMENT"]),
  computed: "numeric",
  fills: true,
};
const REGEXP: Shape = {
  closed: new Set([
    "source",
    "flags",
    "global",
    "ignoreCase",
    "multiline",
    "sticky",
    "unicode",
    "unicodeSets",
    "dotAll",
    "hasIndices",
  ]),
  computed: "numeric",
};
/** Built-ins whose instances have a getter with no setter, or none, by constructor. */
const BUILT_INS = new Map<string, Shape>([
  ["Array", ARRAY],
  ["Object", OPEN],
  ["Date", OPEN],
  ["Error", OPEN],
  ["TypeError", OPEN],
  ["RangeError", OPEN],
  ["SyntaxError", OPEN],
  ["ReferenceError", OPEN],
  ["EvalError", OPEN],
  ["URIError", OPEN],
  ["Map", { closed: new Set(["size"]), computed: "numeric" }],
  ["Set", { closed: new Set(["size"]), computed: "numeric" }],
  ["WeakMap", OPEN],
  ["WeakSet", OPEN],
  ["RegExp", REGEXP],
  ...[...TYPED_ARRAYS].map((t): [string, Shape] => [t, TYPED_ARRAY]),
]);

/** The two shapes a value may have: what a write may meet on either. */
function joinShapes(a: Shape, b: Shape): Shape {
  const order = { any: 0, numeric: 1, none: 2 } as const;
  return {
    closed: new Set([...a.closed, ...b.closed]),
    computed: order[a.computed] >= order[b.computed] ? a.computed : b.computed,
    ...(a.fills === true && b.fills === true ? { fills: true } : {}),
  };
}

/** An object literal's shape: its getters with no setter are closed; a set prototype is unknown. */
function literalShape(e: ts.ObjectLiteralExpression): Shape | undefined {
  const getters = new Set<string>();
  const setters = new Set<string>();
  for (const p of e.properties) {
    const name =
      p.name !== undefined && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
        ? p.name.text
        : undefined;
    // `__proto__: x` sets the prototype: what x's members are is not known here.
    if (ts.isPropertyAssignment(p) && name === "__proto__") return undefined;
    if (ts.isGetAccessorDeclaration(p)) {
      if (name === undefined) return undefined;
      getters.add(name);
    }
    if (ts.isSetAccessorDeclaration(p)) {
      if (name === undefined) return undefined;
      setters.add(name);
    }
  }
  const closed = new Set([...getters].filter((g) => !setters.has(g)));
  return closed.size === 0 ? OPEN : { closed, computed: "none" };
}

/** A class's shape as a value: `name`, `length` and `prototype` are read-only, and its static getters. */
function classShape(e: ts.ClassLikeDeclaration): Shape {
  const closed = new Set(["name", "length", "prototype"]);
  const setters = new Set(
    e.members.flatMap((m) =>
      ts.isSetAccessorDeclaration(m) && ts.isIdentifier(m.name) ? [m.name.text] : [],
    ),
  );
  for (const m of e.members)
    if (
      ts.isGetAccessorDeclaration(m) &&
      (ts.getModifiers(m) ?? []).some((x) => x.kind === ts.SyntaxKind.StaticKeyword)
    ) {
      if (!ts.isIdentifier(m.name)) return { closed, computed: "none" };
      if (!setters.has(m.name.text)) closed.add(m.name.text);
    }
  return { closed, computed: "none" };
}

/**
 * The shape of an object an expression makes, extensible and never frozen there, or undefined when
 * it does not certainly make one: a literal, `new` of a built-in, a class, `Object.create(null)` (or
 * of a literal), `Array(…)` or `RegExp(…)`, an array's `fill(…)`, either branch of a `?:` that makes
 * one, or an assignment whose value is one of these (`var set = out[i] = {}`). `new` of anything
 * else may make an object with a getter and no setter, so it is not one.
 */
function madeOf(e: ts.Expression): Shape | undefined {
  if (ts.isParenthesizedExpression(e)) return madeOf(e.expression);
  if (ts.isObjectLiteralExpression(e)) return literalShape(e);
  if (ts.isArrayLiteralExpression(e)) return ARRAY;
  if (ts.isClassExpression(e)) return classShape(e);
  if (ts.isNewExpression(e))
    return ts.isIdentifier(e.expression) ? BUILT_INS.get(e.expression.text) : undefined;
  if (ts.isCallExpression(e)) {
    const callee = e.expression;
    if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "Object" &&
      callee.name.text === "create"
    ) {
      const proto = e.arguments[0];
      if (proto === undefined || e.arguments.length !== 1) return undefined;
      if (proto.kind === ts.SyntaxKind.NullKeyword) return OPEN;
      // A literal prototype's getters with no setter are its object's too.
      return ts.isObjectLiteralExpression(proto) ? literalShape(proto) : undefined;
    }
    if (ts.isIdentifier(callee) && callee.text === "Array") return ARRAY;
    if (ts.isIdentifier(callee) && callee.text === "RegExp") return REGEXP;
    // `fill` returns the array it fills.
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === "fill") {
      const into = madeOf(callee.expression);
      return into?.fills === true ? into : undefined;
    }
  }
  if (ts.isConditionalExpression(e)) {
    const a = madeOf(e.whenTrue);
    const b = madeOf(e.whenFalse);
    return a !== undefined && b !== undefined ? joinShapes(a, b) : undefined;
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return madeOf(e.right);
  return undefined;
}

/**
 * Whether a key's value is certainly a number (or a BigInt), so cannot name a member such as
 * `length`: a numeric literal, a name in `numbers`, `++`/`--`, a unary `-`, `+` or `~`, an
 * arithmetic or bitwise operator other than `+`, or `+` of two such.
 */
function numericKey(e: ts.Expression, numbers: ReadonlySet<string> = new Set()): boolean {
  if (ts.isParenthesizedExpression(e)) return numericKey(e.expression, numbers);
  if (ts.isNumericLiteral(e)) return true;
  if (ts.isIdentifier(e)) return numbers.has(e.text);
  if (ts.isPrefixUnaryExpression(e))
    return (
      e.operator === ts.SyntaxKind.MinusToken ||
      e.operator === ts.SyntaxKind.PlusToken ||
      e.operator === ts.SyntaxKind.TildeToken ||
      e.operator === ts.SyntaxKind.PlusPlusToken ||
      e.operator === ts.SyntaxKind.MinusMinusToken
    );
  if (ts.isPostfixUnaryExpression(e)) return true;
  if (!ts.isBinaryExpression(e)) return false;
  const op = e.operatorToken.kind;
  if (op === ts.SyntaxKind.PlusToken)
    return numericKey(e.left, numbers) && numericKey(e.right, numbers);
  return (
    op === ts.SyntaxKind.MinusToken ||
    op === ts.SyntaxKind.AsteriskToken ||
    op === ts.SyntaxKind.AsteriskAsteriskToken ||
    op === ts.SyntaxKind.SlashToken ||
    op === ts.SyntaxKind.PercentToken ||
    op === ts.SyntaxKind.AmpersandToken ||
    op === ts.SyntaxKind.BarToken ||
    op === ts.SyntaxKind.CaretToken ||
    op === ts.SyntaxKind.LessThanLessThanToken ||
    op === ts.SyntaxKind.GreaterThanGreaterThanToken ||
    op === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken
  );
}

/** Whether a write to `target`'s member keeps clear of what a shape closes. */
function fitsShape(
  shape: Shape,
  target: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  numbers: ReadonlySet<string> = new Set(),
): boolean {
  if (ts.isPropertyAccessExpression(target)) return !shape.closed.has(target.name.text);
  const key = target.argumentExpression;
  if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key))
    return !shape.closed.has(key.text);
  if (shape.computed === "any") return true;
  return shape.computed === "numeric" && numericKey(key, numbers);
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
  /** A made name's shape: what a write may meet on it, over all its declarations. */
  readonly shapes: ReadonlyMap<string, Shape>;
  /**
   * Names that always hold a number (#2348): every declaration starts them as one, and every write
   * anywhere inside, nested functions included, keeps them one. A loop's counter, typically.
   */
  readonly numbers: ReadonlySet<string>;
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

/** The names a binding name binds: an identifier, or each one a destructuring pattern holds. */
function boundNames(name: ts.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) into.add(name.text);
  else for (const e of name.elements) if (!ts.isOmittedExpression(e)) boundNames(e.name, into);
}

const isFunctionLike = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  isFunctionWithBody(n) || ts.isConstructorDeclaration(n);

const isLexical = (d: ts.VariableDeclaration): boolean =>
  ts.isCatchClause(d.parent) || (d.parent.flags & ts.NodeFlags.BlockScoped) !== 0;

/** The `let`, `const`, classes and functions declared directly in a list of statements. */
function lexicalIn(statements: readonly ts.Statement[], into: Set<string>): void {
  for (const st of statements) {
    if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0)
      for (const d of st.declarationList.declarations) boundNames(d.name, into);
    if ((ts.isClassDeclaration(st) || ts.isFunctionDeclaration(st)) && st.name)
      into.add(st.name.text);
  }
}

/**
 * The names a node binds for its own region, by JavaScript's scoping (#2348); cached per node. A
 * function binds its parameters, its own name, `arguments`, every `var` and function its body
 * declares (hoisted from any block, not from a function inside it) and its body's own `let`,
 * `const` and classes; a block (not a function's body), a `switch`'s cases, a `for` and a `catch`
 * bind their own `let`, `const`, classes, functions and caught value; a class expression its name.
 */
const bindsCache = new WeakMap<ts.Node, ReadonlySet<string>>();
function bindsIn(n: ts.Node): ReadonlySet<string> {
  const cached = bindsCache.get(n);
  if (cached !== undefined) return cached;
  const names = new Set<string>();
  if (isFunctionLike(n)) {
    for (const q of n.parameters) boundNames(q.name, names);
    if (ts.isFunctionExpression(n) && n.name) names.add(n.name.text);
    if (!ts.isArrowFunction(n)) names.add("arguments");
    const hoisted = (c: ts.Node): void => {
      if (isFunctionLike(c) || ts.isClassLike(c)) {
        if (ts.isFunctionDeclaration(c) && c.name) names.add(c.name.text);
        return;
      }
      if (ts.isVariableDeclarationList(c) && (c.flags & ts.NodeFlags.BlockScoped) === 0)
        for (const d of c.declarations) boundNames(d.name, names);
      ts.forEachChild(c, hoisted);
    };
    if (n.body !== undefined) {
      ts.forEachChild(n.body, hoisted);
      if (ts.isBlock(n.body)) lexicalIn(n.body.statements, names);
    }
  } else if (ts.isBlock(n)) {
    if (!isFunctionLike(n.parent)) lexicalIn(n.statements, names);
  } else if (ts.isCaseBlock(n)) {
    lexicalIn(
      n.clauses.flatMap((c) => [...c.statements]),
      names,
    );
  } else if (ts.isForStatement(n) || ts.isForInStatement(n) || ts.isForOfStatement(n)) {
    const init = n.initializer;
    if (
      init !== undefined &&
      ts.isVariableDeclarationList(init) &&
      (init.flags & ts.NodeFlags.BlockScoped) !== 0
    )
      for (const d of init.declarations) boundNames(d.name, names);
  } else if (ts.isCatchClause(n)) {
    if (n.variableDeclaration) boundNames(n.variableDeclaration.name, names);
  } else if (ts.isClassExpression(n) && n.name) names.add(n.name.text);
  bindsCache.set(n, names);
  return names;
}

/** A block, `switch`, `for` or `catch` that binds a name of its own: a region with its own scope. */
const isBlockRegion = (n: ts.Node): boolean =>
  ((ts.isBlock(n) && !isFunctionLike(n.parent)) ||
    ts.isCaseBlock(n) ||
    ts.isForStatement(n) ||
    ts.isForInStatement(n) ||
    ts.isForOfStatement(n) ||
    ts.isCatchClause(n)) &&
  bindsIn(n).size > 0;

/** A region with its own names: the module, a function, or a block that binds one (#2348). */
const isRegion = (n: ts.Node): boolean => isScope(n) || isBlockRegion(n);

/**
 * Whether a reference names `region`'s own binding: no region between declares the name again
 * (#2348). A minified module reuses each short name in every function and block; an inner `r`
 * that is written is not the top level's `r`. A declared function's or class's name is bound where
 * the declaration stands, not inside it.
 */
function resolvesTo(id: ts.Identifier, region: ts.Node): boolean {
  let from: ts.Node | undefined = id.parent;
  if (
    from !== undefined &&
    (ts.isFunctionDeclaration(from) || ts.isClassDeclaration(from)) &&
    from.name === id
  )
    from = from.parent;
  for (let a = from; a !== undefined && a !== region; a = a.parent)
    if ((isRegion(a) || ts.isClassExpression(a)) && bindsIn(a).has(id.text)) return false;
  return true;
}

function scopeOf(node: ts.Node): Scope {
  const declared = new Map<string, Set<Kind>>();
  const shapes = new Map<string, Shape>();
  // Each declaration's start, for `numbers`: a name declared with none is not one.
  const starts = new Map<string, (ts.Expression | undefined)[]>();
  const start = (name: string, init: ts.Expression | undefined): void => {
    starts.set(name, [...(starts.get(name) ?? []), init]);
  };
  const assigned = new Set<string>();
  const declare = (name: string, k: Kind, shape?: Shape): void => {
    const set = declared.get(name) ?? new Set<Kind>();
    set.add(k);
    declared.set(name, set);
    if (shape !== undefined) {
      const was = shapes.get(name);
      shapes.set(name, was === undefined ? shape : joinShapes(was, shape));
    }
    start(name, undefined);
  };
  /** A variable's declaration: made, a function, or other, by its start. */
  const declareVariable = (d: ts.VariableDeclaration): void => {
    if (!ts.isIdentifier(d.name)) {
      const names = new Set<string>();
      boundNames(d.name, names);
      for (const name of names) declare(name, "other");
      return;
    }
    const init = d.initializer;
    const shape = init !== undefined ? madeOf(init) : undefined;
    declare(
      d.name.text,
      shape !== undefined
        ? "made"
        : init !== undefined && (ts.isFunctionExpression(init) || ts.isArrowFunction(init))
          ? "fn"
          : "other",
      shape,
    );
    // Its start replaces the `undefined` `declare` recorded.
    const s = starts.get(d.name.text) as (ts.Expression | undefined)[];
    s[s.length - 1] = init;
  };
  if (isBlockRegion(node)) {
    // A block's own: what it declares directly (its `var`s are its function's).
    const statements = ts.isBlock(node)
      ? node.statements
      : ts.isCaseBlock(node)
        ? node.clauses.flatMap((c) => [...c.statements])
        : [];
    for (const st of statements) {
      if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0)
        for (const d of st.declarationList.declarations) declareVariable(d);
      if (ts.isFunctionDeclaration(st) && st.name) declare(st.name.text, "fn");
      if (ts.isClassDeclaration(st) && st.name) declare(st.name.text, "made", classShape(st));
    }
    if (
      (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      node.initializer !== undefined &&
      ts.isVariableDeclarationList(node.initializer)
    )
      for (const d of node.initializer.declarations)
        if (ts.isForStatement(node)) declareVariable(d);
        else {
          // `for (const k of o)`: each value, not a start.
          const names = new Set<string>();
          boundNames(d.name, names);
          for (const name of names) declare(name, "other");
        }
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      const names = new Set<string>();
      boundNames(node.variableDeclaration.name, names);
      for (const name of names) declare(name, "other");
    }
  } else {
    if (!ts.isSourceFile(node)) {
      const fn = node as ts.FunctionLikeDeclaration;
      for (const p of fn.parameters) {
        const names = new Set<string>();
        boundNames(p.name, names);
        for (const name of names) declare(name, "other");
      }
      if (ts.isFunctionExpression(fn) && fn.name) declare(fn.name.text, "fn");
    }
    // A function's or the module's own: its `var`s and functions from any block in it, and the
    // `let`, `const` and classes outside any block that binds names of its own (#2348).
    const own = (n: ts.Node, inBlock: boolean): void => {
      if (ts.isVariableDeclaration(n)) {
        if (!(inBlock && isLexical(n))) declareVariable(n);
        return;
      }
      if (ts.isFunctionDeclaration(n)) {
        // A function declared in a block is also its function's, under Annex B.
        if (n.name) declare(n.name.text, "fn");
        return;
      }
      if (ts.isClassDeclaration(n)) {
        if (n.name && !inBlock) declare(n.name.text, "made", classShape(n));
        return;
      }
      // A nested function's declarations are its own.
      if (isScope(n) || ts.isClassLike(n)) return;
      ts.forEachChild(n, (c) => own(c, inBlock || isBlockRegion(n)));
    };
    const body = ts.isSourceFile(node) ? node : (node as ts.FunctionLikeDeclaration).body;
    if (body !== undefined) ts.forEachChild(body, (c) => own(c, false));
  }
  // Each write's value, for `numbers`: undefined where it is not an expression (`for (k in o)`, a
  // destructuring), which is not a number.
  const written = new Map<string, (ts.Expression | undefined)[]>();
  const wrote = (name: string, value: ts.Expression | undefined): void => {
    written.set(name, [...(written.get(name) ?? []), value]);
  };
  const namesIn = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && resolvesTo(n, node)) wrote(n.text, undefined);
    ts.forEachChild(n, namesIn);
  };
  const writes = (n: ts.Node): void => {
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      if (ts.isIdentifier(n.left) && resolvesTo(n.left, node)) {
        const op = n.operatorToken.kind;
        // `x op= y` is `x = x op y`: a number for every operator but `+=` (and the logical ones,
        // which may keep `y`), whatever `y` is.
        wrote(
          n.left.text,
          op === ts.SyntaxKind.EqualsToken ||
            op === ts.SyntaxKind.PlusEqualsToken ||
            op === ts.SyntaxKind.BarBarEqualsToken ||
            op === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
            op === ts.SyntaxKind.QuestionQuestionEqualsToken
            ? op === ts.SyntaxKind.PlusEqualsToken
              ? ts.factory.createBinaryExpression(n.left, ts.SyntaxKind.PlusToken, n.right)
              : op === ts.SyntaxKind.EqualsToken
                ? n.right
                : undefined
            : ts.factory.createNumericLiteral(0),
        );
      } else if (ts.isArrayLiteralExpression(n.left) || ts.isObjectLiteralExpression(n.left))
        namesIn(n.left);
    }
    if (
      (ts.isForInStatement(n) || ts.isForOfStatement(n)) &&
      !ts.isVariableDeclarationList(n.initializer)
    )
      namesIn(n.initializer);
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isIdentifier(n.left) &&
      resolvesTo(n.left, node)
    )
      assigned.add(n.left.text);
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      ts.isIdentifier(n.operand) &&
      resolvesTo(n.operand, node)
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
    if (ts.isIdentifier(n) && declared.has(n.text) && resolvesTo(n, node)) {
      if (nested) inner.add(n.text);
      if (!nested && inReturn(n, node)) returned.add(n.text);
      else if (escapes(n)) escaped.add(n.text);
    }
    ts.forEachChild(n, (c) => uses(c, nested || (c !== node && isScope(c))));
  };
  uses(node, false);
  for (const name of returned) if (inner.has(name)) escaped.add(name);
  // The names that always hold a number: start from those every declaration starts as one, and drop
  // any a write may make something else, until none drops (each value comes from a start or a write).
  // A start or write may read another such name; one read before any start is `undefined`, which
  // names no member either.
  const numbers = new Set(
    [...starts].flatMap(([name, inits]) => (inits.every((i) => i !== undefined) ? [name] : [])),
  );
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of [...numbers])
      if (
        ![...(starts.get(name) ?? []), ...(written.get(name) ?? [])].every(
          (v) => v !== undefined && numericKey(v, numbers),
        )
      ) {
        numbers.delete(name);
        changed = true;
      }
  }
  return { declared, shapes, numbers, assigned, escaped };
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
 * `in`, or a test. A name an inner scope declares again is not the outer's (`resolvesTo`).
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
  /** What a write may meet on each of `made` (#2348); a made name with none is open. */
  readonly shapes?: ReadonlyMap<string, Shape>;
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
  const shapes = new Map<string, Shape>();
  const functions = new Set<string>();
  for (const name of top.declared.keys()) {
    const k = kindIn(top, name, freezes);
    if (k === "made") {
      made.add(name);
      shapes.set(name, top.shapes.get(name) ?? OPEN);
    }
    if (k === "fn") functions.add(name);
  }
  return { names: allDeclared(sf), made, shapes, functions, freezes };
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
      if (isRegion(a)) {
        const k = kindIn(scope(a), name, freezes);
        if (k !== undefined) return k;
      }
    if (name === "exports" || name === "module") return "made";
    if (ctx.made.has(name)) return "made";
    if (ctx.functions.has(name)) return "fn";
    return undefined;
  };
  /** The names that always hold a number where `at` is: each scope's own, nearest first. */
  const numbersAt = (at: ts.Node): ReadonlySet<string> => {
    const out = new Set<string>();
    const hidden = new Set<string>();
    for (let a: ts.Node | undefined = at; a !== undefined; a = a.parent)
      if (isRegion(a)) {
        const s = scope(a);
        for (const name of s.declared.keys()) {
          if (!hidden.has(name) && s.numbers.has(name)) out.add(name);
          hidden.add(name);
        }
      }
    return out;
  };
  /** A made name's shape where `at` reads it, from the scope that declares it. */
  const shapeAt = (name: string, at: ts.Node): Shape => {
    for (let a: ts.Node | undefined = at; a !== undefined; a = a.parent)
      if (isRegion(a)) {
        const s = scope(a);
        if (s.declared.has(name)) return s.shapes.get(name) ?? OPEN;
      }
    return ctx.shapes?.get(name) ?? OPEN;
  };

  const bare = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) ? bare(e.expression) : e;
  /** Whether a member written on `object` certainly can be: an object the code made, writable there. */
  const safeTarget = (
    target: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  ): boolean => {
    const object = bare(target.expression);
    const key = ts.isPropertyAccessExpression(target) ? target.name.text : undefined;
    if (ts.isObjectLiteralExpression(object) || ts.isArrayLiteralExpression(object)) {
      const shape = madeOf(object);
      return shape !== undefined && fitsShape(shape, target);
    }
    if (ts.isIdentifier(object)) {
      const k = kindAt(object.text, target);
      if (k === "made") return fitsShape(shapeAt(object.text, target), target, numbersAt(target));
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
