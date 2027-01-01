import { ts } from "ts-morph";
import { operationReference } from "./operations.js";
import { ecmaScriptView } from "./ops.js";
import { loweringView } from "./ordering.js";
// SPDX-License-Identifier: Apache-2.0
/**
 * Types over a DUC graph (#1277, decision T1). The graph stays type-free: its interface types come
 * from the contract (`SpecYak` inputs and outputs, in the strict TypeScript-subset type language),
 * and the types inside it are inferred, per target, by this pass.
 *
 * The contract's type language adds `integer` and `float` to TypeScript's: both are `number` in
 * TypeScript, and a target that tells them apart reads them as written. A plain `number` there is
 * ambiguous, as is an array with no element to say its type: the lowering reports such a value,
 * with a reason, rather than guessing.
 *
 * Inference runs forward from the parameters and literals, through operations, selects, branches
 * (whose joins are selects), loops (to a fixpoint over the carried values) and closures (inferred at
 * each call, from the types of the captures and arguments).
 */
import { isRestParam, paramIndex } from "./params.js";
import type { DucGraph, DucLoop, DucNode, ValueId } from "./types.js";

export type NumberKind = "integer" | "float" | "number";

export type DucType =
  | { readonly k: "num"; readonly n: NumberKind }
  | { readonly k: "string" }
  | { readonly k: "boolean" }
  | { readonly k: "bigint" }
  | { readonly k: "null" }
  | { readonly k: "undefined" }
  | { readonly k: "void" }
  | {
      readonly k: "array";
      readonly of: DucType | undefined;
      /**
       * Each element, for an array literal the function only returns (no spread; nothing it is
       * passed to or called on can change its length). Only the result check reads it (#2306).
       */
      readonly items?: readonly DucType[];
    }
  | {
      readonly k: "tuple";
      readonly items: readonly DucType[];
      /** How many leading elements are required, when some are optional (`[string, string?]`). */
      readonly min?: number;
    }
  | { readonly k: "object"; readonly fields: Readonly<Record<string, DucType>> }
  | {
      readonly k: "fn";
      readonly params: readonly DucType[];
      readonly result: DucType;
      readonly closure?: ClosureType;
    }
  | { readonly k: "union"; readonly of: readonly DucType[] }
  | { readonly k: "named"; readonly name: string; readonly args: readonly DucType[] }
  | { readonly k: "unknown" };

/** A closure's graph and the types of its captures: its result is inferred at each call. */
interface ClosureType {
  readonly graph: DucGraph;
  readonly captures: readonly DucType[];
}

const NUM = (n: NumberKind): DucType => ({ k: "num", n });
const STRING: DucType = { k: "string" };
const BOOLEAN: DucType = { k: "boolean" };
const UNKNOWN: DucType = { k: "unknown" };
const UNDEFINED: DucType = { k: "undefined" };
const BIGINT: DucType = { k: "bigint" };

// ---------------------------------------------------------------------------
// The contract's type language
// ---------------------------------------------------------------------------

/** Parse a contract type (TypeScript-subset syntax, plus `integer` and `float`). */
export function parseType(text: string): DucType {
  // A type predicate is a return type only: `x is T` is a boolean, `asserts x [is T]` returns
  // nothing. (An input's type is never one, so no choice of operations reads this.)
  if (/^\s*asserts\s+(this|[A-Za-z_$][\w$]*)\b/.test(text)) return { k: "void" };
  if (/^\s*(this|[A-Za-z_$][\w$]*)\s+is\s+\S/.test(text)) return BOOLEAN;
  const sf = ts.createSourceFile("t.ts", `type T = ${text};`, ts.ScriptTarget.Latest, true);
  const alias = sf.statements[0];
  if (alias === undefined || !ts.isTypeAliasDeclaration(alias)) return UNKNOWN;
  return fromTypeNode(alias.type);
}

function fromTypeNode(node: ts.TypeNode): DucType {
  switch (node.kind) {
    case ts.SyntaxKind.NumberKeyword:
      return NUM("number");
    case ts.SyntaxKind.StringKeyword:
      return STRING;
    case ts.SyntaxKind.BooleanKeyword:
      return BOOLEAN;
    case ts.SyntaxKind.BigIntKeyword:
      return { k: "bigint" };
    case ts.SyntaxKind.UndefinedKeyword:
      return UNDEFINED;
    case ts.SyntaxKind.VoidKeyword:
      return { k: "void" };
    case ts.SyntaxKind.UnknownKeyword:
    case ts.SyntaxKind.AnyKeyword:
      return UNKNOWN;
  }
  if (ts.isParenthesizedTypeNode(node)) return fromTypeNode(node.type);
  if (ts.isTypeOperatorNode(node)) return fromTypeNode(node.type); // readonly T[]
  if (ts.isLiteralTypeNode(node)) {
    if (node.literal.kind === ts.SyntaxKind.NullKeyword) return { k: "null" };
    if (ts.isStringLiteral(node.literal)) return STRING;
    if (ts.isNumericLiteral(node.literal))
      return NUM(/^\d+$/.test(node.literal.text) ? "integer" : "float");
    if (
      node.literal.kind === ts.SyntaxKind.TrueKeyword ||
      node.literal.kind === ts.SyntaxKind.FalseKeyword
    )
      return BOOLEAN;
    return UNKNOWN;
  }
  if (ts.isArrayTypeNode(node)) return { k: "array", of: fromTypeNode(node.elementType) };
  if (ts.isTupleTypeNode(node)) {
    const items = node.elements.map((e) => fromTypeNode(ts.isNamedTupleMember(e) ? e.type : e));
    const optional = (e: ts.TypeNode): boolean =>
      ts.isOptionalTypeNode(e) || (ts.isNamedTupleMember(e) && e.questionToken !== undefined);
    const min = node.elements.findIndex(optional);
    return min === -1 ? { k: "tuple", items } : { k: "tuple", items, min };
  }
  if (ts.isUnionTypeNode(node)) return union(node.types.map(fromTypeNode));
  if (ts.isTypeLiteralNode(node)) {
    // Written as own properties: a member named `__proto__` is a field, not the prototype (#1667).
    const fields: Record<string, DucType> = Object.create(null);
    for (const m of node.members) {
      if (
        ts.isPropertySignature(m) &&
        m.type !== undefined &&
        (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))
      ) {
        const t = fromTypeNode(m.type);
        fields[m.name.text] = m.questionToken !== undefined ? union([t, UNDEFINED]) : t;
      }
    }
    return { k: "object", fields };
  }
  if (ts.isFunctionTypeNode(node)) {
    return {
      k: "fn",
      params: node.parameters.map((p) => (p.type !== undefined ? fromTypeNode(p.type) : UNKNOWN)),
      result: fromTypeNode(node.type),
    };
  }
  if (ts.isTypeReferenceNode(node)) {
    const name = node.typeName.getText();
    const args = (node.typeArguments ?? []).map(fromTypeNode);
    if (name === "integer") return NUM("integer");
    if (name === "float") return NUM("float");
    if ((name === "Array" || name === "ReadonlyArray") && args.length === 1)
      return { k: "array", of: args[0] };
    return { k: "named", name, args };
  }
  return UNKNOWN;
}

/** A type as TypeScript writes it (`integer` and `float` are `number`). */
export function typeToTypeScript(t: DucType): string {
  switch (t.k) {
    case "num":
      return "number";
    case "string":
    case "boolean":
    case "bigint":
    case "null":
    case "undefined":
    case "void":
    case "unknown":
      return t.k;
    case "array":
      return t.of === undefined ? "unknown[]" : `${wrap(t.of)}[]`;
    case "tuple":
      return `[${t.items.map(typeToTypeScript).join(", ")}]`;
    case "object":
      return `{ ${Object.entries(t.fields)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(
          ([k, v]) =>
            `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${typeToTypeScript(v)}`,
        )
        .join("; ")} }`;
    case "fn":
      return `(${t.params.map((p, i) => `a${i}: ${typeToTypeScript(p)}`).join(", ")}) => ${typeToTypeScript(t.result)}`;
    case "union":
      return t.of.map(wrap).sort().join(" | ");
    case "named":
      return t.args.length > 0 ? `${t.name}<${t.args.map(typeToTypeScript).join(", ")}>` : t.name;
  }
}

/** No names declared beside the language's own. */
const NO_DECLARED: ReadonlySet<string> = new Set();

/**
 * The type a contract names, written where nothing else is declared (#2348): the contract's own
 * text, so an optional member, `readonly` and a literal type stay as the declaration wrote them,
 * except where the emitted file could not resolve it. A name the package's declaration gives
 * (`V7State`, an interface) is not in the emitted text, so it is written `unknown`, as is `{}`,
 * which says nothing; the language's own types are written as they are. Where the parameter has a
 * default of `undefined` (an optional parameter, which keeps the function's arity), `undefined`
 * joins the type, as `tsc --strict` needs.
 */
