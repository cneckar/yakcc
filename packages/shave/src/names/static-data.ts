// SPDX-License-Identifier: MIT
// static-data.ts — the value a module's load-time data statement makes, computed at shave
// (DEC-SHAVE-STATIC-DATA-001; the steward, #1667 12-27 07:45).
//
// A statement such as `var BY_DOMAIN = new Map(PROVIDERS.flatMap((p) => p.domains.map((d) => [d,
// p])))` runs no code of the program's and writes nothing another module sees, when every part of
// it is data the module made and every operation a built-in that only reads it. That is shown here
// by doing it: the expression is evaluated over plain values, with only the operations listed
// below, and any other step (a call of the program's own function, a read of a name not known to
// hold data, a getter, a write) refuses. A step that throws (a `new Map` of strings, a member of
// `undefined`) refuses too: a statement that throws at load is an effect.
//
// What is assumed is what DEC-SHAVE-INTRINSIC-READ-001 assumes: the built-ins are the language's,
// unpatched when the module loads, and their names (`Map`, `Set`, `Object`) are not rebound in the
// file. Values are made here and never mutated, so a value one statement made is not changed by a
// later one's evaluation.

import { Node, SyntaxKind } from "ts-morph";

/** Not shown to be data. */
export const UNKNOWN: unique symbol = Symbol("not static data");

/** What a static evaluation reads. */
export interface StaticScope {
  /** Module-level names: a name here is the module's, never a global. */
  readonly moduleNames: ReadonlySet<string>;
  /** Module names bound, by a statement before, to data never written (frozen), with their value. */
  readonly data: ReadonlyMap<string, unknown>;
  /** Globals the file binds or assigns anywhere: not taken as the built-in. */
  readonly globalsBound: ReadonlySet<string>;
}

class Refused extends Error {}

/** The most entries `Array.from({ length: n })` may make. */
const MAX_FROM_LENGTH = 65_536;

/** Steps an evaluation may take: a table of a few thousand entries is far under it. */
const BUDGET = 2_000_000;

/** The values this evaluation made: only these are read, so no getter of the program's can run. */
interface Made {
  readonly objects: WeakSet<object>;
  readonly iterators: WeakSet<object>;
  left: number;
}

/** Array methods that read the array and return a new value; a callback must itself be static. */
const ARRAY_READS = new Set([
  "map",
  "flatMap",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "includes",
  "indexOf",
  "slice",
  "concat",
  "join",
  "keys",
  "values",
  "entries",
  "at",
]);
const STRING_READS = new Set([
  "split",
  "trim",
  "toLowerCase",
  "toUpperCase",
  "slice",
  "startsWith",
  "endsWith",
  "includes",
  "indexOf",
  "charCodeAt",
  "charAt",
  // Of strings and numbers only, as every string method here: nothing of the program's runs.
  "concat",
]);
const MAP_READS = new Set(["keys", "values", "entries", "get", "has"]);
const SET_READS = new Set(["keys", "values", "entries", "has"]);

/** The value `e` makes, or UNKNOWN. */
export function staticValue(e: Node, scope: StaticScope): unknown {
  const made: Made = { objects: new WeakSet(), iterators: new WeakSet(), left: BUDGET };
  // Values bound by statements before were made by an evaluation like this one.
  const mark = (v: unknown, seen = new Set<unknown>()): void => {
    if (typeof v !== "object" || v === null || seen.has(v)) return;
    seen.add(v);
    made.objects.add(v);
    if (Array.isArray(v)) for (const x of v) mark(x, seen);
    else if (v instanceof Map)
      for (const [k, x] of v) {
        mark(k, seen);
        mark(x, seen);
      }
    else if (v instanceof Set) for (const x of v) mark(x, seen);
    else for (const x of Object.values(v)) mark(x, seen);
  };
  for (const v of scope.data.values()) mark(v);
  try {
    return evaluate(e, scope, made, new Map());
  } catch {
    // Refused, or a built-in threw: either way not shown to run nothing.
    return UNKNOWN;
  }
}

function step(made: Made): void {
  if (--made.left < 0) throw new Refused("over budget");
}

