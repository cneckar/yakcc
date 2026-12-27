// SPDX-License-Identifier: Apache-2.0
/**
 * A JavaScript root typed from its package's own declarations (#2348, DEC-SHAVE-DECLARED-TYPES-001).
 *
 * @decision DEC-SHAVE-DECLARED-TYPES-001
 * @title A JavaScript root is shaved with the parameter and return types its package declares
 * @status accepted (#2348)
 * @rationale
 *   An exported function of a JavaScript file has no types in its source, so its contract said
 *   `unknown` for each parameter and the emit wrote `(x: any)`, though the package's own `.d.ts`
 *   declares `(local: string) => string` and admission checks the body against that. Writing the
 *   declared types at emit alone would change the graph: a parameter declared a primitive lifts with
 *   the label `:prim` (#1370), and operators on it then skip the ordering an object's conversion
 *   would need. That is meaning, so it stays in identity; the declaration is instead applied when
 *   the root is shaved. Its source is given the declared types (`function f(local: string): string`),
 *   from which the contract takes its types and the lifter its graph, and the emit writes the
 *   contract's types, which lift back to the same graph. The module statement that binds the root to a
 *   function (`const toHex = (num) => …`, `exports.parse = function (…)`) is given the same types
 *   when its module is split (#1667): an emit that reads the root from its module (#2128) writes
 *   that statement, so it must be typed too.
 *
 *   Where the declaration is read, as the starter pack's surface stage reads it: a `.d.ts` beside
 *   the root's file, one the package's `exports` map or `main`/`types` pair with it, else the
 *   package's types entry for its main file. The root is matched by its names: its own, and those
 *   its module exports it under (`default` and `=`: the module's own export). Only a declaration of
 *   exactly one call signature, with no type parameters, is applied; a parameter declared `any`, or
 *   with no type, stays untyped, and so does the root when its parameters and the declaration's do
 *   not correspond one to one (count, rest). A root whose typed source does not lift keeps its
 *   untyped one.
 *
 *   A type the package declares (an interface, an alias) is written as its structure (#2348:
 *   `state: IWallTime` becomes `state: { year: number; month: number; … }`), its members written the
 *   same way, so the contract names only TypeScript's own types and an emit that writes it needs
 *   nothing beside the function. A class or an enum (nominal), a type that refers to itself, a
 *   generic or overloaded function member, or text over MAX_STRUCTURE keeps its name. The contract's
 *   types are meaning (byMeaning infers from them), so a structure can change a graph where a name
 *   could not: a field read of a declared number is then a number.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Project, ts } from "ts-morph";
import type { RootName } from "./root-names.js";

/** One declared parameter: its type as TypeScript writes it, and whether it is optional or rest. */
export interface DeclaredParameter {
  readonly type: string | undefined;
  readonly optional: boolean;
  readonly rest: boolean;
}

/** A root's declared call signature. `returns` undefined: the return is not typed. */
export interface DeclaredSignature {
  readonly params: readonly DeclaredParameter[];
  readonly returns: string | undefined;
  /** An overloaded declaration's overloads, in order, when each is typed throughout (#2348). */
  readonly overloads?: readonly DeclaredSignature[];
}

const OPTIONS: ts.CompilerOptions = {
  noEmit: true,
  skipLibCheck: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  allowJs: false,
};

const readJson = (file: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
};

/** The declaration file of a JavaScript file beside it (`x.d.ts` for `x.js`), if there is one. */
export function besideDeclaration(file: string): string | undefined {
  const base = file.replace(/\.(c|m)?js$/, "");
  for (const ext of [".d.ts", ".d.cts", ".d.mts"]) if (existsSync(base + ext)) return base + ext;
  return undefined;
}

/**
 * The declaration file the package pairs with a JavaScript file in another directory: a conditions
 * object of its `exports` map naming `types: T` beside a file F types F's directory from T's, as
 * `main` beside `types` does.
 */
