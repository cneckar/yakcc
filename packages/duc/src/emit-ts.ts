import { codeLines } from "./code-lines.js";
import { isHeapLabel } from "./heap-labels.js";
import { declaredTypeScript } from "./infer-types.js";
// SPDX-License-Identifier: Apache-2.0
/**
 * Lowering to TypeScript (#1275, decision 5A): a graph is emitted as a TypeScript function whose
 * lifted graph has the same identity. The graph is the authority; this is its TypeScript form.
 *
 * The code is generated, not written for people: one statement per node, in single-assignment
 * style. Values are named by their ids (`$v3`). An `if` is a block whose joins are variables
 * assigned on each side; a loop is a `while`, `for...of` or `for...in` block whose carried values
 * are variables. Member reads that are called, spreads and array holes are written inline, so a
 * method call keeps its receiver.
 *
 * The graph does not hold types, so the code is untyped. A graph the line form cannot express, or
 * that holds an opaque node (a closure, a class, a construct summarized by its text), or the return
 * state of returns on some paths, has no TypeScript form here: `emitTypeScript` throws EmitError.
 */
import {
  COMPLETES,
  DECLARES,
  RETURNED_NAME,
  RETURN_VALUE_NAME,
  completionOf,
  declaredNamesOf,
} from "./lift.js";
import { bodyPathOf, isPrefix, joinOwners, printLineForm, sidePath } from "./line-form.js";
import { MinHeap } from "./min-heap.js";
import { operationReference } from "./operations.js";
import { ecmaScriptView } from "./ops.js";
import { firstReadOrder, loweringView } from "./ordering.js";
import {
  PRIMITIVE_COMMENT,
  isDefaultedParam,
  isPrimitiveParam,
  isRestParam,
  paramIndex,
} from "./params.js";
import { RUNTIME_MODULE } from "./runtime.js";
import type { DucBranch, DucGraph, DucLoop, DucNode, NodeId, ValueId } from "./types.js";

/**
 * A class field's initializer that is one expression: its body `return E;`, or `const $v = E;` then
 * `return $v;`, E on one line making no function or class. Undefined for any other body.
 */
function fieldValue(body: readonly string[]): string | undefined {
  const lines = body.map((l) => l.trim());
  let value: string | undefined;
  if (lines.length === 1) value = /^return (.+);$/.exec(lines[0] as string)?.[1];
  else if (lines.length === 2) {
    const c = /^const ([\w$]+) = (.+);$/.exec(lines[0] as string);
    if (c !== null && lines[1] === `return ${c[1]};`) value = c[2];
  }
  if (value === undefined || /\bfunction\b|=>|\bclass\b/.test(value)) return undefined;
  return value;
}

/** A function's lines, a block's own lines nested (indented when written out). */
type Lines = (string | { readonly indented: Lines })[];

/** The lines written out, each nested block's two spaces more indented. */
function flatten(lines: Lines): string[] {
  const out: string[] = [];
  const pads = [""];
  // (A stack of its own: blocks nest as deep as a state machine's ifs.)
  const stack: { lines: Lines; at: number; depth: number }[] = [{ lines, at: 0, depth: 0 }];
  while (stack.length > 0) {
    const top = stack[stack.length - 1] as { lines: Lines; at: number; depth: number };
    if (top.at >= top.lines.length) {
      stack.pop();
      continue;
    }
    const line = top.lines[top.at++] as Lines[number];
    if (typeof line === "string") {
      pads[top.depth] ??= "  ".repeat(top.depth);
      out.push(`${pads[top.depth]}${line}`);
    } else stack.push({ lines: line.indented, at: 0, depth: top.depth + 1 });
  }
  return out;
}

export class EmitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmitError";
  }
}

const BINARY = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "<",
  ">",
  "<=",
  ">=",
  "==",
  "!=",
  "===",
  "!==",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  ">>>",
  "&&",
  "||",
  "??",
  "in",
  "instanceof",
]);
const COMPOUND = new Set([
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "&=",
  "|=",
  "^=",
  "<<=",
  ">>=",
  ">>>=",
  "&&=",
  "||=",
  "??=",
]);
const PREFIX = new Set(["!", "-", "+", "~"]);
const CALLS = new Set(["CallExpression", "CallExpression?.", "NewExpression"]);

