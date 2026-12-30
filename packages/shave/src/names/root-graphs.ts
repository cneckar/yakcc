// SPDX-License-Identifier: Apache-2.0
/**
 * A root's own graph (#1657): a named definition lifted whole, under a contract of its own, with its
 * calls to the package's other named definitions linked to their contracts.
 *
 * @decision DEC-SHAVE-ROOT-GRAPHS-001
 * @title A root is stored as one implementation: its whole definition's graph, linked to its closure
 * @status accepted (#1657)
 * @rationale
 *   Shave decomposes a large definition (csv-parse's `parse`, `Parser`, `transform`) into many
 *   atoms, so no stored graph is the definition itself, and the catalog has nothing to hand a
 *   reader who picked it. A root therefore gets one more implementation: the definition lifted
 *   whole. Its contract is derived as an atom's is, offline: the static intent extraction over the
 *   definition's text (its JSDoc and signature) and `specFromIntent`. A free name the definition
 *   calls that is another named definition of the package (its `callees`) is linked to that
 *   definition's contract (#1279), so the root's graph and the roots it calls form its closure by
 *   links, and emitting it is following them. A definition the lifter refuses keeps the graph root
 *   of the atom covering it, if any. The atoms stay as they are: a root is an addition, not a
 *   replacement, and changes no atom's or block's identity.
 *
 * @decision DEC-SHAVE-MODULE-ATOMS-001
 * @title Each module is stored whole, as an atom of its statements with its module record; a root's
 * module-level names link to its own module's atom
 * @status accepted (#1651)
 * @rationale
 *   A root reads names its module binds at top level: constants (`MAX_LENGTH`), values a `require`
 *   binds (`const { safeRe: re, t } = require('./internal/re')`), objects its statements fill in
 *   order (`t`, after re.js has run its `createToken(..)` calls). The value of such a name is the
 *   module's statements run in order, so each module of the package is also stored whole: its
 *   source lifted as one atom of statements, which declares its bindings (DEC-DUC-MODULE-STATEMENTS,
 *   #1290), under a contract derived as a root's is; and a module record (`duc_modules`) holding that
 *   statement and `requires`, each relative `require` specifier resolved to the package's module it
 *   names. A root's free name its module declares, that is not one of the roots it calls, is linked
 *   to its own module's atom: the name a root reads is the name its module binds, so an import's
 *   renaming (`safeRe: re`) needs nothing. A `require` the module makes is resolved through the
 *   record, outside identity. Another package's module (`require("ms")`) is resolved as Node resolves
 *   it from the requiring file and named as a shave of that package names it (#1832), so it links
 *   once that package is shaved into the same registry and is a hole until then. A dynamic specifier,
 *   a built-in, or one that does not resolve is left out of `requires`, and so stays a hole.
 *
 *   An ESM module's record lists its imports in the order it declares them (`{local, module,
 *   name}`), its `exports` (name to local binding, or a re-export) and its `exportStar` modules
 *   (#1882). A file's atoms link an imported name to their own module's atom, as a name a `require`
 *   binds; the record says which module's binding it reads. An import of a binding its module
 *   reassigns (a live binding, which a copy would get wrong) is left out, and so stays a hole.
 *
 *   The file's atoms, which `yakcc shave <dir>` stores first, link those names the same way (the
 *   `moduleLinks` option, #1657). A function's atom can share its root's contract, so a closure
 *   through a link to that contract may choose either. Linked to the atom of one statement
 *   (`const Range = require('../classes/range')`), which has no module record, its `require`
 *   never resolved: semver's `simplify` failed `yakcc emit` through `satisfies`. The names of the file's
 *   own definitions stay linked to their atoms, as a root's callees are.
 *
 *   Split (#1958, `{ split: true }`, `YAKCC_SPLIT_MODULES=1`): a module without ESM imports is
 *   stored as its top-level statements, each an atom of its own listed in order in the record, with
 *   `declares`, `reads` (module-level names it may read, read wide) and `effect` (`none` only for a
 *   function declaration, a pure class, declarations of pure values or of `require("…")`, whose
 *   modules it lists in `runs`, and writes to the module's own literal objects or its exports, which
 *   it lists in `writes`). Babel's export trailer is such a write (#2022):
 *   `Object.defineProperty(exports, "__esModule", { value: true })`, and `module.exports =
 *   exports.default` while the exports can have no accessor. In an ES module, reading,
 *   constructing or calling what an import gives is no effect where the package's sources show it
 *   (DEC-SHAVE-ES-PURITY-001, es-purity.ts). A declaration list is one statement per declarator. Each statement's reads
 *   link to the statements that declare them, as a root's do, so a function statement is its
 *   root's graph. A root's module-level name links to the statement declaring it. A module splits
 *   whole or not at all. Off by default until emit, which keeps only the statements a closure
 *   reaches and every one with an effect, reads such records.
 *
 *   LOAD-TIME PURITY (#2128, stated on the issue before it was built; what the held-out census of
 *   20 packages B10 does not use kept, bench/load-purity-census). A CommonJS statement run at load
 *   has no effect, from the package's own sources, when it is:
 *   (1) a call of Babel's `_interopRequireDefault` (known by its graph in duc's helper table, or a
 *   module function that only returns what it makes of its parameters) on `require` of a package
 *   module whose exports can have no accessor: it runs that module, kept in `runs`, and the name it
 *   binds is read as data;
 *   (2) a built-in on literals: `new Set([…])`, or `Object.keys(o)` of an own literal or a clean
 *   module's data property;
 *   (3) `var o = exports.o = <pure>`: a write to the exports.
 *   The census removed the rules that fired in fewer than 2 of its 20 packages: the wildcard
 *   helper (back, decided by soundness, where its `_typeof` is Babel's: DEC-SHAVE-INTEROP-WILDCARD-001), a loop filling the module's own tables, string `concat` and `+`, `[].concat`, a
 *   RegExp's `.source`, `new RegExp`, reads of ECMAScript globals, and rule E (a function on
 *   literals run once at shave, a table-filling IIFE). Those stay effects.
 *   A module is clean (its exports can have no accessor) only when its exports are what it
 *   makes: its own `exports` object, or a literal or function it declares put in their place
 *   (`module.exports = v`, `module.exports = exports.k` with each `exports.k = v` so), never another
 *   module's (`module.exports = require(…)`), `new K()` or a call's result; `exports` is never
 *   handed to other code; and its source names no reflection (`defineProperties`, `Object[…]`,
 *   `Object.create`, `Reflect`, `getOwnPropertyDescriptor`, `__proto__`, …) outside an interop
 *   helper (the steward's condition on #2250).
 *   What a statement reads as data must be bound by a statement before it (a read before the `var`
 *   runs is of undefined, and throws). A directive stays as it is but does not make the exports
 *   unclean. The record names the binding the exports are (`exportsAlias`, Babel's `exports.default
 *   = o; module.exports = exports.default`), so emit slices that object to the keys read. Stays an
 *   effect: an environment read (semver's debug.js), any other call or IIFE.
 *
 *   A JSON file a module requires (`require('../package.json')`, semver's bin) is a module too:
 *   CommonJS gives `module.exports = JSON.parse(<the file's text>)` for it, and that is the source
 *   stored, so its record, emit and a receiver read it as any module (#1812 follow-up). The text is
 *   parsed, not written as an object literal, whose `__proto__` key means something else. Only a
 *   file inside the package (`root`) is read, and one that is not valid JSON is left out.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { type SpecYakOverload, canonicalAstHash, canonicalize, specHash } from "@yakcc/contracts";
import {
  declaredNamesOf,
  knownHelper,
  knownHelperSource,
  liftAtom,
  recordRoot,
  requireSpecifiers,
  resolvePackageImport,
  typeScriptHelperOf,
  unpackGraph,
} from "@yakcc/duc";
import type { DucImplementationRow } from "@yakcc/registry";
import {
  type ImportClause,
  type NewExpression,
  Node,
  type NumericLiteral,
  Project,
  ScriptKind,
  SyntaxKind,
  type VariableStatement,
  ts,
} from "ts-morph";
import { STATIC_MODEL_TAG, STATIC_PROMPT_VERSION } from "../intent/constants.js";
import { staticExtract } from "../intent/static-extract.js";
import { validateIntentCard } from "../intent/validate-intent-card.js";
import { ducImplementationOf, sourceNamesOfSource } from "../persist/atom-persist.js";
import { specFromIntent } from "../persist/spec-from-intent.js";
import { type DeclaredSignature, typedRootSource } from "./declared-types.js";
import { type PureNames, esPurity } from "./es-purity.js";
import { freshStoreLoops } from "./fresh-stores.js";
import { type ElisionBasis, type ImportElision, importElision } from "./import-elision.js";
import { type RootName, helperFunctionOf } from "./root-names.js";
import { type SloppyContext, runsStrict, sloppyContextOf, sloppyReason } from "./sloppy.js";
import { UNKNOWN, frozenNames, staticValue } from "./static-data.js";
import { iifeModule, umdFactoryModule } from "./umd.js";

/** A named definition, and its source text. */
export interface NamedSource {
  readonly name: RootName;
  readonly source: string;
}

/** A root's implementation, by the definition it is for (`file#name`). */
export interface RootImplementation {
  readonly id: string;
  readonly row: DucImplementationRow;
}

/**
 * The load-time purity rules that the held-out census kept (#2128, bench/load-purity-census): each
 * fired in at least 2 of 20 packages B10 does not use. `YAKCC_PURITY_OFF` (comma-separated) turns
 * one off by name, to count the statements it alone discharges. All are on unless named there. The
 * ten that fired in fewer than 2 (the wildcard helper, the table loop, string `concat` and `+`,
 * `[].concat`, a RegExp's `.source`, `new RegExp`, ECMAScript global reads, and rule E's call on
 * literals and table-filling IIFE) were removed (#2128). `intrinsic-read` is decided by soundness, not
 * by that census (DEC-SHAVE-INTRINSIC-READ-001), and so are `literal-arithmetic` and `conditional`
 * (DEC-SHAVE-LITERAL-OPERATORS-001), `typescript-helpers` (DEC-SHAVE-TYPESCRIPT-HELPERS-001), and
 * `interop-wildcard`, the wildcard helper back by soundness where its `_typeof` is Babel's
 * (DEC-SHAVE-INTEROP-WILDCARD-001), and `static-data`, a value the shave computes from literals and
 * data no code changes in place (DEC-SHAVE-STATIC-DATA-001), and `typed-arrays`, a typed array or
 * DataView made at load of literals or of such an array's buffer (DEC-SHAVE-TYPED-ARRAYS-001), and
 * `fresh-stores`, a counted loop that only stores into fresh literal objects, split into one loop per
 * object so a slice keeps each with its object (DEC-SHAVE-FRESH-STORES-001).
 */
export const PURITY_RULES = [
  "interop-default",
  "new-set",
  "object-keys",
  "exports-chain",
  "intrinsic-read",
  "literal-arithmetic",
  "conditional",
  "typescript-helpers",
  "interop-wildcard",
  "static-data",
  "typed-arrays",
  "intrinsic-paths",
  "export-default",
  "new-regexp",
  "fresh-iife",
  "exports-object",
  "fresh-stores",
] as const;
let offText: string | undefined;
let offSet = new Set<string>();
/** Whether a purity rule is on (not named in `YAKCC_PURITY_OFF`). */
function ruleOn(rule: (typeof PURITY_RULES)[number]): boolean {
  const text = process.env.YAKCC_PURITY_OFF ?? "";
  if (text !== offText) {
    offText = text;
    offSet = new Set(text.split(",").filter((r) => r !== ""));
  }
  return !offSet.has(rule);
}

function contractOf(source: string) {
  const card = validateIntentCard(
    staticExtract(source, {
      sourceHash: canonicalAstHash(source),
      modelVersion: STATIC_MODEL_TAG,
      promptVersion: STATIC_PROMPT_VERSION,
      extractedAt: "1970-01-01T00:00:00.000Z",
    }),
  );
  return specFromIntent(card, canonicalAstHash(source), source);
}

/** A module of the package: its file (relative to the package), its path, and its source. */
export interface ModuleSource {
  readonly file: string;
  readonly path: string;
  readonly source: string;
}

/** A module stored whole (DEC-SHAVE-MODULE-ATOMS-001): its atom, what it declares, its record. */
export interface ModuleImplementation {
  readonly file: string;
  /** The module's atom: all its statements, as one. */
  readonly row: DucImplementationRow;
  readonly declares: readonly string[];
  readonly record: { readonly moduleRoot: string; readonly record: string };
  /**
   * Split (#1958): each top-level statement's own atom, in the module's order, which are stored and
   * listed in the record in place of `row`; and the statement that declares each name, by its
   * contract. Absent: the module is stored whole.
   */
  readonly parts?: readonly DucImplementationRow[];
  readonly declaredBy?: ReadonlyMap<string, string>;
  /**
   * Its bindings, where it runs sloppy (no ES module, no `"use strict"` prologue): an atom of it that
   * does something whose meaning differs by mode is marked, and the emit, which is strict, refuses
   * it (#2348). Absent: it runs strict.
   */
  readonly sloppy?: SloppyContext;
}

/**
 * The contract a module's name links to: the statement declaring it, or the module's atom when the
 * module is stored whole. A name a module stored as its statements declares by none of them (one it
 * imports) links to nothing: its atom is not stored, so a link to it would name a contract nothing
 * implements, which a receiver refuses (#2306). The name stays a reference to its module, which its
 * record provides, as in the statement's own graph; the emit reads it through that record (#1882).
 */
export function moduleLinkOf(
  m: Pick<ModuleImplementation, "row" | "declaredBy">,
  name: string,
): string | undefined {
  return m.declaredBy !== undefined ? m.declaredBy.get(name) : m.row.specHash;
}

/** A declared signature's overloads as a contract records them (#2348). */
function overloadsOfSignature(sig: DeclaredSignature): SpecYakOverload[] {
  return (sig.overloads ?? []).map((o) => ({
    inputs: o.params.map((p) => ({
      type: p.type as string,
      ...(p.optional ? { optional: true as const } : {}),
      ...(p.rest ? { rest: true as const } : {}),
    })),
    output: o.returns as string,
  }));
}

/** One top-level statement of a split module (#1958), as the record lists it. */
interface SplitStatement {
  readonly row: DucImplementationRow;
  /** Its source text, as it was lifted. */
  readonly text: string;
  readonly kind: "function" | "statement";
  readonly declares: readonly string[];
  readonly reads: readonly string[];
  readonly effect: "none" | "some";
  /** The modules it runs by `require`, by specifier: its effects are theirs. */
  readonly runs: readonly string[];
  /** Module-level objects whose properties it sets, its only effect: kept when they are. */
  readonly writes: readonly string[];
  /**
   * Every name it binds has the value it computes at shave (static-data, DEC-SHAVE-STATIC-DATA-001):
   * running it makes that value from data nothing changes and throws nothing, so it may run as the
   * file loads, rather than where a function first reads it.
   */
  readonly inert?: true;
}

/**
 * A module's top-level statements, each its own atom (#1958): undefined when any of them does not
 * lift or has no contract, so a module is split whole or not at all (refuse, do not guess). Import
 * and export-from declarations are the record's `imports` / `exports` / `requests`, not statements;
 * type-only declarations run nothing.
 */
