// SPDX-License-Identifier: Apache-2.0
/**
 * Emitted TypeScript that `tsc --strict` accepts (#2348). The emitter writes the types a contract
 * gives; the rest of a declaration's type is TypeScript's to infer, and where it cannot (a parameter
 * no contract types, a `let` assigned on several paths, an object literal given members after it is
 * made, a caught value read as an object), this pass writes `any` on that declaration, as the
 * checker shows it is needed: it checks the text with every strict option, and for each error at a
 * name of a local variable or parameter (or an expression rooted at one) it annotates that
 * declaration (or replaces its `unknown`, a contract's "not known"), then checks again. An error it cannot trace to such a declaration is not guessed at:
 * the pass throws with it.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Node, Project, type SourceFile, ts } from "ts-morph";
import { ECMASCRIPT } from "./base-set.js";

/**
 * The compiler options the emitted text is checked under: `--strict`, ES2024 (what Node 20 and
 * later run, regular expressions' `v` flag included), no DOM, no emit, and Node's own types
 * (`@types/node`), as a Node project has them: a global Node gives (`process`, `setTimeout`,
 * `Buffer`, `navigator`) is typed as Node types it, and one no host types (`window`, an AMD
 * loader's `define`) is not declared at all.
 */
export const STRICT_OPTIONS: ts.CompilerOptions = {
  strict: true,
  target: ts.ScriptTarget.ES2024,
  module: ts.ModuleKind.ES2022,
  lib: ["lib.es2024.d.ts"],
  types: ["node"],
  typeRoots: ["/node_modules/@types"],
  noEmit: true,
  skipLibCheck: true,
};

const MAX_ROUNDS = 64;

/**
 * Node's types, `@types/node` and the `undici-types` it imports, as the checker's in-memory files
 * (path, text), read once. Its `ts5.6` folder serves older TypeScript only.
 */
let nodeTypes: ReadonlyArray<readonly [string, string]> | undefined;
function nodeTypeFiles(): ReadonlyArray<readonly [string, string]> {
  if (nodeTypes !== undefined) return nodeTypes;
  const node = dirname(createRequire(import.meta.url).resolve("@types/node/package.json"));
  const undici = [
    join(node, "node_modules", "undici-types"),
    join(node, "..", "..", "undici-types"),
  ].find((d) => existsSync(join(d, "package.json")));
  if (undici === undefined)
    throw new StrictTypeScriptError("undici-types, which @types/node imports, is not installed");
  const files: Array<readonly [string, string]> = [];
  const walk = (dir: string, to: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== "ts5.6" && entry !== "node_modules") walk(path, `${to}/${entry}`);
      } else if (entry.endsWith(".d.ts") || entry === "package.json") {
        files.push([`${to}/${entry}`, readFileSync(path, "utf8")]);
      }
    }
  };
  walk(node, "/node_modules/@types/node");
  walk(undici, "/node_modules/undici-types");
  nodeTypes = files;
  return files;
}

/** A checker's project with Node's types in place, made once and reused: only the text changes. */
let shared: Project | undefined;
function checkerProject(): Project {
  if (shared !== undefined) return shared;
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: STRICT_OPTIONS });
  const fs = project.getFileSystem();
  for (const [path, text] of nodeTypeFiles()) fs.writeFileSync(path, text);
  shared = project;
  return project;
}

/** Errors `tsc --strict` reports in `text`, checked as the strict pass checks it (STRICT_OPTIONS). */
export function strictDiagnostics(text: string, fileName = "emit.ts"): ts.Diagnostic[] {
  const project = checkerProject();
  const sf = project.createSourceFile(fileName, text, { overwrite: true });
  try {
    return sf
      .getPreEmitDiagnostics()
      .filter((d) => d.getCategory() === ts.DiagnosticCategory.Error)
      .map((d) => d.compilerObject);
  } finally {
    project.removeSourceFile(sf);
  }
}

export class StrictTypeScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StrictTypeScriptError";
  }
}

/**
 * Whether a declaration's type is one to write as `any`: none, or `unknown`, which a contract of a
 * JavaScript function gives for "not known", not for a value that must be narrowed before use.
 */
const untyped = (decl: { getTypeNode(): Node | undefined }): boolean => {
  const t = decl.getTypeNode();
  return t === undefined || t.getKind() === ts.SyntaxKind.UnknownKeyword;
};

