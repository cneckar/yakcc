// SPDX-License-Identifier: Apache-2.0
//
// @decision DEC-DUC-MODULE-CAPTURE-001 (wi-explain #1171)
// A free identifier that names a module-scope binding whose value is fixed by its
// declaration is a recorded capture, not an unknown. `pure` means exactly that. It
// covers a literal value never mutated, an initializer that reads only pure, ambient,
// or declared-import names, a function that reads only pure names, and a value import.
//
// @decision DEC-DUC-MODULE-INIT-CLOSURE-001 (wi-explain #1173)
// A binding filled during module initialization is also pure. Examples are a lookup
// table built by a loop at module top level. Its value is fixed once the module has
// loaded, so it is classified pure when every write to it is a direct write, update,
// or method call at top level, and every top-level statement that writes it reads
// only pure, ambient, imported, or other init-fixed names. An alias or hand-off (`const
// u = t`, `f(t)`) disqualifies the binding outright: a write through an alias cannot be
// tracked. A write inside any function also disqualifies it. The check lifts each
// writing statement with the DUC lifter, so the lifter's own scoping decides what is
// local. The analysis is conservative: anything it cannot prove is mutable.
//
// Known limit. A binding is pure at module load time. An atom that runs before the
// module has finished initializing could observe a partial table. The yakcc shave
// path does not execute module code, so this does not arise there.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { type DiamondReason, liftAtom } from "@yakcc/duc";
import { Node, Project, ScriptKind, type SourceFile, SyntaxKind } from "ts-morph";

/** How a module-scope binding is classified. */
export type ModuleBinding = "pure" | "mutable";

