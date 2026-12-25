/**
 * A try statement written as a `try` (#2124) with the returns it was lifted from (#2348).
 */
import { Node, Project, ts } from "ts-morph";

interface TextEdit {
  readonly pos: number;
  readonly end: number;
  readonly text: string;
}

/** The statement lists of a file: its own, each block's and each case's. */
function statementLists(file: import("ts-morph").SourceFile): Node[][] {
  const lists: Node[][] = [file.getStatements()];
  file.forEachDescendant((n) => {
    if (Node.isBlock(n) || Node.isCaseClause(n) || Node.isDefaultClause(n))
      lists.push(n.getStatements());
  });
  return lists;
}

function edited(text: string, edits: readonly TextEdit[]): string {
  let t = text;
  for (const e of [...edits].sort((a, b) => b.pos - a.pos))
    t = t.slice(0, e.pos) + e.text + t.slice(e.end);
  return t;
}

/**
 * A try statement whose blocks return, written as it was lifted from (#2348): the emitter writes a block's
 * completion as a write of the statement's result, `let r$; try { …; r$ = [1, x]; } catch { r$ =
 * [1, y]; }`, and what follows returns `r[1]` where `r[0] === 1`. That text lifts to a cell, not to
 * the try primitive's call the lift made of `try { return x; } catch { return y; }`; this writes it
 * back so: `r$ = [1, x]` is `return x`, `r$ = [0]` is the block running out, and the dispatch goes,
 * as `let s$ = undefined; if (r[0] === 1) { s$ = r[1]; } return s$;` ending the function or as
 * `if (r[0] === 1) { return r[1]; }`. The text then lifts to the graph it was written from, as
 * `yakcc emit` checks (liftBack); a statement in any other form is left as it is.
 */
