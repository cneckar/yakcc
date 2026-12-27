// SPDX-License-Identifier: Apache-2.0
/**
 * Descriptive, property-carrying names for a package's definitions (#1309), built deterministically
 * from the source alone: no model, no network. Moved into shave from lane:reuse's bench prototype
 * (`bench/B12-need-to-code/harness/names.mjs`, measured by B12 and B13), field for field.
 *
 * @decision DEC-SHAVE-ROOT-NAMES-001
 * @title A definition's name is a record of what shave can read from the source, rendered for search
 * @status accepted (#1309)
 * @rationale
 *   Discovery has to find large units by what they do; the spec a shave derives offline keeps only
 *   a 30-character slug of the behavior. B13 measured the prototype's names as the indexed text:
 *   top-5 0.83 over 253 large roots without any model text (0.90 with it). So the names are built
 *   from what the source says, and a model-written description, when there is one, is separate.
 *
 *   Every top-level definition of the package's files (a function, a class, a const bound to a
 *   function or class expression) gets a record:
 *     - identity: package, file, name, exported or not, the path from the nearest exported caller;
 *     - signature: parameter names, and the types where written;
 *     - doc: the JSDoc summary above it;
 *     - composition: a call graph over the package's top-level definitions (same file, and relative
 *       ESM and CommonJS imports), its closure, size, direct callees and fan-in;
 *     - effects: host APIs touched (time, randomness, I/O, timers, and the Node built-ins its code
 *       imports or reads, such as `node:crypto` and `node:buffer`), throws, async or generator;
 *     - perf: loop nesting (own, and deepest in the closure), recursion, regex, allocation in loops.
 *       These are static estimates from the syntax, not measurements, and are rendered as such;
 *     - domain: identifier parts and short string literals from the closure; the keys of lookup
 *       tables it dispatches on.
 *   The records are a pure function of the files' text: two runs give the same records, and they
 *   do not enter any graph's identity. NAMES_VERSION stamps the rules, so stored names can be
 *   regenerated when they change.
 */
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative } from "node:path";
import { ts } from "ts-morph";
import { falseUnderCommonJs, iifeModuleMapped, trueUnderCommonJs, umdModuleMapped } from "./umd.js";

/**
 * The version of the naming rules, stamped on every record. 3 (#1806): Node built-ins count as
 * host APIs, so a module that calls `crypto.createHash` or `Buffer.from` no longer reads as
 * having none. 4 (#1832): an exported module-level value computed by an expression is named too,
 * marked `value`. 5 (#2024): a chain of export assignments (`exports.format = exports.formatDate =
 * format`, date-fns) exports every name in it, and an exported value's closure is what the
 * expression computing it reaches (lodash's `camelCase = createCompounder(…)`). 6 (#2128): Babel's
 * anonymous `exports.default = function …` is named after its function or its file, as `export
 * default function` is, not `default`, which no binding can be (its root had no graph of its own);
 * and Babel's trailer `var _default = exports.default = loader` exports `loader`. 7 (#2128): Babel's
 * `exports.default = { … }` of plain data (a preset's `{ plugins: [...] }`) is a value named after
 * its file. 8 (#2128): a file that is one immediately called function (lodash's `(function () { …
 * }.call(this))`) is named as the module CommonJS runs, the function's statements. 9 (#2348): one whose
 * parameters receive arguments (ipaddr.js's `(function (root) { … }(this))`) too, each parameter
 * declared first, its offsets mapped back to the file's. 10 (#2348): a UMD file (bcryptjs's, rollup's
 * `factory(exports)`, a named wrapper's) is named as the module CommonJS runs, its factory's body.
 * 11 (#2348): TypeScript's inline helpers (`var __assign = (this && this.__assign) || function …`)
 * are roots by their names. 12 (#2348): the revealing-module pattern (fnv-plus's `var X = (function
 * () { …; return { … }; })();` exported as `module.exports = X`) is named as the module CommonJS
 * runs, the function's statements, its return the module's export; and an export under a test every
 * CommonJS module passes (ipaddr.js's `if (typeof module !== 'undefined' && module.exports) {
 * module.exports = ipaddr; } else { … }`) is the module's export. 13 (#2348): a definition exported
 * under another name records it (`exports.parse = querystring`: `exportedAs: ["parse"]`, shown in its
 * rendered name), and a module-level name bound to the exports (utf8's `var root = typeof exports ===
 * 'undefined' ? … : exports`) exports what is assigned to its properties. 14 (#2348): a function of the
 * module set on its exported object (papaparse's `Papa.parse = CsvToJson`) is exported under the
 * property's name. 15 (#2348): a function member of an object literal the module exports
 * (`module.exports = { add: function add() {…} }`, `var api = {…}; module.exports = api`, `export
 * default {…}`) is a root named by its key, where it reads no receiver and nothing writes that key.
 * 16 (#2348): a sequence of export assignments in one statement, as a minifier writes it
 * (`exports.a = f, exports.b = function (…) {…}`), exports each, its root's source its own assignment.
 * 17 (#2348): an exported root of a JavaScript file is shaved with the parameter and return types its
 * package declares (DEC-SHAVE-DECLARED-TYPES-001, declared-types.ts). 18 (#2348): a type the package
 * declares (an interface, an alias) is written as its structure, so the contract names only
 * TypeScript's own types; and TypeScript's library is read, so a declared `string[]` is no longer `{}`.
 * 19 (#2348): a function bound and exported in one chain (`var extractVersion = module.exports.version
 * = function (…) {…}`) is a root by its binding, exported as each name of the chain; and a definition
 * another module of the package exports under another name (semver's `simplifyRange: require(
 * './ranges/simplify')`) records that name in `exportedAs`. 20 (#2348): an export of a binding that
 * only renames a function of the module (`var bufferCrc32 = crc32`), or that Rollup's interop helper
 * gives it (`getDefaultExportFromCjs(bufferCrc32)`), is an export of the function itself, so the
 * functions set on it (`crc32.signed = function …`) are exported too. 21 (#2348): an assignment
 * makes an ES module's binding live only when the name it assigns is the module's own top-level
 * binding, so a minified bundle's function that assigns its own local of the same spelling no longer
 * turns the module's import of that name into a hole (confbox's `detect-indent`). 22 (#2348): a root whose package
 * declares it with overloads is shaved with its implementation's signature, each parameter the union
 * of the overloads' and the return the union of theirs (`overloadUnion` in declared-types.ts), and its
 * contract records the overloads (`overloads`). 23 (#1309): an exported root's rendered name reads
 * its package's declaration where its source says less: the declaration's JSDoc summary where the
 * source has none, its parameter names, and its types where the source has none
 * (declared-types.ts, withDeclaration). 24 (#1667): the module statement that binds a declared
 * root to a function (`const toHex = (num) => …`) is lifted with the declared types too, so a root
 * emitted from its module writes its declared surface (root-graphs.ts, splitStatements). 25 (#1667):
 * an input written optional (`long?: boolean`, as a declaration types it) is `optional` in the
 * contract, so the emit writes `long?: boolean`, not a required `long: false | true`. 26 (#1667): a
 * function a bundler put in a chunk is declared by the declared entry that re-exports it by name
 * (declared-types.ts, reexportsOf). 27 (#2348): a TypeScript module's import that its compiler drops
 * (no value reads the name; the whole declaration when none is read) is not in its record, by the
 * package's tsconfig, else its compiled file, else the compiler's default, which the record says it
 * assumed (`importElision`, import-elision.ts). 28 (#2348): a value the source names `get`, `set`
 * or `of` keeps that name in its contract's `names` (source-names.ts reserves `async` alone of them).
 */
export const NAMES_VERSION = 29;

const HOST: Readonly<Record<string, RegExp>> = {
  time: /^(Date|performance)$/,
  random: /^(crypto|getRandomValues)$/,
  io: /^(fs|process|console|fetch|XMLHttpRequest|require)$/,
  timers: /^(setTimeout|setInterval|setImmediate|queueMicrotask)$/,
  "node:buffer": /^Buffer$/,
};

/** A Node built-in's name for a module specifier (`crypto`, `node:crypto`, `fs/promises`), or null. */
export function nodeBuiltin(spec: string): string | null {
  const bare = spec.startsWith("node:") ? spec.slice(5) : spec;
  const top = bare.split("/")[0] ?? bare;
  return builtinModules.includes(bare) || builtinModules.includes(top) ? `node:${top}` : null;
}
const ITERATING_METHODS = new Set([
  "map",
  "forEach",
  "reduce",
  "filter",
  "some",
  "every",
  "find",
  "flatMap",
  "reduceRight",
  "findIndex",
]);
const COMMON_WORDS =
  /^(var|let|const|this|return|function|length|index|value|result|arguments|undefined|null|true|false)$/;