/** A module-scope binding's classification and the hash of its declaration. */
export interface ModuleBindingInfo {
  readonly binding: ModuleBinding;
  readonly declHash: string;
  /**
   * Whether something in the module reassigns the binding (#1375): a write, an update, a loop that
   * assigns it, a write on the global object. A read of it is ordered with the calls around it.
   */
  readonly reassigned?: true;
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

const ASSIGN_OPS = new Set<SyntaxKind>([
  SyntaxKind.EqualsToken,
  SyntaxKind.PlusEqualsToken,
  SyntaxKind.MinusEqualsToken,
  SyntaxKind.AsteriskEqualsToken,
  SyntaxKind.AsteriskAsteriskEqualsToken,
  SyntaxKind.SlashEqualsToken,
  SyntaxKind.PercentEqualsToken,
  SyntaxKind.AmpersandEqualsToken,
  SyntaxKind.BarEqualsToken,
  SyntaxKind.CaretEqualsToken,
  SyntaxKind.LessThanLessThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

/** Whether an expression is a pure literal value: no calls, no identifiers, no mutation. */
function isPureLiteral(node: Node): boolean {
  if (
    Node.isNumericLiteral(node) ||
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node) ||
    Node.isBigIntLiteral(node) ||
    Node.isRegularExpressionLiteral(node)
  ) {
    return true;
  }
  const kind = node.getKind();
  if (
    kind === SyntaxKind.TrueKeyword ||
    kind === SyntaxKind.FalseKeyword ||
    kind === SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (Node.isPrefixUnaryExpression(node)) {
    const op = node.getOperatorToken();
    return (
      (op === SyntaxKind.MinusToken || op === SyntaxKind.PlusToken) &&
      Node.isNumericLiteral(node.getOperand())
    );
  }
  if (Node.isParenthesizedExpression(node)) return isPureLiteral(node.getExpression());
  if (Node.isArrayLiteralExpression(node))
    return node.getElements().every((el) => isPureLiteral(el));
  if (Node.isObjectLiteralExpression(node)) {
    return node.getProperties().every((prop) => {
      if (!Node.isPropertyAssignment(prop)) return false;
      const name = prop.getNameNode();
      const keyOk =
        Node.isIdentifier(name) || Node.isStringLiteral(name) || Node.isNumericLiteral(name);
      const init = prop.getInitializer();
      return keyOk && init !== undefined && isPureLiteral(init);
    });
  }
  return false;
}

/**
 * What a binding's value can do under a method call or a hand-off. A primitive, a
 * non-global regex, and a function are inert. An object, an array, or a stateful regex
 * is opaque: a call or a hand-off may mutate it.
 */
interface MutationPolicy {
  readonly callsMutate: boolean;
  readonly handoffMutates: boolean;
}
/** Binary operators whose result is a primitive when both operands are primitives. */
const PRIMITIVE_BINARY_OPS = new Set<SyntaxKind>([
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.SlashToken,
  SyntaxKind.PercentToken,
  SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.BarToken,
  SyntaxKind.CaretToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.GreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
]);

/**
 * Whether an initializer always evaluates to a primitive, given the names already known to
 * hold primitives. Literals, names in `primitive`, parentheses, unary `+ - ! ~` and the
 * binary operators in PRIMITIVE_BINARY_OPS over primitives. Those operators invoke no user
 * code on primitive operands, so the result is a primitive that no call can mutate.
 */
function isPrimitiveExpr(node: Node, primitive: ReadonlySet<string>): boolean {
  if (Node.isParenthesizedExpression(node)) return isPrimitiveExpr(node.getExpression(), primitive);
  if (
    Node.isNumericLiteral(node) ||
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node) ||
    Node.isBigIntLiteral(node) ||
    node.getKind() === SyntaxKind.TrueKeyword ||
    node.getKind() === SyntaxKind.FalseKeyword ||
    node.getKind() === SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (Node.isIdentifier(node)) return primitive.has(node.getText());
  if (Node.isPrefixUnaryExpression(node)) {
    const op = node.getOperatorToken();
    if (
      op !== SyntaxKind.PlusToken &&
      op !== SyntaxKind.MinusToken &&
      op !== SyntaxKind.ExclamationToken &&
      op !== SyntaxKind.TildeToken
    )
      return false;
    return isPrimitiveExpr(node.getOperand(), primitive);
  }
  if (Node.isBinaryExpression(node)) {
    const op = node.getOperatorToken().getKind();
    if (!PRIMITIVE_BINARY_OPS.has(op)) return false;
    return (
      isPrimitiveExpr(node.getLeft(), primitive) && isPrimitiveExpr(node.getRight(), primitive)
    );
  }
  return false;
}

const OPAQUE: MutationPolicy = { callsMutate: true, handoffMutates: true };
const INERT: MutationPolicy = { callsMutate: false, handoffMutates: false };

function policyForInit(init: Node | undefined): MutationPolicy {
  if (init === undefined) return OPAQUE;
  if (Node.isRegularExpressionLiteral(init)) {
    const text = init.getText();
    const flags = text.slice(text.lastIndexOf("/") + 1);
    return /[gy]/.test(flags) ? OPAQUE : INERT;
  }
  if (
    Node.isNumericLiteral(init) ||
    Node.isStringLiteral(init) ||
    Node.isNoSubstitutionTemplateLiteral(init) ||
    Node.isBigIntLiteral(init) ||
    init.getKind() === SyntaxKind.TrueKeyword ||
    init.getKind() === SyntaxKind.FalseKeyword ||
    init.getKind() === SyntaxKind.NullKeyword
  ) {
    return INERT;
  }
  return OPAQUE;
}

/** A place where a binding may be mutated: a direct write, a method call, or a hand-off. */
interface Site {
  readonly node: Node;
  readonly kind: "write" | "call" | "handoff";
}

/**
 * The module's identifiers by their text, each name's in source order: one walk of the module for
 * every binding's sites, not one per binding, which is quadratic in a bundle's size (#2128: a 1 MB
 * bundle spent 222 s and most of 4 GB here).
 */
function identifiersByName(sf: SourceFile): Map<string, Node[]> {
  const byName = new Map<string, Node[]>();
  for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const name = id.getText();
    const ids = byName.get(name);
    if (ids === undefined) byName.set(name, [id]);
    else ids.push(id);
  }
  return byName;
}

/** Every mutation site of a name in the module (`ids`: its identifiers), classified by kind. */
function mutationSites(ids: readonly Node[], policy: MutationPolicy): Site[] {
  const sites: Site[] = [];
  for (const id of ids) {
    const parent = id.getParent();
    if (parent === undefined) continue;
    if (Node.isVariableDeclaration(parent) && parent.getNameNode() === id) continue;
    if (
      Node.isBinaryExpression(parent) &&
      parent.getLeft() === id &&
      ASSIGN_OPS.has(parent.getOperatorToken().getKind())
    ) {
      sites.push({ node: id, kind: "write" });
      continue;
    }
    if (isUpdate(parent) && isOperandOf(parent, id)) {
      sites.push({ node: id, kind: "write" });
      continue;
    }
    if (Node.isVariableDeclaration(parent) && parent.getInitializer() === id) {
      if (policy.handoffMutates) sites.push({ node: id, kind: "handoff" });
      continue;
    }
    if (Node.isCallExpression(parent) && parent.getArguments().some((a) => a === id)) {
      if (policy.handoffMutates) sites.push({ node: id, kind: "handoff" });
      continue;
    }
    if (Node.isElementAccessExpression(parent) || Node.isPropertyAccessExpression(parent)) {
      if (parent.getExpression() !== id) continue;
      const grand = parent.getParent();
      if (grand === undefined) continue;
      if (
        Node.isBinaryExpression(grand) &&
        grand.getLeft() === parent &&
        ASSIGN_OPS.has(grand.getOperatorToken().getKind())
      ) {
        sites.push({ node: id, kind: "write" });
        continue;
      }
      if (isUpdate(grand) && isOperandOf(grand, parent)) {
        sites.push({ node: id, kind: "write" });
        continue;
      }
      if (Node.isCallExpression(grand) && grand.getExpression() === parent) {
        if (policy.callsMutate) sites.push({ node: id, kind: "call" });
        continue;
      }
      if (Node.isCallExpression(grand) && grand.getArguments().some((a) => a === parent)) {
        if (policy.handoffMutates) sites.push({ node: id, kind: "handoff" });
      }
    }
  }
  return sites;
}

function isUpdate(node: Node): boolean {
  if (Node.isPrefixUnaryExpression(node) || Node.isPostfixUnaryExpression(node)) {
    const op = node.getOperatorToken();
    return op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken;
  }
  return false;
}

function isOperandOf(node: Node, operand: Node): boolean {
  if (Node.isPrefixUnaryExpression(node) || Node.isPostfixUnaryExpression(node)) {
    return node.getOperand() === operand;
  }
  return false;
}

const FUNCTION_LIKE = (n: Node): boolean =>
  Node.isFunctionDeclaration(n) ||
  Node.isFunctionExpression(n) ||
  Node.isArrowFunction(n) ||
  Node.isMethodDeclaration(n) ||
  Node.isConstructorDeclaration(n) ||
  Node.isGetAccessorDeclaration(n) ||
  Node.isSetAccessorDeclaration(n) ||
  Node.isClassDeclaration(n) ||
  Node.isClassExpression(n);

const inFunction = (node: Node): boolean => node.getAncestors().some(FUNCTION_LIKE);

/** The top-level statement that contains a node. */
function topLevelStatementOf(node: Node, sf: SourceFile): Node | undefined {
  return node.getFirstAncestor((a) => a.getParent() === sf);
}

/** The external reads of a snippet, as the DUC lifter classifies them. undefined if it does not lift. */
function readsOf(text: string): { symbol: string; reason: DiamondReason }[] | undefined {
  try {
    const graph = liftAtom(text);
    return graph.nodes.flatMap((n) =>
      n.diamond !== undefined ? [{ symbol: n.diamond.symbol, reason: n.diamond.reason }] : [],
    );
  } catch {
    return undefined;
  }
}

/** A read is allowed when it is ambient, a foreign import, or a name in `ok`. */
function allowedRead(
  read: { symbol: string; reason: DiamondReason },
  ok: ReadonlySet<string>,
): boolean {
  if (read.reason === "platform-primitive" || read.reason === "unlinked-reference") return true;
  return ok.has(read.symbol);
}

/**
 * The classification of every top-level binding of a module, with the hash of its
 * declaration. Computed as a least fixpoint, from a sound base, so it only grows:
 *
 * 1. imports are pure;
 * 2. a variable that is never mutated, and whose initializer reads only allowed names, is pure;
 * 3. a variable whose every mutation is a top-level write, update, or method call, and
 *    whose every writing statement reads only allowed names (or other candidates), is pure
 *    (the initialization closure, DEC-DUC-MODULE-INIT-CLOSURE-001);
 * 4. a function that is never mutated, and whose reachable reads are all allowed, is pure.
 *    Reachability is computed over the whole function set. Memoized recursion is unsound
 *    inside cycles.
 *
 * Anything else is mutable. Destructured bindings are not recorded, so they are unexplained.
 */
export function moduleBindingsOf(moduleSource: string): Map<string, ModuleBindingInfo> {
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: false, noEmit: true },
  });
  const sf = project.createSourceFile("__module__.ts", moduleSource, { scriptKind: ScriptKind.TS });

  // Declarations.
  const imports = new Map<string, string>();
  for (const decl of sf.getImportDeclarations()) {
    if (decl.isTypeOnly()) continue;
    const declHash = sha(decl.getText());
    const locals: string[] = [];
    const defaultImport = decl.getDefaultImport();
    if (defaultImport !== undefined) locals.push(defaultImport.getText());
    const namespaceImport = decl.getNamespaceImport();
    if (namespaceImport !== undefined) locals.push(namespaceImport.getText());
    for (const named of decl.getNamedImports()) {
      if (named.isTypeOnly()) continue;
      locals.push((named.getAliasNode() ?? named.getNameNode()).getText());
    }
    for (const local of locals) imports.set(local, declHash);
  }

  // A CommonJS import (#1173): `require("x")`, or a member of it, binds an imported value, as an
  // import declaration does, whether the name is an identifier or a destructuring pattern.
  const isRequireOf = (init: Node | undefined): boolean => {
    let e = init;
    while (e !== undefined && Node.isPropertyAccessExpression(e)) e = e.getExpression();
    if (e === undefined || !Node.isCallExpression(e)) return false;
    const callee = e.getExpression();
    const [arg] = e.getArguments();
    return (
      Node.isIdentifier(callee) &&
      callee.getText() === "require" &&
      e.getArguments().length === 1 &&
      arg !== undefined &&
      Node.isStringLiteral(arg)
    );
  };
  const bindingNames = (n: Node): string[] => {
    if (Node.isIdentifier(n)) return [n.getText()];
    if (Node.isObjectBindingPattern(n) || Node.isArrayBindingPattern(n))
      return n
        .getElements()
        .flatMap((el) => (Node.isBindingElement(el) ? bindingNames(el.getNameNode()) : []));
    return [];
  };
  const vars = new Map<string, { declHash: string; init: Node | undefined; statement: Node }>();
  for (const stmt of sf.getVariableStatements()) {
    const declHash = sha(stmt.getText());
    for (const decl of stmt.getDeclarations()) {
      const nameNode = decl.getNameNode();
      const init = decl.getInitializer();
      if (isRequireOf(init)) {
        for (const name of bindingNames(nameNode)) imports.set(name, declHash);
        continue;
      }
      // A destructuring declaration binds each name in it, from the same initializer.
      for (const name of bindingNames(nameNode))
        vars.set(name, { declHash, init, statement: stmt });
    }
  }
  // A class declaration binds its name to the class, classified as a variable would be: a class
  // whose statics are written after it (`ZodError.create = ...`) is module state (#1173).
  for (const cls of sf.getClasses()) {
    const name = cls.getName();
    if (name === undefined || vars.has(name)) continue;
    vars.set(name, { declHash: sha(cls.getText()), init: cls, statement: cls });
  }

  const fns = new Map<
    string,
    { declHash: string; text: string; reads: ReturnType<typeof readsOf> }
  >();
  for (const fn of sf.getFunctions()) {
    const name = fn.getName();
    if (name === undefined) continue;
    const text = fn.getText();
    fns.set(name, { declHash: sha(text), text, reads: readsOf(text) });
  }

  // Names whose value is always a primitive (a literal, or arithmetic over primitives). A
  // call or hand-off cannot mutate a primitive, so these are inert. Writes are still
  // checked separately below. A single pass in source order: an initializer may only read
  // a name declared before it, since a later one is still in its temporal dead zone.
  const primitive = new Set<string>();
  for (const [name, v] of vars) {
    if (v.init !== undefined && isPrimitiveExpr(v.init, primitive)) primitive.add(name);
  }
  const idsOf = identifiersByName(sf);
  const varSites = new Map<string, Site[]>();
  for (const [name, v] of vars) {
    const policy = primitive.has(name) ? INERT : policyForInit(v.init);
    varSites.set(name, mutationSites(idsOf.get(name) ?? [], policy));
  }
  const fnSites = new Map<string, Site[]>();
  for (const name of fns.keys()) fnSites.set(name, mutationSites(idsOf.get(name) ?? [], INERT));

  const pure = new Set<string>(imports.keys());
  const initClosure = new Map<string, Node[]>(); // name -> the top-level statements that write it

  const initAllowed = (init: Node | undefined): boolean => {
    if (init === undefined) return false;
    const reads = readsOf(`(${init.getText()});`);
    return reads?.every((r) => allowedRead(r, pure)) === true;
  };

  let changed = true;
  while (changed) {
    changed = false;

    // (2) never-mutated variables with allowed initializers.
    for (const [name, v] of vars) {
      if (pure.has(name) || (varSites.get(name) ?? []).length > 0) continue;
      if (initAllowed(v.init)) {
        pure.add(name);
        changed = true;
      }
    }

    // (3) initialization closure over candidates.
    const candidates = new Set<string>();
    for (const [name, v] of vars) {
      if (pure.has(name)) continue;
      const sites = varSites.get(name) ?? [];
      if (sites.length === 0 || v.init === undefined || !initAllowed(v.init)) continue;
      const eligible = sites.every(
        (s) =>
          s.kind !== "handoff" &&
          !inFunction(s.node) &&
          topLevelStatementOf(s.node, sf) !== undefined,
      );
      if (eligible) candidates.add(name);
    }
    let refined = true;
    while (refined) {
      refined = false;
      for (const name of [...candidates]) {
        for (const site of varSites.get(name) ?? []) {
          const stmt = topLevelStatementOf(site.node, sf);
          const reads = stmt === undefined ? undefined : readsOf(stmt.getText());
          const ok = reads?.every((r) => allowedRead(r, pure) || candidates.has(r.symbol));
          if (!ok) {
            candidates.delete(name);
            refined = true;
            break;
          }
        }
      }
    }
    for (const name of candidates) {
      const writers = (varSites.get(name) ?? [])
        .map((s) => topLevelStatementOf(s.node, sf))
        .filter((n): n is Node => n !== undefined);
      initClosure.set(name, [...new Map(writers.map((n) => [n.getPos(), n])).values()]);
      pure.add(name);
      changed = true;
    }

    // (4) functions: reachability over the whole function set.
    for (const name of fns.keys()) {
      if (pure.has(name)) continue;
      if (functionIsPure(name, fns, fnSites, pure)) {
        pure.add(name);
        changed = true;
      }
    }
  }

  const bindings = new Map<string, ModuleBindingInfo>();
  for (const [name, declHash] of imports) bindings.set(name, { binding: "pure", declHash });
  for (const [name, v] of vars) {
    if (pure.has(name)) {
      const writers = initClosure.get(name);
      const hash =
        writers === undefined
          ? v.declHash
          : sha([v.statement.getText(), ...writers.map((w) => w.getText())].join("\n"));
      bindings.set(name, { binding: "pure", declHash: hash });
    } else {
      bindings.set(name, { binding: "mutable", declHash: v.declHash });
    }
  }
  for (const [name, f] of fns) {
    bindings.set(name, { binding: pure.has(name) ? "pure" : "mutable", declHash: f.declHash });
  }
  // A name the module writes on the global object is the module's state too (#1368): the
  // portable runtime of a bundle writes `G.i32 = ..` for each name it then reads bare, through
  // `var G = typeof window < "u" && window || typeof global < "u" && global || self`. Read where
  // it is, a name only some write sets is mutable, as a module variable a write sets is.
  for (const [name, declHash] of globalWrites(sf, bindings)) {
    if (!bindings.has(name)) bindings.set(name, { binding: "mutable", declHash, reassigned: true });
  }
  // A name the module assigns anywhere is reassigned. A nested scope's own binding of the same name
  // counts too: ordering a read that needs no order is only less canonical, never wrong.
  for (const name of reassignedNames(sf)) {
    const b = bindings.get(name);
    if (b !== undefined && b.reassigned !== true) bindings.set(name, { ...b, reassigned: true });
  }
  return bindings;
}