export function declaredTypeScript(
  text: string,
  defaulted = false,
  declared: ReadonlySet<string> = NO_DECLARED,
): string {
  // A type predicate is a return type only, read as the type model reads it.
  if (/^\s*(asserts\s+)?(this|[A-Za-z_$][\w$]*)\s+is\s+\S/.test(text) || /^\s*asserts\s/.test(text))
    return typeToTypeScript(parseType(text));
  const sf = ts.createSourceFile("t.ts", `type T = ${text};`, ts.ScriptTarget.Latest, true);
  const alias = sf.statements[0];
  if (alias === undefined || !ts.isTypeAliasDeclaration(alias) || sf.statements.length !== 1)
    return "unknown";
  const unknownType = (): ts.TypeNode =>
    ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
  const visit = (node: ts.Node): ts.Node => {
    if (ts.isTypeReferenceNode(node)) {
      const name = node.typeName;
      // The contract language's numbers are TypeScript's one number.
      if (ts.isIdentifier(name) && (name.text === "integer" || name.text === "float"))
        return ts.factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
      // A name the file declares from the root's declarations record, or a type parameter, is kept
      // (DEC-CONTRACT-DECLARATIONS-001).
      if (!ts.isIdentifier(name) || (!LANGUAGE_TYPES.has(name.text) && !declared.has(name.text)))
        return unknownType();
    }
    if (ts.isTypeLiteralNode(node) && node.members.length === 0) return unknownType();
    if (ts.isTypeQueryNode(node) || ts.isImportTypeNode(node)) return unknownType();
    if (node.kind === ts.SyntaxKind.AnyKeyword) return unknownType();
    // `boolean` as the declaration has it: the shave's type printer writes it as its two members
    // (`strict: false | true`), which says the same thing longer (#1667).
    if (ts.isUnionTypeNode(node)) {
      const literal = (u: ts.TypeNode, k: ts.SyntaxKind) =>
        ts.isLiteralTypeNode(u) && u.literal.kind === k;
      const at = node.types.findIndex((u) => literal(u, ts.SyntaxKind.FalseKeyword));
      if (at >= 0 && node.types.some((u) => literal(u, ts.SyntaxKind.TrueKeyword))) {
        const truth = (u: ts.TypeNode) =>
          literal(u, ts.SyntaxKind.FalseKeyword) || literal(u, ts.SyntaxKind.TrueKeyword);
        const types = node.types.flatMap((u, i) =>
          i === at
            ? [ts.factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword)]
            : truth(u)
              ? []
              : [visit(u) as ts.TypeNode],
        );
        return types.length === 1
          ? (types[0] as ts.TypeNode)
          : ts.factory.createUnionTypeNode(types);
      }
    }
    return ts.visitEachChild(node, visit, undefined);
  };
  const type = visit(alias.type) as ts.TypeNode;
  const printed = ts
    .createPrinter({ removeComments: true })
    .printNode(ts.EmitHint.Unspecified, type, sf)
    .replace(/\s+/g, " ");
  const admitsUndefined =
    type.kind === ts.SyntaxKind.UnknownKeyword ||
    type.kind === ts.SyntaxKind.UndefinedKeyword ||
    type.kind === ts.SyntaxKind.VoidKeyword ||
    (ts.isUnionTypeNode(type) &&
      type.types.some(
        (u) => u.kind === ts.SyntaxKind.UndefinedKeyword || u.kind === ts.SyntaxKind.UnknownKeyword,
      ));
  if (!defaulted || admitsUndefined) return printed;
  const wrap =
    ts.isFunctionTypeNode(type) || ts.isConstructorTypeNode(type) || ts.isConditionalTypeNode(type);
  return `${wrap ? `(${printed})` : printed} | undefined`;
}

/** The names of types TypeScript's own library declares, which an emitted file can write. */
const LANGUAGE_TYPES = new Set(
  (
    "any never object symbol unknown Array ReadonlyArray ArrayLike Iterable Iterator " +
    "IterableIterator AsyncIterable Generator Promise PromiseLike Record Partial Readonly " +
    "Required Pick Omit Exclude Extract NonNullable ReturnType Parameters Function Object String " +
    "Number Boolean Symbol BigInt Date RegExp RegExpMatchArray RegExpExecArray Error TypeError " +
    "RangeError SyntaxError Map ReadonlyMap Set ReadonlySet WeakMap WeakSet ArrayBuffer " +
    "SharedArrayBuffer ArrayBufferLike DataView Int8Array Uint8Array Uint8ClampedArray Int16Array " +
    "Uint16Array Int32Array Uint32Array Float32Array Float64Array BigInt64Array BigUint64Array " +
    "PropertyKey JSON Math"
  ).split(" "),
);

const wrap = (t: DucType): string =>
  t.k === "union" || t.k === "fn" ? `(${typeToTypeScript(t)})` : typeToTypeScript(t);

/** A type as the contract's language writes it, keeping integer and float. */
export function typeToText(t: DucType): string {
  if (t.k === "num") return t.n;
  if (t.k === "array")
    return t.of === undefined
      ? "unknown[]"
      : `${t.of.k === "union" ? `(${typeToText(t.of)})` : typeToText(t.of)}[]`;
  if (t.k === "union") return t.of.map(typeToText).join(" | ");
  return typeToTypeScript(t);
}

// ---------------------------------------------------------------------------
// The lattice
// ---------------------------------------------------------------------------

/** The union of types, flattened, without repeats; integer with float is number. */
export function union(types: readonly DucType[]): DucType {
  const flat: DucType[] = [];
  for (const t of types) {
    if (t.k === "union") flat.push(...t.of);
    else flat.push(t);
  }
  if (flat.some((t) => t.k === "unknown")) return UNKNOWN;
  const out: DucType[] = [];
  for (const t of flat) {
    if (t.k === "num") {
      const at = out.findIndex((o) => o.k === "num");
      if (at !== -1) {
        const prev = out[at] as { k: "num"; n: NumberKind };
        out[at] = NUM(prev.n === t.n ? t.n : "number");
        continue;
      }
    }
    if (t.k === "array") {
      const at = out.findIndex((o) => o.k === "array");
      if (at !== -1) {
        const prev = out[at] as { k: "array"; of: DucType | undefined; items?: readonly DucType[] };
        const of =
          prev.of === undefined ? t.of : t.of === undefined ? prev.of : union([prev.of, t.of]);
        // Literals of one length keep their elements, each the union of theirs; of two lengths,
        // only the element type.
        const items =
          prev.items !== undefined && t.items !== undefined && prev.items.length === t.items.length
            ? prev.items.map((x, i) => union([x, t.items?.[i] ?? UNKNOWN]))
            : undefined;
        out[at] = items === undefined ? { k: "array", of } : { k: "array", of, items };
        continue;
      }
    }
    if (!out.some((o) => sameType(o, t))) out.push(t);
  }
  return out.length === 1 ? (out[0] as DucType) : { k: "union", of: out };
}

/** Both lists, each type once, in the order first listed: what `union` reads of the two. */
function distinct(a: readonly DucType[], b: readonly DucType[]): DucType[] {
  const out = [...a];
  for (const t of b) if (!out.some((o) => sameType(o, t))) out.push(t);
  return out;
}

export function sameType(a: DucType, b: DucType): boolean {
  return typeToText(a) === typeToText(b);
}

const isNum = (t: DucType): t is { k: "num"; n: NumberKind } => t.k === "num";
const isString = (t: DucType): boolean => t.k === "string";

// ---------------------------------------------------------------------------
// Inference
// ---------------------------------------------------------------------------

export interface Signature {
  /** The contract's input types, in parameter order. */
  readonly inputs: readonly DucType[];
  /** The contract's output type, when it has one. */
  readonly output?: DucType;
}

export interface Ambiguity {
  readonly value: ValueId;
  readonly reason: string;
}

export interface TypeReport {
  /** The type of every value of the graph (its closures' values are inferred per call). */
  readonly types: ReadonlyMap<ValueId, DucType>;
  /** The type of each observation, in order. */
  readonly results: readonly DucType[];
  /** Values whose type a target that tells numbers apart, or needs an element type, cannot know. */
  readonly ambiguities: readonly Ambiguity[];
  /** Where the inferred result does not fit the contract's output type. */
  readonly mismatches: readonly string[];
}

/** Integer-valued members of known primitives and methods. */
const INTEGER_METHODS = new Set([
  "indexOf",
  "lastIndexOf",
  "charCodeAt",
  "codePointAt",
  "findIndex",
  "findLastIndex",
  "push",
  "unshift",
  "localeCompare",
  "search",
]);
const STRING_METHODS = new Set([
  "trim",
  "trimStart",
  "trimEnd",
  "toUpperCase",
  "toLowerCase",
  "toLocaleUpperCase",
  "toLocaleLowerCase",
  "slice",
  "substring",
  "substr",
  "padStart",
  "padEnd",
  "repeat",
  "replace",
  "replaceAll",
  "charAt",
  "concat",
  "normalize",
  "toString",
  "toFixed",
  "toPrecision",
  "join",
  "at",
]);
const BOOLEAN_METHODS = new Set([
  "includes",
  "startsWith",
  "endsWith",
  "test",
  "every",
  "some",
  "has",
  "isArray",
  "isInteger",
  "isFinite",
  "isNaN",
  "isSafeInteger",
]);
const MATH_INTEGER = new Set(["floor", "ceil", "round", "trunc", "sign", "clz32", "imul"]);