/** A value as a template's literal text: the characters a template would read otherwise escaped. */
function templateText(value: string): string {
  return visibleText(
    value.replace(/\\|`|\$\{|\r/g, (m) => (m === "\r" ? "\\r" : m === "${" ? "\\${" : `\\${m}`)),
  );
}

/**
 * A character a reader cannot see written as its escape: a control or format character, a space
 * other than U+0020, a private-use or unassigned code point, a lone surrogate (#2348, item 1 of the
 * 17:29 read). A character one can see stays as it is. Only how the string is written changes, not
 * its value, so the text lifts to the same graph.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|(?! )\p{Zs}|\p{Cs}/gu;
export function visibleText(text: string): string {
  return text.replace(INVISIBLE, (c) => {
    if (c === "\n" || c === "\t") return c;
    const at = c.codePointAt(0) as number;
    const hex = at.toString(16).toUpperCase();
    return at > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
  });
}

/** A JSON string literal, with what a reader cannot see escaped. */
const stringLiteral = (value: string): string => visibleText(JSON.stringify(value));

/** An object literal's key: an identifier bare, anything else as its string (#2348, item 8). */
const keyText = (key: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(key) ? key : stringLiteral(key);

const isMemberRead = (label: string): boolean =>
  (label !== "..." && (label.startsWith(".") || label.startsWith("?.")) && !label.endsWith("=")) ||
  label.startsWith("super.") ||
  label === "super[]" ||
  label === "ElementAccess" ||
  label === "ElementAccess?.";

/** The contract's interface types, as the contract writes them (T1, #1277). */
export interface EmitSignature {
  readonly inputs: readonly string[];
  readonly output?: string;
  /** Which parameters the contract has optional (`x?: T`, #1667), by position. */
  readonly optional?: readonly boolean[];
  /** The parameters' names, as the contract gives them (#2348). */
  readonly names?: readonly (string | undefined)[];
  /**
   * The source's names for values of the function and of the functions inside it (#2348, ruling 3
   * of 12-23), keyed by the emitter's own names (`$n0_v2`), as the contract's `names` are.
   */
  readonly values?: Readonly<Record<string, string>>;
  /**
   * The overloads the contract declares, in order (DEC-SHAVE-DECLARED-TYPES-001), written above the
   * implementation as declarations (#2348): `inputs` and `output` are then the implementation's.
   */
  readonly overloads?: readonly EmitOverload[];
  /**
   * The type parameters the root's declarations record declares (`<N, K>`), written on the
   * function (DEC-CONTRACT-DECLARATIONS-001).
   */
  readonly typeParameters?: string;
  /**
   * The type names the file declares from the root's declarations record: written as themselves,
   * not `unknown` (DEC-CONTRACT-DECLARATIONS-001).
   */
  readonly declared?: readonly string[];
}

/** The type names a signature keeps: those its declarations record declares, and its type parameters. */
export function keptTypeNames(signature: EmitSignature | undefined): ReadonlySet<string> {
  const params = (signature?.typeParameters ?? "")
    .replace(/^<|>$/g, "")
    .split(",")
    .map((t) => t.trim().match(/^[A-Za-z_$][\w$]*/)?.[0])
    .filter((t): t is string => t !== undefined);
  return new Set([...(signature?.declared ?? []), ...params]);
}

/** One declared overload: its parameters' types, which are optional or rest, and its return. */
export interface EmitOverload {
  readonly inputs: readonly string[];
  readonly optional?: readonly boolean[];
  readonly rest?: readonly boolean[];
  readonly output: string;
  /** Its own parameter names, where a declarations record gives them (`patches`). */
  readonly names?: readonly (string | undefined)[];
}

/**
 * The overload declarations written above a function (#2348): one line for each, the parameters
 * named as the overload names them where it does (a declarations record), else as the
 * implementation names them. Type-only, so the text lifts as the implementation alone.
 */
function overloadLines(
  head: string,
  name: string,
  params: readonly string[],
  overloads: readonly EmitOverload[] | undefined,
  kept: ReadonlySet<string> = new Set(),
  typeParameters = "",
): string[] {
  if (overloads === undefined) return [];
  // A parameter's name: what its declaration starts with, less `...`, a default and a type.
  const names = params.map((p) => p.replace(/^\.\.\./, "").match(/^[A-Za-z_$][\w$]*/)?.[0]);
  if (names.some((n) => n === undefined)) return [];
  return overloads.map((o) => {
    const ps = o.inputs.map((t, i) => {
      const own = o.names?.[i];
      const n = own !== undefined && /^[A-Za-z_$][\w$]*$/.test(own) ? own : (names[i] ?? `arg${i}`);
      if (o.rest?.[i] === true) return `...${n}: ${declaredTypeScript(t, false, kept)}`;
      return `${n}${o.optional?.[i] === true ? "?" : ""}: ${declaredTypeScript(t, false, kept)}`;
    });
    return `${head}${name}${typeParameters}(${ps.join(", ")}): ${declaredTypeScript(o.output, false, kept)};`;
  });
}

/**
 * Emits a graph as a TypeScript function, `f` unless `options.name` names it. With a signature, the
 * parameters and the result are
 * annotated from the contract; the types inside are TypeScript's to infer. Throws EmitError for a
 * graph it cannot express.
 */
export function emitTypeScript(
  input: DucGraph,
  signature?: EmitSignature,
  options: {
    readonly name?: string;
    /**
     * Free names read through an expression instead (#1832): a module's own binding that a function
     * defined outside the module reads, each read written as the expression, where it is read.
     */
    readonly reads?: Readonly<Record<string, string>>;
    /**
     * A try statement's call written as a `try` statement (#2124), not as its closures and the
     * runtime's primitive. The text then lifts to another graph: the default keeps the round trip.
     */
    readonly tryStatements?: boolean;
    /**
     * A module's `require("<specifier>")` calls written as what this gives for the specifier (#2124),
     * told whether the call is a statement of the module's own top level (run once, in order, as
     * the module runs). It throws where the call cannot be written so; `require` read any other way
     * is refused.
     */
    readonly requires?: (specifier: string, topLevel: boolean) => RequireWritten;
    /**
     * A probe's emit (#2022 rule 7): each function the graph makes is given a non-enumerable
     * `__yakccNode` property, `<tag>:<node path>`, naming where it was made.
     */
    readonly tag?: string;
  } = {},
): string {
  // TypeScript is ECMAScript: every operation is written as the operator it is a case of (#1310).
  const g = ecmaScriptView(input);
  // The structure must be expressible: the line form's checks hold here too, closures included.
  try {
    printLineForm(g);
  } catch (e) {
    throw new EmitError(e instanceof Error ? e.message : String(e));
  }
  const imports = new Map<string, Set<string>>();
  if (options.tag !== undefined) probeTags.set(imports, options.tag);
  // A module statement's graph is a module: its statements, then the names it declares (#1290).
  const asModule =
    (declaredNamesOf(g) !== undefined || completionOf(g) !== undefined) &&
    !g.nodes.some((n) => n.kind === "param-source");
  // A recursive arrow a module statement declares by its own name (zod's `const getDiscriminator =
  // (type) => .. getDiscriminator(..)`, #1825) is made in the statements' block under that name, which
  // the module's binding, declared after the block, does not then hide.
  const selfDeclared = asModule ? selfNamedArrows(g) : new Set<string>();
  takenNames.set(
    imports,
    new Set([
      ...freeNamesOf(g),
      ...(declaredNamesOf(g) ?? []).filter((n) => !selfDeclared.has(n)),
      ...(completionOf(g) ?? []),
      options.name ?? "f",
      "Fn_",
      "Self_",
      RETURNED_NAME,
      RETURN_VALUE_NAME,
    ]),
  );
  if (options.reads !== undefined) {
    // Read where it is read, never written: a write would be the module's binding, not a name here.
    const written = writtenFreeNames(g).find((n) => Object.hasOwn(options.reads ?? {}, n));
    if (written !== undefined)
      throw new EmitError(
        `it assigns ${written}, a binding of a module it is not defined in, which it can only read`,
      );
    freeReads.set(imports, options.reads);
  }
  if (options.tryStatements === true) tryStatements.add(imports);
  if (options.requires !== undefined) requireCalls.set(imports, options.requires);
  if (signature?.names !== undefined) paramNames.set(imports, signature.names);
  if (signature?.values !== undefined) {
    valueNames.set(imports, sourceValueNames(g, signature, takenNames.get(imports) ?? new Set()));
    const repeated = repeatedValueNames.get(signature);
    if (repeated !== undefined && repeated.size > 0) repeatedNames.set(imports, repeated);
  }
  const { params, body } = emitFunction(g, "", [], imports, asModule);
  const importLines = [...imports.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(
      ([module, symbols]) =>
        `import { ${[...symbols].sort().join(", ")} } from ${JSON.stringify(module)};`,
    );
  const kept = keptTypeNames(signature);
  const typed =
    signature === undefined
      ? params
      : params.map((p, i) => {
          const t = signature.inputs[i];
          if (t === undefined) return p;
          // The contract's type replaces the primitive mark's, before a default.
          const at = p.indexOf(DEFAULT_MARK);
          const defaulted = at >= 0;
          const head = (defaulted ? p.slice(0, at) : p).replace(PRIMITIVE_ANNOTATION, "");
          // Optional as the contract has it, where no default already makes it so (#1667).
          const q = !defaulted && !head.startsWith("...") && signature.optional?.[i] === true;
          return `${head}${q ? "?" : ""}: ${declaredTypeScript(t, defaulted, kept)}${defaulted ? p.slice(at) : ""}`;
        });
  const result =
    signature?.output !== undefined ? `: ${declaredTypeScript(signature.output, false, kept)}` : "";
  const typeParameters = signature?.typeParameters ?? "";
  if (asModule) return [...importLines, ...body, ""].join("\n");
  const head = `export ${modeHead(g.mode)}`;
  const name = options.name ?? "f";
  return [
    ...importLines,
    ...overloadLines(head, name, params, signature?.overloads, kept, typeParameters),
    `${head}${name}${typeParameters}(${typed.join(", ")})${result} {`,
    ...body.map((l) => `  ${l}`),
    "}",
    "",
  ].join("\n");
}

/**
 * A parameter declared a primitive (`0:prim`, #1370) is declared one again, so it lifts back the
 * same. The mark is a comment (a Flow comment type), so the lowering stays JavaScript that runs.
 */
const PRIMITIVE_ANNOTATION = ` ${PRIMITIVE_COMMENT}`;
/** Where a parameter's default starts: a name holds no space. */
const DEFAULT_MARK = " = ";

/**
 * Where each entry of an object literal's label takes its inputs: a computed key's input, then the
 * value's. A method or accessor (`{method|get|set: key}`) is a member written in place.
 */
function objectSlots(
  entries: readonly unknown[],
): { value: number; key?: number; name?: string; spread?: true; member?: string }[] {
  let at = 0;
  return entries.map((entry) => {
    if (entry === null) return { value: at++, spread: true as const };
    if (entry === 1) {
      const key = at++;
      return { key, value: at++ };
    }
    if (typeof entry === "string") return { value: at++, name: entry };
    const [kind, k] = Object.entries(entry as Record<string, unknown>)[0] ?? [];
    const member = kind === "method" || kind === "get" || kind === "set" ? kind : undefined;
    if (k === 1) {
      const key = at++;
      return { key, value: at++, ...(member !== undefined ? { member } : {}) };
    }
    return { value: at++, name: String(k), ...(member !== undefined ? { member } : {}) };
  });
}

/** The words before a function's name: `function`, `async function`, `function*`. */
function modeHead(mode: DucGraph["mode"]): string {
  if (mode === undefined) return "function ";
  return `${mode.startsWith("async") ? "async " : ""}function${mode.endsWith("generator") ? "*" : ""} `;
}

/**
 * The names a module's statements declare that are each a recursive arrow's own (#1825): the arrow is
 * made under its name in the statements' block, so the module binding is declared after the block.
 * Not a name the statements also read free (read above its declaration, it is the module binding).
 */
function selfNamedArrows(g: DucGraph): Set<string> {
  const declared = new Set(declaredNamesOf(g) ?? []);
  const readFree = new Set(
    g.nodes.flatMap((n) =>
      n.kind === "diamond-source" && n.diamond?.reason === "free-identifier"
        ? [n.diamond.symbol]
        : [],
    ),
  );
  return new Set(
    g.nodes.flatMap((n) =>
      (n.label === "closure" || n.label === "async closure") &&
      n.name !== undefined &&
      declared.has(n.name) &&
      !readFree.has(n.name) &&
      n.closure?.nodes.some((c) => c.label === "function-self") === true
        ? [n.name]
        : [],
    ),
  );
}

/**
 * The names one emission may not give a closure, by the emission's imports (one map per emission):
 * every free name its graphs read, and the names the emitter writes itself. A closure gets the name
 * the lifter inferred for it (the binding an anonymous function is assigned to, a declaration's own)
 * only when it is none of these, so the name shadows nothing it reads.
 */
const takenNames = new WeakMap<Map<string, Set<string>>, Set<string>>();
/** The source's names an emission writes for values, by the emitter's own names (#2348). */
const valueNames = new WeakMap<Map<string, Set<string>>, ReadonlyMap<string, string>>();
/** The names one function gives more than one value, by the emission's imports (#2348). */
const repeatedNames = new WeakMap<Map<string, Set<string>>, ReadonlyMap<string, string>>();

/** An emitter's name for a value (`$n3_n7_v2`): the prefix of the function it is in, and the value. */
const VALUE_NAME = /^\$((?:n\d+_)*)v\d+$/;

/**
 * The source's names (#2348) a function's values are written by, by the emitter's names: each a
 * plain identifier, not reserved, no name the function reads free or the file declares, no
 * function's own name, and no other value's in a function inside or around the one it is in (a
 * function sees the names of the functions around it). Where two values would share a name so,
 * neither has it. The function's own parameters are named by the contract's `names` (below).
 */
function sourceValueNames(
  g: DucGraph,
  signature: EmitSignature,
  taken: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const own = new Set<string>();
  const ownValue = new Map<string, string>();
  // A closure's captures are its first parameters, written by the enclosing function's names
  // (emitFunction's `bound`): the same variable as the value captured, never a name of its own, so
  // a contract's name for one neither names it nor stands for a binding that hides another (#2348).
  const captures = new Set<string>();
  // Each capture's and each loop invariant's value around it, by key: what it is written as.
  const outerOf = new Map<string, string>();
  // Each loop carry's, and its value after the loop's, start, by key.
  const startOf = new Map<string, string>();
  // The closures by prefix, each with the keys of its captures.
  const capturesAt = new Map<string, string[]>();
  const visit = (graph: DucGraph, prefix: string): void => {
    for (const n of graph.nodes) {
      // A function (not an arrow) that does not read itself can name itself, `function path(..)`,
      // where a value holds its name: its name does not keep the name from a value.
      const selfNaming =
        n.closure !== undefined &&
        n.label !== "closure" &&
        n.label !== "async closure" &&
        !n.closure.nodes.some((x) => x.label === "function-self");
      if (n.name !== undefined && !selfNaming) own.add(n.name);
      // Its own value is the binding it is named by, never a value beside it.
      if (n.name !== undefined && selfNaming) ownValue.set(`$${prefix}${n.outputs[0]}`, n.name);
      // A write of a member (`keyList.length = n`, `o[k] = v`) is the object again.
      if (n.kind === "op" && (n.label === "[]=" || /^\.[A-Za-z_$][\w$]*=$/.test(n.label ?? "")))
        startOf.set(`$${prefix}${n.outputs[0]}`, `$${prefix}${n.inputs[0]}`);
      if (n.loop !== undefined) {
        const offset = n.loop.carry.length + (n.loop.iterate !== undefined ? 1 : 0);
        n.loop.invariant.forEach((v, j) =>
          outerOf.set(`$${prefix}${v}`, `$${prefix}${n.inputs[offset + j]}`),
        );
        // A carry, and the loop's value of it after, start as the value passed in.
        n.loop.carry.forEach((c, i) => {
          startOf.set(`$${prefix}${c}`, `$${prefix}${n.inputs[i]}`);
          const after = n.outputs[i];
          if (after !== undefined) startOf.set(`$${prefix}${after}`, `$${prefix}${n.inputs[i]}`);
        });
      }
      if (n.closure === undefined) continue;
      const inner = `${prefix}${n.id}_`;
      const at: string[] = [];
      for (const c of n.closure.nodes)
        if (c.kind === "param-source" && paramIndex(c.label) < n.inputs.length) {
          const key = `$${inner}${c.outputs[0]}`;
          captures.add(key);
          at.push(key);
          outerOf.set(key, `$${prefix}${n.inputs[paramIndex(c.label)]}`);
        }
      capturesAt.set(inner, at);
      visit(n.closure, inner);
    }
  };
  visit(g, "");
  const origin = (key: string): string => {
    const outer = outerOf.get(key);
    return outer === undefined ? key : origin(outer);
  };
  // The parameters' names hold the whole function. One the signature names is written by that name
  // (emitFunction's `contractNames`); one it does not (a module's statement whose declaration has no
  // signature of its own, #2348) by the contract's name for its value, where no name the function
  // reads is that name.
  const free = freeNamesOf(g);
  const params = new Set(
    g.nodes
      .filter(
        (n) =>
          n.kind === "param-source" &&
          (signature.names?.[paramIndex(n.label)] !== undefined ||
            free.has(signature.values?.[`$${n.outputs[0]}`] ?? "")),
      )
      .map((n) => n.outputs[0]),
  );
  const byName = new Map<string, { key: string; prefix: string; value: string }[]>();
  const paramValue = new Map(
    g.nodes
      .filter((n) => n.kind === "param-source")
      .map((n) => [paramIndex(n.label), n.outputs[0]]),
  );
  for (const [i, name] of (signature.names ?? []).entries())
    if (name !== undefined)
      byName.set(name, [{ key: "", prefix: "", value: `$${paramValue.get(i) ?? ""}` }]);
  // A loop's carry in a function that starts as a value around it of the same name (`keyList[i] =
  // …` in a loop of a closure that captures `keyList`, which the loop carries) is that variable, not
  // one of its own beside it: named, it would stand at two depths and keep the name from both.
  const outerOfSameName = (key: string, name: string): boolean => {
    const at = VALUE_NAME.exec(key)?.[1];
    for (let k = startOf.get(key); k !== undefined; ) {
      const via = startOf.get(k) ?? outerOf.get(k);
      if (VALUE_NAME.exec(k)?.[1] !== at && signature.values?.[k] === name) return true;
      k = via;
    }
    return false;
  };
  for (const [key, name] of Object.entries(signature.values ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const m = VALUE_NAME.exec(key);
    if (
      m === null ||
      (m[1] === "" && params.has(key.slice(1) as ValueId)) ||
      captures.has(key) ||
      ownValue.get(key) === name ||
      !PLAIN_NAME.test(name) ||
      RESERVED.has(name) ||
      /_c\d+$/.test(name) ||
      taken.has(name) ||
      own.has(name) ||
      outerOfSameName(key, name)
    )
      continue;
    byName.set(name, [...(byName.get(name) ?? []), { key, prefix: m[1] as string, value: key }]);
  }
  // A name at two depths hides the outer binding from the inner function only where that function,
  // or one inside it, reads the outer value: by a capture, the only way a function reads another's
  // value. Two in one function always meet (#2348).
  const readsWithin = (prefix: string, value: string): boolean => {
    for (const [at, keys] of capturesAt)
      if (at.startsWith(prefix) && keys.some((k) => origin(k) === value)) return true;
    return false;
  };
  const names = new Map<string, string>();
  const repeated = new Map<string, string>();
  for (const [name, at] of byName) {
    // The values one function gives one name (#2348) are one variable where the emitter can write
    // them as one (emitFunction's `variables`): here they stand as one value, the first.
    const first = at.filter((a, i) => at.findIndex((b) => b.prefix === a.prefix) === i);
    const nested = first.some((a, i) =>
      first.some(
        (b, j) =>
          i !== j &&
          b.prefix.startsWith(a.prefix) &&
          (a.prefix === b.prefix || readsWithin(b.prefix, a.value)),
      ),
    );
    if (nested) continue;
    for (const a of at) {
      if (a.key === "") continue;
      if (at.some((b) => b !== a && b.prefix === a.prefix)) repeated.set(a.key, name);
      else names.set(a.key, name);
    }
  }
  repeatedValueNames.set(signature, repeated);
  return names;
}

/**
 * The names one function gives more than one of its values (#2348), by the emitter's names, kept
 * from `sourceValueNames` (by the signature) for emitFunction to write as one variable or not at all.
 */
const repeatedValueNames = new WeakMap<EmitSignature, ReadonlyMap<string, string>>();

/** A name a parameter can be written by: an identifier, and none the emitter writes (`$`). */
const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** An emit's parameter names from its contract, by its imports map (one per emit). */
const paramNames = new WeakMap<Map<string, Set<string>>, readonly (string | undefined)[]>();

/** A probe's tag for the functions an emission makes (`emitTypeScript`'s `tag`), by its imports. */
const probeTags = new WeakMap<Map<string, Set<string>>, string>();
/** The emissions (by their imports) that write a try statement's call as a `try` (#2124). */
const tryStatements = new WeakSet<Map<string, Set<string>>>();

/**
 * A module's `require` call as written (#2124): the expression it is, or, for a module there is
 * not, the specifier its loader would not find.
 */
export type RequireWritten = string | { readonly missing: string };

/** The emissions (by their imports) whose `require` calls are written as their modules (#2124). */
const requireCalls = new WeakMap<
  Map<string, Set<string>>,
  (specifier: string, topLevel: boolean) => RequireWritten
>();

/** A try statement's call's closures: its body's, its handler's and its finalizer's. */
interface TryParts {
  readonly body: DucNode;
  readonly handler?: DucNode;
  readonly finalizer?: DucNode;
}

/**
 * The closures of `__yakccTry(body, handler, finalizer)` (#1276) when the call can be written as
 * the `try` statement it was lifted from (#2124): each an arrow made where it is called, read by
 * nothing else, that does not read itself, with no parameter but the handler's one plain name.
 * Undefined otherwise, and the call is written as a call.
 */
function tryPartsOf(
  node: DucNode,
  producer: ReadonlyMap<ValueId, DucNode>,
  consumers: ReadonlyMap<ValueId, readonly DucNode[]>,
  pinned: ReadonlySet<ValueId>,
  outer: (v: ValueId) => ValueId,
): TryParts | undefined {
  if (node.kind !== "op" || node.label !== "CallExpression") return undefined;
  const callee = producer.get(outer(node.inputs[0] as ValueId));
  if (
    callee?.kind !== "diamond-source" ||
    callee.diamond?.reason !== "platform-primitive" ||
    callee.diamond.symbol !== "__yakccTry"
  )
    return undefined;
  const args = node.inputs.slice(1);
  if (args.length < 2 || args.length > 3) return undefined;
  const closureOf = (v: ValueId, params: number): DucNode | undefined => {
    const p = producer.get(v);
    if (
      p?.closure === undefined ||
      p.label !== "closure" ||
      p.region !== node.region ||
      p.namedByKey !== undefined ||
      pinned.has(v) ||
      p.closure.nodes.some((n) => n.label === "function-self")
    )
      return undefined;
    const users = consumers.get(v) ?? [];
    if (users.length !== 1 || users[0] !== node) return undefined;
    const own = p.closure.nodes.filter(
      (n) => n.kind === "param-source" && paramIndex(n.label) >= p.inputs.length,
    );
    if (
      own.length > params ||
      own.some(
        (n) => isRestParam(n.label) || isDefaultedParam(n.label) || isPrimitiveParam(n.label),
      )
    )
      return undefined;
    return p;
  };
  const body = closureOf(args[0] as ValueId, 0);
  const h = producer.get(outer(args[1] as ValueId));
  const noHandler = h?.kind === "literal-source" && h.label === "undefined";
  const handler = noHandler ? undefined : closureOf(args[1] as ValueId, 1);
  const finalizer = args[2] === undefined ? undefined : closureOf(args[2], 0);
  if (body === undefined || (!noHandler && handler === undefined)) return undefined;
  if (args[2] !== undefined && finalizer === undefined) return undefined;
  if (handler === undefined && finalizer === undefined) return undefined;
  return {
    body,
    ...(handler !== undefined ? { handler } : {}),
    ...(finalizer !== undefined ? { finalizer } : {}),
  };
}

/** The free names an emission reads through an expression (emitTypeScript's `reads`), by its imports. */
const freeReads = new WeakMap<Map<string, Set<string>>, Readonly<Record<string, string>>>();

/** A closure's own name, as the lifter inferred it, when the emitter may write it (test262). */
function closureName(node: DucNode, taken: Set<string> | undefined): string | undefined {
  if (taken === undefined) return undefined;
  const own = node.name;
  if (own === undefined || !bindable(own) || taken.has(own)) return undefined;
  taken.add(own);
  return own;
}

/** Whether a closure has no name (#1825): `name` is "", as `f(() => ..)` makes it. */
function anonymousClosure(node: DucNode): boolean {
  return node.name === undefined;
}

/**
 * Whether a name can be a binding the emitter writes: an identifier, not reserved, and not one of
 * the emitter's own names for values (`$v3`, `$n2_v3`, `$v3_c0`, `$v3$`).
 */
function bindable(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name) && !RESERVED.has(name) && !/^\$(?:n\d+_)*v\d/.test(name);
}

/**
 * A function or class with a name no binding can give it (`"q r"`, `1`, `#p`, `default`, or one
 * already taken): `({ "q r": <it> })["q r"]`, which ECMAScript names by the key, and the lifter
 * reads as the function or class alone (#1825).
 */
function namedByKey(name: string): { open: string; close: string } {
  // `__proto__: v` sets the prototype and names nothing.
  if (name === "__proto__")
    throw new EmitError('a function named "__proto__" here cannot be written with its name');
  const key = JSON.stringify(name);
  // The entry's key bare where it is an identifier (#2348, item 8); the read keeps the string.
  return { open: `({ ${keyText(name)}: `, close: `})[${key}]` };
}

/** Names no binding the emitter writes takes (see source-names.ts: `get`, `set` and `of` may). */
const RESERVED = new Set(
  (
    "break case catch class const continue debugger default delete do else enum export extends " +
    "false finally for function if import in instanceof new null return super switch this throw " +
    "true try typeof var void while with yield let static implements interface package private " +
    "protected public await arguments eval undefined NaN Infinity async"
  ).split(" "),
);

/** Every free name a graph and its closures assign (`binding=`). */
export function writtenFreeNames(g: DucGraph, out: string[] = []): string[] {
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  // A loop's invariant is the value outside it.
  const outer = new Map<ValueId, ValueId>();
  for (const n of g.nodes) {
    if (n.loop === undefined) continue;
    const offset = n.loop.carry.length + (n.loop.iterate !== undefined ? 1 : 0);
    n.loop.invariant.forEach((v, j) => outer.set(v, n.inputs[offset + j] as ValueId));
  }
  const source = (v: ValueId): DucNode | undefined => {
    const o = outer.get(v);
    return o !== undefined ? source(o) : producer.get(v);
  };
  for (const n of g.nodes) {
    if (n.kind === "op" && n.label === "binding=") {
      const s = source(n.inputs[0] as ValueId)?.diamond?.symbol;
      if (s !== undefined) out.push(s);
    }
    if (n.closure !== undefined) writtenFreeNames(n.closure, out);
  }
  return out;
}

/** Every free name a graph and its closures read. */
export function freeNamesOf(g: DucGraph, out = new Set<string>()): Set<string> {
  for (const n of g.nodes) {
    if (n.diamond !== undefined) out.add(n.diamond.symbol);
    if (n.closure !== undefined) freeNamesOf(n.closure, out);
  }
  return out;
}

/**
 * The parameters and body of one function: the atom, or a closure inside it. A closure's captures
 * are its first parameters; `bound` names them as the enclosing function's values. `prefix` keeps
 * a closure's names apart from the names around it.
 */
function emitFunction(
  source: DucGraph,
  prefix: string,
  bound: readonly string[],
  imports: Map<string, Set<string>>,
  asModule = false,
  selfName = "Fn_",
  className = "Self_",
): { params: string[]; body: string[] } {
  // The heap token orders the statements and is not written (#1285).
  const { graph: g, after: heapAfter } = loweringView(source);
  // Reads the types made unordered keep the order the stored graph's token names (#2793).
  const after = new Map<NodeId, readonly ValueId[]>(heapAfter);
  for (const [id, values] of firstReadOrder(source))
    after.set(id, [...new Set([...(after.get(id) ?? []), ...values])]);
  if (g.obs.length > 1 && !asModule) throw new EmitError("more than one observation");

  const branches = g.branches ?? [];
  const producer = new Map<ValueId, DucNode>();
  const consumers = new Map<ValueId, DucNode[]>();
  for (const node of g.nodes) {
    for (const v of node.outputs) producer.set(v, node);
    for (const v of node.inputs) {
      const list = consumers.get(v);
      if (list === undefined) consumers.set(v, [node]);
      else list.push(node);
    }
  }
  // Every value something reads: a node, a result, or a branch's condition.
  const readAnywhere = new Set<ValueId>([
    ...consumers.keys(),
    ...g.obs,
    ...branches.map((b) => b.cond),
  ]);
  const owners = joinOwners(g);
  const loops = g.nodes.filter((n) => n.kind === "loop");
  // The nodes in a region and the regions under it, in the graph's order, and each branch's joins:
  // indexed once. Scanning every node for each branch and loop made a large graph's emission
  // quadratic (zlib's deflate, 26,602 nodes: 34 s), #1652.
  const byRegion = new Map<string | undefined, number[]>();
  g.nodes.forEach((n, i) => {
    const list = byRegion.get(n.region);
    if (list === undefined) byRegion.set(n.region, [i]);
    else list.push(i);
  });
  const withinMemo = new Map<string, readonly DucNode[]>();
  const nodesWithin = (...paths: readonly string[]): readonly DucNode[] => {
    const key = paths.join("\u0000");
    const known = withinMemo.get(key);
    if (known !== undefined) return known;
    const at: number[] = [];
    for (const [region, list] of byRegion)
      if (paths.some((path) => isPrefix(path, region))) for (const n of list) at.push(n);
    at.sort((a, b) => a - b);
    const out = at.map((i) => g.nodes[i] as DucNode);
    withinMemo.set(key, out);
    return out;
  };
  const joinsOf = new Map<string, DucNode[]>();
  for (const n of g.nodes) {
    const owner = owners.get(n.id);
    if (owner === undefined) continue;
    const list = joinsOf.get(owner.id);
    if (list === undefined) joinsOf.set(owner.id, [n]);
    else list.push(n);
  }

  // Invariant sources stand for outer values, and are written as those values.
  const invariantOuter = new Map<ValueId, ValueId>();
  for (const loop of loops) {
    const rec = loop.loop as DucLoop;
    const offset = rec.carry.length + (rec.iterate !== undefined ? 1 : 0);
    rec.invariant.forEach((v, j) => invariantOuter.set(v, loop.inputs[offset + j] as ValueId));
  }

  // The function's own parameters are written by the names its contract gives them (#2348) where
  // each is a plain identifier no other name the function can see is: no free name of the atom, no
  // other parameter. Else, and for a closure's, the emitter's own names. The contract, not the
  // source text, so a mirror (which holds no source text) writes the same names. Names are not
  // identity: the text lifts to the same graph either way.
  const sourceNames = new Map<ValueId, string>();
  const contractNames = prefix === "" ? paramNames.get(imports) : undefined;
  if (contractNames !== undefined) {
    const taken = new Set([...(takenNames.get(imports) ?? []), ...bound, ...freeNamesOf(g)]);
    for (const n of g.nodes) {
      if (n.kind !== "param-source" || paramIndex(n.label) < bound.length) continue;
      const name = contractNames[paramIndex(n.label)];
      if (name === undefined || !PLAIN_NAME.test(name) || RESERVED.has(name) || taken.has(name))
        continue;
      taken.add(name);
      // The binding is the parameter's: a function made in the body is not then named by a const
      // of the same name, which would declare it again.
      takenNames.get(imports)?.add(name);
      sourceNames.set(n.outputs[0] as ValueId, name);
    }
  }

  // A parameter's default (`options = {}`) lifts to the parameter as passed and a select of the
  // default where it is undefined, `undefined === p ? d : p` (#2348). Where nothing else reads the
  // parameter or the test, and the default is a value evaluating it at the parameter cannot change
  // (a literal, `{}`, an array of literals, read by nothing else), the default is written as the
  // parameter's own, and the select as the parameter: the text lifts to the same graph.
  const defaults = new Map<ValueId, { param: ValueId; text: string }>();
  const defaultNodes = new Set<string>();
  for (const n of g.nodes) {
    if (n.kind !== "param-source" || !isDefaultedParam(n.label) || n.region !== undefined) continue;
    const p = n.outputs[0] as ValueId;
    const uses = consumers.get(p) ?? [];
    const eq = uses.find(
      (u) => u.kind === "op" && (u.label === "===" || u.label === "js.strict_eq"),
    );
    const sel = uses.find((u) => u.kind === "sel");
    if (eq === undefined || sel === undefined || uses.some((u) => u !== eq && u !== sel)) continue;
    const undef = eq.inputs.find((v) => v !== p);
    const u = undef === undefined ? undefined : producer.get(undef);
    if (u?.kind !== "literal-source" || u.label !== "undefined" || eq.inputs.length !== 2) continue;
    const [c, d, b] = sel.inputs as [ValueId, ValueId, ValueId];
    const testOut = eq.outputs[0] as ValueId;
    if (c !== testOut || b !== p || sel.label !== undefined || sel.region !== undefined) continue;
    if ((consumers.get(testOut) ?? []).some((x) => x !== sel) || g.obs.includes(testOut)) continue;
    if (branches.some((br) => br.cond === testOut)) continue;
    const dn = producer.get(d);
    if (dn === undefined || dn.region !== undefined) continue;
    const literal = (v: ValueId): string | undefined => {
      const x = producer.get(v);
      if (x?.kind !== "literal-source" || x.label === undefined || x.label === "Uninitialized")
        return undefined;
      return x.label.startsWith('"') ? visibleText(x.label) : x.label;
    };
    let text: string | undefined;
    if (dn.kind === "literal-source") text = literal(d);
    else if (
      dn.kind === "op" &&
      (consumers.get(d) ?? []).every((x) => x === sel) &&
      !g.obs.includes(d) &&
      dn.outputs.length === 1
    ) {
      if (dn.label === "object:[]" && dn.inputs.length === 0) text = "{}";
      else if (dn.label === "ArrayLiteral") {
        const items = dn.inputs.map(literal);
        if (items.every((t) => t !== undefined)) text = `[${items.join(", ")}]`;
      }
      if (text !== undefined) defaultNodes.add(dn.id);
    }
    if (text === undefined) continue;
    defaults.set(sel.outputs[0] as ValueId, { param: p, text });
    defaultNodes.add(eq.id);
    defaultNodes.add(sel.id);
  }
  const defaultOf = new Map([...defaults.values()].map((d) => [d.param, d.text]));

  // The values written as one variable (#2348), filled below once the branches written as
  // expressions are known.
  const variables = new Map<ValueId, string>();
  /** Joins written onto their start's variable, and those that open the variable (`let name`). */
  const joinOnto = new Set<ValueId>();
  const joinOpens = new Set<ValueId>();
  /** Joins made in an arm of another of the variable's, read only by it: they assign it. */
  const joinInto = new Set<ValueId>();
  /** Loops' values after the loop that are their carry's variable. */
  const carriedOut = new Set<ValueId>();
  /**
   * A value of a variable written as its own statement, whose `const X =` is the variable's: `let`
   * where it starts a variable a join is written onto, nothing (`X = …`) where it reassigns a
   * parameter (#2348).
   */
  const declaredAs = new Map<ValueId, "let" | "">();

  const nameOf = (v: ValueId): string => {
    const selected = defaults.get(v);
    if (selected !== undefined) return nameOf(selected.param);
    const outer = invariantOuter.get(v);
    if (outer !== undefined) return nameOf(outer);
    const p = producer.get(v);
    if (p?.kind === "param-source" && paramIndex(p.label) < bound.length)
      return bound[paramIndex(p.label)] as string;
    const own =
      variables.get(v) ?? sourceNames.get(v) ?? valueNames.get(imports)?.get(`$${prefix}${v}`);
    if (own !== undefined) return own;
    if (p?.kind === "diamond-source" && p.diamond !== undefined) {
      if (p.diamond.reason === "unlinked-reference") {
        const module = p.diamond.module;
        if (module === undefined)
          throw new EmitError(`imported binding ${p.diamond.symbol} has no module`);
        imports.set(module, new Set([...(imports.get(module) ?? []), p.diamond.symbol]));
      }
      // A runtime primitive (a try statement's call) is imported from the DUC runtime (#1276).
      if (p.diamond.reason === "platform-primitive" && p.diamond.symbol.startsWith("__yakccTry"))
        imports.set(
          RUNTIME_MODULE,
          new Set([...(imports.get(RUNTIME_MODULE) ?? []), p.diamond.symbol]),
        );
      const reads = freeReads.get(imports);
      if (
        p.diamond.reason === "free-identifier" &&
        reads !== undefined &&
        Object.hasOwn(reads, p.diamond.symbol)
      ) {
        const read = reads[p.diamond.symbol] as string;
        // A name bare (#2348, item 8); any other expression in parentheses.
        return /^[A-Za-z_$][\w$]*$/.test(read) ? read : `(${read})`;
      }
      return p.diamond.symbol;
    }
    return `$${prefix}${v}`;
  };

  // Nodes written inline, inside the expression that uses them, not as statements of their own.
  const inline = new Set<NodeId>();
  // Branches written as the `&&`, `||` or `?:` of the select that joins them.
  const lazyBranches = new Set<string>();
  // Branches written as a `const` of that operator where the branch stands (below).
  const expressionBranches = new Set<string>();
  // Loops whose condition is written in the body: `while (true) { ..c..; if (!(c)) break; ... }`.
  const guardLoops = new Set<NodeId>();
  // A class's members are written inside the class, not as statements of their own (#1276).
  const classMembers = new Set<NodeId>();
  for (const node of g.nodes) {
    if (!(node.label ?? "").startsWith("class:")) continue;
    // A member's slot, not a computed name's key, which is the input before it: a key may be a
    // closure too (`[function () {}]() {}`), a value of its own.
    const members = JSON.parse((node.label ?? "").slice("class:".length)) as [
      string,
      (string | null)?,
    ][];
    let at = 0;
    for (const [kind, member] of members) {
      if (kind === "extends") {
        at++;
        continue;
      }
      if (kind !== "constructor" && kind !== "block" && member === null) at++;
      const v = node.inputs[at++] as ValueId;
      const p = producer.get(v);
      if (p?.closure !== undefined && (consumers.get(v) ?? []).length === 1) classMembers.add(p.id);
    }
  }
  // So are an object literal's methods and accessors.
  for (const node of g.nodes) {
    if (!(node.label ?? "").startsWith("object:")) continue;
    for (const slot of objectSlots(JSON.parse((node.label ?? "").slice("object:".length)))) {
      if (slot.member === undefined) continue;
      const v = node.inputs[slot.value] as ValueId;
      const p = producer.get(v);
      if (p?.closure !== undefined && (consumers.get(v) ?? []).length === 1) classMembers.add(p.id);
    }
  }
  // A try statement's call, `__yakccTry(body, handler, finalizer)`, written as a `try` statement
  // where the emission asks for it (#2124): its closures are written inside it, not made.
  const tries = new Map<NodeId, TryParts>();
  const tryClosures = new Set<NodeId>();
  if (tryStatements.has(imports)) {
    // A value the graph's order holds (#1285) or its result reads is not a closure made only for
    // its call.
    const pinned = new Set<ValueId>([...g.obs, ...[...after.values()].flat()]);
    for (const node of g.nodes) {
      const parts = tryPartsOf(node, producer, consumers, pinned, (v) => {
        let at = v;
        for (let o = invariantOuter.get(at); o !== undefined; o = invariantOuter.get(at)) at = o;
        return at;
      });
      if (parts === undefined) continue;
      tries.set(node.id, parts);
      for (const c of [parts.body, parts.handler, parts.finalizer])
        if (c !== undefined) tryClosures.add(c.id);
    }
  }
  // A branch's condition that is a literal is written as a const of its own (#1368): inline, a short
  // circuit on it (`false && x`) is one its left decides, which the lifter reads as that literal
  // alone, and the branch is gone. The const is the same literal lifted again.
  const branchConds = new Set((g.branches ?? []).map((b) => b.cond));
  // So is a literal on the left of a short circuit that only produces a value (`js.and`).
  for (const node of g.nodes)
    if (
      ["js.and", "js.or", "js.nullish", "&&", "||", "??"].includes(node.label ?? "") &&
      node.inputs[0] !== undefined
    )
      branchConds.add(node.inputs[0]);
  for (const node of g.nodes) {
    // A literal is a constant, written where it is used.
    if (
      node.kind === "literal-source" &&
      node.label !== "Uninitialized" &&
      !node.outputs.some((v) => branchConds.has(v))
    )
      inline.add(node.id);
    if (node.kind !== "op") continue;
    const label = node.label ?? "";
    if (label === "..." || label.startsWith("OmittedExpression#")) inline.add(node.id);
    if (isMemberRead(label)) {
      const out = node.outputs[0] as ValueId;
      const users = consumers.get(out) ?? [];
      const only = users[0];
      if (
        users.length === 1 &&
        only !== undefined &&
        // A call's callee, or a tagged template's tag (`o.f\`..\`` calls f with o, #1370).
        (CALLS.has(only.label ?? "") || (only.label ?? "").startsWith("tagged:")) &&
        only.inputs[0] === out &&
        only.inputs.indexOf(out, 1) === -1
      ) {
        inline.add(node.id);
      }
    }
  }
  // A while condition is written in the loop's header, so its nodes are inline. A branch inside it
  // that only computes an arm of `&&`, `||` or `?:` is written as that operator.
  for (const loop of loops) {
    const rec = loop.loop as DucLoop;
    if (rec.cond === undefined) continue;
    const body = bodyPathOf(loop);
    const mark = (v: ValueId, region: string): void => {
      const p = producer.get(v);
      if (
        p === undefined ||
        p.kind === "carry-source" ||
        p.kind === "diamond-source" ||
        p.kind === "literal-source"
      )
        return;
      if (p.region !== region)
        throw new EmitError(
          `the condition of loop ${loop.id} is not computed at the top of its body`,
        );
      // The condition itself is used only by the loop; a value inside it only by the condition.
      if (new Set(consumers.get(v) ?? []).size > (v === rec.cond ? 0 : 1)) {
        throw new EmitError(`the condition of loop ${loop.id} shares a value with the body`);
      }
      // A closure or a class is written as a statement of its own, never inside an expression: the
      // condition is then written at the top of the body (#1368: `while (xs.some((x) => !x.done))`).
      if (p.closure !== undefined || (p.label ?? "").startsWith("class:"))
        throw new EmitError(`the condition of loop ${loop.id} makes a closure`);
      inline.add(p.id);
      const owner = owners.get(p.id);
      if (p.kind === "sel" && owner !== undefined && owner.cond === p.inputs[0]) {
        const joins = joinsOf.get(owner.id) ?? [];
        if (joins.length !== 1)
          throw new EmitError(`the condition of loop ${loop.id} assigns a name`);
        lazyBranches.add(owner.id);
        mark(p.inputs[0] as ValueId, region);
        // An arm that is the condition itself (`c && t` keeps c when it is false) is already marked.
        if (p.inputs[1] !== p.inputs[0]) mark(p.inputs[1] as ValueId, sidePath(owner, "t"));
        if (p.inputs[2] !== p.inputs[0]) mark(p.inputs[2] as ValueId, sidePath(owner, "e"));
        const inside = nodesWithin(sidePath(owner, "t"), sidePath(owner, "e"));
        if (inside.some((n) => !inline.has(n.id)))
          throw new EmitError(`the condition of loop ${loop.id} has a statement in a branch`);
        return;
      }
      for (const input of p.inputs) mark(input, region);
    };
    // A condition that cannot be written in the loop's header (it shares a value with the body,
    // or assigns a name) is written at the top of the body, before `if (!(c)) break;` (#1276).
    const inlineBefore = new Set(inline);
    const lazyBefore = new Set(lazyBranches);
    try {
      mark(rec.cond, body);
    } catch (e) {
      if (!(e instanceof EmitError) || rec.iterate !== undefined) throw e;
      for (const id of [...inline]) if (!inlineBefore.has(id)) inline.delete(id);
      for (const id of [...lazyBranches]) if (!lazyBefore.has(id)) lazyBranches.delete(id);
      guardLoops.add(loop.id);
    }
  }

  // A branch its source wrote as `&&`, `||` or `?:` that computes its value from arms of reads and
  // operators (`o && o.k`, `c ? a : b.k`) is written as that operator where the branch stands, as
  // its source wrote it, not as an if that assigns a name: lifted
  // again, the same branch and select (as a loop header's, above), and a checker narrows through
  // it (#2348: written as an if, `options && options.decimalPlaces` left TypeScript reading
  // `options.decimalPlaces` as possibly undefined). Not an arm that calls, writes or makes a
  // function: those stay statements of the if.
  /** Whether a call's callee is the free `require` (or a closure's capture of it). */
  const callsRequire = (node: DucNode): boolean => {
    let at = node.inputs[0] as ValueId;
    for (let o = invariantOuter.get(at); o !== undefined; o = invariantOuter.get(at)) at = o;
    const callee = producer.get(at);
    return (
      (callee?.kind === "diamond-source" || callee?.kind === "param-source") &&
      nameOf(at) === "require"
    );
  };
  for (const b of branches) {
    if (lazyBranches.has(b.id)) continue;
    const joins = joinsOf.get(b.id) ?? [];
    const sel = joins[0];
    // (Only one its source wrote as an expression: an if's join is a structure of its own.)
    if (
      joins.length !== 1 ||
      sel === undefined ||
      sel.kind !== "sel" ||
      sel.origin?.kind !== "Conditional"
    )
      continue;
    const [c, t, e] = sel.inputs as [ValueId, ValueId, ValueId];
    if (c !== b.cond || (t === c && e === c)) continue;
    const arms: DucNode[] = [];
    const expression = (v: ValueId, side: string): boolean => {
      const p = producer.get(v);
      if (p === undefined || p.kind === "literal-source") return true;
      if (p.region !== side) return p.region === undefined || !isPrefix(side, p.region);
      const label = p.label ?? "";
      if (
        p.kind !== "op" ||
        p.closure !== undefined ||
        p.outputs.length !== 1 ||
        new Set(consumers.get(v) ?? []).size !== 1 ||
        !(
          isMemberRead(label) ||
          (BINARY.has(label) && p.inputs.length === 2) ||
          (PREFIX.has(label) && p.inputs.length === 1) ||
          label === "TypeOfExpression" ||
          // A call the source wrote in the arm runs there, lazily, as it does in the source
          // (`i < 0 ? s : s.slice(0, i)`), with no empty branch of an if.
          (CALLS.has(label) && !callsRequire(p)) ||
          // So is an array or object literal of values, with no method or accessor of its own.
          label === "ArrayLiteral" ||
          (label.startsWith("object:") &&
            objectSlots(JSON.parse(label.slice("object:".length))).every(
              (slot) => slot.member === undefined,
            ))
        )
      )
        return false;
      arms.push(p);
      return p.inputs.every((i) => expression(i, side));
    };
    const tSide = sidePath(b, "t");
    const eSide = sidePath(b, "e");
    if (!(t === c || expression(t, tSide)) || !(e === c || expression(e, eSide))) continue;
    const armIds = new Set(arms.map((n) => n.id));
    if (nodesWithin(tSide, eSide).some((n) => !armIds.has(n.id) && !inline.has(n.id))) continue;
    for (const n of arms) inline.add(n.id);
    expressionBranches.add(b.id);
  }

  // The values the source gave one name in this function, written as one variable (#2348): a join
  // whose start has the name assigns the start's variable, a value its arm makes only to be the
  // join's is written into it, and a loop's carry, its next value and its value after the loop are
  // the carry's `let`. Where nothing reads a start after the join that replaces it and no function
  // or class captures any of them, the text lifts to the same graph; otherwise each is written as
  // before, under the emitter's name.
  const repeated = repeatedNames.get(imports);
  if (repeated !== undefined) {
    const groups = new Map<string, ValueId[]>();
    for (const n of g.nodes)
      for (const v of n.outputs) {
        const name = repeated.get(`$${prefix}${v}`);
        if (name !== undefined) groups.set(name, [...(groups.get(name) ?? []), v]);
      }
    // A parameter the contract names (`sourceNames`) is the variable its name's values reassign.
    for (const n of g.nodes) {
      const v = n.outputs[0] as ValueId;
      const name = n.kind === "param-source" ? sourceNames.get(v) : undefined;
      if (name !== undefined && groups.has(name))
        groups.set(name, [v, ...(groups.get(name) ?? [])]);
    }
    const joinAt = new Map<ValueId, { node: DucNode; branch: DucBranch }>();
    for (const b of branches) {
      if (expressionBranches.has(b.id) || lazyBranches.has(b.id)) continue;
      for (const j of joinsOf.get(b.id) ?? [])
        joinAt.set(j.outputs[0] as ValueId, { node: j, branch: b });
    }
    const carryAt = new Map<ValueId, { loop: DucNode; i: number }>();
    for (const loop of loops)
      (loop.loop as DucLoop).carry.forEach((c, i) => carryAt.set(c, { loop, i }));
    const captured = (v: ValueId): boolean =>
      (consumers.get(v) ?? []).some(
        (u) => u.closure !== undefined || (u.label ?? "").startsWith("class:"),
      );
    for (const [name, all] of groups) {
      // A parameter, and the values that reassign it where nothing reads the one before after
      // them: one variable, the parameter, assigned in turn (`options = { a: 1, ...options };`).
      // Only where each is made at the function's top level, by a statement of its own, nothing
      // but its own expression reads the one it replaces, and no function or class captures any.
      const param = all.find((v) => producer.get(v)?.kind === "param-source");
      // A parameter with a default is not one of the variable's (the default is its own).
      const members = all.filter((v) => v !== param);
      if (members.length === 0) continue;
      // A parameter with a default keeps its name, written with its default; the name's other
      // values keep the emitter's names.
      if (param !== undefined && (defaults.has(param) || defaultOf.has(param))) {
        variables.set(param, name);
        continue;
      }
      if (param !== undefined) {
        const chain: ValueId[] = [];
        let at = param;
        for (;;) {
          const readers = consumers.get(at) ?? [];
          const next = all.find((v) => {
            const p = producer.get(v);
            if (v === at || p === undefined || p.kind === "param-source" || inline.has(p.id))
              return false;
            if (p.region !== undefined || p.closure !== undefined) return false;
            // The nodes written in its expression, its own included.
            const within = new Set<string>();
            const visit = (n: DucNode): void => {
              within.add(n.id);
              for (const i of n.inputs) {
                const q = producer.get(i);
                if (q !== undefined && inline.has(q.id) && !within.has(q.id)) visit(q);
              }
            };
            visit(p);
            return readers.length > 0 && readers.every((u) => within.has(u.id));
          });
          if (
            next === undefined ||
            g.obs.includes(at) ||
            branches.some((b) => b.cond === at) ||
            captured(at)
          )
            break;
          chain.push(next);
          at = next;
        }
        if (chain.length > 0 && !captured(at)) {
          variables.set(param, name);
          for (const v of chain) {
            variables.set(v, name);
            declaredAs.set(v, "");
          }
          // The rest of the name's values, if any, keep the emitter's names: a `let` of the
          // parameter's name would declare it again.
          continue;
        }
        // Not one variable: the parameter keeps the name, the others the emitter's.
        variables.set(param, name);
        continue;
      }
      const of = new Set(members);
      const parent = new Map(members.map((v) => [v, v]));
      const find = (v: ValueId): ValueId => {
        const p = parent.get(v) as ValueId;
        return p === v ? v : find(p);
      };
      const unite = (a: ValueId, b: ValueId): void => {
        parent.set(find(a), find(b));
      };
      const onto = new Set<ValueId>();
      const opens = new Set<ValueId>();
      const into = new Set<ValueId>();
      // (Written under the emitter's name, and assigned to the variable where it is made.)
      const taken = new Set<ValueId>();
      const out = new Set<ValueId>();
      // (Made in an arm by a statement of its own, written as an assignment to the variable.)
      const assigned = new Set<ValueId>();
      let ok = !members.some(captured);
      // A value only its one reader takes, made where that reader writes it.
      const absorbed = (v: ValueId, reader: DucNode, within?: string): boolean =>
        of.has(v) &&
        !joinAt.has(v) &&
        !carryAt.has(v) &&
        (consumers.get(v) ?? []).every((u) => u === reader) &&
        !g.obs.includes(v) &&
        (within === undefined || isPrefix(within, producer.get(v)?.region));
      // The values of the name an arm makes at its top level, each by a statement of its own and
      // each from the one before (`result *= radix; result += digit;`), the last of them the arm's
      // value and read in the arm again (`if (result > max) …`), are the variable from where each is
      // made, where every reader in the arm of the value each replaces is in that one's own
      // expression, so it has run (#2348, is-ip's `readNumber`). Written as assignments,
      // `result = result * radix;`. The chain from the variable's value before the arm, else none.
      // Only operators: a select may be a branch's join, which the branch writes as its own
      // declaration (`const bs = c ? bs * 64 + b : b;`, b2a's `atob`), not as an assignment.
      const reassigned = (x: ValueId, side: string, before: ValueId): ValueId[] | undefined => {
        const own = (y: ValueId): boolean => {
          const p = producer.get(y);
          return (
            p !== undefined &&
            p.region === side &&
            !inline.has(p.id) &&
            p.closure === undefined &&
            p.kind === "op" &&
            !joinAt.has(y) &&
            !carryAt.has(y) &&
            !g.obs.includes(y) &&
            !captured(y)
          );
        };
        const ancestry = (y: ValueId): Set<string> => {
          const within = new Set<string>();
          const walk = (n: DucNode): void => {
            if (within.has(n.id)) return;
            within.add(n.id);
            for (const i of n.inputs) {
              const q = producer.get(i);
              if (q !== undefined && isPrefix(side, q.region)) walk(q);
            }
          };
          const p = producer.get(y);
          if (p !== undefined) walk(p);
          return within;
        };
        const replacedOnlyBefore = (old: ValueId, by: ValueId): boolean => {
          const within = ancestry(by);
          return (consumers.get(old) ?? []).every(
            (u) => !isPrefix(side, u.region) || within.has(u.id),
          );
        };
        // An update (`r *= x`, `r.p = v`) is of the value it replaces.
        const updates = (y: ValueId, of: ValueId): boolean => {
          const p = producer.get(y);
          const label = p?.label ?? "";
          const update =
            COMPOUND.has(label) ||
            ["++", "--", "post++", "post--", "[]="].includes(label) ||
            (label.startsWith(".") && label.endsWith("="));
          return !update || p?.inputs[0] === of;
        };
        if (!own(x)) return undefined;
        const rest = members.filter((m) => m !== x && producer.get(m)?.region === side);
        if (!rest.every(own)) return undefined;
        const chain = [x];
        while (rest.length > 0) {
          const cur = chain[0] as ValueId;
          const at = ancestry(cur);
          const made = (y: ValueId): boolean => at.has(producer.get(y)?.id ?? "");
          // The value cur replaces: the latest of the rest its expression reads.
          const prev = rest.find(
            (y) =>
              made(y) && rest.every((o) => o === y || ancestry(y).has(producer.get(o)?.id ?? "")),
          );
          if (prev === undefined || !replacedOnlyBefore(prev, cur) || !updates(cur, prev))
            return undefined;
          chain.unshift(prev);
          rest.splice(rest.indexOf(prev), 1);
        }
        const first = chain[0] as ValueId;
        if (
          !ancestry(first).has(producer.get(before)?.id ?? "") &&
          !(consumers.get(before) ?? []).some((u) => ancestry(first).has(u.id))
        )
          return undefined;
        return replacedOnlyBefore(before, first) && updates(first, before) ? chain : undefined;
      };
      for (const v of members) {
        const at = joinAt.get(v);
        if (at === undefined) continue;
        const [, t, e] = at.node.inputs as [ValueId, ValueId, ValueId];
        const tSide = sidePath(at.branch, "t");
        const eSide = sidePath(at.branch, "e");
        const inArms = (r: string | undefined): boolean => isPrefix(tSide, r) || isPrefix(eSide, r);
        const outside = (x: ValueId): boolean => {
          const p = producer.get(x);
          if (inArms(p?.region)) return false;
          return !(
            p?.kind === "diamond-source" &&
            (p.diamond?.reason === "free-identifier" || p.diamond?.reason === "platform-primitive")
          );
        };
        const start = outside(e) ? e : outside(t) ? t : undefined;
        // A join only another of the variable's reads, made in that one's arm, is the variable
        // there.
        const outer = (consumers.get(v) ?? [])[0];
        const outerAt = outer === undefined ? undefined : joinAt.get(outer.outputs[0] as ValueId);
        const inner =
          outerAt !== undefined &&
          of.has(outer?.outputs[0] as ValueId) &&
          (consumers.get(v) ?? []).length === 1 &&
          !g.obs.includes(v) &&
          (isPrefix(sidePath(outerAt.branch, "t"), at.node.region) ||
            isPrefix(sidePath(outerAt.branch, "e"), at.node.region));
        // Its start, where one is made outside its arms (the `undefined` an arm that throws leaves),
        // is written to the variable before them (`str = undefined;`): so no arm may read a value of
        // the variable made before it, which that write would replace (#2348, tinyhttp's
        // `serialize`, a `switch` whose `default` throws).
        const replacesRead =
          start !== undefined &&
          members.some(
            (m) =>
              !inArms(producer.get(m)?.region) &&
              (consumers.get(m) ?? []).some((u) => inArms(u.region)),
          );
        if (inner && !replacesRead && !(start !== undefined && of.has(start))) {
          unite(v, outer?.outputs[0] as ValueId);
          into.add(v);
        } else if (start !== undefined && of.has(start)) {
          // Nothing reads the start after the join but inside its arms.
          const read = (consumers.get(start) ?? []).some((u) => u !== at.node && !inArms(u.region));
          if (read || g.obs.includes(start) || branches.some((b) => b.cond === start)) ok = false;
          unite(v, start);
          onto.add(v);
        } else opens.add(v);
        for (const [x, side] of [
          [t, tSide],
          [e, eSide],
        ] as const)
          if (x !== start && absorbed(x, at.node, side)) {
            unite(v, x);
            taken.add(x);
          } else if (x !== start && start !== undefined && onto.has(v)) {
            const chain = reassigned(x, side, start);
            for (const y of chain ?? []) {
              unite(v, y);
              assigned.add(y);
            }
          }
      }
      for (const v of members) {
        const at = carryAt.get(v);
        if (at === undefined) continue;
        const rec = at.loop.loop as DucLoop;
        const init = at.loop.inputs[at.i] as ValueId;
        const next = rec.next[at.i] as ValueId;
        if (absorbed(init, at.loop)) {
          unite(v, init);
          taken.add(init);
        }
        if (of.has(next) && onto.has(next)) unite(v, next);
        else if (absorbed(next, at.loop, bodyPathOf(at.loop))) {
          unite(v, next);
          taken.add(next);
        }
        const after = at.loop.outputs[at.i] as ValueId;
        if (of.has(after)) {
          unite(v, after);
          out.add(after);
        }
      }
      // One variable: every value of the name in it, made by one `let` (one carry, or one join
      // that opens it).
      const root = find(members[0] as ValueId);
      // A start a join is written onto that is a value of its own statement (a select, a literal):
      // its `const` is the variable's `let`.
      const starts = members.filter((v) => {
        if (carryAt.has(v) || joinAt.has(v) || taken.has(v) || assigned.has(v)) return false;
        const p = producer.get(v);
        return (
          p !== undefined &&
          !inline.has(p.id) &&
          (p.kind === "sel" || p.kind === "literal-source" || p.kind === "op") &&
          p.closure === undefined &&
          (p.label ?? "") !== "Uninitialized" &&
          [...onto].some((j) => find(j) === find(v))
        );
      });
      const lets = members.filter((v) => carryAt.has(v) || opens.has(v));
      if (!ok || lets.length + starts.length !== 1 || members.some((v) => find(v) !== root)) {
        // Not one variable: the first value keeps the name and the rest take the emitter's, as
        // where the source gives a name once, so a name that repeats never reads worse (#2348).
        // A value made in a loop or an arm that holds none of the name's others, and that none
        // of theirs holds, keeps it too: each is declared where no other is seen (the `deg` of
        // two loops, @orcish/dag's `kahn`, #2348).
        variables.set(members[0] as ValueId, name);
        // Where each is declared: a carry before its loop, a join before its choice.
        const regionOf = (v: ValueId): string | undefined =>
          carryAt.get(v)?.loop.region ?? joinAt.get(v)?.node.region ?? producer.get(v)?.region;
        for (const v of members.slice(1)) {
          const r = regionOf(v);
          if (r === undefined || carryAt.has(v) || taken.has(v)) continue;
          const made = producer.get(v)?.id;
          if (made !== undefined && inline.has(made)) continue;
          const apart = members.every(
            (o) => o === v || (!isPrefix(regionOf(o), r) && !isPrefix(r, regionOf(o))),
          );
          if (apart && !captured(v)) variables.set(v, name);
        }
        continue;
      }
      for (const v of starts) declaredAs.set(v, "let");
      // An arm's value written as an assignment is the variable's, member or not (the arm's own
      // value need not be one): written under its emitter's name it would assign a name nothing
      // declares (@allex/crc32's `hex` on the format-8 seed).
      for (const v of assigned) {
        declaredAs.set(v, "");
        variables.set(v, name);
      }
      for (const v of members) if (!taken.has(v)) variables.set(v, name);
      for (const v of onto) joinOnto.add(v);
      for (const v of opens) joinOpens.add(v);
      for (const v of into) joinInto.add(v);
      for (const v of out) carriedOut.add(v);
    }
  }

  /** The nodes written inline in a value's expression, the value's own producer included. */
  const inlineWithin = (v: ValueId | undefined): DucNode[] => {
    const p = v === undefined ? undefined : producer.get(v);
    if (p === undefined || !inline.has(p.id)) return [];
    return [p, ...p.inputs.flatMap((i) => inlineWithin(i))];
  };
  /** Whether a heap operation written inline in `a` is ordered after one written inline in `b`. */
  const orderedAfter = (a: ValueId | undefined, b: ValueId | undefined): boolean => {
    const made = new Set(inlineWithin(b).flatMap((n) => n.outputs));
    return inlineWithin(a).some((n) => (after.get(n.id) ?? []).some((v) => made.has(v)));
  };
  /**
   * The functions a computed key names (#1825), by value: written where the object entry that
   * defines them is, `{ [k]: () => .. }`, for ECMAScript to name them by the key.
   */
  const keyNamed = new Map<ValueId, string>();
  /**
   * The plain key of the one object entry that is all that reads `v`, or undefined: read anywhere
   * else, or more than once, or under `__proto__` (which sets the prototype and names nothing).
   */
  const plainEntryKey = (v: ValueId): string | undefined => {
    const readers = consumers.get(v) ?? [];
    const reader = readers[0];
    if (readers.length !== 1 || reader === undefined || g.obs.includes(v)) return undefined;
    if (branches.some((b) => b.cond === v)) return undefined;
    if (reader.inputs.filter((i) => i === v).length !== 1) return undefined;
    const label = reader.label ?? "";
    if (!label.startsWith("object:")) return undefined;
    const entries = JSON.parse(label.slice("object:".length)) as unknown[];
    let at = 0;
    for (const entry of entries) {
      if (entry === 1) {
        at += 2;
        continue;
      }
      const here = reader.inputs[at++];
      if (here !== v) continue;
      return typeof entry === "string" && entry !== "__proto__" ? entry : undefined;
    }
    return undefined;
  };
  /** A test negated: `!x` for a name, `!(..)` for any other expression (#2348, item 8). */
  const negated = (test: string): string =>
    /^[A-Za-z_$][\w$]*$/.test(test) ? `!${test}` : `!(${test})`;
  /**
   * A value as an expression, and whether it is written in parentheses where it is read: a value
   * read where its place gives them (a loop's test) is written without (#2348, item 8).
   */
  const refParts = (v: ValueId): { expr: string; wrap: boolean } => {
    if (keyNamed.has(v))
      throw new EmitError(`a function its object entry's key names is read elsewhere (${v})`);
    const p = producer.get(v);
    if (p === undefined || !inline.has(p.id) || defaults.has(v))
      return { expr: nameOf(v), wrap: false };
    const label = p.label ?? "";
    const expr = render(p);
    // A literal is written bare; the one place a number needs parentheses, a member read of it
    // (`(2).toFixed`), adds them there.
    if (p.kind === "literal-source") return { expr, wrap: false };
    // A regular expression written as its literal is a literal too.
    if (label === "NewExpression" && regexLiteral(p) !== undefined) return { expr, wrap: false };
    // A call and a `new` with its arguments bind as tightly as a member read: no place they are
    // written needs parentheses but the callee of a `new` (#2348, item 8), which adds them there.
    if (label === "CallExpression" || label === "NewExpression") return { expr, wrap: false };
    // A name (a read the emit writes as one) needs none anywhere (#2348, item 8).
    if (/^[A-Za-z_$][\w$]*$/.test(expr)) return { expr, wrap: false };
    return {
      expr,
      wrap: !(label === "..." || label.startsWith("OmittedExpression#") || isMemberRead(label)),
    };
  };
  /** A value as an expression: its name, or its inline expression. */
  const ref = (v: ValueId): string => {
    const { expr, wrap } = refParts(v);
    return wrap ? `(${expr})` : expr;
  };

  /** A binary operator's operand: a `typeof` bare, but on the left of `**` (#2348, item 8). */
  const operand = (v: ValueId, op: string): string => {
    const p = producer.get(v);
    if (p?.label === "TypeOfExpression" && inline.has(p.id) && op !== "**") return render(p);
    return ref(v);
  };

  /**
   * A value where the grammar takes any expression but a sequence (an argument, an array element,
   * an object entry's value, a template's part): written inline, it needs no parentheses of its
   * own; a sequence writes its own.
   */
  const item = (v: ValueId): string => {
    const p = producer.get(v);
    if (keyNamed.has(v) || p === undefined || !inline.has(p.id) || p.kind !== "op") return ref(v);
    return render(p);
  };

  /** The value outside the loops a value is an invariant of. */
  const outerOf = (v: ValueId): ValueId => {
    let at = v;
    for (let o = invariantOuter.get(at); o !== undefined; o = invariantOuter.get(at)) at = o;
    return at;
  };
  /** `require("<specifier>")` as what the emission writes for it (#2124), or undefined. */
  const requireCall = (node: DucNode): RequireWritten | undefined => {
    const written = requireCalls.get(imports);
    if (written === undefined || node.label !== "CallExpression" || node.inputs.length !== 2)
      return undefined;
    // The free `require`, or a closure's capture of it.
    const v = outerOf(node.inputs[0] as ValueId);
    const callee = producer.get(v);
    if (
      (callee?.kind !== "diamond-source" && callee?.kind !== "param-source") ||
      nameOf(v) !== "require"
    )
      return undefined;
    const spec = producer.get(outerOf(node.inputs[1] as ValueId));
    const text = spec?.kind === "literal-source" ? (spec.label ?? "") : "";
    if (!/^"/.test(text)) throw new EmitError("`require` is called with no literal specifier");
    return written(
      JSON.parse(text) as string,
      asModule && prefix === "" && node.region === undefined,
    );
  };

  /**
   * `new RegExp("<source>", "<flags>")` of the language's `RegExp` and literal strings, as the
   * literal that makes it (`/<source>/<flags>`), which lifts to the same: where the pattern is its
   * own `source` (no `/` or line break to escape) and the flags are valid.
   */
  const regexLiteral = (node: DucNode): string | undefined => {
    let at = node.inputs[0] as ValueId;
    for (let o = invariantOuter.get(at); o !== undefined; o = invariantOuter.get(at)) at = o;
    const callee = producer.get(at);
    // The platform's `RegExp`, read here, by a loop from outside it, or captured from the function
    // around (a callback reads it as its capture, written by the outer name, #2348).
    const platform =
      (callee?.kind === "diamond-source" &&
        (callee.diamond?.reason === "free-identifier" ||
          callee.diamond?.reason === "platform-primitive") &&
        callee.diamond.symbol === "RegExp") ||
      (callee?.kind === "param-source" &&
        paramIndex(callee.label) < bound.length &&
        bound[paramIndex(callee.label)] === "RegExp");
    if (!platform || node.inputs.length < 2 || node.inputs.length > 3) return undefined;
    const strings = node.inputs.slice(1).map((v) => {
      const p = producer.get(v);
      if (p?.kind !== "literal-source" || !/^"/.test(p.label ?? "")) return undefined;
      return JSON.parse(p.label as string) as string;
    });
    const [source, flags = ""] = strings;
    if (source === undefined || strings.includes(undefined)) return undefined;
    try {
      if (new RegExp(source, flags).source !== source || !/^[dgimsuvy]*$/.test(flags))
        return undefined;
    } catch {
      return undefined;
    }
    return `/${source}/${flags}`;
  };

  /** An operation, literal or select, as an expression. */
  const render = (node: DucNode): string => {
    if (node.kind === "literal-source") {
      const label = node.label ?? "";
      return label.startsWith('"') ? visibleText(label) : label;
    }
    if (node.kind === "sel") {
      const [c, a, b] = node.inputs as [ValueId, ValueId, ValueId];
      const owner = owners.get(node.id)?.id ?? "";
      if (lazyBranches.has(owner) || expressionBranches.has(owner)) {
        if (b === c) return `${ref(c)} && ${ref(a)}`;
        if (a === c) return `${ref(c)} || ${ref(b)}`;
      }
      return `${ref(c)} ? ${ref(a)} : ${ref(b)}`;
    }
    if (node.kind !== "op") throw new EmitError(`a ${node.kind} is not an expression`);
    const label = node.label ?? "";
    const ins = node.inputs;
    const arg = (i: number): string => ref(ins[i] as ValueId);
    if (BINARY.has(label) && ins.length === 2) {
      // `===` and `!==` have their operands in canonical order, not in the order they are read: an
      // operand written inline whose heap operation comes after one in the other operand is
      // written second, so the reads run in their order (#1292).
      const [a, b] = ins as [ValueId, ValueId];
      if ((label === "===" || label === "!==") && orderedAfter(a, b))
        return `${operand(b, label)} ${label} ${operand(a, label)}`;
      return `${operand(a, label)} ${label} ${operand(b, label)}`;
    }
    if (label === "," && ins.length === 2) {
      // `(0, m.f)` only differs from `m.f` as the callee it is written as (#2348): a value bound to
      // a const of its own and called once through it has no `this` either, and lifts to the same
      // graph (the lift marks such a call so). Used any other way, it is written as it is.
      const uses = consumers.get(node.outputs[0] as ValueId) ?? [];
      if (
        !inline.has(node.id) &&
        producer.get(ins[0] as ValueId)?.kind === "literal-source" &&
        uses.length === 1 &&
        uses[0]?.label?.startsWith("CallExpression") === true &&
        uses[0].inputs[0] === node.outputs[0] &&
        uses[0].inputs.indexOf(node.outputs[0] as ValueId, 1) === -1
      )
        return arg(1);
      return `(${arg(0)}, ${arg(1)})`;
    }
    if (PREFIX.has(label) && ins.length === 1) {
      // `- -1` is not `--1`.
      const operand = arg(0);
      return /^[+-]/.test(operand) && /[+-]$/.test(label)
        ? `${label}(${operand})`
        : `${label}${operand}`;
    }
    if (label === "TypeOfExpression") {
      // A module's `require`, where its calls are written as its modules, is its loader's, a
      // function (#2124).
      const v = outerOf(ins[0] as ValueId);
      const p = producer.get(v);
      if (
        requireCalls.has(imports) &&
        (p?.kind === "diamond-source" || p?.kind === "param-source") &&
        nameOf(v) === "require"
      )
        return '"function"';
      return `typeof ${arg(0)}`;
    }
    if (label === "import()") return `import(${ins.map((v) => ref(v)).join(", ")})`;
    if (label.startsWith("in:#")) return `(${label.slice("in:".length)} in ${arg(0)})`;
    if (label === "VoidExpression") return `void ${arg(0)}`;
    // A binding outside the atom, read by its name (#1276).
    if (label === "binding") return arg(0);
    // A derived constructor's `super(..)`: its value is the receiver it makes (#1276).
    if (label === "super") return `super(${ins.map((v) => ref(v)).join(", ")})`;
    // An operation that is a reference to an atom, written as the source writes it (#1362).
    if (operationReference(label) !== undefined)
      return `${label}(${ins.map((v) => ref(v)).join(", ")})`;
    // An object rest, as the runtime's call the lifter reads back (#1330).
    if (label.startsWith("ObjectRest:")) {
      imports.set(
        RUNTIME_MODULE,
        new Set([...(imports.get(RUNTIME_MODULE) ?? []), "__yakccObjectRest"]),
      );
      return `__yakccObjectRest(${[arg(0), label.slice("ObjectRest:".length), ...ins.slice(1).map((v) => ref(v))].join(", ")})`;
    }
    if (label === "AwaitExpression") return `(await ${arg(0)})`;
    if (label === "YieldExpression") return ins.length === 0 ? "(yield)" : `(yield ${arg(0)})`;
    if (label === "YieldExpression*") return `(yield* ${arg(0)})`;
    if (isMemberRead(label)) {
      if (label === "ElementAccess") return `${arg(0)}[${arg(1)}]`;
      if (label === "ElementAccess?.") return `${arg(0)}?.[${arg(1)}]`;
      // The parent's member: its input is the receiver `super` reads with, written as `super`.
      if (label.startsWith("super.")) return label;
      if (label === "super[]") return `super[${arg(1)}]`;
      const object = arg(0);
      return /^[0-9.]/.test(object) ? `(${object})${label}` : `${object}${label}`;
    }
    if (CALLS.has(label)) {
      const module = requireCall(node);
      if (typeof module === "string") return module;
      if (module !== undefined)
        throw new EmitError(
          `require of ${module.missing}, a module there is not, in an expression`,
        );
      // The callee of a `new` that is a call is in parentheses: `new f()()` is not `new (f())()`.
      const made = producer.get(ins[0] as ValueId);
      const callee =
        label === "NewExpression" &&
        made !== undefined &&
        inline.has(made.id) &&
        CALLS.has(made.label ?? "")
          ? `(${arg(0)})`
          : arg(0);
      const args = ins
        .slice(1)
        .map((v) => item(v))
        .join(", ");
      if (label === "NewExpression") return regexLiteral(node) ?? `new ${callee}(${args})`;
      return label === "CallExpression?." ? `${callee}?.(${args})` : `${callee}(${args})`;
    }
    if (label === "ArrayLiteral") return `[${ins.map((v) => item(v)).join(", ")}]`;
    if (label.startsWith("array-with-holes:")) {
      // The holes at their positions, the elements in the rest; a last hole needs its own comma.
      const holes = new Set(JSON.parse(label.slice("array-with-holes:".length)) as number[]);
      const parts: string[] = [];
      let next = 0;
      for (let i = 0; parts.length < ins.length + holes.size; i++)
        parts.push(holes.has(i) ? "" : ref(ins[next++] as ValueId));
      return `[${parts.join(", ")}${holes.has(parts.length - 1) ? "," : ""}]`;
    }
    if (label === "...") return `...${arg(0)}`;
    if (label.startsWith("OmittedExpression#")) return "";
    if (label === "this" || label.startsWith("ThisKeyword#")) return "this";
    if (label.startsWith("delete.")) return `delete ${arg(0)}.${label.slice("delete.".length)}`;
    if (label === "delete[]") return `delete ${arg(0)}[${arg(1)}]`;
    // The class a member belongs to: the class expression's own name (#1276).
    if (label === "class-self") return className;
    // The function this graph is: the function expression's own name, or for an arrow the const it
    // initializes (#1276, #1173).
    if (label === "function-self") return selfName;
    if (label.startsWith("object:")) {
      const entries = JSON.parse(label.slice("object:".length)) as unknown[];
      let at = 0;
      const next = (): string => item(ins[at++] as ValueId);
      const parts = entries.map((entry) => {
        if (entry === null) return `...${ref(ins[at++] as ValueId)}`;
        if (entry === 1) {
          const key = next();
          const v = ins[at++] as ValueId;
          const fn = keyNamed.get(v);
          return `[${key}]: ${fn ?? item(v)}`;
        }
        if (typeof entry === "string") {
          const v = ins[at++] as ValueId;
          return `${keyText(entry)}: ${keyNamed.get(v) ?? item(v)}`;
        }
        throw new EmitError("an object method or accessor has no TypeScript form here");
      });
      return `{ ${parts.join(", ")} }`;
    }
    if (label.startsWith("template:") || label.startsWith("tagged:")) {
      const tagged = label.startsWith("tagged:");
      // A template's parts are values, written back with what a template needs escaped; a tagged
      // template's are written as their raw text, which the tag sees (#1303).
      const parts = tagged
        ? (JSON.parse(label.slice("tagged:".length)) as [string | null, string][]).map(
            ([, raw]) => raw,
          )
        : (JSON.parse(label.slice("template:".length)) as string[]).map(templateText);
      const exprs = tagged ? ins.slice(1) : ins;
      let text = `\`${parts[0] ?? ""}`;
      exprs.forEach((v, i) => {
        text += `\${${item(v)}}${parts[i + 1] ?? ""}`;
      });
      text += "`";
      return tagged ? `${arg(0)}${text}` : text;
    }
    throw new EmitError(`the operation "${label}" has no TypeScript form`);
  };

  /**
   * A try statement's call as the statement it stands for (#2124): each closure's statements in its
   * block, its result assigned to the call's value. A finalizer's `[1, value]` is the result, as the
   * runtime's primitive gives it, by leaving the statement from its `finally`.
   */
  const tryStatement = (node: DucNode, parts: TryParts): string[] => {
    const name = nameOf(node.outputs[0] as ValueId);
    const result = `${name}$`;
    const block = (c: DucNode, into: string): { params: string[]; lines: string[] } => {
      const closure = c.closure as DucGraph;
      const inner = emitFunction(
        closure,
        `${prefix}${c.id}_`,
        c.inputs.map((v) => ref(v)),
        imports,
        false,
        "Fn_",
        className,
      );
      const lines = [...inner.body];
      if (loweringView(closure).graph.obs.length > 0) {
        const last = /^return ([\s\S]*);$/.exec(lines.pop() ?? "");
        if (last === null) throw new EmitError(`try ${node.id}: a block's result is not its last`);
        lines.push(`${into} = ${last[1]};`);
      }
      return { params: inner.params, lines: lines.map((l) => `  ${l}`) };
    };
    const body = block(parts.body, result);
    const guarded =
      parts.handler === undefined
        ? body.lines
        : (() => {
            const h = block(parts.handler, result);
            return [
              "try {",
              ...body.lines,
              h.params.length > 0 ? `} catch (${h.params[0]}) {` : "} catch {",
              ...h.lines,
              "}",
            ];
          })();
    if (parts.finalizer === undefined)
      return [`let ${result};`, ...guarded, `const ${name} = ${result};`];
    // `break` from a `finally` ends the statement as a return in it ends the primitive's call.
    const done = `${name}$f`;
    const f = block(parts.finalizer, done);
    const exit = `${name}_try`;
    return [
      `let ${result};`,
      `${exit}: try {`,
      ...(parts.handler === undefined ? body.lines : guarded.map((l) => `  ${l}`)),
      "} finally {",
      `  let ${done};`,
      ...f.lines,
      `  if (Array.isArray(${done}) && ${done}[0] === 1) {`,
      `    ${result} = ${done};`,
      `    break ${exit};`,
      "  }",
      "}",
      `const ${name} = ${result};`,
    ];
  };

  /**
   * The statements of one node, the declaration of a value `declaredAs` names written as its
   * variable's (#2348).
   */
  const statementsOf = (node: DucNode): string[] => {
    const lines = nodeStatements(node);
    const out = node.outputs[0] as ValueId | undefined;
    const as = out === undefined ? undefined : declaredAs.get(out);
    if (as === undefined) return lines;
    const head = `const ${nameOf(out as ValueId)} = `;
    // An update of the variable through its temporary (`let r$ = r; r$ *= x; const r = r$;`),
    // written onto the variable: `r *= x;`.
    const v = nameOf(out as ValueId);
    if (
      as === "" &&
      lines.length === 3 &&
      lines[0] === `let ${v}$ = ${v};` &&
      lines[2] === `const ${v} = ${v}$;`
    ) {
      const step = lines[1] as string;
      const at = step.indexOf(`${v}$`);
      if (at >= 0) return [`${step.slice(0, at)}${v}${step.slice(at + v.length + 1)}`];
    }
    const at = lines.findIndex((l) => l.startsWith(head));
    if (at < 0) throw new EmitError(`the value ${out} is not written as a declaration of its own`);
    return lines.map((l, i) =>
      i === at ? `${as === "" ? "" : `${as} `}${l.slice("const ".length)}` : l,
    );
  };
  /** The statements of one node. */
  const nodeStatements = (node: DucNode): string[] => {
    // A parameter's default, its test and its select are written in the parameter.
    if (defaultNodes.has(node.id)) return [];
    const out = node.outputs[0];
    const label = node.label ?? "";
    if (node.kind === "literal-source") {
      if (label === "Uninitialized") return [`let ${nameOf(out as ValueId)};`];
      return [`const ${nameOf(out as ValueId)} = ${render(node)};`];
    }
    if (node.kind === "sel") return [`const ${nameOf(out as ValueId)} = ${render(node)};`];
    if (node.kind !== "op") throw new EmitError(`a ${node.kind} is not a statement`);
    const arg = (i: number): string => ref(node.inputs[i] as ValueId);
    const parts = tries.get(node.id);
    if (parts !== undefined) return tryStatement(node, parts);
    // A require of a module there is not throws what the module's loader throws (#2124).
    const required = requireCall(node);
    if (typeof required === "object")
      return [
        `throw new Error(${JSON.stringify(`Cannot find module '${required.missing}'`)});`,
        ...(out !== undefined ? [`const ${nameOf(out)} = undefined;`] : []),
      ];
    if (label === "throw") return [`throw ${arg(0)};`];
    // A read of a binding outside the atom that nothing uses is the statement `name;`: the read is
    // what it does (it may throw), and lifted again it is that read (test262).
    if (label === "binding" && !readAnywhere.has(out as ValueId)) return [`${arg(0)};`];
    // A module statement's one result: written below, as its declared names.
    if (label.startsWith(DECLARES) || label.startsWith(COMPLETES)) return [];
    // A write to a binding outside the atom: `name = value` (#1276).
    if (label === "binding=") {
      const written = node.outputs[0];
      return [
        `${arg(0)} = ${arg(1)};`,
        ...(written !== undefined ? [`const ${nameOf(written)} = ${arg(1)};`] : []),
      ];
    }
    if (out === undefined) throw new EmitError(`the statement "${label}" has no TypeScript form`);
    const name = nameOf(out);
    if (
      label.startsWith("object:") &&
      objectSlots(JSON.parse(label.slice(7))).some((x) => x.member)
    ) {
      // `{ "k": v, name(..) {..}, get name() {..}, [key]: v }`: a member is written in place (#1276).
      const lines = [`const ${name} = {`];
      for (const slot of objectSlots(JSON.parse(label.slice("object:".length)))) {
        const value = node.inputs[slot.value] as ValueId;
        const key =
          slot.key !== undefined
            ? `[${ref(node.inputs[slot.key] as ValueId)}]`
            : keyText(slot.name as string);
        if (slot.member === undefined) {
          const fn = keyNamed.get(value);
          if (fn !== undefined) {
            const [first, ...rest] = codeLines(fn);
            lines.push(
              `  ${key}: ${first?.line}`,
              ...rest.slice(0, -1).map(({ line, literal }) => (literal ? line : `  ${line}`)),
              "  },",
            );
            continue;
          }
          lines.push(slot.spread ? `  ...${ref(value)},` : `  ${key}: ${ref(value)},`);
          continue;
        }
        const c = producer.get(value);
        if (c?.closure === undefined || !classMembers.has(c.id))
          throw new EmitError(`member ${slot.name} of object ${node.id} is not its own closure`);
        const inner = emitFunction(
          c.closure,
          `${prefix}${c.id}_`,
          c.inputs.map((v) => ref(v)),
          imports,
          false,
          "Fn_",
          className,
        );
        const own = c.label ?? "";
        const mode = `${own.startsWith("async ") ? "async " : ""}${own.endsWith("*") ? "*" : ""}`;
        const head = slot.member === "method" ? `${mode}${key}` : `${slot.member} ${key}`;
        lines.push(
          `  ${head}(${inner.params.join(", ")}) {`,
          ...inner.body.map((l) => `    ${l}`),
          "  },",
        );
      }
      lines.push("};");
      return lines;
    }
    if (label.startsWith("class:")) {
      // `class Self_ { constructor(..) {..} [static] name(..) {..} get name() {..} }`, and the
      // fields and static blocks of #1330. A computed name's key is the input before the member's.
      const members = JSON.parse(label.slice("class:".length)) as [
        string,
        (string | null)?,
        boolean?,
      ][];
      // `class Self_ extends P {`: the parent is the first input (#1276). A class with a name, its
      // own or the one it is given where it is written (`const cls = class {}`), is written with
      // it, so its `name` is that name; its members read it as the class (class-self). Not where a
      // member reads a free name the same, which the class's own name would then hide.
      const own = node.name;
      const memberFree = new Set<string>();
      for (const v of node.inputs) {
        const c = producer.get(v);
        if (c?.closure !== undefined && classMembers.has(c.id)) freeNamesOf(c.closure, memberFree);
      }
      const named = own !== undefined && bindable(own) && !memberFree.has(own);
      const cls = named ? own : "Self_";
      // An anonymous one (`f(class {})`) stays anonymous, its `name` "", as `(0, class {..})`,
      // unless a member reads it as the class, which then needs a name (#1370).
      const readsSelf = (g: DucGraph): boolean =>
        g.nodes.some(
          (n) => n.label === "class-self" || (n.closure !== undefined && readsSelf(n.closure)),
        );
      const selfRead = node.inputs.some((v) => {
        const c = producer.get(v);
        return c?.closure !== undefined && classMembers.has(c.id) && readsSelf(c.closure);
      });
      // Its name is the graph's (#1825): a class that reads itself is written with that name, so a
      // name no binding can give, or none, cannot be written for one.
      if (selfRead && !named)
        throw new EmitError(
          `class ${node.id} reads itself, and its name ${JSON.stringify(own ?? "")} cannot be the binding it reads`,
        );
      const anonymous = own === undefined;
      const byKey = own !== undefined && !named ? namedByKey(own) : undefined;
      const heritage = members[0]?.[0] === "extends" ? ` extends ${arg(0)}` : "";
      const lines = [
        anonymous
          ? `const ${name} = (0, class${heritage} {`
          : byKey !== undefined
            ? `const ${name} = ${byKey.open}class${heritage} {`
            : `const ${name} = class ${cls}${heritage} {`,
      ];
      let at = 0;
      for (const [kind, member, isStatic] of members) {
        if (kind === "extends") {
          at++;
          continue;
        }
        const key =
          kind !== "constructor" && kind !== "block" && member === null
            ? `[${ref(node.inputs[at++] as ValueId)}]`
            : (member ?? "");
        const c = producer.get(node.inputs[at] as ValueId);
        if (c?.closure === undefined || !classMembers.has(c.id))
          throw new EmitError(`member ${at} of class ${node.id} is not its own closure`);
        at++;
        const inner = emitFunction(
          c.closure,
          `${prefix}${c.id}_`,
          c.inputs.map((v) => ref(v)),
          imports,
          false,
          "Fn_",
          cls,
        );
        const body = inner.body.map((l) => `    ${l}`);
        if (kind === "field") {
          // A field with no initializer (`value;`) has a closure with no statements: it is written
          // as it was, not as a call of an empty arrow, which TypeScript types `void` (and then
          // refuses every assignment to the field).
          if (inner.body.every((l) => l.trim() === "")) {
            lines.push(`  ${isStatic === true ? "static " : ""}${key};`);
            continue;
          }
          // An initializer that is one expression is written as it (#2128): it runs with the
          // instance (or the class) as `this` and `super`, as the arrow would. Not one that makes a
          // function or class, whose name would then be the field's, where the arrow's is not.
          const value = fieldValue(inner.body);
          if (value !== undefined) {
            lines.push(`  ${isStatic === true ? "static " : ""}${key} = ${value};`);
            continue;
          }
          // The initializer runs with the instance (or the class) as `this`, as the arrow sees it.
          lines.push(
            `  ${isStatic === true ? "static " : ""}${key} = (() => {`,
            ...body,
            "  })();",
          );
          continue;
        }
        if (kind === "block") {
          lines.push(
            "  static {",
            "    (() => {",
            ...body.map((l) => `  ${l}`),
            "    })();",
            "  }",
          );
          continue;
        }
        // A method's `async` and `*` are in its closure's label.
        const own = c.label ?? "";
        const mode = `${own.startsWith("async ") ? "async " : ""}${own.endsWith("*") ? "*" : ""}`;
        const head =
          kind === "constructor"
            ? "constructor"
            : `${isStatic === true ? "static " : ""}${kind === "method" ? mode : `${kind} `}${key}`;
        lines.push(`  ${head}(${inner.params.join(", ")}) {`);
        for (const line of body) lines.push(line);
        lines.push("  }");
      }
      lines.push(anonymous ? "});" : byKey !== undefined ? `}${byKey.close};` : "};");
      return lines;
    }
    // A try statement's closure is written in its `try` (tryStatement).
    if (tryClosures.has(node.id)) return [];
    if (node.closure !== undefined) {
      const recursive = node.closure.nodes.some((n) => n.label === "function-self");
      const arrow = label === "closure" || label === "async closure";
      // A capture is a value: a loop's carried variable is reassigned, so the closure captures a const
      // of its value where it is made (#1330), as a for loop's header binding is captured per pass.
      const snapshots: string[] = [];
      const captured = node.inputs.map((v, i) => {
        const r = ref(v);
        if (!carriedNames.has(r)) return r;
        snapshots.push(`const ${name}_c${i} = ${r};`);
        return `${name}_c${i}`;
      });
      // A recursive function reads itself by its own name, which is its `name` (#1825): an arrow's
      // is the const it initializes, a function's its own (`function f`). A name no binding can
      // give, or one that would hide a name the function reads, cannot be written so.
      const taken = takenNames.get(imports);
      let self = "Fn_";
      if (recursive) {
        const own = node.name;
        const free = freeNamesOf(node.closure, new Set<string>());
        if (
          own === undefined ||
          !bindable(own) ||
          free.has(own) ||
          (arrow && (taken === undefined || taken.has(own)))
        )
          throw new EmitError(
            `closure ${node.id} reads itself, and its name ${JSON.stringify(own ?? "")} cannot be the binding it reads`,
          );
        if (arrow) taken?.add(own);
        self = own;
      }
      const inner = emitFunction(
        node.closure,
        `${prefix}${node.id}_`,
        captured,
        imports,
        false,
        self,
        className,
      );
      // A function sees its caller's receiver; an arrow sees the enclosing one, as a capture. A
      // function that reads itself is named, `function Fn_(..)`, and reads that name.
      // `async`, and a generator's `*`, are in the label (#1276); a generator is always a function.
      const isAsync = label.startsWith("async ");
      const base = isAsync ? label.slice("async ".length) : label;
      const fn = `${isAsync ? "async " : ""}function${base === "function*" ? "*" : ""}`;
      const params = inner.params.join(", ");
      const head =
        recursive && !arrow
          ? `${fn} ${self}(${params}) {`
          : base === "closure"
            ? `${isAsync ? "async " : ""}(${params}) => {`
            : `${fn} (${params}) {`;
      // Its own name, as written: a function is named by the binding it is made in (`const g =
      // () => ..` makes `g.name` "g"), so it is made in a const of that name, then read by its own.
      // A function its object entry's computed key names is written in that entry (#1825).
      if (node.namedByKey === 1) {
        if (recursive)
          throw new EmitError(`closure ${node.id} reads itself and has no name to read it by`);
        keyNamed.set(
          node.outputs[0] as ValueId,
          [head, ...inner.body.map((l) => `  ${l}`), "}"].join("\n"),
        );
        return snapshots;
      }
      // A probe's emit names where each function was made (`tag`).
      const probe = probeTags.get(imports);
      const tagged = (lines: string[]): string[] =>
        probe === undefined
          ? lines
          : [
              ...lines,
              `Object.defineProperty(${name}, "__yakccNode", { value: ${JSON.stringify(`${probe}:${prefix}${node.id}`)} });`,
            ];
      if (recursive && arrow)
        return tagged([
          ...snapshots,
          `const ${self} = ${head}`,
          ...inner.body.map((l) => `  ${l}`),
          "};",
          `const ${name} = ${self};`,
        ]);
      // A function an object entry's plain key names, read by that entry alone (`{ get: function
      // () {..} }`, TypeScript's export getter), is written in that entry, where ECMAScript names
      // it by the key as the source did (#2348), not made in a const of its name and copied.
      const made = node.outputs[0] as ValueId;
      if (
        !recursive &&
        probe === undefined &&
        node.name !== undefined &&
        plainEntryKey(made) === node.name
      ) {
        keyNamed.set(made, [head, ...inner.body.map((l) => `  ${l}`), "}"].join("\n"));
        return snapshots;
      }
      // The names values and parameters hold.
      const held = new Set<string | undefined>([
        ...(valueNames.get(imports)?.values() ?? []),
        ...(paramNames.get(imports) ?? []),
      ]);
      const own =
        recursive || (node.name !== undefined && held.has(node.name))
          ? undefined
          : closureName(node, taken);
      if (own !== undefined)
        return tagged([
          ...snapshots,
          `const ${own} = ${head}`,
          ...inner.body.map((l) => `  ${l}`),
          "};",
          `const ${name} = ${own};`,
        ]);
      // An anonymous one stays anonymous (#1370): `(0, () => ..)` is not named by the const it
      // initializes, so its `name` is "" as where it is written (`f(() => ..)`).
      if (!recursive && anonymousClosure(node))
        return tagged([
          ...snapshots,
          `const ${name} = (0, ${head}`,
          ...inner.body.map((l) => `  ${l}`),
          "});",
        ]);
      // A function (not an arrow) whose name a value here holds names itself, `function path(..)`,
      // where nothing it reads is that name: the name binds only inside it. It lifts to the same
      // graph as the function made in a const of that name. (A name the file declares is given by a
      // key, below, which a module's statement is then written from.)
      if (
        !recursive &&
        !arrow &&
        node.name !== undefined &&
        held.has(node.name) &&
        bindable(node.name) &&
        !freeNamesOf(node.closure, new Set<string>()).has(node.name)
      ) {
        const named = head.replace(/^(.*function\*?) \(/, `$1 ${node.name}(`);
        return tagged([
          ...snapshots,
          `const ${name} = ${named}`,
          ...inner.body.map((l) => `  ${l}`),
          "};",
        ]);
      }
      // A name no binding here can give it is given by a key (#1825).
      if (!recursive && node.name !== undefined) {
        const byKey = namedByKey(node.name);
        return tagged([
          ...snapshots,
          `const ${name} = ${byKey.open}${head}`,
          ...inner.body.map((l) => `  ${l}`),
          `}${byKey.close};`,
        ]);
      }
      return tagged([
        ...snapshots,
        `const ${name} = ${head}`,
        ...inner.body.map((l) => `  ${l}`),
        "};",
      ]);
    }
    // A reassigned variable is a temporary, and the value's own name is a const: a closure that
    // captures the value then captures a name that is never assigned again.
    const t = `${name}$`;
    if (COMPOUND.has(label))
      return [`let ${t} = ${arg(0)};`, `${t} ${label} ${arg(1)};`, `const ${name} = ${t};`];
    if (label === "++" || label === "--")
      return [`let ${t} = ${arg(0)};`, `${label}${t};`, `const ${name} = ${t};`];
    if (label === "post++" || label === "post--") {
      return [`let ${t} = ${arg(0)};`, `${t}${label.slice(4)};`, `const ${name} = ${t};`];
    }
    if (label.startsWith(".") && label.endsWith("=")) {
      return [
        `let ${t} = ${arg(0)};`,
        `${t}${label.slice(0, -1)} = ${arg(1)};`,
        `const ${name} = ${t};`,
      ];
    }
    if (label === "[]=")
      return [`let ${t} = ${arg(0)};`, `${t}[${arg(1)}] = ${arg(2)};`, `const ${name} = ${t};`];
    return [`const ${name} = ${render(node)};`];
  };

  /**
   * A block's lines, indented once when the function's are written out (`flatten`): indenting each
   * block's lines as it was closed copied every line once per enclosing block (#1652).
   */
  const indent = (lines: Lines): Lines => [{ indented: lines }];
  const nodeIndex = new Map(g.nodes.map((n, i) => [n.id, i] as const));

  // Each set once per node, its first occurrences in order: inline nodes share inputs, and an
  // operator ordered among the heap operations (#1370) reaches the one before it, so walking every
  // path again is exponential in a chain of them.
  const once = (vs: ValueId[]): ValueId[] => [...new Set(vs)];
  const needsMemo = new Map<string, ValueId[]>();
  /** The values a node needs, through the inline nodes it writes. */
  const needs = (node: DucNode): ValueId[] => {
    const hit = needsMemo.get(node.id);
    if (hit !== undefined) return hit;
    const out = once(
      [...node.inputs, ...(after.get(node.id) ?? [])].flatMap((v) => {
        const p = producer.get(v);
        // A class needs what its members capture. A heap-ordered inline value (a spread) is still
        // needed itself: the statement that writes it is where it is made.
        if (p === undefined || !(inline.has(p.id) || classMembers.has(p.id))) return [v];
        return heapOrdered(p) ? [v, ...needs(p)] : needs(p);
      }),
    );
    needsMemo.set(node.id, out);
    return out;
  };
  /**
   * A node ordered among the heap operations: its place is structure (#1285). Also one a later
   * operation is ordered after: an arm of a short circuit written inline (`a && v * 3` converts `v`,
   * which may run code a later read must follow, #2398).
   */
  const orderedUpon = new Set<ValueId>([...after.values()].flat());
  const heapOrdered = (n: DucNode): boolean =>
    isHeapLabel(n.label ?? "") ||
    (after.get(n.id)?.length ?? 0) > 0 ||
    n.outputs.some((v) => orderedUpon.has(v));
  /**
   * The values of the heap-ordered inline nodes a node writes (a spread), through the inline nodes
   * it writes: a statement ordered after one of them comes after the statement that writes it.
   */
  const writtenMemo = new Map<string, ValueId[]>();
  const writtenInline = (node: DucNode): ValueId[] => {
    const hit = writtenMemo.get(node.id);
    if (hit !== undefined) return hit;
    const out = once(
      node.inputs.flatMap((v) => {
        const p = producer.get(v);
        if (p === undefined || !inline.has(p.id)) return [];
        return [...(heapOrdered(p) ? p.outputs : []), ...writtenInline(p)];
      }),
    );
    writtenMemo.set(node.id, out);
    return out;
  };

  /**
   * The region tree, summarized once from the deepest regions up (#1652): each region's first node
   * (by position), whether a throw is inside it, and what its nodes need from outside it (as
   * what it reads, its order after the heap and its branches' conditions). Each scope's branches and loops read these instead of walking
   * their whole subtree, which was quadratic in a state machine's depth of nested ifs (llhttp's,
   * 415 deep).
   */
  const parentOf = (region: string): string | undefined => {
    const cut = region.lastIndexOf("/");
    return cut < 0 ? undefined : region.slice(0, cut);
  };
  const regions = new Set<string>();
  const addPath = (r: string | undefined): void => {
    for (let at = r; at !== undefined && !regions.has(at); at = parentOf(at)) regions.add(at);
  };
  for (const n of g.nodes) addPath(n.region);
  for (const b of branches) {
    addPath(sidePath(b, "t"));
    addPath(sidePath(b, "e"));
  }
  for (const loop of loops) addPath(bodyPathOf(loop));
  const children = new Map<string, string[]>();
  for (const r of regions) {
    const up = parentOf(r);
    if (up === undefined) continue;
    const list = children.get(up);
    if (list === undefined) children.set(up, [r]);
    else list.push(r);
  }
  // Each region numbered in a walk of the tree, and each value by the number of the region it is
  // made in: whether a value is made inside a region is then two comparisons of numbers. (A region
  // is a path as long as it is deep, and each node holds its own copy: looked up, or compared, it
  // costs its length, and a state machine's regions are hundreds of segments deep.)
  const enter = new Map<string, number>();
  const leaveAt: number[] = [];
  /** Each region's parent, by number; -1 under the top level. */
  const parentAt: number[] = [];
  const postOrder: string[] = [];
  {
    let clock = 0;
    for (const root of [...regions].filter((r) => parentOf(r) === undefined)) {
      const stack: { region: string; at: number; next: number }[] = [];
      const open = (region: string): void => {
        enter.set(region, clock);
        parentAt[clock] = stack.length > 0 ? (stack[stack.length - 1]?.at as number) : -1;
        stack.push({ region, at: clock, next: 0 });
        clock++;
      };
      open(root);
      while (stack.length > 0) {
        const top = stack[stack.length - 1] as { region: string; at: number; next: number };
        const child = children.get(top.region)?.[top.next++];
        if (child !== undefined) {
          open(child);
          continue;
        }
        stack.pop();
        leaveAt[top.at] = clock++;
        postOrder.push(top.region);
      }
    }
  }
  /** Each region's regions directly under it, by number, in the walk's order (increasing). */
  const childrenAt = new Map<number, number[]>();
  for (const [r, list] of children) {
    childrenAt.set(
      enter.get(r) as number,
      list.map((c) => enter.get(c) as number).sort((a, b) => a - b),
    );
  }
  /** The top level's regions, by number, in increasing order. */
  const rootsAt = [...regions]
    .filter((r) => parentOf(r) === undefined)
    .map((r) => enter.get(r) as number)
    .sort((a, b) => a - b);
  /** The region directly under `outer` (by number, -1 for the top level) that holds `at`. */
  const childHolding = (outer: number, at: number): number | undefined => {
    const list = outer < 0 ? rootsAt : (childrenAt.get(outer) ?? []);
    let lo = 0;
    let hi = list.length - 1;
    let found: number | undefined;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((list[mid] as number) <= at) {
        found = list[mid];
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found !== undefined && at <= (leaveAt[found] as number) ? found : undefined;
  };
  /** A region's number; -1 for the function's top level. */
  const regionAt = (region: string | undefined): number =>
    region === undefined ? -1 : (enter.get(region) ?? -1);
  const valueAt = new Map<ValueId, number>();
  for (const n of g.nodes) {
    const at = regionAt(n.region);
    for (const v of n.outputs) valueAt.set(v, at);
  }
  /** Whether a value is made inside a region (by number), its regions under it included. */
  const madeIn = (region: number, v: ValueId): boolean => {
    const a = valueAt.get(v);
    if (a === undefined || a < 0 || region < 0) return false;
    return region <= a && (leaveAt[a] as number) <= (leaveAt[region] as number);
  };
  /** Whether a region is under another (under the function's top level, -1, any region is). */
  const strictlyIn = (outer: number, region: number): boolean => {
    if (region < 0) return false;
    if (outer < 0) return true;
    return outer < region && (leaveAt[region] as number) < (leaveAt[outer] as number);
  };
  /** Whether a value made in region `at` (by number) is inside a region, its regions included. */
  const madeAtIn = (region: number, at: number): boolean =>
    at >= 0 &&
    region >= 0 &&
    region <= at &&
    (leaveAt[at] as number) <= (leaveAt[region] as number);
  interface RegionSummary {
    first: number;
    throws: boolean;
    /**
     * What it needs from outside it that its scope's items can make (or a statement writes
     * inline), each with the number of the region it is made in.
     */
    needs: Map<ValueId, number>;
  }
  /**
   * The values a statement may list as its own though they are made above it: the heap-ordered
   * inline nodes it writes (`writtenInline`). (The inline nodes are all known by now.)
   */
  const writable = new Set(
    g.nodes.filter((n) => inline.has(n.id) && heapOrdered(n)).flatMap((n) => n.outputs),
  );
  const summaries = new Map<string, RegionSummary>();
  {
    const needsAt = new Map<number, Map<ValueId, number>>();
    const add = (at: number, v: ValueId, made: number): void => {
      const needs = needsAt.get(at);
      if (needs === undefined) needsAt.set(at, new Map([[v, made]]));
      else if (!needs.has(v)) needs.set(v, made);
    };
    // A value read in region `x` is needed from outside each region on the way up from `x` to the
    // region where the paths of the reader and the maker meet. Only the region just under that
    // one can order anything by it (its scope holds the item that makes it); the regions further
    // down are under scopes where none does, unless a statement there writes it inline. So it is
    // needed there only, and on the whole way up for a value written inline: a state machine's
    // values are read hundreds of ifs below where they are made (#1652).
    // Each region's ancestors 1, 2, 4, ... levels up (-1 past the top): where two regions' paths
    // meet, in as many steps as the depth has bits (ordering edges reach into earlier ifs).
    const jumps: number[][] = [parentAt.slice()];
    for (let k = 1; 1 << k <= parentAt.length; k++) {
      const half = jumps[k - 1] as number[];
      jumps.push(half.map((a) => (a < 0 ? -1 : (half[a] as number))));
    }
    /** The deepest region holding both `made` and `x` (-1: the top level). */
    const meetOf = (made: number, x: number): number => {
      if (made < 0 || madeAtIn(made, x)) return made;
      let at = made;
      for (let k = jumps.length - 1; k >= 0; k--) {
        const up = (jumps[k] as number[])[at] as number;
        if (up >= 0 && !madeAtIn(up, x)) at = up;
      }
      return parentAt[at] as number;
    };
    const deliver = (x: number, v: ValueId): void => {
      if (x < 0) return;
      const made = valueAt.get(v) ?? -1;
      if (madeAtIn(x, made)) return;
      const under = childHolding(meetOf(made, x), x) as number;
      add(under, v, made);
      if (writable.has(v))
        for (let at = x; at !== under && at >= 0; at = parentAt[at] as number) add(at, v, made);
    };
    for (const n of g.nodes) {
      const x = regionAt(n.region);
      for (const v of n.inputs) deliver(x, v);
      for (const v of after.get(n.id) ?? []) deliver(x, v);
    }
    // A branch inside tests its condition there: a value from outside it is needed first too
    // (an arrow's default, tested in a side after an early return, #1292).
    for (const b of branches) if (b.within !== undefined) deliver(regionAt(b.within), b.cond);
    for (const r of postOrder) {
      let first = g.nodes.length;
      let throws = false;
      for (const i of byRegion.get(r) ?? []) {
        if (i < first) first = i;
        if ((g.nodes[i] as DucNode).label === "throw") throws = true;
      }
      for (const c of children.get(r) ?? []) {
        const sub = summaries.get(c) as RegionSummary;
        if (sub.first < first) first = sub.first;
        if (sub.throws) throws = true;
      }
      summaries.set(r, { first, throws, needs: needsAt.get(regionAt(r)) ?? new Map() });
    }
  }
  const summaryOf = (region: string): RegionSummary =>
    summaries.get(region) ?? { first: g.nodes.length, throws: false, needs: new Map() };
  /**
   * What the regions' nodes need from outside them all, once each, that an item of the scope they
   * are in (by number) can make: a value made above the scope is made by none of its items (unless
   * a statement there writes it inline), so it orders nothing there, and is left out.
   */
  const neededFrom = (paths: readonly string[], scopeAt: number | undefined): ValueId[] => {
    const ats = paths.map(regionAt);
    const out = new Set<ValueId>();
    paths.forEach((path, k) => {
      for (const [v, made] of summaryOf(path).needs) {
        if (!ats.every((at, j) => j === k || !madeAtIn(at, made))) continue;
        const under =
          scopeAt === undefined || scopeAt < 0 || made === scopeAt || madeAtIn(scopeAt, made);
        if (under || writable.has(v)) out.add(v);
      }
    });
    return [...out];
  };

  const emitBranch = (b: DucBranch): Lines => {
    const only = joinsOf.get(b.id)?.[0];
    if (expressionBranches.has(b.id) && only !== undefined)
      return [`const ${nameOf(only.outputs[0] as ValueId)} = ${render(only)};`];
    const thenPath = sidePath(b, "t");
    const elsePath = sidePath(b, "e");
    const inside = (v: ValueId): boolean => {
      const region = producer.get(v)?.region;
      return isPrefix(thenPath, region) || isPrefix(elsePath, region);
    };
    const joins = joinsOf.get(b.id) ?? [];
    const before: string[] = [];
    const thenAssign: string[] = [];
    const elseAssign: string[] = [];
    const after: string[] = [];
    for (const j of joins) {
      const [cond, t, e] = j.inputs as [ValueId, ValueId, ValueId];
      // The join's variable starts from a value from before the if, so the binding adds no node.
      // When both sides compute theirs, it starts unassigned, and each side assigns it. A free or
      // platform name is not a start: it is read where it is written, and reading one the host does
      // not define throws (`typeof window != "undefined" && … ? window : …`, core-js's global under
      // Node; #2128), so it is read only on its side.
      const outside = (v: ValueId): boolean => {
        if (inside(v)) return false;
        const p = producer.get(v);
        return !(
          p?.kind === "diamond-source" &&
          (p.diamond?.reason === "free-identifier" || p.diamond?.reason === "platform-primitive")
        );
      };
      const start = outside(e) ? e : outside(t) ? t : undefined;
      const out = j.outputs[0] as ValueId;
      const name = nameOf(out);
      // One of a variable's values (#2348): assigned to the variable, which it opens or continues.
      const variable = joinOnto.has(out) || joinOpens.has(out) || joinInto.has(out);
      const temp = variable ? name : `${name}$`;
      if (joinInto.has(out)) {
        if (start !== undefined) before.push(`${temp} = ${ref(start)};`);
      } else if (!joinOnto.has(out))
        before.push(start !== undefined ? `let ${temp} = ${ref(start)};` : `let ${temp};`);
      // (An arm whose value is the variable already holds it.)
      if (t !== start && !(variable && ref(t) === temp)) thenAssign.push(`${temp} = ${ref(t)};`);
      if (e !== start && !(variable && ref(e) === temp)) elseAssign.push(`${temp} = ${ref(e)};`);
      if (!variable) after.push(`const ${name} = ${temp};`);
    }
    const thenScope = emitScope(thenPath);
    const elseScope = emitScope(elsePath);
    // A side that leaves (its last statement a `throw` or a `return`) against one that goes on is
    // written first, on the negated test: the guard clause (`if (!ok) throw …;`). Graph format 9
    // stores the branch on the test itself (#2896, R1), so either way is one graph.
    const leaves = (ls: Lines): boolean => {
      const last = ls[ls.length - 1];
      return typeof last === "string" && /^(?:throw\b|return\b)/.test(last);
    };
    const guard = leaves(elseScope) && !leaves(thenScope);
    const thenLines = [...thenScope, ...thenAssign];
    const elseLines = [...elseScope, ...elseAssign];
    const [first, second] = guard ? [elseLines, thenLines] : [thenLines, elseLines];
    return [
      ...before,
      `if (${guard ? negated(refParts(b.cond).expr) : ref(b.cond)}) {`,
      ...indent(first),
      ...(second.length > 0 ? ["} else {", ...indent(second)] : []),
      "}",
      ...after,
    ];
  };

  /** The names of loops' carried variables: assigned at the end of each pass. */
  const carriedNames = new Set<string>();

  const emitLoop = (loop: DucNode): Lines => {
    const rec = loop.loop as DucLoop;
    const count = rec.carry.length;
    const carried = rec.carry.map((v) => nameOf(v));
    for (const c of carried) carriedNames.add(c);
    const before = carried.map((name, i) => `let ${name} = ${ref(loop.inputs[i] as ValueId)};`);
    const guarded = guardLoops.has(loop.id);
    const header =
      rec.iterate !== undefined
        ? `for ${rec.iterate.of === "async values" ? "await " : ""}(const ${nameOf(rec.iterate.element)} ${rec.iterate.of === "keys" ? "in" : "of"} ${ref(loop.inputs[count] as ValueId)}) {`
        : guarded
          ? "while (true) {"
          : `while (${refParts(rec.cond as ValueId).expr}) {`;
    // An iterating loop's condition stops it before an element's body (#1276).
    const guard =
      rec.iterate !== undefined && rec.cond !== undefined
        ? [`if (${negated(refParts(rec.cond).expr)}) break;`]
        : [];
    // A condition written in the body: what it needs, then the test, then the rest (#1276).
    const body = emitScope(
      bodyPathOf(loop),
      guarded
        ? {
            cond: rec.cond as ValueId,
            line: `if (${negated(refParts(rec.cond as ValueId).expr)}) break;`,
          }
        : undefined,
    );
    // An invariant the body never uses (the condition of a branch left empty, `if (x) {}`) is still
    // read in the body: lifted again, the read is the same invariant (#1292).
    const unused = rec.invariant
      .filter((v) => (consumers.get(v) ?? []).length === 0)
      .map((v) => `${ref(v)};`);
    body.unshift(...unused);
    // A carried value the body never reads (only the header's condition does), whose next value is
    // made outside the body (a constant, an outer value), is assigned as the pass starts, not as it
    // ends (#1292): the same loop, and nothing in the body (a branch that throws, whose join would
    // otherwise take it) can come between. Lifted again, its next value is that value either way.
    const bodyText = flatten(body).join("\n");
    const declaredInBody = (text: string): boolean =>
      new RegExp(`(?:const|let) ${text.replace(/\$/g, "\\$")}\\b`).test(bodyText);
    const nextValues = rec.next.map((v) => ref(v));
    const early = rec.next.map((v, i) => {
      const name = carried[i] as string;
      const value = ref(v);
      const read =
        new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(bodyText) ||
        nextValues.some((other, j) => j !== i && other === name);
      const outside = !/^[\w$]+$/.test(value) || /^\d/.test(value) || !declaredInBody(value);
      return !read && outside && value !== name;
    });
    body.unshift(...rec.next.flatMap((v, i) => (early[i] ? [`${carried[i]} = ${ref(v)};`] : [])));
    // The carries take their next values together: a next value that is another carry's current
    // value is read into a temporary first, before any carry is assigned (#1292).
    // A next value that is the carry's own variable (#2348) is already in it. Not the carry itself,
    // a value no pass changes: its assignment is what makes the variable a carry when lifted again
    // (glob's `_finish`, a `set` the source names, read in a `try` in a `for…in`).
    const late = rec.next.flatMap((v, i) =>
      early[i] || (variables.has(v) && ref(v) === carried[i] && v !== rec.carry[i])
        ? []
        : [[carried[i] as string, ref(v)] as const],
    );
    const lateNames = new Set(late.map(([name]) => name));
    const held = late.filter(([, value]) => lateNames.has(value));
    const next = [
      ...held.map(([name, value]) => `const ${name}$next = ${value};`),
      ...late.map(([name, value]) =>
        lateNames.has(value) ? `${name} = ${name}$next;` : `${name} = ${value};`,
      ),
    ];
    // Tested again after the pass, on the carried values the next pass starts from, so a stop
    // leaves before the next element is pulled (#1330). Only a condition over the carried values
    // alone can be tested there.
    const names = guard.length > 0 ? (guard[0]?.match(/\$[\w$]+/g) ?? []) : [];
    const retest = guard.length > 0 && names.every((name) => carried.includes(name)) ? guard : [];
    const after = loop.outputs.flatMap((v, i) =>
      carriedOut.has(v) ? [] : [`const ${nameOf(v)} = ${carried[i]};`],
    );
    return [...before, header, ...indent([...guard, ...body, ...next, ...retest]), "}", ...after];
  };

  const loopsIn = new Map<string | undefined, DucNode[]>();
  for (const loop of loops) {
    const list = loopsIn.get(loop.region);
    if (list === undefined) loopsIn.set(loop.region, [loop]);
    else list.push(loop);
  }
  const branchesIn = new Map<string | undefined, DucBranch[]>();
  for (const b of branches) {
    const list = branchesIn.get(b.within);
    if (list === undefined) branchesIn.set(b.within, [b]);
    else list.push(b);
  }

  /** The statements of one scope, each after the values it needs. */
  function emitScope(
    scope: string | undefined,
    guard?: { readonly cond: ValueId; readonly line: string },
  ): Lines {
    interface Item {
      readonly first: number;
      /** 0 for a statement, 1 for a branch that may throw, 2 for a throw: each waits for the ones before. */
      readonly last: number;
      readonly produces: readonly ValueId[];
      /** The regions under the scope whose values it makes (a branch's sides, a loop's body). */
      readonly regions?: readonly string[];
      readonly requires: readonly ValueId[];
      readonly lines: () => Lines;
    }
    // (The scope's number: a scope with no region of its own has nothing made under it.)
    const scopeAt = scope === undefined ? -1 : enter.get(scope);
    const items: Item[] = [];
    // (The scope's own nodes, loops and branches by the indexes, in the graph's order: a scan of
    // every one for each scope was quadratic in llhttp's 31,594 branches, #1652.)
    for (const at of byRegion.get(scope) ?? []) {
      const node = g.nodes[at] as DucNode;
      if (owners.has(node.id) || inline.has(node.id) || classMembers.has(node.id)) continue;
      if (
        node.kind === "param-source" ||
        node.kind === "diamond-source" ||
        node.kind === "carry-source" ||
        node.kind === "loop"
      )
        continue;
      items.push({
        first: nodeIndex.get(node.id) as number,
        last: node.label === "throw" ? 2 : 0,
        // What it writes inline is made where it is: a heap token of an inline spread orders what
        // follows after this statement.
        produces: [...node.outputs, ...writtenInline(node)],
        requires: needs(node).filter((v) => !new Set(writtenInline(node)).has(v)),
        lines: () => statementsOf(node),
      });
    }
    for (const loop of loopsIn.get(scope) ?? []) {
      const body = bodyPathOf(loop);
      items.push({
        first: nodeIndex.get(loop.id) as number,
        // A statement ordered after one inside the body comes after the loop: what is made in the
        // body is the loop's (by its region, below).
        produces: loop.outputs,
        regions: [body],
        requires: [
          ...new Set([
            ...loop.inputs,
            ...(after.get(loop.id) ?? []),
            ...neededFrom([body], scopeAt),
          ]),
        ],
        lines: () => emitLoop(loop),
        last: 0,
      });
    }
    for (const b of branchesIn.get(scope) ?? []) {
      if (lazyBranches.has(b.id)) continue;
      const thenPath = sidePath(b, "t");
      const elsePath = sidePath(b, "e");
      const sides = [thenPath, elsePath];
      const joins = joinsOf.get(b.id) ?? [];
      // (What the sides need is from outside them both already.)
      const needed = new Set(neededFrom(sides, scopeAt));
      const requires = [b.cond, ...needed, ...joins.flatMap((n) => n.inputs)];
      // (The region summaries, not a walk of the subtree: a state machine's branch holds most of
      // its graph, and its sides hold the next branch, #1877, #1652.)
      const t = summaryOf(thenPath);
      const e = summaryOf(elsePath);
      const thenAt = regionAt(thenPath);
      const elseAt = regionAt(elsePath);
      items.push({
        first: joins.reduce(
          (m, n) => Math.min(m, nodeIndex.get(n.id) as number),
          Math.min(t.first, e.first),
        ),
        // A side that throws leaves the function: what does not depend on the branch comes first,
        // as it came before the if in the source (the rest of a function is inside its sides).
        last: t.throws || e.throws ? 1 : 0,
        // A statement ordered after one inside a side comes after the branch: what is made in its
        // sides is the branch's (by its region, below).
        produces: joins.flatMap((n) => n.outputs),
        regions: sides,
        requires: [...new Set(requires)].filter(
          (v) => needed.has(v) || (!madeIn(thenAt, v) && !madeIn(elseAt, v)),
        ),
        lines: () => emitBranch(b),
      });
    }
    // A throw ends its scope, so it comes after everything else there.
    items.sort((a, b) => (a.last === b.last ? a.first - b.first : a.last - b.last));
    const madeBy = new Map<ValueId, number>();
    for (const [i, item] of items.entries()) for (const v of item.produces) madeBy.set(v, i);
    const regionItem = new Map<number, number>();
    for (const [i, item] of items.entries())
      for (const r of item.regions ?? []) {
        const at = enter.get(r);
        if (at !== undefined) regionItem.set(at, i);
      }
    /**
     * The item that makes a value: one that lists it, or the branch or loop whose region it is
     * made in (the later, in the items' order, when both: as one map of everything each made).
     */
    const producerItem = (v: ValueId): number | undefined => {
      const listed = madeBy.get(v);
      const region = producer.get(v)?.region;
      if (region === undefined || scopeAt === undefined) return listed;
      if (!strictlyIn(scopeAt, valueAt.get(v) ?? -1)) return listed;
      const child = childHolding(scopeAt, valueAt.get(v) as number);
      const byRegion = child === undefined ? undefined : regionItem.get(child);
      if (byRegion === undefined) return listed;
      return listed === undefined ? byRegion : Math.max(listed, byRegion);
    };
    const lines: Lines = [];
    // With a guard: first the items the condition needs (its cone), then the test, then the rest.
    const cone = new Set<number>();
    if (guard !== undefined) {
      // (A stack of its own: a long chain of producers is deeper than the call stack.)
      const stack: ValueId[] = [guard.cond];
      for (let v = stack.pop(); v !== undefined; v = stack.pop()) {
        const i = producerItem(v);
        if (i === undefined || cone.has(i)) continue;
        cone.add(i);
        for (const r of (items[i] as Item).requires) stack.push(r);
      }
    }
    // Each step takes the first item (items are sorted by rank, then by position) whose required
    // values are all made, among those allowed: a later rank waits while an earlier one can run. A
    // count of each item's unmade producers and a heap of the ready items give it without a scan of
    // every item per step, which was cubic in a state machine's branch (#1877).
    const waiting = items.map(() => 0);
    const dependents = items.map((): number[] => []);
    for (const [i, item] of items.entries()) {
      const producers = new Set<number>();
      for (const v of item.requires) {
        const p = producerItem(v);
        if (p !== undefined) producers.add(p);
      }
      waiting[i] = producers.size;
      for (const p of producers) (dependents[p] as number[]).push(i);
    }
    const done = new Set<number>();
    const schedule = (allowed: (i: number) => boolean): void => {
      const ready = new MinHeap();
      for (const [i, count] of waiting.entries())
        if (count === 0 && !done.has(i) && allowed(i)) ready.push(i);
      for (let next = ready.pop(); next !== undefined; next = ready.pop()) {
        done.add(next);
        for (const d of dependents[next] as number[]) {
          waiting[d] = (waiting[d] as number) - 1;
          if (waiting[d] === 0 && allowed(d)) ready.push(d);
        }
        for (const line of (items[next] as Item).lines()) lines.push(line);
      }
    };
    if (guard !== undefined) {
      schedule((i) => cone.has(i));
      lines.push(guard.line);
    }
    schedule(() => true);
    if (done.size < items.length) throw new EmitError("the graph has a cycle");
    return lines;
  }

  // A free or ambient name that nothing uses is still part of the atom: it is read on its own.
  const used = new Set<ValueId>([...g.obs, ...branches.map((b) => b.cond)]);
  for (const node of g.nodes) for (const v of node.inputs) used.add(v);
  const unread = g.nodes
    .filter((n) => n.kind === "diamond-source" && !used.has(n.outputs[0] as ValueId))
    // `void name;`: `name;` is a read of a binding in its place, which lifts differently (test262).
    .map((n) => `void ${nameOf(n.outputs[0] as ValueId)};`);

  const params = g.nodes
    .filter((n) => n.kind === "param-source" && paramIndex(n.label) >= bound.length)
    .sort((a, b) => paramIndex(a.label) - paramIndex(b.label))
    .map(
      (n) =>
        `${isRestParam(n.label) ? "..." : ""}${nameOf(n.outputs[0] as ValueId)}${isPrimitiveParam(n.label) ? PRIMITIVE_ANNOTATION : ""}${isDefaultedParam(n.label) ? ` = ${defaultOf.get(n.outputs[0] as ValueId) ?? "undefined"}` : ""}`,
    );
  const body = [...unread, ...flatten(emitScope(undefined))];
  if (asModule) {
    // Each declared name is a module-level name, given its value at the end; the statements are in
    // a block, so the emitter's temporaries are not the module's (#1290, #1292).
    // A completion record (#1297) is written as two more module names, before the declared ones:
    // whether the fragment returned, and what (lifted again, they are the record's first inputs).
    const completion = completionOf(g);
    const names =
      completion !== undefined
        ? [RETURNED_NAME, RETURN_VALUE_NAME, ...completion]
        : (declaredNamesOf(g) as string[]);
    const declares = g.nodes.find((n) => n.outputs.includes(g.obs[0] as ValueId)) as DucNode;
    // `default` is not a variable: its value is held by the lowering's own name, exported as default.
    const local = (name: string): string => (name === "default" ? "__yakccExportDefault" : name);
    // A name exported as it is (`export { parse };` of a name the statement does not define, or
    // `export { z };` of an import, #1882) is the free or imported name itself: no module-level
    // name of its own, which would shadow it.
    const itself = (name: string, k: number): boolean => {
      const source = g.nodes.find((n) => n.outputs.includes(declares.inputs[k] as ValueId));
      return (
        source?.kind === "diamond-source" &&
        (source.diamond?.reason === "free-identifier" ||
          source.diamond?.reason === "unlinked-reference") &&
        source.diamond.symbol === name
      );
    };
    // An import exported as it is still needs its import: named, it is imported (nameOf).
    const held = names.flatMap((name, k) => {
      if (!itself(name, k)) return [[name, k] as const];
      nameOf(declares.inputs[k] as ValueId);
      return [];
    });
    // A declared name the statements also read free (a function bound where it stands, read above
    // its declaration) must not be in scope above it: the values are carried out of the block in
    // the lowering's own names and declared after it.
    const readFree = new Set(
      g.nodes.flatMap((n) =>
        n.kind === "diamond-source" && n.diamond?.reason === "free-identifier"
          ? [n.diamond.symbol]
          : [],
      ),
    );
    const after = held.some(([name]) => readFree.has(name)) || selfNamedArrows(g).size > 0;
    // A name declared with no value (`let a;`, its value the lifter's Uninitialized) is given none:
    // its declaration is all of it (#2348).
    const uninitialized = (k: number): boolean => {
      const source = g.nodes.find((n) => n.outputs.includes(declares.inputs[k] as ValueId));
      return source?.kind === "literal-source" && source.label === "Uninitialized";
    };
    const valueless = new Set(
      g.nodes
        .filter(
          (n) =>
            n.kind === "literal-source" &&
            n.label === "Uninitialized" &&
            !after &&
            g.nodes.every((m) =>
              m.inputs.every((v, k) => v !== n.outputs[0] || (m === declares && uninitialized(k))),
            ),
        )
        .map((n) => `let ${nameOf(n.outputs[0] as ValueId)};`),
    );
    const carrier = (name: string, k: number): string =>
      after ? `__yakccDeclared${k}` : local(name);
    return {
      params,
      body: [
        ...(held.length > 0
          ? [`let ${held.map(([name, k]) => carrier(name, k)).join(", ")};`]
          : []),
        "{",
        ...body.filter((l) => !valueless.has(l)).map((l) => `  ${l}`),
        ...held.flatMap(([name, k]) =>
          !after && uninitialized(k) && valueless.size > 0
            ? []
            : [`  ${carrier(name, k)} = ${ref(declares.inputs[k] as ValueId)};`],
        ),
        "}",
        ...(after ? held.map(([name, k]) => `let ${local(name)} = ${carrier(name, k)};`) : []),
        // Every declared name exported, in order: lifted again, the same names in the same order.
        ...names.map((name) =>
          name === "default" ? "export default __yakccExportDefault;" : `export { ${name} };`,
        ),
      ],
    };
  }
  const obs = g.obs[0];
  if (obs !== undefined) body.push(`return ${ref(obs)};`);
  return { params, body };
}