/** The names a module assigns, updates, or has a loop assign, anywhere in it. */
function reassignedNames(sf: SourceFile): Set<string> {
  const names = new Set<string>();
  const target = (t: Node): void => {
    if (Node.isIdentifier(t)) names.add(t.getText());
    else if (Node.isParenthesizedExpression(t)) target(t.getExpression());
    else if (Node.isArrayLiteralExpression(t))
      for (const el of t.getElements()) target(Node.isSpreadElement(el) ? el.getExpression() : el);
    else if (Node.isObjectLiteralExpression(t))
      for (const p of t.getProperties()) {
        if (Node.isShorthandPropertyAssignment(p)) names.add(p.getName());
        else if (Node.isPropertyAssignment(p)) target(p.getInitializerOrThrow());
        else if (Node.isSpreadAssignment(p)) target(p.getExpression());
      }
    else if (
      Node.isBinaryExpression(t) &&
      t.getOperatorToken().getKind() === SyntaxKind.EqualsToken
    )
      target(t.getLeft());
  };
  for (const n of sf.getDescendants()) {
    if (Node.isBinaryExpression(n) && ASSIGN_OPS.has(n.getOperatorToken().getKind()))
      target(n.getLeft());
    else if (
      (Node.isPrefixUnaryExpression(n) || Node.isPostfixUnaryExpression(n)) &&
      (n.getOperatorToken() === SyntaxKind.PlusPlusToken ||
        n.getOperatorToken() === SyntaxKind.MinusMinusToken)
    )
      target(n.getOperand());
    else if (Node.isForOfStatement(n) || Node.isForInStatement(n)) {
      const init = n.getInitializer();
      if (!Node.isVariableDeclarationList(init)) target(init);
    }
  }
  return names;
}