/** A definition's name record. */
export interface RootName {
  readonly version: number;
  /** `file#name`, the file relative to the package root. */
  readonly id: string;
  readonly pkg: string;
  readonly file: string;
  readonly name: string;
  /** 1-based line of the definition's start. */
  readonly line: number;
  /** Character offset of the definition's start in its file (its statement, for a const). */
  readonly offset: number;
  /** Character offset just past the definition's end. */
  readonly end: number;
  readonly exported: boolean;
  /**
   * The other names its module exports it under (`exports.parse = querystring`: `parse`), sorted;
   * absent when there are none (#2348). The name a declaration and a reader know it by.
   */
  readonly exportedAs?: readonly string[];
  /** Names from the nearest exported caller down to this definition, when it is not exported. */
  readonly entryPath: readonly string[];
  readonly params: readonly string[];
  readonly types: {
    readonly params: readonly (string | null)[];
    readonly returns: string | null;
  } | null;
  readonly doc: string | null;
  readonly callees: readonly string[];
  /** Definitions it reaches (its closure), not counting itself. */
  readonly closureSize: number;
  /** `file#name` of each definition in the closure, sorted. */
  readonly closureKeys: readonly string[];
  /** Syntax nodes of the definition and its closure. */
  readonly closureNodes: number;
  /** Source characters of the definition and its closure: what writing it would take. */
  readonly closureChars: number;
  /** Definitions that call it. */
  readonly fanIn: number;
  readonly effects: {
    readonly host: readonly string[];
    readonly throws: boolean;
    readonly async: boolean;
  };
  readonly perf: {
    readonly loopDepth: number;
    readonly closureLoopDepth: number;
    readonly recursive: boolean;
    readonly regex: boolean;
    readonly allocInLoop: boolean;
  };
  readonly domain: readonly string[];
  readonly literals: readonly string[];
  /** Keys of the file's lookup tables it indexes by a computed key: the cases it dispatches on. */
  readonly cases: readonly string[];
  /**
   * An exported module-level value, not a function or class (`const z = __importStar(require(…));
   * exports.z = z`, #1832): its graph is its module's atom, the code that computes it, since its
   * declaration alone is not the value its module exports. No definition calls it.
   */
  readonly value?: true;
}

/** Split an identifier into lowercase words (camelCase, snake_case, digits). */
export function words(id: string): string[] {
  return id
    .replace(/[$_]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
}

type DefNode =
  | ts.FunctionDeclaration
  | ts.ClassDeclaration
  | ts.VariableDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.ClassExpression
  | ts.ObjectLiteralExpression
  | ts.MethodDeclaration;

interface ParsedFile {
  readonly file: string;
  readonly text: string;
  /** How far `text` is ahead of the file's text (an IIFE's parameters declared first, #2348). */
  readonly delta: number;
  readonly sf: ts.SourceFile;
  readonly defs: Map<string, DefNode>;
  readonly imports: Map<string, { spec: string; imported: string }>;
  /** Local names bound to a Node built-in (`const crypto_1 = require("crypto")`), by built-in. */
  readonly builtins: Map<string, string>;
  readonly exportsMap: Map<string, string>;
  readonly tables: Map<string, Map<string, string | undefined>>;
  /** The statement a definition stands in (its offset, its doc comment), when not the node's own. */
  readonly anchors: Map<string, ts.Node>;
  /** Objects whose properties are definitions (`bcrypt.hashSync = function …`). */
  readonly propObjects: Set<string>;
  readonly exportedValues: ReadonlyMap<string, ts.VariableDeclaration>;
}

interface Analysis {
  readonly refs: { name: string; member: string | undefined }[];
  readonly host: string[];
  readonly tokens: string[];
  readonly literals: string[];
  readonly indexed: string[];
  readonly maxLoop: number;
  readonly throws: boolean;
  readonly regex: boolean;
  readonly allocInLoop: boolean;
  readonly async: boolean;
  readonly nodes: number;
  readonly chars: number;
}

/** A literal, alone or negated: a constant, not a value worth a root. */
const isLiteral = (n: ts.Expression): boolean =>
  ts.isLiteralExpression(n) ||
  ts.isNoSubstitutionTemplateLiteral(n) ||
  n.kind === ts.SyntaxKind.TrueKeyword ||
  n.kind === ts.SyntaxKind.FalseKeyword ||
  n.kind === ts.SyntaxKind.NullKeyword ||
  (ts.isIdentifier(n) && n.text === "undefined") ||
  (ts.isPrefixUnaryExpression(n) && isLiteral(n.operand)) ||
  (ts.isParenthesizedExpression(n) && isLiteral(n.expression));

const isFnInit = (n: ts.Node | undefined): boolean =>
  n !== undefined && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));

/**
 * TypeScript's inline helper, `var __importDefault = (this && this.__importDefault) || function (mod)
 * {…}` (#2348: diff's, exponential-backoff's): its function, where the binding is certainly it. At a
 * module's top, before anything can write its exports, `this.__x` is undefined: CommonJS's `this` is
 * the fresh `exports` object, which has no own property and inherits none named so (a name of
 * `Object.prototype` is refused), and an ES module's `this` is undefined. Whether the statement
 * stands there is the caller's to say.
 */
export function helperFunctionOf(
  init: ts.Expression | undefined,
  name: string,
): ts.FunctionExpression | undefined {
  const bare = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) ? bare(e.expression) : e;
  if (init === undefined || name in Object.prototype) return undefined;
  if (helperTestOf(init, name) === undefined) return undefined;
  const fn = bare((bare(init) as ts.BinaryExpression).right);
  return ts.isFunctionExpression(fn) ? fn : undefined;
}

/** A TypeScript helper's test, `(this && this.__x)`, the left side of its `||`, whatever its right. */
function helperTestOf(init: ts.Expression | undefined, name: string): ts.Expression | undefined {
  const bare = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) ? bare(e.expression) : e;
  if (init === undefined) return undefined;
  const e = bare(init);
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.BarBarToken)
    return undefined;
  const test = bare(e.left);
  if (
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken ||
    bare(test.left).kind !== ts.SyntaxKind.ThisKeyword
  )
    return undefined;
  const read = bare(test.right);
  return ts.isPropertyAccessExpression(read) &&
    read.expression.kind === ts.SyntaxKind.ThisKeyword &&
    read.name.text === name
    ? e.left
    : undefined;
}

/**
 * Whether a module statement may write the module's exports: it names `exports`, `module`,
 * `require`, `eval` or `Function`, or reads the module's `this` (a function's own `this` aside),
 * other than in `skip` (a helper's own `this && this.__x`).
 */
function mayWriteExports(st: ts.Node, skip?: ts.Node): boolean {
  const named = new Set(["exports", "module", "require", "eval", "Function"]);
  let found = false;
  const visit = (n: ts.Node, ownThis: boolean): void => {
    if (found || n === skip) return;
    if (n.kind === ts.SyntaxKind.ThisKeyword ? !ownThis : ts.isIdentifier(n) && named.has(n.text)) {
      found = true;
      return;
    }
    // A function's `this` is its own; the names it reads count wherever it may be called.
    const own =
      ownThis ||
      ts.isFunctionDeclaration(n) ||
      ts.isFunctionExpression(n) ||
      ts.isMethodDeclaration(n) ||
      ts.isAccessor(n) ||
      ts.isConstructorDeclaration(n) ||
      ts.isClassStaticBlockDeclaration(n);
    ts.forEachChild(n, (c) => visit(c, own));
  };
  visit(st, false);
  return found;
}

const hasModifier = (n: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === kind);

function isRequire(n: ts.Node): n is ts.CallExpression {
  return (
    ts.isCallExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "require" &&
    n.arguments[0] !== undefined &&
    ts.isStringLiteral(n.arguments[0])
  );
}
const requireSpec = (n: ts.CallExpression): string => (n.arguments[0] as ts.StringLiteral).text;

