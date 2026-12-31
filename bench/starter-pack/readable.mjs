#!/usr/bin/env node
// readable.mjs: the starter pack's emitted text against the readability bars (the steward's ruling
// of 16:36 UTC 12-22 on cneckar/yakcc#2348, exit criterion 6 of #1667). Each admitted root is
// emitted as a user gets it, `yakcc emit <root> --target ts --strict`, and its text is measured:
//
//   surface      the exported function's parameters and return are the declared names and types
//                (the signature that admitted it, `admitted.json`'s `surface`): each signature
//                assignable to the other under `--strict` with the file's declarations in scope,
//                and no `any` or `unknown` the declaration does not itself state (the steward's
//                rulings of 18:45 and 20:45 UTC 12-27 on #1667)
//   names        no `$`-prefixed parameter; `$`-prefixed locals at most 10% of the file's locals
//   structure    no empty block, no `(0 as any, …)`, no parenthesised bare literal, no `new
//                RegExp` of literal strings, no `else { if … }` where a chain is `else if`
//   scaffolding  no module-replay wrapper (`module_<hash>`), no issue number in the text, and in a
//                pure root's file (its header's `// pure:` line) no `require(` call (the steward's
//                23:35 UTC 12-22 on #1667)
//   size         emitted code lines at most 1.5× the source lines of the same closure, median over
//                the pack; the ten worst listed
//   readable     each row marked `readable` (criterion 6b, #1667 12-31 14:26 and 17:29): false where
//                its file has more than three `$` locals, a module-replay wrapper, a top-level
//                binding nothing reads, a statement that does nothing or a let-void module value
//                (machine-shaped); at least 60% of the pinned roots readable (6d, 17:42).
//                readable-mark.test.mjs holds both.
//
// Usage: node bench/starter-pack/readable.mjs --project <dir> [--pkgs <dir>] [--out readable.json]
//          [--fetched <fetch-is-emit result.json>]
//   --fetched  fetch-is-emit.mjs's result.json from the same build: every root must be the same
//              fetched and emitted, and readable.json's `text` then says the measured text is the
//              fetched one (otherwise `emit only`)
//   --project  a project whose registry holds the pack (`yakcc init`, or build-seed.mjs's work
//              project before it is copied out)
//   --pkgs     the packages' extracted tarballs, `<pkgs>/<name with / as __>@<version>/<top>`, as
//              build-seed.mjs leaves them; the source lines of each closure are counted from them.
//              Without it, they are read from the --out file of an earlier run.
//
// `measure()` is what the ship gate's `starter-pack-readable` step runs on each emitted file.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { strictFallback } from "./strict-fallback.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");

/** The bars, as numbers a run is held to. */
export const BARS = {
  surface: 0, // admitted roots whose exported function is not the declared signature
  dollarParams: 0, // `$`-prefixed parameters, over the pack
  dollarLocalShare: 0.1, // per file
  emptyBlocks: 0,
  zeroAsAny: 0,
  parenLiterals: 0,
  regexpCalls: 0,
  elseIf: 0,
  invisibleChars: 0, // characters one cannot see written raw in a string (#2348, 17:29 item 1)
  unreadBindings: 0, // top-level bindings nothing reads (#2348, 17:29 item 2)
  globalNames: 0, // top-level bindings named as a standard global (`URL`), same item
  onceLets: 0, // top-level `let X = E` nothing assigns again (#2348, 17:29 item 6)
  parenOperands: 0, // `(x)`, `(f(x))`, `(new X(a))`, `(typeof x)` where none is needed (item 8)
  quotedKeys: 0, // `{ "name": v }` where the key is an identifier (item 8)
  doubleNegations: 0, // `!!x`, `!(!x)`: the steward's third read, `if (!!Number.isFinite(value))` (#2348 12-25 23:40)
  wrappers: 0, // files with a module-replay wrapper
  issueNumbers: 0,
  requiresInPure: 0, // `require(` calls in the files of pure roots
  sizeMedian: 1.5,
  strictFallbacks: 0, // roots whose `--strict` text is a fallback (strict-fallback.mjs)
  // Criterion 6d (#1667, the steward 12-31 14:26 and 17:42): at least this share of the pinned roots
  // marked readable (`isReadable`). A floor, not a target: it was 75% on the morning of 12-31, against a mark that counted only generated names; the mark now also counts unread bindings, statements that do nothing and the let-void module form, and on that mark 159 of 252 read as written (63.1%); 60% is the floor from the steward's ruling of 17:42 UTC 12-31 on #1667, and 90% is the next release's goal (#2896).
  readableShare: 0.6,
};