function pairedDeclaration(pkgRoot: string, file: string): string | undefined {
  const pkg = readJson(join(pkgRoot, "package.json"));
  if (pkg === undefined) return undefined;
  const pairs: [string, string][] = [];
  const walk = (e: unknown): void => {
    if (e === null || typeof e !== "object") return;
    if (Array.isArray(e)) {
      for (const x of e) walk(x);
      return;
    }
    const o = e as Record<string, unknown>;
    if (typeof o.types === "string")
      for (const k of ["default", "require", "import", "node"])
        if (typeof o[k] === "string") pairs.push([o[k] as string, o.types]);
    for (const v of Object.values(o)) walk(v);
  };
  walk(pkg.exports);
  const types = pkg.types ?? pkg.typings;
  if (typeof pkg.main === "string" && typeof types === "string") pairs.push([pkg.main, types]);
  for (const [js, dts] of pairs) {
    const jsDir = dirname(join(pkgRoot, js));
    const dtsDir = dirname(join(pkgRoot, dts));
    if (jsDir === dtsDir || !file.startsWith(`${jsDir}/`)) continue;
    const found = besideDeclaration(join(dtsDir, file.slice(jsDir.length + 1)));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The package's main JavaScript file and its types entry, when it has both. */
function mainTypes(pkgRoot: string): { main: string; types: string } | undefined {
  const pkg = readJson(join(pkgRoot, "package.json"));
  if (pkg === undefined) return undefined;
  const pick = (e: unknown, js: boolean): string | undefined => {
    if (typeof e === "string")
      return js === /\.(c|m)?js$/.test(e) && (js || /\.d\.[cm]?ts$/.test(e)) ? e : undefined;
    if (e === null || typeof e !== "object") return undefined;
    if (Array.isArray(e)) return e.map((x) => pick(x, js)).find((x) => x !== undefined);
    const o = e as Record<string, unknown>;
    for (const k of js
      ? ["require", "node", "import", "default"]
      : ["types", "require", "node", "import", "default"])
      if (k in o) {
        const v = pick(o[k], js);
        if (v !== undefined) return v;
      }
    return undefined;
  };
  const ex = pkg.exports;
  const dot =
    ex !== undefined && ex !== null && typeof ex === "object" && !Array.isArray(ex) && "." in ex
      ? (ex as Record<string, unknown>)["."]
      : ex;
  const main = pick(dot, true) ?? (typeof pkg.main === "string" ? pkg.main : "index.js");
  const types =
    pick(dot, false) ??
    (typeof pkg.types === "string" ? pkg.types : undefined) ??
    (typeof pkg.typings === "string" ? pkg.typings : undefined) ??
    "index.d.ts";
  const mainFile = resolve(pkgRoot, main);
  const typesFile = resolve(pkgRoot, types);
  return existsSync(typesFile) ? { main: mainFile, types: typesFile } : undefined;
}

/**
 * For a package that ships no declarations: `@types/<name>` installed beside it, where a TypeScript
 * project would resolve it (each `node_modules` above the package), typing its main file.
 */
function definitelyTypedMain(pkgRoot: string): { main: string; types: string } | undefined {
  const pkg = readJson(join(pkgRoot, "package.json"));
  const name = typeof pkg?.name === "string" ? pkg.name : undefined;
  if (name === undefined) return undefined;
  const typesName = `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;
  for (let dir = dirname(pkgRoot); ; dir = dirname(dir)) {
    const base = dir.endsWith("node_modules") ? dir : join(dir, "node_modules");
    const at = join(base, typesName);
    if (existsSync(join(at, "package.json"))) {
      const types = mainTypes(at)?.types;
      const main = typeof pkg?.main === "string" ? pkg.main : "index.js";
      if (types !== undefined) return { main: resolve(pkgRoot, main), types };
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** The declaration file a JavaScript file of the package is declared by, if it has one. */
export function declarationOf(pkgRoot: string, file: string): string | undefined {
  const abs = resolve(pkgRoot, file);
  const found = besideDeclaration(abs) ?? pairedDeclaration(pkgRoot, abs);
  if (found !== undefined) return found;
  const mt = mainTypes(pkgRoot) ?? definitelyTypedMain(pkgRoot);
  const same = (a: string, b: string) =>
    a.replace(/\.(c|m)?js$/, "") === b.replace(/\.(c|m)?js$/, "");
  return mt !== undefined && same(mt.main, abs) ? mt.types : undefined;
}

/** The longest structural text written in place of a type's name. */
const MAX_STRUCTURE = 1000;

/**
 * A declared type written as its structure (DEC-SHAVE-DECLARED-TYPES-001): an interface or alias
 * the package declares becomes the object, function, array or union type it stands for, its members
 * written the same way, so the text names only TypeScript's own library. Undefined when it cannot be
 * written exactly so: a class or enum (nominal), a type parameter, a type that refers to itself, a
 * symbol-keyed member, an overloaded or generic function, a member read through `this`, or text
 * longer than MAX_STRUCTURE.
 */
export function structuralText(
  type: ts.Type,
  program: ts.Program,
  checker: ts.TypeChecker,
): string | undefined {
  const lib = (s: ts.Symbol | undefined): boolean =>
    s !== undefined &&
    (s.declarations?.length ?? 0) > 0 &&
    (s.declarations ?? []).every((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()));
  const plain = (t: ts.Type): string =>
    checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation);
  const key = (name: string): string =>
    /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
  // In a union or an array, a function or union type takes parentheses.
  const wrap = (_t: ts.Type, text: string): string => {
    // Only a `|`, `&` or `=>` outside every bracket and string binds looser than `[]` or `|`.
    let depth = 0;
    let quote: string | undefined;
    for (let k = 0; k < text.length; k++) {
      const c = text[k] as string;
      if (quote !== undefined) {
        if (c === "\\") k++;
        else if (c === quote) quote = undefined;
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if ("([{<".includes(c)) depth++;
      else if (")]}".includes(c) || (c === ">" && text[k - 1] !== "=")) depth--;
      else if (depth === 0 && (c === "|" || c === "&" || (c === "=" && text[k + 1] === ">")))
        return `(${text})`;
    }
    return text;
  };
  // `undefined` and `null` last, as TypeScript writes a union; an optional member's `undefined`
  // left to its `?`.
  const NULLISH = ts.TypeFlags.Undefined | ts.TypeFlags.Null;
  const members = (t: ts.Type, optional: boolean): ts.Type[] =>
    t.isUnion()
      ? [
          ...t.types.filter((x) => !(x.flags & NULLISH)),
          ...t.types.filter((x) => x.flags & ts.TypeFlags.Null),
          ...(optional ? [] : t.types.filter((x) => x.flags & ts.TypeFlags.Undefined)),
        ]
      : [t];
  const writeMember = (t: ts.Type, optional: boolean): string | undefined => {
    if (!t.isUnion() || (t.aliasSymbol !== undefined && lib(t.aliasSymbol))) return write(t);
    const kept = members(t, optional);
    return kept.length === t.types.length ? write(t) : writeUnion(kept);
  };
  const path = new Set<ts.Type>();
  const REFUSED =
    ts.TypeFlags.Any |
    ts.TypeFlags.TypeParameter |
    ts.TypeFlags.Index |
    ts.TypeFlags.IndexedAccess |
    ts.TypeFlags.Conditional |
    ts.TypeFlags.Substitution |
    ts.TypeFlags.EnumLiteral |
    ts.TypeFlags.Enum |
    ts.TypeFlags.UniqueESSymbol;
  const signature = (sig: ts.Signature): string | undefined => {
    if ((sig.getTypeParameters()?.length ?? 0) > 0 || sig.thisParameter !== undefined)
      return undefined;
    const decl = sig.getDeclaration();
    const params: string[] = [];
    for (const p of sig.getParameters()) {
      const pd = p.valueDeclaration;
      const optional =
        pd !== undefined &&
        ts.isParameter(pd) &&
        (pd.questionToken !== undefined || pd.initializer !== undefined);
      const rest = pd !== undefined && ts.isParameter(pd) && pd.dotDotDotToken !== undefined;
      const t = writeMember(checker.getTypeOfSymbolAtLocation(p, decl ?? pd ?? decl), optional);
      if (t === undefined) return undefined;
      params.push(`${rest ? "..." : ""}${key(p.name)}${optional && !rest ? "?" : ""}: ${t}`);
    }
    const returns = write(sig.getReturnType());
    return returns === undefined ? undefined : `(${params.join(", ")}) => ${returns}`;
  };
  const libArgs = (name: string, args: readonly ts.Type[] | undefined): string | undefined => {
    if (args === undefined || args.length === 0) return name;
    const ws = args.map(write);
    return ws.some((x) => x === undefined) ? undefined : `${name}<${ws.join(", ")}>`;
  };
  const writeUnion = (types: readonly ts.Type[]): string | undefined => {
    // `true | false`, as the checker writes it: boolean, where the first of them stood.
    const bools = types.filter((x) => x.flags & ts.TypeFlags.BooleanLiteral);
    const parts: (string | undefined)[] = [];
    for (const x of types) {
      if (bools.length === 2 && bools.includes(x)) {
        if (x === bools[0]) parts.push("boolean");
        continue;
      }
      const w = write(x);
      parts.push(w === undefined ? undefined : wrap(x, w));
    }
    return parts.some((x) => x === undefined) ? undefined : parts.join(" | ");
  };
  const write = (t: ts.Type): string | undefined => {
    if (t.flags & REFUSED) return undefined;
    const alias = t.aliasSymbol;
    // TypeScript's own (Date, Uint8Array, Record<…>, ArrayBufferLike): by its name, its type
    // arguments written the same way.
    if (alias !== undefined && lib(alias)) return libArgs(alias.name, t.aliasTypeArguments);
    if (t.isUnion()) return writeUnion(members(t, false));
    if (t.isIntersection()) {
      const parts = t.types.map((x) => {
        const w = write(x);
        return w === undefined ? undefined : wrap(x, w);
      });
      return parts.some((x) => x === undefined) ? undefined : parts.join(" & ");
    }
    if (!(t.flags & ts.TypeFlags.Object)) return plain(t);
    if (checker.isArrayType(t)) {
      const el = checker.getTypeArguments(t as ts.TypeReference)[0];
      const w = el === undefined ? undefined : write(el);
      if (el === undefined || w === undefined) return undefined;
      const ro = t.getSymbol()?.name === "ReadonlyArray" ? "readonly " : "";
      return `${ro}${wrap(el, w)}[]`;
    }
    if (checker.isTupleType(t)) {
      const target = (t as ts.TypeReference).target as ts.TupleType;
      if (target.elementFlags.some((f) => f !== ts.ElementFlags.Required)) return undefined;
      const els = checker.getTypeArguments(t as ts.TypeReference).map(write);
      if (els.some((x) => x === undefined)) return undefined;
      return `${target.readonly ? "readonly " : ""}[${els.join(", ")}]`;
    }
    const sym = t.getSymbol();
    if (alias === undefined && lib(sym))
      return libArgs(
        (sym as ts.Symbol).name,
        ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
          ? checker.getTypeArguments(t as ts.TypeReference)
          : undefined,
      );
    if (sym !== undefined && sym.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Enum))
      return undefined;
    if (path.has(t)) return undefined;
    path.add(t);
    try {
      if (t.getConstructSignatures().length > 0) return undefined;
      const props = t.getProperties();
      const indexes = checker.getIndexInfosOfType(t);
      const calls = t.getCallSignatures();
      if (calls.length > 0)
        return calls.length === 1 && props.length === 0 && indexes.length === 0
          ? signature(calls[0] as ts.Signature)
          : undefined;
      const members: string[] = [];
      for (const p of props) {
        if (p.name.startsWith("__@") || p.name.startsWith("#")) return undefined;
        const decl = p.valueDeclaration ?? p.declarations?.[0];
        if (decl === undefined) return undefined;
        const opt = p.flags & ts.SymbolFlags.Optional ? "?" : "";
        const w = writeMember(checker.getTypeOfSymbolAtLocation(p, decl), opt !== "");
        if (w === undefined) return undefined;
        const ro = ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Readonly ? "readonly " : "";
        members.push(`${ro}${key(p.name)}${opt}: ${w}; `);
      }
      for (const info of indexes) {
        const k = write(info.keyType);
        const v = write(info.type);
        if (k === undefined || v === undefined) return undefined;
        members.push(`${info.isReadonly ? "readonly " : ""}[key: ${k}]: ${v}; `);
      }
      return members.length === 0 ? "{}" : `{ ${members.join("")}}`;
    } finally {
      path.delete(t);
    }
  };
  const out = write(type);
  return out !== undefined && out.length <= MAX_STRUCTURE ? out : undefined;
}

let sharedProject: Project | undefined;
export const declarationProject = (): Project => {
  if (sharedProject === undefined)
    sharedProject = new Project({ compilerOptions: OPTIONS, skipAddingFilesFromTsConfig: true });
  return sharedProject;
};

/**
 * What a root's declaration says of it for a reader (#1309): its parameters' names and its JSDoc
 * summary. Names and documentation feed no identity: the root's name record shows them.
 */
export interface DeclaredDoc {
  readonly params: readonly string[];
  readonly doc: string | undefined;
}

/** A declaration file's exported call signatures, by export name (`=` for `export =`). */
/**
 * The members of a type's text at its top level: `A | (B | C) | D<E | F>` gives `A`, `(B | C)` and
 * `D<E | F>`. Brackets, parentheses, braces, angle brackets (not the `>` of `=>`) and string
 * literals nest.
 */
function unionMembers(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quote !== undefined) {
      if (c === "\\") i++;
      else if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "[" || c === "{" || c === "<") depth++;
    else if (c === ")" || c === "]" || c === "}" || (c === ">" && text[i - 1] !== "=")) depth--;
    else if (c === "|" && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(text.slice(start).trim());
  return out.filter((m) => m !== "");
}

/** Texts joined as one union, each member once, in first-seen order; a function type is wrapped. */
function unionText(texts: readonly string[]): string {
  const members: string[] = [];
  for (const t of texts)
    for (const m of unionMembers(t)) {
      const w = /=>|\?/.test(m) && !/^\(.*\)$/.test(m) ? `(${m})` : m;
      if (!members.includes(w)) members.push(w);
    }
  return members.join(" | ");
}

/**
 * An overloaded function's implementation signature, from its overloads: TypeScript requires an
 * implementation to accept what each overload accepts and to return what each returns, so each
 * parameter is the union of the overloads' at its position, optional where an overload is without
 * it or has it optional, and the return is the union of theirs (DEC-SHAVE-DECLARED-TYPES-001). A
 * position some overload leaves untyped stays untyped; overloads that differ in a rest parameter,
 * or any overload that cannot be read, give none.
 */
export function overloadUnion(
  overloads: readonly (DeclaredSignature | null)[],
): DeclaredSignature | null {
  if (overloads.some((o) => o === null)) return null;
  const sigs = overloads as readonly DeclaredSignature[];
  const width = Math.max(...sigs.map((o) => o.params.length));
  const params: DeclaredParameter[] = [];
  for (let i = 0; i < width; i++) {
    const at = sigs.map((o) => o.params[i]);
    const present = at.filter((p): p is DeclaredParameter => p !== undefined);
    const rest = present.some((p) => p.rest);
    if (rest && (present.length !== sigs.length || present.some((p) => !p.rest))) return null;
    const types = present.map((p) => p.type);
    params.push({
      type: types.every((t): t is string => t !== undefined) ? unionText(types) : undefined,
      optional: present.length < sigs.length || present.some((p) => p.optional),
      rest,
    });
  }
  const returns = sigs.map((o) => o.returns);
  // The overloads themselves, for the contract and the emit to state, when every type is known.
  const typed = sigs.every(
    (o) => o.returns !== undefined && o.params.every((p) => p.type !== undefined),
  );
  return {
    params,
    returns: returns.every((t): t is string => t !== undefined) ? unionText(returns) : undefined,
    ...(typed ? { overloads: sigs } : {}),
  };
}

function exportedSignatures(
  dts: string,
  docs: Map<string, DeclaredDoc | null> = new Map(),
): Map<string, DeclaredSignature | null> {
  const out = new Map<string, DeclaredSignature | null>();
  // Through ts-morph's project, which holds TypeScript's own library declarations: a program made
  // with ts.createProgram here finds none on disk, and then `string[]` reads as `{}`. One project
  // for the process, so the library is parsed once; the files read for one declaration are taken
  // out after it.
  const project = declarationProject();
  for (const f of project.getSourceFiles()) project.removeSourceFile(f);
  project.addSourceFileAtPath(dts);
  project.resolveSourceFileDependencies();
  const program = project.getProgram().compilerObject;
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(dts);
  const module = sf === undefined ? undefined : checker.getSymbolAtLocation(sf);
  if (sf === undefined || module === undefined) return out;
  const resolved = (s: ts.Symbol): ts.Symbol =>
    s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  const signatureOf = (symbol: ts.Symbol): DeclaredSignature | null => {
    const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (decl === undefined) return null;
    const sigs = checker.getTypeOfSymbolAtLocation(symbol, decl).getCallSignatures();
    // Call signatures with no type parameters: a generic is not one surface. Overloads are typed as
    // their implementation is: each parameter the union of what the overloads take there, and the
    // return the union of theirs (overloadUnion).
    if (sigs.length === 0 || sigs.some((g) => (g.getTypeParameters()?.length ?? 0) > 0))
      return null;
    const each = sigs.map((g) => one(g, decl));
    return each.length === 1 ? (each[0] ?? null) : overloadUnion(each);
  };
  const one = (sig: ts.Signature, decl: ts.Declaration): DeclaredSignature | null => {
    const plain = (t: ts.Type): string | undefined =>
      t.flags & ts.TypeFlags.Any
        ? undefined
        : checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation);
    // A type the package declares (an interface, an alias) is written as its structure, so the
    // contract names no type that only the package's declarations hold; one that cannot be written
    // so keeps its name.
    const text = (t: ts.Type): string | undefined => {
      const named = plain(t);
      return named === undefined ? undefined : (structuralText(t, program, checker) ?? named);
    };
    const params = sig.getParameters().map((p): DeclaredParameter => {
      const pd = p.valueDeclaration;
      const optional =
        pd !== undefined &&
        ts.isParameter(pd) &&
        (pd.questionToken !== undefined || pd.initializer !== undefined);
      const rest = pd !== undefined && ts.isParameter(pd) && pd.dotDotDotToken !== undefined;
      let t = checker.getTypeOfSymbolAtLocation(p, decl);
      // An optional parameter's type, as the checker gives it, includes undefined; it is written
      // with `?` instead.
      if (optional && t.isUnion()) {
        const kept = t.types.filter((x) => !(x.flags & ts.TypeFlags.Undefined));
        if (kept.length === 1) t = kept[0] as ts.Type;
        else if (kept.length < t.types.length)
          return {
            type: kept.map((x) => text(x)).every((x) => x !== undefined)
              ? kept.map((x) => text(x)).join(" | ")
              : undefined,
            optional,
            rest,
          };
      }
      return { type: text(t), optional, rest };
    });
    return { params, returns: text(sig.getReturnType()) };
  };
  const docOf = (symbol: ts.Symbol): DeclaredDoc | null => {
    const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (decl === undefined) return null;
    const sigs = checker.getTypeOfSymbolAtLocation(symbol, decl).getCallSignatures();
    const sig = sigs.length === 1 ? sigs[0] : undefined;
    if (sig === undefined) return null;
    // The summary: the comment's text before its tags, on one line.
    const summary = ts
      .displayPartsToString(sig.getDocumentationComment(checker))
      .replace(/\s+/g, " ")
      .trim();
    return {
      params: sig.getParameters().map((p) => p.name),
      doc: summary === "" ? undefined : summary,
    };
  };
  for (const e of checker.getExportsOfModule(module)) {
    const target = resolved(e);
    const sig = signatureOf(target);
    out.set(e.name, sig);
    docs.set(e.name, docOf(target));
    // `export default function prettyBytes(…)`: also by the function's own name, which the root
    // beside it has.
    const own = target.valueDeclaration;
    if (
      own !== undefined &&
      ts.isFunctionDeclaration(own) &&
      own.name !== undefined &&
      own.name.text !== e.name &&
      !out.has(own.name.text)
    ) {
      out.set(own.name.text, sig);
      docs.set(own.name.text, docOf(target));
    }
  }
  // `export = f`: the module is the function, which a CommonJS require returns.
  const assigned = module.exports?.get("export=" as ts.__String);
  if (assigned !== undefined) {
    const target = resolved(assigned);
    const sig = signatureOf(target);
    out.set("=", sig);
    docs.set("=", docOf(target));
    // `declare function bytes(…); export = bytes;`: also by the function's own name, which the
    // root of `module.exports = bytes` has.
    const own = target.valueDeclaration;
    if (
      own !== undefined &&
      ts.isFunctionDeclaration(own) &&
      own.name !== undefined &&
      !out.has(own.name.text)
    ) {
      out.set(own.name.text, sig);
      docs.set(own.name.text, docOf(target));
    }
  }
  return out;
}

/** A declared entry file's re-export of a binding of another file: the entry's declaration, the name. */
interface Reexport {
  readonly dts: string;
  readonly key: string;
}

/** The most files of one package read for re-exports: a bound on a package with many files. */
const MAX_ENTRY_FILES = 400;

const reexportCache = new Map<string, Map<string, Map<string, Reexport[]>>>();

/**
 * The re-exports of the package's declared JavaScript files, by the file and the name they
 * re-export (#1667, cause B2): a bundler puts a function in a chunk (`dist/canonical-CV9twNO3.cjs`)
 * and the declared entry re-exports it (`exports.stripPlusTag = require_canonical.stripPlusTag`, or
 * `import { s as stripPlusTag } from "./canonical-BoXz_-FP.js"` then `export { stripPlusTag }`),
 * so the entry's declaration declares the chunk's function. Only a binding read by name from a
 * file the entry requires or imports is taken; nothing is inferred from what a value computes.
 */
function reexportsOf(pkgRoot: string): Map<string, Map<string, Reexport[]>> {
  const cached = reexportCache.get(pkgRoot);
  if (cached !== undefined) return cached;
  const out = new Map<string, Map<string, Reexport[]>>();
  const add = (file: string, name: string, r: Reexport) => {
    const byName = out.get(file) ?? new Map<string, Reexport[]>();
    out.set(file, byName);
    byName.set(name, [...(byName.get(name) ?? []), r]);
  };
  const files: string[] = [];
  const walk = (dir: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= MAX_ENTRY_FILES) return;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(join(dir, e.name));
      } else if (/\.(c|m)?js$/.test(e.name)) files.push(join(dir, e.name));
    }
  };
  walk(pkgRoot);
  for (const entry of files) {
    const rel = entry.slice(pkgRoot.length + 1);
    const dts = besideDeclaration(entry) ?? pairedDeclaration(pkgRoot, entry);
    if (dts === undefined && declarationOf(pkgRoot, rel) === undefined) continue;
    const declared = dts ?? (declarationOf(pkgRoot, rel) as string);
    let sf: ts.SourceFile;
    try {
      sf = ts.createSourceFile(entry, readFileSync(entry, "utf8"), ts.ScriptTarget.Latest, true);
    } catch {
      continue;
    }
    const target = (spec: string): string | undefined => {
      if (!spec.startsWith(".")) return undefined;
      const abs = resolve(dirname(entry), spec);
      return existsSync(abs) ? abs : undefined;
    };
    // A required file's binding (CJS `const X = require("./f")`) or an imported name (`import { n
    // as a } from "./f"`), by the entry's local name.
    const required = new Map<string, string>();
    const imported = new Map<string, { file: string; name: string }>();
    for (const st of sf.statements) {
      if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations) {
          const init = d.initializer;
          if (
            ts.isIdentifier(d.name) &&
            init !== undefined &&
            ts.isCallExpression(init) &&
            ts.isIdentifier(init.expression) &&
            init.expression.text === "require" &&
            init.arguments.length === 1 &&
            ts.isStringLiteral(init.arguments[0] as ts.Expression)
          ) {
            const file = target((init.arguments[0] as ts.StringLiteral).text);
            if (file !== undefined) required.set(d.name.text, file);
          }
        }
      else if (
        ts.isImportDeclaration(st) &&
        ts.isStringLiteral(st.moduleSpecifier) &&
        st.importClause?.namedBindings !== undefined &&
        ts.isNamedImports(st.importClause.namedBindings)
      ) {
        const file = target(st.moduleSpecifier.text);
        if (file !== undefined)
          for (const el of st.importClause.namedBindings.elements)
            imported.set(el.name.text, { file, name: (el.propertyName ?? el.name).text });
      }
    }
    for (const st of sf.statements) {
      // `exports.K = X.N` / `module.exports.K = X.N`
      if (
        ts.isExpressionStatement(st) &&
        ts.isBinaryExpression(st.expression) &&
        st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(st.expression.left) &&
        /^(?:module\.)?exports$/.test(st.expression.left.expression.getText(sf)) &&
        ts.isPropertyAccessExpression(st.expression.right) &&
        ts.isIdentifier(st.expression.right.expression)
      ) {
        const file = required.get(st.expression.right.expression.text);
        if (file !== undefined)
          add(file, st.expression.right.name.text, {
            dts: declared,
            key: st.expression.left.name.text,
          });
      } else if (
        ts.isExportDeclaration(st) &&
        st.exportClause !== undefined &&
        ts.isNamedExports(st.exportClause)
      ) {
        const from =
          st.moduleSpecifier !== undefined && ts.isStringLiteral(st.moduleSpecifier)
            ? target(st.moduleSpecifier.text)
            : undefined;
        for (const el of st.exportClause.elements) {
          const local = (el.propertyName ?? el.name).text;
          // `export { n as K } from "./f"`, or `export { a as K }` of a name imported from a file.
          const source =
            from !== undefined
              ? { file: from, name: local }
              : st.moduleSpecifier === undefined
                ? imported.get(local)
                : undefined;
          if (source !== undefined)
            add(source.file, source.name, { dts: declared, key: el.name.text });
        }
      }
    }
  }
  reexportCache.set(pkgRoot, out);
  return out;
}

/** The plain local binding `e` names: an identifier, through parentheses. */
function boundIdentifier(e: ts.Expression): string | undefined {
  let x = e;
  while (ts.isParenthesizedExpression(x)) x = x.expression;
  return ts.isIdentifier(x) ? x.text : undefined;
}

const bindingCache = new Map<string, Map<string, string>>();

/**
 * Each name a file exports, to the local binding it exports under that name, where the file says
 * so plainly: `exports.K = X`, a bundler's `Object.defineProperty(exports, "K", { get: function() {
 * return X; } })` (or `get: () => X`), `export { X as K }`, `export function K`. A name exported
 * any other way, or twice, is left out.
 */
function exportBindings(file: string): Map<string, string> {
  const cached = bindingCache.get(file);
  if (cached !== undefined) return cached;
  const out = new Map<string, string>();
  const twice = new Set<string>();
  const put = (k: string, local: string | undefined) => {
    if (local === undefined || twice.has(k)) return;
    if (out.has(k) && out.get(k) !== local) {
      out.delete(k);
      twice.add(k);
    } else out.set(k, local);
  };
  let sf: ts.SourceFile | undefined;
  try {
    sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  } catch {
    sf = undefined;
  }
  const getterValue = (g: ts.ObjectLiteralElementLike): string | undefined => {
    const fn =
      ts.isPropertyAssignment(g) && g.name.getText() === "get"
        ? g.initializer
        : ts.isMethodDeclaration(g) && g.name.getText() === "get"
          ? g
          : undefined;
    if (fn === undefined) return undefined;
    if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) return boundIdentifier(fn.body);
    const body =
      ts.isFunctionExpression(fn) || ts.isArrowFunction(fn) || ts.isMethodDeclaration(fn)
        ? fn.body
        : undefined;
    if (body === undefined || !ts.isBlock(body) || body.statements.length !== 1) return undefined;
    const only = body.statements[0] as ts.Statement;
    return ts.isReturnStatement(only) && only.expression !== undefined
      ? boundIdentifier(only.expression)
      : undefined;
  };
  for (const st of sf?.statements ?? []) {
    if (ts.isExpressionStatement(st)) {
      const e = st.expression;
      if (
        ts.isBinaryExpression(e) &&
        e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(e.left) &&
        /^(?:module\.)?exports$/.test(e.left.expression.getText())
      )
        put(e.left.name.text, boundIdentifier(e.right));
      else if (
        ts.isCallExpression(e) &&
        e.expression.getText() === "Object.defineProperty" &&
        e.arguments.length === 3 &&
        /^(?:module\.)?exports$/.test((e.arguments[0] as ts.Expression).getText()) &&
        ts.isStringLiteral(e.arguments[1] as ts.Expression) &&
        ts.isObjectLiteralExpression(e.arguments[2] as ts.Expression)
      ) {
        const props = (e.arguments[2] as ts.ObjectLiteralExpression).properties;
        const values = props.map(getterValue).filter((v): v is string => v !== undefined);
        put((e.arguments[1] as ts.StringLiteral).text, values.length === 1 ? values[0] : undefined);
      }
    } else if (
      ts.isExportDeclaration(st) &&
      st.moduleSpecifier === undefined &&
      st.exportClause !== undefined &&
      ts.isNamedExports(st.exportClause)
    ) {
      for (const el of st.exportClause.elements)
        put(el.name.text, (el.propertyName ?? el.name).text);
    } else if (
      ts.isFunctionDeclaration(st) &&
      st.name !== undefined &&
      st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      !st.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    )
      put(st.name.text, st.name.text);
  }
  bindingCache.set(file, out);
  return out;
}