/** Parse one file: its top-level definitions, imports and exports. */
function parseFile(absPath: string, file: string): ParsedFile {
  const kind = /\.[cm]?tsx?$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  // A file that is one immediately called function is read as its statements (#2128), the wrapper
  // blanked: each offset and line is the file's, as a root's source is a slice of the file.
  const raw = readFileSync(absPath, "utf8");
  const iife =
    kind === ts.ScriptKind.JS ? (iifeModuleMapped(raw) ?? umdModuleMapped(raw)) : undefined;
  const text = iife?.text ?? raw;
  const delta = iife?.delta ?? 0;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, kind);
  const defs = new Map<string, DefNode>();
  const imports = new Map<string, { spec: string; imported: string }>();
  const builtins = new Map<string, string>();
  const exportsMap = new Map<string, string>();
  const anchors = new Map<string, ts.Node>();
  const propObjects = new Set<string>();
  // A default export with no name of its own is named after its file (`sign.js` → `sign`; an
  // `index` file after its directory): the name a README calls it by (#1309, NAMES_VERSION 2).
  const stem = (() => {
    const base = file.split("/").pop() ?? file;
    const name = base.replace(/\.[^.]+$/, "");
    if (name !== "index") return name;
    return file.split("/").slice(-2, -1)[0] ?? name;
  })();
  // Module-level values computed by an expression (not a function, a class or a literal): roots
  // when the module exports them (#1832).
  const values = new Map<string, ts.VariableDeclaration>();
  const define = (name: string, node: DefNode, anchor: ts.Node, exported: boolean | string) => {
    if (defs.has(name)) return;
    defs.set(name, node);
    anchors.set(name, anchor);
    if (exported !== false) exportsMap.set(exported === true ? name : exported, name);
  };
  const addImport = (local: string, spec: string, imported: string): void => {
    if (spec.startsWith(".")) imports.set(local, { spec, imported });
    const builtin = nodeBuiltin(spec);
    if (builtin) builtins.set(local, builtin);
  };
  // Whether the module's exports are still the fresh object (no statement so far may have written
  // them): where a TypeScript helper's `this.__x` is certainly undefined.
  let exportsFresh = true;
  // Module-level names bound to the module's exports (utf8's `var root = typeof exports ===
  // 'undefined' ? this.utf8 = {} : exports`, as its parameter is read, #2348): `root.encode = f`
  // is `exports.encode = f`.
  const exportsAliases = exportsAliasesOf(sf);
  // Object literals the module exports as they are (`module.exports = { … }`, `export default { …
  // }`): their function members are roots (#2348).
  const exportedLiterals: ts.ObjectLiteralExpression[] = [];
  const asExports = (lhs: string): string => {
    const dot = lhs.indexOf(".");
    const head = dot === -1 ? lhs : lhs.slice(0, dot);
    return exportsAliases.has(head) ? `exports${dot === -1 ? "" : lhs.slice(dot)}` : lhs;
  };
  for (const st of sf.statements.flatMap(underCommonJs)) {
    const exported = hasModifier(st, ts.SyntaxKind.ExportKeyword);
    const freshHere = exportsFresh;
    if (exportsFresh) {
      const d =
        ts.isVariableStatement(st) && st.declarationList.declarations.length === 1
          ? st.declarationList.declarations[0]
          : undefined;
      // A helper's own `this && this.__x` reads, and writes, nothing (its right side, `__extends`'
      // immediately called function included, is read as any statement is).
      const test =
        d !== undefined && ts.isIdentifier(d.name)
          ? helperTestOf(d.initializer, d.name.text)
          : undefined;
      if (mayWriteExports(st, test)) exportsFresh = false;
    }
    if (
      (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) &&
      st.name === undefined &&
      exported &&
      hasModifier(st, ts.SyntaxKind.DefaultKeyword)
    ) {
      // export default function () {} → named after the file
      define(stem, st, st, "default");
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
      defs.set(st.name.text, st);
      if (exported)
        exportsMap.set(
          hasModifier(st, ts.SyntaxKind.DefaultKeyword) ? "default" : st.name.text,
          st.name.text,
        );
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) {
          // const { a, b: c } = require("./x")
          if (ts.isObjectBindingPattern(d.name) && d.initializer && isRequire(d.initializer))
            for (const el of d.name.elements)
              if (ts.isIdentifier(el.name))
                addImport(
                  el.name.text,
                  requireSpec(d.initializer),
                  (el.propertyName !== undefined && ts.isIdentifier(el.propertyName)
                    ? el.propertyName
                    : el.name
                  ).text,
                );
          continue;
        }
        const name = d.name.text;
        const init = d.initializer;
        // Babel's trailer `var _default = exports.default = loader` (NAMES_VERSION 6): each
        // `exports.k` of the chain exports its last value, as a statement's chain does.
        if (init && ts.isBinaryExpression(init)) {
          let rhs: ts.Expression = init;
          const targets: string[] = [];
          while (
            ts.isBinaryExpression(rhs) &&
            rhs.operatorToken.kind === ts.SyntaxKind.EqualsToken
          ) {
            targets.push(asExports(rhs.left.getText(sf)));
            rhs = rhs.right;
          }
          const exported = targets.flatMap((lhs) => {
            const m = /^(?:module\.)?exports(?:\.(\w+))?$/.exec(lhs);
            return m ? [m[1] ?? "default"] : [];
          });
          for (const k of exported) if (ts.isIdentifier(rhs)) exportsMap.set(k, rhs.text);
          // `var extractVersion = module.exports.version = function (…) {…}` (uuid-validate): the
          // binding's function, exported under each name of the chain (NAMES_VERSION 19).
          if (exported.length > 0 && exported.length === targets.length && isFnLike(rhs)) {
            if (!defs.has(name)) {
              defs.set(name, d);
              for (const k of exported) exportsMap.set(k, name);
            }
            continue;
          }
        }
        if (init && isRequire(init)) addImport(name, requireSpec(init), "*");
        else if (
          init &&
          ts.isCallExpression(init) &&
          /^_interop/.test(init.expression.getText(sf))
        ) {
          // var _x = _interopRequireDefault(require("./x"))
          const inner = init.arguments[0];
          if (inner && isRequire(inner)) addImport(name, requireSpec(inner), "*");
        } else if (
          isFnInit(init) ||
          (init && ts.isClassExpression(init)) ||
          (freshHere && helperFunctionOf(init, name) !== undefined)
        ) {
          defs.set(name, d);
          if (exported) exportsMap.set(name, name);
        } else if (init && !isLiteral(init)) {
          values.set(name, d);
          if (exported) exportsMap.set(name, name);
        }
      }
    } else if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      const c = st.importClause;
      if (c?.name) addImport(c.name.text, spec, "default");
      if (c?.namedBindings && ts.isNamespaceImport(c.namedBindings))
        addImport(c.namedBindings.name.text, spec, "*");
      if (c?.namedBindings && ts.isNamedImports(c.namedBindings))
        for (const el of c.namedBindings.elements)
          addImport(el.name.text, spec, (el.propertyName ?? el.name).text);
    } else if (
      ts.isExportDeclaration(st) &&
      st.exportClause &&
      ts.isNamedExports(st.exportClause)
    ) {
      for (const el of st.exportClause.elements)
        exportsMap.set(el.name.text, (el.propertyName ?? el.name).text);
    } else if (ts.isExportAssignment(st) && ts.isObjectLiteralExpression(st.expression)) {
      exportedLiterals.push(st.expression);
    } else if (ts.isExportAssignment(st) && ts.isIdentifier(st.expression)) {
      exportsMap.set("default", st.expression.text);
    } else if (ts.isExpressionStatement(st) && assignmentsOf(st.expression).length > 0) {
      // module.exports = x; module.exports.a = b; exports.a = b; and a chain of them,
      // `exports.format = exports.formatDate = format` (date-fns, NAMES_VERSION 5): every target
      // takes the chain's last value. A sequence of them in one statement, as a minifier writes
      // (`exports.a = f, exports.b = function (…) {…}`), is each assignment on its own (#2348).
      const parts = assignmentsOf(st.expression);
      for (const part of parts) {
        // The part is its own anchor in a sequence: a root's source is its assignment alone.
        const anchor: ts.Node = parts.length === 1 && part === st.expression ? st : part;
        const targets: string[] = [];
        let rhs: ts.Expression = part;
        while (ts.isBinaryExpression(rhs) && rhs.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          targets.push(asExports(rhs.left.getText(sf)));
          rhs = rhs.right;
        }
        for (const lhs of targets) {
          const m = /^(?:module\.)?exports(?:\.(\w+))?$/.exec(lhs);
          if (m && ts.isIdentifier(rhs)) exportsMap.set(m[1] ?? "default", rhs.text);
          // module.exports = function (…) {…}: named after the file; exports.a = function …: `a`.
          // Babel's `exports.default = function (…) {…}` is a default export with no name of its
          // own, named as `export default function` is (NAMES_VERSION 6): `default` binds nothing.
          if (m && isFnLike(rhs))
            define(
              m[1] !== undefined && m[1] !== "default" ? m[1] : (fnName(rhs) ?? stem),
              rhs,
              anchor,
              m[1] ?? "default",
            );
          // Babel's `exports.default = { … }`, an object literal of data as the default export (a
          // preset's `{ presets: […], plugins: […] }`): a value named after its file (NAMES_VERSION 7).
          if (m?.[1] === "default" && ts.isObjectLiteralExpression(rhs) && plainObject(rhs))
            define(stem, rhs, anchor, "default");
          if (m && !m[1] && ts.isObjectLiteralExpression(rhs))
            for (const p of rhs.properties) {
              if (ts.isShorthandPropertyAssignment(p)) exportsMap.set(p.name.text, p.name.text);
              else if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.initializer))
                exportsMap.set(p.name.getText(sf), p.initializer.text);
            }
          if (m && (!m[1] || m[1] === "default") && ts.isObjectLiteralExpression(rhs))
            exportedLiterals.push(rhs);
        }
      }
    }
  }
  // Exports a bundler writes as getters (NAMES_VERSION 29; the steward, #1667 12-27 07:45: four
  // pinned roots a lookup could not find). A chunk's `Object.defineProperty(exports, "k", {
  // enumerable: true, get: function () { return f; } })` (Rolldown, tsdown) exports `f` as `k`;
  // esbuild's `__export(T, { k: () => f })` does where the module is `module.exports =
  // __toCommonJS(T)` and the three helpers are esbuild's own, by their source.
  const esbuildTargets = esbuildExportTargets(sf);
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) continue;
    const call = st.expression;
    const [target, key, desc] = call.arguments;
    if (
      call.arguments.length === 3 &&
      /^Object\.defineProperty$/.test(call.expression.getText(sf)) &&
      target !== undefined &&
      /^(?:module\.)?exports$/.test(asExports(target.getText(sf))) &&
      key !== undefined &&
      ts.isStringLiteral(key) &&
      desc !== undefined &&
      ts.isObjectLiteralExpression(desc)
    ) {
      const got = getterOf(desc);
      if (got !== undefined && !exportsMap.has(key.text)) exportsMap.set(key.text, got);
    } else if (
      call.arguments.length === 2 &&
      ts.isIdentifier(call.expression) &&
      call.expression.text === "__export" &&
      target !== undefined &&
      ts.isIdentifier(target) &&
      esbuildTargets.has(target.text) &&
      key !== undefined &&
      ts.isObjectLiteralExpression(key)
    ) {
      for (const p of key.properties) {
        if (!ts.isPropertyAssignment(p)) continue;
        const name =
          ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : undefined;
        const got = returnedName(p.initializer);
        if (name !== undefined && got !== undefined && !exportsMap.has(name))
          exportsMap.set(name, got);
      }
    }
  }
  // An export of a binding that only renames a function of the module (`var bufferCrc32 = crc32`,
  // neither ever rebound), or that Rollup's interop helper gives it (`const index =
  // getDefaultExportFromCjs(bufferCrc32)`, which returns its argument unless that is an ES module's
  // namespace), is an export of the function itself (buffer-crc32, NAMES_VERSION 20).
  const renamed = new Map<string, string>();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || d.initializer === undefined) continue;
        let init = d.initializer;
        while (ts.isParenthesizedExpression(init)) init = init.expression;
        if (
          ts.isCallExpression(init) &&
          init.arguments.length === 1 &&
          ts.isIdentifier(init.expression) &&
          interopDefaultHelper(sf, init.expression.text)
        )
          init = init.arguments[0] as ts.Expression;
        if (ts.isIdentifier(init) && !reboundAnywhere(sf, d.name.text))
          renamed.set(d.name.text, init.text);
      }
  for (const [k, v] of exportsMap) {
    let t = v;
    for (let i = 0; i < 8 && renamed.has(t); i++) t = renamed.get(t) as string;
    // The function must be the module's, never rebound, and never given `__esModule`.
    if (
      t !== v &&
      defs.has(t) &&
      !reboundAnywhere(sf, t) &&
      !new RegExp(`\\b${t.replace(/\$/g, "\\$")}\\s*\\.\\s*__esModule\\b`).test(text)
    )
      exportsMap.set(k, t);
  }
  // Functions assigned to an object's properties (`bcrypt.genSaltSync = function …`), at the top
  // level or in a module wrapper's factory (UMD, an IIFE): each named after its property, exported
  // when its object is (`module.exports = bcrypt`, or the factory returns it).
  for (const scope of [sf.statements, ...factoryBodies(sf)]) {
    const returned = new Set<string>();
    for (const st of scope)
      if (ts.isReturnStatement(st) && st.expression && ts.isIdentifier(st.expression))
        returned.add(st.expression.text);
    for (const st of scope) {
      if (
        !ts.isExpressionStatement(st) ||
        !ts.isBinaryExpression(st.expression) ||
        st.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
      )
        continue;
      const lhs = st.expression.left;
      const rhs = st.expression.right;
      if (!ts.isPropertyAccessExpression(lhs) || !ts.isIdentifier(lhs.expression)) continue;
      const obj = lhs.expression.text;
      if (obj === "exports" || obj === "module") continue;
      const exportedObj =
        returned.has(obj) || [...exportsMap.values()].includes(obj) || exportsMap.has(obj);
      // `Papa.parse = CsvToJson` (papaparse, #2348): a function of the module set on its exported
      // object is exported, under the property's name.
      if (ts.isIdentifier(rhs)) {
        if (exportedObj && !exportsMap.has(lhs.name.text)) exportsMap.set(lhs.name.text, rhs.text);
        continue;
      }
      if (!isFnLike(rhs)) continue;
      propObjects.add(obj);
      define(lhs.name.text, rhs, st, exportedObj);
    }
  }
  // `var api = { … }; module.exports = api`: a top-level binding, never rebound, to a literal the
  // module exports.
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.initializer !== undefined &&
          ts.isObjectLiteralExpression(d.initializer) &&
          [...exportsMap.values()].includes(d.name.text) &&
          !reboundAnywhere(sf, d.name.text)
        )
          exportedLiterals.push(d.initializer);
  // Each function member of an exported literal (`add: function add(a, b) {…}`, `sub: (a, b) => …`,
  // `mul(a, b) {…}`), named after its key, where its value is certainly that function: no member of
  // the object written elsewhere by that key, and no receiver read (#2348).
  for (const lit of exportedLiterals) {
    const owner =
      ts.isVariableDeclaration(lit.parent) && ts.isIdentifier(lit.parent.name)
        ? lit.parent.name.text
        : undefined;
    for (const p of lit.properties) {
      if (!(ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p))) continue;
      if (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name)) continue;
      const key = p.name.text;
      if (!/^[A-Za-z_$][\w$]*$/.test(key) || key === "default") continue;
      const fn = ts.isPropertyAssignment(p) ? p.initializer : p;
      if (ts.isPropertyAssignment(p) && !isFnLike(fn)) continue;
      if (ts.isClassExpression(fn)) continue;
      // A generator method has no arrow form; a function's own name other than the key would be lost.
      if (ts.isMethodDeclaration(fn) && fn.asteriskToken) continue;
      if (ts.isFunctionExpression(fn) && fn.name !== undefined && fn.name.text !== key) continue;
      if (readsReceiver(fn)) continue;
      if (owner !== undefined && memberWritten(sf, owner, key)) continue;
      define(key, fn as DefNode, p, key);
    }
  }
  return {
    file,
    text,
    delta,
    sf,
    defs,
    imports,
    builtins,
    exportsMap,
    tables: lookupTables(sf),
    anchors,
    propObjects,
    // Those the module exports, and no definition of the same name shadows.
    exportedValues: new Map(
      [...new Set(exportsMap.values())].flatMap((local) => {
        const d = values.get(local);
        return d !== undefined && !defs.has(local) ? [[local, d] as const] : [];
      }),
    ),
  };
}