const isPlainObject = (v: unknown, made: Made): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  made.objects.has(v) &&
  !Array.isArray(v) &&
  !(v instanceof Map) &&
  !(v instanceof Set) &&
  Object.getPrototypeOf(v) === Object.prototype;

const primitive = (v: unknown): v is string | number | boolean | null | undefined =>
  v === null || v === undefined || ["string", "number", "boolean"].includes(typeof v);

/** A global name the file leaves as the built-in. */
const builtin = (e: Node, name: string, scope: StaticScope, locals: ReadonlyMap<string, unknown>) =>
  Node.isIdentifier(e) &&
  e.getText() === name &&
  !locals.has(name) &&
  !scope.moduleNames.has(name) &&
  !scope.globalsBound.has(name);

function evaluate(
  e: Node,
  scope: StaticScope,
  made: Made,
  locals: ReadonlyMap<string, unknown>,
): unknown {
  step(made);
  const ev = (x: Node) => evaluate(x, scope, made, locals);
  if (Node.isParenthesizedExpression(e)) return ev(e.getExpression());
  if (Node.isStringLiteral(e) || Node.isNoSubstitutionTemplateLiteral(e))
    return e.getLiteralValue();
  if (Node.isNumericLiteral(e)) return e.getLiteralValue();
  if (Node.isTrueLiteral(e)) return true;
  if (Node.isFalseLiteral(e)) return false;
  if (Node.isNullLiteral(e)) return null;
  if (Node.isTemplateExpression(e)) {
    let out = e.getHead().getLiteralText();
    for (const span of e.getTemplateSpans()) {
      const v = ev(span.getExpression());
      if (!primitive(v)) throw new Refused("template of an object");
      out += String(v) + span.getLiteral().getLiteralText();
    }
    return out;
  }
  if (Node.isIdentifier(e)) {
    const name = e.getText();
    if (locals.has(name)) return locals.get(name);
    if (scope.data.has(name)) return scope.data.get(name);
    if (name === "undefined" && !scope.moduleNames.has(name) && !scope.globalsBound.has(name))
      return undefined;
    throw new Refused(`not data: ${name}`);
  }
  if (Node.isPrefixUnaryExpression(e)) {
    const v = ev(e.getOperand());
    switch (e.getOperatorToken()) {
      case SyntaxKind.ExclamationToken:
        return !v;
      case SyntaxKind.MinusToken:
        if (typeof v === "number") return -v;
        break;
      case SyntaxKind.PlusToken:
        if (typeof v === "number") return v;
        break;
    }
    throw new Refused("operator");
  }
  if (Node.isBinaryExpression(e)) return binary(e, ev);
  if (Node.isConditionalExpression(e))
    return ev(e.getCondition()) ? ev(e.getWhenTrue()) : ev(e.getWhenFalse());
  if (Node.isArrayLiteralExpression(e)) {
    const out: unknown[] = [];
    for (const x of e.getElements()) {
      if (Node.isOmittedExpression(x)) throw new Refused("hole");
      if (Node.isSpreadElement(x)) {
        const v = ev(x.getExpression());
        if (!iterable(v, made)) throw new Refused("spread of something not made here");
        for (const y of v as Iterable<unknown>) {
          step(made);
          out.push(y);
        }
      } else out.push(ev(x));
    }
    made.objects.add(out);
    return out;
  }
  if (Node.isObjectLiteralExpression(e)) {
    const out: Record<string, unknown> = {};
    for (const p of e.getProperties()) {
      if (Node.isPropertyAssignment(p)) {
        const n = p.getNameNode();
        const key =
          Node.isIdentifier(n) || Node.isStringLiteral(n) || Node.isNumericLiteral(n)
            ? String(Node.isIdentifier(n) ? n.getText() : n.getLiteralValue())
            : undefined;
        if (key === undefined || key === "__proto__") throw new Refused("key");
        out[key] = ev(p.getInitializerOrThrow());
      } else if (Node.isShorthandPropertyAssignment(p)) {
        const key = p.getName();
        if (key === "__proto__") throw new Refused("key");
        out[key] = ev(p.getNameNode());
      } else throw new Refused("method, accessor or spread");
    }
    made.objects.add(out);
    return out;
  }
  if (Node.isPropertyAccessExpression(e) || Node.isElementAccessExpression(e)) {
    if (e.hasQuestionDotToken()) throw new Refused("optional");
    const obj = ev(e.getExpression());
    const key = Node.isPropertyAccessExpression(e)
      ? e.getName()
      : ev(e.getArgumentExpressionOrThrow());
    return member(obj, key, made);
  }
  if (Node.isCallExpression(e)) return call(e, scope, made, locals, ev);
  if (Node.isNewExpression(e)) {
    const callee = e.getExpression();
    const args = (e.getArguments() ?? []).map((a) => {
      if (Node.isSpreadElement(a)) throw new Refused("spread argument");
      return ev(a);
    });
    if (args.length > 1) throw new Refused("arguments");
    const [given] = args;
    if (given !== undefined && !iterable(given, made)) throw new Refused("not made here");
    const kind = builtin(callee, "Map", scope, locals)
      ? Map
      : builtin(callee, "Set", scope, locals)
        ? Set
        : undefined;
    if (kind === undefined) throw new Refused("new of something else");
    if (given !== undefined) made.left -= (given as { length?: number }).length ?? 0;
    // A Map's entries are read with [0] and [1]: each must be an object made here (a string throws,
    // and is refused as any throw is).
    if (kind === Map && given !== undefined)
      for (const entry of given as Iterable<unknown>)
        if (typeof entry !== "object" || entry === null || !made.objects.has(entry))
          throw new Refused("entry");
    const out: object =
      kind === Map
        ? new Map(given as Iterable<readonly [unknown, unknown]> | undefined)
        : new Set(given as Iterable<unknown> | undefined);
    made.objects.add(out);
    return out;
  }
  throw new Refused(`syntax: ${e.getKindName()}`);
}