function splitStatements(
  source: string,
  /**
   * An ES module (#2128): its imports are the record's, `export default <a name it declares>` is
   * too, and a module of one statement is split as well, so that emit keeps it only when read.
   */
  esm = false,
  /** What its imports are shown to do (DEC-SHAVE-ES-PURITY-001): for its statements' effects. */
  pure?: PureNames,
  /** Whether a `require` specifier names a module of the package whose exports have no accessor. */
  cleanRequire?: (spec: string) => boolean,
  /**
   * A name's signature as the package declares it (DEC-SHAVE-DECLARED-TYPES-001): the statement
   * that defines a declared root is lifted with those types, as the root is.
   */
  declaredOf?: (name: string) => DeclaredSignature | undefined,
): SplitStatement[] | undefined {
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("m.ts", source, {
    scriptKind: ScriptKind.TS,
  });
  const texts: string[] = [];
  // `fresh-stores` (DEC-SHAVE-FRESH-STORES-001): a loop filling fresh literal objects, one loop per
  // object, each writing only its object; the text of each, to the object it writes.
  const freshLoops = ruleOn("fresh-stores") ? freshStoreLoops(sf) : new Map();
  const freshWrites = new Map<string, string>();
  for (const st of sf.getStatements()) {
    if (Node.isImportDeclaration(st) || Node.isEmptyStatement(st)) continue;
    if (Node.isExportDeclaration(st)) {
      // `export { a, b as c }` of its own names: the record's `exports`; it runs nothing.
      if (st.getModuleSpecifier() !== undefined || st.getNamedExports().length > 0) continue;
    }
    if (Node.isInterfaceDeclaration(st) || Node.isTypeAliasDeclaration(st)) continue;
    if (Node.isModuleDeclaration(st) || Node.isEnumDeclaration(st)) return undefined;
    if (Node.isExportAssignment(st)) {
      // `export default name`: the record's `exports.default`, the binding `name`; it runs nothing.
      if (esm && !st.isExportEquals() && Node.isIdentifier(st.getExpression())) continue;
      // `export default <expression>`: a statement that binds the value to `default`, as the
      // record's `exports.default` says (#2348: uuid's `export default /^…$/i`).
      if (esm && !st.isExportEquals()) {
        texts.push(st.getText());
        continue;
      }
      return undefined;
    }
    // `var a = …, b = …`: one statement per declarator, which runs the same (in order, each binding
    // as it did), so a slice can keep one without the others.
    if (Node.isVariableStatement(st) && st.getDeclarations().length > 1) {
      if (st.hasModifier(SyntaxKind.DeclareKeyword)) return undefined;
      const prefix = `${st.hasExportKeyword() ? "export " : ""}${st.getDeclarationKind()} `;
      for (const d of st.getDeclarations()) texts.push(`${prefix}${d.getText()};`);
      continue;
    }
    const fresh = freshLoops.get(st);
    if (fresh !== undefined) {
      for (const l of fresh.loops) {
        texts.push(l.text);
        freshWrites.set(l.text, l.writes);
      }
      continue;
    }
    texts.push(st.getText());
  }
  // Each part parsed on its own: what it declares, reads and does is its own text's.
  const parseOne = (text: string): Node | undefined => {
    const [node, ...rest] = new Project({ useInMemoryFileSystem: true })
      .createSourceFile("part.ts", text, { scriptKind: ScriptKind.TS })
      .getStatements();
    return node === undefined || rest.length > 0 ? undefined : node;
  };
  const parts: { node: Node; text: string; overloads?: SpecYakOverload[] }[] = [];
  for (const text of texts) {
    const node = parseOne(text);
    if (node === undefined) return undefined;
    parts.push({ node, text });
  }
  // The statement that binds a root its package declares to a function (`const toHex = (num) =>
  // …`, `exports.parse = function (…) {…}` under `toHex(num: number): string`) is lifted with the
  // declared types, as the root's own source is (DEC-SHAVE-DECLARED-TYPES-001): an emit that reads
  // the root from its module (#2128) writes that statement, and wrote `(num: any)` for 17 of the
  // pack's roots (#1667). A function declaration is not: typed, it is its root's graph, which the
  // emit then writes as the module's statement, without the contract's signature; untyped, the
  // root is written as itself, with it. Where the typed text does not lift, the statement keeps its
  // untyped text, as a root does.
  const exportsKey = (n: Node): string | undefined => {
    if (!Node.isExpressionStatement(n)) return undefined;
    const e = n.getExpression();
    if (!Node.isBinaryExpression(e) || e.getOperatorToken().getKind() !== SyntaxKind.EqualsToken)
      return undefined;
    const left = e.getLeft();
    let right: Node = e.getRight();
    while (Node.isParenthesizedExpression(right)) right = right.getExpression();
    if (!Node.isArrowFunction(right) && !Node.isFunctionExpression(right)) return undefined;
    const m = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/.exec(left.getText());
    return m?.[1];
  };
  if (declaredOf !== undefined)
    for (const p of parts) {
      const decls = Node.isVariableStatement(p.node) ? p.node.getDeclarations() : [];
      const name =
        decls.length === 1 && Node.isIdentifier(decls[0]?.getNameNode())
          ? decls[0]?.getName()
          : exportsKey(p.node);
      const sig = name !== undefined ? declaredOf(name) : undefined;
      const typed =
        sig !== undefined && name !== undefined ? typedRootSource(p.text, name, sig) : undefined;
      if (typed === undefined || sig === undefined) continue;
      try {
        liftAtom(typed);
        contractOf(typed);
      } catch {
        continue;
      }
      const node = parseOne(typed);
      if (node === undefined) continue;
      p.node = node;
      p.text = typed;
      if (sig.overloads !== undefined) p.overloads = overloadsOfSignature(sig);
    }
  // A `var` a statement declares in a block or a loop's header (babel-traverse's `for (var _iterator
  // = …, _isArray = …; ;)`, read by `var _loop2 = function () { … _isArray … }`, #2128) binds a name
  // of the module, which the statement's lifted graph does not declare: split, another statement
  // reading it would read a global. Such a module is stored whole, its names one scope as Node's are.
  const nestedVars = (n: Node): string[] =>
    Node.isFunctionDeclaration(n)
      ? []
      : n
          .getDescendantsOfKind(SyntaxKind.VariableDeclarationList)
          .filter(
            (list) =>
              (list.getFlags() & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0 &&
              !(Node.isVariableStatement(n) && list === n.getDeclarationList()) &&
              // Inside any function (a function expression or an arrow included, which
              // ts-morph's isFunctionLikeDeclaration leaves out), a `var` is that function's.
              list.getFirstAncestor(
                (x) =>
                  Node.isFunctionLikeDeclaration(x) ||
                  Node.isFunctionExpression(x) ||
                  Node.isArrowFunction(x) ||
                  Node.isClassStaticBlockDeclaration(x),
              ) === undefined,
          )
          .flatMap((list) => list.getDeclarations().map((d) => d.getName()));
  for (const [i, p] of parts.entries()) {
    const names = new Set(nestedVars(p.node));
    if (names.size === 0) continue;
    const readElsewhere = parts.some(
      (q, j) =>
        j !== i &&
        q.node.getDescendantsOfKind(SyntaxKind.Identifier).some((id) => names.has(id.getText())),
    );
    if (readElsewhere) return undefined;
  }
  // One statement splits in an ES module, and in a CommonJS module when it sets `module.exports`
  // (jsonwebtoken's `module.exports = { decode: require("./decode"), … }`, #2128): what the module's
  // importers read of it is then kept by key.
  const setsExports = (n: Node): boolean =>
    Node.isExpressionStatement(n) &&
    Node.isBinaryExpression(n.getExpression()) &&
    /^module\.exports\s*=[^=]/.test(n.getText());
  if (
    parts.length === 0 ||
    (parts.length === 1 && !esm && !setsExports((parts[0] as (typeof parts)[number]).node))
  )
    return undefined;
  // Each statement's contract and the names it declares, then each lifted with its reads linked to
  // the statements declaring them, as a root's are: a function statement is then its root's graph,
  // one implementation of their shared contract, not two.
  const known: {
    part: (typeof parts)[number];
    spec: ReturnType<typeof contractOf>;
    fn: boolean;
    declares: string[];
  }[] = [];
  for (const part of parts) {
    // A lone `const|let|var f = <arrow or function expression>` (semver's `const parse = (…) => …`,
    // validator's `var includes = function includes(…)`, any module) lifts as its function, not as a statement binding `f`
    // (#2128): with a statement that does nothing after it, it lifts as the statement.
    const arrowOrFunction = (): boolean => {
      const init = (part.node as VariableStatement).getDeclarations()[0]?.getInitializer();
      return init !== undefined && (Node.isArrowFunction(init) || Node.isFunctionExpression(init));
    };
    if (
      Node.isVariableStatement(part.node) &&
      part.node.getDeclarations().length === 1 &&
      (esm || arrowOrFunction()) &&
      (() => {
        try {
          return declaredNamesOf(liftAtom(part.text)) === undefined;
        } catch {
          return false;
        }
      })()
    )
      part.text = `${part.text}\nvoid 0;`;
    let spec: ReturnType<typeof contractOf>;
    try {
      spec = contractOf(part.text);
    } catch {
      return undefined;
    }
    if (part.overloads !== undefined) spec = { ...spec, overloads: part.overloads };
    const fn = Node.isFunctionDeclaration(part.node);
    let declares: string[];
    if (fn) {
      const name = (part.node as Node & { getName(): string | undefined }).getName();
      if (name === undefined) return undefined;
      declares = [name];
    } else {
      let names: readonly string[] | undefined;
      try {
        names = declaredNamesOf(liftAtom(part.text));
      } catch {
        return undefined;
      }
      if (names === undefined) return undefined;
      declares = [...names];
    }
    known.push({ part, spec, fn, declares });
  }
  const moduleNames = new Set(known.flatMap((k) => k.declares));
  // Each statement's contract carries the source's names for its values, as a root's does
  // (DEC-CONTRACT-SOURCE-NAMES-001), read before any link: a function statement and its root are
  // then still one implementation of one contract. The lift reads which names are linked only.
  for (const k of known) {
    const linked = new Map(
      readsOf(k.part.node, moduleNames, []).map((n) => [n, "0".repeat(64)] as const),
    );
    const names = sourceNamesOfSource(k.part.text, k.spec, [], linked);
    if (Object.keys(names).length > 0) k.spec = { ...k.spec, names };
  }
  const declaring = new Map<string, string>();
  for (const k of known) for (const d of k.declares) declaring.set(d, specHash(k.spec));
  const lifted: {
    part: (typeof parts)[number];
    row: DucImplementationRow;
    declares: string[];
    fn: boolean;
  }[] = [];
  for (const k of known) {
    const links = new Map(
      readsOf(k.part.node, moduleNames, []).flatMap((n) => {
        const to = declaring.get(n);
        return to !== undefined ? [[n, to] as const] : [];
      }),
    );
    const hash = specHash(k.spec);
    const row = ducImplementationOf(k.part.text, hash, null, k.spec, undefined, [], links);
    if (row === undefined) return undefined;
    lifted.push({
      part: k.part,
      row: {
        ...row,
        specCanonicalBytes: canonicalize(k.spec as unknown as Parameters<typeof canonicalize>[0]),
      },
      declares: k.declares,
      fn: k.fn,
    });
  }
  // Names bound to a literal object or array with no accessor: their property writes are local.
  // Babel binds an export so, too: `var alpha = exports.alpha = { … }` (#2128).
  const literalObjects = new Set<string>();
  for (const { node } of parts)
    if (Node.isVariableStatement(node))
      for (const d of node.getDeclarations()) {
        const given = d.getInitializer();
        const init = given === undefined ? undefined : exportedValue(given);
        const literal =
          init !== undefined &&
          (Node.isArrayLiteralExpression(init) ||
            (Node.isObjectLiteralExpression(init) &&
              !init
                .getProperties()
                .some(
                  (p) => Node.isGetAccessorDeclaration(p) || Node.isSetAccessorDeclaration(p),
                )));
        if (literal && Node.isIdentifier(d.getNameNode())) literalObjects.add(d.getName());
      }
  // Names a function declaration binds: a function, with no accessor of its own.
  const functionNames = new Set<string>();
  for (const { node } of parts)
    if (Node.isFunctionDeclaration(node) && node.getName() !== undefined)
      functionNames.add(node.getName() as string);
  // Whether the module's exports can have an accessor where a statement runs, in the order they
  // run: `exports` is the object CommonJS made, `module.exports` what the module last set it to.
  // Only code holding them can give them one: the module's own statements, and a module that
  // requires this one, which reads its exports, so a slice keeps every write to them anyway. A
  // statement that may have an effect clears it when it names `exports` or `module`, or when a
  // function or declaration of the module does (it may call that).
  const namesExports = (n: Node): boolean =>
    n
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .some((id) => id.getText() === "exports" || id.getText() === "module");
  const declarationNamesExports = parts.some(
    ({ node }) => !Node.isExpressionStatement(node) && namesExports(node),
  );
  const clean = { exports: true, moduleExports: true };
  // The names an effect check may read: the module's own, and the imports shown pure; with the
  // calls and constructions shown to have no effect (DEC-SHAVE-ES-PURITY-001).
  // Module functions that only return what they make of their parameters, and the names bound to
  // a clean module's exports through `require` or one of them (#2128).
  const readers = new Set<string>();
  for (const { node } of parts)
    if (
      ruleOn("interop-default") &&
      Node.isFunctionDeclaration(node) &&
      node.getName() !== undefined &&
      returnsOfParams(node)
    )
      readers.add(node.getName() as string);
  // Babel's interop helpers, known by their graph (duc's helper table, #2022 rule 7): a call on a
  // clean module's exports returns them or an accessor-free copy, and runs no code of the program's.
  for (const l of lifted) {
    if (!Node.isFunctionDeclaration(l.part.node) || l.part.node.getName() === undefined) continue;
    const helper = knownHelper(l.row.graphIdentity) ?? knownHelperSource(l.part.node.getText());
    if (helper?.interop === true && ruleOn("interop-default"))
      readers.add(l.part.node.getName() as string);
  }
  const cleanObjects = new Set<string>();
  // Module names bound once to a string the shave can compute (`var IPv4SegmentFormat = "…"`, a
  // concatenation of such): a built-in given one runs no code of the program's (#2128).
  const strings = new Map<string, string>();
  const assigned = new Map<string, number>();
  const assignedHere = (id: Node): boolean => {
    const parent = id.getParent();
    return (
      (Node.isBinaryExpression(parent) &&
        parent.getLeft() === id &&
        parent.getOperatorToken().getKind() >= SyntaxKind.FirstAssignment &&
        parent.getOperatorToken().getKind() <= SyntaxKind.LastAssignment) ||
      ((Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) &&
        [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(parent.getOperatorToken()))
    );
  };
  for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier))
    if (assignedHere(id)) assigned.set(id.getText(), (assigned.get(id.getText()) ?? 0) + 1);
  // A literal read as data: only a name never assigned again holds the literal it was bound to.
  const stableLiterals = new Set([...literalObjects].filter((n) => !assigned.has(n)));
  // Babel's `_interopRequireWildcard` (DEC-SHAVE-INTEROP-WILDCARD-001): an interop reader as
  // `_interopRequireDefault` is, where it and each helper it calls (`_typeof`) are the known helper,
  // by graph or source, the one statement declaring its name, and assigned by nothing but its own
  // body (each rewrites its binding to the same function on its first call).
  if (ruleOn("interop-wildcard")) {
    const helperOf = (l: (typeof lifted)[number]) =>
      l.fn && Node.isFunctionDeclaration(l.part.node)
        ? (knownHelper(l.row.graphIdentity) ?? knownHelperSource(l.part.node.getText()))
        : undefined;
    const soleHelper = (name: string) => {
      const declaring = lifted.filter((x) => x.declares.includes(name));
      const only = declaring.length === 1 ? declaring[0] : undefined;
      const helper = only !== undefined ? helperOf(only) : undefined;
      if (only === undefined || helper?.name !== name) return undefined;
      // Assigned in the module only where its own declaration assigns it.
      const own = only.part.node
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .filter((id) => id.getText() === name && assignedHere(id)).length;
      return (assigned.get(name) ?? 0) === own ? helper : undefined;
    };
    for (const l of lifted) {
      const helper = helperOf(l);
      const name = l.declares[0];
      if (helper?.interopNeeds === undefined || name === undefined) continue;
      if (soleHelper(name)?.name !== helper.name) continue;
      if (helper.interopNeeds.every((n) => soleHelper(n) !== undefined)) readers.add(name);
    }
  }
  // TypeScript's module helpers, known by their graph (duc's TYPESCRIPT_HELPERS, as the emitter's
  // exports rewrite knows them), each the one binding of its name and never assigned
  // (DEC-SHAVE-TYPESCRIPT-HELPERS-001). Its statement reads `this.<helper>` (the exports) and makes
  // functions; `__importStar` and `__importDefault` only read a module's exports and make objects.
  const tsHelpers = new Map<Node, string>();
  if (ruleOn("typescript-helpers"))
    for (const l of lifted) {
      const name = l.declares.length === 1 ? l.declares[0] : undefined;
      if (name === undefined || !Node.isVariableStatement(l.part.node) || !name.startsWith("__"))
        continue;
      if (lifted.filter((x) => x.declares.includes(name)).length !== 1 || assigned.has(name))
        continue;
      let graph: ReturnType<typeof liftAtom>;
      try {
        graph = liftAtom(l.part.text);
      } catch {
        continue;
      }
      if (typeScriptHelperOf(graph, [name], "m")?.name === name) tsHelpers.set(l.part.node, name);
    }
  const tsNames = new Set(tsHelpers.values());
  const readersNeed = new Map<string, readonly string[]>();
  if (tsNames.has("__importDefault")) readersNeed.set("__importDefault", ["__importDefault"]);
  if (["__importStar", "__createBinding", "__setModuleDefault"].every((n) => tsNames.has(n)))
    readersNeed.set("__importStar", ["__importStar", "__createBinding", "__setModuleDefault"]);
  for (const n of readersNeed.keys()) readers.add(n);
  const literalNames: Names = Object.assign(new Set(moduleNames), {
    literals: stableLiterals,
    strings,
  });
  for (const { node } of parts)
    if (Node.isVariableStatement(node))
      for (const d of node.getDeclarations()) {
        const given = d.getInitializer();
        const n = d.getNameNode();
        if (given === undefined || !Node.isIdentifier(n) || assigned.has(n.getText())) continue;
        const value = exportedValue(given);
        const v = stringValue(value, literalNames);
        if (v !== undefined) strings.set(n.getText(), v);
      }
  // What a statement may read as data is what the statements before it bound: a literal, a clean
  // module's exports, a computed string or RegExp read before its `var` runs is undefined, and
  // reading a member of it throws (#2128). These grow as the statements are read in order.
  const ready = {
    literals: new Set<string>(),
    clean: new Set<string>(),
    strings: new Map<string, string>(),
    writable: new Set<string>(),
    bound: new Set<string>(),
    static: new Map<string, unknown>(),
    typedArrays: new Map<string, number>(),
  };
  // Data no code changes in place (DEC-SHAVE-STATIC-DATA-001): names declared once and never
  // assigned, no member of them written; and the globals the evaluation takes as built-ins.
  const frozen = ruleOn("static-data")
    ? frozenNames(
        sf,
        parts.map((p) => p.node),
        assigned,
      )
    : new Set<string>();
  const globalsBound = intrinsicsBoundIn(
    sf,
    new Set(["Map", "Set", "Object", "Array", "undefined"]),
  );
  const effectNames: Names = Object.assign(new Set([...moduleNames, ...(pure?.reads ?? [])]), {
    calls: pure?.calls ?? new Set<string>(),
    news: pure?.news ?? new Set<string>(),
    readers,
    readersNeed,
    cleanObjects: ready.clean,
    literals: ready.literals,
    strings: ready.strings,
    bound: ready.bound,
    staticData: ready.static,
    globalsBound,
    intrinsicsBound: intrinsicsBoundIn(sf),
    typedArrays: ready.typedArrays,
    typedBound: intrinsicsBoundIn(sf, new Set([...Object.keys(TYPED_ARRAYS), "DataView"])),
    pathsBound: intrinsicsBoundIn(sf, new Set(PATH_ROOTS)),
    ...(cleanRequire !== undefined ? { cleanRequire } : {}),
  });
  if (cleanRequire !== undefined)
    for (const { node } of parts)
      if (Node.isVariableStatement(node) && node.getDeclarations().length === 1) {
        const d = node.getDeclarations()[0];
        const init = d?.getInitializer();
        const n = d?.getNameNode();
        if (init === undefined || n === undefined || !Node.isIdentifier(n)) continue;
        const spec = requiredSpecifier(init);
        const through = readerCall(init, effectNames);
        if (
          (spec !== undefined && cleanRequire(spec)) ||
          (through !== undefined && through.length > 0)
        )
          cleanObjects.add(n.getText());
      }
  return lifted.map((l) => {
    // A TypeScript helper's statement, while the exports it reads `this.<helper>` off can have no
    // accessor: it reads a data property and makes functions (DEC-SHAVE-TYPESCRIPT-HELPERS-001).
    const freshWrite = freshWrites.get(l.part.text);
    const e =
      tsHelpers.has(l.part.node) && clean.exports
        ? { runs: [], writes: [] }
        : freshWrite !== undefined
          ? { runs: [], writes: [freshWrite] }
          : effectOf(l.part.node, effectNames, ready.writable, { clean, functionNames });
    // A statement that may run code may change any value a static one was computed from: none is
    // kept past it. Otherwise each frozen name it binds gets its value, where that is static data.
    let inert = false;
    // Code that runs may detach a buffer (`transfer()`): no typed array is known past it.
    if (e === undefined) ready.typedArrays.clear();
    else if (ruleOn("typed-arrays") && Node.isVariableStatement(l.part.node))
      for (const d of l.part.node.getDeclarations()) {
        const n = d.getNameNode();
        const init = d.getInitializer();
        if (!Node.isIdentifier(n) || init === undefined || assigned.has(n.getText())) continue;
        if (lifted.filter((x) => x.declares.includes(n.getText())).length !== 1) continue;
        const bytes = typedArrayBytes(init, effectNames);
        if (bytes !== undefined) ready.typedArrays.set(n.getText(), bytes);
      }
    if (e === undefined) ready.static.clear();
    else if (frozen.size > 0 && Node.isVariableStatement(l.part.node)) {
      const declarations = l.part.node.getDeclarations();
      inert = declarations.length > 0;
      for (const d of declarations) {
        const n = d.getNameNode();
        const init = d.getInitializer();
        const v =
          !Node.isIdentifier(n) || init === undefined || !frozen.has(n.getText())
            ? UNKNOWN
            : staticValue(init, { moduleNames: effectNames, data: ready.static, globalsBound });
        if (v === UNKNOWN) inert = false;
        else ready.static.set(n.getText(), v);
      }
    }
    for (const n of l.declares) {
      ready.bound.add(n);
      if (stableLiterals.has(n)) ready.literals.add(n);
      if (literalObjects.has(n)) ready.writable.add(n);
      if (cleanObjects.has(n)) ready.clean.add(n);
      const v = strings.get(n);
      if (v !== undefined) ready.strings.set(n, v);
    }
    // A directive (`"use strict"`) stays as it is (it may change what the kept statements mean),
    // but runs no code: the exports stay as they were (#2128).
    const directive =
      Node.isExpressionStatement(l.part.node) && Node.isStringLiteral(l.part.node.getExpression());
    if (e === undefined && !directive && (declarationNamesExports || namesExports(l.part.node))) {
      clean.exports = false;
      clean.moduleExports = false;
    }
    return {
      row: l.row,
      text: l.part.text,
      kind: l.fn ? "function" : "statement",
      declares: l.declares,
      reads: readsOf(l.part.node, moduleNames, l.declares),
      effect: e === undefined ? "some" : "none",
      runs: e?.runs ?? [],
      writes: e?.writes ?? [],
      ...(inert ? { inert: true as const } : {}),
    };
  });
}