/** The declaration a name at `node` refers to, when it is a local variable or parameter without a type. */
function untypedDeclaration(node: Node): Node | undefined {
  // An error on a whole declaration (a rest parameter's `...rest`, TS7019).
  if (Node.isParameterDeclaration(node) || Node.isVariableDeclaration(node))
    return untyped(node) && Node.isIdentifier(node.getNameNode()) ? node : undefined;
  // An expression rooted at a name: `o.x`, `o[k]`, `f(..)`: the root name decides. An error on a
  // member's name (`k` of `o.k`, or `#k` of `o.#k`, TS2339) is the access's.
  const access = node.getParent();
  let root: Node =
    (Node.isIdentifier(node) || Node.isPrivateIdentifier(node)) &&
    Node.isPropertyAccessExpression(access) &&
    access.getNameNode() === node
      ? access
      : node;
  for (;;) {
    if (Node.isPropertyAccessExpression(root) || Node.isElementAccessExpression(root))
      root = root.getExpression();
    else if (Node.isCallExpression(root) || Node.isNewExpression(root)) root = root.getExpression();
    else if (Node.isParenthesizedExpression(root) || Node.isNonNullExpression(root))
      root = root.getExpression();
    else break;
  }
  // `(c ? a : b).x`, `(a || b).x`: a branch's untyped declaration, one a round.
  if (Node.isConditionalExpression(root))
    return untypedDeclaration(root.getWhenTrue()) ?? untypedDeclaration(root.getWhenFalse());
  if (
    Node.isBinaryExpression(root) &&
    [
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
    ].includes(root.getOperatorToken().getKind())
  )
    return untypedDeclaration(root.getLeft()) ?? untypedDeclaration(root.getRight());
  // A declaration's own name: the diagnostic is on it (TS7006, TS7034).
  const parent = root.getParent();
  // A class field with neither type nor initializer (`value;`, TS7008), as a `let x;` is.
  if (
    (Node.isIdentifier(root) || Node.isPrivateIdentifier(root)) &&
    Node.isPropertyDeclaration(parent) &&
    parent.getNameNode() === root &&
    parent.getInitializer() === undefined
  )
    return untyped(parent) ? parent : undefined;
  if (
    Node.isIdentifier(root) &&
    parent !== undefined &&
    (Node.isParameterDeclaration(parent) || Node.isVariableDeclaration(parent)) &&
    parent.getNameNode() === root
  )
    return untyped(parent) ? parent : undefined;
  // A name a parameter's object pattern binds (`function f({ op }) {…}`, TS7031): the parameter,
  // written `{ op }: any`.
  if (
    Node.isIdentifier(root) &&
    Node.isBindingElement(parent) &&
    parent.getNameNode() === root &&
    Node.isObjectBindingPattern(parent.getParent()) &&
    Node.isParameterDeclaration(parent.getParent()?.getParent()) &&
    untyped(parent.getParent()?.getParent() as import("ts-morph").ParameterDeclaration)
  )
    return parent.getParent()?.getParent();
  if (!Node.isIdentifier(root)) return undefined;
  for (const decl of root.getSymbol()?.getDeclarations() ?? []) {
    // A name an array pattern binds (`const [a, b] = xs;`, #2348): the pattern's declaration,
    // written `const [a, b]: any = xs;`, or its parameter, `([a, b]: any) => …`.
    if (Node.isBindingElement(decl) && decl.getSourceFile() === root.getSourceFile()) {
      const whole = decl.getParent()?.getParent();
      if (
        Node.isArrayBindingPattern(decl.getParent()) &&
        (Node.isVariableDeclaration(whole) || Node.isParameterDeclaration(whole)) &&
        untyped(whole)
      )
        return whole;
    }
    if (
      (Node.isParameterDeclaration(decl) || Node.isVariableDeclaration(decl)) &&
      Node.isIdentifier(decl.getNameNode()) &&
      untyped(decl) &&
      decl.getSourceFile() === root.getSourceFile()
    )
      return decl;
  }
  return undefined;
}

/**
 * A value assigned to a variable that its type does not admit (TS2322), the error on a part of the
 * value (a property of an object literal): the variable's untyped declaration. A join's variable
 * takes its type from its first value (`let v$ = a; if (c) v$ = { matches: [..] };`), which a
 * later value need not share.
 */
