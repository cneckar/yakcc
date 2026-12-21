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
  for (let round = 0; round < MAX_ROUNDS; round++) {
    sf = project.createSourceFile(fileName, current, { overwrite: true });
    const errors = sf
      .getPreEmitDiagnostics()
      .filter((d) => d.getCategory() === ts.DiagnosticCategory.Error);
    if (errors.length === 0) return current;
    const edits: Edit[] = [];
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
        if (left !== undefined && Node.isNumericLiteral(left) && left.getText() === "0") {
          edits.push({ pos: left.getEnd(), text: " as any" });
          continue;
        }
      }
      const decl = node !== undefined ? untypedDeclaration(node) : undefined;
      if (decl !== undefined) {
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
    if (edits.length === 0)
      throw new StrictTypeScriptError(`tsc --strict refuses the emitted text: ${unfixed}`);
    current = apply(current, edits);
  }
  throw new StrictTypeScriptError(`tsc --strict still refuses after ${MAX_ROUNDS} rounds`);
}
