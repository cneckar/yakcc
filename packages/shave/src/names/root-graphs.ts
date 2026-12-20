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
 *   A JSON file a module requires (`require('../package.json')`, semver's bin) is a module too:
 *   CommonJS gives `module.exports = JSON.parse(<the file's text>)` for it, and that is the source
 *   stored, so its record, emit and a receiver read it as any module (#1812 follow-up). The text is
 *   parsed, not written as an object literal, whose `__proto__` key means something else. Only a
 *   file inside the package (`root`) is read, and one that is not valid JSON is left out.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { canonicalAstHash, canonicalize, specHash } from "@yakcc/contracts";
import {
  declaredNamesOf,
  liftAtom,
  recordRoot,
  requireSpecifiers,
  resolvePackageImport,
  unpackGraph,
} from "@yakcc/duc";
import type { DucImplementationRow } from "@yakcc/registry";
import { Node, Project, ScriptKind, SyntaxKind } from "ts-morph";
import { STATIC_MODEL_TAG, STATIC_PROMPT_VERSION } from "../intent/constants.js";
import { staticExtract } from "../intent/static-extract.js";
import { validateIntentCard } from "../intent/validate-intent-card.js";
import { ducImplementationOf } from "../persist/atom-persist.js";
import { specFromIntent } from "../persist/spec-from-intent.js";
import { type PureNames, esPurity } from "./es-purity.js";
import type { RootName } from "./root-names.js";
import { umdFactoryModule } from "./umd.js";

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
}

/** The contract a module's name links to: the statement declaring it, or the module's atom. */
export function moduleLinkOf(
  m: Pick<ModuleImplementation, "row" | "declaredBy">,
  name: string,
): string {
  return m.declaredBy?.get(name) ?? m.row.specHash;
}

/** One top-level statement of a split module (#1958), as the record lists it. */
interface SplitStatement {
  readonly row: DucImplementationRow;
  readonly kind: "function" | "statement";
  readonly declares: readonly string[];
  readonly reads: readonly string[];
  readonly effect: "none" | "some";
  /** The modules it runs by `require`, by specifier: its effects are theirs. */
  readonly runs: readonly string[];
  /** Module-level objects whose properties it sets, its only effect: kept when they are. */
  readonly writes: readonly string[];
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
): SplitStatement[] | undefined {
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("m.ts", source, {
    scriptKind: ScriptKind.TS,
  });
  const texts: string[] = [];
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
    texts.push(st.getText());
  }
  // Each part parsed on its own: what it declares, reads and does is its own text's.
  const parts: { node: Node; text: string }[] = [];
  for (const text of texts) {
    const [node, ...rest] = new Project({ useInMemoryFileSystem: true })
      .createSourceFile("part.ts", text, { scriptKind: ScriptKind.TS })
      .getStatements();
    if (node === undefined || rest.length > 0) return undefined;
    parts.push({ node, text });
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
    // An ES module's `const f = (…) => …` alone lifts as its function, not as a statement binding
    // `f` (#2128): with a statement that does nothing after it, it lifts as the statement.
    if (
      esm &&
      Node.isVariableStatement(part.node) &&
      part.node.getDeclarations().length === 1 &&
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
  const declaring = new Map<string, string>();
  for (const k of known) for (const d of k.declares) declaring.set(d, specHash(k.spec));
  const moduleNames = new Set(declaring.keys());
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
  const literalObjects = new Set<string>();
  for (const { node } of parts)
    if (Node.isVariableStatement(node))
      for (const d of node.getDeclarations()) {
        const init = d.getInitializer();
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
  const effectNames: Names = Object.assign(new Set([...moduleNames, ...(pure?.reads ?? [])]), {
    calls: pure?.calls ?? new Set<string>(),
    news: pure?.news ?? new Set<string>(),
  });
  return lifted.map((l) => {
    const e = effectOf(l.part.node, effectNames, literalObjects, { clean, functionNames });
    if (e === undefined && (declarationNamesExports || namesExports(l.part.node))) {
      clean.exports = false;
      clean.moduleExports = false;
    }
    return {
      row: l.row,
      kind: l.fn ? "function" : "statement",
      declares: l.declares,
      reads: readsOf(l.part.node, moduleNames, l.declares),
      effect: e === undefined ? "some" : "none",
      runs: e?.runs ?? [],
      writes: e?.writes ?? [],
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
    for (const d of st.getDeclarations()) {
      if (!Node.isIdentifier(d.getNameNode())) return undefined;
      const init = d.getInitializer();
      if (init === undefined || pureExpression(init, moduleNames)) continue;
      // `require("./m")`: running m, whose own statements say what that does.
      const spec = requiredSpecifier(init);
      if (spec === undefined) return undefined;
      runs.push(spec);
    }
    return { runs, writes: [] };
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
    const exportsRead = readOfExports(e, clean);
    if (!exportsRead && !pureExpression(e, moduleNames)) return undefined;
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
  return undefined;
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

/** Names a purity check may read; with the calls and constructions it may take as pure. */
type Names = ReadonlySet<string> & {
  readonly calls?: ReadonlySet<string>;
  readonly news?: ReadonlySet<string>;
};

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

function pureExpression(e: Node, moduleNames: Names): boolean {
  if (Node.isParenthesizedExpression(e)) return pureExpression(e.getExpression(), moduleNames);
  // `void 0`: TypeScript's CommonJS header (`exports.a = exports.b = void 0`) (#2209).
  if (Node.isVoidExpression(e)) return pureExpression(e.getExpression(), moduleNames);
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
} {
  const imports: ModuleImport[] = [];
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
      if (st.isTypeOnly()) continue;
      const spec = st.getModuleSpecifierValue();
      const resolved = idOf(spec);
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
      const d = clause.getDefaultImport();
      if (d !== undefined) imports.push({ local: d.getText(), module: id, name: "default" });
      const ns = clause.getNamespaceImport();
      if (ns !== undefined) imports.push({ local: ns.getText(), module: id, name: "*" });
      for (const el of clause.getNamedImports()) {
        if (el.isTypeOnly()) continue;
        imports.push({
          local: (el.getAliasNode() ?? el.getNameNode()).getText(),
          module: id,
          name: el.getNameNode().getText(),
        });
      }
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
  return { imports, exports, exportStar, requests: requestsKnown ? requests : undefined };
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
  const targets = (n: Node): void => {
    if (!inFunction(n)) return;
    if (Node.isIdentifier(n)) out.add(n.getText());
    else if (Node.isObjectLiteralExpression(n) || Node.isArrayLiteralExpression(n))
      for (const d of n.getDescendants()) if (Node.isIdentifier(d)) out.add(d.getText());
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
  options: { readonly split?: boolean } = {},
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
    const bound = esm.exports[name];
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
    const umd = umdFactoryModule(file.source);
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
          )
        : undefined;
    const text = canonicalText({
      id: `${pkg}/${m.file}`,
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
    });
    out.push({
      file: m.file,
      row: {
        ...row,
        specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
      },
      // What the file's atoms link to this module: the names it declares, and those it imports.
      declares: [
        ...declares,
        ...esm.imports.map((i) => i.local).filter((n) => !declares.includes(n)),
      ],
      record: { moduleRoot: recordRoot(text), record: text },
      ...(split !== undefined
        ? {
            parts: split.map((p) => p.row),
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
      if (s === null || !s.startsWith(".") || !s.endsWith(".json")) continue;
      let path: string;
      try {
        path = createRequire(m.path).resolve(s);
      } catch {
        continue;
      }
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
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("root.js", source, {
    scriptKind: ScriptKind.JS,
  });
  const statements = sf.getStatements();
  const [st] = statements;
  if (statements.length !== 1 || st === undefined || !Node.isExpressionStatement(st))
    return undefined;
  const e = st.getExpression();
  if (!Node.isBinaryExpression(e) || e.getOperatorToken().getKind() !== SyntaxKind.EqualsToken)
    return undefined;
  const lhs = e.getLeft();
  const rhs = e.getRight();
  if (!Node.isPropertyAccessExpression(lhs) || lhs.getName() !== name) return undefined;
  if (!Node.isIdentifier(lhs.getExpression())) return undefined;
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

export function rootImplementations(
  defs: readonly NamedSource[],
  modules: readonly Pick<ModuleImplementation, "file" | "row" | "declares" | "declaredBy">[] = [],
): RootImplementation[] {
  const moduleOf = new Map(modules.map((m) => [m.file, m]));
  const contracts = new Map<string, ReturnType<typeof contractOf>>();
  const sourceOf = new Map(
    defs.map((d) => [d.name.id, propertyRootSource(d.source, d.name.name) ?? d.source]),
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
  const out: RootImplementation[] = [];
  for (const d of defs) {
    const spec = contracts.get(d.name.id);
    if (spec === undefined) continue;
    const declared = new Map<string, string>();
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
        if (name !== d.name.name && !declared.has(name))
          declared.set(name, moduleLinkOf(mod, name));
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
    out.push({
      id: d.name.id,
      row: {
        ...row,
        specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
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
    out.set(f.name, {
      ...row,
      specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
    });
  }
  return out;
}
