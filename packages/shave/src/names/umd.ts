// SPDX-License-Identifier: Apache-2.0
/**
 * A UMD module as the module CommonJS runs (#1832 item 4).
 *
 * A UMD build is one call: a wrapper `function (root, factory) { … }` that, under CommonJS, sets
 * `module.exports = factory()`, called with the factory. Everything the module defines is a local
 * of the factory, so the file's module declares nothing and a definition inside it has its
 * module's names as holes (bcryptjs's `compareSync` reads `bcrypt` and `safeStringCompare`).
 *
 * Under CommonJS, running such a file is running the factory's body and assigning what it returns
 * to `module.exports`. That module is given here as text: the factory's statements, its directive
 * prologue first, its final `return x;` as `module.exports = x;`. The text is used only when that is
 * exactly what the file does under CommonJS; otherwise there is none (refuse, do not guess):
 *
 * - the file's one statement is the call, its callee a function of two parameters, its arguments
 *   `this` and a function of no parameters;
 * - the wrapper uses its factory parameter only as `factory()`, and assigns `factory()` to
 *   `module.exports` (or `module["exports"]`);
 * - the factory's body ends in `return <expression>;`, returns nowhere else at its own level, and
 *   reads neither `this`, `arguments` nor `new.target` at its own level (arrow functions included):
 *   a module's `this` is `module.exports`, the factory's was undefined.
 *
 * The wrapper's other branches (AMD's `define`, a browser global) are not taken under CommonJS.
 */
import { ts } from "ts-morph";

const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e;

const isFunction = (e: ts.Expression): e is ts.FunctionExpression =>
  ts.isFunctionExpression(unwrap(e));

/** `module.exports` or `module["exports"]`. */
function isModuleExports(e: ts.Expression): boolean {
  const x = unwrap(e);
  if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) {
    const name = ts.isPropertyAccessExpression(x)
      ? x.name.text
      : ts.isStringLiteral(x.argumentExpression)
        ? x.argumentExpression.text
        : undefined;
    const obj = unwrap(x.expression);
    return name === "exports" && ts.isIdentifier(obj) && obj.text === "module";
  }
  return false;
}

/** `typeof <name> <op> "<value>"`, for one of `values`, `===`/`==` when `equal`, else `!==`/`!=`. */
function typeofIs(e: ts.Expression, name: string, values: string[], equal: boolean): boolean {
  const x = unwrap(e);
  if (!ts.isBinaryExpression(x)) return false;
  const op = x.operatorToken.kind;
  const eq = op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
  const ne =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken;
  if (!(equal ? eq : ne)) return false;
  const [t, v] = ts.isTypeOfExpression(unwrap(x.left)) ? [x.left, x.right] : [x.right, x.left];
  const to = unwrap(t);
  const vo = unwrap(v);
  return (
    ts.isTypeOfExpression(to) &&
    ts.isIdentifier(unwrap(to.expression)) &&
    (unwrap(to.expression) as ts.Identifier).text === name &&
    ts.isStringLiteral(vo) &&
    values.includes(vo.text)
  );
}

/**
 * A test every CommonJS module passes (`typeof exports === 'object' && typeof module !==
 * 'undefined'`, rollup's): the branch it rejects is never taken, and a use of the factory there
 * does not run. `typeof module.exports != "undefined"` (fnv-plus) passes too.
 */
export function trueUnderCommonJs(e: ts.Expression): boolean {
  const x = unwrap(e);
  if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return trueUnderCommonJs(x.left) && trueUnderCommonJs(x.right);
  if (ts.isIdentifier(x)) return x.text === "module" || x.text === "exports";
  if (isModuleExports(x)) return true;
  if (ts.isBinaryExpression(x) && ts.isTypeOfExpression(unwrap(x.left))) {
    const of = unwrap((unwrap(x.left) as ts.TypeOfExpression).expression);
    const v = unwrap(x.right);
    const op = x.operatorToken.kind;
    if (
      isModuleExports(of) &&
      ts.isStringLiteral(v) &&
      v.text === "undefined" &&
      (op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsToken)
    )
      return true;
  }
  return (
    typeofIs(x, "exports", ["object"], true) ||
    typeofIs(x, "module", ["object"], true) ||
    typeofIs(x, "require", ["function"], true) ||
    typeofIs(x, "exports", ["undefined"], false) ||
    typeofIs(x, "module", ["undefined"], false)
  );
}