/** Infer the types of a graph's values from the contract's signature. */
export function inferTypes(input: DucGraph, sig: Signature): TypeReport {
  // The rules below read ECMAScript's operators; every operation is one of their cases (#1310).
  const g = ecmaScriptView(input);
  const types = new Map<ValueId, DucType>();
  const ambiguities: Ambiguity[] = [];
  const outer = closureMemo;
  closureMemo = { ids: new WeakMap(), next: 0, results: new Map() };
  let results: DucType[];
  try {
    results = inferGraph(g, sig.inputs, types, ambiguities, 0);
  } finally {
    closureMemo = outer;
  }
  const mismatches: string[] = [];
  const declared = sig.output;
  if (declared !== undefined) {
    const got = readsAWrittenCell(input) ? UNKNOWN : seeElements(results[0] ?? UNDEFINED);
    // A function that never returns (no result on any path, and a throw that no branch or loop
    // guards: C's `exit(code);` at the end of a function declared to return a value) has no
    // result to hold against its contract. One that falls off its end does: undefined.
    const never =
      results.length === 0 &&
      input.nodes.some((n) => n.kind === "op" && n.label === "throw" && n.region === undefined);
    if (!never && !assignable(got, declared) && !narrowedFits(g, types, declared))
      mismatches.push(
        `the result is ${typeToText(got)}, and the contract says ${typeToText(declared)}`,
      );
  }
  return { types, results, ambiguities, mismatches };
}

/**
 * Whether the result fits the contract once each branch above it is read with the `typeof` tests
 * that choose it (#2306: bytes' `parse` returns `val` only where `typeof val === 'number'`). From
 * the result down through the selections, each arm keeps what its conditions say of a value's
 * `typeof` (through `&&`, `||` and `!`), and a value with such a fact keeps only the members of
 * its type that can have it. Every arm is kept, so this only ever accepts: a member is dropped
 * only where its `typeof` is certain and the branch rules it out. Past a budget it accepts nothing.
 */
function narrowedFits(
  g: DucGraph,
  types: ReadonlyMap<ValueId, DucType>,
  declared: DucType,
): boolean {
  const result = g.obs[0];
  if (result === undefined) return false;
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  interface Fact {
    readonly v: ValueId;
    readonly tag: string;
    readonly is: boolean;
  }
  let budget = 4096;
  const test = (c: ValueId): { v: ValueId; tag: string; eq: boolean } | undefined => {
    const n = producer.get(c);
    const op = n?.kind === "op" ? (n.label ?? "") : "";
    if (!["===", "==", "!==", "!="].includes(op) || n?.inputs.length !== 2) return undefined;
    const [x, y] = n.inputs as [ValueId, ValueId];
    for (const [t, l] of [
      [x, y],
      [y, x],
    ] as const) {
      const of = producer.get(t);
      const lit = producer.get(l);
      const label = lit?.kind === "literal-source" ? (lit.label ?? "") : "";
      if (of?.kind === "op" && of.label === "TypeOfExpression" && /^"[a-z]+"$/.test(label))
        return { v: of.inputs[0] as ValueId, tag: label.slice(1, -1), eq: op.startsWith("=") };
    }
    return undefined;
  };
  const facts = (c: ValueId, holds: boolean, out: Fact[]): void => {
    if (--budget < 0) return;
    const t = test(c);
    if (t !== undefined) {
      out.push({ v: t.v, tag: t.tag, is: t.eq === holds });
      return;
    }
    const n = producer.get(c);
    if (n?.kind === "op" && n.label === "!" && n.inputs.length === 1)
      facts(n.inputs[0] as ValueId, !holds, out);
    else if (n?.kind === "op" && n.inputs.length === 2 && n.label === (holds ? "&&" : "||")) {
      // The lift writes `a && b` and `a || b` of pure operands as one operation.
      facts(n.inputs[0] as ValueId, holds, out);
      facts(n.inputs[1] as ValueId, holds, out);
    } else if (n?.kind === "sel" && n.label === undefined && n.inputs.length === 3) {
      const [a, b, e] = n.inputs as [ValueId, ValueId, ValueId];
      if (e === a && holds) {
        facts(a, true, out); // `a && b` holds: both do
        facts(b, true, out);
      } else if (b === a && !holds) {
        facts(a, false, out); // `a || b` fails: both do
        facts(e, false, out);
      }
    }
  };
  const arms = (v: ValueId, known: readonly Fact[], out: DucType[]): void => {
    if (--budget < 0) return;
    const n = producer.get(v);
    if (n?.kind === "sel" && n.label === undefined && n.inputs.length === 3) {
      const [c, a, b] = n.inputs as [ValueId, ValueId, ValueId];
      const yes = [...known];
      facts(c, true, yes);
      const no = [...known];
      facts(c, false, no);
      arms(a, yes, out);
      arms(b, no, out);
      return;
    }
    const t = types.get(v) ?? UNKNOWN;
    const mine = known.filter((f) => f.v === v);
    const members = t.k === "union" ? t.of : [t];
    const kept = members.filter((m) => {
      const tag = typeofTag(m);
      return tag === undefined || mine.every((f) => (tag === f.tag) === f.is);
    });
    if (kept.length > 0) out.push(kept.length === members.length ? t : union(kept));
  };
  const out: DucType[] = [];
  arms(result, [], out);
  if (budget < 0) return false;
  return assignable(seeElements(out.length === 0 ? UNDEFINED : union(out)), declared);
}

/** What `typeof` gives for every value of a type, where that is certain. */
function typeofTag(t: DucType): string | undefined {
  switch (t.k) {
    case "num":
      return "number";
    case "string":
      return "string";
    case "boolean":
      return "boolean";
    case "bigint":
      return "bigint";
    case "undefined":
    case "void":
      return "undefined";
    case "null":
    case "array":
    case "tuple":
      return "object";
    case "fn":
      return "function";
    default:
      // An object's structure, a named type or an unknown can be a function or an object.
      return undefined;
  }
}

/**
 * The values a function only returns: its result, and each value whose every use is a selection
 * (`sel`, an `if`'s or a `return`'s join) whose own value is only returned. Nothing reads, writes,
 * passes or carries one, so an array literal among them has the length it was written with: a
 * spread, a `push`, a call it is passed to or a loop it is carried by makes it another value's.
 */
function onlyReturned(g: DucGraph): Set<ValueId> {
  const uses = new Map<ValueId, { node: DucNode | undefined; at: number }[]>();
  const use = (v: ValueId, node: DucNode | undefined, at: number) => {
    const list = uses.get(v);
    if (list === undefined) uses.set(v, [{ node, at }]);
    else list.push({ node, at });
  };
  for (const n of g.nodes) {
    n.inputs.forEach((v, i) => use(v, n, i));
    // A loop's carried, invariant and next values, its condition and element, are uses too.
    const loop = n.loop;
    if (loop !== undefined) {
      for (const v of [...loop.carry, ...loop.invariant, ...loop.next]) use(v, undefined, -1);
      if (loop.cond !== undefined) use(loop.cond, undefined, -1);
      if (loop.iterate !== undefined) use(loop.iterate.element, undefined, -1);
    }
  }
  // From the result back through the selections, once each: a value is only returned when every
  // one of its uses is a selection's value whose own value is (linear in the graph: llhttp's
  // functions have tens of thousands of nodes, and a shave infers each).
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  const out = new Set<ValueId>();
  const counted = new Map<ValueId, number>();
  const work: ValueId[] = [];
  for (const v of g.obs)
    if ((uses.get(v) ?? []).length === 0 && !out.has(v)) {
      out.add(v);
      work.push(v);
    }
  for (let v = work.pop(); v !== undefined; v = work.pop()) {
    const sel = producer.get(v);
    if (sel?.kind !== "sel") continue;
    sel.inputs.forEach((x, i) => {
      if (i === 0 || out.has(x)) return;
      const c = (counted.get(x) ?? 0) + 1;
      counted.set(x, c);
      if (c === (uses.get(x) ?? []).length) {
        out.add(x);
        work.push(x);
      }
    });
  }
  return out;
}

/**
 * Whether the graph's result is a field read of an object the graph also writes that field of. A
 * variable a closure shares is a cell (`{ value: undefined }`) the lifter writes with `.value=`
 * (diff's `parsePatch`: `const list = []`, pushed to by its inner functions, then `return list`).
 * The inference types an object from where it is made and does not follow the writes, so the read
 * is `undefined` there, which proves nothing about what it holds when read (#2306). Only the result
 * check reads this; the types byMeaning chooses operations by are unchanged.
 */