function iterable(v: unknown, made: Made): boolean {
  return (
    typeof v === "string" ||
    (typeof v === "object" &&
      v !== null &&
      (made.iterators.has(v) ||
        (made.objects.has(v) && (Array.isArray(v) || v instanceof Map || v instanceof Set))))
  );
}

function binary(e: Node & { getOperatorToken(): Node }, ev: (x: Node) => unknown): unknown {
  if (!Node.isBinaryExpression(e)) throw new Refused("binary");
  const op = e.getOperatorToken().getKind();
  if (op === SyntaxKind.AmpersandAmpersandToken) {
    const l = ev(e.getLeft());
    return l ? ev(e.getRight()) : l;
  }
  if (op === SyntaxKind.BarBarToken) {
    const l = ev(e.getLeft());
    return l ? l : ev(e.getRight());
  }
  if (op === SyntaxKind.QuestionQuestionToken) {
    const l = ev(e.getLeft());
    return l ?? ev(e.getRight());
  }
  const l = ev(e.getLeft());
  const r = ev(e.getRight());
  switch (op) {
    case SyntaxKind.EqualsEqualsEqualsToken:
      return l === r;
    case SyntaxKind.ExclamationEqualsEqualsToken:
      return l !== r;
  }
  // Every other operator only on two numbers, or (`+` and comparisons) two strings: no valueOf or
  // toString of an object runs.
  const numbers = typeof l === "number" && typeof r === "number";
  const strings = typeof l === "string" && typeof r === "string";
  if (!numbers && !strings) throw new Refused("operands");
  const a = l as number;
  const b = r as number;
  switch (op) {
    case SyntaxKind.PlusToken:
      return a + b;
    case SyntaxKind.LessThanToken:
      return a < b;
    case SyntaxKind.LessThanEqualsToken:
      return a <= b;
    case SyntaxKind.GreaterThanToken:
      return a > b;
    case SyntaxKind.GreaterThanEqualsToken:
      return a >= b;
  }
  if (!numbers) throw new Refused("operator on strings");
  switch (op) {
    case SyntaxKind.MinusToken:
      return a - b;
    case SyntaxKind.AsteriskToken:
      return a * b;
    case SyntaxKind.SlashToken:
      return a / b;
    case SyntaxKind.PercentToken:
      return a % b;
    // On two numbers a bit operator converts each with ToInt32 or ToUint32, which runs nothing.
    case SyntaxKind.AmpersandToken:
      return a & b;
    case SyntaxKind.BarToken:
      return a | b;
    case SyntaxKind.CaretToken:
      return a ^ b;
    case SyntaxKind.LessThanLessThanToken:
      return a << b;
    case SyntaxKind.GreaterThanGreaterThanToken:
      return a >> b;
    case SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
      return a >>> b;
  }
  throw new Refused("operator");
}