/**
 * The module's bindings something reassigns (#1375): a read of one in an atom is ordered with the
 * atom's calls and writes, so the lifter is told them.
 */
export function mutableOuterOf(
  bindings: ReadonlyMap<string, ModuleBindingInfo> | undefined,
): string[] {
  return bindings === undefined
    ? []
    : [...bindings].filter(([, b]) => b.reassigned === true).map(([name]) => name);
}

/**
 * The module's bindings, with each import whose exporting module reassigns the binding marked
 * `reassigned` (#1375): an import is a live binding, so a read of it is ordered with the calls
 * around it, as a read of the module's own reassigned binding is. Only relative imports of a module
 * the file system has are resolved; a binding re-exported from elsewhere is left as it is.
 */
export function withImportedReassigned(
  bindings: Map<string, ModuleBindingInfo>,
  moduleSource: string,
  filePath: string | undefined,
  read: (file: string) => string | undefined = readIfThere,
): Map<string, ModuleBindingInfo> {
  if (filePath === undefined || !/\bimport\b/.test(moduleSource)) return bindings;
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: false, noEmit: true },
  });
  const sf = project.createSourceFile("__module__.ts", moduleSource, { scriptKind: ScriptKind.TS });
  const marked = new Map(bindings);
  for (const decl of sf.getImportDeclarations()) {
    if (decl.isTypeOnly()) continue;
    const specifier = decl.getModuleSpecifierValue();
    if (!specifier.startsWith(".")) continue;
    const exporter = resolveRelative(filePath, specifier, read);
    if (exporter === undefined) continue;
    const reassigned = exportedReassigned(exporter);
    for (const named of decl.getNamedImports()) {
      if (named.isTypeOnly() || !reassigned.has(named.getName())) continue;
      const local = (named.getAliasNode() ?? named.getNameNode()).getText();
      const b = marked.get(local);
      if (b !== undefined) marked.set(local, { ...b, reassigned: true });
    }
  }
  return marked;
}