/** A test every CommonJS module fails: `typeof exports === 'undefined'`, `typeof module === 'undefined'`. */
export function falseUnderCommonJs(e: ts.Expression): boolean {
  const x = unwrap(e);
  if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    return falseUnderCommonJs(x.left) && falseUnderCommonJs(x.right);
  return typeofIs(x, "exports", ["undefined"], true) || typeofIs(x, "module", ["undefined"], true);
}

/** The CommonJS module a UMD file runs, as text; undefined unless the file is exactly that. */
export function umdFactoryModule(source: string): string | undefined {
  return umdModuleMapped(source)?.text;
}

/**
 * umdFactoryModule, with every offset the file's plus `delta` (#2348), as iifeModuleMapped: the
 * wrapper blanked, the factory's final `return x` written in place as `module.exports = x`, and a
 * renamed `exports` parameter declared on the first line. Root names are read from it.
 */
export function umdModuleMapped(source: string): { text: string; delta: number } | undefined {
  const sf = ts.createSourceFile("umd.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const statements = sf.statements.filter((s) => !ts.isEmptyStatement(s));
  const [only] = statements;
  if (statements.length !== 1 || only === undefined || !ts.isExpressionStatement(only))
    return undefined;
  const call = unwrap(only.expression);
  if (!ts.isCallExpression(call) || !isFunction(call.expression)) return undefined;
  const wrapper = unwrap(call.expression) as ts.FunctionExpression;
  // The factory is the one function argument (slugify's `('slugify', this, function () { … })`);
  // every other argument is the module's `this` or a literal.
  const factoryAt = call.arguments.findIndex((a) => isFunction(a));
  if (factoryAt === -1 || call.arguments.filter((a) => isFunction(a)).length !== 1)
    return undefined;
  for (const a of call.arguments) {
    const x = unwrap(a);
    if (x.kind === ts.SyntaxKind.ThisKeyword || ts.isStringLiteral(x) || ts.isNumericLiteral(x))
      continue;
    if (!isFunction(a)) return undefined;
  }
  const factory = unwrap(call.arguments[factoryAt] as ts.Expression) as ts.FunctionExpression;
  if (factory.asteriskToken || factory.modifiers?.length) return undefined;
  const factoryParam = wrapper.parameters[factoryAt]?.name;
  if (factoryParam === undefined || !ts.isIdentifier(factoryParam)) return undefined;

  // Under CommonJS the wrapper uses its factory once, as `module.exports = factory()` or as
  // rollup's `factory(exports)`; `define(…, factory)` and a branch CommonJS never takes do not run.
  let mode: "return" | "exports" | undefined;
  let otherUse = false;
  // How many of `exports` and `module` the wrapper passes the factory.
  let passed = 0;
  // The factory used once: a second use in a branch CommonJS takes is another module.
  const setMode = (m: "return" | "exports"): void => {
    if (mode === undefined) mode = m;
    else otherUse = true;
  };
  const visitWrapper = (n: ts.Node): void => {
    if (ts.isConditionalExpression(n) && trueUnderCommonJs(n.condition)) {
      visitWrapper(n.condition);
      visitWrapper(n.whenTrue);
      return;
    }
    if (ts.isIfStatement(n) && trueUnderCommonJs(n.expression)) {
      visitWrapper(n.expression);
      visitWrapper(n.thenStatement);
      return;
    }
    if (ts.isIdentifier(n) && n.text === factoryParam.text && n !== factoryParam) {
      const parent = n.parent;
      const called = ts.isCallExpression(parent) && parent.expression === n;
      const toDefine =
        ts.isCallExpression(parent) &&
        ts.isIdentifier(parent.expression) &&
        parent.expression.text === "define";
      const args = called ? (parent as ts.CallExpression).arguments : undefined;
      if (args !== undefined && args.length === 0) {
        const assign = parent.parent;
        if (
          ts.isBinaryExpression(assign) &&
          assign.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          assign.right === parent &&
          isModuleExports(assign.left)
        )
          setMode("return");
        // Any other call in a branch CommonJS takes (slugify's `module.exports['default'] =
        // factory()`) makes a second module, which one module cannot be.
        else otherUse = true;
      } else if (
        args !== undefined &&
        (args.length === 1 || args.length === 2) &&
        args.every(
          (a, i) =>
            ts.isIdentifier(unwrap(a)) &&
            (unwrap(a) as ts.Identifier).text === (i === 0 ? "exports" : "module"),
        )
      ) {
        // rollup's `factory(exports)`, babel's `factory(exports, module)` (toposort-class).
        setMode("exports");
        passed = args.length;
      } else if (!toDefine) otherUse = true;
    }
    ts.forEachChild(n, visitWrapper);
  };
  if (wrapper.body === undefined) return undefined;
  visitWrapper(wrapper.body);
  if (mode === undefined || otherUse) return undefined;
  if (mode === "return" && factory.parameters.length !== 0) return undefined;
  if (mode === "exports") return exportsFactoryModule(source, sf, factory, passed);

  // The factory's own level: no `this`, `arguments`, `new.target`, and one return, at the end.
  const body = factory.body.statements;
  const last = body[body.length - 1];
  if (last === undefined || !ts.isReturnStatement(last) || last.expression === undefined)
    return undefined;
  let refused = false;
  const visitFactory = (n: ts.Node): void => {
    if (refused) return;
    // A nested function has its own `this`, `arguments` and returns; an arrow has only returns.
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassLike(n)) return;
    if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n)) return;
    if (ts.isArrowFunction(n)) {
      const visitArrow = (m: ts.Node): void => {
        if (refused) return;
        if (ts.isFunctionDeclaration(m) || ts.isFunctionExpression(m) || ts.isClassLike(m)) return;
        if (
          m.kind === ts.SyntaxKind.ThisKeyword ||
          (ts.isIdentifier(m) && m.text === "arguments") ||
          ts.isMetaProperty(m)
        )
          refused = true;
        ts.forEachChild(m, visitArrow);
      };
      ts.forEachChild(n, visitArrow);
      return;
    }
    if (
      n.kind === ts.SyntaxKind.ThisKeyword ||
      (ts.isIdentifier(n) && n.text === "arguments") ||
      ts.isMetaProperty(n) ||
      (ts.isReturnStatement(n) && n !== last)
    ) {
      refused = true;
      return;
    }
    ts.forEachChild(n, visitFactory);
  };
  for (const s of body) visitFactory(s);
  if (refused) return undefined;

  // The wrapper blanked, the final `return` written as the module's export in its place.
  const blank = (t: string) => t.replace(/[^\r\n\u2028\u2029]/g, " ");
  const from = factory.body.getStart(sf) + 1;
  const to = factory.body.end - 1;
  const at = last.getStart(sf);
  return {
    text: `${blank(source.slice(0, from))}${source.slice(from, at)}module.exports =${source.slice(at + "return".length, to)}${blank(source.slice(to))}`,
    delta: 0,
  };
}

