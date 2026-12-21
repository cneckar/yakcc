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

/** The CommonJS module a UMD file runs, as text; undefined unless the file is exactly that. */
export function umdFactoryModule(source: string): string | undefined {
  const sf = ts.createSourceFile("umd.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const statements = sf.statements.filter((s) => !ts.isEmptyStatement(s));
  const [only] = statements;
  if (statements.length !== 1 || only === undefined || !ts.isExpressionStatement(only))
    return undefined;
  const call = unwrap(only.expression);
  if (!ts.isCallExpression(call) || !isFunction(call.expression)) return undefined;
  const wrapper = unwrap(call.expression) as ts.FunctionExpression;
  const [rootArg, factoryArg] = call.arguments;
  if (
    call.arguments.length !== 2 ||
    rootArg === undefined ||
    factoryArg === undefined ||
    unwrap(rootArg).kind !== ts.SyntaxKind.ThisKeyword ||
    !isFunction(factoryArg) ||
    wrapper.parameters.length !== 2
  )
    return undefined;
  const factory = unwrap(factoryArg) as ts.FunctionExpression;
  if (factory.parameters.length !== 0 || factory.asteriskToken || factory.modifiers?.length)
    return undefined;
  const factoryParam = wrapper.parameters[1]?.name;
  if (factoryParam === undefined || !ts.isIdentifier(factoryParam)) return undefined;

  // The wrapper uses its factory only as `factory()`, and once as `module.exports = factory()`.
  let exportsIt = false;
  let otherUse = false;
  const visitWrapper = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n.text === factoryParam.text && n !== factoryParam) {
      const parent = n.parent;
      const called = ts.isCallExpression(parent) && parent.expression === n;
      // `define([], factory)` hands the factory to AMD, a branch CommonJS does not take.
      const toDefine =
        ts.isCallExpression(parent) &&
        ts.isIdentifier(parent.expression) &&
        parent.expression.text === "define";
      if (called && (parent as ts.CallExpression).arguments.length === 0) {
        const assign = parent.parent;
        if (
          ts.isBinaryExpression(assign) &&
          assign.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          assign.right === parent &&
          isModuleExports(assign.left)
        )
          exportsIt = true;
      } else if (!toDefine) otherUse = true;
    }
    ts.forEachChild(n, visitWrapper);
  };
  if (wrapper.body === undefined) return undefined;
  visitWrapper(wrapper.body);
  if (!exportsIt || otherUse) return undefined;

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

  const text = (n: ts.Node) => source.slice(n.getStart(sf), n.end);
  return [...body.slice(0, -1).map(text), `module.exports = ${text(last.expression)};`, ""].join(
    "\n",
  );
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
    return undefined;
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

function bindsWrapperName(name: ts.BindingName, names: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(name)) return names.has(name.text);
  return name.elements.some((e) => !ts.isOmittedExpression(e) && bindsWrapperName(e.name, names));
}