/**
 * The declarations that declare a root, with the names each declares it by: its own file's, else
 * those of the declared entries that re-export what its file exports it as (reexportsOf,
 * exportBindings). A bundler's chunk exports through getters the root catalog does not read as
 * exports, so there the binding the chunk's export returns is the root.
 */
export function declarationsOfRoot(
  pkgRoot: string,
  n: RootName,
): { dts: string; keys: string[] }[] {
  const keys = [n.name, ...(n.exportedAs ?? [])].flatMap((k) =>
    k === "default" || k === "=" ? ["default", "="] : [k],
  );
  const dts = declarationOf(pkgRoot, n.file);
  if (dts !== undefined) return n.exported ? [{ dts, keys: [...new Set(keys)] }] : [];
  const file = resolve(pkgRoot, n.file);
  const byName = reexportsOf(pkgRoot).get(file);
  if (byName === undefined) return [];
  const bindings = exportBindings(file);
  const out = new Map<string, Set<string>>();
  for (const [exportName, rs] of byName) {
    if (bindings.get(exportName) !== n.name) continue;
    for (const r of rs) out.set(r.dts, (out.get(r.dts) ?? new Set()).add(r.key));
  }
  return [...out].map(([d, ks]) => ({ dts: d, keys: [...ks] }));
}