/**
 * A top-level statement as CommonJS runs it (#2348): `if (typeof module !== 'undefined' &&
 * module.exports) { module.exports = ipaddr; } else { root.ipaddr = ipaddr; }` is its first branch
 * where the test is one every CommonJS module passes and that branch only assigns the module's
 * exports; its other branch never runs. Any other statement is itself.
 */
function underCommonJs(st: ts.Statement): readonly ts.Statement[] {
  if (!ts.isIfStatement(st) || !trueUnderCommonJs(st.expression)) return [st];
  const branch = ts.isBlock(st.thenStatement)
    ? [...st.thenStatement.statements]
    : [st.thenStatement];
  const assignsExports = (x: ts.Statement): boolean => {
    if (!ts.isExpressionStatement(x)) return false;
    let e: ts.Expression = x.expression;
    if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
      return false;
    while (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (!/^(?:module\.)?exports(?:\.\w+)?$/.test(e.left.getText())) return false;
      e = e.right;
    }
    return true;
  };
  return branch.length > 0 && branch.every(assignsExports) ? branch : [st];
}

/** `{ exportedAs }`: the other names a module exports `local` under, when there are any. */
function exportedAsOf(
  exportsMap: ReadonlyMap<string, string>,
  local: string,
): { exportedAs?: readonly string[] } {
  const as = [...exportsMap]
    .filter(([e, l]) => l === local && e !== local && e !== "default")
    .map(([e]) => e)
    .sort();
  return as.length > 0 ? { exportedAs: as } : {};
}