export function tryReturnsWritten(code: string): string {
  if (!/\btry \{/.test(code)) return code;
  const project = new Project({ useInMemoryFileSystem: true });
  const file = project.createSourceFile("emitted.ts", code, { overwrite: true });
  const edits: TextEdit[] = [];
  const text = file.getFullText();
  const lineOf = (n: Node): { pos: number; end: number } => {
    const pos = text.lastIndexOf("\n", n.getStart() - 1) + 1;
    const nl = text.indexOf("\n", n.getEnd());
    return { pos, end: nl < 0 ? n.getEnd() : nl + 1 };
  };
  for (const list of statementLists(file))
    for (let i = 0; i + 1 < list.length; i++) {
      const [decl, t] = [list[i], list[i + 1]] as [Node, Node];
      if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") continue;
      const ds = decl.getDeclarations();
      const d = ds[0];
      if (ds.length !== 1 || d === undefined || d.getInitializer() !== undefined) continue;
      const r$ = d.getName();
      if (!Node.isTryStatement(t) || t.getFinallyBlock() !== undefined) continue;
      const handler = t.getCatchClause();
      if (handler === undefined) continue;
      const blocks = [t.getTryBlock(), handler.getBlock()];
      // Each block's writes of the result: its last statement, a completion record.
      const sub: TextEdit[] = [];
      let ok = true;
      for (const b of blocks) {
        const writes = b
          .getDescendantsOfKind(ts.SyntaxKind.Identifier)
          .filter((x) => x.getText() === r$);
        const last = b.getStatements().at(-1);
        const ex =
          last !== undefined && Node.isExpressionStatement(last) ? last.getExpression() : undefined;
        if (
          writes.length !== 1 ||
          last === undefined ||
          ex === undefined ||
          !Node.isBinaryExpression(ex) ||
          ex.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
          ex.getLeft().getText() !== r$ ||
          !Node.isArrayLiteralExpression(ex.getRight())
        ) {
          ok = false;
          break;
        }
        const els = (ex.getRight() as import("ts-morph").ArrayLiteralExpression).getElements();
        const [kind, value] = [els[0]?.getText(), els[1]];
        if (kind === "1" && els.length === 2 && value !== undefined)
          sub.push({
            pos: last.getStart(),
            end: last.getEnd(),
            text: `return ${value.getText()};`,
          });
        else if (kind === "0" && els.length === 1) sub.push({ ...lineOf(last), text: "" });
        else {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      // The result's names: `r$`, and `r` where `const r = r$;` follows.
      let k = i + 2;
      const names = new Set([r$]);
      const alias = list[k];
      const own: Node[] = [];
      if (alias !== undefined && Node.isVariableStatement(alias)) {
        const [a, ...more] = alias.getDeclarations();
        if (a !== undefined && more.length === 0 && a.getInitializer()?.getText() === r$) {
          names.add(a.getName());
          sub.push({ ...lineOf(alias), text: "" });
          own.push(alias);
          k++;
        }
      }
      // The dispatch: the only reads of the result after the try.
      const isFlag = (e: Node | undefined): boolean => {
        const x = e !== undefined && Node.isParenthesizedExpression(e) ? e.getExpression() : e;
        return (
          x !== undefined &&
          Node.isBinaryExpression(x) &&
          x.getOperatorToken().getKind() === ts.SyntaxKind.EqualsEqualsEqualsToken &&
          names.has(
            x
              .getLeft()
              .getText()
              .replace(/\[0\]$/, ""),
          ) &&
          /\[0\]$/.test(x.getLeft().getText()) &&
          x.getRight().getText() === "1"
        );
      };
      const single = (st: Node | undefined): Node | undefined => {
        if (st === undefined || !Node.isBlock(st)) return st;
        const ss = st.getStatements();
        return ss.length === 1 ? ss[0] : undefined;
      };
      const isValue = (e: Node | undefined): boolean =>
        e !== undefined &&
        names.has(e.getText().replace(/\[1\]$/, "")) &&
        /\[1\]$/.test(e.getText());
      const [s0, s1, s2] = [list[k], list[k + 1], list[k + 2]];
      let dispatch: Node[] | undefined;
      if (
        s0 !== undefined &&
        Node.isIfStatement(s0) &&
        s0.getElseStatement() === undefined &&
        isFlag(s0.getExpression())
      ) {
        const ret = single(s0.getThenStatement());
        if (ret !== undefined && Node.isReturnStatement(ret) && isValue(ret.getExpression()))
          dispatch = [s0];
      }
      if (
        dispatch === undefined &&
        s0 !== undefined &&
        s1 !== undefined &&
        s2 !== undefined &&
        k + 3 === list.length &&
        Node.isVariableStatement(s0) &&
        Node.isIfStatement(s1) &&
        s1.getElseStatement() === undefined &&
        isFlag(s1.getExpression()) &&
        Node.isReturnStatement(s2)
      ) {
        const [sd, ...more] = s0.getDeclarations();
        const s$ = sd?.getName();
        const put = single(s1.getThenStatement());
        const ex =
          put !== undefined && Node.isExpressionStatement(put) ? put.getExpression() : undefined;
        if (
          sd !== undefined &&
          more.length === 0 &&
          sd.getInitializer()?.getText() === "undefined" &&
          s2.getExpression()?.getText() === s$ &&
          ex !== undefined &&
          Node.isBinaryExpression(ex) &&
          ex.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
          ex.getLeft().getText() === s$ &&
          isValue(ex.getRight()) &&
          Node.isFunctionDeclaration(s2.getParent()?.getParent())
        )
          dispatch = [s0, s1, s2];
      }
      if (dispatch === undefined) continue;
      const reads = file
        .getDescendantsOfKind(ts.SyntaxKind.Identifier)
        .filter((x) => names.has(x.getText()) && x.getStart() > t.getEnd());
      const at = [...own, ...dispatch];
      if (
        reads.some((x) => !at.some((s) => s.getStart() <= x.getStart() && x.getEnd() <= s.getEnd()))
      )
        continue;
      for (const s of dispatch) sub.push({ ...lineOf(s), text: "" });
      sub.push({ ...lineOf(decl), text: "" });
      edits.push(...sub);
      i = list.indexOf(dispatch.at(-1) as Node);
    }
  return edited(text, edits);
}
