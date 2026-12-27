// SPDX-License-Identifier: Apache-2.0
/**
 * A root's declared types, kept beside its contract (DEC-CONTRACT-DECLARATIONS-001; the steward,
 * #1667 12-27 09:45 ruling 1). The record feeds no identity: it is keyed by the contract's spec
 * hash and checked against the contract before it is stored, from anywhere.
 */
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { type FunctionTypeNode, Node, Project, SyntaxKind, ts } from "ts-morph";

/** One root's declared signature and the type declarations it names. */
export interface DeclarationsRecord {
  /**
   * The declared call signatures, each as TypeScript writes a function type (`<T>(x: T) => T`): one,
   * or an overloaded function's overloads in the order its package declares them (the steward,
   * #1667 12-27 11:45 ruling 1).
   */
  readonly signature: readonly string[];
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
  /** An overloaded root's overloads, in order: each record signature is checked against its own. */
  readonly overloads?: readonly {
    readonly inputs: readonly {
      readonly type?: string;
      readonly optional?: boolean;
      readonly rest?: boolean;
    }[];
    readonly output: string;
  }[];
}

/** Bounds on a record's text: a record over them is refused, not truncated. */
export const MAX_SIGNATURE = 4096;
export const MAX_OVERLOADS = 32;
export const MAX_DECLARATIONS = 65536;

// Built when first used, not at load: reading `ts` here would load ts-morph, and with it the
// TypeScript compiler, at every hook's start (the hook build's lazy-ts-morph.ts, #1667).
const options = (): ts.CompilerOptions => ({
  strict: true,
  noEmit: true,
  target: ts.ScriptTarget.ES2022,
  lib: ["lib.es2022.d.ts"],
  types: [],
});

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
 * (DEC-CONTRACT-DECLARATIONS-001 point 5): its declarations parse and are types only; it has one
 * signature, or one for each of the contract's overloads in their order; each is one call signature
 * whose names are declared there or are TypeScript's own, with its contract's arity and rest
 * positions and every parameter optional that the contract has optional; and at each position the
 * contract types, the declared type and the contract's are each assignable to the other.
 */
export function declarationsRefusal(record: unknown, contract: ContractTypes): string | undefined {
  if (record === null || typeof record !== "object" || Array.isArray(record))
    return "the record is not an object";
  const r = record as Record<string, unknown>;
  if (
    !Array.isArray(r.signature) ||
    r.signature.length === 0 ||
    !r.signature.every((x) => typeof x === "string") ||
    typeof r.declarations !== "string"
  )
    return "the record's signature is not a list of one or more texts, or its declarations not text";
  const signatures = r.signature as string[];
  if (r.source !== undefined && typeof r.source !== "string")
    return "the record's source is not text";
  if (signatures.length > MAX_OVERLOADS) return `the record has over ${MAX_OVERLOADS} signatures`;
  if (signatures.some((x) => x.length > MAX_SIGNATURE))
    return `a signature is over ${MAX_SIGNATURE} characters`;
  if (r.declarations.length > MAX_DECLARATIONS)
    return `the declarations are over ${MAX_DECLARATIONS} characters`;

  // What each signature is checked against: the contract's overloads in order, or its one signature.
  const against: ContractTypes[] =
    contract.overloads !== undefined && contract.overloads.length > 0
      ? contract.overloads.map((o) => ({ inputs: o.inputs, outputs: [{ type: o.output }] }))
      : [contract];
  if (signatures.length !== against.length)
    return against.length === 1
      ? `the record has ${signatures.length} signatures, the contract no overloads`
      : `the record has ${signatures.length} signatures, the contract ${against.length} overloads`;

  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: options() });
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

  // Each signature's checks, in one file: a function per signature, the declarations in scope.
  const body: string[] = [r.declarations];
  for (const [k, text] of signatures.entries()) {
    const which = signatures.length === 1 ? "the signature" : `signature ${k + 1}`;
    const sig = project.createSourceFile(
      `signature${k}.ts`,
      `type __Declared = ${text};\nexport {};\n`,
    );
    const sigSyntax = syntax(sig);
    if (sigSyntax !== undefined) return `${which} does not parse: ${sigSyntax}`;
    const [alias, ...rest] = sig.getStatements().filter((st) => !Node.isExportDeclaration(st));
    const fn =
      rest.length === 0 && alias !== undefined && Node.isTypeAliasDeclaration(alias)
        ? alias.getTypeNode()
        : undefined;
    if (fn === undefined || !Node.isFunctionTypeNode(fn))
      return `${which} is not one call signature`;
    const c = against[k] as ContractTypes;
    const lines = checkLines(fn, c);
    if (typeof lines === "string") return signatures.length === 1 ? lines : `${which}: ${lines}`;
    const typeParams = fn.getTypeParameters().map((t) => t.getText());
    const generic = typeParams.length > 0 ? `<${typeParams.join(", ")}>` : "";
    body.push(
      `type __Declared${k} = ${text};`,
      `function __check${k}${generic}(): void {`,
      ...lines,
      "}",
    );
  }
  const check = project.createSourceFile("check.ts", [...body, "export {};"].join("\n"));
  const semantic = project
    .getProgram()
    .compilerObject.getSemanticDiagnostics(check.compilerNode)[0];
  if (semantic !== undefined)
    return `the declared types are not the contract's, or name what is not declared: ${ts.flattenDiagnosticMessageText(semantic.messageText, " ")}`;
  return undefined;
}

/**
 * One signature's checks against one contract signature: the reason it fails arity, rest or
 * optional, or the lines that assign each stated type to the declared one and back.
 */
function checkLines(fn: FunctionTypeNode, contract: ContractTypes): string | string[] {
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
  return lines;
}

/**
 * A record's hash, which a root's catalog entry names it by: BLAKE3 of its fields as JSON in a
 * fixed order (signature, declarations, then source when present). Outside every identity.
 */
export function declarationsHash(record: DeclarationsRecord): string {
  const kept = {
    signature: [...record.signature],
    declarations: record.declarations,
    ...(record.source !== undefined ? { source: record.source } : {}),
  };
  return bytesToHex(blake3(new TextEncoder().encode(JSON.stringify(kept))));
}