/**
 * The module-level names bound to its exports where CommonJS runs it: `var r = exports`, `var r =
 * module.exports`, or a conditional whose test decides it so (`typeof exports === 'undefined' ? …
 * : exports`). A name assigned again anywhere is not one.
 */
function exportsAliasesOf(sf: ts.SourceFile): ReadonlySet<string> {
  const isExports = (e: ts.Expression): boolean => {
    const x = ts.isParenthesizedExpression(e) ? isExports(e.expression) : undefined;
    if (x !== undefined) return x;
    if (ts.isIdentifier(e)) return e.text === "exports";
    return /^module\.exports$/.test(e.getText(sf));
  };
  const decides = (e: ts.Expression): boolean => {
    const x = ts.isParenthesizedExpression(e) ? e.expression : e;
    if (isExports(x)) return true;
    if (!ts.isConditionalExpression(x)) return false;
    if (trueUnderCommonJs(x.condition)) return decides(x.whenTrue);
    if (falseUnderCommonJs(x.condition)) return decides(x.whenFalse);
    return false;
  };
  const out = new Set<string>();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer !== undefined && decides(d.initializer))
          out.add(d.name.text);
  // Assigned again: not certainly the exports.
  const visit = (n: ts.Node): void => {
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(n.left)
    )
      out.delete(n.left.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Whether a name is assigned anywhere in the file after its declaration (`x = …`, `x++`). */
/**
 * Whether `name` is a module-level function that is Rollup's CommonJS interop helper: one parameter
 * `x`, and its body `return x && x.__esModule && … ? x['default'] : x` (getDefaultExportFromCjs).
 */
/** The identifier a getter returns and does nothing else: `function () { return f; }`, `() => f`. */
function returnedName(e: ts.Expression): string | undefined {
  if (!ts.isFunctionExpression(e) && !ts.isArrowFunction(e)) return undefined;
  if (e.parameters.length > 0 || e.asteriskToken !== undefined) return undefined;
  if (e.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return undefined;
  const body = e.body;
  if (ts.isIdentifier(body)) return body.text;
  if (!ts.isBlock(body) || body.statements.length !== 1) return undefined;
  const [ret] = body.statements;
  return ret !== undefined &&
    ts.isReturnStatement(ret) &&
    ret.expression !== undefined &&
    ts.isIdentifier(ret.expression)
    ? ret.expression.text
    : undefined;
}

/**
 * The name a property descriptor's getter returns, where the descriptor is only `get` and, at most,
 * `enumerable: true` (a `value`, `set` or `configurable` is not an export of a binding).
 */
function getterOf(desc: ts.ObjectLiteralExpression): string | undefined {
  let got: string | undefined;
  for (const p of desc.properties) {
    const key = p.name !== undefined && ts.isIdentifier(p.name) ? p.name.text : undefined;
    if (key === "enumerable" && ts.isPropertyAssignment(p)) {
      if (p.initializer.kind !== ts.SyntaxKind.TrueKeyword) return undefined;
      continue;
    }
    if (key !== "get") return undefined;
    if (ts.isPropertyAssignment(p)) got = returnedName(p.initializer);
    else if (
      ts.isMethodDeclaration(p) &&
      p.parameters.length === 0 &&
      p.body?.statements.length === 1
    ) {
      const [ret] = p.body.statements;
      if (ret && ts.isReturnStatement(ret) && ret.expression && ts.isIdentifier(ret.expression))
        got = ret.expression.text;
    }
    if (got === undefined) return undefined;
  }
  return got;
}

/** esbuild's helpers, as it writes them, without white space. */
const ESBUILD_HELPERS: Readonly<Record<string, string>> = {
  __defProp: "Object.defineProperty",
  __getOwnPropDesc: "Object.getOwnPropertyDescriptor",
  __getOwnPropNames: "Object.getOwnPropertyNames",
  __hasOwnProp: "Object.prototype.hasOwnProperty",
  __export:
    "(target,all)=>{for(varnameinall)__defProp(target,name,{get:all[name],enumerable:true});}",
  __copyProps:
    '(to,from,except,desc)=>{if(from&&typeoffrom==="object"||typeoffrom==="function"){for(letkeyof__getOwnPropNames(from))if(!__hasOwnProp.call(to,key)&&key!==except)__defProp(to,key,{get:()=>from[key],enumerable:!(desc=__getOwnPropDesc(from,key))||desc.enumerable});}returnto;}',
  __toCommonJS: '(mod)=>__copyProps(__defProp({},"__esModule",{value:true}),mod)',
};

/**
 * The objects esbuild's `module.exports = __toCommonJS(T)` makes the module's exports, where every
 * helper it reaches is declared once, at the top level, as esbuild writes it.
 */
function esbuildExportTargets(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const declared = new Map<string, string[]>();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.name.text in ESBUILD_HELPERS)
          declared.set(d.name.text, [
            ...(declared.get(d.name.text) ?? []),
            d.initializer === undefined ? "" : d.initializer.getText(sf).replace(/\s+/g, ""),
          ]);
  for (const [name, want] of Object.entries(ESBUILD_HELPERS)) {
    const got = declared.get(name);
    if (got === undefined || got.length !== 1 || got[0] !== want) return out;
  }
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression)) continue;
    const { left, operatorToken, right } = st.expression;
    if (
      operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      left.getText(sf) === "module.exports" &&
      ts.isCallExpression(right) &&
      ts.isIdentifier(right.expression) &&
      right.expression.text === "__toCommonJS" &&
      right.arguments.length === 1 &&
      right.arguments[0] !== undefined &&
      ts.isIdentifier(right.arguments[0])
    )
      out.add(right.arguments[0].text);
  }
  return out;
}

function interopDefaultHelper(sf: ts.SourceFile, name: string): boolean {
  const fn = sf.statements.find(
    (st): st is ts.FunctionDeclaration => ts.isFunctionDeclaration(st) && st.name?.text === name,
  );
  const param = fn?.parameters.length === 1 ? fn.parameters[0] : undefined;
  if (fn?.body === undefined || param === undefined || !ts.isIdentifier(param.name)) return false;
  const x = param.name.text;
  const [ret, ...rest] = fn.body.statements;
  if (rest.length > 0 || ret === undefined || !ts.isReturnStatement(ret)) return false;
  const e = ret.expression;
  if (e === undefined || !ts.isConditionalExpression(e)) return false;
  const isX = (n: ts.Expression): boolean => ts.isIdentifier(n) && n.text === x;
  const t = e.whenTrue;
  const takesDefault =
    (ts.isElementAccessExpression(t) &&
      isX(t.expression) &&
      ts.isStringLiteral(t.argumentExpression) &&
      t.argumentExpression.text === "default") ||
    (ts.isPropertyAccessExpression(t) && isX(t.expression) && t.name.text === "default");
  // The condition requires `x.__esModule`, so a function that has none is returned as it is.
  const requiresEsModule = (c: ts.Expression): boolean =>
    (ts.isPropertyAccessExpression(c) && isX(c.expression) && c.name.text === "__esModule") ||
    (ts.isBinaryExpression(c) &&
      c.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      (requiresEsModule(c.left) || requiresEsModule(c.right))) ||
    (ts.isParenthesizedExpression(c) && requiresEsModule(c.expression));
  return takesDefault && isX(e.whenFalse) && requiresEsModule(e.condition);
}

function reboundAnywhere(sf: ts.SourceFile, name: string): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isIdentifier(n.left) &&
      n.left.text === name
    )
      found = true;
    else if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      ts.isIdentifier(n.operand) &&
      n.operand.text === name
    )
      found = true;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** Whether `owner.key` (or `owner["key"]`) is written, or deleted, anywhere in the file. */
function memberWritten(sf: ts.SourceFile, owner: string, key: string): boolean {
  let found = false;
  const target = (e: ts.Expression): boolean =>
    (ts.isPropertyAccessExpression(e) &&
      ts.isIdentifier(e.expression) &&
      e.expression.text === owner &&
      e.name.text === key) ||
    (ts.isElementAccessExpression(e) &&
      ts.isIdentifier(e.expression) &&
      e.expression.text === owner &&
      (!ts.isStringLiteral(e.argumentExpression) || e.argumentExpression.text === key));
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      target(n.left)
    )
      found = true;
    else if (ts.isDeleteExpression(n) && target(n.expression)) found = true;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/**
 * Whether a member function depends on being called as a member: it reads `this`, `super`,
 * `arguments` (a method's, which an arrow would not have) or `new.target` at its own level. Arrows
 * inside it share its level; nested functions and classes have their own.
 */