/** More `$` locals in a file than this, and its text is machine-shaped (criterion 6b). */
export const MACHINE_SHAPED_DOLLAR_LOCALS = 3;

/**
 * Criterion 6b's mark (#1667, the steward 12-31 14:26 and 17:29): a root's text reads as written
 * unless its file has more than three emitter names (`$` locals), replays a module whole (a
 * wrapper), has a top-level binding nothing reads, a statement that does nothing (`void 0;`), or a
 * module value written as `let X; X = void 0; { X = … }`; then it is machine-shaped. Read from the
 * row's own columns, so the mark can be checked against them.
 */
export function isReadable(row) {
  return (
    row.dollarLocals <= MACHINE_SHAPED_DOLLAR_LOCALS &&
    row.wrapper !== true &&
    (row.unreadBindings ?? 0) === 0 &&
    (row.noopStatements ?? 0) === 0 &&
    (row.voidThenSet ?? 0) === 0
  );
}

/** A measured row with its mark: `readable`, and `generatedNames` for the card's line. */
export function marked(row) {
  return { ...row, readable: isReadable(row), generatedNames: row.dollarLocals };
}

/**
 * Whether an expression statement's expression does nothing: `void` of a literal or a name, or a
 * bare literal or name. A string literal is left out: in a prologue it is a directive.
 */
export function isNoop(ts, expression) {
  let e = expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isVoidExpression(e)) {
    let o = e.expression;
    while (ts.isParenthesizedExpression(o)) o = o.expression;
    return ts.isNumericLiteral(o) || ts.isIdentifier(o);
  }
  return ts.isNumericLiteral(e) || ts.isIdentifier(e);
}

/** Top-level `let X` declared without a value that a top-level `X = void 0;` then sets. */
export function voidThenSet(ts, sf) {
  const bare = new Set();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Let) !== 0)
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer === undefined) bare.add(d.name.text);
  let n = 0;
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st)) continue;
    const e = st.expression;
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(e.left) &&
      bare.has(e.left.text) &&
      ts.isVoidExpression(e.right)
    ) {
      n++;
      bare.delete(e.left.text);
    }
  }
  return n;
}

/** The language's and the host's global names (`URL`, `Map`, `Buffer`), as Node has them. */
const STANDARD_GLOBALS = new Set(
  Object.getOwnPropertyNames(globalThis).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n)),
);

/** What a reader cannot see: as the emitter's `visibleText` escapes it. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|(?! )\p{Zs}|\p{Cs}/gu;

/** Code lines: not blank and not only a comment. */
export function codeLines(text) {
  let inBlock = false;
  let n = 0;
  for (const raw of text.split("\n")) {
    let line = raw.trim();
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end < 0) continue;
      inBlock = false;
      line = line.slice(end + 2).trim();
    }
    if (line.startsWith("/*")) {
      const end = line.indexOf("*/", 2);
      if (end < 0) {
        inBlock = true;
        continue;
      }
      line = line.slice(end + 2).trim();
    }
    if (line === "" || line.startsWith("//")) continue;
    n++;
  }
  return n;
}

/** The declared signature `(a: A, b?: B) => R`, split into its parameters and return. */
export function splitSignature(ts, signature) {
  const sf = ts.createSourceFile("s.ts", `type T = ${signature};`, ts.ScriptTarget.ES2022, true);
  const fn = sf.statements[0]?.type;
  if (fn === undefined || !ts.isFunctionTypeNode(fn)) return undefined;
  return {
    params: fn.parameters.map((p) => ({
      name: p.name.getText(sf),
      type: p.type ? p.type.getText(sf) : "any",
      optional: p.questionToken !== undefined,
    })),
    returns: fn.type.getText(sf),
  };
}

const norm = (s) => s.replace(/\s+/g, " ").trim();