function readsAWrittenCell(g: DucGraph): boolean {
  const result = g.obs[0];
  if (result === undefined) return false;
  const read = g.nodes.find((n) => n.outputs.includes(result));
  const field = read?.kind === "op" ? (read.label ?? "") : "";
  if (read === undefined || !/^\.[\w$]+$/.test(field)) return false;
  const cell = read.inputs[0];
  return g.nodes.some((n) => n.kind === "op" && n.label === `${field}=` && n.inputs[0] === cell);
}

/**
 * A closure's results within one inference, by its graph, the types it is given and the depth
 * (#1892). Inference infers a closure's body again at each call (and each closure with no
 * parameters of its own where it is made), and nests to depth 4, so a function whose closures call
 * one another is inferred a number of times that grows as a power of its calls: one compiler
 * function of 409 KB took 300 s, which no commons would wait for. The same graph given the same
 * types at the same depth gives the same results; this keeps the first. The key is the types
 * exactly (`typeKey`), not their text. What is ambiguous is recorded the first time.
 */
interface ClosureMemo {
  readonly ids: WeakMap<DucGraph, number>;
  next: number;
  readonly results: Map<string, DucType[]>;
}
let closureMemo: ClosureMemo | undefined;

function inferClosure(
  graph: DucGraph,
  inputs: readonly DucType[],
  ambiguities: Ambiguity[],
  depth: number,
): DucType[] {
  const memo = closureMemo;
  if (memo === undefined) return inferGraph(graph, inputs, new Map(), ambiguities, depth);
  const key = `${depth}|${typeKey(graph, memo)}|${inputs.map((t) => typeKeyOf(t, memo)).join(";")}`;
  const held = memo.results.get(key);
  if (held !== undefined) return held;
  const results = inferGraph(graph, inputs, new Map(), ambiguities, depth);
  memo.results.set(key, results);
  return results;
}

/** A graph's number in this inference: graphs are keyed by which object they are. */
function typeKey(graph: DucGraph, memo: ClosureMemo): number {
  let id = memo.ids.get(graph);
  if (id === undefined) {
    id = memo.next++;
    memo.ids.set(graph, id);
  }
  return id;
}

/** A type exactly, as text: two types have the same key only if they are the same type. */
function typeKeyOf(t: DucType, memo: ClosureMemo): string {
  const all = (ts: readonly DucType[]): string => ts.map((x) => typeKeyOf(x, memo)).join(",");
  switch (t.k) {
    case "num":
      return `num:${t.n}`;
    case "array":
      return `array(${t.of === undefined ? "" : typeKeyOf(t.of, memo)})`;
    case "tuple":
      return `tuple(${all(t.items)})`;
    case "object":
      return `object(${Object.entries(t.fields)
        .map(([k, v]) => `${JSON.stringify(k)}:${typeKeyOf(v, memo)}`)
        .join(",")})`;
    case "fn":
      return `fn(${all(t.params)}>${typeKeyOf(t.result, memo)}${
        t.closure === undefined
          ? ""
          : `@${typeKey(t.closure.graph, memo)}[${all(t.closure.captures)}]`
      })`;
    case "union":
      return `union(${all(t.of)})`;
    case "named":
      return `named:${JSON.stringify(t.name)}(${all(t.args)})`;
    default:
      return t.k;
  }
}

/** Whether a value of type `a` fits where `b` is declared (structural, and loose where unsure). */
export function assignable(a: DucType, b: DucType): boolean {
  if (b.k === "unknown" || a.k === "unknown") return true;
  // A value the inference only names (a free identifier's `@name`, an unknown method's result)
  // is not known, and a contract's type the inference does not model (an alias, an interface, a
  // type parameter: `OK<T>`, `$ZodConfig`, `T`) is not resolved: neither proves a mismatch.
  if (opaqueNamed(a)) return true;
  if (b.k === "named" && !MODELED_NAMES.has(b.name)) return true;
  if (a.k === "union") return a.of.every((x) => assignable(x, b));
  if (b.k === "union") return b.of.some((x) => assignable(a, x));
  if (a.k === "num" && b.k === "num") return b.n === "number" || a.n === b.n || a.n === "number";
  if ((a.k === "undefined" || a.k === "void") && (b.k === "void" || b.k === "undefined"))
    return true;
  if (a.k === "array" && b.k === "array")
    return a.of === undefined || b.of === undefined || assignable(a.of, b.of);
  if (a.k === "tuple" && b.k === "array")
    return b.of === undefined || a.items.every((x) => assignable(x, b.of as DucType));
  if (a.k === "tuple" && b.k === "tuple")
    return (
      a.items.length === b.items.length &&
      a.items.every((x, i) => assignable(x, b.items[i] as DucType))
    );
  // An array against a tuple: an array literal the function only returns has its elements, so its
  // length and each element are held to the tuple (diff's `leadingAndTrailingWs` gives two strings;
  // split-on-first's `[]` is not `[string, string?]`). Any other array's length is not known, and
  // it is not a tuple (the steward, #1667 12-24 11:45).
  if (a.k === "array" && b.k === "tuple")
    return (
      a.items !== undefined &&
      a.items.length >= (b.min ?? b.items.length) &&
      a.items.length <= b.items.length &&
      a.items.every((x, i) => assignable(x, b.items[i] as DucType))
    );
  // An instance of a class the inference does not model (`new DirentFromStats(…)`) has members it
  // does not know, so against an object's or a function's type it proves nothing (#2306). It is an
  // object, so against a primitive it still does.
  if (a.k === "named" && !MODELED_NAMES.has(a.name) && (b.k === "object" || b.k === "fn"))
    return true;
  if (a.k === "object" && b.k === "object")
    return Object.entries(b.fields).every(([k, t]) =>
      Object.hasOwn(a.fields, k) && a.fields[k] !== undefined
        ? assignable(a.fields[k], t)
        : assignable(UNDEFINED, t),
    );
  if (a.k === "fn" && b.k === "fn") return true;
  if (b.k === "named" || a.k === "named")
    return a.k === b.k && (a as { name: string }).name === (b as { name: string }).name;
  return a.k === b.k;
}

/** The named types the inference models: their names mean what the platform's do. */
const MODELED_NAMES = new Set([
  "Map",
  "ReadonlyMap",
  "Set",
  "ReadonlySet",
  "RegExp",
  "Promise",
  "Date",
  "Array",
  "ReadonlyArray",
]);

/** A type the inference gives a value only by name: a free identifier's, a method call's. */
const opaqueNamed = (t: DucType): boolean =>
  t.k === "named" &&
  (t.name.startsWith("@") || t.name.startsWith("method:") || t.name === "spread");