/**
 * The module-level names a statement may read: every identifier naming one, other than its own
 * declarations' names and a property name. Read wide: a name shadowed inside it counts too, so a
 * slice never leaves out a statement one it keeps needs.
 */
function readsOf(st: Node, moduleNames: ReadonlySet<string>, own: readonly string[]): string[] {
  const out = new Set<string>();
  for (const id of st.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const name = id.getText();
    if (!moduleNames.has(name)) continue;
    const parent = id.getParent();
    // `o.name` and `{ name: v }`: a property, not the binding.
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) continue;
    if (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) continue;
    if (
      own.includes(name) &&
      (Node.isVariableDeclaration(parent) ||
        Node.isFunctionDeclaration(parent) ||
        Node.isClassDeclaration(parent)) &&
      (parent as Node & { getNameNode(): Node | undefined }).getNameNode() === id
    )
      continue;
    out.add(name);
  }
  return [...out].sort();
}

/**
 * Whether evaluating a top-level statement provably has no effect the module's evaluation could
 * observe (#1958): a function declaration; a class with no static initializer or block, no
 * computed key, and a heritage that is a name or none; a declaration whose initializers are all
 * pure. Anything else may have one.
 */
function effectOf(
  st: Node,
  moduleNames: Names,
  /** Module-level names bound to an object or array the module made as a literal. */
  literalObjects: ReadonlySet<string>,
  exportsState: {
    /** Whether `exports` and `module.exports` can have no accessor yet; updated as they are set. */
    clean: { exports: boolean; moduleExports: boolean };
    functionNames: ReadonlySet<string>;
  },
): { runs: string[]; writes: string[] } | undefined {
  const none = { runs: [], writes: [] };
  if (Node.isFunctionDeclaration(st)) return none;
  if (Node.isClassDeclaration(st)) return pureClass(st, moduleNames) ? none : undefined;
  if (Node.isVariableStatement(st)) {
    const runs: string[] = [];
    let exportsWritten = false;
    for (const d of st.getDeclarations()) {
      if (!Node.isIdentifier(d.getNameNode())) return undefined;
      const init = d.getInitializer();
      // `_interopRequireDefault(require("./m"))`: running m, and reading its exports (#2128).
      const through = init === undefined ? undefined : readerCall(init, moduleNames);
      if (through !== undefined) {
        runs.push(...through);
        continue;
      }
      if (init === undefined || pureExpression(init, moduleNames)) continue;
      if (newRegExpPure(init, moduleNames)) continue;
      if (freshIifePure(init, moduleNames)) continue;
      // `static-data` (DEC-SHAVE-STATIC-DATA-001): what it makes, computed at shave from data the
      // statements before bound, with built-ins that only read it.
      if (
        ruleOn("static-data") &&
        moduleNames.staticData !== undefined &&
        moduleNames.globalsBound !== undefined &&
        staticValue(init, {
          moduleNames,
          data: moduleNames.staticData,
          globalsBound: moduleNames.globalsBound,
        }) !== UNKNOWN
      )
        continue;
      // `var alpha = exports.alpha = { … }`: the exports given a pure value (Babel, #2128).
      if (
        ruleOn("exports-chain") &&
        init !== exportedValue(init) &&
        exportsState.clean.exports &&
        exportsState.clean.moduleExports &&
        pureExpression(exportedValue(init), moduleNames)
      ) {
        exportsWritten = true;
        continue;
      }
      // `require("./m")`: running m, whose own statements say what that does.
      const spec = requiredSpecifier(init);
      if (spec === undefined) return undefined;
      runs.push(spec);
    }
    return { runs, writes: exportsWritten ? ["module.exports"] : [] };
  }
  // `table[k] = table[j] = true`: setting properties of an object the module made as a literal,
  // with pure keys and value. No setter runs there unless the literal defines one (a literal with
  // an accessor is not counted), and no other module sees it until it is read. Any other object
  // (one `require` gave, one a call made) may have a setter or be another module's.
  if (Node.isExpressionStatement(st)) {
    const { clean, functionNames } = exportsState;
    // `Object.defineProperty(exports, "__esModule", { value: true })`: a data property on the
    // module's exports, with pure parts.
    const define = st.getExpression();
    if (Node.isCallExpression(define)) {
      const callee = define.getExpression();
      const [target, key, descriptor, ...rest] = define.getArguments();
      const isDefine =
        Node.isPropertyAccessExpression(callee) &&
        callee.getName() === "defineProperty" &&
        Node.isIdentifier(callee.getExpression()) &&
        callee.getExpression().getText() === "Object" &&
        !moduleNames.has("Object");
      if (
        !isDefine ||
        rest.length > 0 ||
        target === undefined ||
        !isExportsObject(target) ||
        key === undefined ||
        !Node.isStringLiteral(key) ||
        descriptor === undefined ||
        !Node.isObjectLiteralExpression(descriptor) ||
        !descriptor.getProperties().every(
          (p) =>
            Node.isPropertyAssignment(p) &&
            Node.isIdentifier(p.getNameNode()) &&
            p.getInitializer() !== undefined &&
            // A data property, or a getter (TypeScript's re-export, #2128): a function defined,
            // not run.
            (["value", "writable", "enumerable", "configurable"].includes(p.getName()) ||
              (p.getName() === "get" &&
                (Node.isFunctionExpression(p.getInitializer() as Node) ||
                  Node.isArrowFunction(p.getInitializer() as Node)))) &&
            pureExpression(p.getInitializer() as Node, moduleNames),
        )
      )
        return undefined;
      // From here on the exports hold an accessor: a later read of them may run it.
      if (
        descriptor
          .getProperties()
          .some((p) => Node.isPropertyAssignment(p) && p.getName() === "get")
      ) {
        clean.exports = false;
        clean.moduleExports = false;
      }
      return { runs: [], writes: ["module.exports"] };
    }
    const writes = new Set<string>();
    let e: Node = st.getExpression();
    /** The `module.exports = v` it sets, if any: what `module.exports` is afterwards. */
    let replaced: Node | undefined;
    while (
      Node.isBinaryExpression(e) &&
      e.getOperatorToken().getKind() === SyntaxKind.EqualsToken
    ) {
      const target = e.getLeft();
      const obj =
        Node.isElementAccessExpression(target) || Node.isPropertyAccessExpression(target)
          ? target.getExpression()
          : undefined;
      // The module's own exports (`module.exports = f`, `exports.f = f`, `module.exports.f = f`):
      // seen only by a module that reads what its `require` of this one gives.
      const exportsObject =
        (Node.isPropertyAccessExpression(target) &&
          target.getName() === "exports" &&
          Node.isIdentifier(target.getExpression()) &&
          target.getExpression().getText() === "module") ||
        (obj !== undefined &&
          ((Node.isIdentifier(obj) && obj.getText() === "exports") ||
            (Node.isPropertyAccessExpression(obj) &&
              obj.getName() === "exports" &&
              Node.isIdentifier(obj.getExpression()) &&
              obj.getExpression().getText() === "module")));
      if (exportsObject) {
        if (Node.isElementAccessExpression(target)) {
          const key = target.getArgumentExpression();
          if (key === undefined || !pureExpression(key, moduleNames)) return undefined;
        }
        writes.add("module.exports");
        if (isExportsObject(target)) replaced ??= e.getRight();
        e = e.getRight();
        continue;
      }
      // A property of a function the module declares (uuid's `v3.DNS = DNS`, #2128): its own
      // object, as a literal is, but for the keys a function has as its own or from
      // `Function.prototype`, whose write may throw or run an accessor.
      const fnKey = (): string | undefined => {
        if (Node.isPropertyAccessExpression(target)) return target.getName();
        const k = Node.isElementAccessExpression(target)
          ? target.getArgumentExpression()
          : undefined;
        return k !== undefined && Node.isStringLiteral(k) ? k.getLiteralValue() : undefined;
      };
      const ownFunction =
        obj !== undefined &&
        Node.isIdentifier(obj) &&
        functionNames.has(obj.getText()) &&
        !FUNCTION_OWN_KEYS.has(fnKey() ?? "prototype");
      if (
        obj === undefined ||
        !Node.isIdentifier(obj) ||
        (!literalObjects.has(obj.getText()) && !ownFunction)
      )
        return undefined;
      if (Node.isElementAccessExpression(target)) {
        const key = target.getArgumentExpression();
        if (key === undefined || !pureExpression(key, moduleNames)) return undefined;
      }
      writes.add(obj.getText());
      e = e.getRight();
    }
    if (writes.size === 0) return undefined;
    // The module's own exports read into its exports (`module.exports = exports.default`): no code
    // runs while neither can have an accessor yet. The slicer keeps what set them when it keeps this.
    const exportsRead = readOfExports(e, clean) || objectOfExportsReads(e, clean, moduleNames);
    // `exports.pattern = new RegExp(iso8601)` (DEC-SHAVE-NEW-REGEXP-001): as in a declaration.
    if (!exportsRead && !pureExpression(e, moduleNames) && !newRegExpPure(e, moduleNames))
      return undefined;
    if (writes.has("module.exports") && replaced !== undefined) {
      let v = replaced;
      while (
        Node.isBinaryExpression(v) &&
        v.getOperatorToken().getKind() === SyntaxKind.EqualsToken
      )
        v = v.getRight();
      while (Node.isParenthesizedExpression(v)) v = v.getExpression();
      // What `module.exports` is now: an accessor-free object, a function, or unknown.
      clean.moduleExports =
        Node.isFunctionExpression(v) ||
        Node.isArrowFunction(v) ||
        (Node.isIdentifier(v) && functionNames.has(v.getText())) ||
        (Node.isObjectLiteralExpression(v) &&
          v.getProperties().every((p) => Node.isPropertyAssignment(p)));
    }
    return { runs: [], writes: [...writes].sort() };
  }
  // `export default <expression>` (DEC-SHAVE-EXPORT-DEFAULT-001): it binds `default` to the value,
  // as `const` does, so it has no effect where a declaration's initializer would have none and every
  // module name it reads is bound by a statement before it.
  if (ruleOn("export-default") && Node.isExportAssignment(st) && !st.isExportEquals()) {
    const e = st.getExpression();
    const bound = moduleNames.bound;
    const readsBound = Node.isIdentifier(e)
      ? !moduleNames.has(e.getText()) || bound?.has(e.getText()) === true
      : readsOnlyBound(e, moduleNames);
    if (
      readsBound &&
      (pureExpression(e, moduleNames) ||
        (ruleOn("static-data") &&
          moduleNames.staticData !== undefined &&
          moduleNames.globalsBound !== undefined &&
          staticValue(e, {
            moduleNames,
            data: moduleNames.staticData,
            globalsBound: moduleNames.globalsBound,
          }) !== UNKNOWN))
    )
      return none;
  }
  return undefined;
}

/**
 * The module-level binding a CommonJS module's exports are, by Babel's trailer (#2128): `var o = {
 * … }` (an object literal with no accessor, spread or computed key), `exports.default = o` (alone or
 * as `var _d = exports.default = o`), `module.exports = exports.default`, and optionally
 * `module.exports.default = exports.default`, `exports.default = void 0` and the `__esModule`
 * marker. Nothing else in the module names `o`, `_d`, `exports` or `module`. Then the keys read
 * off the module's exports are `o`'s keys (and `default`). Undefined otherwise.
 */
export function exportsAliasOf(source: string): string | undefined {
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("m.ts", source, {
    scriptKind: ScriptKind.TS,
  });
  const text = (n: Node) => n.getText().replace(/\s+/g, "");
  const top = sf.getStatements();
  let alias: string | undefined;
  let viaDefault: string | undefined;
  let trailer = false;
  const allowed = new Set<Node>();
  for (const st of top) {
    const t = text(st);
    if (
      t === "module.exports=exports.default;" ||
      t === "module.exports.default=exports.default;" ||
      t === "exports.default=void0;" ||
      /^Object\.defineProperty\(exports,"__esModule",\{value:true\}\);$/.test(t)
    ) {
      if (t === "module.exports=exports.default;") trailer = true;
      allowed.add(st);
      continue;
    }
    // `exports.default = o;` or `var _d = exports.default = o;`
    const m = /^(?:var([\w$]+)=)?exports\.default=([\w$]+);$/.exec(t);
    if (m !== null && m[2] !== "void0") {
      if (alias !== undefined) return undefined;
      alias = m[2];
      viaDefault = m[1];
      allowed.add(st);
    }
  }
  if (!trailer || alias === undefined) return undefined;
  // `o` bound once, to an object literal of plain properties.
  let bound = 0;
  for (const st of top)
    if (Node.isVariableStatement(st))
      for (const d of st.getDeclarations())
        if (d.getName() === alias) {
          const init = d.getInitializer();
          if (
            init === undefined ||
            !Node.isObjectLiteralExpression(init) ||
            !init
              .getProperties()
              .every(
                (p) =>
                  (Node.isPropertyAssignment(p) && !Node.isComputedPropertyName(p.getNameNode())) ||
                  Node.isShorthandPropertyAssignment(p),
              )
          )
            return undefined;
          bound++;
          allowed.add(d.getNameNode());
        }
  if (bound !== 1) return undefined;
  // Nothing outside the trailer names them.
  const watched = new Set([alias, "exports", "module", ...(viaDefault ? [viaDefault] : [])]);
  for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (!watched.has(id.getText())) continue;
    // A property name (`{ module: … }`, `x.exports`) is not the binding.
    const parent = id.getParent();
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) continue;
    if (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) continue;
    if (allowed.has(id)) continue;
    if (!top.some((st) => allowed.has(st) && st.containsRange(id.getPos(), id.getEnd())))
      return undefined;
  }
  return alias;
}

/** Keys a function has as its own, or from `Function.prototype` as accessors: a write may throw. */
const FUNCTION_OWN_KEYS = new Set([
  "name",
  "length",
  "prototype",
  "caller",
  "arguments",
  "__proto__",
  "constructor",
]);

/**
 * Whether a CommonJS module's exports can have no accessor, from its source (#2128): it defines
 * no getter or setter anywhere (`Object.defineProperty` with `get` or `set`, `__defineGetter__`,
 * `defineProperties`, an accessor in an object literal), makes no proxy and sets no prototype.
 * Read wide: any of these anywhere in the module counts.
 */