/** A signature in method form, `name(params): R` or `name<T>(params): R`, as `(params) => R`. */
export function asFunctionType(signature) {
  const m = signature === undefined ? null : /^[A-Za-z_$][\w$]*(?=[<(])/.exec(signature);
  if (m === null) return signature;
  const rest = signature.slice(m[0].length);
  // The `:` before the return type: the first at depth 0 after the parameters close.
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];
    if ("([{<".includes(c)) depth++;
    else if (")]}".includes(c) || (c === ">" && rest[i - 1] !== "=")) depth--;
    else if (c === ":" && depth === 0)
      return `${rest.slice(0, i).trim()} => ${rest.slice(i + 1).trim()}`;
  }
  return signature;
}

/**
 * Whether the emitted function's signature means the declared one (the steward's ruling of 18:45
 * UTC 12-27 on #1667): written the other's way (`options?: Options` for `options: Options |
 * undefined`, `Array<N>` for `N[]`, a declared name for its expansion), each function type is
 * assignable to the other, as `tsc --strict` checks it with the file's own type declarations in
 * scope. The text is the same type spelled twice; a meaning that differs is a type error.
 */
export function sameMeaning(ts, sf, fn, signature) {
  // An overloaded function is the set of its declarations, overloads and implementation, in order,
  // as the admitted surface writes it (`A & B & C`).
  const name = ts.isFunctionDeclaration(fn) ? fn.name?.text : undefined;
  // A caller sees the overloads, not the implementation's signature (TypeScript's rule): where the
  // name has bodiless declarations, the set is those.
  const all =
    name === undefined
      ? [fn]
      : sf.statements.filter((st) => ts.isFunctionDeclaration(st) && st.name?.text === name);
  const overloads = all.filter((f) => f.body === undefined);
  const set = overloads.length > 0 ? overloads : all;
  const typeOf = (f) => {
    const tps = f.typeParameters?.length
      ? `<${f.typeParameters.map((t) => t.getText(sf)).join(", ")}>`
      : "";
    const params = f.parameters.map((p) => {
      const optional = p.questionToken !== undefined || p.initializer !== undefined;
      const rest = p.dotDotDotToken !== undefined ? "..." : "";
      return `${rest}${p.name.getText(sf)}${optional ? "?" : ""}: ${p.type ? p.type.getText(sf) : "any"}`;
    });
    return `(${tps}(${params.join(", ")}) => ${f.type ? f.type.getText(sf) : "any"})`;
  };
  const have = set.map(typeOf).join(" & ");
  // The admitted surface writes a generic's types without its type parameters (`(state: DagRaw<N,
  // K>) => N[]`): they are the emitted function's, which the record states.
  const tps = fn.typeParameters?.length
    ? `<${fn.typeParameters.map((t) => t.getText(sf)).join(", ")}>`
    : "";
  // Overloads are admitted as `(a) => R & (b) => S`, which TypeScript reads as one function
  // returning `R & ((b) => S)`: split at each top-level ` & (` and read each as its own function.
  const members = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < signature.length; i++) {
    const c = signature[i];
    if ("([{<".includes(c)) depth++;
    else if (")]}".includes(c) || (c === ">" && signature[i - 1] !== "=")) depth--;
    else if (depth === 0 && signature.startsWith(" & (", i)) {
      members.push(signature.slice(from, i));
      from = i + 3;
    }
  }
  members.push(signature.slice(from));
  const want = members
    .map((m) => `(${m.trim().startsWith("<") ? "" : tps}${m.trim()})`)
    .join(" & ");
  const declarations = sf.statements
    .filter((st) => ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st))
    .map((st) => st.getText(sf));
  const text = [
    ...declarations,
    `type __Have = ${have};`,
    `type __Want = ${want};`,
    "declare const __h: __Have;",
    "declare const __w: __Want;",
    "export const __a: __Want = __h;",
    "export const __b: __Have = __w;",
  ].join("\n");
  return meaningErrors(ts, text) === 0;
}

