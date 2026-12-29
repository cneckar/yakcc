// SPDX-License-Identifier: Apache-2.0
/**
 * `fresh-stores` (DEC-SHAVE-FRESH-STORES-001; the steward, #1667 12-29 03:45): a counted loop at a
 * module's top level that only stores into fresh objects the module made as literals runs nothing
 * of the program's, and each object's stores are seen only by what reads that object. Such a loop
 * is split into one loop per object, in the body's order, each writing its one object; the slice
 * then keeps a loop only once it keeps the object (a statement it keeps reads the name), and a
 * fresh object no root reads leaves with its stores.
 *
 * react-native-uuid's `utils.js`, as it writes it:
 *
 *     const _byteToHex = [];
 *     const _hexToByte = {};
 *     for (let i = 0; i < 256; i++) {
 *         _byteToHex[i] = (i + 0x100).toString(16).slice(1);
 *         _hexToByte[_byteToHex[i]] = i;
 *     }
 *
 * is two loops, one filling each table. `unsafeStringify` reads `_byteToHex` only, and keeps the first.
 *
 * Why two loops run as one did. Every key and value is a number or a string computed from the loop's
 * counter, literals, and built-in methods of numbers and strings that read only their receiver and
 * arguments; it runs no code of the program's and throws nothing. Every store is into an object the
 * module made as a literal with no accessor, which nothing but these stores and plain reads touches
 * (no alias, no call with it, no `delete`, no other store): a store into it runs no setter and
 * cannot throw (an array's key is the counter, a valid index; an object's value is a primitive, so a
 * `__proto__` key sets nothing). Each object is stored by one statement of the body, and a later
 * statement reads an earlier object only as `o[i]` where that object's key is the counter: each turn
 * writes a key no other turn writes, so after the first loop `o[i]` holds what it held in turn `i`.
 * No statement reads its own object or a later one. So the stores into each object happen in the
 * same order with the same keys and values, and no store's result is seen by another store.
 *
 * Refused, at the least (each by a test): an object read through anything but a member read (an
 * alias, an argument, a spread, a shorthand, a method call on it, a `delete`, a compound or update
 * assignment, a store outside such a loop); an object made by a call, a `new` or a class; a key or
 * value that calls the program, reads a module name other than such an object, or reads a later
 * object or its own; a store inside the key or value (`a[b[i] = x]`); an object with a getter or
 * setter; a counter that is `var`, assigned in the body, or not counted by `++`/`+= 1` from an
 * integer literal to a literal bound; an array key other than the counter; an object stored by two
 * statements of the body.
 */
import { Node, type SourceFile, type Statement, SyntaxKind, ts } from "ts-morph";

/** A loop the rule splits: the text of each loop it becomes, and the object each one writes. */
export interface FreshStoreLoop {
  readonly loops: readonly { readonly text: string; readonly writes: string }[];
}

type Kind = "number" | "string";

/** The fresh objects a module made as literals with no accessor: name to whether it is an array. */
function freshObjects(sf: SourceFile): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const st of sf.getStatements()) {
    if (!Node.isVariableStatement(st) || st.getDeclarationKind() !== "const") continue;
    for (const d of st.getDeclarations()) {
      const name = d.getNameNode();
      const init = d.getInitializer();
      if (!Node.isIdentifier(name) || init === undefined) continue;
      if (Node.isArrayLiteralExpression(init) && init.getElements().length === 0)
        out.set(name.getText(), true);
      else if (Node.isObjectLiteralExpression(init) && init.getProperties().length === 0)
        out.set(name.getText(), false);
    }
  }
  return out;
}