function exportsHaveNoAccessor(source: string): boolean {
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("m.ts", source, {
    scriptKind: ScriptKind.TS,
  });
  // A Babel interop helper (known by its source, duc's helper table) acts only on the object it
  // makes: its text is not the module's (#2128).
  const helpers = sf
    .getStatements()
    .filter((st) => Node.isFunctionDeclaration(st) && knownHelperSource(st.getText())?.interop);
  const inHelper = (n: Node) =>
    helpers.some((h) => n.getPos() >= h.getPos() && n.getEnd() <= h.getEnd());
  let rest = source;
  for (const h of [...helpers].sort((a, b) => b.getPos() - a.getPos()))
    rest = rest.slice(0, h.getPos()) + rest.slice(h.getEnd());
  // Reflection named any way: `Object["defineProperty"]`, a string naming it, `Reflect`.
  if (
    /__define[GS]etter__|defineProperties|\bProxy\b|\bReflect\b|setPrototypeOf|__proto__|getOwnPropertyDescriptor|\bObject\s*\[|\bObject\s*\.\s*create\b/.test(
      rest,
    )
  )
    return false;
  // The exports must be what the module makes (#2128, the steward's condition): its own `exports`
  // object, or a literal, a function or a name of a function or object literal it declares. Not
  // another module's (`module.exports = require("./c")`, whose exports may have a getter), nor
  // `new K()`, nor a call's result. And `exports` is never handed to code that could change it.
  const declaredHere = new Set<string>();
  for (const st of sf.getStatements()) {
    if (Node.isFunctionDeclaration(st) && st.getName() !== undefined)
      declaredHere.add(st.getName() as string);
    if (Node.isVariableStatement(st))
      for (const d of st.getDeclarations()) {
        const v = d.getInitializer();
        if (
          v !== undefined &&
          (Node.isFunctionExpression(v) ||
            Node.isArrowFunction(v) ||
            Node.isObjectLiteralExpression(v) ||
            Node.isArrayLiteralExpression(v))
        )
          declaredHere.add(d.getName());
      }
  }
  const ownValue = (given: Node): boolean => {
    let v = given;
    while (Node.isParenthesizedExpression(v)) v = v.getExpression();
    if (
      Node.isFunctionExpression(v) ||
      Node.isArrowFunction(v) ||
      Node.isStringLiteral(v) ||
      Node.isNumericLiteral(v) ||
      Node.isTrueLiteral(v) ||
      Node.isFalseLiteral(v) ||
      Node.isNullLiteral(v) ||
      Node.isVoidExpression(v) ||
      Node.isRegularExpressionLiteral(v) ||
      (Node.isArrayLiteralExpression(v) && v.getElements().every((x) => !Node.isSpreadElement(x)))
    )
      return true;
    if (Node.isObjectLiteralExpression(v))
      return v
        .getProperties()
        .every(
          (p) =>
            (Node.isPropertyAssignment(p) && !Node.isComputedPropertyName(p.getNameNode())) ||
            Node.isShorthandPropertyAssignment(p) ||
            Node.isMethodDeclaration(p),
        );
    if (Node.isIdentifier(v)) return declaredHere.has(v.getText()) || v.getText() === "undefined";
    // The module's own exports' member (`module.exports = exports.default`): what it set there.
    return Node.isPropertyAccessExpression(v) && isExportsObject(v.getExpression());
  };
  const replacedBy = new Set<string>();
  const writes: { key: string | undefined; value: Node }[] = [];
  for (const n of sf.getDescendants()) {
    if (inHelper(n)) continue;
    // `module.exports = v` replaces the exports: v made here (a data property written on them,
    // `exports.k = v`, adds no accessor to them whatever v is). `module.exports = exports.k`
    // makes them what was written under k: each such write made here too.
    if (Node.isBinaryExpression(n) && n.getOperatorToken().getKind() === SyntaxKind.EqualsToken) {
      const t = n.getLeft();
      let v: Node = n.getRight();
      while (
        Node.isBinaryExpression(v) &&
        v.getOperatorToken().getKind() === SyntaxKind.EqualsToken
      )
        v = v.getRight();
      if (isExportsObject(t) && t.getText() !== "exports") {
        if (!ownValue(v)) return false;
        if (Node.isPropertyAccessExpression(v) && isExportsObject(v.getExpression()))
          replacedBy.add(v.getName());
      }
      if (
        (Node.isPropertyAccessExpression(t) || Node.isElementAccessExpression(t)) &&
        isExportsObject(t.getExpression())
      )
        writes.push({
          key: Node.isPropertyAccessExpression(t) ? t.getName() : undefined,
          value: v,
        });
      // `exports = …`, `module = …`: rebinding them.
      if (Node.isIdentifier(t) && (t.getText() === "exports" || t.getText() === "module"))
        return false;
    }
    // `exports` or `module` used other than as an object read or written by name, or the target of
    // `Object.defineProperty(exports, "k", …)`: handed to code that may change it.
    if (Node.isIdentifier(n) && (n.getText() === "exports" || n.getText() === "module")) {
      const parent = n.getParent();
      const member =
        (Node.isPropertyAccessExpression(parent) || Node.isElementAccessExpression(parent)) &&
        parent.getExpression() === n;
      const nameOf =
        (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === n) ||
        (Node.isPropertyAssignment(parent) && parent.getNameNode() === n);
      const defined =
        Node.isCallExpression(parent) &&
        parent.getArguments()[0] === n &&
        parent.getExpression().getText() === "Object.defineProperty";
      // `module.exports` passed to a call (but `Object.defineProperty`'s target): handed on.
      const handed =
        n.getText() === "module" &&
        Node.isPropertyAccessExpression(parent) &&
        isExportsObject(parent) &&
        Node.isCallExpression(parent.getParent()) &&
        (parent.getParent() as Node & { getArguments(): Node[] }).getArguments().includes(parent) &&
        (parent.getParent() as Node & { getExpression(): Node }).getExpression().getText() !==
          "Object.defineProperty";
      if (handed) return false;
      if (!member && !nameOf && !defined) return false;
    }
  }
  for (const w of writes)
    if ((w.key === undefined ? replacedBy.size > 0 : replacedBy.has(w.key)) && !ownValue(w.value))
      return false;
  for (const n of sf.getDescendants()) {
    if (inHelper(n)) continue;
    if (Node.isGetAccessorDeclaration(n) || Node.isSetAccessorDeclaration(n)) return false;
    if (Node.isCallExpression(n) && /defineProperty$/.test(n.getExpression().getText())) {
      const descriptor = n.getArguments()[2];
      if (
        descriptor === undefined ||
        !Node.isObjectLiteralExpression(descriptor) ||
        descriptor
          .getProperties()
          .some((p) => /^(get|set)\b/.test(p.getText()) || Node.isSpreadAssignment(p))
      )
        return false;
    }
  }
  return true;
}

/** `exports` or `module.exports`, exactly. */
function isExportsObject(e: Node): boolean {
  return (
    (Node.isIdentifier(e) && e.getText() === "exports") ||
    (Node.isPropertyAccessExpression(e) &&
      e.getName() === "exports" &&
      Node.isIdentifier(e.getExpression()) &&
      e.getExpression().getText() === "module")
  );
}

/**
 * `exports.n` or `module.exports.n` (or `["n"]`), read where the object read can have no accessor:
 * a data property or one a plain object or function inherits that runs nothing. Not `caller` or
 * `arguments`, which a function inherits as accessors.
 */
/**
 * `exports.default = { end: exports.end, toSeconds: exports.toSeconds }` (`exports-object`,
 * DEC-SHAVE-EXPORTS-OBJECT-001; iso8601-duration's `lib/index.js`, as TypeScript writes a default
 * export of its named ones): an object literal of plain keys, each value a read of the module's own
 * exports while neither can have an accessor (`readOfExports`) or a pure expression. Making it runs
 * no code: no getter, setter, spread or computed key is in it, and no `__proto__` key sets its
 * prototype.
 */
function objectOfExportsReads(
  e: Node,
  clean: { exports: boolean; moduleExports: boolean },
  moduleNames: Names,
): boolean {
  if (!ruleOn("exports-object")) return false;
  let o = e;
  while (Node.isParenthesizedExpression(o)) o = o.getExpression();
  if (!Node.isObjectLiteralExpression(o)) return false;
  let readsExports = false;
  for (const p of o.getProperties()) {
    if (!Node.isPropertyAssignment(p)) return false;
    const key = p.getNameNode();
    if (!Node.isIdentifier(key) && !Node.isStringLiteral(key)) return false;
    const name = Node.isIdentifier(key) ? key.getText() : key.getLiteralValue();
    if (name === "__proto__") return false;
    const value = p.getInitializer();
    if (value === undefined) return false;
    if (readOfExports(value, clean)) readsExports = true;
    else if (!pureExpression(value, moduleNames)) return false;
  }
  return readsExports;
}

function readOfExports(read: Node, clean: { exports: boolean; moduleExports: boolean }): boolean {
  let e = read;
  while (Node.isParenthesizedExpression(e)) e = e.getExpression();
  let obj: Node;
  let name: string;
  if (Node.isPropertyAccessExpression(e)) {
    obj = e.getExpression();
    name = e.getName();
  } else if (Node.isElementAccessExpression(e)) {
    const key = e.getArgumentExpression();
    if (key === undefined || !Node.isStringLiteral(key)) return false;
    obj = e.getExpression();
    name = key.getLiteralValue();
  } else return false;
  if (name === "caller" || name === "arguments" || name === "__proto__") return false;
  if (Node.isIdentifier(obj) && obj.getText() === "exports") return clean.exports;
  return isExportsObject(obj) && clean.moduleExports;
}

/** The specifier of `require("<literal>")`, exactly that call. */
function requiredSpecifier(e: Node): string | undefined {
  if (!Node.isCallExpression(e)) return undefined;
  const callee = e.getExpression();
  const [arg, ...rest] = e.getArguments();
  if (!Node.isIdentifier(callee) || callee.getText() !== "require" || rest.length > 0)
    return undefined;
  return arg !== undefined && Node.isStringLiteral(arg) ? arg.getLiteralValue() : undefined;
}

/**
 * A call of a module function that only returns what it makes of its parameters, each argument
 * pure or `require` of a module whose exports have no accessor: the modules it runs, or undefined.
 */
function readerCall(e: Node, names: Names): string[] | undefined {
  if (!Node.isCallExpression(e)) return undefined;
  const callee = e.getExpression();
  if (!Node.isIdentifier(callee) || names.readers?.has(callee.getText()) !== true) return undefined;
  const need = names.readersNeed?.get(callee.getText());
  if (need !== undefined && !need.every((n) => names.bound?.has(n) === true)) return undefined;
  const runs: string[] = [];
  for (const a of e.getArguments()) {
    const spec = requiredSpecifier(a);
    if (spec !== undefined && names.cleanRequire?.(spec) === true) runs.push(spec);
    // A primitive: a member read of it runs nothing of the program's. (An object literal could
    // define a getter the function reads.)
    else if (
      !(
        Node.isStringLiteral(a) ||
        Node.isNumericLiteral(a) ||
        Node.isTrueLiteral(a) ||
        Node.isFalseLiteral(a) ||
        Node.isNullLiteral(a)
      )
    )
      return undefined;
  }
  return runs;
}

/**
 * Whether a function declaration only returns a value made of its parameters with no effect:
 * one `return` of literals, its parameters, their members, `&&`, `||`, `!`, `?:`, comparisons and
 * literal objects and arrays (Babel's `_interopRequireDefault`). Reading a parameter's member is no
 * effect only where what it is given has no accessor, which the caller shows.
 */
function returnsOfParams(fn: Node): boolean {
  if (!Node.isFunctionDeclaration(fn) || fn.isAsync() || fn.isGenerator()) return false;
  const params = new Set<string>();
  for (const p of fn.getParameters()) {
    const n = p.getNameNode();
    if (!Node.isIdentifier(n) || p.getInitializer() !== undefined || p.isRestParameter())
      return false;
    params.add(n.getText());
  }
  const [only, ...rest] = fn.getBody()?.getChildSyntaxList()?.getChildren() ?? [];
  if (only === undefined || rest.length > 0 || !Node.isReturnStatement(only)) return false;
  const ok = (e: Node): boolean => {
    if (Node.isParenthesizedExpression(e)) return ok(e.getExpression());
    if (
      Node.isStringLiteral(e) ||
      Node.isNumericLiteral(e) ||
      Node.isTrueLiteral(e) ||
      Node.isFalseLiteral(e) ||
      Node.isNullLiteral(e)
    )
      return true;
    if (Node.isIdentifier(e)) return params.has(e.getText()) || e.getText() === "undefined";
    if (Node.isPropertyAccessExpression(e)) return ok(e.getExpression());
    if (Node.isPrefixUnaryExpression(e))
      return e.getOperatorToken() === SyntaxKind.ExclamationToken && ok(e.getOperand());
    if (Node.isConditionalExpression(e))
      return ok(e.getCondition()) && ok(e.getWhenTrue()) && ok(e.getWhenFalse());
    if (Node.isBinaryExpression(e)) {
      const op = e.getOperatorToken().getKind();
      return (
        [
          SyntaxKind.AmpersandAmpersandToken,
          SyntaxKind.BarBarToken,
          SyntaxKind.EqualsEqualsEqualsToken,
          SyntaxKind.ExclamationEqualsEqualsToken,
        ].includes(op) &&
        ok(e.getLeft()) &&
        ok(e.getRight())
      );
    }
    if (Node.isObjectLiteralExpression(e))
      return e
        .getProperties()
        .every(
          (p) =>
            Node.isPropertyAssignment(p) &&
            !Node.isComputedPropertyName(p.getNameNode()) &&
            ok(p.getInitializer() as Node),
        );
    if (Node.isArrayLiteralExpression(e))
      return e.getElements().every((x) => !Node.isSpreadElement(x) && ok(x));
    return false;
  };
  const value = only.getExpression();
  return value === undefined || ok(value);
}

/** Names a purity check may read; with the calls and constructions it may take as pure. */
type Names = ReadonlySet<string> & {
  readonly calls?: ReadonlySet<string>;
  readonly news?: ReadonlySet<string>;
  /**
   * Module functions that only return what they make of their parameters (Babel's
   * `_interopRequireDefault`): a call of one with pure arguments, or `require` of a module whose
   * exports can have no accessor, has no effect (#2128).
   */
  readonly readers?: ReadonlySet<string>;
  /**
   * Readers bound by a `var` statement (TypeScript's helpers): a call of one reads nothing only once
   * every name in its set is bound, the helper and the helpers it calls (DEC-SHAVE-TYPESCRIPT-HELPERS-001).
   */
  readonly readersNeed?: ReadonlyMap<string, readonly string[]>;
  /** Module names bound to such a module's exports (or a reader's result of them): data reads. */
  readonly cleanObjects?: ReadonlySet<string>;
  /** Whether a `require` specifier names a module of the package whose exports have no accessor. */
  readonly cleanRequire?: (spec: string) => boolean;
  /** Module names bound to a literal object or array with no accessor, never assigned again. */
  readonly literals?: ReadonlySet<string>;
  /** Module names bound once to a string the shave computed, with its value. */
  readonly strings?: ReadonlyMap<string, string>;
  /**
   * Module names a statement before bound to data no code changes in place, with the value the shave
   * computed for it, and the globals the file rebinds (DEC-SHAVE-STATIC-DATA-001).
   */
  readonly staticData?: ReadonlyMap<string, unknown>;
  readonly globalsBound?: ReadonlySet<string>;
  /**
   * The intrinsics' names (`INTRINSIC_DATA_PROPERTIES`) the module binds or assigns anywhere, in any
   * scope (DEC-SHAVE-INTRINSIC-READ-001): a read off one of them is not a read of the intrinsic.
   * Undefined: not known, and no read off an intrinsic is taken as one.
   */
  readonly intrinsicsBound?: ReadonlySet<string>;
  /**
   * Module names a statement before this one declares (DEC-SHAVE-LITERAL-OPERATORS-001): a
   * `conditional` reads only these, since a `let`, `const` or `class` read before it runs throws.
   * Undefined: not known, and the rule reads no name.
   */
  readonly bound?: ReadonlySet<string>;
  /**
   * Module names a statement before bound, once and never assigned, to a typed array this rule made,
   * with its byte length; cleared by a statement that may run code (DEC-SHAVE-TYPED-ARRAYS-001).
   */
  readonly typedArrays?: ReadonlyMap<string, number>;
  /** The typed arrays' and DataView's names the file binds or assigns anywhere. */
  readonly typedBound?: ReadonlySet<string>;
  /** `PATH_ROOTS` the file binds or assigns anywhere (DEC-SHAVE-INTRINSIC-PATHS-001). */
  readonly pathsBound?: ReadonlySet<string>;
};

/**
 * The value an initializer binds through Babel's export chain: `exports.k = module.exports.j = v`
 * gives `v` (the name is bound to what the exports are given).
 */
function exportedValue(e: Node): Node {
  let v = e;
  while (
    Node.isBinaryExpression(v) &&
    v.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
    isExportsMember(v.getLeft())
  )
    v = v.getRight();
  return v;
}

/** `exports.k`, `module.exports.k` (a constant key). */
function isExportsMember(t: Node): boolean {
  if (!Node.isPropertyAccessExpression(t)) return false;
  const o = t.getExpression();
  return (
    (Node.isIdentifier(o) && o.getText() === "exports") ||
    (Node.isPropertyAccessExpression(o) &&
      o.getName() === "exports" &&
      Node.isIdentifier(o.getExpression()) &&
      o.getExpression().getText() === "module")
  );
}

/**
 * The string an expression is, where the shave reads it with no code of the program's run: a string
 * literal, or a name bound once to one (`names.strings`). Undefined otherwise.
 */
function stringValue(e: Node, names: Names): string | undefined {
  if (Node.isParenthesizedExpression(e)) return stringValue(e.getExpression(), names);
  if (Node.isStringLiteral(e) || Node.isNoSubstitutionTemplateLiteral(e))
    return e.getLiteralValue();
  if (Node.isIdentifier(e)) return names.strings?.get(e.getText());
  return undefined;
}

/** A global the module does not shadow. */
const isGlobal = (e: Node, name: string, names: Names): boolean =>
  Node.isIdentifier(e) && e.getText() === name && !names.has(name);

/**
 * The language's own data properties a read may take as running nothing (DEC-SHAVE-INTRINSIC-READ-001,
 * the steward, #1667 12-25 20:40): for each intrinsic, its own properties (`Object.keys`) and its
 * prototype's (`Object.prototype.hasOwnProperty`), each a data property by the specification. No
 * accessor is listed: nothing of `RegExp`'s statics, no `size`, `byteLength`, `buffer`, `flags` or
 * `source`, not `Object.prototype.__proto__`, not `Function.prototype.caller` or `arguments`.
 * `intrinsic-read.test.ts` checks every entry is a data property in the realm the shave runs in.
 */
export const INTRINSIC_DATA_PROPERTIES: Readonly<
  Record<string, { readonly own: readonly string[]; readonly prototype: readonly string[] }>
> = Object.fromEntries(
  (
    [
      [
        "Object",
        "assign create defineProperties defineProperty entries freeze fromEntries getOwnPropertyDescriptor getOwnPropertyDescriptors getOwnPropertyNames getOwnPropertySymbols getPrototypeOf hasOwn is isExtensible isFrozen isSealed keys preventExtensions seal setPrototypeOf values",
        "hasOwnProperty isPrototypeOf propertyIsEnumerable toLocaleString toString valueOf",
      ],
      [
        "Array",
        "from isArray of",
        "at concat copyWithin entries every fill filter find findIndex findLast findLastIndex flat flatMap forEach includes indexOf join keys lastIndexOf map pop push reduce reduceRight reverse shift slice some sort splice toString unshift values",
      ],
      [
        "String",
        "fromCharCode fromCodePoint raw",
        "at charAt charCodeAt codePointAt concat endsWith includes indexOf lastIndexOf match normalize padEnd padStart repeat replace search slice split startsWith substring toLowerCase toString toUpperCase trim trimEnd trimStart valueOf",
      ],
      [
        "Number",
        "EPSILON MAX_SAFE_INTEGER MAX_VALUE MIN_SAFE_INTEGER MIN_VALUE NaN NEGATIVE_INFINITY POSITIVE_INFINITY isFinite isInteger isNaN isSafeInteger parseFloat parseInt",
        "toExponential toFixed toPrecision toString valueOf",
      ],
      ["Function", "", "apply bind call toString"],
      [
        "Math",
        "E LN10 LN2 LOG10E LOG2E PI SQRT1_2 SQRT2 abs acos acosh asin asinh atan atan2 atanh cbrt ceil clz32 cos cosh exp expm1 floor fround hypot imul log log10 log1p log2 max min pow random round sign sin sinh sqrt tan tanh trunc",
        "",
      ],
      ["JSON", "parse stringify", ""],
      [
        "Reflect",
        "apply construct defineProperty deleteProperty get getOwnPropertyDescriptor getPrototypeOf has isExtensible ownKeys preventExtensions set setPrototypeOf",
        "",
      ],
    ] as const
  ).map(([intrinsic, own, prototype]) => [
    intrinsic,
    {
      own: own.split(" ").filter((n) => n !== ""),
      prototype: prototype.split(" ").filter((n) => n !== ""),
    },
  ]),
);

/**
 * `intrinsic-read` (DEC-SHAVE-INTRINSIC-READ-001): `I.name` or `I.prototype.name`, written with dots
 * (no computed key, no `?.`), where `name` is one of `INTRINSIC_DATA_PROPERTIES[I]` and the module
 * binds or assigns `I` nowhere. Reading a data property of an unmodified realm's intrinsic runs no
 * code. Any other chain, key or name stays an effect.
 */
function intrinsicRead(e: Node, names: Names): boolean {
  if (!ruleOn("intrinsic-read") || names.intrinsicsBound === undefined) return false;
  if (!Node.isPropertyAccessExpression(e) || e.hasQuestionDotToken()) return false;
  const name = e.getName();
  let obj = e.getExpression();
  let onPrototype = false;
  if (Node.isPropertyAccessExpression(obj)) {
    if (obj.hasQuestionDotToken() || obj.getName() !== "prototype") return false;
    onPrototype = true;
    obj = obj.getExpression();
  }
  if (!Node.isIdentifier(obj)) return false;
  const intrinsic = obj.getText();
  const props = Object.hasOwn(INTRINSIC_DATA_PROPERTIES, intrinsic)
    ? INTRINSIC_DATA_PROPERTIES[intrinsic]
    : undefined;
  if (props === undefined || names.has(intrinsic) || names.intrinsicsBound.has(intrinsic))
    return false;
  return (onPrototype ? props.prototype : props.own).includes(name);
}

/**
 * The intrinsics' names a file binds or assigns anywhere (DEC-SHAVE-INTRINSIC-READ-001): as a
 * declaration's or parameter's name in any scope, an import, a destructured name, or the target of
 * an assignment or update. Conservative: a name bound in an inner scope counts too.
 */
export function intrinsicsBoundIn(
  sf: Node,
  names: ReadonlySet<string> = new Set(Object.keys(INTRINSIC_DATA_PROPERTIES)),
): Set<string> {
  const out = new Set<string>();
  for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const text = id.getText();
    if (!names.has(text)) continue;
    const parent = id.getParent();
    if (parent === undefined) continue;
    // A property's name or a member read's name is not the binding.
    if (
      (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) ||
      (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) ||
      Node.isMethodDeclaration(parent) ||
      Node.isPropertyDeclaration(parent) ||
      Node.isGetAccessorDeclaration(parent) ||
      Node.isSetAccessorDeclaration(parent) ||
      Node.isPropertySignature(parent) ||
      Node.isMethodSignature(parent)
    )
      continue;
    const named = (parent as Node & { getNameNode?(): Node | undefined }).getNameNode?.();
    const bound =
      named === id ||
      Node.isShorthandPropertyAssignment(parent) ||
      Node.isImportSpecifier(parent) ||
      Node.isImportClause(parent) ||
      Node.isNamespaceImport(parent) ||
      (Node.isBinaryExpression(parent) &&
        parent.getLeft() === id &&
        parent.getOperatorToken().getKind() >= SyntaxKind.FirstAssignment &&
        parent.getOperatorToken().getKind() <= SyntaxKind.LastAssignment) ||
      ((Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) &&
        [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(
          parent.getOperatorToken(),
        )) ||
      // `[Object] = …`, `({ x: Object } = …)`: an assignment pattern's target.
      Node.isArrayLiteralExpression(parent) ||
      (Node.isPropertyAssignment(parent) && parent.getInitializer() === id);
    if (bound) out.add(text);
  }
  return out;
}

/**
 * A built-in on literals or the module's own constants (#2128), which runs no code of the program's
 * and writes nothing another module sees: `new Set(<array literal>)` and `Object.keys(<own literal,
 * or a clean module's data property>)`, the two the held-out census kept.
 */
function pureBuiltin(e: Node, names: Names): boolean {
  if (Node.isNewExpression(e)) {
    const args = e.getArguments() ?? [];
    if (isGlobal(e.getExpression(), "Set", names))
      return (
        ruleOn("new-set") &&
        (args.length === 0 ||
          (args.length === 1 &&
            Node.isArrayLiteralExpression(args[0] as Node) &&
            pureExpression(args[0] as Node, names)))
      );
    return false;
  }
  if (!Node.isCallExpression(e)) return false;
  const callee = e.getExpression();
  const args = e.getArguments();
  if (!Node.isPropertyAccessExpression(callee)) return false;
  const recv = callee.getExpression();
  // `Object.keys(o)`: an own literal, or a data property of a clean module's exports (an object a
  // module with no accessor or proxy made). Listing an ordinary object's keys runs no code.
  if (callee.getName() === "keys" && isGlobal(recv, "Object", names)) {
    if (!ruleOn("object-keys")) return false;
    const [a, ...more] = args;
    if (a === undefined || more.length > 0) return false;
    if (Node.isIdentifier(a)) return names.literals?.has(a.getText()) === true;
    return (
      Node.isPropertyAccessExpression(a) &&
      Node.isIdentifier(a.getExpression()) &&
      names.cleanObjects?.has(a.getExpression().getText()) === true
    );
  }
  return false;
}

function pureClass(c: Node, moduleNames: Names): boolean {
  if (!Node.isClassDeclaration(c) && !Node.isClassExpression(c)) return false;
  for (const h of c.getHeritageClauses())
    for (const t of h.getTypeNodes()) {
      const e = t.getExpression();
      if (!Node.isIdentifier(e) || !moduleNames.has(e.getText())) return false;
    }
  for (const m of c.getMembers()) {
    if (Node.isClassStaticBlockDeclaration(m)) return false;
    const name = (m as Node & { getNameNode?(): Node }).getNameNode?.();
    if (name !== undefined && Node.isComputedPropertyName(name)) return false;
    if (Node.isPropertyDeclaration(m) && m.isStatic() && m.getInitializer() !== undefined)
      return false;
  }
  return true;
}

/** The typed array constructors, by name, with their element sizes in bytes. */
const TYPED_ARRAYS: Readonly<Record<string, number>> = {
  Int8Array: 1,
  Uint8Array: 1,
  Uint8ClampedArray: 1,
  Int16Array: 2,
  Uint16Array: 2,
  Int32Array: 4,
  Uint32Array: 4,
  Float32Array: 4,
  Float64Array: 8,
  BigInt64Array: 8,
  BigUint64Array: 8,
};
/** The most elements a length or a literal may give: an allocation far below any engine's limit. */
const MAX_TYPED_LENGTH = 65536;

/** The constructor a `new` calls, where it is a typed array or DataView no part of the file rebinds. */
function typedCtor(e: Node, names: Names): string | undefined {
  if (!Node.isNewExpression(e)) return undefined;
  const callee = e.getExpression();
  if (!Node.isIdentifier(callee)) return undefined;
  const name = callee.getText();
  if (!Object.hasOwn(TYPED_ARRAYS, name) && name !== "DataView") return undefined;
  if (names.has(name) || names.typedBound === undefined || names.typedBound.has(name))
    return undefined;
  return name;
}

/** A number literal's value, with its sign. */
function numberLiteral(e: Node): number | undefined {
  if (Node.isParenthesizedExpression(e)) return numberLiteral(e.getExpression());
  if (Node.isNumericLiteral(e)) return e.getLiteralValue();
  if (
    Node.isPrefixUnaryExpression(e) &&
    e.getOperatorToken() === SyntaxKind.MinusToken &&
    Node.isNumericLiteral(e.getOperand())
  )
    return -(e.getOperand() as NumericLiteral).getLiteralValue();
  return undefined;
}

/**
 * The byte length of the buffer `e` reads, `<typed array>.buffer`: of a typed array this rule makes,
 * or of a module name bound to one. `buffer` is %TypedArray%.prototype's accessor, which runs no
 * code of the program's in an unmodified realm (DEC-SHAVE-INTRINSIC-READ-001 point 3).
 */
function bufferBytes(e: Node, names: Names): number | undefined {
  if (Node.isParenthesizedExpression(e)) return bufferBytes(e.getExpression(), names);
  if (!Node.isPropertyAccessExpression(e) || e.getName() !== "buffer") return undefined;
  return typedArrayBytes(e.getExpression(), names);
}

/**
 * `typed-arrays` (DEC-SHAVE-TYPED-ARRAYS-001): the byte length of the typed array `e` makes or names,
 * where making it runs no code and cannot throw: `new T(n)` of a non-negative integer literal,
 * `new T([…])` of number literals (BigInt literals for `BigInt64Array` and `BigUint64Array`), or
 * `new T(<typed array>.buffer)` whose length is a whole number of T's elements; or a module name a
 * statement before bound to one. Undefined otherwise.
 */
function typedArrayBytes(e: Node, names: Names): number | undefined {
  if (!ruleOn("typed-arrays")) return undefined;
  if (Node.isParenthesizedExpression(e)) return typedArrayBytes(e.getExpression(), names);
  if (Node.isIdentifier(e)) return names.typedArrays?.get(e.getText());
  const ctor = typedCtor(e, names);
  if (ctor === undefined || ctor === "DataView") return undefined;
  const size = TYPED_ARRAYS[ctor] as number;
  const args = (e as NewExpression).getArguments() ?? [];
  if (args.length !== 1) return args.length === 0 ? 0 : undefined;
  const a = args[0] as Node;
  const n = numberLiteral(a);
  if (n !== undefined)
    return Number.isInteger(n) && n >= 0 && n <= MAX_TYPED_LENGTH ? n * size : undefined;
  if (Node.isArrayLiteralExpression(a)) {
    const xs = a.getElements();
    const big = ctor.startsWith("Big");
    if (xs.length > MAX_TYPED_LENGTH) return undefined;
    const ok = xs.every((x) =>
      big
        ? Node.isBigIntLiteral(x) ||
          (Node.isPrefixUnaryExpression(x) &&
            x.getOperatorToken() === SyntaxKind.MinusToken &&
            Node.isBigIntLiteral(x.getOperand()))
        : !Node.isSpreadElement(x) && numberLiteral(x) !== undefined,
    );
    return ok ? xs.length * size : undefined;
  }
  const bytes = bufferBytes(a, names);
  return bytes !== undefined && bytes % size === 0 ? bytes : undefined;
}

/**
 * The rest of `typed-arrays`: a DataView of such a buffer (never throws), an element read off such
 * an array by a number literal (an integer-indexed read, no accessor and no prototype), and `===` or
 * `!==` of parts that run nothing (no conversion).
 */
/**
 * The language's constructors and namespaces an `intrinsic-paths` expression may start from
 * (DEC-SHAVE-INTRINSIC-PATHS-001): the ECMAScript intrinsics, never a host's.
 */
const PATH_ROOTS: readonly string[] = [
  "Object",
  "Symbol",
  "Function",
  "Array",
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "RegExp",
  "Error",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Promise",
  "ArrayBuffer",
  "DataView",
  ...Object.keys(TYPED_ARRAYS),
];
/** The well-known symbols, by their `Symbol` property's name. */
const WELL_KNOWN_SYMBOLS = new Set([
  "asyncIterator",
  "hasInstance",
  "isConcatSpreadable",
  "iterator",
  "match",
  "matchAll",
  "replace",
  "search",
  "species",
  "split",
  "toPrimitive",
  "toStringTag",
  "unscopables",
]);
/** A property descriptor's own data properties: reading one runs nothing. */
const DESCRIPTOR_FIELDS = new Set([
  "get",
  "set",
  "value",
  "writable",
  "enumerable",
  "configurable",
]);
/** What `intrinsicPath` computes: an intrinsic, a well-known symbol, or a fresh descriptor. */
type PathValue =
  | { readonly kind: "intrinsic"; readonly value: object }
  | { readonly kind: "symbol"; readonly value: symbol }
  | { readonly kind: "descriptor"; readonly value: PropertyDescriptor };

/**
 * `intrinsic-paths` (DEC-SHAVE-INTRINSIC-PATHS-001): the value `e` computes from the language's own
 * objects alone, in the shave's realm, which is unmodified as DEC-SHAVE-INTRINSIC-READ-001 assumes;
 * undefined where any step is not one of:
 * - a name of `PATH_ROOTS` the file binds or assigns nowhere;
 * - `C.prototype` of such a constructor (a data property that is neither writable nor configurable);
 * - `Symbol.<well-known>`;
 * - `Object.getPrototypeOf(x)` of an intrinsic, where the result is an object;
 * - `Object.getOwnPropertyDescriptor(x, Symbol.<well-known>)` of an intrinsic, where the property is
 *   there (so the descriptor is an object: a read off it cannot throw);
 * - a descriptor's own `get`, `set`, `value`, `writable`, `enumerable` or `configurable`.
 * None of them calls code of the program's: the objects are ordinary, so neither call meets a proxy.
 */
function intrinsicPath(e: Node, names: Names): PathValue | undefined {
  if (!ruleOn("intrinsic-paths") || names.pathsBound === undefined) return undefined;
  if (Node.isParenthesizedExpression(e) || Node.isAsExpression(e) || Node.isNonNullExpression(e))
    return intrinsicPath(e.getExpression(), names);
  const root = (x: Node, name: string): boolean =>
    Node.isIdentifier(x) &&
    x.getText() === name &&
    !names.has(name) &&
    !(names.pathsBound as ReadonlySet<string>).has(name);
  if (Node.isIdentifier(e)) {
    const name = e.getText();
    if (!PATH_ROOTS.includes(name) || !root(e, name)) return undefined;
    const value = (globalThis as Record<string, unknown>)[name];
    return typeof value === "function" || (typeof value === "object" && value !== null)
      ? { kind: "intrinsic", value }
      : undefined;
  }
  if (Node.isPropertyAccessExpression(e)) {
    if (e.hasQuestionDotToken()) return undefined;
    const name = e.getName();
    if (root(e.getExpression(), "Symbol") && WELL_KNOWN_SYMBOLS.has(name))
      return {
        kind: "symbol",
        value: (Symbol as unknown as Record<string, symbol>)[name] as symbol,
      };
    const of = intrinsicPath(e.getExpression(), names);
    if (of?.kind === "descriptor")
      return DESCRIPTOR_FIELDS.has(name) && Object.hasOwn(of.value, name)
        ? asPath((of.value as Record<string, unknown>)[name])
        : undefined;
    if (of?.kind !== "intrinsic" || name !== "prototype" || typeof of.value !== "function")
      return undefined;
    const d = Object.getOwnPropertyDescriptor(of.value, "prototype");
    return d !== undefined && "value" in d && d.writable === false && d.configurable === false
      ? asPath(d.value)
      : undefined;
  }
  if (Node.isCallExpression(e)) {
    const callee = e.getExpression();
    if (
      !Node.isPropertyAccessExpression(callee) ||
      callee.hasQuestionDotToken() ||
      !root(callee.getExpression(), "Object")
    )
      return undefined;
    const args = e.getArguments();
    // `{}`: a fresh ordinary object, whose prototype is Object.prototype and which owns nothing.
    const target =
      args[0] === undefined
        ? undefined
        : Node.isObjectLiteralExpression(args[0]) && args[0].getProperties().length === 0
          ? ({ kind: "intrinsic", value: {} } as const)
          : intrinsicPath(args[0], names);
    if (target?.kind !== "intrinsic") return undefined;
    if (callee.getName() === "getPrototypeOf" && args.length === 1) {
      const p = Object.getPrototypeOf(target.value) as unknown;
      return p === null ? undefined : asPath(p);
    }
    if (callee.getName() === "getOwnPropertyDescriptor" && args.length === 2) {
      const key = intrinsicPath(args[1] as Node, names);
      if (key?.kind !== "symbol") return undefined;
      const d = Object.getOwnPropertyDescriptor(target.value, key.value);
      return d === undefined ? undefined : { kind: "descriptor", value: d };
    }
  }
  return undefined;
}

/** A value read from an intrinsic, as an intrinsic where it is an object; undefined otherwise. */
function asPath(v: unknown): PathValue | undefined {
  return typeof v === "function" || (typeof v === "object" && v !== null)
    ? { kind: "intrinsic", value: v }
    : undefined;
}

/** `intrinsic-paths`: `e` computes an intrinsic, a well-known symbol or a descriptor, running nothing. */
function intrinsicPathPure(e: Node, names: Names): boolean {
  return intrinsicPath(e, names) !== undefined;
}

function typedArrayPure(e: Node, names: Names): boolean {
  if (!ruleOn("typed-arrays")) return false;
  if (typedArrayBytes(e, names) !== undefined && !Node.isIdentifier(e)) return true;
  if (typedCtor(e, names) === "DataView") {
    const args = (e as NewExpression).getArguments() ?? [];
    return args.length === 1 && bufferBytes(args[0] as Node, names) !== undefined;
  }
  if (Node.isElementAccessExpression(e)) {
    const k = e.getArgumentExpression();
    return (
      k !== undefined &&
      Node.isNumericLiteral(k) &&
      typedArrayBytes(e.getExpression(), names) !== undefined
    );
  }
  if (Node.isBinaryExpression(e)) {
    const op = e.getOperatorToken().getKind();
    return (
      (op === SyntaxKind.EqualsEqualsEqualsToken ||
        op === SyntaxKind.ExclamationEqualsEqualsToken) &&
      pureExpression(e.getLeft(), names) &&
      pureExpression(e.getRight(), names)
    );
  }
  return false;
}

/**
 * `literal-arithmetic` (DEC-SHAVE-LITERAL-OPERATORS-001): a Number made by operators from number
 * literals alone (`0x9e3779b1 | 0`, `-1 >>> 0`, `2 ** 32`). Every operand is a Number primitive, so
 * no conversion calls code and none throws. A BigInt literal (`1n | 0` throws), a name (its value
 * may be an object whose `valueOf` runs) and a string are refused.
 */
function numberOfLiterals(e: Node): boolean {
  if (Node.isParenthesizedExpression(e)) return numberOfLiterals(e.getExpression());
  if (Node.isNumericLiteral(e)) return true;
  if (Node.isPrefixUnaryExpression(e))
    return (
      [SyntaxKind.MinusToken, SyntaxKind.PlusToken, SyntaxKind.TildeToken].includes(
        e.getOperatorToken(),
      ) && numberOfLiterals(e.getOperand())
    );
  if (Node.isBinaryExpression(e))
    return (
      NUMBER_OPERATORS.has(e.getOperatorToken().getKind()) &&
      numberOfLiterals(e.getLeft()) &&
      numberOfLiterals(e.getRight())
    );
  return false;
}
/**
 * `new-regexp` (DEC-SHAVE-NEW-REGEXP-001): `new RegExp(p)` or `new RegExp(p, f)`, `RegExp` the
 * built-in (the file binds or assigns it nowhere), where `static-data` computes `p` and `f` as strings and the shave makes the RegExp of
 * them without a throw. It runs no code of the program's: a string argument has no `toString` to
 * call, and a valid pattern with valid flags does not throw.
 */
function newRegExpPure(given: Node, names: Names): boolean {
  if (!ruleOn("new-regexp") || !ruleOn("static-data")) return false;
  let e = given;
  while (Node.isParenthesizedExpression(e)) e = e.getExpression();
  if (!Node.isNewExpression(e)) return false;
  const callee = e.getExpression();
  const args = e.getArguments() ?? [];
  if (
    names.staticData === undefined ||
    names.globalsBound === undefined ||
    !Node.isIdentifier(callee) ||
    callee.getText() !== "RegExp" ||
    names.has("RegExp") ||
    names.pathsBound === undefined ||
    names.pathsBound.has("RegExp") ||
    args.length < 1 ||
    args.length > 2 ||
    args.some((a) => Node.isSpreadElement(a) || !readsOnlyBound(a, names))
  )
    return false;
  const scope = { moduleNames: names, data: names.staticData, globalsBound: names.globalsBound };
  const values = args.map((a) => staticValue(a, scope));
  if (values.some((v) => typeof v !== "string")) return false;
  try {
    new RegExp(values[0] as string, values[1] as string | undefined);
    return true;
  } catch {
    return false;
  }
}

/**
 * `fresh-iife` (DEC-SHAVE-FRESH-IIFE-001): `(() => { … })()` or `(function () { … })()`, with no
 * parameters and no arguments, whose body only makes functions and sets their `prototype`:
 * - `const|let C = function () { … }` or an arrow: a fresh function, whose body does not run;
 * - `C.prototype = Object.create(null)` or `= {}`, `C` such a function declared before (a data
 *   property of a fresh function, and no setter on its prototype chain), `Object` the built-in;
 * - last, `return C` of such a name, or `return`.
 * Nothing of the program's runs and nothing outside the call is written.
 */
function freshIifePure(given: Node, names: Names): boolean {
  if (!ruleOn("fresh-iife")) return false;
  const unwrap = (x: Node): Node => {
    let y = x;
    while (Node.isParenthesizedExpression(y)) y = y.getExpression();
    return y;
  };
  const e = unwrap(given);
  if (!Node.isCallExpression(e) || e.hasQuestionDotToken() || e.getArguments().length > 0)
    return false;
  const f = unwrap(e.getExpression());
  if (!Node.isArrowFunction(f) && !Node.isFunctionExpression(f)) return false;
  if (f.isAsync() || f.getParameters().length > 0) return false;
  if (Node.isFunctionExpression(f) && (f.isGenerator() || f.getName() !== undefined)) return false;
  const body = f.getBody();
  if (!Node.isBlock(body)) return false;
  const objectBuiltin =
    !names.has("Object") && names.globalsBound !== undefined && !names.globalsBound.has("Object");
  const made = new Set<string>();
  const statements = body.getStatements();
  for (const [i, st] of statements.entries()) {
    if (Node.isVariableStatement(st)) {
      for (const d of st.getDeclarations()) {
        const n = d.getNameNode();
        const init = d.getInitializer();
        if (!Node.isIdentifier(n) || made.has(n.getText()) || init === undefined) return false;
        const v = unwrap(init);
        if (!Node.isFunctionExpression(v) && !Node.isArrowFunction(v)) return false;
        made.add(n.getText());
      }
      continue;
    }
    if (Node.isExpressionStatement(st)) {
      const a = st.getExpression();
      if (!Node.isBinaryExpression(a) || a.getOperatorToken().getKind() !== SyntaxKind.EqualsToken)
        return false;
      const left = a.getLeft();
      if (
        !Node.isPropertyAccessExpression(left) ||
        left.hasQuestionDotToken() ||
        left.getName() !== "prototype" ||
        !Node.isIdentifier(left.getExpression()) ||
        !made.has(left.getExpression().getText())
      )
        return false;
      const right = unwrap(a.getRight());
      const emptyObject =
        Node.isObjectLiteralExpression(right) && right.getProperties().length === 0;
      const create = Node.isCallExpression(right) ? right.getExpression() : undefined;
      const nullObject =
        objectBuiltin &&
        Node.isCallExpression(right) &&
        !right.hasQuestionDotToken() &&
        create !== undefined &&
        Node.isPropertyAccessExpression(create) &&
        !create.hasQuestionDotToken() &&
        create.getName() === "create" &&
        Node.isIdentifier(create.getExpression()) &&
        create.getExpression().getText() === "Object" &&
        right.getArguments().length === 1 &&
        Node.isNullLiteral(right.getArguments()[0] as Node);
      if (!emptyObject && !nullObject) return false;
      continue;
    }
    if (Node.isReturnStatement(st) && i === statements.length - 1) {
      const r = st.getExpression();
      if (r === undefined || (Node.isIdentifier(r) && made.has(r.getText()))) continue;
      return false;
    }
    return false;
  }
  return true;
}

/** Whether every module name `e` reads is one a statement before it declares. */
function readsOnlyBound(e: Node, moduleNames: Names): boolean {
  const bound = moduleNames.bound;
  if (bound === undefined) return false;
  return e.getDescendantsOfKind(SyntaxKind.Identifier).every((id) => {
    const p = id.getParent();
    if (Node.isPropertyAccessExpression(p) && p.getNameNode() === id) return true;
    return !moduleNames.has(id.getText()) || bound.has(id.getText());
  });
}
const NUMBER_OPERATORS = new Set([
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.SlashToken,
  SyntaxKind.PercentToken,
  SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.BarToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.CaretToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.GreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
]);

function pureExpression(e: Node, moduleNames: Names): boolean {
  if (Node.isParenthesizedExpression(e)) return pureExpression(e.getExpression(), moduleNames);
  if (ruleOn("literal-arithmetic") && numberOfLiterals(e)) return true;
  if (typedArrayPure(e, moduleNames)) return true;
  if (intrinsicPathPure(e, moduleNames)) return true;
  // `conditional` (DEC-SHAVE-LITERAL-OPERATORS-001): `a ? b : c` of parts that run nothing. Testing
  // a value (ToBoolean) calls no code, whatever the value.
  // Each module name it reads must be bound by a statement before it.
  if (ruleOn("conditional") && Node.isConditionalExpression(e))
    return (
      readsOnlyBound(e, moduleNames) &&
      pureExpression(e.getCondition(), moduleNames) &&
      pureExpression(e.getWhenTrue(), moduleNames) &&
      pureExpression(e.getWhenFalse(), moduleNames)
    );
  // `void 0`: TypeScript's CommonJS header (`exports.a = exports.b = void 0`) (#2209).
  if (Node.isVoidExpression(e)) return pureExpression(e.getExpression(), moduleNames);
  // A data property of a module's exports that can have no accessor, or of a literal the module
  // made (#2128): reading it runs nothing.
  if (Node.isPropertyAccessExpression(e) || Node.isElementAccessExpression(e)) {
    if (intrinsicRead(e, moduleNames)) return true;
    const obj = e.getExpression();
    if (!Node.isIdentifier(obj)) return false;
    const key = Node.isElementAccessExpression(e) ? e.getArgumentExpression() : undefined;
    if (
      key !== undefined &&
      !(
        Node.isStringLiteral(key) ||
        Node.isNumericLiteral(key) ||
        stringValue(key, moduleNames) !== undefined
      )
    )
      return false;
    return (
      moduleNames.cleanObjects?.has(obj.getText()) === true ||
      moduleNames.literals?.has(obj.getText()) === true
    );
  }
  if (readerCall(e, moduleNames) !== undefined) return true;
  if (pureBuiltin(e, moduleNames)) return true;
  // A string the shave computes (`'(a)|' + '(b)'`, a RegExp's `.source`).
  if (stringValue(e, moduleNames) !== undefined) return true;
  // A call or `new` of a name shown to have no effect, with pure arguments (#2128).
  if (Node.isCallExpression(e) || Node.isNewExpression(e)) {
    const callee = e.getExpression();
    const known = Node.isNewExpression(e) ? moduleNames.news : moduleNames.calls;
    return (
      Node.isIdentifier(callee) &&
      known?.has(callee.getText()) === true &&
      (e.getArguments() ?? []).every(
        (a) => !Node.isSpreadElement(a) && pureExpression(a, moduleNames),
      )
    );
  }
  if (
    Node.isStringLiteral(e) ||
    Node.isNumericLiteral(e) ||
    Node.isNoSubstitutionTemplateLiteral(e) ||
    Node.isBigIntLiteral(e) ||
    Node.isRegularExpressionLiteral(e) ||
    Node.isTrueLiteral(e) ||
    Node.isFalseLiteral(e) ||
    Node.isNullLiteral(e)
  )
    return true;
  if (Node.isIdentifier(e)) return e.getText() === "undefined" || moduleNames.has(e.getText());
  if (Node.isPrefixUnaryExpression(e))
    return (
      (e.getOperatorToken() === SyntaxKind.MinusToken ||
        e.getOperatorToken() === SyntaxKind.PlusToken) &&
      (Node.isNumericLiteral(e.getOperand()) || Node.isBigIntLiteral(e.getOperand()))
    );
  if (Node.isFunctionExpression(e) || Node.isArrowFunction(e)) return true;
  if (Node.isClassExpression(e)) return pureClass(e, moduleNames);
  if (Node.isArrayLiteralExpression(e))
    return e.getElements().every((x) => !Node.isSpreadElement(x) && pureExpression(x, moduleNames));
  if (Node.isObjectLiteralExpression(e))
    return e.getProperties().every((p) => {
      const name = (p as Node & { getNameNode?(): Node }).getNameNode?.();
      if (name !== undefined && Node.isComputedPropertyName(name)) return false;
      if (Node.isPropertyAssignment(p)) {
        const init = p.getInitializer();
        return init !== undefined && pureExpression(init, moduleNames);
      }
      if (Node.isShorthandPropertyAssignment(p)) return moduleNames.has(p.getName());
      // Methods and accessors are defined, not run.
      return (
        Node.isMethodDeclaration(p) ||
        Node.isGetAccessorDeclaration(p) ||
        Node.isSetAccessorDeclaration(p)
      );
    });
  return false;
}

const decoder = new TextDecoder();
const canonicalText = (value: unknown): string =>
  decoder.decode(canonicalize(value as Parameters<typeof canonicalize>[0]));

/** The package module a relative specifier names from a module, if the package holds it. */
function resolveIn(
  from: string,
  specifier: string,
  modules: ReadonlyMap<string, ModuleSource>,
): ModuleSource | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const req = createRequire(from);
  // TypeScript names a sibling by the file it compiles to (`./x.js` for x.ts, NodeNext): the
  // package holds the source, so its `.ts`, `.mts` or `.cts` is the module (#1871: yakcc's own).
  const typescript = /\.(c|m)?js$/.test(specifier)
    ? [specifier.replace(/\.(c|m)?js$/, (_, k: string | undefined) => `.${k ?? ""}ts`)]
    : [];
  for (const s of [
    specifier,
    ...typescript,
    `${specifier}.js`,
    `${specifier}.ts`,
    `${specifier}/index.js`,
    `${specifier}/index.ts`,
  ]) {
    try {
      const m = modules.get(req.resolve(s));
      if (m !== undefined) return m;
    } catch {
      // Not this candidate.
    }
  }
  return undefined;
}