function assignedDeclaration(code: number, node: Node): Node | undefined {
  // A spread of a value not known to be an object (TS2698): the value's untyped declaration.
  if (code === 2698) {
    const spread =
      Node.isSpreadAssignment(node) || Node.isSpreadElement(node)
        ? node
        : node.getFirstAncestor((a) => Node.isSpreadAssignment(a) || Node.isSpreadElement(a));
    return spread === undefined
      ? undefined
      : untypedDeclaration((spread as import("ts-morph").SpreadAssignment).getExpression());
  }
  if (code !== 2322) return undefined;
  // The error on a property of an object literal (`{ code: CODES[status] }`, a `const CODES = {..}`
  // whose values the checker widens to `string` where a declared type wants a union of literals,
  // #2348's email-validator): the value's untyped declaration.
  const property = Node.isPropertyAssignment(node)
    ? node
    : Node.isPropertyAssignment(node.getParent()) &&
        (node.getParent() as import("ts-morph").PropertyAssignment).getNameNode() === node
      ? (node.getParent() as import("ts-morph").PropertyAssignment)
      : undefined;
  const initializer = property?.getInitializer();
  if (initializer !== undefined) {
    const decl = untypedDeclaration(initializer);
    if (decl !== undefined) return decl;
  }
  // The error on the `return` itself: what it returns.
  const returned = Node.isReturnStatement(node)
    ? node
    : Node.isReturnStatement(node.getParent())
      ? (node.getParent() as import("ts-morph").ReturnStatement)
      : undefined;
  const value = returned?.getExpression();
  if (value !== undefined) return untypedDeclaration(value);
  for (let n: Node | undefined = node; n !== undefined; n = n.getParent()) {
    const parent = n.getParent();
    // A value returned that the function's declared return type does not admit: a join's
    // variable (`let v$; if (c) v$ = a; else v$ = b; return v$;`) the checker thinks may be unset.
    if (Node.isReturnStatement(parent) && parent.getExpression() === n)
      return untypedDeclaration(n);
    if (Node.isStatement(n) || Node.isFunctionLikeDeclaration(n)) return undefined;
    if (
      Node.isBinaryExpression(parent) &&
      parent.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
      parent.getRight() === n &&
      Node.isIdentifier(parent.getLeft())
    )
      return untypedDeclaration(parent.getLeft());
  }
  return undefined;
}

/** A declaration written `any` (`any[]` for a rest parameter), replacing an `unknown` it has. */
function annotate(decl: Node, edits: Edit[]): void {
  const rest = Node.isParameterDeclaration(decl) && decl.isRestParameter();
  const name = (decl as unknown as { getNameNode(): Node }).getNameNode();
  // A parameter marked optional by `?` keeps it before the type.
  const q = Node.isParameterDeclaration(decl) ? decl.getQuestionTokenNode() : undefined;
  const typeNode = (decl as unknown as { getTypeNode(): Node | undefined }).getTypeNode();
  if (typeNode !== undefined)
    edits.push({ pos: typeNode.getStart(), end: typeNode.getEnd(), text: rest ? "any[]" : "any" });
  else edits.push({ pos: (q ?? name).getEnd(), text: rest ? ": any[]" : ": any" });
}

/** A diagnostic's message as one line. */
const messageOf = (d: import("ts-morph").Diagnostic): string =>
  ts.flattenDiagnosticMessageText(
    d.getMessageText() as unknown as string | ts.DiagnosticMessageChain,
    " ",
  );