/** A member of a value made here: an own data property, an index, or a length or size. */
function member(obj: unknown, key: unknown, made: Made): unknown {
  if (typeof key !== "string" && typeof key !== "number") throw new Refused("key");
  const k = String(key);
  if (typeof obj === "string") {
    if (k === "length") return obj.length;
    if (/^(0|[1-9]\d*)$/.test(k)) return obj[Number(k)];
    throw new Refused("string member");
  }
  if (typeof obj !== "object" || obj === null || !made.objects.has(obj))
    throw new Refused("member of something not made here");
  if (Array.isArray(obj)) {
    if (k === "length") return obj.length;
    if (/^(0|[1-9]\d*)$/.test(k)) return obj[Number(k)];
    throw new Refused("array member");
  }
  if (obj instanceof Map || obj instanceof Set) {
    if (k === "size") return obj.size;
    throw new Refused("collection member");
  }
  // A property the literal did not define is read off Object.prototype: refused, not guessed.
  if (!Object.hasOwn(obj, k)) throw new Refused("not an own property");
  return (obj as Record<string, unknown>)[k];
}

function call(
  e: Node,
  scope: StaticScope,
  made: Made,
  locals: ReadonlyMap<string, unknown>,
  ev: (x: Node) => unknown,
): unknown {
  if (!Node.isCallExpression(e) || e.hasQuestionDotToken()) throw new Refused("call");
  const callee = e.getExpression();
  if (!Node.isPropertyAccessExpression(callee) || callee.hasQuestionDotToken())
    throw new Refused("call of a name");
  const method = callee.getName();
  const argNodes = e.getArguments();
  if (argNodes.some((a) => Node.isSpreadElement(a))) throw new Refused("spread argument");
  // `Object.keys(o)`, `Object.values(o)`, `Object.entries(o)` of a plain object made here.
  // `Object.freeze(o)` of one made here (iso8601-duration's `defaultDuration`): the same object,
  // which nothing else holds yet, made read-only.
  if (builtin(callee.getExpression(), "Object", scope, locals)) {
    if (!["keys", "values", "entries", "freeze"].includes(method) || argNodes.length !== 1)
      throw new Refused("Object method");
    const o = ev(argNodes[0] as Node);
    if (!isPlainObject(o, made) && !(Array.isArray(o) && made.objects.has(o)))
      throw new Refused("not made here");
    if (method === "freeze") return Object.freeze(o);
    const out =
      method === "keys"
        ? Object.keys(o)
        : method === "values"
          ? Object.values(o)
          : Object.entries(o);
    made.objects.add(out);
    if (method === "entries") for (const x of out) made.objects.add(x as object);
    return out;
  }
  // A callback is a function written here whose body is an expression (or one `return`) that is
  // itself static data of its parameters: no statement of it runs anything else.
  const callback = (a: Node): ((...xs: unknown[]) => unknown) => {
    if (!Node.isArrowFunction(a) && !Node.isFunctionExpression(a)) throw new Refused("callback");
    if (a.isAsync() || (Node.isFunctionExpression(a) && a.isGenerator()))
      throw new Refused("callback");
    const params = a.getParameters().map((p) => {
      const n = p.getNameNode();
      if (!Node.isIdentifier(n) || p.getInitializer() !== undefined || p.isRestParameter())
        throw new Refused("parameter");
      return n.getText();
    });
    const body = a.getBody();
    let expr: Node | undefined;
    if (Node.isBlock(body)) {
      const [only, ...more] = body.getStatements();
      if (more.length > 0 || only === undefined || !Node.isReturnStatement(only))
        throw new Refused("callback body");
      expr = only.getExpression();
    } else expr = body;
    const result = expr;
    return (...xs: unknown[]) => {
      const inner = new Map(locals);
      params.forEach((p, i) => inner.set(p, xs[i]));
      // `arguments` and `this` are not data.
      return result === undefined ? undefined : evaluate(result, scope, made, inner);
    };
  };
  // `Array.from({ length: n }, f)` or `Array.from(a, f)`: an array of `n` entries, or of an array
  // made here, each mapped by a static callback. A plain object made here has no accessor, and
  // neither it nor Object.prototype has `Symbol.iterator`, so only `length` and indices are read.
  if (builtin(callee.getExpression(), "Array", scope, locals) && method === "from") {
    if (argNodes.length < 1 || argNodes.length > 2) throw new Refused("arguments");
    const items = ev(argNodes[0] as Node);
    let source: unknown[];
    if (Array.isArray(items) && made.objects.has(items)) source = items;
    else if (isPlainObject(items, made)) {
      const n = Object.hasOwn(items, "length") ? items.length : undefined;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_FROM_LENGTH)
        throw new Refused("length");
      source = Array.from(items as unknown as ArrayLike<unknown>);
    } else throw new Refused("not made here");
    made.left -= source.length;
    const f = argNodes[1] === undefined ? undefined : callback(argNodes[1]);
    const r = f === undefined ? [...source] : source.map((v, i) => f(v, i));
    made.objects.add(r);
    return r;
  }
  const recv = ev(callee.getExpression());
  const out = (v: unknown): unknown => {
    if (typeof v === "object" && v !== null) made.objects.add(v);
    return v;
  };
  if (Array.isArray(recv) && made.objects.has(recv)) {
    if (!ARRAY_READS.has(method)) throw new Refused(`array method ${method}`);
    made.left -= recv.length;
    if (["map", "flatMap", "filter", "some", "every", "find", "findIndex"].includes(method)) {
      if (argNodes.length !== 1) throw new Refused("arguments");
      const f = callback(argNodes[0] as Node);
      const r = (recv as unknown as Record<string, (g: unknown) => unknown>)[method]?.call(recv, f);
      return out(r);
    }
    const args = argNodes.map((a) => ev(a));
    if (method === "concat" && !args.every((a) => Array.isArray(a) && made.objects.has(a)))
      throw new Refused("concat of something not an array made here");
    // join converts each element: only primitives, so no toString of an object runs.
    if (method === "join" && (!recv.every(primitive) || !args.every(primitive)))
      throw new Refused("join of objects");
    if (["includes", "indexOf", "slice", "at"].includes(method) && !args.every(primitive))
      throw new Refused("arguments");
    const r = (recv as unknown as Record<string, (...g: unknown[]) => unknown>)[method]?.apply(
      recv,
      args,
    );
    if (["keys", "values", "entries"].includes(method)) made.iterators.add(r as object);
    return out(r);
  }
  if (typeof recv === "string") {
    if (!STRING_READS.has(method)) throw new Refused(`string method ${method}`);
    const args = argNodes.map((a) => ev(a));
    // A string or number argument only: a RegExp's own methods would run (Symbol.split).
    if (!args.every((a) => typeof a === "string" || typeof a === "number"))
      throw new Refused("arguments");
    made.left -= recv.length / 16;
    return out(
      (recv as unknown as Record<string, (...g: unknown[]) => unknown>)[method]?.apply(recv, args),
    );
  }
  if ((recv instanceof Map || recv instanceof Set) && made.objects.has(recv)) {
    const reads = recv instanceof Map ? MAP_READS : SET_READS;
    if (!reads.has(method)) throw new Refused(`collection method ${method}`);
    const args = argNodes.map((a) => ev(a));
    const r = (recv as unknown as Record<string, (...g: unknown[]) => unknown>)[method]?.apply(
      recv,
      args,
    );
    if (["keys", "values", "entries"].includes(method)) made.iterators.add(r as object);
    return method === "get" ? r : out(r);
  }
  throw new Refused("method of something not made here");
}