/**
 * rollup's UMD factory, `factory(exports)` under CommonJS (#2348: compare-versions, hash-wasm), or
 * babel's, `factory(exports, module)` (toposort-class): its statements as the module's, its first
 * parameter the module's `exports` and its second the module's `module` (each declared after the
 * directive prologue where it has another name). Undefined where its own level returns or reads
 * `this`, `arguments` or `new.target`, or it has a parameter the wrapper passes nothing.
 */
function exportsFactoryModule(
  source: string,
  sf: ts.SourceFile,
  factory: ts.FunctionExpression,
  passed: number,
): { text: string; delta: number } | undefined {
  // A parameter the wrapper passes nothing is undefined, not the module's binding.
  if (factory.parameters.length > passed) return undefined;
  for (const p of factory.parameters)
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) return undefined;
  let refused = false;
  const visit = (n: ts.Node): void => {
    if (refused) return;
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassLike(n)) return;
    if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n)) return;
    if (
      n.kind === ts.SyntaxKind.ThisKeyword ||
      (ts.isIdentifier(n) && n.text === "arguments") ||
      ts.isMetaProperty(n) ||
      (ts.isReturnStatement(n) &&
        ts.findAncestor(n, (a) => a === factory || ts.isArrowFunction(a)) === factory)
    ) {
      refused = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  for (const st of factory.body.statements) visit(st);
  if (refused) return undefined;
  const body = factory.body.statements;
  // Each parameter bound to what the wrapper passes: `exports`, then `module`. A parameter named
  // as the other, or as `require`, would read the wrong binding once declared at module level.
  const names = factory.parameters.map((p) => (p.name as ts.Identifier).text);
  const bound = ["exports", "module"];
  if (names.some((n, i) => n === "require" || (bound.includes(n) && n !== bound[i])))
    return undefined;
  const blank = (t: string) => t.replace(/[^\r\n\u2028\u2029]/g, " ");
  const from = factory.body.getStart(sf) + 1;
  const to = factory.body.end - 1;
  const inner = `${blank(source.slice(0, from))}${source.slice(from, to)}${blank(source.slice(to))}`;
  const renamed = names.flatMap((n, i) => (n === bound[i] ? [] : [`var ${n} = ${bound[i]}; `]));
  if (renamed.length === 0) return { text: inner, delta: 0 };
  const strict = body.some(
    (st, i) =>
      body
        .slice(0, i + 1)
        .every((x) => ts.isExpressionStatement(x) && ts.isStringLiteral(x.expression)) &&
      ts.isExpressionStatement(st) &&
      ts.isStringLiteral(st.expression) &&
      st.expression.text === "use strict",
  );
  const head = `${strict ? "'use strict'; " : ""}${renamed.join("")}`;
  return { text: `${head}${inner}`, delta: head.length };
}