function inferGraph(
  source: DucGraph,
  inputs: readonly DucType[],
  types: Map<ValueId, DucType>,
  ambiguities: Ambiguity[],
  depth: number,
): DucType[] {
  // The heap token orders operations and has no type (#1285).
  const g = loweringView(source).graph;
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  // Only a graph with an array literal has one to keep the length of (none of a C function's).
  const returnedOnly =
    depth === 0 && g.nodes.some((n) => n.label === "ArrayLiteral")
      ? onlyReturned(g)
      : new Set<ValueId>();
  const typeOf = (v: ValueId): DucType => types.get(v) ?? UNKNOWN;
  const loopOf = new Map<
    ValueId,
    { node: DucNode; loop: DucLoop; index: number; role: "carry" | "invariant" | "element" }
  >();
  for (const n of g.nodes) {
    const loop = n.loop;
    if (loop === undefined) continue;
    loop.carry.forEach((v, i) => loopOf.set(v, { node: n, loop, index: i, role: "carry" }));
    loop.invariant.forEach((v, i) => loopOf.set(v, { node: n, loop, index: i, role: "invariant" }));
    if (loop.iterate !== undefined)
      loopOf.set(loop.iterate.element, { node: n, loop, index: 0, role: "element" });
  }

  /**
   * The types `v` can have where `r` is true, when that follows from how the two are made; undefined
   * when it does not. A loop that returns carries a flag that it returned and the value it returned,
   * set together (`r' = c ? true : r`, `v' = c ? x : v`), the value starting as undefined. After the
   * loop, the value is read only where the flag is true, so it is `x`, never its start: typed as a
   * join of both, every function with a return in a loop typed its result `T | undefined`. Read with
   * the flag, by the pairs that make them: `true` with anything (that value), `false` with anything
   * (nothing), two selections on the same condition (each side), and a loop's two values (their
   * starts and their next values, a pair of its own carries being what the other pairs give).
   */
  const whereTrue = (
    r: ValueId,
    v: ValueId,
    seen: Map<string, DucType[] | undefined>,
  ): DucType[] | undefined => {
    const rp = producer.get(r);
    const vp = producer.get(v);
    if (rp?.kind === "literal-source" && rp.label === "true") return [typeOf(v)];
    if (rp?.kind === "literal-source" && rp.label === "false") return [];
    if (rp?.kind === "sel" && vp?.kind === "sel" && rp.inputs[0] === vp.inputs[0]) {
      // (A pair of selections is read once per reading: a dispatch's joins of joins share their
      // sides, and were read again on every path to them, #1652.)
      const pairKey = `sel:${r}:${v}`;
      if (seen.has(pairKey)) return seen.get(pairKey) ?? undefined;
      const got = selPair(rp, vp, seen);
      seen.set(pairKey, got);
      return got;
    }
    return loopWhereTrue(r, v, rp, vp, seen);
  };
  const selPair = (
    rp: DucNode,
    vp: DucNode,
    seen: Map<string, DucType[] | undefined>,
  ): DucType[] | undefined => {
    // (On the first side the condition holds: `r' = c ? true : r` with `v' = c ? x : v` is `x`
    // where `c` is, which an inner loop's flag and value, so selected, narrow again.)
    const c = rp.inputs[0] as ValueId;
    const r1 = producer.get(rp.inputs[1] as ValueId);
    // (`r' = c ? c : r`, a flag the lifter's return state makes, is true where `c` is, as `true` is.)
    const a =
      (r1?.kind === "literal-source" && r1.label === "true") || rp.inputs[1] === c
        ? (whereTrue(c, vp.inputs[1] as ValueId, seen) ??
          narrowed(vp.inputs[1] as ValueId, seen, 16))
        : whereTrue(rp.inputs[1] as ValueId, vp.inputs[1] as ValueId, seen);
    // (The same on the second side, where the condition does not hold: at graph format 9 a flag
    // set on a negated test is a selection on the test itself, `true` on its second side (#2896,
    // R1), and `r' = c ? r : c` is false there.)
    const r2 = producer.get(rp.inputs[2] as ValueId);
    const b =
      a &&
      (r2?.kind === "literal-source" && r2.label === "true"
        ? narrowed(vp.inputs[2] as ValueId, seen, 16)
        : rp.inputs[2] === c
          ? []
          : whereTrue(rp.inputs[2] as ValueId, vp.inputs[2] as ValueId, seen));
    return a && b ? distinct(a, b) : undefined;
  };
  /**
   * The types a value can have, reading each selection it is by its condition (#2006): `c ? a : b`
   * is `a` where `c` holds (`whereTrue`) or `b`. A value the return state keeps (`done ? current :
   * returned`) is then the earlier return where one happened, not its start, `undefined`.
   */
  const narrowed = (
    v: ValueId,
    seen: Map<string, DucType[] | undefined>,
    depth: number,
  ): DucType[] => {
    const p = producer.get(v);
    if (depth === 0 || p?.kind !== "sel" || p.label === "heap") return [typeOf(v)];
    const [c, a, b] = p.inputs as [ValueId, ValueId, ValueId];
    const cp = producer.get(c);
    if (cp?.kind === "literal-source" && cp.label === "true") return narrowed(a, seen, depth - 1);
    if (cp?.kind === "literal-source" && cp.label === "false") return narrowed(b, seen, depth - 1);
    return [
      ...(whereTrue(c, a, seen) ?? narrowed(a, seen, depth - 1)),
      ...narrowed(b, seen, depth - 1),
    ];
  };
  const loopWhereTrue = (
    r: ValueId,
    v: ValueId,
    rp: DucNode | undefined,
    vp: DucNode | undefined,
    seen: Map<string, DucType[] | undefined>,
  ): DucType[] | undefined => {
    // A loop's values, outputs or the carries its body reads: the same loop, both carried.
    const loopPair = (): { loop: DucLoop; node: DucNode; i: number; j: number } | undefined => {
      if (rp?.kind === "loop" && rp === vp && rp.loop !== undefined)
        return { loop: rp.loop, node: rp, i: rp.outputs.indexOf(r), j: rp.outputs.indexOf(v) };
      const ri = loopOf.get(r);
      const vi = loopOf.get(v);
      if (ri?.role === "carry" && vi?.role === "carry" && ri.node === vi.node)
        return { loop: ri.loop, node: ri.node, i: ri.index, j: vi.index };
      return undefined;
    };
    const pair = loopPair();
    if (pair === undefined || pair.i < 0 || pair.j < 0) return undefined;
    // (A pair being read is, inside its own next values, what its starts and next values give: the
    // loop's induction. Read again from elsewhere, it is what it was read as.)
    const key = `${pair.node.outputs[0]}:${pair.i}:${pair.j}`;
    if (seen.has(key)) return seen.get(key) ?? undefined;
    seen.set(key, []);
    const start = whereTrue(
      pair.node.inputs[pair.i] as ValueId,
      pair.node.inputs[pair.j] as ValueId,
      seen,
    );
    const next =
      start &&
      whereTrue(pair.loop.next[pair.i] as ValueId, pair.loop.next[pair.j] as ValueId, seen);
    const got = start && next ? distinct(start, next) : undefined;
    seen.set(key, got);
    return got;
  };

  /**
   * Whether `v` is a loop's value that is true whenever the loop has ended: the loop runs while it is
   * not (`for (;;)` with a return in it runs until it returned), so a selection on it after the loop
   * takes its first side only.
   */
  const exitsTrue = (v: ValueId): boolean => {
    const lp = producer.get(v);
    if (lp?.kind !== "loop" || lp.loop?.cond === undefined) return false;
    const i = lp.outputs.indexOf(v);
    const flag = lp.loop.carry[i];
    const isTrue = (c: ValueId | undefined): boolean => {
      const p = c === undefined ? undefined : producer.get(c);
      return p?.kind === "literal-source" && p.label === "true";
    };
    // The condition is false where the loop ends: `!flag`, or that and `true` (C's `for (;;)`,
    // raised as `for (; true; )`), is false only where the flag is true.
    const onlyWhileNot = (c: ValueId): boolean => {
      const p = producer.get(c);
      if (p?.kind !== "op") return false;
      if (p.label === "!") return p.inputs[0] === flag;
      if (p.label === "&&")
        return (
          (isTrue(p.inputs[1]) && onlyWhileNot(p.inputs[0] as ValueId)) ||
          (isTrue(p.inputs[0]) && onlyWhileNot(p.inputs[1] as ValueId))
        );
      return false;
    };
    return i >= 0 && onlyWhileNot(lp.loop.cond);
  };

  // A destructuring step's value: a step's `value`, or a selection of one and `let v;`'s unassigned
  // value (see the `sel` case below).
  const unassigned = (v: ValueId): boolean => {
    const p = producer.get(v);
    return p?.kind === "literal-source" && p.label === "Uninitialized";
  };
  const isStep = (v: ValueId): boolean => {
    const p = producer.get(v);
    if (p?.kind === "op" && p.label === ".value") {
      const of = typeOf(p.inputs[0] as ValueId);
      return of.k === "named" && of.name === ITERATOR_STEP;
    }
    return p?.kind === "sel" && stepSide(p) !== undefined;
  };
  // Which side of a selection is the step, where the other is `let v;`'s unassigned value: at graph
  // format 9 the selection is on `done` itself, the step on its false side (#2896, R1), where
  // format 8 stored it on `!done`, the step on its true side.
  // The unassigned side is tested first: each selection then looks into one side only, where testing
  // the step first looked into both, at every selection of a chain (a raised C function's thousands).
  const stepSide = (n: DucNode): 1 | 2 | undefined => {
    if (unassigned(n.inputs[2] as ValueId) && isStep(n.inputs[1] as ValueId)) return 1;
    if (unassigned(n.inputs[1] as ValueId) && isStep(n.inputs[2] as ValueId)) return 2;
    return undefined;
  };

  let widening = false;
  const compute = (n: DucNode): DucType[] => {
    const at = (i: number): DucType => typeOf(n.inputs[i] as ValueId);
    switch (n.kind) {
      case "param-source":
        return [inputs[paramIndex(n.label)] ?? UNKNOWN];
      case "literal-source":
        return [literalType(n.label ?? "")];
      case "diamond-source":
        return [n.diamond?.symbol !== undefined ? ambientType(n.diamond.symbol) : UNKNOWN];
      case "sel":
        // A destructured element past the end of what is destructured: `let v;` left unassigned
        // where the iterator was done. `xs[i]` past the end is typed as the element, not as
        // `| undefined` (TypeScript's convention for both), so the step is typed so too.
        {
          const side = stepSide(n);
          if (side !== undefined) return [at(side)];
        }
        return [union([at(1), at(2)])];
      case "carry-source": {
        const info = loopOf.get(n.outputs[0] as ValueId);
        if (info === undefined) return [UNKNOWN];
        const offset = info.loop.carry.length + (info.loop.iterate !== undefined ? 1 : 0);
        if (info.role === "invariant")
          return [typeOf(info.node.inputs[offset + info.index] as ValueId)];
        if (info.role === "element") {
          const of = typeOf(info.node.inputs[info.loop.carry.length] as ValueId);
          if (info.loop.iterate?.of === "keys") return [STRING];
          return [elementOf(of)];
        }
        // A carried value: its start, widened by its next values (the loop's fixpoint below), once
        // the starts are settled.
        const start = typeOf(info.node.inputs[info.index] as ValueId);
        const next = widening ? types.get(info.loop.next[info.index] as ValueId) : undefined;
        return [next !== undefined ? union([start, next]) : start];
      }
      case "loop": {
        // A loop the lifter could only summarize (an opaque `DoStatement#…`, #2128: rimraf's
        // `do { try … finally … } while (true)`) has no body: what it gives is not known.
        const loop = n.loop;
        if (loop === undefined) return n.outputs.map(() => UNKNOWN);
        return n.outputs.map((_, i) =>
          widening ? union([at(i), typeOf(loop.next[i] as ValueId)]) : at(i),
        );
      }
      case "op": {
        const t = opType(n, at, depth, ambiguities);
        // An array literal only returned keeps its elements for the result check (#2306). byMeaning
        // reads an array's kind and element type, which this leaves as they were.
        if (
          n.label === "ArrayLiteral" &&
          t.k === "array" &&
          returnedOnly.has(n.outputs[0] as ValueId) &&
          n.inputs.every(
            (_, i) => !(at(i).k === "named" && (at(i) as { name: string }).name === "spread"),
          )
        )
          return [{ ...t, items: n.inputs.map((_, i) => at(i)) }];
        return [t];
      }
    }
  };

  // Forward over the nodes, in dependency order, repeating until the loops' carried types are stable.
  // A loop's sources come after what the loop takes from outside.
  const extra = new Map<DucNode, ValueId[]>();
  for (const [v, info] of loopOf) {
    const src = producer.get(v);
    if (src !== undefined) extra.set(src, [...info.node.inputs]);
  }
  const sequence = order(g, producer, extra);
  // The fixpoint ascends from nothing known (#1370): a node is typed once its inputs are, a carry once
  // its start is, so a value not yet typed is never read as unknown, which no union narrows again
  // (a carry read before its next value, in an order the heap's edges chose, kept unknown for good).
  const typed = (v: ValueId | undefined): boolean =>
    v === undefined || types.has(v) || !producer.has(v);
  const ready = (n: DucNode): boolean => {
    if (n.kind === "carry-source") {
      const info = loopOf.get(n.outputs[0] as ValueId);
      if (info === undefined) return true;
      const offset = info.loop.carry.length + (info.loop.iterate !== undefined ? 1 : 0);
      return typed(
        info.node.inputs[
          info.role === "carry"
            ? info.index
            : info.role === "invariant"
              ? offset + info.index
              : info.loop.carry.length
        ],
      );
    }
    if (n.kind === "loop") return n.inputs.every(typed);
    return n.inputs.every(typed);
  };
  // Two phases (#1370): every carry at its start, until the types settle (no value reads a loop's next
  // values, so no unknown read early is carried on); then the carries widened by their next values.
  // A loop's join (a carry, or the loop's own result) whose type keeps changing as its next values
  // widen it is an ascending chain that need not end: a value carried through a property read of
  // itself (`e = c ? e.expression : e.operand`) gains a field each round, and its type doubles. After
  // WIDEN_AFTER changes it is widened to unknown, which absorbs every union, so the fixpoint ends.
  const changes = new Map<ValueId, number>();
  for (const phase of [false, true]) {
    widening = phase;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let changed = false;
      for (const n of sequence) {
        if (!ready(n)) continue;
        const outs = compute(n);
        n.outputs.forEach((v, i) => {
          let t = outs[i] ?? UNKNOWN;
          const prev = types.get(v);
          if (prev !== undefined && sameType(prev, t)) return;
          if (widening && prev !== undefined && (n.kind === "carry-source" || n.kind === "loop")) {
            const c = (changes.get(v) ?? 0) + 1;
            changes.set(v, c);
            if (c > WIDEN_AFTER) t = UNKNOWN;
            if (sameType(prev, t)) return;
          }
          types.set(v, t);
          changed = true;
        });
      }
      if (!changed) break;
    }
  }

  if (depth === 0) {
    for (const [v, t] of types) {
      if (hasPlainNumber(t))
        ambiguities.push({ value: v, reason: `${typeToText(t)}: integer or float is not known` });
      if (hasEmptyArray(t))
        ambiguities.push({ value: v, reason: "an array with no element to say its element type" });
    }
  }
  // The function's result, read with the flags that say where each value is read (`whereTrue`): the
  // value of a loop that returns is what it returned. Only the result: an operation is chosen by its
  // operands' types (byMeaning), which are a stored graph's, and so stay as they were (#1652).
  /**
   * The regions a `throw` lies in directly (`""` for the top level): every path through such a
   * region that has not returned before the throw ends there. A raised C function whose end C
   * cannot reach ends in a trap (#1652), so where its returns lie in branches, the value a side
   * carries when it has not returned (the result's start, `undefined`) is never the result: typed
   * as a join, `if (x >= 0) return x * 2; abort();` typed its result `T | undefined`.
   */
  const throwsIn = new Set(
    g.nodes.filter((n) => n.kind === "op" && n.label === "throw").map((n) => n.region ?? ""),
  );
  const branchOf = new Map<ValueId, { region: string } | null>();
  for (const br of g.branches ?? []) {
    const region = `${br.within !== undefined ? `${br.within}/` : ""}${br.id}`;
    // (Two branches on one condition value: which a selection joins is not known.)
    branchOf.set(br.cond, branchOf.has(br.cond) ? null : { region });
  }
  // An `if (!returned) throw …` after a loop that returns (a switch's dispatch loop), in the loop's
  // own region: past it, the loop has returned, so its value is what it returned there.
  const guards = (g.branches ?? []).filter((br) =>
    throwsIn.has(`${br.within !== undefined ? `${br.within}/` : ""}${br.id}.e`),
  );
  const guarded = (v: ValueId): DucType[] | undefined => {
    const region = producer.get(v)?.region ?? "";
    for (const br of guards) {
      if ((br.within ?? "") !== region) continue;
      const where = whereTrue(br.cond, v, new Map());
      if (where !== undefined && where.length > 0) return where;
    }
    return undefined;
  };
  /** The types the result can have; `ends`: the path, not having returned, reaches a throw. */
  const result = (v: ValueId, ends: boolean): DucType[] => {
    const p = producer.get(v);
    if (ends && p?.kind === "literal-source" && p.label === "undefined") return [];
    if (p?.kind !== "sel" || p.label === "heap") return guarded(v) ?? [typeOf(v)];
    // (A destructured element is one value, typed as its index read: not its two sides.)
    if (isStep(v)) return [typeOf(v)];
    const [c, a, b] = p.inputs as [ValueId, ValueId, ValueId];
    const br = branchOf.get(c);
    const thenEnds = ends || (br != null && throwsIn.has(`${br.region}.t`));
    const elseEnds = ends || (br != null && throwsIn.has(`${br.region}.e`));
    const where = whereTrue(c, a, new Map());
    const t = where !== undefined && where.length > 0 ? where : result(a, thenEnds);
    return exitsTrue(c) ? t : [...t, ...result(b, elseEnds)];
  };
  return g.obs.map((v) => {
    if (depth !== 0) return typeOf(v);
    const types = result(v, throwsIn.has(""));
    return types.length > 0 ? union(types) : typeOf(v);
  });
}

