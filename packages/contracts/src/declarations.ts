// SPDX-License-Identifier: Apache-2.0
/**
 * A root's declared types, kept beside its contract (DEC-CONTRACT-DECLARATIONS-001; the steward,
 * #1667 12-27 09:45 ruling 1). The record feeds no identity: it is keyed by the contract's spec
 * hash and checked against the contract before it is stored, from anywhere.
 */
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { Node, Project, SyntaxKind, ts } from "ts-morph";

/** One root's declared signature and the type declarations it names. */
export interface DeclarationsRecord {
  /** The declared call signature, as TypeScript writes a function type (`<T>(x: T) => T`). */
  readonly signature: string;
  /** The interfaces, type aliases and `declare class`es the signature names, closed. */
  readonly declarations: string;
  /** The package file they were read from, for a person; not checked. */
  readonly source?: string;
}

/** The parts of a contract the check reads: its parameters and its result. */
export interface ContractTypes {
  readonly inputs?: readonly {
    readonly type?: string;
    readonly optional?: boolean;
    readonly rest?: boolean;
  }[];
  readonly outputs?: readonly { readonly type?: string }[];
}

/** Bounds on a record's text: a record over them is refused, not truncated. */
export const MAX_SIGNATURE = 4096;
export const MAX_DECLARATIONS = 65536;

const OPTIONS: ts.CompilerOptions = {
  strict: true,
  noEmit: true,
  target: ts.ScriptTarget.ES2022,
  lib: ["lib.es2022.d.ts"],
  types: [],
};

/** A type the contract leaves unstated: nothing to compare the declaration with. */
const unstated = (t: string | undefined): boolean =>
  t === undefined || t.trim() === "unknown" || t.trim() === "";

/** Whether a declaration is one of the record's forms: a type, or a class with no code. */
function typeOnly(st: Node): string | undefined {
  if (Node.isInterfaceDeclaration(st) || Node.isTypeAliasDeclaration(st)) return undefined;
  if (Node.isClassDeclaration(st)) {
    if (!st.hasModifier(SyntaxKind.DeclareKeyword)) return `class ${st.getName()} is not declared`;
    // `declare class` already forbids bodies and initializers (a syntactic diagnostic).
    return undefined;
  }
  if (Node.isEnumDeclaration(st)) return `enum ${st.getName()} has a value at run time`;
  return `${st.getKindName()} is not a type declaration`;
}

/**
 * Why a declarations record cannot be stored for this contract, or undefined when it can
 * (DEC-CONTRACT-DECLARATIONS-001 point 5): its declarations parse and are types only, its
 * signature is one call signature, every name either declares is declared there or is
 * TypeScript's own, the signature has the contract's arity, optional and rest positions, and at
 * each position the contract types, the declared type and the contract's are each assignable to
 * the other.
 */