/** The counter of `for (let i = A; i < B; i++)`, with A and B integer literals, and B. */
function counterOf(loop: Node): { name: string; from: number; to: number } | undefined {
  if (!Node.isForStatement(loop)) return undefined;
  const init = loop.getInitializer();
  const cond = loop.getCondition();
  const step = loop.getIncrementor();
  if (init === undefined || cond === undefined || step === undefined) return undefined;
  if (!Node.isVariableDeclarationList(init) || (init.getFlags() & ts.NodeFlags.Let) === 0)
    return undefined;
  const [d, ...more] = init.getDeclarations();
  if (d === undefined || more.length > 0) return undefined;
  const name = d.getNameNode();
  const start = d.getInitializer();
  if (!Node.isIdentifier(name) || start === undefined || !Node.isNumericLiteral(start))
    return undefined;
  const from = start.getLiteralValue();
  if (!Number.isInteger(from) || from < 0) return undefined;
  const i = name.getText();
  if (
    !Node.isBinaryExpression(cond) ||
    cond.getLeft().getText() !== i ||
    !Node.isNumericLiteral(cond.getRight())
  )
    return undefined;
  const op = cond.getOperatorToken().getKind();
  const bound = (cond.getRight() as import("ts-morph").NumericLiteral).getLiteralValue();
  if (!Number.isInteger(bound)) return undefined;
  const to =
    op === SyntaxKind.LessThanToken
      ? bound - 1
      : op === SyntaxKind.LessThanEqualsToken
        ? bound
        : undefined;
  // Every index a valid array index: a store at it cannot throw.
  if (to === undefined || to > 4294967294) return undefined;
  const counted =
    ((Node.isPostfixUnaryExpression(step) || Node.isPrefixUnaryExpression(step)) &&
      step.getOperatorToken() === SyntaxKind.PlusPlusToken &&
      step.getOperand().getText() === i) ||
    (Node.isBinaryExpression(step) &&
      step.getOperatorToken().getKind() === SyntaxKind.PlusEqualsToken &&
      step.getLeft().getText() === i &&
      step.getRight().getText() === "1");
  return counted ? { name: i, from, to } : undefined;
}

const ARITHMETIC = new Set([
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.SlashToken,
  SyntaxKind.PercentToken,
  SyntaxKind.BarToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.CaretToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.GreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
]);

/**
 * The kind of a key or value the rule takes, or undefined: literals, the counter, arithmetic on
 * numbers, `+` on strings, a number's `toString(<2..36>)`, a string's `slice`, `toLowerCase` and
 * `toUpperCase` with number arguments, and `o[i]` of an earlier object whose key is the counter.
 */
function kindOf(e: Node, counter: string, earlier: ReadonlyMap<string, Kind>): Kind | undefined {
  if (Node.isParenthesizedExpression(e)) return kindOf(e.getExpression(), counter, earlier);
  if (Node.isNumericLiteral(e)) return "number";
  if (Node.isStringLiteral(e) || Node.isNoSubstitutionTemplateLiteral(e)) return "string";
  if (Node.isIdentifier(e)) return e.getText() === counter ? "number" : undefined;
  if (Node.isPrefixUnaryExpression(e)) {
    const op = e.getOperatorToken();
    if (op !== SyntaxKind.MinusToken && op !== SyntaxKind.PlusToken && op !== SyntaxKind.TildeToken)
      return undefined;
    return kindOf(e.getOperand(), counter, earlier) === "number" ? "number" : undefined;
  }
  if (Node.isBinaryExpression(e)) {
    const op = e.getOperatorToken().getKind();
    if (!ARITHMETIC.has(op)) return undefined;
    const a = kindOf(e.getLeft(), counter, earlier);
    const b = kindOf(e.getRight(), counter, earlier);
    if (a === undefined || b === undefined) return undefined;
    if (a === "number" && b === "number") return "number";
    return op === SyntaxKind.PlusToken ? "string" : undefined;
  }
  if (Node.isElementAccessExpression(e)) {
    const obj = e.getExpression();
    const key = e.getArgumentExpression();
    if (!Node.isIdentifier(obj) || key === undefined || key.getText() !== counter) return undefined;
    return earlier.get(obj.getText());
  }
  if (Node.isCallExpression(e)) {
    const callee = e.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) return undefined;
    const receiver = kindOf(callee.getExpression(), counter, earlier);
    const args = e.getArguments();
    const method = callee.getName();
    if (receiver === "number" && method === "toString") {
      if (args.length === 0) return "string";
      const [r] = args;
      if (args.length !== 1 || r === undefined || !Node.isNumericLiteral(r)) return undefined;
      const radix = r.getLiteralValue();
      return Number.isInteger(radix) && radix >= 2 && radix <= 36 ? "string" : undefined;
    }
    if (receiver === "string" && method === "slice" && args.length <= 2)
      return args.every((a) => kindOf(a, counter, earlier) === "number") ? "string" : undefined;
    if (
      receiver === "string" &&
      (method === "toLowerCase" || method === "toUpperCase") &&
      args.length === 0
    )
      return "string";
    return undefined;
  }
  return undefined;
}