/**
 * A file whose one statement is an immediately called function of no parameters (#2128: lodash's
 * `;(function () { … }.call(this));`), as the module CommonJS runs: the function's statements,
 * the wrapper replaced by spaces so that each offset and line is the file's. Its `var`s are then
 * the module's, as they were the function's; neither is visible outside.
 *
 * Only where that is exactly what the file does: the call is `(function () { … })()` or
 * `(function () { … }).call(this)`, the function is neither async nor a generator, and at its own
 * level (arrows included) it returns nowhere and reads none of `this`, `arguments` and `new.target`
 * (its `this` is undefined, or the module's under `.call(this)`; a statement's `this` is neither),
 * and declares none of the names CommonJS's wrapper gives a module. Otherwise undefined.
 */
export function iifeModule(source: string): string | undefined {
  return iifeModuleMapped(source)?.text;
}

/**
 * iifeModule, with how far the module's text is ahead of the file's (#2348): a function whose
 * parameters receive arguments (ipaddr.js's `(function (root) { … }(this))`, utf8's `(…(typeof
 * exports === 'undefined' ? this.utf8 = {} : exports))`) is its statements after a declaration of
 * each parameter, bound to its argument as CommonJS evaluates it (a module's `this` is `exports`):
 * `var root = exports;`. The declarations go on the file's first line, so every line of the module
 * is the file's, and an offset in the module is the file's plus `delta`. An argument that holds a
 * function or class, or reads `arguments` or `new.target`, more arguments than parameters, or a
 * parameter that is not a plain name, is refused.
 */