function readIfThere(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** The source of the module a relative specifier names, trying TypeScript's own mappings. */
function resolveRelative(
  from: string,
  specifier: string,
  read: (file: string) => string | undefined,
): string | undefined {
  const base = resolve(dirname(from), specifier);
  const tries = [
    base,
    base.replace(/\.js$/, ".ts"),
    base.replace(/\.js$/, ".tsx"),
    base.replace(/\.mjs$/, ".mts"),
    `${base}.ts`,
    `${base}.js`,
    `${base}/index.ts`,
    `${base}/index.js`,
  ];
  for (const file of tries) {
    const text = read(file);
    if (text !== undefined) return text;
  }
  return undefined;
}

/** The names a module exports whose binding it reassigns: `export let x`, `export { x as y }`. */
function exportedReassigned(source: string): Set<string> {
  const bindings = moduleBindingsOf(source);
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: false, noEmit: true },
  });
  const sf = project.createSourceFile("__exporter__.ts", source, { scriptKind: ScriptKind.TS });
  const out = new Set<string>();
  const reassigned = (local: string): boolean => bindings.get(local)?.reassigned === true;
  for (const stmt of sf.getVariableStatements()) {
    if (!stmt.isExported()) continue;
    for (const decl of stmt.getDeclarations()) {
      const name = decl.getNameNode();
      if (Node.isIdentifier(name) && reassigned(name.getText())) out.add(name.getText());
    }
  }
  for (const decl of sf.getExportDeclarations()) {
    if (decl.getModuleSpecifier() !== undefined || decl.isTypeOnly()) continue;
    for (const spec of decl.getNamedExports()) {
      const local = spec.getNameNode().getText();
      if (reassigned(local)) out.add(spec.getAliasNode()?.getText() ?? local);
    }
  }
  return out;
}