/** The parameters of the function a call calls, where its declaration is in the text. */
function calleeParameters(call: Node): import("ts-morph").ParameterDeclaration[] | undefined {
  let callee: Node = (call as unknown as { getExpression(): Node }).getExpression();
  while (Node.isParenthesizedExpression(callee)) callee = callee.getExpression();
  const target = Node.isPropertyAccessExpression(callee) ? callee.getNameNode() : callee;
  for (const decl of target.getSymbol()?.getDeclarations() ?? []) {
    if (decl.getSourceFile() !== call.getSourceFile()) continue;
    let fn: Node | undefined = decl;
    if (Node.isVariableDeclaration(decl) || Node.isPropertyAssignment(decl)) {
      fn = decl.getInitializer();
      while (fn !== undefined && Node.isParenthesizedExpression(fn)) fn = fn.getExpression();
      // `(0, function …)`, a function kept unnamed.
      if (fn !== undefined && Node.isBinaryExpression(fn)) fn = fn.getRight();
    }
    if (Node.isClassDeclaration(fn) || Node.isClassExpression(fn)) fn = fn.getConstructors()[0];
    if (
      fn !== undefined &&
      (Node.isFunctionDeclaration(fn) ||
        Node.isFunctionExpression(fn) ||
        Node.isArrowFunction(fn) ||
        Node.isMethodDeclaration(fn) ||
        Node.isConstructorDeclaration(fn))
    )
      return fn.getParameters();
  }
  return undefined;
}

/** The innermost node at a diagnostic's start, widened to the expression the error is about. */
function nodeAt(sf: SourceFile, start: number, length: number): Node | undefined {
  let node = sf.getDescendantAtPos(start);
  if (node === undefined) return undefined;
  // The smallest ancestor covering the diagnostic's span.
  while (node.getParent() !== undefined && node.getEnd() < start + length)
    node = node.getParentOrThrow();
  return node;
}

/** Each catch clause's variable given `any`: under `--strict` a caught value is `unknown`. */
function annotateCatch(sf: SourceFile): Edit[] {
  const edits: Edit[] = [];
  sf.forEachDescendant((n) => {
    if (Node.isCatchClause(n)) {
      const v = n.getVariableDeclaration();
      if (v !== undefined && v.getTypeNode() === undefined)
        edits.push({ pos: v.getNameNode().getEnd(), text: ": any" });
    }
  });
  return edits;
}

interface Edit {
  readonly pos: number;
  /** The end of the text replaced; absent, the text is inserted at `pos`. */
  readonly end?: number;
  readonly text: string;
}

function apply(text: string, edits: readonly Edit[]): string {
  let out = text;
  const seen = new Set<number>();
  for (const e of [...edits].sort((a, b) => b.pos - a.pos)) {
    if (seen.has(e.pos)) continue;
    seen.add(e.pos);
    out = out.slice(0, e.pos) + e.text + out.slice(e.end ?? e.pos);
  }
  return out;
}

/**
 * The text, annotated so that `tsc --strict` accepts it: each untyped declaration the checker's
 * errors trace to is given `any` (a rest parameter `any[]`). Throws StrictTypeScriptError with the
 * first error that traces to no such declaration.
 */
export function strictTypeScript(text: string, fileName = "emit.ts"): string {
  const project = checkerProject();
  try {
    return annotateStrict(project, text, fileName);
  } finally {
    const left = project.getSourceFile(fileName);
    if (left !== undefined) project.removeSourceFile(left);
  }
}