let meaningHost;
/** The type errors of one in-memory file under `--strict`, with the standard library read once. */
function meaningErrors(ts, text) {
  const options = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2024,
    lib: ["lib.es2024.d.ts"],
    types: [],
  };
  if (meaningHost === undefined) {
    const host = ts.createCompilerHost(options);
    const cache = new Map();
    const read = host.getSourceFile.bind(host);
    meaningHost = { host, cache, read };
  }
  const { host, cache, read } = meaningHost;
  const name = "/__meaning.ts";
  const program = ts.createProgram([name], options, {
    ...host,
    fileExists: (f) => f === name || host.fileExists(f),
    readFile: (f) => (f === name ? text : host.readFile(f)),
    getSourceFile: (f, v) => {
      if (f === name) return ts.createSourceFile(f, text, v);
      if (!cache.has(f)) cache.set(f, read(f, v));
      return cache.get(f);
    },
  });
  return ts
    .getPreEmitDiagnostics(program, program.getSourceFile(name))
    .filter((d) => d.category === ts.DiagnosticCategory.Error).length;
}

/**
 * One emitted file against the bars. `name` is the exported function's name and `signature` the
 * declared one that admitted it.
 */
export function measure(ts, text, name, declaredSignature) {
  // A surface admitted in method form (`l(r: string): number`, a minified export's declaration) is
  // the function type `(r: string) => number`.
  const signature = asFunctionType(declaredSignature);
  const sf = ts.createSourceFile("closure.ts", text, ts.ScriptTarget.ES2022, true);
  const m = {
    surface: "not a function",
    params: 0,
    dollarParams: 0,
    locals: 0,
    dollarLocals: 0,
    emptyBlocks: 0,
    zeroAsAny: 0,
    parenLiterals: 0,
    regexpCalls: 0,
    elseIf: 0,
    invisibleChars: 0,
    unreadBindings: 0,
    globalNames: 0,
    onceLets: 0,
    parenOperands: 0,
    quotedKeys: 0,
    doubleNegations: 0,
    noopStatements: 0,
    voidThenSet: 0,
    wrapper: false,
    issueNumbers: 0,
    requires: 0,
    pure: /^\/\/ pure: /m.test(text),
    lines: codeLines(text),
  };
  const isLiteral = (e) =>
    ts.isNumericLiteral(e) ||
    ts.isStringLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    ts.isNoSubstitutionTemplateLiteral(e) ||
    ts.isRegularExpressionLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword;
  let exported;
  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const raw = node.getText(sf);
      m.invisibleChars += (raw.match(INVISIBLE) ?? []).filter(
        (c) => c !== "\n" && c !== "\t",
      ).length;
    }
    if (ts.isParameter(node)) {
      m.params++;
      if (node.name.getText(sf).startsWith("$")) m.dollarParams++;
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      m.locals++;
      if (node.name.text.startsWith("$")) m.dollarLocals++;
      if (/^module_[0-9a-f]{12}$/.test(node.name.text)) m.wrapper = true;
    } else if (ts.isBlock(node) && node.statements.length === 0) {
      if (!ts.isFunctionLike(node.parent)) m.emptyBlocks++;
    } else if (ts.isParenthesizedExpression(node)) {
      const e = node.expression;
      if (isLiteral(e)) m.parenLiterals++;
      // A name, a call, a `new` with its arguments or a `typeof`: bare wherever it is written,
      // but the callee of a `new`, the left of `**`, or a call's optional chain.
      const p = node.parent;
      const newCallee = ts.isNewExpression(p) && p.expression === node;
      const powLeft =
        ts.isBinaryExpression(p) &&
        p.left === node &&
        p.operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskToken;
      const typeofOperand = ts.isTypeOfExpression(e) && ts.isBinaryExpression(p) && !powLeft;
      if (
        !newCallee &&
        (ts.isIdentifier(e) ||
          typeofOperand ||
          (ts.isCallExpression(e) && !ts.isOptionalChain(e)) ||
          (ts.isNewExpression(e) && e.arguments !== undefined))
      )
        m.parenOperands++;
      if (
        ts.isBinaryExpression(e) &&
        e.operatorToken.kind === ts.SyntaxKind.CommaToken &&
        ts.isAsExpression(e.left) &&
        ts.isNumericLiteral(e.left.expression)
      )
        m.zeroAsAny++;
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "RegExp" &&
      (node.arguments ?? []).length > 0 &&
      node.arguments.every((a) => ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))
    ) {
      m.regexpCalls++;
    } else if (
      ts.isIfStatement(node) &&
      node.elseStatement !== undefined &&
      ts.isBlock(node.elseStatement) &&
      node.elseStatement.statements.length === 1 &&
      ts.isIfStatement(node.elseStatement.statements[0])
    ) {
      m.elseIf++;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require"
    )
      m.requires++;
    // A statement that does nothing: `void 0;`, or a bare name or literal other than a directive
    // (the steward's third read, node-match-path's `match`, #1667 12-31 17:29).
    if (ts.isExpressionStatement(node) && isNoop(ts, node.expression)) m.noopStatements++;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      let e = node.operand;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken)
        m.doubleNegations++;
    }
    if (
      ts.isPropertyAssignment(node) &&
      ts.isStringLiteral(node.name) &&
      /^[A-Za-z_$][\w$]*$/.test(node.name.text)
    )
      m.quotedKeys++;
    if (ts.isFunctionDeclaration(node) && node.name?.text === name && exported === undefined)
      exported = node;
    // Or a const of a function (`const pad = (s: string, n: number): string => ..`), which the
    // steward's 18:35 ruling allows where the graph is the same.
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      exported === undefined &&
      ts.isVariableStatement(node.parent?.parent) &&
      ts.isSourceFile(node.parent.parent.parent) &&
      node.initializer !== undefined &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    )
      exported = node.initializer;
    // Or a const its function type annotates (`const filetypename: (bytes: …) => string[] = M.b.x`),
    // a root read off its module's object, whose surface the annotation states (#1667).
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      exported === undefined &&
      ts.isVariableStatement(node.parent?.parent) &&
      ts.isSourceFile(node.parent.parent.parent) &&
      node.type !== undefined &&
      ts.isFunctionTypeNode(node.type)
    )
      exported = node.type;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // Top-level bindings: each read somewhere (an identifier of its name that is neither the
  // declaration, the target of a plain assignment, nor a member or key name), and none named as a
  // standard global.
  const top = sf.statements.flatMap((st) =>
    ts.isVariableStatement(st)
      ? st.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name] : []))
      : (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name !== undefined
        ? [st.name]
        : [],
  );
  const reads = new Map();
  const count = (node) => {
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      const named =
        (ts.isPropertyAccessExpression(p) && p.name === node) ||
        (ts.isPropertyAssignment(p) && p.name === node) ||
        (ts.isVariableDeclaration(p) && p.name === node) ||
        ((ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p)) && p.name === node) ||
        (ts.isBinaryExpression(p) &&
          p.left === node &&
          p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isExpressionStatement(p.parent));
      if (!named) reads.set(node.text, (reads.get(node.text) ?? 0) + 1);
    }
    ts.forEachChild(node, count);
  };
  count(sf);
  for (const id of top) {
    if (id.text !== name && (reads.get(id.text) ?? 0) === 0) m.unreadBindings++;
    if (STANDARD_GLOBALS.has(id.text)) m.globalNames++;
  }
  // A module value written as `let X; X = void 0; { X = … }` (the steward's third read, cronlint's
  // `describeMonths`, #1667 12-31 17:29): a top-level `let` declared without a value, then set to
  // `void 0` by a top-level statement.
  m.voidThenSet = voidThenSet(ts, sf);
  // A top-level `let` given its value where it is declared that nothing assigns again.
  const assigned = new Set();
  const assigns = (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isIdentifier(node.left)
    )
      assigned.add(node.left.text);
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken) &&
      ts.isIdentifier(node.operand)
    )
      assigned.add(node.operand.text);
    ts.forEachChild(node, assigns);
  };
  assigns(sf);
  for (const st of sf.statements)
    if (
      ts.isVariableStatement(st) &&
      (st.declarationList.flags & ts.NodeFlags.Let) !== 0 &&
      st.declarationList.declarations.every(
        (d) => ts.isIdentifier(d.name) && d.initializer !== undefined && !assigned.has(d.name.text),
      )
    )
      m.onceLets += st.declarationList.declarations.length;
  // Issue numbers in comments, outside the provenance header (the file's first comment block).
  const body = text.replace(/^(?:\/\/[^\n]*\n)+/, "");
  for (const c of body.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) ?? [])
    m.issueNumbers += (c.match(/#\d{3,}\b/g) ?? []).length;
  const want = signature === undefined ? undefined : splitSignature(ts, signature);
  if (exported !== undefined) {
    const have = {
      params: exported.parameters.map((p) => ({
        name: p.name.getText(sf),
        type: p.type ? p.type.getText(sf) : "any",
      })),
      returns: exported.type ? exported.type.getText(sf) : undefined,
    };
    const loose = (t) => t === undefined || /\b(?:any|unknown)\b/.test(t);
    // `any` or `unknown` the emit introduced: where the declaration says so itself (`value:
    // unknown`), that is the declared surface (the steward's ruling of 20:45 UTC 12-27 on #1667).
    const introduced = (t, declared) => loose(t) && (declared === undefined || !loose(declared));
    if (
      have.params.some((p, i) => introduced(p.type, want?.params[i]?.type)) ||
      introduced(have.returns, want?.returns)
    )
      m.surface = "any or unknown";
    else if (want === undefined) m.surface = "no declared signature";
    else if (
      want.params.length !== have.params.length ||
      want.params.some(
        // `__0` is the checker's name for a parameter declared as a pattern (`{ op }: Operation`),
        // which is written as the pattern (the steward's ruling of 20:45 UTC 12-27 on #1667).
        (p, i) =>
          p.name !== have.params[i].name &&
          !(/^__\d+$/.test(p.name) && /^[{[]/.test(have.params[i].name)),
      )
    )
      m.surface = "other names";
    else if (
      (want.params.some((p, i) => norm(p.type) !== norm(have.params[i].type)) ||
        norm(want.returns) !== norm(have.returns)) &&
      !sameMeaning(ts, sf, exported, signature)
    )
      m.surface = "other types";
    else m.surface = "declared";
  }
  return m;
}

/**
 * The source lines of a root's closure, from the closure emit collects: for each module it keeps,
 * the source declarations of the names its kept parts declare (the shallowest declaration of each
 * name in the module's file). Parts that declare nothing are module glue, not counted as source. A
 * function atom with no module (a root the shave stores as its function alone) is its declaration
 * by name in the root's file, `rootModule`; where the file declares no such name, the closure's
 * source is not known.
 */
function sourceLines(ts, closure, fileOf, rootModule) {
  let lines = 0;
  const parsed = new Map();
  const fileText = (path) => {
    if (!parsed.has(path)) {
      const text = readFileSync(path, "utf8");
      const sf = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
      // The shallowest declaration of each name: the statement it is in, and its depth.
      const decl = new Map();
      const walk = (n, depth) => {
        let name;
        let st;
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
          name = n.name.text;
          st = n.parent?.parent && ts.isVariableStatement(n.parent.parent) ? n.parent.parent : n;
        } else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) {
          name = n.name.text;
          st = n;
        }
        if (name !== undefined && (!decl.has(name) || decl.get(name).depth > depth))
          decl.set(name, { st, depth });
        ts.forEachChild(n, (c) => walk(c, depth + 1));
      };
      walk(sf, 0);
      parsed.set(path, { text, sf, decl, counted: new Set() });
    }
    return parsed.get(path);
  };
  const count = (f, d) => {
    if (f.counted.has(d.st)) return;
    f.counted.add(d.st);
    lines += codeLines(f.text.slice(d.st.getStart(f.sf), d.st.getEnd()));
  };
  for (const atom of closure.atoms) {
    if (atom.module === undefined) {
      const path = fileOf(rootModule);
      const d = path === undefined ? undefined : fileText(path).decl.get(atom.name);
      if (d === undefined) return undefined;
      count(fileText(path), d);
      continue;
    }
    if (atom.parts === undefined) continue;
    const path = fileOf(atom.module.id);
    if (path === undefined) return undefined;
    const f = fileText(path);
    for (const part of atom.parts)
      for (const name of part.declares ?? []) {
        const d = f.decl.get(name);
        if (d !== undefined) count(f, d);
      }
  }
  return lines;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

/** The pack's totals and whether each bar holds. */
export function summarize(rows) {
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const ratios = rows.filter((r) => r.sourceLines > 0).map((r) => r.lines / r.sourceLines);
  const t = {
    roots: rows.length,
    surfaceDeclared: rows.filter((r) => r.surface === "declared").length,
    surfaceBy: Object.fromEntries(
      [...new Set(rows.map((r) => r.surface))].map((s) => [
        s,
        rows.filter((r) => r.surface === s).length,
      ]),
    ),
    dollarParams: sum("dollarParams"),
    params: sum("params"),
    filesOverDollarLocalShare: rows.filter(
      (r) => r.locals > 0 && r.dollarLocals / r.locals > BARS.dollarLocalShare,
    ).length,
    dollarLocals: sum("dollarLocals"),
    locals: sum("locals"),
    emptyBlocks: sum("emptyBlocks"),
    zeroAsAny: sum("zeroAsAny"),
    parenLiterals: sum("parenLiterals"),
    regexpCalls: sum("regexpCalls"),
    elseIf: sum("elseIf"),
    invisibleChars: sum("invisibleChars"),
    unreadBindings: sum("unreadBindings"),
    globalNames: sum("globalNames"),
    onceLets: sum("onceLets"),
    parenOperands: sum("parenOperands"),
    quotedKeys: sum("quotedKeys"),
    doubleNegations: sum("doubleNegations"),
    noopStatements: sum("noopStatements"),
    voidThenSet: sum("voidThenSet"),
    wrappers: rows.filter((r) => r.wrapper).length,
    issueNumbers: sum("issueNumbers"),
    requires: sum("requires"),
    requiresInPure: rows.filter((r) => r.pure).reduce((n, r) => n + (r.requires ?? 0), 0),
    filesWithRequire: rows.filter((r) => (r.requires ?? 0) > 0).length,
    lines: sum("lines"),
    sourceLines: sum("sourceLines"),
    sizeMedian: Number(median(ratios).toFixed(2)),
    strictFallbacks: rows.filter((r) => r.strictFallback !== undefined).length,
    readable: {
      count: rows.filter((r) => isReadable(r)).length,
      of: rows.length,
      share: Number((rows.filter((r) => isReadable(r)).length / rows.length).toFixed(4)),
    },
    worst: rows
      .filter((r) => r.sourceLines > 0)
      .map((r) => ({
        root: r.root,
        lines: r.lines,
        sourceLines: r.sourceLines,
        ratio: Number((r.lines / r.sourceLines).toFixed(2)),
      }))
      .sort((a, b) => b.ratio - a.ratio)
      .slice(0, 10),
  };
  t.bars = {
    surface: t.roots - t.surfaceDeclared <= BARS.surface,
    names: t.dollarParams <= BARS.dollarParams && t.filesOverDollarLocalShare === 0,
    structure:
      t.emptyBlocks <= BARS.emptyBlocks &&
      t.zeroAsAny <= BARS.zeroAsAny &&
      t.parenLiterals <= BARS.parenLiterals &&
      t.regexpCalls <= BARS.regexpCalls &&
      t.elseIf <= BARS.elseIf &&
      t.invisibleChars <= BARS.invisibleChars &&
      t.unreadBindings <= BARS.unreadBindings &&
      t.globalNames <= BARS.globalNames &&
      t.onceLets <= BARS.onceLets &&
      t.parenOperands <= BARS.parenOperands &&
      t.quotedKeys <= BARS.quotedKeys &&
      t.doubleNegations <= BARS.doubleNegations,
    scaffolding:
      t.wrappers <= BARS.wrappers &&
      t.issueNumbers <= BARS.issueNumbers &&
      t.requiresInPure <= BARS.requiresInPure,
    size: t.sizeMedian <= BARS.sizeMedian,
    typeChecks: t.strictFallbacks <= BARS.strictFallbacks,
    readableShare: t.readable.share >= BARS.readableShare,
  };
  return t;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      project: { type: "string" },
      pkgs: { type: "string" },
      out: { type: "string" },
      admitted: { type: "string" },
      fetched: { type: "string" },
    },
  });
  if (values.project === undefined) throw new Error("--project <dir> is required");
  const out = resolve(values.out ?? join(HERE, "readable.json"));
  const project = resolve(values.project);
  const require = createRequire(join(REPO, "packages", "cli", "package.json"));
  const ts = require("typescript");
  const BIN = join(REPO, "packages", "cli", "dist", "bin.js");
  const admitted = JSON.parse(
    readFileSync(resolve(values.admitted ?? join(HERE, "admitted.json")), "utf8"),
  ).roots;
  const earlier = existsSync(out)
    ? new Map(JSON.parse(readFileSync(out, "utf8")).rows.map((r) => [r.root, r.sourceLines]))
    : new Map();
  let reg;
  let collectClosure;
  let resolveGraphRoot;
  if (values.pkgs !== undefined) {
    const { openRegistry } = await import(
      pathToFileURL(join(REPO, "packages", "registry", "dist", "index.js")).href
    );
    ({ collectClosure, resolveGraphRoot } = await import(
      pathToFileURL(join(REPO, "packages", "compile", "dist", "index.js")).href
    ));
    reg = await openRegistry(join(project, ".yakcc", "registry.sqlite"));
  }
  // A module id `<name>@<version>/<file>` to its file in the extracted tarballs.
  const fileOf = (id) => {
    const at = id.indexOf("@", 1);
    const slash = id.indexOf("/", at);
    const dir = join(resolve(values.pkgs), id.slice(0, slash).replace("/", "__"));
    if (!existsSync(dir)) return undefined;
    const top = readdirSync(dir).filter(
      (f) => f !== "package.tgz" && f !== "x" && f !== "node_modules",
    );
    const path = join(dir, top.length === 1 ? top[0] : "package", id.slice(slash + 1));
    return existsSync(path) ? path : undefined;
  };
  const rows = [];
  const dir = join(project, "out-readable");
  mkdirSync(dir, { recursive: true });
  for (const [i, a] of admitted.entries()) {
    const at = a.package.lastIndexOf("@");
    const pkgName = a.package.slice(0, at);
    const id = a.root.slice(pkgName.length + 1);
    const name = id.slice(id.lastIndexOf("#") + 1);
    const o = join(dir, String(i));
    const r = spawnSync(
      process.execPath,
      [BIN, "emit", a.root, "--target", "ts", "--strict", "-o", o],
      {
        cwd: project,
        encoding: "utf8",
      },
    );
    if (r.status !== 0) {
      rows.push({ root: a.root, error: (r.stderr || r.stdout).trim().split("\n").pop() });
      continue;
    }
    const text = readFileSync(join(o, "closure.ts"), "utf8");
    const m = measure(ts, text, name, a.surface?.signature);
    const fallback = strictFallback(`${r.stdout}${r.stderr}`);
    if (fallback !== undefined) m.strictFallback = fallback;
    let lines = earlier.get(a.root);
    if (reg !== undefined)
      lines = sourceLines(
        ts,
        await collectClosure(reg, [await resolveGraphRoot(reg, a.root)]),
        fileOf,
        `${a.package}/${id.slice(0, id.lastIndexOf("#"))}`,
      );
    rows.push(marked({ root: a.root, ...m, sourceLines: lines ?? null }));
  }
  await reg?.close();
  const measured = rows.filter((r) => r.error === undefined);
  const summary = summarize(measured);
  summary.emitFailed = rows
    .filter((r) => r.error !== undefined)
    .map((r) => `${r.root}: ${r.error}`);
  // What text was measured (the steward, #2348 12-25 23:40): with --fetched, fetch-is-emit.mjs's
  // result.json from the same build, which must find every root the same fetched and emitted.
  let text = "emit only";
  if (values.fetched !== undefined) {
    const fie = JSON.parse(readFileSync(values.fetched, "utf8")).roots;
    const same = fie.filter((r) => r.same).length;
    if (same !== fie.length || fie.length !== rows.length) {
      console.error(
        `--fetched: ${same} of ${fie.length} roots the same, for ${rows.length} measured`,
      );
      process.exit(1);
    }
    text = `fetched: what yakcc_get_module writes, the same as emit for ${same} of ${fie.length} roots (fetch-is-emit.mjs, same build)`;
  }
  writeFileSync(out, `${JSON.stringify({ text, bars: BARS, summary, rows }, null, 1)}\n`);
  console.log(JSON.stringify(summary, null, 1));
}
