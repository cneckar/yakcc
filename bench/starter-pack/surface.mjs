// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/surface.mjs
//
// Where a starter root's surface types come from (the steward's ruling of 01:35 UTC 12-22 on
// cneckar/yakcc#2348). A published package's surface types are written down already, so they are
// read in this order, and only then from the contract:
//   1. bundled: the package's own declarations at the pinned version, either a `.d.ts` beside the
//      root's file that declares the function by its name, or the package's types entry (`types`,
//      `typings`, or the types condition of `exports["."]`) exporting it by that name;
//   2. `@types/<package>` at the version DefinitelyTyped pairs with it (the highest with the same
//      major and minor, else the same major and a lower minor), pinned by its integrity;
//   3. the contract, when it types every parameter and the return.
// A declared signature types the surface when it has one call signature and no parameter or
// return is `any`. A declared `unknown` is allowed: the body is then checked against it, and a
// body that reads an `unknown` without narrowing it does not check.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ts = createRequire(join(REPO, "packages", "cli", "package.json"))("typescript");

const OPTIONS = {
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  allowJs: false,
};

/** The declaration file of a JavaScript file beside it, if the package ships one. */
export function besideDeclaration(file) {
  const base = file.replace(/\.(c|m)?js$/, "");
  for (const ext of [".d.ts", ".d.cts", ".d.mts"]) if (existsSync(base + ext)) return base + ext;
  return undefined;
}

/**
 * The declaration file the package's `exports` map pairs with a JavaScript file: a conditions
 * object naming `types: T` beside a file F (`default`, `require`, `import`, `node`) types F's
 * directory from T's, so `<dir of F>/x.js` is declared by `<dir of T>/x.d.ts`.
 */