function readsReceiver(fn: ts.Node): boolean {
  let found = false;
  const method = ts.isMethodDeclaration(fn);
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (
      n !== fn &&
      (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassLike(n))
    )
      return;
    if (n !== fn && (ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n)))
      return;
    if (
      n.kind === ts.SyntaxKind.ThisKeyword ||
      n.kind === ts.SyntaxKind.SuperKeyword ||
      ts.isMetaProperty(n) ||
      (method && ts.isIdentifier(n) && n.text === "arguments")
    ) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return found;
}

/**
 * The assignments an expression statement makes: itself when it is one, each operand of a comma
 * sequence that is one (`exports.a = f, exports.b = g`), none otherwise.
 */
function assignmentsOf(e: ts.Expression): ts.BinaryExpression[] {
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) return [e];
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken)
    return [...assignmentsOf(e.left), ...assignmentsOf(e.right)];
  return [];
}

/** An object literal of plain properties: no method, accessor, spread or computed key. */
const plainObject = (o: ts.ObjectLiteralExpression): boolean =>
  o.properties.every(
    (p) =>
      (ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name)) ||
      ts.isShorthandPropertyAssignment(p),
  );

const isFnLike = (n: ts.Node): n is ts.FunctionExpression | ts.ArrowFunction | ts.ClassExpression =>
  ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isClassExpression(n);

const fnName = (n: ts.FunctionExpression | ts.ArrowFunction | ts.ClassExpression) =>
  !ts.isArrowFunction(n) && n.name !== undefined ? n.name.text : undefined;

/** The bodies of the functions a top-level call passes or calls: a UMD or IIFE module wrapper's. */
function factoryBodies(sf: ts.SourceFile): ts.NodeArray<ts.Statement>[] {
  const out: ts.NodeArray<ts.Statement>[] = [];
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st)) continue;
    let e: ts.Expression = st.expression;
    while (ts.isParenthesizedExpression(e) || ts.isPrefixUnaryExpression(e))
      e = ts.isParenthesizedExpression(e) ? e.expression : e.operand;
    if (!ts.isCallExpression(e)) continue;
    let callee: ts.Expression = e.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    for (const f of [callee, ...e.arguments])
      if ((ts.isFunctionExpression(f) || ts.isArrowFunction(f)) && f.body && ts.isBlock(f.body))
        out.push(f.body.statements);
  }
  return out;
}

/**
 * The file's lookup tables: each top-level variable initialized with an object literal, by name,
 * with its keys, and keys a top-level statement adds later (`t['lt-LT'] = t['et-EE']`).
 */
function lookupTables(sf: ts.SourceFile): Map<string, Map<string, string | undefined>> {
  const tables = new Map<string, Map<string, string | undefined>>();
  const keyOf = (n: ts.Node): string | undefined =>
    ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) ? n.text : undefined;
  const handlerOf = (v: ts.Expression): string | undefined => {
    if (ts.isIdentifier(v)) return v.text;
    if (ts.isElementAccessExpression(v) && ts.isIdentifier(v.expression)) {
      const k = keyOf(v.argumentExpression);
      return k === undefined ? undefined : tables.get(v.expression.text)?.get(k);
    }
    return undefined;
  };
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          ts.isObjectLiteralExpression(d.initializer)
        ) {
          const m = new Map<string, string | undefined>();
          tables.set(d.name.text, m);
          for (const p of d.initializer.properties) {
            const k = p.name !== undefined ? keyOf(p.name) : undefined;
            if (k === undefined) continue;
            m.set(k, ts.isPropertyAssignment(p) ? handlerOf(p.initializer) : undefined);
          }
        }
    if (
      ts.isExpressionStatement(st) &&
      ts.isBinaryExpression(st.expression) &&
      st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const lhs = st.expression.left;
      if (ts.isElementAccessExpression(lhs) && ts.isIdentifier(lhs.expression)) {
        const k = keyOf(lhs.argumentExpression);
        const t = tables.get(lhs.expression.text);
        if (k !== undefined && t) t.set(k, handlerOf(st.expression.right));
      }
    }
  }
  return tables;
}

/** The files a relative module specifier may name, from the importing file. */
function resolveSpec(fromFile: string, spec: string): string[] {
  const base = join(dirname(fromFile), spec);
  const cands = [
    base,
    `${base}.js`,
    `${base}.cjs`,
    `${base}.mjs`,
    `${base}.ts`,
    join(base, "index.js"),
    join(base, "index.ts"),
  ];
  if (base.endsWith(".js")) cands.push(`${base.slice(0, -3)}.ts`);
  return cands;
}

/** Analyze one definition: references, loops, effects, tokens. */
function analyze(node: ts.Node, sourceFile: ts.SourceFile): Analysis {
  const refs: { name: string; member: string | undefined }[] = [];
  const host = new Set<string>();
  const tokens: string[] = [];
  const literals: string[] = [];
  const indexed = new Set<string>();
  let maxLoop = 0;
  let throws = false;
  let regex = false;
  let allocInLoop = false;
  let async = false;
  let nodes = 0;
  const visit = (n: ts.Node, depth: number): void => {
    nodes++;
    let d = depth;
    if (
      ts.isForStatement(n) ||
      ts.isForOfStatement(n) ||
      ts.isForInStatement(n) ||
      ts.isWhileStatement(n) ||
      ts.isDoStatement(n)
    )
      d++;
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ITERATING_METHODS.has(n.expression.name.text)
    )
      d++;
    if (d > maxLoop) maxLoop = d;
    if (ts.isThrowStatement(n)) throws = true;
    if (
      ts.isRegularExpressionLiteral(n) ||
      (ts.isNewExpression(n) && n.expression.getText(sourceFile) === "RegExp")
    )
      regex = true;
    if (
      depth > 0 &&
      (ts.isNewExpression(n) || ts.isArrayLiteralExpression(n) || ts.isObjectLiteralExpression(n))
    )
      allocInLoop = true;
    if (
      (ts.isFunctionLike(n) && hasModifier(n, ts.SyntaxKind.AsyncKeyword)) ||
      ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)) &&
        n.asteriskToken !== undefined) ||
      ts.isAwaitExpression(n)
    )
      async = true;
    if (ts.isStringLiteral(n) && n.text.length >= 2 && n.text.length <= 30 && /[a-z]/i.test(n.text))
      literals.push(n.text);
    if (
      ts.isElementAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      !ts.isStringLiteral(n.argumentExpression) &&
      !ts.isNumericLiteral(n.argumentExpression)
    )
      indexed.add(n.expression.text);
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      ts.isIdentifier(n.right)
    )
      indexed.add(n.right.text);
    if (ts.isIdentifier(n)) {
      const name = n.text;
      tokens.push(name);
      for (const [k, re] of Object.entries(HOST)) if (re.test(name)) host.add(k);
      const parent = n.parent;
      const isDecl =
        parent !== undefined &&
        (ts.isFunctionDeclaration(parent) ||
          ts.isVariableDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isClassDeclaration(parent)) &&
        parent.name === n;
      const isMemberName =
        parent !== undefined && ts.isPropertyAccessExpression(parent) && parent.name === n;
      if (!isDecl && !isMemberName) {
        const member =
          parent !== undefined && ts.isPropertyAccessExpression(parent) && parent.expression === n
            ? parent.name.text
            : undefined;
        refs.push({ name, member });
      }
    }
    ts.forEachChild(n, (c) => visit(c, d));
  };
  visit(node, 0);
  return {
    refs,
    host: [...host].sort(),
    tokens,
    literals,
    indexed: [...indexed],
    maxLoop,
    throws,
    regex,
    allocInLoop,
    async,
    nodes,
    chars: node.getEnd() - node.getStart(sourceFile),
  };
}

/** The JSDoc description that ends just above a 1-based line, without tags; null if none. */
export function docAbove(fileText: string, lineStart: number): string | null {
  const lines = fileText.split("\n");
  let end = lineStart - 2;
  while (end >= 0 && (lines[end] ?? "").trim() === "") end--;
  if (end < 0 || !(lines[end] ?? "").trim().endsWith("*/")) return null;
  let start = end;
  while (start >= 0 && !(lines[start] ?? "").includes("/*")) start--;
  if (start < 0) return null;
  const desc: string[] = [];
  for (const raw of lines.slice(start, end + 1)) {
    const l = raw
      .replace(/^\s*\/?\*+\/?/, "")
      .replace(/\*\/\s*$/, "")
      .trim();
    if (l.startsWith("@")) break;
    if (l) desc.push(l);
  }
  const text = desc.join(" ").replace(/\s+/g, " ").trim();
  return text.length === 0 ? null : text.slice(0, 300);
}

/** The definition's function-like node: itself, or a const's function or class initializer. */
function functionOf(node: DefNode): ts.Node {
  if (!ts.isVariableDeclaration(node) || !node.initializer) return node;
  // A TypeScript helper's binding is its function (#2348).
  const helper = ts.isIdentifier(node.name)
    ? helperFunctionOf(node.initializer, node.name.text)
    : undefined;
  return helper ?? node.initializer;
}