export function iifeModuleMapped(source: string): { text: string; delta: number } | undefined {
  const sf = ts.createSourceFile("iife.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const statements = sf.statements.filter((s) => !ts.isEmptyStatement(s));
  const [only] = statements;
  if (statements.length !== 1 || only === undefined || !ts.isExpressionStatement(only))
    return revealingModuleMapped(source, sf);
  const call = unwrap(only.expression);
  if (!ts.isCallExpression(call)) return undefined;
  const callee = unwrap(call.expression);
  let fn: ts.FunctionExpression | undefined;
  if (isFunction(callee)) fn = unwrap(callee) as ts.FunctionExpression;
  else if (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "call" &&
    isFunction(callee.expression) &&
    call.arguments.length === 1 &&
    unwrap(call.arguments[0] as ts.Expression).kind === ts.SyntaxKind.ThisKeyword
  ) {
    fn = unwrap(callee.expression) as ts.FunctionExpression;
  }
  if (fn === undefined || fn.asteriskToken) return undefined;
  // Each parameter a plain name, bound to its argument (or undefined); no argument past them.
  const args = ts.isPropertyAccessExpression(callee) ? [] : [...call.arguments];
  if (args.length > fn.parameters.length) return undefined;
  const params: string[] = [];
  for (const p of fn.parameters) {
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) return undefined;
    if (["require", "module", "__filename", "__dirname"].includes(p.name.text)) return undefined;
    params.push(p.name.text);
  }
  const argText: string[] = [];
  for (const a of args) {
    let bad = false;
    const edits: { from: number; to: number }[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionLike(n) || ts.isClassLike(n)) bad = true;
      else if (ts.isIdentifier(n) && n.text === "arguments") bad = true;
      else if (ts.isMetaProperty(n)) bad = true;
      else if (n.kind === ts.SyntaxKind.ThisKeyword)
        edits.push({ from: n.getStart(sf), to: n.end });
      if (!bad) ts.forEachChild(n, visit);
    };
    visit(a);
    if (bad) return undefined;
    let t = source.slice(a.getStart(sf), a.end);
    for (const e of edits.sort((x, y) => y.from - x.from))
      t = `${t.slice(0, e.from - a.getStart(sf))}exports${t.slice(e.to - a.getStart(sf))}`;
    if (/[\r\n\u2028\u2029]/.test(t)) return undefined;
    argText.push(t);
  }
  if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return undefined;
  let refused = false;
  const visit = (n: ts.Node): void => {
    if (refused) return;
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassLike(n)) return;
    if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n)) return;
    if (
      ts.isReturnStatement(n) ||
      (ts.isIdentifier(n) && n.text === "arguments") ||
      ts.isMetaProperty(n) ||
      n.kind === ts.SyntaxKind.ThisKeyword
    ) {
      // An arrow's own return is its own, not the function's.
      if (
        !ts.isReturnStatement(n) ||
        ts.findAncestor(n, (a) => a === fn || ts.isArrowFunction(a)) === fn
      ) {
        refused = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  for (const s of fn.body.statements) visit(s);
  if (refused) return undefined;
  // A name the function declares at its own level that CommonJS's wrapper gives the module: at
  // module level it would be that parameter, not a new name. `var exports = …` (hi-base32's
  // `var exports = { … }; module.exports = exports`) is the same either way once it is assigned,
  // since Node reads `module.exports`: it is kept where nothing names `exports` before it, where the
  // function's own hoisted `exports` would be undefined and the module's is the wrapper's object.
  const declaredAt = (names: ReadonlySet<string>): number[] => {
    const at: number[] = [];
    const visit = (n: ts.Node): void => {
      if (
        (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) &&
        n.name &&
        names.has(n.name.text)
      )
        at.push(n.getStart(sf));
      if (ts.isVariableDeclaration(n) && bindsWrapperName(n.name, names)) at.push(n.getStart(sf));
      if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
      ts.forEachChild(n, visit);
    };
    for (const s of fn.body.statements) visit(s);
    return at;
  };
  if (declaredAt(new Set(["require", "module", "__filename", "__dirname"])).length > 0)
    return undefined;
  const exportsAt = declaredAt(new Set(["exports"]));
  if (exportsAt.length > 0 && !params.includes("exports")) {
    const first = Math.min(...exportsAt);
    let earlier = false;
    const visit = (n: ts.Node): void => {
      if (earlier || n.getStart(sf) >= first) return;
      if (ts.isIdentifier(n) && n.text === "exports") {
        const p = n.parent;
        if (
          !(ts.isPropertyAccessExpression(p) && p.name === n) &&
          !(ts.isPropertyAssignment(p) && p.name === n)
        )
          earlier = true;
      }
      ts.forEachChild(n, visit);
    };
    for (const s of fn.body.statements) visit(s);
    if (earlier) return undefined;
  }
  // The wrapper blanked, every other character where it was: a name's offset and line in the
  // module are its offset and line in the file.
  const blank = (t: string) => t.replace(/[^\r\n\u2028\u2029]/g, " ");
  const from = fn.body.getStart(sf) + 1;
  const to = fn.body.end - 1;
  const body = `${blank(source.slice(0, from))}${source.slice(from, to)}${blank(source.slice(to))}`;
  if (params.length === 0) return { text: body, delta: 0 };
  // The function's directive prologue is the module's: a `'use strict'` body stays strict.
  const strict = fn.body.statements.some(
    (st, i) =>
      fn.body.statements
        .slice(0, i + 1)
        .every((x) => ts.isExpressionStatement(x) && ts.isStringLiteral(x.expression)) &&
      ts.isExpressionStatement(st) &&
      ts.isStringLiteral(st.expression) &&
      st.expression.text === "use strict",
  );
  const head = `${strict ? "'use strict'; " : ""}${params.map((p, i) => `var ${p} = ${argText[i] ?? "undefined"};`).join(" ")} `;
  return { text: `${head}${body}`, delta: head.length };
}

/**
 * The revealing-module pattern (#2348: fnv-plus), as the module CommonJS runs: `var X = (function
 * () { …; return E; })();` followed only by `module.exports = X`, bare or under a test every
 * CommonJS module passes (`if (typeof module != "undefined" && …) module.exports = X;`, its else
 * branch never taken). The function's statements are the module's, its final `return` written in
 * place as `module.exports =`, the wrapper and the export statements blanked: every offset and line
 * before that return is the file's.
 *
 * Only where that is exactly what the file does: no parameters and no arguments, neither async nor
 * a generator; at its own level (arrows included) no other return and no `this`, `arguments` or
 * `new.target`; it declares none of the names CommonJS's wrapper gives a module, nor `X`, and reads
 * no `X` (which it would read before `X` is assigned); the returned expression makes no function
 * or class (its offsets follow the longer `module.exports =`); and the statements after it read
 * none of the names the function declares. Otherwise undefined.
 */
function revealingModuleMapped(
  source: string,
  sf: ts.SourceFile,
): { text: string; delta: number } | undefined {
  const statements = sf.statements.filter((st) => !ts.isEmptyStatement(st));
  const [first, ...rest] = statements;
  if (first === undefined || rest.length === 0 || !ts.isVariableStatement(first)) return undefined;
  const [decl, ...others] = first.declarationList.declarations;
  if (decl === undefined || others.length > 0 || !ts.isIdentifier(decl.name)) return undefined;
  const name = decl.name.text;
  const call = decl.initializer === undefined ? undefined : unwrap(decl.initializer);
  if (call === undefined || !ts.isCallExpression(call) || call.arguments.length > 0)
    return undefined;
  if (!isFunction(call.expression)) return undefined;
  const fn = unwrap(call.expression) as ts.FunctionExpression;
  if (fn.asteriskToken || fn.modifiers?.length || fn.parameters.length > 0) return undefined;
  const body = fn.body.statements;
  const last = body[body.length - 1];
  if (last === undefined || !ts.isReturnStatement(last) || last.expression === undefined)
    return undefined;
  // Each statement after it exports X under CommonJS, and nothing else.
  const exportsName = (st: ts.Statement): boolean => {
    const e = ts.isBlock(st) && st.statements.length === 1 ? st.statements[0] : st;
    if (e === undefined || !ts.isExpressionStatement(e)) return false;
    const x = unwrap(e.expression);
    return (
      ts.isBinaryExpression(x) &&
      x.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isModuleExports(x.left) &&
      ts.isIdentifier(unwrap(x.right)) &&
      (unwrap(x.right) as ts.Identifier).text === name
    );
  };
  for (const st of rest)
    if (
      !exportsName(st) &&
      !(ts.isIfStatement(st) && trueUnderCommonJs(st.expression) && exportsName(st.thenStatement))
    )
      return undefined;
  // Its own level: one return, at the end; no `this`, `arguments` or `new.target`.
  let refused = false;
  const visit = (n: ts.Node): void => {
    if (refused) return;
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassLike(n)) return;
    if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n)) return;
    if (ts.isReturnStatement(n) && n !== last && !ts.findAncestor(n, ts.isArrowFunction))
      refused = true;
    else if (
      n.kind === ts.SyntaxKind.ThisKeyword ||
      (ts.isIdentifier(n) && n.text === "arguments") ||
      ts.isMetaProperty(n)
    )
      refused = true;
    ts.forEachChild(n, visit);
  };
  for (const st of body) visit(st);
  // The returned expression makes no function or class.
  const makes = (n: ts.Node): boolean =>
    ts.isFunctionLike(n) || ts.isClassLike(n) || (ts.forEachChild(n, makes) ?? false);
  if (refused || makes(last.expression)) return undefined;
  // The names it declares at its own level (a nested function's are its own).
  const declared = new Set<string>();
  const bind = (b: ts.BindingName): void => {
    if (ts.isIdentifier(b)) declared.add(b.text);
    else for (const e of b.elements) if (!ts.isOmittedExpression(e)) bind(e.name);
  };
  const collect = (n: ts.Node): void => {
    if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) {
      declared.add(n.name.text);
      return;
    }
    if (ts.isVariableDeclaration(n)) bind(n.name);
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    ts.forEachChild(n, collect);
  };
  for (const st of body) collect(st);
  for (const w of ["require", "module", "exports", "__filename", "__dirname", name])
    if (declared.has(w)) return undefined;
  // It reads no X; what follows it reads none of its names.
  const reads = (n: ts.Node, names: ReadonlySet<string>): boolean =>
    (ts.isIdentifier(n) &&
      names.has(n.text) &&
      !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
      !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) ||
    (ts.forEachChild(n, (c) => reads(c, names)) ?? false);
  if (body.some((st) => reads(st, new Set([name])))) return undefined;
  if (rest.some((st) => reads(st, declared))) return undefined;
  const blank = (t: string) => t.replace(/[^\r\n\u2028\u2029]/g, " ");
  const from = fn.body.getStart(sf) + 1;
  const to = fn.body.end - 1;
  const at = last.getStart(sf);
  return {
    text: `${blank(source.slice(0, from))}${source.slice(from, at)}module.exports =${source.slice(at + "return".length, to)}${blank(source.slice(to))}`,
    delta: 0,
  };
}

function bindsWrapperName(name: ts.BindingName, names: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(name)) return names.has(name.text);
  return name.elements.some((e) => !ts.isOmittedExpression(e) && bindsWrapperName(e.name, names));
}