export function pairedDeclaration(pkgRoot, file) {
  const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
  const pairs = [];
  const walk = (e) => {
    if (e === null || typeof e !== "object") return;
    if (Array.isArray(e)) return e.forEach(walk);
    if (typeof e.types === "string")
      for (const k of ["default", "require", "import", "node"])
        if (typeof e[k] === "string") pairs.push([e[k], e.types]);
    for (const v of Object.values(e)) walk(v);
  };
  walk(pkg.exports);
  if (typeof pkg.main === "string" && typeof (pkg.types ?? pkg.typings) === "string")
    pairs.push([pkg.main, pkg.types ?? pkg.typings]);
  for (const [js, dts] of pairs) {
    const jsDir = dirname(join(pkgRoot, js));
    const dtsDir = dirname(join(pkgRoot, dts));
    if (jsDir === dtsDir || !file.startsWith(`${jsDir}/`)) continue;
    const found = besideDeclaration(join(dtsDir, file.slice(jsDir.length + 1)));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The package's types entry: `types`, `typings`, or the types condition of `exports["."]`. */
export function typesEntry(pkgRoot) {
  const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
  const pick = (e) => {
    if (typeof e === "string") return /\.d\.[cm]?ts$/.test(e) ? e : undefined;
    if (e === null || typeof e !== "object") return undefined;
    if (Array.isArray(e)) return e.map(pick).find(Boolean);
    for (const k of ["types", "require", "node", "import", "default"])
      if (k in e) {
        const v = pick(e[k]);
        if (v !== undefined) return v;
      }
    return undefined;
  };
  const ex = pkg.exports;
  const dot =
    ex !== undefined && typeof ex === "object" && !Array.isArray(ex) && "." in ex ? ex["."] : ex;
  const spec = pick(dot) ?? pkg.types ?? pkg.typings;
  if (spec !== undefined && existsSync(join(pkgRoot, spec))) return join(pkgRoot, spec);
  if (existsSync(join(pkgRoot, "index.d.ts"))) return join(pkgRoot, "index.d.ts");
  return undefined;
}

/** `@types/<package>`'s name for a package name. */
const typesName = (name) =>
  `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;

/**
 * `@types/<package>` at the version paired with `version`, unpacked under `work/types`, with its
 * integrity; undefined when DefinitelyTyped has none for that major.
 */
export function definitelyTyped(name, version, work) {
  const types = typesName(name);
  const view = spawnSync("npm", ["view", types, "versions", "--json"], { encoding: "utf8" });
  if (view.status !== 0) return undefined;
  let versions;
  try {
    versions = [].concat(JSON.parse(view.stdout));
  } catch {
    return undefined;
  }
  const [major, minor] = version.split(".").map(Number);
  const parse = (v) => v.split(/[.-]/).map(Number);
  const stable = versions.filter((v) => /^\d+\.\d+\.\d+$/.test(v));
  const sameMinor = stable.filter((v) => parse(v)[0] === major && parse(v)[1] === minor);
  const lower = stable.filter((v) => parse(v)[0] === major && parse(v)[1] < minor);
  const byVersion = (a, b) => {
    const [x, y] = [parse(a), parse(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  };
  const chosen = (sameMinor.length > 0 ? sameMinor : lower).sort(byVersion).at(-1);
  if (chosen === undefined) return undefined;
  const dir = join(work, "types", `${types.replace("/", "__")}@${chosen}`);
  const integrity = spawnSync("npm", ["view", `${types}@${chosen}`, "dist.integrity"], {
    encoding: "utf8",
  }).stdout.trim();
  mkdirSync(dir, { recursive: true });
  const unpacked = () =>
    readdirSync(dir)
      .filter((f) => !f.endsWith(".tgz"))
      .map((f) => join(dir, f))
      .find((f) => existsSync(join(f, "package.json")));
  if (unpacked() === undefined) {
    // npm pack checks the tarball against the registry's integrity.
    const pack = spawnSync("npm", ["pack", `${types}@${chosen}`, "--pack-destination", dir], {
      encoding: "utf8",
    });
    if (pack.status !== 0) return undefined;
    const tgz = readdirSync(dir).find((f) => f.endsWith(".tgz"));
    if (tgz === undefined) return undefined;
    spawnSync("tar", ["xzf", join(dir, tgz), "-C", dir]);
  }
  // A DefinitelyTyped tarball unpacks to a folder named after the package, not `package`.
  const root = unpacked();
  return root === undefined ? undefined : { root, version: chosen, integrity };
}

/**
 * A declared type written out for the differential's generator: a named object type (an options
 * interface, a record the function reads) as the object literal type of its properties, an array
 * of one by its element, a union member by member, a function type by its parameters and return,
 * a string-indexed one as a `Record`, to a depth of six; the rest as the checker writes it. The
 * generator knows the literal forms, not the names a package declares.
 */
function shapeOf(checker, t, at, depth) {
  const write = (x) => checker.typeToString(x, undefined, ts.TypeFormatFlags.NoTruncation);
  if (depth > 6) return write(t);
  if (t.isUnion()) {
    // `boolean` is the union `true | false` to the checker.
    if (t.types.every((x) => x.flags & ts.TypeFlags.BooleanLiteral)) return "boolean";
    return t.types.map((x) => parenthesized(shapeOf(checker, x, at, depth))).join(" | ");
  }
  if (checker.isArrayType(t)) {
    const [element] = checker.getTypeArguments(t);
    return `${parenthesized(shapeOf(checker, element, at, depth + 1))}[]`;
  }
  // A type parameter of a generic function: a key when it is bounded by `PropertyKey` (a map's or
  // a record's key, which the generator draws from a small set so that lookups find something),
  // else its default or its constraint, else any value.
  if (t.flags & ts.TypeFlags.TypeParameter) {
    const bound = t.getConstraint();
    if (bound !== undefined && write(bound) === "PropertyKey") return "PropertyKey";
    const given = t.getDefault() ?? bound;
    return given === undefined ? "unknown" : shapeOf(checker, given, at, depth + 1);
  }
  // A map or a set of the language's library, by what it holds.
  const library = t.getSymbol()?.name;
  if (
    (library === "Map" ||
      library === "ReadonlyMap" ||
      library === "Set" ||
      library === "ReadonlySet") &&
    t.flags & ts.TypeFlags.Object
  ) {
    const args = checker.getTypeArguments(t).map((x) => shapeOf(checker, x, at, depth + 1));
    if (library.endsWith("Map") && args.length === 2) return `Map<${args[0]}, ${args[1]}>`;
    if (library.endsWith("Set") && args.length === 1) return `Set<${args[0]}>`;
  }
  // An intersection of object types (`Options & CallbackOption`) is one object of all their
  // properties, written out as one, so the generator draws values of it.
  const merged =
    t.isIntersection() &&
    t.types.every(
      (x) =>
        x.flags & ts.TypeFlags.Object &&
        !checker.isArrayType(x) &&
        !checker.isTupleType(x) &&
        x.getCallSignatures().length === 0,
    );
  if (!(t.flags & ts.TypeFlags.Object || merged) || checker.isTupleType(t)) return write(t);
  const calls = t.getCallSignatures();
  if (calls.length === 1 && t.getProperties().length === 0) {
    const sig = calls[0];
    const params = sig
      .getParameters()
      .map(
        (p, i) =>
          `a${i}: ${shapeOf(checker, checker.getTypeOfSymbolAtLocation(p, at), at, depth + 1)}`,
      );
    return `(${params.join(", ")}) => ${shapeOf(checker, sig.getReturnType(), at, depth + 1)}`;
  }
  // A type of the language's library (Date, Map, RegExp, Uint8Array) is written by its name.
  const declaredIn = t.getSymbol()?.declarations?.[0]?.getSourceFile().fileName ?? "";
  if (calls.length > 0 || /\/typescript\/lib\/|\/@types\/node\//.test(declaredIn)) return write(t);
  const props = t.getProperties();
  const index = t.getStringIndexType();
  if (props.length === 0 && index !== undefined)
    return `Record<string, ${shapeOf(checker, index, at, depth + 1)}>`;
  if (props.length === 0 || index !== undefined) return write(t);
  const fields = props.map((p) => {
    const optional = (p.flags & ts.SymbolFlags.Optional) !== 0;
    const pt = checker.getTypeOfSymbolAtLocation(p, at);
    // An optional property's type is `T | undefined` to the checker: the `?` says it.
    const own = optional && pt.isUnion() ? checker.getNonNullableType(pt) : pt;
    return `${JSON.stringify(p.name)}${optional ? "?" : ""}: ${shapeOf(checker, own, at, depth + 1)}`;
  });
  return `{ ${fields.join("; ")} }`;
}

/** A type in parentheses when it is a union or a function type, as an array element or a member. */
const parenthesized = (x) => (/[|]|=>/.test(x) && !/^[({[].*[)}\]]$/.test(x) ? `(${x})` : x);

/** The one call signature `name` has in a declaration file, by its exports or (beside) its locals. */
function signatureIn(dts, name, { locals }) {
  const program = ts.createProgram([dts], OPTIONS);
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(dts);
  if (sf === undefined) return undefined;
  let symbol;
  const module = checker.getSymbolAtLocation(sf);
  const exports = module === undefined ? [] : checker.getExportsOfModule(module);
  const resolved = (x) => (x.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(x) : x);
  symbol = exports.find((x) => x.name === name);
  let exportName = symbol === undefined ? undefined : name;
  // `export = name`: the module is the function, reached as the default import.
  const assigned = module === undefined ? undefined : checker.resolveExternalModuleSymbol(module);
  if (
    symbol === undefined &&
    assigned !== undefined &&
    assigned !== module &&
    assigned.name === name
  ) {
    symbol = assigned;
    exportName = "=";
  }
  if (symbol === undefined && locals)
    for (const st of sf.statements)
      if (ts.isFunctionDeclaration(st) && st.name?.text === name)
        symbol = checker.getSymbolAtLocation(st.name);
  if (symbol === undefined) return undefined;
  symbol = resolved(symbol);
  // A declaration beside the file that exports the function under another name (`export default`).
  exportName ??= exports.find((x) => resolved(x) === symbol)?.name;
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (decl === undefined) return undefined;
  const signatures = checker.getTypeOfSymbolAtLocation(symbol, decl).getCallSignatures();
  if (signatures.length === 0) return undefined;
  const isAny = (t) => (t.flags & ts.TypeFlags.Any) !== 0;
  // Each call signature: one, or the declaration's overloads, every one a call the body must take.
  const overloads = signatures.map((sig) => signatureOf(checker, sig, decl));
  const typed =
    exportName !== undefined &&
    overloads.every((o) => !o.params.some((p) => p.any) && !o.anyReturn);
  return {
    dts,
    exportName,
    params: overloads[0].params,
    returns: overloads[0].returns,
    ...(overloads.length > 1 ? { overloads } : {}),
    typed,
  };
}

/** One call signature's parameters (name, type, shape, any, optional, rest) and return. */
function signatureOf(checker, sig, decl) {
  const isAny = (t) => (t.flags & ts.TypeFlags.Any) !== 0;
  const params = sig.getParameters().map((p) => {
    const t = checker.getTypeOfSymbolAtLocation(p, decl);
    const pd = p.valueDeclaration;
    return {
      name: p.name,
      type: checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation),
      shape: shapeOf(checker, t, decl, 0),
      any: isAny(t),
      optional:
        pd !== undefined &&
        ts.isParameter(pd) &&
        (pd.questionToken !== undefined || pd.initializer !== undefined),
      rest: pd !== undefined && ts.isParameter(pd) && pd.dotDotDotToken !== undefined,
    };
  });
  const ret = sig.getReturnType();
  return {
    params,
    returns: checker.typeToString(ret, undefined, ts.TypeFormatFlags.NoTruncation),
    returnsShape: shapeOf(checker, ret, decl, 0),
    anyReturn: isAny(ret),
  };
}

/**
 * The declared parameters the differential's generator draws from (its fourth argument, as JSON):
 * of the one signature, or of each overload; and the declared return, so a function it returns is
 * called too. Undefined where the surface has no signature.
 */
export function differentialParams(signature) {
  if (signature === undefined) return undefined;
  const paramsOf = (ps) =>
    ps.map((q) => ({ type: q.shape ?? q.type, optional: q.optional, rest: q.rest }));
  return JSON.stringify(
    signature.overloads === undefined
      ? { params: paramsOf(signature.params), returns: signature.returnsShape ?? signature.returns }
      : {
          overloads: signature.overloads.map((o) => paramsOf(o.params)),
          overloadReturns: signature.overloads.map((o) => o.returnsShape ?? o.returns),
        },
  );
}

/**
 * Where the surface of `<file>#<name>` in a package can be typed from: { source, signature, ... }
 * with source "bundled", "@types@<version>", "contract" or "none".
 */
export function surfaceSource({ pkgRoot, pkgName, version, file, name, contractTyped, work }) {
  const tried = [];
  const beside = besideDeclaration(file) ?? pairedDeclaration(pkgRoot, file);
  if (beside !== undefined) {
    const s = signatureIn(beside, name, { locals: true });
    if (s?.typed) return { source: "bundled", signature: s };
    if (s !== undefined) tried.push({ at: "bundled", ...s, dts: undefined });
  }
  const entry = typesEntry(pkgRoot);
  if (entry !== undefined && entry !== beside) {
    const s = signatureIn(entry, name, { locals: false });
    if (s?.typed) return { source: "bundled", signature: s };
    if (s !== undefined) tried.push({ at: "bundled", ...s, dts: undefined });
  }
  if (entry === undefined && beside === undefined) {
    const dt = definitelyTyped(pkgName, version, work);
    const dts = dt === undefined ? undefined : typesEntry(dt.root);
    if (dts !== undefined) {
      const s = signatureIn(dts, name, { locals: false });
      if (s?.typed)
        return {
          source: `@types@${dt.version}`,
          signature: s,
          types: { name: typesName(pkgName), version: dt.version, integrity: dt.integrity },
        };
      if (s !== undefined) tried.push({ at: `@types@${dt.version}`, ...s, dts: undefined });
    }
  }
  if (contractTyped) return { source: "contract" };
  return { source: "none", tried };
}

/** Node's own types, as the strict check has them: the `@types` folder holding `@types/node`. */
const NODE_TYPES = dirname(
  dirname(
    createRequire(join(REPO, "packages", "duc", "package.json")).resolve(
      "@types/node/package.json",
    ),
  ),
);

/** The module specifier that reaches a declaration file by its JavaScript name. */
const specifier = (dts) =>
  dts.endsWith(".d.cts")
    ? `${dts.slice(0, -6)}.cjs`
    : dts.endsWith(".d.mts")
      ? `${dts.slice(0, -6)}.mjs`
      : dts.slice(0, -5);

/**
 * Whether the emitted body type-checks against its declared signature: the root's function in
 * the strict text is given the declared parameter and return types (`Parameters<D>[i]`,
 * `ReturnType<D>`, D the declaration's type), and `tsc --strict` checks the result, written to
 * `checkFile`. Returns { widened } (the local `let`s widened `any`) when it checks, else { error }.
 */
export function checkAgainstDeclaration(strictText, name, signature, checkFile) {
  // An overloaded declaration: the body checks against the overloads' union, as TypeScript checks
  // the body of an overloaded function against its implementation signature (the steward's ruling
  // of 20:40 UTC 12-23 on #1667). Each parameter is the union of the overloads' parameters there,
  // the return the union of their returns; that each overload is kept is the differential's.
  if (signature.overloads !== undefined) {
    const checked = checkOne(strictText, name, signature, checkFile, true);
    return checked.error === undefined
      ? checked
      : { error: `the union of its ${signature.overloads.length} overloads: ${checked.error}` };
  }
  return checkOne(strictText, name, signature, checkFile, false);
}

/** The check against the declaration's one signature, or (`union`) its overloads' union. */
function checkOne(strictText, name, signature, checkFile, union) {
  const params = union
    ? signature.overloads.reduce((m, o) => (o.params.length > m.length ? o.params : m), [])
    : signature.params;
  if ((union ? signature.overloads.flatMap((o) => o.params) : params).some((p) => p.rest))
    return { error: "a rest parameter, which the check does not place" };
  const sf = ts.createSourceFile("closure.ts", strictText, ts.ScriptTarget.Latest, true);
  // The function the root's name binds: declared by it, or the function or arrow a variable or a
  // property of that name is initialized with (`{ "validate": (…) => … }["validate"]`). Of a
  // declaration written with its overloads, the one with a body: the signatures before it have none.
  const isFn = (n) => n !== undefined && (ts.isFunctionExpression(n) || ts.isArrowFunction(n));
  const keyOf = (n) => (ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : undefined);
  let fn;
  const visit = (n) => {
    if (fn !== undefined) return;
    if (ts.isFunctionDeclaration(n) && n.name?.text === name && n.body !== undefined) fn = n;
    else if (ts.isVariableDeclaration(n) && keyOf(n.name) === name && isFn(n.initializer))
      fn = n.initializer;
    else if (ts.isPropertyAssignment(n) && keyOf(n.name) === name && isFn(n.initializer))
      fn = n.initializer;
    if (fn === undefined) ts.forEachChild(n, visit);
  };
  visit(sf);
  if (fn === undefined || fn.body === undefined)
    return { error: `no function declaration ${name} in the emitted text` };
  const edits = [];
  fn.parameters.forEach((p, i) => {
    // A parameter past the declaration's (or the longest overload's) arity: a call passes nothing.
    const text = i < params.length ? `: Parameters<__Declared>[${i}]` : ": undefined";
    if (p.type !== undefined)
      edits.push({ pos: p.type.getFullStart() - 1, end: p.type.getEnd(), text });
    else edits.push({ pos: p.name.getEnd(), end: p.name.getEnd(), text });
  });
  const close = fn.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.CloseParenToken);
  const ret = ": ReturnType<__Declared>";
  if (fn.type !== undefined)
    edits.push({ pos: fn.type.getFullStart() - 1, end: fn.type.getEnd(), text: ret });
  else if (close !== undefined) edits.push({ pos: close.getEnd(), end: close.getEnd(), text: ret });
  let text = strictText;
  for (const e of edits.sort((a, b) => b.pos - a.pos))
    text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  const module = `typeof import(${JSON.stringify(specifier(signature.dts))})`;
  // `export =`: the module is the function.
  const declared =
    signature.exportName === "=" ? module : `${module}[${JSON.stringify(signature.exportName)}]`;
  if (!union) text = `type __Declared = ${declared};\n${text}`;
  else {
    // `T extends { (...a: infer A0): infer R0; …; (...a: infer An): infer Rn }` infers each of the
    // n overloads in order, when T has exactly n.
    const n = signature.overloads.length;
    const sigs = Array.from({ length: n }, (_, i) => `(...a: infer A${i}): infer R${i}`).join("; ");
    const pairs = Array.from({ length: n }, (_, i) => `[A${i}, R${i}]`).join(", ");
    text = [
      `type __Overloads<T> = T extends { ${sigs} } ? [${pairs}] : never;`,
      `type __Union = __Overloads<${declared}>[number];`,
      "type __Declared = (...a: __Union[0]) => __Union[1];",
      text,
    ].join("\n");
  }
  // The lowering's join variables (`let $v1$ = $v0; if (…) $v1$ = …`) take their type from their
  // first value, which a declared parameter now gives: a local `let` an error traces to is
  // widened `any`, as the strict pass widens it, and counted in the body; so is a parameter of a
  // function the body makes and names, written `p = undefined`. An error that traces to the root's
  // parameters or its return is the body disagreeing with its declaration.
  const options = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2024,
    lib: ["lib.es2024.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    esModuleInterop: true,
    types: ["node"],
    typeRoots: [NODE_TYPES],
  };
  let widened = 0;
  for (let round = 0; ; round++) {
    writeFileSync(checkFile, text);
    const program = ts.createProgram([checkFile], options);
    const file = program.getSourceFile(checkFile);
    const checker = program.getTypeChecker();
    const errors = ts
      .getPreEmitDiagnostics(program, file)
      .filter((d) => d.category === ts.DiagnosticCategory.Error);
    if (errors.length === 0) return { widened };
    // Widenings first, then the check again: an error past a widened `let` (a `const` its value
    // flows into) can go with it. A round that widens nothing ends with the first error.
    const lets = new Map();
    for (const d of errors) {
      const decls =
        d.start === undefined || round >= 20 ? undefined : localLet(file, checker, d.start);
      for (const decl of decls ?? []) lets.set(decl.name.getEnd(), decl);
    }
    if (lets.size === 0) {
      const d = errors[0];
      return {
        error: `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ").slice(0, 160)}`,
      };
    }
    for (const at of [...lets.keys()].sort((a, b) => b - a))
      text = `${text.slice(0, at)}: any${text.slice(at)}`;
    widened += lets.size;
  }
}

/**
 * The untyped local `let` the error at `pos` is about: the identifier there, or the left side of
 * the assignment or the receiver of the property access it sits in, declared by such a `let`.
 */
function localLet(file, checker, pos) {
  let node = file;
  for (;;) {
    const child = node.getChildren(file).find((c) => c.getStart(file) <= pos && pos < c.getEnd());
    if (child === undefined) break;
    node = child;
  }
  const candidates = [];
  for (let n = node; n !== undefined && !ts.isBlock(n); n = n.parent) {
    if (ts.isIdentifier(n)) candidates.push(n);
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(n.left)
    )
      candidates.push(n.left);
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression))
      candidates.push(n.expression);
    if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression))
      candidates.push(n.expression);
    // `return f;`, the error on the statement: the name it returns.
    if (ts.isReturnStatement(n) && n.expression !== undefined && ts.isIdentifier(n.expression))
      candidates.push(n.expression);
  }
  for (const id of candidates) {
    const decl = checker.getSymbolAtLocation(id)?.valueDeclaration;
    if (
      decl !== undefined &&
      ts.isVariableDeclaration(decl) &&
      decl.type === undefined &&
      ts.isIdentifier(decl.name) &&
      (decl.parent.flags & ts.NodeFlags.Let) !== 0
    )
      return [decl];
    // A function of the lowering's own, bound to a name: its parameters the lowering writes
    // `p = undefined` (a default kept for the function's length, `params = {}` in the source) are
    // typed `undefined` by the checker, which the source never meant.
    const init =
      decl !== undefined && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
    if (init !== undefined && (ts.isFunctionExpression(init) || ts.isArrowFunction(init))) {
      const defaulted = init.parameters.filter(
        (p) =>
          p.type === undefined &&
          ts.isIdentifier(p.name) &&
          p.initializer !== undefined &&
          ts.isIdentifier(p.initializer) &&
          p.initializer.text === "undefined",
      );
      if (defaulted.length > 0) return defaulted;
    }
  }
  return undefined;
}

/**
 * The text's first import statement, or undefined: a statement the parser reads as one, not a line
 * of a comment that starts with `import` (a declaration's `@example`, fnv1a's `Options`).
 */
export function importOf(text) {
  const sf = ts.createSourceFile("closure.ts", text, ts.ScriptTarget.Latest, true);
  const st = sf.statements.find(
    (s) => ts.isImportDeclaration(s) || ts.isImportEqualsDeclaration(s),
  );
  return st?.getText(sf);
}