function paramNames(fn: ts.Node): string[] {
  let found: string[] | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isFunctionLike(n) && !ts.isClassDeclaration(n) && "parameters" in n) {
      found = n.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : "_"));
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return found ?? [];
}

function declaredTypes(fn: ts.Node, sf: ts.SourceFile): RootName["types"] {
  let out: RootName["types"] = null;
  const visit = (n: ts.Node): void => {
    if (out) return;
    if (ts.isFunctionLike(n) && "parameters" in n) {
      const params = n.parameters.map((p) => p.type?.getText(sf) ?? null);
      const returns = n.type?.getText(sf) ?? null;
      if (params.some((p) => p !== null) || returns !== null) out = { params, returns };
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return out;
}

/**
 * The name record of every top-level definition of a package's files. `root` is the package
 * directory, `files` absolute paths of its sources, `pkg` its name. Files that do not parse are
 * left out.
 */
export function namePackage(root: string, files: readonly string[], pkg: string): RootName[] {
  const parsed = new Map<string, ParsedFile | null>();
  const fileOf = (abs: string): ParsedFile | null => {
    if (!parsed.has(abs)) {
      try {
        parsed.set(abs, parseFile(abs, relative(root, abs)));
      } catch {
        parsed.set(abs, null);
      }
    }
    return parsed.get(abs) ?? null;
  };
  interface Node {
    readonly key: string;
    readonly abs: string;
    readonly name: string;
    readonly callees: Set<string>;
    a: Analysis | null;
    exported: boolean;
  }
  const graph = new Map<string, Node>();
  const keyOf = (abs: string, name: string): string => `${abs}#${name}`;
  const split = (k: string): [string, string] => {
    const i = k.lastIndexOf("#");
    return [k.slice(0, i), k.slice(i + 1)];
  };
  const resolveExport = (abs: string, exported: string, depth = 0): string | null => {
    const pf = fileOf(abs);
    if (!pf || depth > 5) return null;
    if (exported === "*" || exported === "default") {
      const local = pf.exportsMap.get("default");
      return local !== undefined && pf.defs.has(local) ? keyOf(abs, local) : null;
    }
    const local = pf.exportsMap.get(exported) ?? exported;
    if (pf.defs.has(local)) return keyOf(abs, local);
    const imp = pf.imports.get(local);
    if (imp)
      for (const c of resolveSpec(abs, imp.spec))
        if (fileOf(c))
          return resolveExport(c, imp.imported === "*" ? exported : imp.imported, depth + 1);
    return null;
  };
  // `given`: an exported value's declaration (#2024), analyzed as a definition is, so its closure
  // is what the call that computes it reaches.
  const nodeInfo = (abs: string, name: string, given?: DefNode): Node => {
    const k = keyOf(abs, name);
    const known = graph.get(k);
    if (known) return known;
    const pf = fileOf(abs);
    const info: Node = { key: k, abs, name, callees: new Set(), a: null, exported: false };
    graph.set(k, info);
    const node = given ?? pf?.defs.get(name);
    if (!pf || !node) return info;
    const analysis = analyze(node, pf.sf);
    // A reference to a name bound to a Node built-in is a host API of this definition.
    const used = analysis.refs.flatMap((r) => pf.builtins.get(r.name) ?? []);
    info.a =
      used.length > 0
        ? { ...analysis, host: [...new Set([...analysis.host, ...used])].sort() }
        : analysis;
    info.exported = [...pf.exportsMap.values()].includes(name);
    for (const r of info.a.refs) {
      if (r.name === name) {
        info.callees.add(k); // direct recursion
        continue;
      }
      if (pf.defs.has(r.name)) info.callees.add(keyOf(abs, r.name));
      // `bcrypt.hashSync(…)`: a property-assigned definition of this file.
      if (pf.propObjects.has(r.name) && r.member !== undefined && pf.defs.has(r.member))
        info.callees.add(keyOf(abs, r.member));
      const imp = pf.imports.get(r.name);
      if (imp) {
        const target = imp.imported === "*" ? (r.member ?? "default") : imp.imported;
        for (const c of resolveSpec(abs, imp.spec)) {
          if (!fileOf(c)) continue;
          const t = resolveExport(c, target);
          if (t) info.callees.add(t);
          break;
        }
      }
    }
    for (const c of info.callees) nodeInfo(...split(c));
    return info;
  };
  const sortedFiles = [...files].sort();
  // Another module of the package exporting a definition under another name (semver's
  // `const simplifyRange = require('./ranges/simplify'); module.exports = { simplifyRange, … }`):
  // the definition is exported as that name too (NAMES_VERSION 19).
  const reexportedAs = new Map<string, Set<string>>();
  for (const abs of sortedFiles) {
    const pf = fileOf(abs);
    if (!pf) continue;
    for (const [exported, local] of pf.exportsMap) {
      if (exported === "default" || pf.defs.has(local)) continue;
      const imp = pf.imports.get(local);
      if (imp === undefined) continue;
      const c = resolveSpec(abs, imp.spec).find((f) => fileOf(f));
      const key =
        c === undefined ? null : resolveExport(c, imp.imported === "*" ? "default" : imp.imported);
      if (key === null || split(key)[1] === exported) continue;
      const set = reexportedAs.get(key) ?? new Set<string>();
      set.add(exported);
      reexportedAs.set(key, set);
    }
  }
  const exportedAsWith = (
    own: { exportedAs?: readonly string[] },
    key: string,
  ): { exportedAs?: readonly string[] } => {
    const more = reexportedAs.get(key);
    if (more === undefined) return own;
    return { exportedAs: [...new Set([...(own.exportedAs ?? []), ...more])].sort() };
  };
  for (const abs of sortedFiles) {
    const pf = fileOf(abs);
    if (pf) for (const n of pf.defs.keys()) nodeInfo(abs, n);
  }
  for (const abs of sortedFiles) {
    const pf = fileOf(abs);
    if (pf) for (const [n, d] of pf.exportedValues) nodeInfo(abs, n, d);
  }
  const closureOf = (k: string): Set<string> => {
    const seen = new Set<string>();
    const stack = [k];
    while (stack.length > 0) {
      const x = stack.pop() as string;
      if (seen.has(x)) continue;
      seen.add(x);
      for (const c of graph.get(x)?.callees ?? []) stack.push(c);
    }
    return seen;
  };
  const callers = new Map<string, Set<string>>();
  for (const [k, info] of graph)
    for (const c of info.callees)
      if (c !== k) {
        const s = callers.get(c) ?? new Set<string>();
        s.add(k);
        callers.set(c, s);
      }
  // The nearest exported caller chain (breadth-first over callers).
  const entryPath = (k: string): string[] => {
    if (graph.get(k)?.exported) return [k];
    const prev = new Map<string, string | null>([[k, null]]);
    const queue = [k];
    while (queue.length > 0) {
      const x = queue.shift() as string;
      for (const c of [...(callers.get(x) ?? [])].sort()) {
        if (prev.has(c)) continue;
        prev.set(c, x);
        if (graph.get(c)?.exported) {
          const path = [c];
          for (let y: string | null = x; y !== null; y = prev.get(y) ?? null) path.push(y);
          return path;
        }
        queue.push(c);
      }
    }
    return [k];
  };
  const rel = (k: string): string => {
    const [abs, name] = split(k);
    return `${relative(root, abs)}#${name}`;
  };

  const records: RootName[] = [];
  for (const abs of sortedFiles) {
    const pf = fileOf(abs);
    if (!pf) continue;
    for (const [name, node] of [...pf.defs].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
      const top = graph.get(keyOf(abs, name)) as Node;
      const a = top.a as Analysis;
      const closure = closureOf(top.key);
      closure.delete(top.key);
      const all = [
        a,
        ...[...closure].flatMap((k) => (graph.get(k)?.a ? [graph.get(k)?.a as Analysis] : [])),
      ];
      const tokenCounts = new Map<string, number>();
      for (const x of all)
        for (const t of x.tokens)
          for (const w of words(t)) tokenCounts.set(w, (tokenCounts.get(w) ?? 0) + 1);
      const ownWords = new Set(words(name));
      const domain = [...tokenCounts]
        .filter(([w]) => !ownWords.has(w) && !COMMON_WORDS.test(w))
        .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))
        .slice(0, 8)
        .map(([w]) => w);
      const recursive = [...top.callees].some((c) => c === top.key || closureOf(c).has(top.key));
      const path = entryPath(top.key);
      const anchor =
        pf.anchors.get(name) ??
        (ts.isVariableDeclaration(node) ? (node.parent?.parent ?? node) : node);
      const line = pf.sf.getLineAndCharacterOfPosition(anchor.getStart(pf.sf)).line + 1;
      const fn = functionOf(node);
      records.push({
        version: NAMES_VERSION,
        id: `${pf.file}#${name}`,
        pkg,
        file: pf.file,
        name,
        line,
        offset: anchor.getStart(pf.sf) - pf.delta,
        end: anchor.getEnd() - pf.delta,
        exported: top.exported,
        ...exportedAsWith(exportedAsOf(pf.exportsMap, name), top.key),
        entryPath: path.length > 1 ? path.map((k) => split(k)[1]) : [],
        params: paramNames(fn),
        types: declaredTypes(fn, pf.sf),
        doc: docAbove(pf.text, line),
        callees: [...top.callees]
          .filter((c) => c !== top.key)
          .map((c) => split(c)[1])
          .sort(),
        closureSize: closure.size,
        closureKeys: [...closure].map(rel).sort(),
        closureNodes: all.reduce((n, x) => n + x.nodes, 0),
        closureChars: all.reduce((n, x) => n + x.chars, 0),
        fanIn: callers.get(top.key)?.size ?? 0,
        effects: {
          host: [...new Set(all.flatMap((x) => x.host))].sort(),
          throws: all.some((x) => x.throws),
          async: a.async,
        },
        perf: {
          loopDepth: a.maxLoop,
          closureLoopDepth: Math.max(...all.map((x) => x.maxLoop)),
          recursive,
          regex: all.some((x) => x.regex),
          allocInLoop: all.some((x) => x.allocInLoop),
        },
        domain,
        literals: [...new Set(all.flatMap((x) => x.literals))].slice(0, 6),
        cases: [...new Set(a.indexed.flatMap((t) => [...(pf.tables.get(t)?.keys() ?? [])]))].sort(),
      });
    }
    for (const [name, d] of [...pf.exportedValues].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
      const anchor = d.parent?.parent ?? d;
      const line = pf.sf.getLineAndCharacterOfPosition(anchor.getStart(pf.sf)).line + 1;
      // What the expression that computes it reaches (NAMES_VERSION 5): lodash's `camelCase =
      // createCompounder(…)` reaches the compounder's closure, not nothing.
      const top = graph.get(keyOf(abs, name));
      const closure = top !== undefined ? closureOf(top.key) : new Set<string>();
      if (top !== undefined) closure.delete(top.key);
      const all = [
        ...(top?.a ? [top.a] : []),
        ...[...closure].flatMap((k) => (graph.get(k)?.a ? [graph.get(k)?.a as Analysis] : [])),
      ];
      records.push({
        version: NAMES_VERSION,
        id: `${pf.file}#${name}`,
        pkg,
        file: pf.file,
        name,
        line,
        offset: anchor.getStart(pf.sf) - pf.delta,
        end: anchor.getEnd() - pf.delta,
        exported: true,
        ...exportedAsOf(pf.exportsMap, name),
        entryPath: [],
        params: [],
        types: null,
        doc: docAbove(pf.text, line),
        callees: [...(top?.callees ?? [])]
          .filter((c) => c !== top?.key)
          .map((c) => split(c)[1])
          .sort(),
        closureSize: closure.size,
        closureKeys: [...closure].map(rel).sort(),
        closureNodes: all.reduce((n, x) => n + x.nodes, 0),
        closureChars:
          anchor.getEnd() -
          anchor.getStart(pf.sf) +
          [...closure].reduce((n, k) => n + (graph.get(k)?.a?.chars ?? 0), 0),
        fanIn: 0,
        effects: {
          host: [...new Set(all.flatMap((x) => x.host))].sort(),
          throws: all.some((x) => x.throws),
          async: false,
        },
        perf: {
          loopDepth: 0,
          closureLoopDepth: 0,
          recursive: false,
          regex: false,
          allocInLoop: false,
        },
        domain: [],
        literals: [],
        cases: [],
        value: true,
      });
    }
  }
  return records;
}