function annotateStrict(project: Project, text: string, fileName: string): string {
  let current = text;
  let sf = project.createSourceFile(fileName, current, { overwrite: true });
  current = apply(current, annotateCatch(sf));
  for (let round = 0; round < MAX_ROUNDS; round++) {
    sf = project.createSourceFile(fileName, current, { overwrite: true });
    const errors = sf
      .getPreEmitDiagnostics()
      .filter((d) => d.getCategory() === ts.DiagnosticCategory.Error);
    if (errors.length === 0) return current;
    const edits: Edit[] = [];
    // The classes given an index signature this round, by where it goes.
    const signed = new Set<number>();
    let unfixed: string | undefined;
    for (const d of errors) {
      const start = d.getStart();
      const node =
        start !== undefined && d.getSourceFile() !== undefined
          ? nodeAt(sf, start, d.getLength() ?? 0)
          : undefined;
      // A spread of arguments a call's declared parameters do not take as a tuple (`super(...arguments)`
      // in a class whose base declares none, TS2556): JavaScript passes them all, so what is called
      // is read `as any`: for `super(…)` the class's base, else the callee.
      if (d.getCode() === 2556 && node !== undefined) {
        const spread = Node.isSpreadElement(node)
          ? node
          : (node.getFirstAncestorByKind(ts.SyntaxKind.SpreadElement) ??
            node.getFirstDescendantByKind(ts.SyntaxKind.SpreadElement));
        const call = spread?.getParent();
        if (call !== undefined && Node.isCallExpression(call)) {
          const callee = call.getExpression();
          const target =
            callee.getKind() === ts.SyntaxKind.SuperKeyword
              ? call
                  .getFirstAncestor((a) => Node.isClassDeclaration(a) || Node.isClassExpression(a))
                  ?.getFirstDescendantByKind(ts.SyntaxKind.HeritageClause)
                  ?.getFirstDescendantByKind(ts.SyntaxKind.ExpressionWithTypeArguments)
                  ?.getExpression()
              : callee;
          if (target !== undefined && !/ as any\)$/.test(target.getText())) {
            edits.push({
              pos: target.getStart(),
              end: target.getEnd(),
              text: `(${target.getText()} as any)`,
            });
            continue;
          }
        }
      }
      // `this` read in a function: the function is given a `this: any` parameter.
      if (d.getCode() === 2683 && node !== undefined) {
        const fn = node.getFirstAncestor(
          (a) =>
            Node.isFunctionDeclaration(a) ||
            Node.isFunctionExpression(a) ||
            Node.isMethodDeclaration(a),
        );
        const open = fn?.getFirstChildByKind(ts.SyntaxKind.OpenParenToken);
        if (open !== undefined) {
          const hasParams = (fn as unknown as { getParameters(): unknown[] }).getParameters()
            .length;
          edits.push({ pos: open.getEnd(), text: hasParams > 0 ? "this: any, " : "this: any" });
          continue;
        }
      }
      // `(0, f)`, which keeps a function or class from taking a name where it is assigned: the
      // checker calls the `0` unused, so it is written `0 as any`, which it does not.
      if (d.getCode() === 2695 && node !== undefined) {
        const comma = Node.isBinaryExpression(node)
          ? node
          : node.getFirstAncestor((a) => Node.isBinaryExpression(a));
        let left = Node.isBinaryExpression(comma) ? comma.getLeft() : undefined;
        while (left !== undefined && Node.isParenthesizedExpression(left))
          left = left.getExpression();
        // So is any other name or literal the sequence evaluates for nothing (`(i, j)`).
        if (left !== undefined && (Node.isIdentifier(left) || Node.isLiteralExpression(left))) {
          edits.push({ pos: left.getEnd(), text: " as any" });
          continue;
        }
      }
      // `0()`, the lifter's way to throw the TypeError a protocol check throws: the checker
      // refuses to call a number, so the number is written `0 as any`.
      if (d.getCode() === 2349 && node !== undefined) {
        const call = Node.isCallExpression(node)
          ? node
          : node.getFirstAncestor((a) => Node.isCallExpression(a));
        let callee: Node | undefined = Node.isCallExpression(call)
          ? call.getExpression()
          : undefined;
        while (callee !== undefined && Node.isParenthesizedExpression(callee))
          callee = callee.getExpression();
        if (callee !== undefined && Node.isLiteralExpression(callee)) {
          // A bare `0()` takes parentheses: `0 as any()` would not parse.
          if (Node.isParenthesizedExpression(callee.getParentOrThrow()))
            edits.push({ pos: callee.getEnd(), text: " as any" });
          else
            edits.push({
              pos: callee.getStart(),
              end: callee.getEnd(),
              text: `(${callee.getText()} as any)`,
            });
          continue;
        }
      }
      // A function its own return expressions reach (recursion), whose return type the checker
      // cannot infer, or a generator whose `yield` gives a value it uses (TS7057): its return is
      // annotated `any`, after its parameters' parentheses (the emitter writes an arrow's
      // parameters in parentheses too), once however many errors it has.
      if (
        (d.getCode() === 7023 || d.getCode() === 7024 || d.getCode() === 7057) &&
        node !== undefined
      ) {
        const isFn = (a: Node) =>
          Node.isFunctionDeclaration(a) ||
          Node.isFunctionExpression(a) ||
          Node.isArrowFunction(a) ||
          Node.isMethodDeclaration(a);
        const fn = isFn(node) ? node : node.getFirstAncestor(isFn);
        const close = fn?.getFirstChildByKind(ts.SyntaxKind.CloseParenToken);
        const returns = (
          fn as unknown as { getReturnTypeNode(): Node | undefined } | undefined
        )?.getReturnTypeNode();
        if (fn !== undefined && close !== undefined && returns === undefined) {
          if (!signed.has(close.getEnd())) {
            signed.add(close.getEnd());
            edits.push({ pos: close.getEnd(), text: ": any" });
          }
          continue;
        }
      }
      // A call passing fewer arguments than the function names (JavaScript gives the rest
      // `undefined`): those parameters are marked optional.
      if ((d.getCode() === 2554 || d.getCode() === 2555) && node !== undefined) {
        const call =
          Node.isCallExpression(node) || Node.isNewExpression(node)
            ? node
            : node.getFirstAncestor((a) => Node.isCallExpression(a) || Node.isNewExpression(a));
        const params = call !== undefined ? calleeParameters(call) : undefined;
        if (call !== undefined && params !== undefined) {
          const got = (call as unknown as { getArguments(): Node[] }).getArguments().length;
          const late = params
            .slice(got)
            .filter(
              (p) =>
                !p.isRestParameter() &&
                p.getQuestionTokenNode() === undefined &&
                p.getInitializer() === undefined,
            );
          if (late.length > 0) {
            for (const p of late) edits.push({ pos: p.getNameNode().getEnd(), text: "?" });
            continue;
          }
        }
      }
      // An argument whose type the checker does not match to its parameter (a parameter a default
      // `undefined` types, an array literal's `never[]`, `arguments` to a tuple): read `as any`.
      if (d.getCode() === 2345 && node !== undefined) {
        let arg: Node | undefined = node;
        while (arg !== undefined) {
          const parent: Node | undefined = arg.getParent();
          if (
            parent !== undefined &&
            (Node.isCallExpression(parent) || Node.isNewExpression(parent)) &&
            parent.getArguments().includes(arg)
          )
            break;
          arg = parent;
        }
        // A parameter typed `never` (`[].push(x)`) takes nothing, `any` included: the receiver's
        // untyped declaration is written `any` instead.
        const call = arg?.getParent();
        const receiver =
          call !== undefined && (Node.isCallExpression(call) || Node.isNewExpression(call))
            ? untypedDeclaration(call.getExpression())
            : undefined;
        if (/type 'never'/.test(messageOf(d)) && receiver !== undefined) {
          annotate(receiver, edits);
          continue;
        }
        if (arg !== undefined && !Node.isSpreadElement(arg) && !/ as any\)$/.test(arg.getText())) {
          edits.push({ pos: arg.getStart(), end: arg.getEnd(), text: `(${arg.getText()} as any)` });
          continue;
        }
      }
      // A call passing more arguments than its function names, which JavaScript allows: the
      // callee is read `as any`.
      if (
        d.getCode() === 2554 &&
        node !== undefined &&
        /^Expected \d+ arguments?, but got \d+\.$/.test(messageOf(d))
      ) {
        const m = /^Expected (\d+) arguments?, but got (\d+)\.$/.exec(messageOf(d));
        const call =
          Node.isCallExpression(node) || Node.isNewExpression(node)
            ? node
            : node.getFirstAncestor((a) => Node.isCallExpression(a) || Node.isNewExpression(a));
        const callee = call?.getExpression();
        if (
          m !== null &&
          Number(m[2]) > Number(m[1]) &&
          callee !== undefined &&
          !/ as any\)$/.test(callee.getText())
        ) {
          edits.push({
            pos: callee.getStart(),
            end: callee.getEnd(),
            text: `(${callee.getText()} as any)`,
          });
          continue;
        }
      }
      // An operator over types the checker finds apart (`string !== boolean`, `number * bigint`),
      // which JavaScript computes: the left operand is read `as any`.
      if ((d.getCode() === 2367 || d.getCode() === 2365) && node !== undefined) {
        const bin = Node.isBinaryExpression(node)
          ? node
          : node.getFirstAncestor((a) => Node.isBinaryExpression(a));
        const left = Node.isBinaryExpression(bin) ? bin.getLeft() : undefined;
        if (left !== undefined && !/ as any\)$/.test(left.getText())) {
          edits.push({
            pos: left.getStart(),
            end: left.getEnd(),
            text: `(${left.getText()} as any)`,
          });
          continue;
        }
      }
      // `o[k]` where `o`'s type has no index signature (`globalThis[name]`): `o` is read `as any`.
      if ((d.getCode() === 7017 || d.getCode() === 7053) && node !== undefined) {
        const access = Node.isElementAccessExpression(node)
          ? node
          : node.getFirstAncestor((a) => Node.isElementAccessExpression(a));
        const object = Node.isElementAccessExpression(access) ? access.getExpression() : undefined;
        const key = Node.isElementAccessExpression(access)
          ? access.getArgumentExpression()
          : undefined;
        // `globalThis[k]`, which the lifter reads as a global by name: the key is cast, not the
        // object, so the text lifts the same.
        if (
          object?.getText() === "globalThis" &&
          key !== undefined &&
          !/ as keyof /.test(key.getText())
        ) {
          edits.push({ pos: key.getEnd(), text: " as keyof typeof globalThis" });
          continue;
        }
        // A write through a local name (`o[k] = v`, `o[k]++`): the name is declared `any`, not cast
        // where it is written. The lift reads a write through `(o as any)` as a write through an
        // expression, not through `o`, so the text would lift to another graph (#2348).
        const declared = Node.isIdentifier(object) ? untypedLocal(object) : undefined;
        if (declared !== undefined && access !== undefined && writtenTo(access)) {
          if (!edits.some((e) => e.pos === declared.getEnd() && e.text === ": any"))
            edits.push({ pos: declared.getEnd(), text: ": any" });
          continue;
        }
        if (object !== undefined && !/ as any\)$/.test(object.getText())) {
          edits.push({
            pos: object.getStart(),
            end: object.getEnd(),
            text: `(${object.getText()} as any)`,
          });
          continue;
        }
      }
      // A host's member of a language global (`Error.captureStackTrace`, V8's), which the
      // language's types do not declare: the global is read `as any`.
      if ((d.getCode() === 2339 || d.getCode() === 2551) && node !== undefined) {
        const access = Node.isPropertyAccessExpression(node) ? node : node.getParent();
        const object = Node.isPropertyAccessExpression(access) ? access.getExpression() : undefined;
        const global =
          object !== undefined &&
          Node.isIdentifier(object) &&
          object.getText() in ECMASCRIPT.primitives &&
          (object
            .getSymbol()
            ?.getDeclarations()
            .every(
              (decl) =>
                decl.getSourceFile().isFromExternalLibrary() ||
                decl.getSourceFile().isDeclarationFile(),
            ) ??
            false);
        if (global && object !== undefined) {
          edits.push({
            pos: object.getStart(),
            end: object.getEnd(),
            text: `(${object.getText()} as any)`,
          });
          continue;
        }
        // A function of the text given members where it runs (`merge.clone = …`, written through
        // another name, which TypeScript does not follow): the function is read `as any`.
        const fn =
          object !== undefined &&
          Node.isIdentifier(object) &&
          (object
            .getSymbol()
            ?.getDeclarations()
            .some(
              (decl) =>
                Node.isFunctionDeclaration(decl) && decl.getSourceFile() === object.getSourceFile(),
            ) ??
            false);
        if (fn && object !== undefined) {
          edits.push({
            pos: object.getStart(),
            end: object.getEnd(),
            text: `(${object.getText()} as any)`,
          });
          continue;
        }
      }
      // `this.x` in a class whose members are set where it runs (a constructor's `this.x = …`),
      // which JavaScript declares nowhere: the class takes an index signature, a type only. So
      // does a class of the text whose instance is read another way: a value TypeScript narrows
      // to it (`o instanceof Range ? o.loose : …`, semver's `Range`, #2348 12-26 17:45).
      if ((d.getCode() === 2339 || d.getCode() === 2551) && node !== undefined) {
        const access = Node.isPropertyAccessExpression(node) ? node : node.getParent();
        let object: Node | undefined = Node.isPropertyAccessExpression(access)
          ? access.getExpression()
          : undefined;
        while (object !== undefined && Node.isParenthesizedExpression(object))
          object = object.getExpression();
        const cls =
          object === undefined
            ? undefined
            : object.getKind() === ts.SyntaxKind.ThisKeyword
              ? object.getFirstAncestor(
                  (a) => Node.isClassDeclaration(a) || Node.isClassExpression(a),
                )
              : object
                  .getType()
                  .getSymbol()
                  ?.getDeclarations()
                  .find(
                    (decl) =>
                      (Node.isClassDeclaration(decl) || Node.isClassExpression(decl)) &&
                      decl.getSourceFile() === object?.getSourceFile(),
                  );
        const open = cls?.getFirstChildByKind(ts.SyntaxKind.OpenBraceToken);
        if (open !== undefined && !signed.has(open.getEnd())) {
          signed.add(open.getEnd());
          edits.push({ pos: open.getEnd(), text: " [key: string]: any;" });
          continue;
        }
        if (open !== undefined) continue;
      }
      const decl =
        node !== undefined
          ? (untypedDeclaration(node) ?? assignedDeclaration(d.getCode(), node))
          : undefined;
      // A `for … of` variable takes no annotation: the values it iterates are read `as any`. A
      // `for … in` variable is a string, which no annotation of its own changes.
      const header = decl?.getParent()?.getParent();
      if (decl !== undefined && Node.isForOfStatement(header)) {
        const iterable = header.getExpression();
        edits.push({
          pos: iterable.getStart(),
          end: iterable.getEnd(),
          text: `(${iterable.getText()} as any)`,
        });
        continue;
      }
      if (decl !== undefined && !Node.isForInStatement(header)) {
        annotate(decl, edits);
        continue;
      }
      // A member of a value the library types as possibly undefined, where no declaration is
      // there to type (`Object.getOwnPropertyDescriptor(p, k).get`, TS2532, TS18048): the value is
      // read `as any`, as JavaScript reads it.
      if ((d.getCode() === 2532 || d.getCode() === 18048) && node !== undefined) {
        const access = node.getParent();
        if (
          (Node.isPropertyAccessExpression(access) || Node.isElementAccessExpression(access)) &&
          access.getExpression() === node &&
          !Node.isIdentifier(node) &&
          !/ as any\)$/.test(node.getText())
        ) {
          edits.push({
            pos: node.getStart(),
            end: node.getEnd(),
            text: `(${node.getText()} as any)`,
          });
          continue;
        }
      }
      // A test of a function the library types as always defined (`Object.create ? f : g`,
      // TS2774), where no declaration is there to type: JavaScript tests the value as it is at run
      // time, so it is read `as any`.
      if (d.getCode() === 2774 && node !== undefined) {
        const parent = node.getParent();
        const tested =
          Node.isPropertyAccessExpression(parent) && parent.getNameNode() === node ? parent : node;
        if (!/ as any\)$/.test(tested.getText())) {
          edits.push({
            pos: tested.getStart(),
            end: tested.getEnd(),
            text: `(${tested.getText()} as any)`,
          });
          continue;
        }
      }
      unfixed ??= `TS${d.getCode()} at ${start ?? "?"}: ${ts.flattenDiagnosticMessageText(
        // The compiler's own text: ts-morph wraps a chained message in an object of its own,
        // which the compiler's flattening reads as `undefined`.
        d.compilerObject.messageText,
        " ",
      )}`;
    }
    if (edits.length === 0)
      throw new StrictTypeScriptError(`tsc --strict refuses the emitted text: ${unfixed}`);
    current = apply(current, edits);
  }
  throw new StrictTypeScriptError(`tsc --strict still refuses after ${MAX_ROUNDS} rounds`);
}

/** The name node of a `let` or `const` declaring `id` with no type, where `id` is read. */
function untypedLocal(id: Node): Node | undefined {
  const d = id.getSymbol()?.getDeclarations()[0];
  if (d === undefined || !Node.isVariableDeclaration(d) || d.getTypeNode() !== undefined)
    return undefined;
  const name = d.getNameNode();
  return Node.isIdentifier(name) ? name : undefined;
}

/** Whether an element access is written to: an assignment's target, or `++`/`--`'s operand. */
function writtenTo(access: Node): boolean {
  let at: Node = access;
  for (
    let p = at.getParent();
    p !== undefined && Node.isParenthesizedExpression(p);
    p = p.getParent()
  )
    at = p;
  const parent = at.getParent();
  if (parent === undefined) return false;
  if (Node.isBinaryExpression(parent))
    return (
      parent.getLeft() === at &&
      parent.getOperatorToken().getKind() >= ts.SyntaxKind.FirstAssignment &&
      parent.getOperatorToken().getKind() <= ts.SyntaxKind.LastAssignment
    );
  return (
    (Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) &&
    [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.getOperatorToken())
  );
}