/**
 * The module of another package that a bare specifier names from a module (`require("ms")`, #1832):
 * resolved as Node resolves it from the requiring file, and named as a shave of that package names
 * its modules, `<name>@<version>/<file>` (the nearest package.json above the file that has a name).
 * A Node built-in, or a specifier that does not resolve here, is undefined.
 */
function foreignModuleId(from: string, specifier: string): string | undefined {
  return foreignModule(from, specifier)?.id;
}

/**
 * Whether Node runs a file as an ECMAScript module, so its `import` resolves a package by the
 * import conditions (#2128): `.mjs` and `.mts`; `.js`, which Node 22 reads as a module when it
 * imports or exports; and `.ts` in a package whose type is `module`. A `.ts` or `.cts` file of a
 * CommonJS package compiles its imports to `require`, and `.cjs` is CommonJS.
 */
function runsAsModule(file: string): boolean {
  if (/\.m[jt]s$/.test(file)) return true;
  if (/\.js$/.test(file)) return true;
  if (!/\.ts$/.test(file)) return false;
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const pj = join(dir, "package.json");
    if (existsSync(pj)) {
      try {
        return (JSON.parse(readFileSync(pj, "utf8")) as { type?: unknown }).type === "module";
      } catch {
        return false;
      }
    }
    if (dirname(dir) === dir) return false;
  }
}