/**
 * Module names whose value no code changes in place: declared once by a top-level `var`, `let` or
 * `const`, never assigned, and no member of it (through any chain of member reads) written,
 * deleted or updated, and no method of it called but the read-only built-ins above.
 *
 * Handing the value on (an argument, a property, a return, an export) is not counted: code that
 * could then change it runs at load only in a statement that is itself an effect, and the caller
 * drops every static value after such a statement (DEC-SHAVE-STATIC-DATA-001).
 */
export function frozenNames(
  sf: Node,
  topLevel: readonly Node[],
  assigned: ReadonlyMap<string, number>,
): Set<string> {
  const declaredAt = new Map<string, Node[]>();
  for (const st of topLevel)
    if (Node.isVariableStatement(st))
      for (const d of st.getDeclarations()) {
        const n = d.getNameNode();
        if (Node.isIdentifier(n))
          declaredAt.set(n.getText(), [...(declaredAt.get(n.getText()) ?? []), n]);
      }
  const out = new Set<string>();
  for (const [name, at] of declaredAt) if (at.length === 1 && !assigned.has(name)) out.add(name);
  const reads = new Set([...ARRAY_READS, ...STRING_READS, ...MAP_READS, ...SET_READS]);
  for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const name = id.getText();
    if (!out.has(name)) continue;
    const first = id.getParent();
    if (Node.isPropertyAccessExpression(first) && first.getNameNode() === id) continue;
    // Walk up the chain of member reads rooted at the name: `X`, `X.a`, `X[k].b`.
    let node: Node = id;
    let parent: Node | undefined = first;
    while (
      parent !== undefined &&
      (Node.isPropertyAccessExpression(parent) || Node.isElementAccessExpression(parent)) &&
      parent.getExpression() === node
    ) {
      node = parent;
      parent = node.getParent();
    }
    if (parent === undefined || node === id) continue;
    // A method called on it: only a read-only built-in.
    if (Node.isCallExpression(parent) && parent.getExpression() === node) {
      const m = Node.isPropertyAccessExpression(node) ? node.getName() : undefined;
      if (m === undefined || !reads.has(m)) out.delete(name);
      continue;
    }
    const written =
      (Node.isBinaryExpression(parent) &&
        parent.getLeft() === node &&
        parent.getOperatorToken().getKind() >= SyntaxKind.FirstAssignment &&
        parent.getOperatorToken().getKind() <= SyntaxKind.LastAssignment) ||
      Node.isDeleteExpression(parent) ||
      (Node.isPrefixUnaryExpression(parent) &&
        [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(
          parent.getOperatorToken(),
        )) ||
      Node.isPostfixUnaryExpression(parent) ||
      // `[X.a] = v`, `({ k: X.a } = v)`, `for (X.a of …)`: a destructuring or loop target.
      Node.isArrayLiteralExpression(parent) ||
      Node.isPropertyAssignment(parent) ||
      Node.isForInStatement(parent) ||
      Node.isForOfStatement(parent);
    if (written) {
      // In an array or object literal it is a value unless that literal is an assignment's target.
      const literal = Node.isArrayLiteralExpression(parent) || Node.isPropertyAssignment(parent);
      let top: Node | undefined = parent;
      while (
        top !== undefined &&
        (Node.isArrayLiteralExpression(top) ||
          Node.isObjectLiteralExpression(top) ||
          Node.isPropertyAssignment(top) ||
          Node.isSpreadElement(top))
      )
        top = top.getParent();
      const target =
        top !== undefined &&
        Node.isBinaryExpression(top) &&
        top.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
        top.getLeft().getPos() <= node.getPos() &&
        node.getEnd() <= top.getLeft().getEnd();
      const loopTarget =
        (Node.isForInStatement(parent) || Node.isForOfStatement(parent)) &&
        parent.getInitializer() === node;
      if (
        literal
          ? target
          : Node.isForInStatement(parent) || Node.isForOfStatement(parent)
            ? loopTarget
            : true
      )
        out.delete(name);
    }
  }
  return out;
}