/**
 * Each exported root of a package's JavaScript files with a declared signature, by id. A root's
 * names are its own and those its module exports it under; `default` and `=` are the module's own
 * export, matched with either. A root defined in a file no declaration pairs with is declared by an
 * entry that re-exports it (reexportsOf).
 */
export function declaredSignatures(
  pkgRoot: string,
  names: readonly RootName[],
): Map<string, DeclaredSignature> {
  const out = new Map<string, DeclaredSignature>();
  const byDts = new Map<string, Map<string, DeclaredSignature | null>>();
  for (const n of names) {
    if (!/\.(c|m)?js$/.test(n.file)) continue;
    const found: DeclaredSignature[] = [];
    for (const { dts, keys } of declarationsOfRoot(pkgRoot, n)) {
      let sigs = byDts.get(dts);
      if (sigs === undefined) {
        try {
          sigs = exportedSignatures(dts);
        } catch {
          sigs = new Map();
        }
        byDts.set(dts, sigs);
      }
      for (const k of keys) {
        const s = sigs.get(k);
        if (s !== undefined && s !== null) found.push(s);
      }
    }
    // The names must agree: one signature, however many names reach it.
    const texts = new Set(found.map((s) => JSON.stringify(s)));
    if (texts.size === 1) out.set(n.id, found[0] as DeclaredSignature);
  }
  return out;
}