function hasPlainNumber(t: DucType): boolean {
  if (t.k === "num") return t.n === "number";
  if (t.k === "union") return t.of.some(hasPlainNumber);
  if (t.k === "array") return t.of !== undefined && hasPlainNumber(t.of);
  if (t.k === "tuple") return t.items.some(hasPlainNumber);
  if (t.k === "object") return Object.values(t.fields).some(hasPlainNumber);
  return false;
}

function hasEmptyArray(t: DucType): boolean {
  if (t.k === "array") return t.of === undefined || hasEmptyArray(t.of);
  if (t.k === "union") return t.of.some(hasEmptyArray);
  if (t.k === "object") return Object.values(t.fields).some(hasEmptyArray);
  return false;
}

/** The most rounds of the forward pass, which stops when nothing changes. */
const MAX_ROUNDS = 64;

/** The changes a loop's join may take in the widening phase before it is widened to unknown. */
const WIDEN_AFTER = 4;

/** The nodes in an order where each comes after the producers of its inputs (loop edges aside). */
function order(
  g: DucGraph,
  producer: Map<ValueId, DucNode>,
  extra: ReadonlyMap<DucNode, readonly ValueId[]>,
): DucNode[] {
  const out: DucNode[] = [];
  const state = new Map<DucNode, number>();
  // Post-order with a stack of its own, in the order a recursive walk gives: a long function's
  // chain of producers is deeper than the call stack (#1877, 8,000 statements in a row).
  const depsOf = (n: DucNode): DucNode[] => {
    const deps: DucNode[] = [];
    for (const v of [...n.inputs, ...(extra.get(n) ?? [])]) {
      const p = producer.get(v);
      if (p !== undefined) deps.push(p);
    }
    return deps;
  };
  for (const root of g.nodes) {
    if (state.get(root) !== undefined) continue;
    state.set(root, 1);
    const stack: { node: DucNode; deps: DucNode[]; next: number }[] = [
      { node: root, deps: depsOf(root), next: 0 },
    ];
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as (typeof stack)[number];
      const dep = top.deps[top.next++];
      if (dep !== undefined) {
        if (state.get(dep) === undefined) {
          state.set(dep, 1);
          stack.push({ node: dep, deps: depsOf(dep), next: 0 });
        }
        continue;
      }
      stack.pop();
      state.set(top.node, 2);
      out.push(top.node);
    }
  }
  return out;
}