/** The fields a rendering includes. */
/**
 * Why a package's entry gives no root, from its text (#2128: a shave that names nothing says why,
 * not nothing). In order: it exports nothing (its use is what it does as it loads, a polyfill); its
 * top level is one call of a function it writes there (a bundler's bootstrap, an IIFE), inside which
 * the shave names no definition; or what it exports is no function or named value.
 */
export function noRootReason(source: string): string {
  const sf = ts.createSourceFile("entry.js", source, ts.ScriptTarget.Latest, true);
  let exportsSomething = false;
  const visit = (n: ts.Node): void => {
    if (exportsSomething) return;
    if (
      (ts.isIdentifier(n) && (n.text === "exports" || n.text === "module")) ||
      n.kind === ts.SyntaxKind.ExportKeyword
    ) {
      exportsSomething = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!exportsSomething)
    return "it exports nothing: its use is what it does as it loads (a polyfill, say)";
  const statements = sf.statements.filter(
    (st) => !(ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)),
  );
  const wrapperCall = (st: ts.Statement): boolean => {
    if (!ts.isExpressionStatement(st)) return false;
    let e: ts.Expression = st.expression;
    while (ts.isParenthesizedExpression(e) || ts.isPrefixUnaryExpression(e))
      e = ts.isParenthesizedExpression(e) ? e.expression : e.operand;
    if (!ts.isCallExpression(e)) return false;
    let callee: ts.Expression = e.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    return [callee, ...e.arguments].some(
      (f) => ts.isFunctionExpression(f) || ts.isArrowFunction(f),
    );
  };
  if (statements.length > 0 && statements.every(wrapperCall))
    return "its top level is one call of a function written there (a bundler's bootstrap or an IIFE), and the shave names no definition inside it";
  return "what it exports is no function or named value the shave names (an object literal, say)";
}

export const NAME_FIELDS = [
  "identity",
  "signature",
  "doc",
  "composition",
  "effects",
  "perf",
  "domain",
] as const;

/** The rendered name of a record: the text search indexes. */
export function renderName(
  r: RootName,
  fields: readonly (typeof NAME_FIELDS)[number][] = NAME_FIELDS,
): string {
  const on = new Set(fields);
  const parts: string[] = [];
  const sig = r.value
    ? on.has("signature")
      ? " (a value)"
      : ""
    : on.has("signature")
      ? `(${r.params.map((p, i) => (r.types?.params[i] ? `${p}: ${r.types.params[i]}` : p)).join(", ")})${r.types?.returns ? ` → ${r.types.returns}` : ""}`
      : "";
  const ident = on.has("identity")
    ? `${r.pkg.replace(/-\d[\d.]*$/, "")} › ${r.entryPath.length > 1 ? r.entryPath.join(" › ") : r.name}`
    : r.name;
  const as =
    on.has("identity") && r.exportedAs !== undefined && r.exportedAs.length > 0
      ? ` (exported as ${r.exportedAs.join(", ")})`
      : "";
  parts.push(`${ident}${sig}${on.has("identity") && r.exported ? " [entry]" : ""}${as}`);
  if (on.has("doc") && r.doc) parts.push(r.doc);
  if (on.has("composition") && (r.closureSize > 0 || r.callees.length > 0))
    parts.push(
      `calls ${r.callees.slice(0, 8).join(", ") || "nothing"}; closure ${r.closureSize} definitions, ${r.closureNodes} nodes; used by ${r.fanIn}`,
    );
  if (on.has("effects")) {
    const e = [r.effects.host.length === 0 ? "no host APIs" : `uses ${r.effects.host.join(", ")}`];
    if (r.effects.throws) e.push("throws");
    if (r.effects.async) e.push("async");
    parts.push(e.join("; "));
  }
  if (on.has("perf")) {
    const p = [
      r.perf.loopDepth === 0
        ? "no loops of its own"
        : `loops nested ${r.perf.loopDepth} deep (~O(n^${r.perf.loopDepth}) static estimate)`,
    ];
    if (r.perf.closureLoopDepth > r.perf.loopDepth)
      p.push(`callees nest up to ${r.perf.closureLoopDepth}`);
    if (r.perf.recursive) p.push("recursive");
    if (r.perf.regex) p.push("regex");
    if (r.perf.allocInLoop) p.push("allocates in loops");
    parts.push(p.join("; "));
  }
  if (on.has("domain") && r.cases.length >= 3)
    parts.push(
      `cases: ${r.cases.slice(0, 60).join(" ")}${r.cases.length > 60 ? ` (and ${r.cases.length - 60} more)` : ""}`,
    );
  if (on.has("domain") && r.domain.length > 0)
    parts.push(
      `about: ${r.domain.join(" ")}${r.literals.length > 0 ? `; literals ${r.literals.map((l) => JSON.stringify(l)).join(" ")}` : ""}`,
    );
  return parts.join("\n");
}