/**
 * Each exported root of a package's JavaScript files with a declaration, by id: the declaration's
 * parameter names and JSDoc summary (#1309), matched as declaredSignatures matches. For the root's
 * name record, which a session searches; nothing here feeds a contract or a graph.
 */
export function declaredDocs(
  pkgRoot: string,
  names: readonly RootName[],
): Map<string, DeclaredDoc> {
  const out = new Map<string, DeclaredDoc>();
  const byDts = new Map<string, Map<string, DeclaredDoc | null>>();
  for (const n of names) {
    if (!n.exported || !/\.(c|m)?js$/.test(n.file)) continue;
    const dts = declarationOf(pkgRoot, n.file);
    if (dts === undefined) continue;
    let docs = byDts.get(dts);
    if (docs === undefined) {
      docs = new Map();
      try {
        exportedSignatures(dts, docs);
      } catch {
        docs = new Map();
      }
      byDts.set(dts, docs);
    }
    const keys = [n.name, ...(n.exportedAs ?? [])].flatMap((k) =>
      k === "default" || k === "=" ? ["default", "="] : [k],
    );
    const found = [...new Set(keys)]
      .map((k) => docs.get(k))
      .filter((d): d is DeclaredDoc => d !== undefined && d !== null);
    const texts = new Set(found.map((d) => JSON.stringify(d)));
    if (texts.size === 1) out.set(n.id, found[0] as DeclaredDoc);
  }
  return out;
}