/** The names of the global object. */
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window", "self"]);

/**
 * The names a module writes on the global object (`globalThis.x = ..`, or through a module
 * variable whose value is only ever the global object), each with the hash of its first write.
 * A global object's name the module binds itself is not the global object.
 */
function globalWrites(
  sf: SourceFile,
  bindings: ReadonlyMap<string, ModuleBindingInfo>,
): Map<string, string> {
  const named = (n: Node): boolean =>
    Node.isIdentifier(n) && GLOBAL_OBJECTS.has(n.getText()) && !bindings.has(n.getText());
  // An expression whose value is a global object, whichever way its tests go: the global names,
  // joined by && || ?: , with typeof tests of them in the conditions.
  const globalNames: Node[] = [];
  const isGlobalObject = (e: Node | undefined): boolean => {
    if (e === undefined) return false;
    if (Node.isParenthesizedExpression(e)) return isGlobalObject(e.getExpression());
    if (named(e)) {
      globalNames.push(e);
      return true;
    }
    if (Node.isConditionalExpression(e))
      return (
        isTest(e.getCondition()) &&
        isGlobalObject(e.getWhenTrue()) &&
        isGlobalObject(e.getWhenFalse())
      );
    if (Node.isBinaryExpression(e)) {
      const op = e.getOperatorToken().getKind();
      if (op === SyntaxKind.BarBarToken)
        return (isTest(e.getLeft()) || isGlobalObject(e.getLeft())) && isGlobalObject(e.getRight());
      if (op === SyntaxKind.AmpersandAmpersandToken)
        return isTest(e.getLeft()) && isGlobalObject(e.getRight());
    }
    return false;
  };
  // `typeof window < "u"`, `typeof global !== "undefined"`: a test with no effect.
  const isTest = (e: Node): boolean => {
    if (Node.isParenthesizedExpression(e)) return isTest(e.getExpression());
    if (!Node.isBinaryExpression(e)) return false;
    const [l, r] = [e.getLeft(), e.getRight()];
    const of = (t: Node, other: Node): boolean =>
      Node.isTypeOfExpression(t) && named(t.getExpression()) && Node.isStringLiteral(other);
    if (!(of(l, r) || of(r, l))) return false;
    globalNames.push(Node.isTypeOfExpression(l) ? l.getExpression() : (r as Node));
    return true;
  };

  const aliases = new Map<string, Node>();
  for (const stmt of sf.getVariableStatements())
    for (const decl of stmt.getDeclarations()) {
      const nameNode = decl.getNameNode();
      if (Node.isIdentifier(nameNode) && isGlobalObject(decl.getInitializer()))
        aliases.set(nameNode.getText(), decl);
    }
  const candidates: { bin: Node; object: Node; name: string }[] = [];
  for (const bin of sf.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    if (bin.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) continue;
    const left = bin.getLeft();
    if (!Node.isPropertyAccessExpression(left)) continue;
    const object = left.getExpression();
    if (named(object) || (Node.isIdentifier(object) && aliases.has(object.getText())))
      candidates.push({ bin, object, name: left.getName() });
  }
  if (candidates.length === 0) return new Map();

  // Each name is the one it looks like only where no scope of the module binds it again: minified
  // code names a parameter `Z` as readily as its global alias. The checker tells, once there is a
  // write to ask about.
  const declaredHere = (id: Node): boolean =>
    id
      .getSymbol()
      ?.getDeclarations()
      .some((d) => d.getSourceFile() === sf) ?? false;
  const isAlias = (id: Node): boolean => {
    const decl = aliases.get(id.getText());
    return (
      decl !== undefined &&
      (id.getSymbol()?.getDeclarations() ?? []).every((d) => d.compilerNode === decl.compilerNode)
    );
  };
  if (globalNames.some(declaredHere)) return new Map();
  // An alias is the global object only while nothing rebinds it.
  for (const bin of sf.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    const left = bin.getLeft();
    if (
      ASSIGN_OPS.has(bin.getOperatorToken().getKind()) &&
      Node.isIdentifier(left) &&
      aliases.has(left.getText()) &&
      isAlias(left)
    )
      aliases.delete(left.getText());
  }
  const writes = new Map<string, string>();
  for (const { bin, object, name } of candidates) {
    const global = named(object) ? !declaredHere(object) : isAlias(object);
    if (global && !writes.has(name)) writes.set(name, sha(bin.getText()));
  }
  return writes;
}

