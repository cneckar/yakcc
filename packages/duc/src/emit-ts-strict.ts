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
import { Node, Project, type SourceFile, ts } from "ts-morph";
import { ECMASCRIPT, NODE } from "./base-set.js";

/** The compiler options the emitted text is checked under: `--strict`, ES2022, no DOM, no emit. */
export const STRICT_OPTIONS: ts.CompilerOptions = {
  strict: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ES2022,
  lib: ["lib.es2022.d.ts"],
  noEmit: true,
  skipLibCheck: true,
};

const MAX_ROUNDS = 64;

/** "Cannot find name": plain (TS2304), with a library hint (TS2584), with a types hint (TS2591, TS2580). */
/** The file beside the text that declares the host globals it reads. */
const HOST_FILE = "host-globals.d.ts";

const HOST_UNDECLARED = new Set([2304, 2580, 2584, 2591]);

/** The globals Node gives that ECMAScript does not: what a closure emitted for Node may read. */
const HOST_GLOBALS: ReadonlySet<string> = new Set(
  Object.keys(NODE.primitives).filter((n) => !(n in ECMASCRIPT.primitives)),
);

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
  // member's name (`k` of `o.k`, TS2339) is the access's.
  const access = node.getParent();
  let root: Node =
    Node.isIdentifier(node) &&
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
  // A declaration's own name: the diagnostic is on it (TS7006, TS7034).
  const parent = root.getParent();
  if (
    Node.isIdentifier(root) &&
    parent !== undefined &&
    (Node.isParameterDeclaration(parent) || Node.isVariableDeclaration(parent)) &&
    parent.getNameNode() === root
  )
    return untyped(parent) ? parent : undefined;
  if (!Node.isIdentifier(root)) return undefined;
  for (const decl of root.getSymbol()?.getDeclarations() ?? []) {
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
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: STRICT_OPTIONS });
  let current = text;
  let sf = project.createSourceFile(fileName, current, { overwrite: true });
  current = apply(current, annotateCatch(sf));
  const declared = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    project.createSourceFile(
      HOST_FILE,
      [...declared]
        .sort()
        .map((n) => `declare var ${n}: any;\n`)
        .join(""),
      { overwrite: true },
    );
    sf = project.createSourceFile(fileName, current, { overwrite: true });
    const errors = sf
      .getPreEmitDiagnostics()
      .filter((d) => d.getCategory() === ts.DiagnosticCategory.Error);
    if (errors.length === 0) return current;
    const edits: Edit[] = [];
    let hostAdded = false;
    let unfixed: string | undefined;
    for (const d of errors) {
      const start = d.getStart();
      const node =
        start !== undefined && d.getSourceFile() !== undefined
          ? nodeAt(sf, start, d.getLength() ?? 0)
          : undefined;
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
      // `(0)()`, the lifter's way to throw the TypeError a protocol check throws: the checker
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
          edits.push({ pos: callee.getEnd(), text: " as any" });
          continue;
        }
      }
      // A global the host gives (Node's `TextEncoder`, `setTimeout`, `console`, `Buffer`) that
      // ECMAScript's library does not declare: declared `any` beside the text, as Node's types
      // would be in a project, not in it (a declaration in the text is read by the lifter).
      if (HOST_UNDECLARED.has(d.getCode()) && node !== undefined && Node.isIdentifier(node)) {
        const name = node.getText();
        if (HOST_GLOBALS.has(name)) {
          declared.add(name);
          hostAdded = true;
          continue;
        }
      }
      // A function its own return expressions reach (recursion), whose return type the checker
      // cannot infer: its return is annotated `any`, after its parameters' parentheses (the
      // emitter writes an arrow's parameters in parentheses too).
      if ((d.getCode() === 7023 || d.getCode() === 7024) && node !== undefined) {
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
          edits.push({ pos: close.getEnd(), text: ": any" });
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
      const decl = node !== undefined ? untypedDeclaration(node) : undefined;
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
        const rest = Node.isParameterDeclaration(decl) && decl.isRestParameter();
        const name = (decl as unknown as { getNameNode(): Node }).getNameNode();
        // A parameter marked optional by `?` keeps it before the type.
        const q = Node.isParameterDeclaration(decl) ? decl.getQuestionTokenNode() : undefined;
        const typeNode = (decl as unknown as { getTypeNode(): Node | undefined }).getTypeNode();
        if (typeNode !== undefined)
          edits.push({
            pos: typeNode.getStart(),
            end: typeNode.getEnd(),
            text: rest ? "any[]" : "any",
          });
        else edits.push({ pos: (q ?? name).getEnd(), text: rest ? ": any[]" : ": any" });
        continue;
      }
      unfixed ??= `TS${d.getCode()} at ${start ?? "?"}: ${ts.flattenDiagnosticMessageText(
        d.getMessageText() as string | ts.DiagnosticMessageChain,
        " ",
      )}`;
    }
    if (edits.length === 0 && !hostAdded)
      throw new StrictTypeScriptError(`tsc --strict refuses the emitted text: ${unfixed}`);
    current = apply(current, edits);
  }
  throw new StrictTypeScriptError(`tsc --strict still refuses after ${MAX_ROUNDS} rounds`);
}