/** The function a root's source defines, as the statement that is its definition holds it. */
function definedFunction(
  sf: ts.SourceFile,
  name: string,
): ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | undefined {
  const isFn = (e: ts.Node | undefined): e is ts.FunctionExpression | ts.ArrowFunction =>
    e !== undefined && (ts.isFunctionExpression(e) || ts.isArrowFunction(e));
  const unparen = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) ? unparen(e.expression) : e;
  const found: (ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction)[] = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body !== undefined)
      found.push(st);
    else if (ts.isVariableStatement(st)) {
      const ds = st.declarationList.declarations;
      const d = ds.length === 1 ? ds[0] : undefined;
      const init = d?.initializer !== undefined ? unparen(d.initializer) : undefined;
      if (d !== undefined && ts.isIdentifier(d.name) && d.name.text === name && isFn(init))
        found.push(init);
    } else if (
      ts.isExpressionStatement(st) &&
      ts.isBinaryExpression(st.expression) &&
      st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const rhs = unparen(st.expression.right);
      if (isFn(rhs)) found.push(rhs);
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

/**
 * The root's source with its declared parameter and return types written in (DEC-SHAVE-DECLARED-
 * TYPES-001); undefined when it cannot be typed exactly from the declaration: no one function
 * defined, a parameter already typed, or parameters that do not correspond to the declaration's.
 */
export function typedRootSource(
  source: string,
  name: string,
  sig: DeclaredSignature,
): string | undefined {
  const sf = ts.createSourceFile("root.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const fn = definedFunction(sf, name);
  if (fn === undefined || fn.type !== undefined || fn.typeParameters !== undefined)
    return undefined;
  const params = fn.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"));
  if (params.length !== fn.parameters.length || params.some((p) => p.type !== undefined))
    return undefined;
  if (params.length > sig.params.length) return undefined;
  const edits: { at: number; text: string }[] = [];
  let typedAny = false;
  for (const [i, p] of params.entries()) {
    const d = sig.params[i] as DeclaredParameter;
    if ((p.dotDotDotToken !== undefined) !== d.rest) return undefined;
    if (d.type === undefined) continue;
    const q = d.optional && p.initializer === undefined && p.questionToken === undefined ? "?" : "";
    edits.push({ at: p.name.end, text: `${q}: ${d.type}` });
    typedAny = true;
  }
  // The declaration's parameters the source does not name: each optional, or the source reads them
  // through `arguments`, which a type cannot say.
  for (const d of sig.params.slice(params.length)) if (!d.optional && !d.rest) return undefined;
  // An arrow's one bare parameter takes parentheses to be typed: `x => …` becomes `(x: T) => …`.
  const parenless =
    ts.isArrowFunction(fn) &&
    !fn.getChildren(sf).some((c) => c.kind === ts.SyntaxKind.OpenParenToken);
  const close = parenless
    ? undefined
    : fn.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.CloseParenToken)?.end;
  if (parenless) {
    const p = params[0];
    if (p === undefined || params.length !== 1) return undefined;
    edits.unshift({ at: p.getStart(sf), text: "(" });
    edits.push({ at: p.end, text: ")" });
  } else if (close === undefined) return undefined;
  if (sig.returns !== undefined)
    edits.push({ at: close ?? (params[0] as ts.Node).end, text: `: ${sig.returns}` });
  else if (!typedAny) return undefined;
  let out = source;
  // Right to left, so each offset is the original's; at one offset, in the order pushed.
  const ordered = edits.map((e, i) => ({ ...e, i })).sort((a, b) => b.at - a.at || b.i - a.i);
  for (const e of ordered) out = out.slice(0, e.at) + e.text + out.slice(e.at);
  // Written in, it parses: else the declaration's text is not one TypeScript reads here.
  const check = ts.createSourceFile(
    "typed.ts",
    out,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const diagnostics = (check as unknown as { parseDiagnostics?: readonly unknown[] })
    .parseDiagnostics;
  return diagnostics === undefined || diagnostics.length === 0 ? out : undefined;
}

/**
 * A root's name record as its declaration describes it (#1309): where its source has no JSDoc, the
 * declaration's summary; its parameters by the declaration's names where they correspond one to
 * one (a minified file's `e, t` are `bytes, long` there); and, where its source has no types, the
 * declared ones. What a session searches by; the contract and the graph are made elsewhere.
 */
export function withDeclaration(
  n: RootName,
  sig: DeclaredSignature | undefined,
  doc: DeclaredDoc | undefined,
): RootName {
  if (sig === undefined && doc === undefined) return n;
  const params =
    doc !== undefined && doc.params.length === n.params.length ? [...doc.params] : n.params;
  const types =
    n.types === null && sig !== undefined && sig.params.length === n.params.length
      ? { params: sig.params.map((p) => p.type ?? null), returns: sig.returns ?? null }
      : n.types;
  return { ...n, params, types, doc: n.doc ?? doc?.doc ?? null };
}
