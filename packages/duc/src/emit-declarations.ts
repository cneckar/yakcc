// SPDX-License-Identifier: Apache-2.0
//
// A root's declarations record (DEC-CONTRACT-DECLARATIONS-001; the steward's ruling of 12-27 09:45,
// item 1 (a)): the TypeScript text of its declared signature and of every declaration that
// signature names, kept beside its contract and outside its hash. The emitter writes the
// declarations above the root and the signature on it, as the package declared them.

import { ts } from "ts-morph";
import type { EmitOverload, EmitSignature } from "./emit-ts.js";

/** A declarations record, as the registry holds it by spec hash. */
export interface DeclarationsRecord {
  /** The declared signature, `(millis: number) => string`, or one per overload. */
  readonly signature: string | readonly string[];
  /** Every declaration the signature names, closed, in dependency order, with no import. */
  readonly declarations: string;
  /** Where it was read from, for a person; not checked. */
  readonly source?: string;
}

/** Thrown where a record cannot be written as it is: the emit refuses with the reason. */
export class DeclarationsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeclarationsError";
  }
}

/** One signature's parts, as a function declaration writes them. */
export interface SignatureParts {
  readonly typeParameters?: string;
  readonly names: readonly string[];
  readonly inputs: readonly string[];
  readonly optional: readonly boolean[];
  readonly rest: readonly boolean[];
  readonly output: string;
}

/** A signature's text, `<N>(a: T, b?: U) => R`, split into its parts. */
export function signatureParts(text: string): SignatureParts {
  const sf = ts.createSourceFile("s.ts", `type __S = ${text};`, ts.ScriptTarget.Latest, true);
  const alias = sf.statements[0];
  const fn = alias !== undefined && ts.isTypeAliasDeclaration(alias) ? alias.type : undefined;
  if (fn === undefined || !ts.isFunctionTypeNode(fn) || hasErrors(sf))
    throw new DeclarationsError(`the record's signature is not a function type: ${text}`);
  const names: string[] = [];
  const inputs: string[] = [];
  const optional: boolean[] = [];
  const rest: boolean[] = [];
  for (const p of fn.parameters) {
    if (!ts.isIdentifier(p.name))
      throw new DeclarationsError(`a parameter of the record's signature is a pattern: ${text}`);
    names.push(p.name.text);
    inputs.push(p.type === undefined ? "unknown" : p.type.getText(sf));
    optional.push(p.questionToken !== undefined);
    rest.push(p.dotDotDotToken !== undefined);
  }
  const tps = fn.typeParameters;
  return {
    ...(tps === undefined
      ? {}
      : { typeParameters: `<${tps.map((t) => t.getText(sf)).join(", ")}>` }),
    names,
    inputs,
    optional,
    rest,
    output: fn.type.getText(sf),
  };
}

/** The names a declarations text declares at its top level, in order. */
export function declaredNames(text: string): string[] {
  const sf = ts.createSourceFile("d.ts", text, ts.ScriptTarget.Latest, true);
  if (hasErrors(sf)) throw new DeclarationsError("the record's declarations do not parse");
  const out: string[] = [];
  for (const st of sf.statements) {
    if (ts.isEnumDeclaration(st))
      throw new DeclarationsError(
        `the record declares an enum (${st.name.text}), a value at run time`,
      );
    const name =
      ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isClassDeclaration(st)
        ? st.name?.text
        : undefined;
    if (name === undefined)
      throw new DeclarationsError(
        `the record's declarations hold a statement that is not a type: ${st.getText(sf).slice(0, 60)}`,
      );
    out.push(name);
  }
  return out;
}

/**
 * `text` with each name `renames` names written as its new name, where it names a type: a type
 * reference, a declaration's own name, a heritage clause or a `typeof`'s left; not a member, a key
 * or a string.
 */