/** A store `o[k] = v` (or `o.k = v`) of the body: the object, its key and its value. */
function storeOf(
  st: Node,
): { object: string; key: Node | undefined; name?: string; value: Node; target: Node } | undefined {
  if (!Node.isExpressionStatement(st)) return undefined;
  const e = st.getExpression();
  if (!Node.isBinaryExpression(e) || e.getOperatorToken().getKind() !== SyntaxKind.EqualsToken)
    return undefined;
  const target = e.getLeft();
  if (Node.isElementAccessExpression(target)) {
    const obj = target.getExpression();
    const key = target.getArgumentExpression();
    if (!Node.isIdentifier(obj) || key === undefined) return undefined;
    return { object: obj.getText(), key, value: e.getRight(), target };
  }
  if (Node.isPropertyAccessExpression(target)) {
    const obj = target.getExpression();
    if (!Node.isIdentifier(obj)) return undefined;
    return {
      object: obj.getText(),
      key: undefined,
      name: target.getName(),
      value: e.getRight(),
      target,
    };
  }
  return undefined;
}

/**
 * Whether every use of `name` in the module is its declaration, a member read, a store `targets`
 * holds, or the value of `exports.k = name` at the top level.
 */
function onlyRead(sf: SourceFile, name: string, targets: ReadonlySet<Node>): boolean {
  for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id.getText() !== name) continue;
    const p = id.getParent();
    if (p === undefined) return false;
    // A property's name, not a reference to the binding.
    if (Node.isPropertyAccessExpression(p) && p.getNameNode() === id) continue;
    if (
      (Node.isPropertyAssignment(p) ||
        Node.isMethodDeclaration(p) ||
        Node.isPropertyDeclaration(p)) &&
      p.getNameNode() === id
    )
      continue;
    if (Node.isVariableDeclaration(p) && p.getNameNode() === id) {
      // Its own declaration, at the top level; any other is another binding of the name.
      if (p.getVariableStatement()?.getParent() !== sf) return false;
      continue;
    }
    if (
      (Node.isPropertyAccessExpression(p) || Node.isElementAccessExpression(p)) &&
      p.getExpression() === id
    ) {
      if (targets.has(p)) continue;
      // A member read: not written, deleted, updated or called.
      const up = p.getParent();
      if (up === undefined) return false;
      if (
        Node.isBinaryExpression(up) &&
        up.getLeft() === p &&
        up.getOperatorToken().getKind() >= SyntaxKind.FirstAssignment &&
        up.getOperatorToken().getKind() <= SyntaxKind.LastAssignment
      )
        return false;
      if (Node.isDeleteExpression(up) || Node.isCallExpression(up)) {
        if (Node.isCallExpression(up) && up.getExpression() !== p) continue;
        return false;
      }
      if (Node.isPostfixUnaryExpression(up) || Node.isPrefixUnaryExpression(up)) {
        const op = up.getOperatorToken();
        if (op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken) return false;
      }
      if ((Node.isForInStatement(up) || Node.isForOfStatement(up)) && up.getInitializer() === p)
        return false;
      if (Node.isArrayLiteralExpression(up) || Node.isObjectLiteralExpression(up)) {
        // A destructuring target (`[o[0]] = x`) writes it.
        const assign = up.getParentWhile((n) => !Node.isStatement(n));
        if (assign !== undefined && /=/.test(assign.getText())) return false;
      }
      continue;
    }
    // `exports.k = name;` or `module.exports.k = name;` at the top level: the exports hold it, read
    // by a module that reads them; the slice keeps it, and so the object, when they are read.
    if (
      Node.isBinaryExpression(p) &&
      p.getRight() === id &&
      p.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
      /^(?:module\.)?exports\.[A-Za-z_$][\w$]*$/.test(p.getLeft().getText()) &&
      Node.isExpressionStatement(p.getParent()) &&
      p.getParent()?.getParent() === sf
    )
      continue;
    return false;
  }
  return true;
}