function literalType(label: string): DucType {
  if (label === "true" || label === "false") return BOOLEAN;
  if (label === "null") return { k: "null" };
  if (label === "undefined" || label === "Uninitialized") return UNDEFINED;
  if (label.startsWith('"')) return STRING;
  if (/^\d+n$/.test(label)) return { k: "bigint" };
  if (label.startsWith("/")) return { k: "named", name: "RegExp", args: [] };
  const n = Number(label);
  if (label !== "" && !Number.isNaN(n))
    return NUM(
      Number.isInteger(n) && !label.includes(".") && !/e-/i.test(label) ? "integer" : "float",
    );
  return UNKNOWN;
}

/** A platform primitive as a value: its known namespaces are named, so their members resolve. */
function ambientType(symbol: string): DucType {
  return { k: "named", name: `@${symbol}`, args: [] };
}

function elementOf(t: DucType): DucType {
  if (t.k === "array") return t.of ?? UNKNOWN;
  if (t.k === "tuple") return union(t.items);
  if (t.k === "string") return STRING;
  if (t.k === "named" && (t.name === "Set" || t.name === "ReadonlySet") && t.args[0] !== undefined)
    return t.args[0];
  if (t.k === "named" && (t.name === "Map" || t.name === "ReadonlyMap") && t.args.length === 2)
    return { k: "tuple", items: t.args };
  return UNKNOWN;
}

/**
 * The iterator protocol as array destructuring is lifted (`lift.ts`, `openIterator`): the method
 * `xs[Symbol.iterator]`, the iterator it gives, and a step `next()` gives. Each carries what `xs[i]`
 * reads, and a step's `value` is that. The names start with `@`, so a value of one that reaches the
 * result check is one the inference only names, as it was before they were typed.
 */
const ITERATOR_METHOD = "@@iterator";
const ITERATOR = "@@Iterator";
const ITERATOR_STEP = "@@IteratorResult";
/**
 * A destructured element, of the type it carries. Only the result check sees through it
 * (`seeElements`). To everything else, byMeaning's choice of operations and the emitters, it is a
 * value the inference only names, as the element was in graph format 7. Typed there, it would
 * choose other operations for 122 of the starter pack's 6,558 graphs and so move their identities,
 * a format change (DEC-DUC-FORMAT-001).
 */
const ELEMENT = "@@element";

/** A type with each destructured element as the type it carries: what the result check reads. */
function seeElements(t: DucType): DucType {
  switch (t.k) {
    case "named":
      return t.name === ELEMENT ? seeElements(t.args[0] ?? UNKNOWN) : t;
    case "union":
      return union(t.of.map(seeElements));
    case "array":
      return t.of === undefined
        ? t
        : {
            k: "array",
            of: seeElements(t.of),
            ...(t.items !== undefined ? { items: t.items.map(seeElements) } : {}),
          };
    case "tuple":
      return { k: "tuple", items: t.items.map(seeElements) };
    case "object":
      return {
        k: "object",
        fields: Object.fromEntries(Object.entries(t.fields).map(([k, f]) => [k, seeElements(f)])),
      };
    default:
      return t;
  }
}

/** `Symbol.iterator`, read from the platform's `Symbol`. */
const isSymbolIterator = (t: DucType): boolean =>
  t.k === "named" &&
  t.name === "method:iterator" &&
  t.args[0]?.k === "named" &&
  t.args[0].name === "@Symbol";

/** What an index read `xs[i]` of a value is typed as, for iterating it: unknown but for an array. */
function indexRead(t: DucType): DucType {
  return t.k === "array" || t.k === "string" || t.k === "tuple" ? elementOf(t) : UNKNOWN;
}

function arith(a: DucType, b: DucType, op: string): DucType {
  if (!isNum(a) || !isNum(b)) {
    if (a.k === "bigint" && b.k === "bigint") return a;
    return UNKNOWN;
  }
  if (op === "/") return NUM("float");
  if (op === "**")
    return a.n === "integer" && b.n === "integer"
      ? NUM("number")
      : NUM(a.n === "float" || b.n === "float" ? "float" : "number");
  if (a.n === "integer" && b.n === "integer") return NUM("integer");
  if (a.n === "float" || b.n === "float") return NUM("float");
  return NUM("number");
}

const BINARY_BOOLEAN = new Set([
  "<",
  ">",
  "<=",
  ">=",
  "==",
  "!=",
  "===",
  "!==",
  "in",
  "instanceof",
]);
const BINARY_INTEGER = new Set(["|", "&", "^", "<<", ">>", ">>>"]);

/**
 * What ToNumeric gives a value of this type (#1760, format version 4): certainly a Number (a
 * number, or a primitive that converts to one), certainly a BigInt, or either (an object, whose
 * `valueOf` may give either, or a type not known).
 */
function numericOf(t: DucType): "number" | "bigint" | "either" {
  if (t.k === "union") {
    const each = t.of.map(numericOf);
    if (each.every((x) => x === "number")) return "number";
    return each.every((x) => x === "bigint") ? "bigint" : "either";
  }
  if (t.k === "bigint") return "bigint";
  return t.k === "num" ||
    t.k === "string" ||
    t.k === "boolean" ||
    t.k === "null" ||
    t.k === "undefined" ||
    t.k === "void"
    ? "number"
    : "either";
}

/**
 * The result of a bitwise operator but `>>>` (#1760). It is a Number when either operand is
 * certainly a Number, since a Number with a BigInt throws; a BigInt when either is certainly a
 * BigInt; and not known otherwise. (Not known rather than `integer | bigint`: a value that may be either
 * fits a contract that says either.)
 */
function bitwise(a: DucType, b: DucType): DucType {
  const [x, y] = [numericOf(a), numericOf(b)];
  if (x === "number" || y === "number") return NUM("integer");
  return x === "bigint" || y === "bigint" ? BIGINT : UNKNOWN;
}

/**
 * The result of a unary numeric operator (`-`, `~`, `++`, `--`) on an operand of type `t` (#1760):
 * `onNumber` when the operand is certainly a Number, a BigInt when it is certainly a BigInt, and not
 * known otherwise.
 */
function numericResult(t: DucType, onNumber: DucType): DucType {
  const x = numericOf(t);
  return x === "bigint" ? BIGINT : x === "number" ? onNumber : UNKNOWN;
}

