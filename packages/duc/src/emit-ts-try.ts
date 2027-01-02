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
 * A block whose completion is an `if`'s join (#2348): `let x = undefined; if (c) { throw …; } else
 * { x = [1, v]; } r$ = x;`, as the emitter writes `if (c) throw …; return v;`. Each arm's write
 * of `x`, its last statement, is the arm's return (`[1, v]` is `return v`, `[0]` the arm running
 * out), and an arm that writes nothing ends in a `throw`, where `x` stays `undefined`, which no
 * completion is. The edits, or undefined where the block is in any other form.
 */
function joinedCompletion(
  b: Node,
  r$: string,
  lineOf: (n: Node) => { pos: number; end: number },
): TextEdit[] | undefined {
  if (!Node.isBlock(b)) return undefined;
  const sts = b.getStatements();
  const [decl, branch, last] = sts.slice(-3);
  if (decl === undefined || branch === undefined || last === undefined) return undefined;
  if (!Node.isVariableStatement(decl) || decl.getDeclarationKind() !== "let") return undefined;
  const [d, ...more] = decl.getDeclarations();
  if (d === undefined || more.length > 0 || d.getInitializer()?.getText() !== "undefined")
    return undefined;
  const x = d.getName();
  const ex = Node.isExpressionStatement(last) ? last.getExpression() : undefined;
  if (
    ex === undefined ||
    !Node.isBinaryExpression(ex) ||
    ex.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
    ex.getLeft().getText() !== r$ ||
    ex.getRight().getText() !== x ||
    !Node.isIfStatement(branch)
  )
    return undefined;
  const edits: TextEdit[] = [
    { ...lineOf(decl), text: "" },
    { ...lineOf(last), text: "" },
  ];
  let writes = 0;
  // Each arm of the chain: a block ending in `x = [..]` or in a throw.
  const arm = (a: Node | undefined): boolean => {
    if (a === undefined) return false;
    if (Node.isIfStatement(a)) return arm(a.getThenStatement()) && arm(a.getElseStatement());
    if (!Node.isBlock(a)) return false;
    const end = a.getStatements().at(-1);
    if (end !== undefined && Node.isThrowStatement(end)) return true;
    const w =
      end !== undefined && Node.isExpressionStatement(end) ? end.getExpression() : undefined;
    if (
      end === undefined ||
      w === undefined ||
      !Node.isBinaryExpression(w) ||
      w.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
      w.getLeft().getText() !== x ||
      !Node.isArrayLiteralExpression(w.getRight())
    )
      return false;
    const els = (w.getRight() as import("ts-morph").ArrayLiteralExpression).getElements();
    const [kind, value] = [els[0]?.getText(), els[1]];
    if (kind === "1" && els.length === 2 && value !== undefined)
      edits.push({ pos: end.getStart(), end: end.getEnd(), text: `return ${value.getText()};` });
    else if (kind === "0" && els.length === 1) edits.push({ ...lineOf(end), text: "" });
    else return false;
    writes++;
    return true;
  };
  if (!arm(branch.getThenStatement()) || !arm(branch.getElseStatement())) return undefined;
  // `x` is read and written nowhere else.
  const uses = b.getDescendantsOfKind(ts.SyntaxKind.Identifier).filter((i) => i.getText() === x);
  if (uses.length !== writes + 2) return undefined;
  return edits;
}

/**
 * A block whose completion is written in the arms of its last `if` (#1667): `catch (e) { if (c) {
 * r$ = [1, v]; } else { throw e; } }`, as the emitter writes `if (c) return v; throw e;` (semver-ts's
 * `parse`). Each arm, an `if` chain's included, ends in a write of `r$`, which is its return (`[1,
 * v]`) or its running out (`[0]`), or in a `throw`; `r$` is written nowhere else in the block. The
 * edits, or undefined where the block is in any other form.
 */
function armsCompletion(
  b: Node,
  r$: string,
  lineOf: (n: Node) => { pos: number; end: number },
): TextEdit[] | undefined {
  if (!Node.isBlock(b)) return undefined;
  const last = b.getStatements().at(-1);
  if (last === undefined || !Node.isIfStatement(last)) return undefined;
  const edits: TextEdit[] = [];
  let writes = 0;
  const arm = (a: Node | undefined): boolean => {
    if (a === undefined) return false;
    if (Node.isIfStatement(a)) return arm(a.getThenStatement()) && arm(a.getElseStatement());
    if (!Node.isBlock(a)) return false;
    const end = a.getStatements().at(-1);
    if (end !== undefined && Node.isThrowStatement(end)) return true;
    const w =
      end !== undefined && Node.isExpressionStatement(end) ? end.getExpression() : undefined;
    if (
      end === undefined ||
      w === undefined ||
      !Node.isBinaryExpression(w) ||
      w.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsToken ||
      w.getLeft().getText() !== r$ ||
      !Node.isArrayLiteralExpression(w.getRight())
    )
      return false;
    const els = (w.getRight() as import("ts-morph").ArrayLiteralExpression).getElements();
    const [kind, value] = [els[0]?.getText(), els[1]];
    if (kind === "1" && els.length === 2 && value !== undefined)
      edits.push({ pos: end.getStart(), end: end.getEnd(), text: `return ${value.getText()};` });
    else if (kind === "0" && els.length === 1) edits.push({ ...lineOf(end), text: "" });
    else return false;
    writes++;
    return true;
  };
  if (!arm(last.getThenStatement()) || !arm(last.getElseStatement())) return undefined;
  const uses = b.getDescendantsOfKind(ts.SyntaxKind.Identifier).filter((i) => i.getText() === r$);
  if (uses.length !== writes) return undefined;
  return edits;
}

/**
 * The statement is the last of a function's own body: a function, a method, an arrow or a getter
 * (not a constructor, where a `return` of a value is another result).
 */
function endsFunction(st: Node): boolean {
  const body = st.getParent();
  const fn = body?.getParent();
  return (
    body !== undefined &&
    Node.isBlock(body) &&
    body.getStatements().at(-1) === st &&
    fn !== undefined &&
    (Node.isFunctionDeclaration(fn) ||
      Node.isFunctionExpression(fn) ||
      Node.isArrowFunction(fn) ||
      Node.isMethodDeclaration(fn) ||
      Node.isGetAccessorDeclaration(fn))
  );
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
        const joined = joinedCompletion(b, r$, lineOf) ?? armsCompletion(b, r$, lineOf);
        if (joined !== undefined) {
          sub.push(...joined);
          continue;
        }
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
      // `r[0] === 1`, or `1 === r[0]` where the graph has the operands that way round.
      const isFlag = (e: Node | undefined): boolean => {
        const x = e !== undefined && Node.isParenthesizedExpression(e) ? e.getExpression() : e;
        if (
          x === undefined ||
          !Node.isBinaryExpression(x) ||
          x.getOperatorToken().getKind() !== ts.SyntaxKind.EqualsEqualsEqualsToken
        )
          return false;
        const kind = (a: Node, b: Node): boolean =>
          names.has(a.getText().replace(/\[0\]$/, "")) &&
          /\[0\]$/.test(a.getText()) &&
          b.getText() === "1";
        return kind(x.getLeft(), x.getRight()) || kind(x.getRight(), x.getLeft());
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
          endsFunction(s2)
        )
          dispatch = [s0, s1, s2];
      }
      if (dispatch === undefined) continue;
      // In the function that holds the statement: another function's `$v11` is another value
      // (each function numbers its own; @tinyhttp/cookie's `parse` beside `tryDecode`).
      const scope =
        t.getFirstAncestor(
          (a) =>
            Node.isFunctionDeclaration(a) ||
            Node.isFunctionExpression(a) ||
            Node.isArrowFunction(a) ||
            Node.isMethodDeclaration(a) ||
            Node.isGetAccessorDeclaration(a) ||
            Node.isSetAccessorDeclaration(a) ||
            Node.isConstructorDeclaration(a),
        ) ?? file;
      const reads = scope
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

/**
 * The emitter's own text, before the readable passes, with each value a try statement's dispatch
 * reads put where it is read (#2348, lane:c's fetch ladder, rung 3): the emitter names every value,
 * `const a = f(x); const b = [1, a]; r$ = b;` and `const k = r[0]; const c = k === 1; let s$ =
 * undefined; if (c) { const v = r[1]; s$ = v; } const s = s$; return s;`, where tryReturnsWritten
 * reads `r$ = [1, f(x)]` and `if (r[0] === 1) { s$ = r[1]; } return s$;`. Only in a function that
 * holds a try statement, and only a `const` read once, in a later statement of its own list with
 * nothing but `let x = undefined;` between, and where that statement evaluates it once (not in a
 * loop, an arm or a short-circuited operand): nothing the value reads can change between, and
 * tryReturns takes the result only where the stored graphs say it lifts back.
 */
export function tryValuesInlined(code: string): string {
  if (!/\btry \{/.test(code)) return code;
  let text = code;
  for (let pass = 0; pass < 16; pass++) {
    const next = inlinePass(text);
    if (next === text) break;
    text = next;
  }
  return text;
}

function inlinePass(text: string): string {
  const sf = ts.createSourceFile("emitted.ts", text, ts.ScriptTarget.Latest, true);
  const edits: TextEdit[] = [];
  const taken: { pos: number; end: number }[] = [];
  const free = (pos: number, end: number): boolean =>
    taken.every((r) => end <= r.pos || r.end <= pos);
  const isUndefinedLet = (st: ts.Statement): boolean =>
    ts.isVariableStatement(st) &&
    (st.declarationList.flags & ts.NodeFlags.Let) !== 0 &&
    st.declarationList.declarations.every(
      (d) =>
        d.initializer === undefined ||
        (ts.isIdentifier(d.initializer) && d.initializer.text === "undefined"),
    );
  const bare = (e: ts.Expression): boolean =>
    ts.isIdentifier(e) ||
    ts.isCallExpression(e) ||
    ts.isElementAccessExpression(e) ||
    ts.isPropertyAccessExpression(e) ||
    ts.isArrayLiteralExpression(e) ||
    ts.isLiteralExpression(e) ||
    ts.isTemplateExpression(e) ||
    (ts.isNewExpression(e) && e.arguments !== undefined) ||
    ts.isParenthesizedExpression(e);
  // Where a value goes without parentheses: a whole initializer, operand of `=`, return, condition,
  // element or argument.
  const whole = (id: ts.Node): boolean => {
    const p = id.parent;
    return (
      (ts.isVariableDeclaration(p) && p.initializer === id) ||
      (ts.isBinaryExpression(p) &&
        p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        p.right === id) ||
      (ts.isReturnStatement(p) && p.expression === id) ||
      (ts.isIfStatement(p) && p.expression === id) ||
      ts.isArrayLiteralExpression(p) ||
      ((ts.isCallExpression(p) || ts.isNewExpression(p)) &&
        (p.arguments ?? []).some((a: ts.Expression) => a === id))
    );
  };
  const inFunction = (body: ts.Block): void => {
    let holdsTry = false;
    const seek = (n: ts.Node): void => {
      if (holdsTry || ts.isFunctionLike(n)) return;
      if (ts.isTryStatement(n)) holdsTry = true;
      else ts.forEachChild(n, seek);
    };
    ts.forEachChild(body, seek);
    if (!holdsTry) return;
    // Each name's occurrences in the function (its own, not a nested function's).
    const uses = new Map<string, ts.Identifier[]>();
    const collect = (n: ts.Node): void => {
      if (ts.isIdentifier(n)) {
        const l = uses.get(n.text);
        if (l === undefined) uses.set(n.text, [n]);
        else l.push(n);
      }
      ts.forEachChild(n, collect);
    };
    collect(body);
    const lists: (readonly ts.Statement[])[] = [];
    const gather = (n: ts.Node): void => {
      if (ts.isFunctionLike(n)) return;
      if (ts.isBlock(n)) lists.push(n.statements);
      ts.forEachChild(n, gather);
    };
    lists.push(body.statements);
    ts.forEachChild(body, gather);
    for (const list of lists)
      for (let i = 0; i < list.length; i++) {
        const st = list[i] as ts.Statement;
        if (!ts.isVariableStatement(st) || (st.declarationList.flags & ts.NodeFlags.Const) === 0)
          continue;
        const [d, ...more] = st.declarationList.declarations;
        if (
          d === undefined ||
          more.length > 0 ||
          !ts.isIdentifier(d.name) ||
          d.initializer === undefined
        )
          continue;
        const occ = (uses.get(d.name.text) ?? []).filter((x) => x !== d.name);
        const read = occ[0];
        if (occ.length !== 1 || read === undefined) continue;
        let j = i + 1;
        while (j < list.length && isUndefinedLet(list[j] as ts.Statement)) j++;
        const target = list[j];
        if (
          target === undefined ||
          read.getStart(sf) < target.getStart(sf) ||
          read.getEnd() > target.getEnd()
        )
          continue;
        // Evaluated where the target runs once, every time: not in a loop, a function, an arm or
        // an operand evaluated only on some paths.
        let once = true;
        for (let n: ts.Node = read; n !== target && once; n = n.parent) {
          const p = n.parent;
          if (
            ts.isIterationStatement(p, false) ||
            ts.isFunctionLike(p) ||
            ts.isCatchClause(p) ||
            ts.isTryStatement(p) ||
            (ts.isIfStatement(p) && p.expression !== n) ||
            (ts.isConditionalExpression(p) && p.condition !== n) ||
            (ts.isBinaryExpression(p) &&
              p.right === n &&
              [
                ts.SyntaxKind.AmpersandAmpersandToken,
                ts.SyntaxKind.BarBarToken,
                ts.SyntaxKind.QuestionQuestionToken,
              ].includes(p.operatorToken.kind)) ||
            ts.isCaseClause(p) ||
            ts.isDefaultClause(p)
          )
            once = false;
        }
        if (!once) continue;
        const value = d.initializer.getText(sf);
        const lineStart = text.lastIndexOf("\n", st.getStart(sf) - 1) + 1;
        const nl = text.indexOf("\n", st.getEnd());
        const lineEnd = nl < 0 ? st.getEnd() : nl + 1;
        if (!free(lineStart, lineEnd) || !free(read.getStart(sf), read.getEnd())) continue;
        taken.push(
          { pos: lineStart, end: lineEnd },
          { pos: read.getStart(sf), end: read.getEnd() },
        );
        edits.push({ pos: lineStart, end: lineEnd, text: "" });
        edits.push({
          pos: read.getStart(sf),
          end: read.getEnd(),
          text: whole(read) || bare(d.initializer) ? value : `(${value})`,
        });
      }
  };
  const visit = (n: ts.Node): void => {
    if (
      ts.isFunctionLike(n) &&
      "body" in n &&
      n.body !== undefined &&
      ts.isBlock(n.body as ts.Node)
    )
      inFunction(n.body as ts.Block);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return edited(text, edits);
}