/** The module's top-level loops the rule takes, by statement. */
export function freshStoreLoops(sf: SourceFile): Map<Statement, FreshStoreLoop> {
  const out = new Map<Statement, FreshStoreLoop>();
  const fresh = freshObjects(sf);
  if (fresh.size === 0) return out;
  const declaredAt = new Map<string, number>();
  for (const [i, st] of sf.getStatements().entries())
    if (Node.isVariableStatement(st))
      for (const d of st.getDeclarations()) declaredAt.set(d.getName(), i);
  const taken: { st: Statement; targets: Node[]; objects: string[]; texts: string[] }[] = [];
  for (const [at, st] of sf.getStatements().entries()) {
    const counter = counterOf(st);
    if (counter === undefined || !Node.isForStatement(st)) continue;
    const body = st.getStatement();
    const stmts = Node.isBlock(body) ? body.getStatements() : [body];
    if (stmts.length === 0) continue;
    const earlier = new Map<string, Kind>();
    const seen = new Set<string>();
    const targets: Node[] = [];
    const objects: string[] = [];
    let ok = true;
    for (const s of stmts) {
      const store = storeOf(s);
      if (store === undefined || seen.has(store.object)) {
        ok = false;
        break;
      }
      const isArray = fresh.get(store.object);
      const declared = declaredAt.get(store.object);
      if (isArray === undefined || declared === undefined || declared >= at) {
        ok = false;
        break;
      }
      // An array is stored at the counter only: every key a valid index, each turn its own.
      if (isArray && store.key?.getText() !== counter.name) {
        ok = false;
        break;
      }
      if (store.key !== undefined && kindOf(store.key, counter.name, earlier) === undefined) {
        ok = false;
        break;
      }
      const value = kindOf(store.value, counter.name, earlier);
      if (value === undefined) {
        ok = false;
        break;
      }
      seen.add(store.object);
      // A later statement may read it as `o[i]` only where its key is the counter.
      if (store.key?.getText() === counter.name) earlier.set(store.object, value);
      targets.push(store.target);
      objects.push(store.object);
    }
    if (!ok) continue;
    const head = `for (${st.getInitializer()?.getText()}; ${st.getCondition()?.getText()}; ${st.getIncrementor()?.getText()})`;
    taken.push({
      st,
      targets,
      objects,
      texts: stmts.map((s) => `${head} {\n    ${s.getText()}\n}`),
    });
  }
  // Each object touched only by these loops' stores and by member reads, module-wide.
  const allTargets = new Set(taken.flatMap((t) => t.targets));
  const clean = new Map<string, boolean>();
  const isClean = (o: string): boolean => {
    let c = clean.get(o);
    if (c === undefined) {
      c = onlyRead(sf, o, allTargets);
      clean.set(o, c);
    }
    return c;
  };
  for (const t of taken) {
    if (!t.objects.every(isClean)) continue;
    out.set(t.st, {
      loops: t.objects.map((o, i) => ({
        text: t.objects.length === 1 ? t.st.getText() : (t.texts[i] as string),
        writes: o,
      })),
    });
  }
  return out;
}