/** The type of an operation's result. */
function opType(
  n: DucNode,
  at: (i: number) => DucType,
  depth: number,
  ambiguities: Ambiguity[],
): DucType {
  const label = n.label ?? "";
  const arity = n.inputs.length;
  // An operation reference to one of Math's atoms (#1362) gives a float64.
  if (operationReference(label) !== undefined) return NUM("float");
  if (arity === 2 && (label === "+" || label === "+=")) {
    const [a, b] = [at(0), at(1)];
    if (isString(a) || isString(b)) return STRING;
    return arith(a, b, "+");
  }
  if (arity === 2 && ["-", "*", "/", "%", "**", "-=", "*=", "/=", "%="].includes(label))
    return arith(at(0), at(1), label.replace("=", ""));
  if (arity === 2 && BINARY_BOOLEAN.has(label)) return BOOLEAN;
  // `>>>` has no BigInt form (it throws on one): its result is always a Number.
  if (arity === 2 && label === ">>>") return NUM("integer");
  if (arity === 2 && BINARY_INTEGER.has(label)) return bitwise(at(0), at(1));
  if (arity === 2 && (label === "&&" || label === "||" || label === "??"))
    return union([at(0), at(1)]);
  if (arity === 1 && label === "!") return BOOLEAN;
  if (arity === 1 && label === "~") return numericResult(at(0), NUM("integer"));
  // Unary `+` is ToNumber, which throws on a BigInt: its result is always a Number.
  if (arity === 1 && label === "+") return isNum(at(0)) ? at(0) : NUM("number");
  if (arity === 1 && (label === "-" || ["++", "--", "post++", "post--"].includes(label))) {
    const t = at(0);
    return numericResult(t, isNum(t) ? t : NUM("number"));
  }
  if (label === "TypeOfExpression") return STRING;
  if (label === "VoidExpression") return UNDEFINED;
  if (label.startsWith("template:")) return STRING;
  if (label === "ArrayLiteral") {
    // A spread contributes its elements; an array with no element has no element type.
    const items = n.inputs
      .map((_, i) => at(i))
      .map((t) => (t.k === "named" && t.name === "spread" ? (t.args[0] ?? UNKNOWN) : t));
    return { k: "array", of: items.length === 0 ? undefined : union(items) };
  }
  if (label === "...") return { k: "named", name: "spread", args: [elementOf(at(0))] };
  if (label.startsWith("object:")) {
    // A key and its value; a spread (null) takes the fields of an object; a computed key (1) is a
    // key value and then its value, whose name is not known.
    const keys = JSON.parse(label.slice("object:".length)) as unknown[];
    // Written as own properties: a key `__proto__` is a field, not the prototype (#1667).
    const fields: Record<string, DucType> = Object.create(null);
    let i = 0;
    for (const key of keys) {
      if (typeof key === "string") fields[key] = at(i++);
      else if (key === null) {
        const spread = at(i++);
        if (spread.k !== "object") return UNKNOWN;
        Object.assign(fields, spread.fields);
      } else return UNKNOWN;
    }
    return { k: "object", fields };
  }
  if (label === "this") return UNKNOWN;
  if (label === "closure" || label === "function") {
    const graph = n.closure;
    if (graph === undefined) return UNKNOWN;
    const captures = n.inputs.map((_, i) => at(i));
    // A closure with no parameters of its own has one result whatever calls it: infer it here.
    const own = graph.nodes.filter((p) => p.kind === "param-source").length - captures.length;
    const result =
      own === 0 && depth < 4
        ? (inferClosure(graph, captures, ambiguities, depth + 1)[0] ?? UNDEFINED)
        : UNKNOWN;
    return { k: "fn", params: [], result, closure: { graph, captures } };
  }
  // A member read: `.length`, a field, a method (a function the call below types), a namespace member.
  if (arity === 1 && label.startsWith(".") && !label.endsWith("="))
    return memberType(at(0), label.slice(1));
  if (arity === 1 && label.startsWith("?.") && !label.endsWith("="))
    return union([memberType(at(0), label.slice(2)), UNDEFINED]);
  if (arity === 2 && label.startsWith(".") && label.endsWith("=")) return at(0);
  if (label === "[]=") return at(0);
  if (label === "ElementAccess" || label === "ElementAccess?.") {
    const base = at(0);
    // `xs[Symbol.iterator]`, as array destructuring reads it: an iterator whose steps are what
    // `xs[i]` is, so `const [a] = xs` agrees with `xs[0]` (the steward, #1667 12-23 12:45, item 3).
    if (isSymbolIterator(at(1)))
      return { k: "named", name: ITERATOR_METHOD, args: [indexRead(base)] };
    if (base.k === "array" || base.k === "string" || base.k === "tuple") return elementOf(base);
    if (base.k === "object") return union(Object.values(base.fields));
    return UNKNOWN;
  }
  if (label === "CallExpression" || label === "CallExpression?." || label === "NewExpression") {
    const callee = at(0);
    const args = n.inputs.slice(1).map((_, i) => at(i + 1));
    return callType(callee, args, label === "NewExpression", depth, ambiguities);
  }
  return UNKNOWN;
}

/** The platform's binary data types and their members that are sizes, as integers. */
const SIZED: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(
    (
      "Int8Array Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array " +
      "Float32Array Float64Array BigInt64Array BigUint64Array"
    )
      .split(" ")
      .map((t) => [t, ["length", "byteLength", "byteOffset", "BYTES_PER_ELEMENT"]]),
  ),
  ArrayBuffer: ["byteLength"],
  SharedArrayBuffer: ["byteLength"],
  DataView: ["byteLength", "byteOffset"],
};

/** A member of a value: what is known of strings, arrays, objects and the platform namespaces. */
function memberType(base: DucType, name: string): DucType {
  if (name === "length" && (base.k === "string" || base.k === "array" || base.k === "tuple"))
    return NUM("integer");
  // A typed array's, an ArrayBuffer's and a DataView's sizes are integers: their getters return a
  // number of elements or bytes, 0 once the buffer is detached (format version 8, #2348). Only the
  // value read is typed: the read itself stays in the heap's order, since a resizable buffer's
  // length changes.
  if (base.k === "named" && SIZED[base.name]?.includes(name)) return NUM("integer");
  // (A step's `done` stays a value the inference only names, as in graph format 7: typed boolean,
  // byMeaning would choose `!done`'s operation anew.)
  if (base.k === "named" && base.name === ITERATOR_STEP && name === "value")
    return { k: "named", name: ELEMENT, args: [base.args[0] ?? UNKNOWN] };
  // Its own fields only: a member named as an `Object.prototype` member (`toString`) is not one (#1667).
  if (base.k === "object")
    return (Object.hasOwn(base.fields, name) ? base.fields[name] : undefined) ?? UNDEFINED;
  if (base.k === "union") return union(base.of.map((t) => memberType(t, name)));
  // A method: a function whose result the call works out from its receiver and name.
  return { k: "named", name: `method:${name}`, args: [base] };
}

function callType(
  callee: DucType,
  args: readonly DucType[],
  isNew: boolean,
  depth: number,
  ambiguities: Ambiguity[],
): DucType {
  if (callee.k === "fn") {
    if (callee.closure !== undefined && depth < 4) {
      // A rest parameter takes the arguments from its place on, as an array.
      const given = [...callee.closure.captures, ...args];
      const rest = callee.closure.graph.nodes.find(
        (p) => p.kind === "param-source" && isRestParam(p.label),
      );
      const at = rest !== undefined ? paramIndex(rest.label) : given.length;
      const packed =
        rest !== undefined
          ? [
              ...given.slice(0, at),
              { k: "array", of: given.length > at ? union(given.slice(at)) : undefined } as DucType,
            ]
          : given;
      const results = inferClosure(callee.closure.graph, packed, ambiguities, depth + 1);
      return results[0] ?? UNDEFINED;
    }
    return callee.result;
  }
  // The iterator protocol over what `xs[i]` reads (see ITERATOR_METHOD): `xs[Symbol.iterator]()`
  // gives the iterator, and its `next`, called directly or by `.call`, gives a step.
  if (callee.k === "named" && callee.name === ITERATOR_METHOD)
    return { k: "named", name: ITERATOR, args: callee.args };
  const next = callee.k === "named" && callee.name === "method:call" ? callee.args[0] : callee;
  if (
    next?.k === "named" &&
    next.name === "method:next" &&
    next.args[0]?.k === "named" &&
    next.args[0].name === ITERATOR
  )
    return { k: "named", name: ITERATOR_STEP, args: next.args[0].args };
  if (callee.k === "named" && callee.name.startsWith("@")) {
    // A platform constructor or function called directly.
    const sym = callee.name.slice(1);
    if (sym === "String") return STRING;
    if (sym === "Number" || sym === "parseFloat") return NUM("float");
    if (sym === "parseInt") return NUM("integer");
    if (sym === "Boolean" || sym === "isNaN" || sym === "isFinite") return BOOLEAN;
    // (A constructor called as a function, `Error("x")`, by its name's shape: capitalized words.
    // Not a C function's or macro's name, `UNIT`, `EVP_DigestInit`, `UNIT__yk`: a call of one
    // returns what its contract says, which is not known here.)
    if (isNew || /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/.test(sym))
      return { k: "named", name: sym, args: [] };
    return UNKNOWN;
  }
  if (callee.k === "named" && callee.name.startsWith("method:")) {
    const name = callee.name.slice("method:".length);
    const recv = callee.args[0] ?? UNKNOWN;
    if (recv.k === "named" && recv.name === "@Math") {
      if (MATH_INTEGER.has(name)) return NUM("integer");
      if (
        (name === "max" || name === "min" || name === "abs") &&
        args.length > 0 &&
        args.every(isNum)
      )
        return union(args);
      return NUM("float");
    }
    if (recv.k === "named" && recv.name === "@JSON") return name === "stringify" ? STRING : UNKNOWN;
    if (recv.k === "named" && recv.name === "@Number")
      return BOOLEAN_METHODS.has(name) ? BOOLEAN : NUM("float");
    if (recv.k === "named" && recv.name === "@Array" && name === "isArray") return BOOLEAN;
    if (
      recv.k === "named" &&
      recv.name === "@Object" &&
      (name === "keys" || name === "getOwnPropertyNames")
    )
      return { k: "array", of: STRING };
    if (BOOLEAN_METHODS.has(name)) return BOOLEAN;
    if (INTEGER_METHODS.has(name)) return NUM("integer");
    if (recv.k === "string") {
      if (name === "split") return { k: "array", of: STRING };
      if (STRING_METHODS.has(name)) return STRING;
    }
    if (recv.k === "array") {
      if (name === "join") return STRING;
      if (
        name === "slice" ||
        name === "concat" ||
        name === "filter" ||
        name === "reverse" ||
        name === "sort"
      )
        return recv;
      if (name === "pop" || name === "shift" || name === "find" || name === "at")
        return union([recv.of ?? UNKNOWN, UNDEFINED]);
    }
    if (isNum(recv) && (name === "toFixed" || name === "toString" || name === "toPrecision"))
      return STRING;
    return UNKNOWN;
  }
  return UNKNOWN;
}