/**
 * foreignModuleId's module, with the file it resolves to. An ECMAScript import (`esm`) of a package
 * resolves as Node's import does, by the package's import conditions, so a package that ships a
 * module build and a CommonJS one is read where the importer's Node reads it (#2128).
 */
function foreignModule(
  from: string,
  specifier: string,
  esm = false,
): { id: string; path: string } | undefined {
  if (specifier.startsWith(".") || specifier.startsWith("/") || isBuiltin(specifier))
    return undefined;
  let path: string;
  try {
    const imported = esm ? resolvePackageImport(specifier, from) : undefined;
    path =
      imported !== undefined && existsSync(imported)
        ? realpathSync(imported)
        : createRequire(from).resolve(specifier);
  } catch {
    return undefined;
  }
  if (!isAbsolute(path)) return undefined;
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const pj = join(dir, "package.json");
    if (existsSync(pj)) {
      try {
        const { name, version } = JSON.parse(readFileSync(pj, "utf8")) as {
          name?: unknown;
          version?: unknown;
        };
        if (typeof name === "string" && name !== "")
          return {
            id: `${typeof version === "string" ? `${name}@${version}` : name}/${relative(dir, path)}`,
            path,
          };
      } catch {
        // Not a package's manifest: look further up.
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** An ESM import's or re-export's source: the module's record id and the name it exports. */
export interface ModuleBindingRef {
  readonly module: string;
  /** The name the module exports, `default`, or `*` for its namespace. */
  readonly name: string;
}

/** An ESM import, in the order the module declares it (the order ESM runs the modules in). */
export interface ModuleImport extends ModuleBindingRef {
  readonly local: string;
}

/**
 * A module's ESM imports and exports (#1882), for its record: each import in the order it is
 * declared, its local name, the module and the name that module exports; each exported name, to the local binding it reads or a
 * re-export; and the modules `export *` re-exports. An import of a Node built-in names it as
 * `node:<name>`. An import or re-export whose specifier does not resolve to a module (relative within
 * the package, another package's, as `require`s are, or a built-in) is left out, and its name stays a
 * hole. A CommonJS module has none.
 */
export function esmBindings(
  m: ModuleSource,
  idOf: (specifier: string) => string | undefined,
  /**
   * Which imports of a TypeScript module run (import-elision.ts, #2348): a declaration that does not
   * run is neither imported nor requested, and a name it binds that no value reads is not imported.
   * Read from the module's file when not given; a JavaScript module's imports are as written.
   */
  elision: ImportElision | undefined = importElision(m.path, m.source),
): {
  imports: ModuleImport[];
  exports: Record<string, string | ModuleBindingRef>;
  exportStar: string[];
  /**
   * Every module it requests, imports, re-exports and side-effect imports alike, at its first
   * request in source order: the order ECMAScript runs them in (#1882). Undefined when one is not a
   * module the package resolves or a Node built-in: the order is then not known whole.
   */
  requests: string[] | undefined;
  /**
   * The imports a TypeScript module's compiler drops (#2348): each module and the names, how it was
   * decided (`assumed`: the compiler's default, with no tsconfig setting or compiled file to say).
   * Undefined when nothing written as a value import is dropped.
   */
  elided: { basis: ElisionBasis; dropped: { module: string; names: string[] }[] } | undefined;
} {
  const imports: ModuleImport[] = [];
  const dropped: { module: string; names: string[] }[] = [];
  let importIndex = -1;
  const exports: Record<string, string | ModuleBindingRef> = {};
  const exportStar: string[] = [];
  const requests: string[] = [];
  let requestsKnown = true;
  const request = (spec: string, id: string | undefined): void => {
    if (id !== undefined) {
      if (!requests.includes(id)) requests.push(id);
    } else if (!isBuiltin(spec)) requestsKnown = false;
  };
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("m.ts", m.source, {
    scriptKind: ScriptKind.TS,
  });
  for (const st of sf.getStatements()) {
    if (Node.isImportDeclaration(st)) {
      importIndex++;
      if (st.isTypeOnly()) continue;
      const spec = st.getModuleSpecifierValue();
      const resolved = idOf(spec);
      const decided = elision?.declarations[importIndex];
      if (decided !== undefined && !decided.runs) {
        const clause = st.getImportClause();
        const names = clause === undefined ? [] : boundLocals(clause);
        dropped.push({ module: resolved ?? spec, names });
        continue;
      }
      request(spec, resolved);
      // A Node built-in (`import crypto from "crypto"`, `import { randomFillSync } from "crypto"`):
      // named for emit as the host's module, `node:<name>` (#2128). It is the platform's, so it is
      // not among the modules the record requests.
      const id =
        resolved ??
        (isBuiltin(spec) && !spec.startsWith(".")
          ? `node:${spec.replace(/^node:/, "")}`
          : undefined);
      if (id === undefined) continue;
      const clause = st.getImportClause();
      // `import "./x.js"`: requested, binding nothing.
      if (clause === undefined) continue;
      // A name the compiler drops (no value reads it) is not imported (#2348).
      const unread: string[] = [];
      const keep = (local: string): boolean => {
        if (decided === undefined || decided.locals.has(local)) return true;
        unread.push(local);
        return false;
      };
      const d = clause.getDefaultImport();
      if (d !== undefined && keep(d.getText()))
        imports.push({ local: d.getText(), module: id, name: "default" });
      const ns = clause.getNamespaceImport();
      if (ns !== undefined && keep(ns.getText()))
        imports.push({ local: ns.getText(), module: id, name: "*" });
      for (const el of clause.getNamedImports()) {
        if (el.isTypeOnly()) continue;
        const local = (el.getAliasNode() ?? el.getNameNode()).getText();
        if (!keep(local)) continue;
        imports.push({ local, module: id, name: el.getNameNode().getText() });
      }
      if (unread.length > 0) dropped.push({ module: id, names: unread });
    } else if (Node.isExportDeclaration(st)) {
      if (st.isTypeOnly()) continue;
      const spec = st.getModuleSpecifierValue();
      const id = spec !== undefined ? idOf(spec) : undefined;
      if (spec !== undefined) request(spec, id);
      if (spec !== undefined && id === undefined) continue;
      const ns = st.getNamespaceExport();
      if (ns !== undefined && id !== undefined) {
        exports[ns.getName()] = { module: id, name: "*" };
        continue;
      }
      const named = st.getNamedExports();
      if (named.length === 0) {
        if (id !== undefined && !st.hasNamedExports()) exportStar.push(id);
        continue;
      }
      for (const el of named) {
        if (el.isTypeOnly()) continue;
        const local = el.getNameNode().getText();
        const as = el.getAliasNode()?.getText() ?? local;
        exports[as] = id !== undefined ? { module: id, name: local } : local;
      }
    } else if (Node.isExportAssignment(st)) {
      // `export default x` exports the binding x; `export default <expression>` exports the
      // value its statement binds to `default` (#2128): without the entry the module reads as
      // CommonJS, and an import of its default gets the exports object.
      if (!st.isExportEquals())
        exports.default = Node.isIdentifier(st.getExpression())
          ? st.getExpression().getText()
          : "default";
    } else if (
      (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) &&
      st.hasExportKeyword()
    ) {
      // An anonymous `export default function () {}` is bound to `default`, as an expression is.
      const name = st.getName() ?? (st.hasDefaultKeyword() ? "default" : undefined);
      if (name !== undefined) exports[st.hasDefaultKeyword() ? "default" : name] = name;
    } else if (Node.isVariableStatement(st) && st.hasExportKeyword()) {
      for (const d of st.getDeclarations()) {
        const n = d.getNameNode();
        if (Node.isIdentifier(n)) exports[n.getText()] = n.getText();
      }
    }
  }
  return {
    imports,
    exports,
    exportStar,
    requests: requestsKnown ? requests : undefined,
    elided:
      elision !== undefined && dropped.length > 0 ? { basis: elision.basis, dropped } : undefined,
  };
}

/** The value names an import clause binds (a type-only specifier's left out). */
function boundLocals(clause: ImportClause): string[] {
  if (clause.isTypeOnly()) return [];
  const out: string[] = [];
  const d = clause.getDefaultImport();
  if (d !== undefined) out.push(d.getText());
  const ns = clause.getNamespaceImport();
  if (ns !== undefined) out.push(ns.getText());
  for (const el of clause.getNamedImports())
    if (!el.isTypeOnly()) out.push((el.getAliasNode() ?? el.getNameNode()).getText());
  return out;
}

/**
 * The local names a module's functions assign, by any assignment or update (#1882): an export bound
 * to one of them is a binding that can change after the module has run. Read conservatively: a name
 * assigned in any function counts, shadowed or not (an IIFE's included).
 */
function assignedNames(source: string): Set<string> {
  const out = new Set<string>();
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("m.ts", source, {
    scriptKind: ScriptKind.TS,
  });
  // Only an assignment in a function can run after the module has: one in the module's own
  // statements (TypeScript's `util || (util = {})` for a namespace) is done when an import reads it.
  const inFunction = (n: Node): boolean =>
    n.getFirstAncestor(
      (a) =>
        Node.isFunctionDeclaration(a) ||
        Node.isFunctionExpression(a) ||
        Node.isArrowFunction(a) ||
        Node.isMethodDeclaration(a) ||
        Node.isConstructorDeclaration(a) ||
        Node.isGetAccessorDeclaration(a) ||
        Node.isSetAccessorDeclaration(a) ||
        Node.isClassStaticBlockDeclaration(a),
    ) !== undefined;
  // A name a function declares for itself (a parameter, its own `let`, a nested function), which a
  // minifier reuses freely (`let c` inside a function of a module that exports its own `c`), is not
  // the module's binding: an assignment to it changes nothing an import reads (#2348). Only a name
  // that resolves to one of the module's top-level declarations, or that resolves to nothing, counts.
  const checker = sf.getProject().getTypeChecker().compilerObject;
  const moduleLevel = (id: Node): boolean => {
    // `({ x } = o)` writes the variable `x`, which the shorthand's value symbol is, not its own.
    const parent = id.getParent();
    const symbol =
      parent !== undefined &&
      Node.isShorthandPropertyAssignment(parent) &&
      parent.getNameNode() === id
        ? checker.getShorthandAssignmentValueSymbol(parent.compilerNode)
        : id.getSymbol()?.compilerSymbol;
    const decls = symbol?.getDeclarations() ?? [];
    if (decls.length === 0) return true;
    return decls.some((d) => {
      if (d.getSourceFile() !== sf.compilerNode) return true;
      if (ts.isParameter(d)) return false;
      let inBlock = false;
      for (let a = d.parent; a !== undefined && !ts.isSourceFile(a); a = a.parent) {
        if (ts.isFunctionLike(a) || ts.isClassStaticBlockDeclaration(a)) return false;
        if (ts.isBlock(a)) inBlock = true;
      }
      // A `let`, `const` or class in a block of the module's own statements is that block's.
      const blockScoped =
        ts.isClassDeclaration(d) ||
        (ts.isVariableDeclaration(d) &&
          ts.isVariableDeclarationList(d.parent) &&
          (d.parent.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0);
      return !(blockScoped && inBlock);
    });
  };
  const add = (id: Node): void => {
    if (moduleLevel(id)) out.add(id.getText());
  };
  const targets = (n: Node): void => {
    if (!inFunction(n)) return;
    if (Node.isIdentifier(n)) add(n);
    else if (Node.isObjectLiteralExpression(n) || Node.isArrayLiteralExpression(n))
      for (const d of n.getDescendants()) if (Node.isIdentifier(d)) add(d);
  };
  sf.forEachDescendant((n) => {
    if (Node.isBinaryExpression(n)) {
      const op = n.getOperatorToken().getText();
      if (/^(=|[-+*/%&|^]=|\*\*=|<<=|>>>?=|&&=|\|\|=|\?\?=)$/.test(op)) targets(n.getLeft());
    } else if (Node.isPrefixUnaryExpression(n) || Node.isPostfixUnaryExpression(n)) {
      const t = n.getOperatorToken();
      if (t === SyntaxKind.PlusPlusToken || t === SyntaxKind.MinusMinusToken)
        targets(n.getOperand());
    } else if (Node.isForInStatement(n) || Node.isForOfStatement(n)) {
      const init = n.getInitializer();
      if (!Node.isVariableDeclarationList(init)) targets(init);
    }
  });
  return out;
}

/**
 * The name of an ESM module's one function, for a file that lifts as that function: the local
 * binding its one export names. Undefined when the module neither imports nor exports by ESM, or
 * exports other than one binding.
 */
function soleFunctionName(esm: ReturnType<typeof esmBindings>): string | undefined {
  if (esm.imports.length === 0 && Object.keys(esm.exports).length === 0) return undefined;
  const locals = [...new Set(Object.values(esm.exports))];
  const [only, ...rest] = locals;
  return rest.length === 0 && typeof only === "string" && esm.exportStar.length === 0
    ? only
    : undefined;
}

/**
 * Each module stored whole: its source as one atom of statements, under its own contract, and its
 * module record (`id` `<pkg>/<file>`; `requires` the specifiers the package resolves). A module the
 * lifter does not give as statements (one that lifts as a single function), or whose contract
 * cannot be derived, is left out.
 */
export function moduleImplementations(
  pkg: string,
  sources: readonly ModuleSource[],
  /** The package's directory: a JSON file a module requires from inside it is a module too. */
  root?: string,
  /**
   * Store each module's top-level statements as atoms of their own (#1958), for emit to keep only
   * what a root reaches. Off by default until emit reads multi-statement records.
   */
  options: {
    readonly split?: boolean;
    /**
     * A root's signature as its package declares it, by root id (`<file>#<name>`): the statement
     * that defines it is lifted with those types (DEC-SHAVE-DECLARED-TYPES-001).
     */
    readonly declaredOf?: (id: string) => DeclaredSignature | undefined;
  } = {},
): ModuleImplementation[] {
  const modules = root !== undefined ? [...sources, ...requiredJson(sources, root)] : sources;
  const byPath = new Map(modules.map((m) => [m.path, m]));
  // Each module's ESM bindings, by record id, with the names it assigns (#1882): an import of an
  // export whose binding changes after its module has run is a live binding the receiver and emit
  // cannot read yet, so it is left out and its name stays a hole (refuse, do not guess).
  const resolveFrom = (from: string, spec: string): { id: string; path: string } | undefined => {
    const target = resolveIn(from, spec, byPath);
    return target !== undefined
      ? { id: `${pkg}/${target.file}`, path: target.path }
      : foreignModule(from, spec, runsAsModule(from));
  };
  const esmById = new Map<string, { esm: ReturnType<typeof esmBindings>; assigned: Set<string> }>();
  const esmOf = (id: string, path: string, source?: string) => {
    let known = esmById.get(id);
    if (known === undefined) {
      let text = source;
      if (text === undefined)
        try {
          text = readFileSync(path, "utf8");
        } catch {
          return undefined;
        }
      try {
        known = {
          esm: esmBindings({ file: id, path, source: text }, (sp) => resolveFrom(path, sp)?.id),
          assigned: assignedNames(text),
        };
      } catch {
        return undefined;
      }
      esmById.set(id, known);
    }
    return known;
  };
  const pathOfId = new Map<string, string>();
  for (const m of modules) pathOfId.set(`${pkg}/${m.file}`, m.path);
  /** Whether a module's export of a name is a binding that never changes once the module has run. */
  const settled = (id: string, name: string, depth = 0): boolean => {
    const path = pathOfId.get(id);
    const own = modules.find((x) => x.path === path);
    const known = path !== undefined ? esmOf(id, path, own?.source) : esmById.get(id);
    if (known === undefined || depth > 32) return false;
    const { esm, assigned } = known;
    if (name === "*")
      return [...Object.keys(esm.exports), ...esm.exportStar].every((n) =>
        esm.exportStar.includes(n) ? settled(n, "*", depth + 1) : settled(id, n, depth + 1),
      );
    // Its own keys only: an import named `toString` read the prototype's method (#1667).
    const bound = Object.hasOwn(esm.exports, name) ? esm.exports[name] : undefined;
    if (typeof bound === "string") return !assigned.has(bound);
    if (bound !== undefined) return settled(bound.module, bound.name, depth + 1);
    // A CommonJS module (no ESM exports): its module.exports, read as an object, is the import.
    if (Object.keys(esm.exports).length === 0 && esm.exportStar.length === 0) return true;
    return esm.exportStar.some((star) => settled(star, name, depth + 1));
  };
  // What the package's ES modules' exports are shown to do (DEC-SHAVE-ES-PURITY-001): from their
  // own sources, a module of another package not read.
  const purity = esPurity(
    (id) => {
      const path = pathOfId.get(id);
      return path === undefined ? undefined : modules.find((x) => x.path === path)?.source;
    },
    (id) => {
      const path = pathOfId.get(id);
      if (path === undefined) return undefined;
      return esmOf(id, path, modules.find((x) => x.path === path)?.source)?.esm;
    },
  );
  const out: ModuleImplementation[] = [];
  /** The ESM imports of each module that is its one function, by its index in `out`. */
  const soleFunctionImports = new Map<number, ReturnType<typeof esmBindings>["imports"]>();
  for (const file of modules) {
    // A UMD build is stored as the module CommonJS runs: its factory's body (#1832).
    const umd = umdFactoryModule(file.source) ?? iifeModule(file.source);
    const m = umd !== undefined ? { ...file, source: umd } : file;
    let spec: ReturnType<typeof contractOf>;
    try {
      spec = contractOf(m.source);
    } catch {
      continue;
    }
    const hash = specHash(spec);
    const row = ducImplementationOf(m.source, hash, null, spec);
    if (row === undefined) continue;
    const graph = unpackGraph({
      formatVersion: row.formatVersion,
      structure: row.structure,
      links: row.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
    });
    const idOf = (spec: string): string | undefined => {
      const target = resolveIn(m.path, spec, byPath);
      return target !== undefined ? `${pkg}/${target.file}` : foreignModuleId(m.path, spec);
    };
    // ESM (#1882): the names the module imports, from where, and what it exports. A file's atoms
    // link an imported name to this module's atom, as they link a name a `require` binds; the
    // record says which module's binding it reads.
    // Another package's module is read where Node resolves it, to see what it exports.
    const all = esmBindings(m, (spec) => {
      const r = resolveFrom(m.path, spec);
      if (r !== undefined && !pathOfId.has(r.id)) esmOf(r.id, r.path);
      return r?.id;
    });
    const esm = {
      ...all,
      imports: all.imports.filter((i) => i.module.startsWith("node:") || settled(i.module, i.name)),
    };
    // A file that lifts as its one function (its imports run nothing of their own) is a module of
    // one function statement when it imports or exports by ESM: the record its imports need.
    const fnName = declaredNamesOf(graph) === undefined ? soleFunctionName(esm) : undefined;
    const declares = declaredNamesOf(graph) ?? (fnName !== undefined ? [fnName] : undefined);
    if (declares === undefined) continue;
    const requires: Record<string, string> = {};
    for (const s of requireSpecifiers(graph)) {
      if (s === null) continue;
      const id = idOf(s);
      if (id !== undefined) requires[s] = id;
    }
    // Split into its statements (#1958), when asked. An ES module's imported names are its record's
    // (#2128): a statement reads them free, and emit binds them as the record's imports say.
    const isEsModule =
      esm.imports.length > 0 ||
      Object.keys(esm.exports).length > 0 ||
      esm.exportStar.length > 0 ||
      (esm.requests?.length ?? 0) > 0;
    const split =
      options.split === true && fnName === undefined
        ? splitStatements(
            m.source,
            isEsModule,
            isEsModule ? purity.namesFor(`${pkg}/${m.file}`) : undefined,
            (spec) => {
              const target = resolveIn(m.path, spec, byPath);
              return target !== undefined && exportsHaveNoAccessor(target.source);
            },
            options.declaredOf !== undefined
              ? (name) => options.declaredOf?.(`${m.file}#${name}`)
              : undefined,
          )
        : undefined;
    const alias = split !== undefined ? exportsAliasOf(m.source) : undefined;
    const text = canonicalText({
      id: `${pkg}/${m.file}`,
      ...(alias !== undefined ? { exportsAlias: alias } : {}),
      statements:
        split !== undefined
          ? split.map((p) => ({
              specHash: p.row.specHash,
              identity: p.row.graphIdentity,
              kind: p.kind,
              declares: p.declares,
              reads: p.reads,
              effect: p.effect,
              ...(p.runs.length > 0 ? { runs: p.runs } : {}),
              ...(p.writes.length > 0 ? { writes: p.writes } : {}),
              ...(p.inert === true ? { inert: true } : {}),
            }))
          : [
              {
                specHash: hash,
                identity: row.graphIdentity,
                kind: fnName !== undefined ? "function" : "statement",
                declares,
              },
            ],
      requires,
      ...(esm.imports.length > 0 ? { imports: esm.imports } : {}),
      ...(Object.keys(esm.exports).length > 0 ? { exports: esm.exports } : {}),
      ...(esm.exportStar.length > 0 ? { exportStar: esm.exportStar } : {}),
      ...(esm.requests !== undefined && esm.requests.length > 0 ? { requests: esm.requests } : {}),
      ...(esm.elided !== undefined ? { importElision: esm.elided } : {}),
    });
    // Sloppy-mode source (#2348): each atom that does something whose meaning differs by mode is
    // marked with why, for the emit to refuse.
    const context = runsStrict(m.source, m.file) ? undefined : sloppyContextOf(m.source);
    const sloppyOf = (text: string): { sloppy?: string } => {
      if (context === undefined) return {};
      const why = sloppyReason(text, context);
      return why !== undefined ? { sloppy: why } : {};
    };
    out.push({
      file: m.file,
      ...(context !== undefined ? { sloppy: context } : {}),
      row: {
        ...row,
        specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
        ...sloppyOf(m.source),
      },
      // What the file's atoms link to this module: the names it declares, and those it imports.
      declares: [
        ...declares,
        ...esm.imports.map((i) => i.local).filter((n) => !declares.includes(n)),
      ],
      record: { moduleRoot: recordRoot(text), record: text },
      ...(split !== undefined
        ? {
            parts: split.map((p) => ({ ...p.row, ...sloppyOf(p.text) })),
            declaredBy: new Map(
              split.flatMap((p) => p.declares.map((d) => [d, p.row.specHash] as const)),
            ),
          }
        : {}),
    });
    if (fnName !== undefined) soleFunctionImports.set(out.length - 1, esm.imports);
  }
  // A module that is its one function (#2128): its atom is the function's, so a name it imports,
  // linked to its own module, is a link to the function itself, and emit cannot read the import
  // through the module (it is no module of statements). Where the name is another such module's
  // one function (date-fns's ES build: `import { toDate } from "./toDate.js"`), it links to that
  // function's atom. Any other import keeps its module's link, read through its record (#1882).
  const byId = new Map<string, number>(out.map((o, i) => [`${pkg}/${o.file}`, i]));
  for (const [i, imports] of soleFunctionImports) {
    const m = out[i] as ModuleImplementation;
    const links = new Map(m.declaredBy ?? []);
    for (const imp of imports) {
      const at = byId.get(imp.module);
      const target = at !== undefined ? out[at] : undefined;
      if (target === undefined || at === undefined || !soleFunctionImports.has(at)) continue;
      if (target.declares[0] === imp.name) links.set(imp.local, target.row.specHash);
    }
    if (links.size > 0) out[i] = { ...m, declaredBy: links };
  }
  return out;
}

/**
 * The JSON files the modules require by a relative specifier, inside `root`, each as the module
 * CommonJS makes of it (DEC-SHAVE-MODULE-ATOMS-001).
 */
function requiredJson(modules: readonly ModuleSource[], root: string): ModuleSource[] {
  const held = new Set(modules.map((m) => m.path));
  const out = new Map<string, ModuleSource>();
  for (const m of modules) {
    let specifiers: (string | null)[];
    try {
      specifiers = requireSpecifiers(liftAtom(m.source));
    } catch {
      continue;
    }
    for (const s of specifiers) {
      if (s === null || !s.startsWith(".")) continue;
      let path: string;
      try {
        path = createRequire(m.path).resolve(s);
      } catch {
        continue;
      }
      // What Node resolves the specifier to, with or without its extension (#2128:
      // babel-register's `require("../../package")` is its package.json).
      if (!path.endsWith(".json")) continue;
      const file = relative(root, path);
      if (held.has(path) || out.has(path) || file.startsWith(`..${sep}`) || file === "..") continue;
      let text: string;
      try {
        text = readFileSync(path, "utf8");
        JSON.parse(text);
      } catch {
        continue;
      }
      out.set(path, {
        file,
        path,
        source: `module.exports = JSON.parse(${JSON.stringify(text)});\n`,
      });
    }
  }
  return [...out.values()];
}

/**
 * Each named definition's whole graph, under its own contract, linked to the contracts of the
 * named definitions it calls, and (DEC-SHAVE-MODULE-ATOMS-001) a name its module declares to its
 * module's atom. Definitions the lifter, or the intent extraction, refuses are left out.
 */
/**
 * A definition assigned to an object's property (`bcrypt.compareSync = function (s, hash) {…}`, a
 * root of root-names' property definitions) as the binding of its value: `const compareSync =
 * function (s, hash) {…};` (#1832). The root is the function: lifted as the assignment, its graph
 * was a statement that sets a property of a name it does not bind, which emits as neither the
 * function nor an export. The function reads its object and the module's other names through
 * their links to the module, as any definition of the module does. One that reads its own `this`
 * (the object, when called as its method) keeps the assignment (refuse, do not guess).
 */
export function propertyRootSource(source: string, name: string): string | undefined {
  // A member of an exported object literal (#2348): `add: function add(a, b) {…}`, `sub: (a, b) =>
  // …`, or a method `mul(a, b) {…}`, bound to its key as the object binds it.
  if (new RegExp(`^\\s*(?:async\\s+)?(?:${name}|"${name}"|'${name}')\\s*[:(]`).test(source))
    return memberRootSource(source, name);
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("root.js", source, {
    scriptKind: ScriptKind.JS,
  });
  const statements = sf.getStatements();
  const [st] = statements;
  if (statements.length !== 1 || st === undefined) return undefined;
  // TypeScript's inline helper (#2348), a root only where root-names found its binding certainly
  // the function: `var __x = function …;`.
  if (Node.isVariableStatement(st)) {
    const [d, ...more] = st.getDeclarations();
    if (d === undefined || more.length > 0 || d.getName() !== name) return undefined;
    const fn = helperFunctionOf(
      d.getInitializer()?.compilerNode as ts.Expression | undefined,
      name,
    );
    return fn === undefined ? undefined : `var ${name} = ${fn.getText()};\n`;
  }
  if (!Node.isExpressionStatement(st)) return undefined;
  const e = st.getExpression();
  if (!Node.isBinaryExpression(e) || e.getOperatorToken().getKind() !== SyntaxKind.EqualsToken)
    return undefined;
  const lhs = e.getLeft();
  const rhs = e.getRight();
  // `o.name = …`, or a default export (`exports.default = function …`) named after its file or
  // function (NAMES_VERSION 6): `default` itself is no binding.
  if (
    !Node.isPropertyAccessExpression(lhs) ||
    (lhs.getName() !== name && lhs.getName() !== "default")
  )
    return undefined;
  if (!Node.isIdentifier(lhs.getExpression())) return undefined;
  // Babel's `exports.default = { … }` of plain properties (a preset), named after its file
  // (NAMES_VERSION 6): the value, made as the module makes it.
  if (
    Node.isObjectLiteralExpression(rhs) &&
    lhs.getName() === "default" &&
    rhs
      .getProperties()
      .every(
        (p) =>
          (Node.isPropertyAssignment(p) && !Node.isComputedPropertyName(p.getNameNode())) ||
          Node.isShorthandPropertyAssignment(p),
      )
  )
    return `const ${name} = ${rhs.getText()};\n`;
  if (!Node.isFunctionExpression(rhs) && !Node.isArrowFunction(rhs)) return undefined;
  // `this` at the function's own level: a nested function's or class's is its own.
  let readsThis = false;
  const visit = (n: Node): void => {
    if (readsThis) return;
    if (Node.isFunctionDeclaration(n) || Node.isFunctionExpression(n) || Node.isClassDeclaration(n))
      return;
    if (Node.isClassExpression(n) || Node.isMethodDeclaration(n)) return;
    if (n.getKind() === SyntaxKind.ThisKeyword) {
      readsThis = true;
      return;
    }
    n.forEachChild(visit);
  };
  if (Node.isFunctionExpression(rhs)) {
    // Its own name, if it has one, is bound inside it only; the binding gives the same name.
    const own = rhs.getName();
    if (own !== undefined && own !== name) return undefined;
  }
  // An arrow's `this` is its definition's surroundings', which the binding changes as well.
  const body = rhs.getBody();
  if (body !== undefined) visit(body);
  if (readsThis) return undefined;
  return `const ${name} = ${rhs.getText()};\n`;
}

/**
 * A function member of an object literal as the binding of its key (#2348): a function expression
 * or an arrow as written (`const add = function add(a, b) {…};`), a method as the arrow it is
 * equal to (`const mul = (a, b) => {…};`: neither is a constructor nor has a `prototype`, and
 * root-names takes a method only where it reads none of `this`, `super`, `arguments` and
 * `new.target`, and is no generator). Undefined for anything else.
 */
function memberRootSource(source: string, name: string): string | undefined {
  const text = `({\n${source}\n});`;
  const sf = ts.createSourceFile("member.js", text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const [st, ...more] = sf.statements;
  if (st === undefined || more.length > 0 || !ts.isExpressionStatement(st)) return undefined;
  let e: ts.Expression = st.expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isObjectLiteralExpression(e) || e.properties.length !== 1) return undefined;
  const [p] = e.properties;
  if (p === undefined || p.name === undefined) return undefined;
  if (!(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) || p.name.text !== name)
    return undefined;
  if (ts.isPropertyAssignment(p)) {
    const fn = p.initializer;
    if (!ts.isFunctionExpression(fn) && !ts.isArrowFunction(fn)) return undefined;
    if (ts.isFunctionExpression(fn) && fn.name !== undefined && fn.name.text !== name)
      return undefined;
    return `const ${name} = ${fn.getText(sf)};\n`;
  }
  if (ts.isMethodDeclaration(p) && p.body !== undefined && !p.asteriskToken) {
    const async = p.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
    const params = p.parameters.map((x) => x.getText(sf)).join(", ");
    return `const ${name} = ${async}(${params}) => ${p.body.getText(sf)};\n`;
  }
  return undefined;
}

export function rootImplementations(
  defs: readonly NamedSource[],
  modules: readonly Pick<
    ModuleImplementation,
    "file" | "row" | "declares" | "declaredBy" | "sloppy"
  >[] = [],
  /**
   * For a file with no module here (#2348): its bindings where it runs sloppy, null where it runs
   * strict. Its module's `sloppy` otherwise. Unknown, a root is not marked.
   */
  sloppyOf?: (file: string) => SloppyContext | null | undefined,
  /**
   * A root's signature as its package declares it (DEC-SHAVE-DECLARED-TYPES-001): its source is
   * given those types before its contract and graph are derived. Absent: shaved as written.
   */
  declaredOf?: (id: string) => DeclaredSignature | undefined,
): RootImplementation[] {
  const moduleOf = new Map(modules.map((m) => [m.file, m]));
  const contracts = new Map<string, ReturnType<typeof contractOf>>();
  // The declared overloads of each root whose source took its implementation's types (#2348).
  const overloadsOf = new Map<string, SpecYakOverload[]>();
  const sourceOf = new Map(
    defs.map((d) => {
      const own = propertyRootSource(d.source, d.name.name) ?? d.source;
      const sig = declaredOf?.(d.name.id);
      const typed = sig !== undefined ? typedRootSource(own, d.name.name, sig) : undefined;
      if (typed !== undefined && sig?.overloads !== undefined)
        overloadsOf.set(d.name.id, overloadsOfSignature(sig));
      return [d.name.id, typed ?? own];
    }),
  );
  for (const d of defs) {
    try {
      contracts.set(d.name.id, contractOf(sourceOf.get(d.name.id) as string));
    } catch {
      // No contract: neither a root of its own nor a link target.
    }
  }
  // A callee is linked by name: the definition of that name in the same file, else the only one.
  const byName = new Map<string, string[]>();
  for (const d of defs) byName.set(d.name.name, [...(byName.get(d.name.name) ?? []), d.name.id]);
  // The names each root links, to the contracts they have now: the lift reads which names are
  // linked, not to what, so a root's graph is the same under these and under the final contracts.
  const linksOf = (d: (typeof defs)[number], spec: ReturnType<typeof contractOf>) => {
    const declared = new Map<string, string>();
    // A callee: the definition of that name in the same file, else the only one.
    for (const callee of d.name.callees) {
      const ids = byName.get(callee) ?? [];
      const id =
        ids.find((i) => i.startsWith(`${d.name.file}#`)) ?? (ids.length === 1 ? ids[0] : undefined);
      const target = id !== undefined ? contracts.get(id) : undefined;
      if (target !== undefined) declared.set(callee, specHash(target));
    }
    // Its own name, which it reads when it calls itself, links to its own contract (#1796).
    declared.set(d.name.name, specHash(spec));
    // A name its module binds at top level: the module's atom (its own name is the root itself).
    const mod = moduleOf.get(d.name.file);
    if (mod !== undefined)
      for (const name of mod.declares)
        if (name !== d.name.name && !declared.has(name)) {
          const to = moduleLinkOf(mod, name);
          if (to !== undefined) declared.set(name, to);
        }
    return declared;
  };
  // Each root's contract carries the source's names for its values (DEC-CONTRACT-SOURCE-NAMES-001),
  // read off its graph, so the emit writes them in every registry. Before any link: a contract's
  // hash covers its names, and a caller links to its callee's hash.
  const named = new Map<string, ReturnType<typeof contractOf>>();
  for (const d of defs) {
    const spec = contracts.get(d.name.id);
    if (spec === undefined) continue;
    const names = sourceNamesOfSource(
      sourceOf.get(d.name.id) as string,
      spec,
      [],
      linksOf(d, spec),
    );
    const overloads = overloadsOf.get(d.name.id);
    named.set(d.name.id, {
      ...spec,
      ...(Object.keys(names).length > 0 ? { names } : {}),
      ...(overloads !== undefined ? { overloads } : {}),
    });
  }
  for (const [id, spec] of named) contracts.set(id, spec);
  const out: RootImplementation[] = [];
  for (const d of defs) {
    const spec = contracts.get(d.name.id);
    if (spec === undefined) continue;
    const declared = linksOf(d, spec);
    const mod = moduleOf.get(d.name.file);
    const hash = specHash(spec);
    const row = ducImplementationOf(
      sourceOf.get(d.name.id) as string,
      hash,
      null,
      spec,
      undefined,
      [],
      declared,
    );
    if (row === undefined) continue;
    // Sloppy-mode source (#2348): the root marked with why its meaning differs by mode, for the
    // emit, which is strict, to refuse it.
    const context = mod !== undefined ? (mod.sloppy ?? null) : (sloppyOf?.(d.name.file) ?? null);
    const why =
      context !== null ? sloppyReason(sourceOf.get(d.name.id) as string, context) : undefined;
    out.push({
      id: d.name.id,
      row: {
        ...row,
        specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
        ...(why !== undefined ? { sloppy: why } : {}),
      },
    });
  }
  return out;
}

/**
 * Each top-level function declaration of a file lifted whole, under its own contract (derived as
 * a root's is), with its calls to the file's other functions, and to the names `declared` gives,
 * linked (#1652, DEC-SHAVE-FILE-FUNCTIONS-001). A function the lifter or the intent extraction
 * refuses is left out. By the function's name.
 *
 * @decision DEC-SHAVE-FILE-FUNCTIONS-001
 * @title A file's function that no atom of its plan declares is stored whole, so calls to it link
 * @status accepted (#1652)
 * @rationale
 *   Shave decomposes a function with control flow into fragments; no atom then declares its name,
 *   and a sibling's call of it (digitSum3 calling lastDigit; a raised Python function calling its
 *   lowering's `__divmod`) was stored unlinked: its closure had a hole locally, and a receiver
 *   refused it as not closed. `yakcc shave <dir>` already stores each definition whole as a root
 *   (DEC-SHAVE-ROOT-GRAPHS-001); a file's shave now does the same for each top-level function its
 *   plan does not declare, and links the plan's references to it. A function the plan does
 *   declare keeps its atom, so no contract gets a second implementation.
 */
export function fileFunctionImplementations(
  source: string,
  declared: ReadonlyMap<string, string> = new Map(),
  /** Names linked only when neither `declared` nor the file's functions give them (#1882). */
  fallback: ReadonlyMap<string, string> = new Map(),
  /** When the file runs sloppy: its bindings, for marking what differs by mode (#2348). */
  sloppyContext?: SloppyContext,
): Map<string, DucImplementationRow> {
  const functions: { name: string; text: string }[] = [];
  try {
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile("file.ts", source, { scriptKind: ScriptKind.TS });
    for (const st of file.getStatements()) {
      if (!Node.isFunctionDeclaration(st)) continue;
      const name = st.getName();
      if (name === undefined || !st.hasBody()) continue;
      functions.push({ name, text: st.getFullText().trim() });
    }
  } catch {
    return new Map();
  }
  const contracts = new Map<string, ReturnType<typeof contractOf>>();
  for (const f of functions) {
    try {
      contracts.set(f.name, contractOf(f.text));
    } catch {
      // No contract: neither stored nor a link target.
    }
  }
  const links = new Map(declared);
  for (const [name, spec] of contracts) if (!links.has(name)) links.set(name, specHash(spec));
  for (const [name, spec] of fallback) if (!links.has(name)) links.set(name, spec);
  const out = new Map<string, DucImplementationRow>();
  for (const f of functions) {
    const spec = contracts.get(f.name);
    if (spec === undefined) continue;
    // Its own name, which it reads when it calls itself, links to its own contract (#1796).
    const own = new Map([...links, [f.name, specHash(spec)]]);
    const row = ducImplementationOf(f.text, specHash(spec), null, spec, undefined, [], own);
    if (row === undefined) continue;
    const why = sloppyContext !== undefined ? sloppyReason(f.text, sloppyContext) : undefined;
    out.set(f.name, {
      ...row,
      specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
      ...(why !== undefined ? { sloppy: why } : {}),
    });
  }
  return out;
}