/**
 * Whether a function is pure: it is never mutated, and every read reachable from it is
 * an allowed name, a pure name, or another function in the reachable set. Cycles with no
 * impure read are pure.
 */
function functionIsPure(
  start: string,
  fns: ReadonlyMap<string, { reads: ReturnType<typeof readsOf> }>,
  fnSites: ReadonlyMap<string, Site[]>,
  pure: ReadonlySet<string>,
): boolean {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const name = queue.pop() as string;
    const info = fns.get(name);
    if (info === undefined || info.reads === undefined || info.reads === null) return false;
    if ((fnSites.get(name) ?? []).length > 0) return false;
    const reads = info.reads;
    for (const read of reads) {
      if (read.reason === "platform-primitive" || read.reason === "unlinked-reference") continue;
      if (pure.has(read.symbol)) continue;
      if (fns.has(read.symbol)) {
        if (!seen.has(read.symbol)) {
          seen.add(read.symbol);
          queue.push(read.symbol);
        }
        continue;
      }
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Enclosing-scope bindings (#1297)
// ---------------------------------------------------------------------------

/** The names a binding name declares: an identifier, or each name a destructuring pattern binds. */
function boundNames(name: Node): string[] {
  if (Node.isIdentifier(name)) return [name.getText()];
  return name.getDescendantsOfKind(SyntaxKind.BindingElement).flatMap((el) => {
    const n = el.getNameNode();
    return Node.isIdentifier(n) ? [n.getText()] : [];
  });
}

/** The names declared directly in a statement list: its variables, functions and classes. */
function declaredIn(statements: readonly Node[]): string[] {
  const names: string[] = [];
  for (const st of statements) {
    if (Node.isVariableStatement(st))
      for (const d of st.getDeclarations()) names.push(...boundNames(d.getNameNode()));
    else if (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) {
      const n = st.getName();
      if (n !== undefined) names.push(n);
    }
  }
  return names;
}

let lastEnclosing: { source: string; file: SourceFile } | undefined;

/**
 * The names bound in the scopes that enclose a fragment of a module, below the module's top level
 * (#1297): the parameters of each enclosing function, a named function expression's own name, the
 * declarations of each enclosing block, a for loop's variables, a catch clause's. A fragment sliced
 * out of a function body reads these as free names; each is declared in the same file, as a module
 * binding is. Empty for a fragment at the module's top level.
 */
export function enclosingBindingsOf(
  moduleSource: string,
  range: { readonly start: number; readonly end: number },
): Set<string> {
  if (lastEnclosing?.source !== moduleSource) {
    const project = new Project({
      useInMemoryFileSystem: true,
      skipAddingFilesFromTsConfig: true,
      compilerOptions: { allowJs: false, noEmit: true },
    });
    lastEnclosing = {
      source: moduleSource,
      file: project.createSourceFile("__enclosing__.ts", moduleSource, {
        scriptKind: ScriptKind.TS,
      }),
    };
  }
  const names = new Set<string>();
  const at = lastEnclosing.file.getDescendantAtPos(range.start);
  if (at === undefined) return names;
  for (const node of [at, ...at.getAncestors()]) {
    if (Node.isSourceFile(node)) break;
    // Only a scope that holds the whole fragment encloses it.
    if (node.getStart() > range.start || node.getEnd() < range.end) continue;
    if (
      Node.isFunctionDeclaration(node) ||
      Node.isFunctionExpression(node) ||
      Node.isArrowFunction(node) ||
      Node.isMethodDeclaration(node) ||
      Node.isConstructorDeclaration(node) ||
      Node.isGetAccessorDeclaration(node) ||
      Node.isSetAccessorDeclaration(node)
    ) {
      // A function encloses the fragment only when the fragment is inside its body.
      const body = node.getBody();
      if (body === undefined || body.getStart() > range.start || body.getEnd() < range.end)
        continue;
      for (const p of node.getParameters())
        for (const n of boundNames(p.getNameNode())) names.add(n);
      if (Node.isFunctionExpression(node)) {
        const own = node.getName();
        if (own !== undefined) names.add(own);
      }
    } else if (Node.isBlock(node) || Node.isCaseClause(node) || Node.isDefaultClause(node))
      for (const n of declaredIn(node.getStatements())) names.add(n);
    else if (
      Node.isForStatement(node) ||
      Node.isForOfStatement(node) ||
      Node.isForInStatement(node)
    ) {
      const init = node.getInitializer();
      if (init !== undefined && Node.isVariableDeclarationList(init))
        for (const d of init.getDeclarations())
          for (const n of boundNames(d.getNameNode())) names.add(n);
    } else if (Node.isCatchClause(node)) {
      const v = node.getVariableDeclaration();
      if (v !== undefined) for (const n of boundNames(v.getNameNode())) names.add(n);
    }
  }
  return names;
}