export function renamed(text: string, renames: ReadonlyMap<string, string>): string {
  if (renames.size === 0) return text;
  const wrap = "type __R = 0;\n";
  const sf = ts.createSourceFile("r.ts", wrap + text, ts.ScriptTarget.Latest, true);
  const at: { pos: number; end: number; to: string }[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) {
      const to = renames.get(n.text);
      const p = n.parent;
      const names =
        (ts.isTypeReferenceNode(p) && p.typeName === n) ||
        (ts.isQualifiedName(p) && p.left === n) ||
        (ts.isExpressionWithTypeArguments(p) && p.expression === n) ||
        ((ts.isInterfaceDeclaration(p) ||
          ts.isTypeAliasDeclaration(p) ||
          ts.isClassDeclaration(p)) &&
          p.name === n);
      if (to !== undefined && names) at.push({ pos: n.getStart(sf), end: n.getEnd(), to });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  let out = sf.getFullText();
  for (const e of at.sort((a, b) => b.pos - a.pos))
    out = out.slice(0, e.pos) + e.to + out.slice(e.end);
  return out.slice(wrap.length);
}

/**
 * The declarations of the records a file's roots carry, written once above them: a declaration
 * two records give alike is written once, and a name that `taken` holds (the file declares or reads
 * it) or that two records declare differently is renamed (`Options2`) in the declarations and in
 * the signatures of the records that declare it. The renames are listed.
 */
export function fileDeclarations(
  records: readonly DeclarationsRecord[],
  taken: ReadonlySet<string>,
): { text: string; signatures: EmitSignature[]; renames: [string, string][] } {
  const used = new Set(taken);
  const written = new Map<string, string>(); // a declaration's name in the file -> its text
  const lines: string[] = [];
  const renamesOut: [string, string][] = [];
  const signatures: EmitSignature[] = [];
  for (const record of records) {
    const sf = ts.createSourceFile("d.ts", record.declarations, ts.ScriptTarget.Latest, true);
    const names = declaredNames(record.declarations);
    const renames = new Map<string, string>();
    // A name already written with this text is that one; otherwise a free name.
    for (const st of sf.statements) {
      const name = names[sf.statements.indexOf(st)] as string;
      let to = name;
      for (let i = 2; used.has(to) && written.get(to) !== textOf(st, sf, renames); i++)
        to = `${name}${i}`;
      if (to !== name) {
        renames.set(name, to);
        renamesOut.push([name, to]);
      }
    }
    for (const st of sf.statements) {
      const name = names[sf.statements.indexOf(st)] as string;
      const to = renames.get(name) ?? name;
      const text = textOf(st, sf, renames);
      if (written.get(to) === text) continue;
      written.set(to, text);
      used.add(to);
      lines.push(text);
    }
    signatures.push({
      ...emitSignatureOf(record.signature, renames),
      declared: names.map((n) => renames.get(n) ?? n),
    });
  }
  return { text: lines.join("\n"), signatures, renames: renamesOut };
}

const textOf = (st: ts.Statement, sf: ts.SourceFile, renames: ReadonlyMap<string, string>) =>
  renamed(st.getText(sf), renames);

/** A record's signature (or overloads) as the emitter takes a contract's. */
/**
 * The union of types, each member written once: `A | A[]` and `A` give `A | A[]`, not `A | A[] | A`.
 * A member is a top-level union's member as written; a function type is parenthesized.
 */
function unionOf(types: readonly string[]): string {
  const members: string[] = [];
  for (const t of types) {
    const sf = ts.createSourceFile("u.ts", `type U = ${t};`, ts.ScriptTarget.Latest, true);
    const [st] = sf.statements;
    const node = st !== undefined && ts.isTypeAliasDeclaration(st) ? st.type : undefined;
    const parts =
      node !== undefined && ts.isUnionTypeNode(node)
        ? node.types.map((m) => m.getText(sf))
        : [node?.getText(sf) ?? t];
    for (const m of parts) {
      const written = /=>/.test(m) && !/^\(.*\)$/.test(m) ? `(${m})` : m;
      if (!members.includes(written)) members.push(written);
    }
  }
  return members.join(" | ");
}

function emitSignatureOf(
  signature: string | readonly string[],
  renames: ReadonlyMap<string, string>,
): EmitSignature {
  const list = (typeof signature === "string" ? [signature] : signature).map((s) =>
    signatureParts(renamed(s, renames)),
  );
  const [first] = list;
  if (first === undefined) throw new DeclarationsError("the record has no signature");
  if (list.length === 1)
    return {
      ...(first.typeParameters === undefined ? {} : { typeParameters: first.typeParameters }),
      inputs: first.inputs,
      output: first.output,
      optional: first.optional,
      names: first.names,
    };
  // Overloads: the implementation takes each position as any overload does.
  const width = Math.max(...list.map((s) => s.inputs.length));
  const inputs = Array.from({ length: width }, (_, i) =>
    unionOf(list.map((s) => s.inputs[i] ?? "undefined")),
  );
  const overloads: EmitOverload[] = list.map((s) => ({
    inputs: s.inputs,
    optional: s.optional,
    rest: s.rest,
    output: s.output,
    names: s.names,
  }));
  return {
    inputs,
    output: unionOf(list.map((s) => s.output)),
    optional: inputs.map((_, i) =>
      list.some((s) => i >= s.inputs.length || s.optional[i] === true),
    ),
    names: first.names,
    overloads,
  };
}

function hasErrors(sf: ts.SourceFile): boolean {
  return ((sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length ?? 0) > 0;
}