export function declarationsRefusal(record: unknown, contract: ContractTypes): string | undefined {
  if (record === null || typeof record !== "object" || Array.isArray(record))
    return "the record is not an object";
  const r = record as Record<string, unknown>;
  if (typeof r.signature !== "string" || typeof r.declarations !== "string")
    return "the record's signature and declarations are not text";
  if (r.source !== undefined && typeof r.source !== "string")
    return "the record's source is not text";
  if (r.signature.length > MAX_SIGNATURE)
    return `the signature is over ${MAX_SIGNATURE} characters`;
  if (r.declarations.length > MAX_DECLARATIONS)
    return `the declarations are over ${MAX_DECLARATIONS} characters`;

  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: OPTIONS });
  const decl = project.createSourceFile("declarations.ts", r.declarations);
  // A module, so its names do not clash with the lib's, and nothing in it is exported to anyone.
  const syntax = (f: Node): string | undefined => {
    const d = project
      .getProgram()
      .compilerObject.getSyntacticDiagnostics(f.getSourceFile().compilerNode)[0];
    return d === undefined ? undefined : ts.flattenDiagnosticMessageText(d.messageText, " ");
  };
  const declSyntax = syntax(decl);
  if (declSyntax !== undefined) return `the declarations do not parse: ${declSyntax}`;
  for (const st of decl.getStatements()) {
    const why = typeOnly(st);
    if (why !== undefined) return `the declarations hold more than types: ${why}`;
  }

  const sig = project.createSourceFile("signature.ts", `type __Declared = ${r.signature};\n`);
  const sigSyntax = syntax(sig);
  if (sigSyntax !== undefined) return `the signature does not parse: ${sigSyntax}`;
  const [alias, ...rest] = sig.getStatements();
  const fn =
    rest.length === 0 && alias !== undefined && Node.isTypeAliasDeclaration(alias)
      ? alias.getTypeNode()
      : undefined;
  if (fn === undefined || !Node.isFunctionTypeNode(fn))
    return "the signature is not one call signature";

  // Arity, optional and rest positions against the contract's.
  const params = fn.getParameters();
  const inputs = contract.inputs ?? [];
  if (params.length !== inputs.length)
    return `the signature has ${params.length} parameters, the contract ${inputs.length}`;
  for (const [i, p] of params.entries()) {
    const c = inputs[i];
    if (p.isRestParameter() !== (c?.rest === true))
      return `parameter ${i + 1} is rest in one and not the other`;
    // A declaration may take as optional what the contract has required (a default in the source):
    // such a function is called wherever the contract's is. Not the other way.
    if (c?.optional === true && !p.hasQuestionToken() && !p.isRestParameter())
      return `parameter ${i + 1} is optional in the contract and required in the declaration`;
  }

  // Every name resolves, and each stated type is the declared one: a generic function whose
  // parameters are the signature's, the declarations in scope, assigning each way.
  const typeParams = fn.getTypeParameters().map((t) => t.getText());
  const generic = typeParams.length > 0 ? `<${typeParams.join(", ")}>` : "";
  const lines: string[] = [];
  for (const [i, p] of params.entries()) {
    const c = inputs[i]?.type;
    const typed = p.getTypeNode()?.getText();
    if (typed === undefined) return `parameter ${i + 1} has no declared type`;
    if (unstated(c)) continue;
    // An optional parameter's `undefined` is its `?`, whichever side writes it.
    const declared = p.hasQuestionToken() ? `Exclude<${typed}, undefined>` : `(${typed})`;
    const stated = p.hasQuestionToken() ? `Exclude<${c}, undefined>` : `(${c})`;
    lines.push(
      `  { const d: ${declared} = null as unknown as ${stated}; const k: ${stated} = null as unknown as ${declared}; void d; void k; }`,
    );
  }
  const declaredReturn = fn.getReturnTypeNode()?.getText();
  const contractReturn = contract.outputs?.[0]?.type;
  if (declaredReturn !== undefined && !unstated(contractReturn) && declaredReturn !== "void")
    lines.push(
      `  { const d: ${declaredReturn} = null as unknown as ${contractReturn}; const k: ${contractReturn} = null as unknown as ${declaredReturn}; void d; void k; }`,
    );
  const check = project.createSourceFile(
    "check.ts",
    [
      r.declarations,
      `type __Declared = ${r.signature};`,
      `function __check${generic}(): void {`,
      ...lines,
      "}",
      "export {};",
    ].join("\n"),
  );
  const semantic = project
    .getProgram()
    .compilerObject.getSemanticDiagnostics(check.compilerNode)[0];
  if (semantic !== undefined)
    return `the declared types are not the contract's, or name what is not declared: ${ts.flattenDiagnosticMessageText(semantic.messageText, " ")}`;
  return undefined;
}

/**
 * A record's hash, which a root's catalog entry names it by: BLAKE3 of its fields as JSON in a
 * fixed order (signature, declarations, then source when present). Outside every identity.
 */
export function declarationsHash(record: DeclarationsRecord): string {
  const kept = {
    signature: record.signature,
    declarations: record.declarations,
    ...(record.source !== undefined ? { source: record.source } : {}),
  };
  return bytesToHex(blake3(new TextEncoder().encode(JSON.stringify(kept))));
}
