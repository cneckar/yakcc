/**
 * Tools: yakcc_find_modules, yakcc_get_module — module discovery for a composing model.
 *
 * @decision DEC-MCP-MODULES-001
 * @title Find large modules by a described need; the composing model confirms
 * @status decided (lane:reuse; evidence in bench/B12-need-to-code and bench/B13-module-discovery)
 * @rationale
 *   A composing model describes the capability it needs in one or two sentences (no code, no
 *   examples). yakcc_find_modules returns the top few large modules (graph roots whose
 *   closures do substantial work) with their descriptive names, so the model can read them and
 *   pick one or none; yakcc_get_module returns the picked module's source. The pick is the
 *   decision: B13 measured it right 95% of the time when the module was shown, and "none"
 *   every time it was not, while retrieval scores alone do not separate right from wrong
 *   (B11). So the tool returns no "match" verdict, only ordered candidates and what each costs
 *   to write (closure tokens), which is the saving if it is reused.
 *
 *   Index: the registry's own root catalog (GET /v1/roots, #1657), each exported root searched
 *   by its rendered name (DEC-SHAVE-ROOT-NAMES-001); or, when YAKCC_MODULE_INDEX is set, a
 *   module index built offline by scripts/build-module-index.mjs. Cached for the process. Search: @yakcc/discovery-search's
 *   searchModules (dense + BM25 + reciprocal rank fusion). The query is embedded with the
 *   local provider, which must be the model the index was built with; a mismatch is an error,
 *   not a silent wrong ranking.
 *
 *   Both tools follow DEC-MCP-ERROR-AS-CONTENT-004: errors come back as content, never thrown.
 */

import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import {
  basename as basenamePath,
  dirname as dirnamePath,
  join as joinPath,
  sep as pathSep,
  relative as relativePath,
  resolve as resolvePath,
} from "node:path";
import { fileURLToPath } from "node:url";
import * as vm from "node:vm";
import { type NeedSpec, projectArm, validateNeedSpec } from "@yakcc/contracts";
import {
  type ModuleEntry,
  type ModuleHit,
  type ModuleIndex,
  type TrustLevel,
  type WrittenInsteadNote,
  hostLine,
  moduleSource,
  namedBy,
  parseModuleIndex,
  searchModules,
  trustRank,
} from "@yakcc/discovery-search";
import { type FetchEntry, fetchEntry, recordFetch } from "@yakcc/hooks-base";
import {
  ADAPTER_TRIALS,
  type CheckedRun,
  type Loaded,
  type Run,
  adapt,
  adapterNote,
  asPostcondition,
  asynchronousReason,
  call,
  callChecked,
  callEach,
  callMany,
  loadFunction,
  matchesReturns,
  stripTypes,
  undefinedWrittenAsNull,
  unreadExamples,
  valueKey,
  valueTagged,
  withArgument,
} from "../behavior.js";
import { rootFields } from "../funnel-events.js";
import { type HttpClient, HttpError } from "../http-client.js";
import { distinguish, generateInputs, splitParts } from "./asks.js";
import {
  BINDINGS_PER_ROOT,
  type Binding,
  type BindingValue,
  bindingCall,
  bindingsFromSource,
} from "./bindings.js";
import {
  type ModuleNotice,
  type ModulePart,
  NOTICES_BEGIN,
  NOTICES_END,
  NOTICES_FILE,
  NoticesFileError,
  type RecordedNotice,
  moduleNotice,
  modulePackages,
  noticeEntry,
  noticeHeader,
  rootPackages,
  withNoticeEntries,
} from "./notices.js";
import { machineShapedLine, textShape } from "./text-shape.js";
import type { MCPContent, ToolModule } from "./types.js";
import { type WarmEmitted, runnableKey, runnableText } from "./warm-emit.js";
import { endedPastCap, forkCapped, unrefChild } from "./worker-cap.js";

/**
 * A path with its symbolic links resolved, for one that may not exist yet: its deepest existing
 * ancestor resolved, the rest appended as given.
 */
export function realPathOf(path: string): string {
  const rest: string[] = [];
  let dir = path;
  for (;;) {
    try {
      return joinPath(realpathSync(dir), ...rest);
    } catch {
      const up = dirnamePath(dir);
      if (up === dir) return path;
      rest.unshift(basenamePath(dir));
      dir = up;
    }
  }
}

/**
 * An example call of the need: arguments, and the result or that it throws. With postconditions
 * (#1854) an example may give neither: the postconditions say what the result must be.
 */
export interface ModuleExample {
  readonly args: readonly unknown[];
  readonly returns?: unknown;
  readonly throws?: boolean;
}

/** How a candidate did on the examples. */
export type ExampleRun =
  | {
      readonly executable: false;
      readonly reason: string;
      /** Not run because the call's time budget ran out (#2347): not a failure. */
      readonly notRun?: true;
    }
  | {
      readonly executable: true;
      readonly passed: number;
      readonly total: number;
      /** Passed only behind this boundary adapter (#1854); the caller writes it. */
      readonly adapter?: string;
      /**
       * Passed here and not on another machine (B18 S3; #2346 12-24 19:40): its results depend on
       * the machine's time zone or locale. The reason, as the answer says it.
       */
      readonly zone?: string;
      /** What its code reads of the machine (machineReads), whether or not the examples differed. */
      readonly reads?: readonly string[];
      /** The checks it fails: "examples[i]", "postconditions[j] on examples[i]". */
      readonly failed?: readonly string[];
      /**
       * Where every failed check fails only because the example writes null for an object key
       * the result holds as undefined: those keys (#1667 12-30 19:26), named in the answer.
       */
      readonly undefinedAsNull?: readonly string[];
      /**
       * Set when every check it passed is a `throws` example (#2960 row 4): it throws on what
       * should throw and reproduces nothing else, as an email validator does on a cron need.
       */
      readonly onlyThrows?: true;
    };

/** A candidate the time budget left unrun (#2347): listed as not run, never as failed. */
export const NOT_RUN: ExampleRun = {
  executable: false,
  reason: "not run: the time budget ran out",
  notRun: true,
};

/**
 * The fewest examples a reuse decision rests on (B12: "reuse only on a unique pass of at least
 * two examples"; one example is matched by too much).
 */
export const MIN_EXAMPLES = 2;

/** How many candidates a need-spec search runs before showing the best (#1854). */
export const SPEC_RECALL = 40;

/**
 * How long a search with examples spends, past the prose recall, running roots that fit the
 * examples' arguments, cheapest first (#2024, recall by fit). B22 measured the floor of a narrow
 * need missing from the 40 nearest the prose (copy-flat-record), and validator's isSemVer passing a
 * "plain x.y.z version" need it was never run on. See the README of bench/B22-need-fit for the
 * measured cost.
 */
export const FIT_RECALL_MS = 2_000;

/** How deep the retrieval that orders recall by fit reaches (#2347). */
export const FIT_RECALL_RANKED = 300;

/** How many near misses recall by fit lists beside what passes (#2347). */
export const FIT_NEAR_MISSES = 2;

/**
 * How many of a package's inner roots a search with examples recalls by wording, beside the
 * SPEC_RECALL exported ones (#2024). Apart, so they do not take the exported roots' places: in one
 * pool, B22's rerun lost validator's toDate and lodash's isIndex from the 40.
 */
export const INNER_RECALL = 10;

/** A root's parameters as its source declares them: how many it needs and takes, and their kinds. */
export interface RootSignature {
  /** Parameters without a default, before any rest one. */
  readonly min: number;
  /** All parameters; Infinity with a rest one. */
  readonly max: number;
  /** Each parameter's annotated kind, where the source annotates one this can read. */
  readonly kinds: readonly (ArgKind | undefined)[];
  /**
   * A raised C function's (#2130): its pointers are numbers, so a string or byte argument fits one,
   * passed through the C adapter as an address, with or without its length after it.
   */
  readonly c?: boolean;
}

/** Whether a root was raised from C or C++ (its source file's extension): its pointers are numbers. */
export function isCRoot(e: { readonly sourceFile: string }): boolean {
  return /\.(c|h|cc|cpp|cxx|hpp)$/i.test(e.sourceFile);
}

/** An argument the C adapter copies into the C memory: a string, bytes, or a list of byte values. */
function byteish(v: unknown): boolean {
  return (
    typeof v === "string" ||
    (v !== null && typeof v === "object" && "$bytes" in v) ||
    (Array.isArray(v) &&
      v.length > 0 &&
      v.every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 256))
  );
}

/** Whether a C root's signature takes an example's arguments, through the C adapter. */
function cFits(sig: RootSignature, args: readonly unknown[]): boolean {
  const n = args.length;
  const expanded = n + args.filter(byteish).length;
  const count = (k: number) => k >= sig.min && k <= sig.max;
  return (
    (count(n) || count(expanded)) &&
    args.every((v) => byteish(v) || kindFits("bigint", v) || kindFits("number", v))
  );
}

/** The kinds an example's argument and an annotated parameter are compared by. */
export type ArgKind = "string" | "number" | "boolean" | "bigint" | "array" | "object" | "function";

/** An example argument's kind (null is an object's, as an annotation `object` would not admit). */
export function argKind(v: unknown): ArgKind | undefined {
  if (Array.isArray(v)) return "array";
  if (v === null || v === undefined) return undefined;
  const t = typeof v;
  return t === "string" || t === "number" || t === "boolean" || t === "bigint" || t === "function"
    ? t
    : t === "object"
      ? "object"
      : undefined;
}

/**
 * The signature of the function named `name` in a root's source: a declaration, a `const`/`let`/
 * `var` bound to a function or arrow, or a file's `module.exports = function`; null when the source
 * defines no such function this can read.
 */
export async function rootSignature(source: string, name: string): Promise<RootSignature | null> {
  const { ts } = await import("ts-morph");
  const file = ts.createSourceFile("root.ts", source, ts.ScriptTarget.Latest, true);
  type Fn = import("ts-morph").ts.SignatureDeclarationBase;
  let found: Fn | undefined;
  const isFn = (n: import("ts-morph").ts.Node | undefined): n is Fn & import("ts-morph").ts.Node =>
    n !== undefined && (ts.isFunctionExpression(n) || ts.isArrowFunction(n));
  for (const st of file.statements) {
    if (found) break;
    if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body) found = st;
    else if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === name && isFn(d.initializer))
          found = d.initializer;
      }
    else if (
      ts.isExpressionStatement(st) &&
      ts.isBinaryExpression(st.expression) &&
      st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      st.expression.left.getText(file) === "module.exports" &&
      isFn(st.expression.right)
    )
      found = st.expression.right;
  }
  if (!found) return null;
  const kindOf = (t: import("ts-morph").ts.TypeNode | undefined): ArgKind | undefined => {
    if (t === undefined) return undefined;
    switch (t.kind) {
      case ts.SyntaxKind.StringKeyword:
        return "string";
      case ts.SyntaxKind.NumberKeyword:
        return "number";
      case ts.SyntaxKind.BooleanKeyword:
        return "boolean";
      case ts.SyntaxKind.BigIntKeyword:
        return "bigint";
      default:
        // `readonly string[]` and `(string)` are the type inside them (#2024: hooks-base's
        // isShallowAllowed took a string for its `readonly string[]` and passed by accident).
        if (ts.isTypeOperatorNode(t) || ts.isParenthesizedTypeNode(t)) return kindOf(t.type);
        if (ts.isArrayTypeNode(t) || ts.isTupleTypeNode(t)) return "array";
        if (ts.isFunctionTypeNode(t)) return "function";
        if (ts.isTypeLiteralNode(t)) return "object";
        if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName)) {
          const n = t.typeName.text;
          if (n === "Array" || n === "ReadonlyArray") return "array";
          // An example's Date, Map or byte array is a tagged object ({ $date: … }).
          if (n === "Date" || n === "Map" || n === "Set" || n === "Record") return "object";
        }
        return undefined;
    }
  };
  let min = 0;
  let max = 0;
  const kinds: (ArgKind | undefined)[] = [];
  let optionalSeen = false;
  for (const p of found.parameters) {
    if (p.dotDotDotToken) {
      max = Number.POSITIVE_INFINITY;
      break;
    }
    max++;
    kinds.push(kindOf(p.type));
    if (p.initializer !== undefined || p.questionToken !== undefined) optionalSeen = true;
    else if (!optionalSeen) min = max;
  }
  return { min, max, kinds };
}

/**
 * Whether a signature fits every example's arguments (#2024): their count is within what it needs
 * and takes, and no argument is of another kind than its parameter's annotation.
 */
export function fitsExamples(sig: RootSignature, examples: readonly ModuleExample[]): boolean {
  if (sig.c === true) return examples.every((e) => cFits(sig, e.args));
  return examples.every(
    (e) =>
      e.args.length >= sig.min &&
      e.args.length <= sig.max &&
      e.args.every((v, i) => kindFits(sig.kinds[i], v)),
  );
}

/**
 * Whether an example's argument is of its parameter's kind. A `bigint` parameter takes an integer
 * too, through the bigint adapter (#2130 ask 5: a raised C function's 64-bit integers).
 */
function kindFits(want: ArgKind | undefined, v: unknown): boolean {
  const got = argKind(v);
  return (
    want === undefined ||
    got === undefined ||
    want === got ||
    (want === "bigint" && typeof v === "number" && Number.isInteger(v))
  );
}

/**
 * Whether no argument contradicts its parameter's annotated kind, in the examples' order or with
 * the first two swapped (the swap adapter's order). The count is not checked: a root recalled by
 * wording may take what an adapter or a default gives it. A root whose annotations every order
 * contradicts is called outside its contract, and can pass by accident (#2024: the seed's
 * isShallowAllowed took "dot" for its `readonly string[]` and matched each letter).
 */
export function kindsAdmit(sig: RootSignature, examples: readonly ModuleExample[]): boolean {
  if (sig.c === true)
    return examples.every((e) => cFits({ ...sig, min: 0, max: Number.POSITIVE_INFINITY }, e.args));
  const admits = (order: (args: readonly unknown[]) => readonly unknown[]) =>
    examples.every((e) => order(e.args).every((v, i) => kindFits(sig.kinds[i], v)));
  return admits((a) => a) || admits((a) => (a.length < 2 ? a : [a[1], a[0], ...a.slice(2)]));
}

/**
 * Of the candidates that reproduce every example, those a decision sets aside for a package's inner
 * root (#2024). An inner root that passes yields to an exported root of its package that passes at
 * fit ≤ 2 (a closure at most twice its size): the public entry is used. Otherwise the exported roots
 * of its package that pass and call it are set aside: they are it with more around it (ms's export,
 * 5, over its inner parse, 1). Except an exported root that calls several inner roots that pass:
 * it chooses among them, and they are set aside. Returns the ids to leave out of the decision.
 */
export function innerSetAside(passing: readonly ModuleEntry[]): {
  readonly drop: ReadonlySet<string>;
} {
  const drop = new Set<string>();
  const inners = passing.filter((e) => e.inner === true);
  for (const inner of inners) {
    const size = inner.closure.length;
    const exported = passing.filter((e) => e.inner !== true && e.pkg === inner.pkg);
    if (exported.some((e) => e.closure.length <= 2 * size)) {
      drop.add(inner.id);
      continue;
    }
    for (const e of exported.filter((x) => x.closure.includes(inner.id))) {
      // An exported root that calls more than one inner root that passes chooses among them
      // (fastest-levenshtein's distance: myers_32 up to 32 characters, myers_x past them), so each
      // alone is right on part of the inputs only: the entry point is kept, they are set aside.
      if (inners.filter((i) => e.closure.includes(i.id)).length > 1) drop.add(inner.id);
      else drop.add(e.id);
    }
  }
  return { drop };
}

/**
 * The names a closure's source reads but does not define (#1658): a shaved root's closure holds its
 * definitions, not module-level values bound by `require` or `import`, and code that reaches one
 * fails inside, where a `try` can turn the failure into an ordinary result. Run so, a correct
 * candidate looks wrong. Any declaration counts as defining its name everywhere, so this can only
 * under-report.
 */
export async function undefinedNames(source: string): Promise<string[]> {
  const { ts } = await import("ts-morph");
  const vm = await import("node:vm");
  const builtins = new Set(
    vm.runInNewContext("Object.getOwnPropertyNames(globalThis)") as string[],
  );
  for (const n of ["undefined", "arguments", "globalThis", "this"]) builtins.add(n);
  const file = ts.createSourceFile("closure.ts", source, ts.ScriptTarget.Latest, true);
  const declared = new Set<string>();
  const used = new Set<string>();
  const declare = (name: import("ts-morph").ts.BindingName | undefined): void => {
    if (name === undefined) return;
    if (ts.isIdentifier(name)) declared.add(name.text);
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) declare(el.name);
  };
  const visit = (n: import("ts-morph").ts.Node): void => {
    if (
      (ts.isFunctionDeclaration(n) ||
        ts.isClassDeclaration(n) ||
        ts.isFunctionExpression(n) ||
        ts.isClassExpression(n)) &&
      n.name !== undefined
    )
      declared.add(n.name.text);
    if (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) declare(n.name);
    if (ts.isCatchClause(n) && n.variableDeclaration !== undefined)
      declare(n.variableDeclaration.name);
    if (ts.isImportDeclaration(n))
      n.importClause?.forEachChild((c) =>
        c.forEachChild((d) => ts.isIdentifier(d) && declared.add(d.text)),
      );
    if (ts.isIdentifier(n)) {
      const p = n.parent;
      const isName =
        (ts.isPropertyAccessExpression(p) && p.name === n) ||
        ((ts.isPropertyAssignment(p) ||
          ts.isMethodDeclaration(p) ||
          ts.isPropertyDeclaration(p) ||
          ts.isGetAccessorDeclaration(p) ||
          ts.isSetAccessorDeclaration(p) ||
          ts.isPropertySignature(p)) &&
          p.name === n) ||
        (ts.isBindingElement(p) && p.propertyName === n) ||
        ts.isLabeledStatement(p) ||
        ts.isBreakOrContinueStatement(p) ||
        ts.isTypeReferenceNode(p) ||
        ts.isQualifiedName(p) ||
        ts.isTypeAliasDeclaration(p) ||
        ts.isInterfaceDeclaration(p) ||
        ts.isTypeParameterDeclaration(p) ||
        ts.isExpressionWithTypeArguments(p) ||
        ts.isMetaProperty(p);
      if (!isName) used.add(n.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return [...used].filter((n) => !declared.has(n) && !builtins.has(n)).sort();
}

/** Run a module's root on the examples, in the sandbox (no host globals, a time limit per call). */
export function runModuleExamples(
  source: string,
  name: string,
  examples: readonly ModuleExample[],
  postconditions: readonly string[] = [],
): ExampleRun {
  let loaded: Loaded;
  try {
    loaded = loadFunction(source, name);
  } catch (err) {
    return { executable: false, reason: err instanceof Error ? err.message : String(err) };
  }
  return runWithAdapters(loaded, examples, postconditions);
}

/**
 * Run an already loaded function on the examples. Each example is one check (its result, or that
 * it throws); each postcondition is one more check on every example that does not throw (#1854).
 */
export function runLoadedExamples(
  loaded: Loaded,
  examples: readonly ModuleExample[],
  postconditions: readonly string[] = [],
  /**
   * Stop once this many checks have failed (#2347): for a trial whose result is used only when
   * every check passes, or shown only as a near miss (an adapter, a bound argument). The run it
   * returns then fails, as the whole would. Unset: every example is run.
   */
  maxFailures = Number.POSITIVE_INFINITY,
  /** The examples' calls, already made (callEach), when there are no postconditions. */
  made?: readonly Run[],
): ExampleRun {
  let passed = 0;
  let total = 0;
  // Checks passed other than `throws` examples (#2960 row 4).
  let passedOther = 0;
  const failed: string[] = [];
  // Failed examples whose only difference is null written for undefined (#1667 12-30 19:26).
  const nullKeys = new Set<string>();
  let failedOnNullOnly = 0;
  let failedReturns = 0;
  const noteNull = (run: Run | CheckedRun, expected: unknown): void => {
    failedReturns++;
    if (!run.ok || run.value === undefined || !(JSON.stringify(expected) ?? "").includes("null"))
      return;
    const paths = undefinedWrittenAsNull(run.value, valueTagged(expected));
    if (paths === null) return;
    failedOnNullOnly++;
    for (const p of paths) nullKeys.add(p);
  };
  // Without postconditions every example is one call: all of them in one sandboxed run (callMany).
  const runs =
    postconditions.length > 0
      ? []
      : (made ??
        callMany(
          loaded,
          examples.map((ex) => ex.args),
        ));
  for (const [i, ex] of examples.entries()) {
    if (failed.length >= maxFailures) break;
    const check = (ok: boolean, label: string, throwsExample = false): void => {
      total++;
      if (ok) {
        passed++;
        if (!throwsExample) passedOther++;
      } else failed.push(label);
    };
    if (ex.throws === true) {
      const run = runs[i] ?? call(loaded, ex.args);
      check(!run.ok && run.error !== "timeout", `examples[${i}]`, true);
      continue;
    }
    const states = "returns" in ex;
    if (postconditions.length === 0) {
      const run = runs[i] ?? call(loaded, ex.args);
      check(matchesReturns(run, ex.returns), `examples[${i}]`);
      if (!matchesReturns(run, ex.returns)) noteNull(run, ex.returns);
      continue;
    }
    const run = callChecked(loaded, ex.args, postconditions);
    if (states) {
      check(matchesReturns(run, ex.returns), `examples[${i}]`);
      if (!matchesReturns(run, ex.returns)) noteNull(run, ex.returns);
    }
    postconditions.forEach((_, j) =>
      check(run.ok && run.holds[j] === true, `postconditions[${j}] on examples[${i}]`),
    );
  }
  return {
    executable: true,
    passed,
    total,
    ...(failed.length > 0 ? { failed } : {}),
    ...(failedReturns > 0 && failedOnNullOnly === failed.length && nullKeys.size > 0
      ? { undefinedAsNull: [...nullKeys] }
      : {}),
    ...(passed > 0 && passed < total && passedOther === 0 ? { onlyThrows: true as const } : {}),
  };
}

/** The most characters of one value a result shows (#2129): enough to read, never a dump. */
export const SHOWN_VALUE_CHARS = 200;

/** How many failing examples a candidate shows what it returned for (#2129). */
export const SHOWN_FAILURES = 3;

/** A call's output key as a model reads it: the value's JSON, cut short when long. */
export function shownKey(key: string): string {
  if (key.startsWith("#")) return "(a value too large to show)";
  return key.length <= SHOWN_VALUE_CHARS ? key : `${key.slice(0, SHOWN_VALUE_CHARS)}…`;
}

/** A plain value as a model reads it, in the same encoding a call's output is shown in. */
export function shownValue(value: unknown): string {
  return shownKey(valueKey(value));
}

/** What a loaded root does on one input, in UTC (#2129): what it returns, or the error it throws. */
export function callShown(
  loaded: Loaded,
  args: readonly unknown[],
):
  | { readonly returns: string; readonly key: string; readonly value?: unknown }
  | { readonly throws: string } {
  const prev = process.env.TZ;
  try {
    process.env.TZ = EXAMPLE_ZONES[0];
    const r = call(loaded, args);
    return r.ok ? { returns: shownKey(r.key), key: r.key, value: r.value } : { throws: r.error };
  } finally {
    // biome-ignore lint/performance/noDelete: assigning undefined would set the string "undefined".
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
}

/** One example a candidate fails, with what it returned beside what was expected (#2129). */
export interface FailureShown {
  readonly example: number;
  readonly args: string;
  readonly expected: string;
  readonly returns?: string;
  readonly throws?: string;
  /** The postconditions it fails on this example, where those are what fails. */
  readonly postconditions?: readonly number[];
}

/**
 * For a candidate that fails checks, what it returned on each failing example (#2129): the first
 * SHOWN_FAILURES, so an expected value that is wrong can be seen as wrong. B16 phase 3b's
 * `coerce-version`: sessions turned down semver's `coerce` on a belief about what it returns that
 * the module's own run would have answered.
 */
export function failuresShown(
  loaded: Loaded,
  examples: readonly ModuleExample[],
  run: ExampleRun | undefined,
): FailureShown[] {
  if (run === undefined || !run.executable || run.failed === undefined) return [];
  const byExample = new Map<number, number[]>();
  for (const label of run.failed) {
    const m = /^(?:postconditions\[(\d+)\] on )?examples\[(\d+)\]$/.exec(label);
    if (m === null) continue;
    const i = Number(m[2]);
    const posts = byExample.get(i) ?? [];
    if (m[1] !== undefined) posts.push(Number(m[1]));
    byExample.set(i, posts);
  }
  const out: FailureShown[] = [];
  for (const [i, posts] of byExample) {
    if (out.length >= SHOWN_FAILURES) break;
    const ex = examples[i];
    if (ex === undefined) continue;
    const got = callShown(loaded, ex.args);
    out.push({
      example: i,
      args: shownKey(JSON.stringify(ex.args) ?? "[]"),
      expected: ex.throws === true ? "throws" : "returns" in ex ? shownValue(ex.returns) : "(any)",
      ...("returns" in got ? { returns: got.returns } : { throws: got.throws }),
      ...(posts.length > 0 ? { postconditions: posts } : {}),
    });
  }
  return out;
}

/**
 * The shape of a call's output, from its comparison key (#2347 (ii), the steward 00:45 UTC 12-28): a
 * string's length and, at each position, its character's class (a hex digit, another letter, or the
 * character itself); a number's sign, integer-ness and count of integer digits; an array's or object's keys and lengths, recursively.
 * Null where nothing can be said: a boolean (any boolean has the shape of any other), a key too long
 * to hold its value, or a value of another kind.
 */
export function shapeOf(key: string): string | null {
  if (key.startsWith("#")) return null;
  let v: unknown;
  try {
    v = JSON.parse(key);
  } catch {
    return null;
  }
  const of = (x: unknown): string | null => {
    if (typeof x === "string")
      return `s:${x.replace(/[0-9a-fA-F]|[g-zG-Z]/g, (c) => (/[0-9a-fA-F]/.test(c) ? "h" : "a"))}`;
    // A number's sign, integer-ness and count of integer digits: a CRC-32 (ten digits) is not the
    // shape of a Roman numeral's value (four at most).
    if (typeof x === "number")
      return Number.isFinite(x)
        ? `${Number.isInteger(x) ? "int" : "num"}:${x < 0 ? "-" : "+"}${String(Math.trunc(Math.abs(x))).length}`
        : null;
    if (x === null) return "null";
    if (Array.isArray(x)) {
      const parts = x.map(of);
      return parts.includes(null) ? null : `[${parts.join(",")}]`;
    }
    if (typeof x === "object") {
      const parts = Object.keys(x as object)
        .sort()
        .map((k) => [k, of((x as Record<string, unknown>)[k])] as const);
      return parts.some(([, t]) => t === null)
        ? null
        : `{${parts.map(([k, t]) => `${JSON.stringify(k)}:${t}`).join(",")}}`;
    }
    return null;
  };
  return of(v);
}

/** A candidate a `check` shows (#2347 (ii)): its contract line and its outputs on the failed examples. */
export interface CheckShown {
  readonly id: string;
  readonly contract: string;
  readonly outputs: readonly {
    readonly args: string;
    readonly expected: string;
    readonly returns: string;
  }[];
}

/** How many candidates a `check` shows. */
export const CHECK_SHOWN = 3;

/**
 * When no candidate reproduces every example (#2347 (ii), approved as `check` at 00:45 UTC 12-28):
 * the candidates that, on every example they fail, return a value of the same shape as the one
 * expected, where a value was expected, without throwing, without returning an argument as it was
 * given, and without one value for expected values that differ. Their outputs are shown beside the session's own, which may be the wrong ones; nothing is
 * decided or fetched. A candidate that fails a postcondition, or fails an example that expects a
 * throw, is not one.
 */
export function checkCandidates(
  ordered: readonly { readonly id: string; readonly contract: string }[],
  runs: ReadonlyMap<string, ExampleRun>,
  loadedById: ReadonlyMap<string, Loaded>,
  examples: readonly ModuleExample[],
): CheckShown[] {
  const shown: CheckShown[] = [];
  for (const { id, contract } of ordered) {
    if (shown.length >= CHECK_SHOWN) break;
    const run = runs.get(id);
    const loaded = loadedById.get(id);
    if (run?.executable !== true || loaded === undefined || run.passed === run.total) continue;
    // A candidate that fails a postcondition fails on more than a value: it is not one.
    if ((run.failed ?? []).some((l) => l.startsWith("postconditions"))) continue;
    const outputs: { args: string; expected: string; returns: string }[] = [];
    let fits = true;
    // Every example, not only the failures the run recorded: a run may stop at its first failure.
    for (const ex of examples) {
      if (ex.throws === true || !("returns" in ex)) {
        // An example that expects a throw: the candidate must throw there too.
        const got = ex.throws === true ? callShown(loaded, ex.args) : undefined;
        if (got !== undefined && !("throws" in got)) {
          fits = false;
          break;
        }
        continue;
      }
      const got = callShown(loaded, ex.args);
      if (!("key" in got)) {
        fits = false;
        break;
      }
      const wantKey = valueKey(ex.returns);
      if (matchesReturns({ ok: true, key: got.key, value: got.value }, ex.returns)) continue;
      const want = shapeOf(wantKey);
      if (want === null || want !== shapeOf(got.key)) {
        fits = false;
        break;
      }
      if (ex.args.some((a) => valueKey(a) === got.key)) {
        fits = false;
        break;
      }
      outputs.push({
        args: shownKey(JSON.stringify(ex.args) ?? "[]"),
        expected: shownValue(ex.returns),
        returns: got.returns,
      });
    }
    // A constant output has the shape of anything: where the expected values differ and the
    // candidate gives one value on all of them, it is not one.
    const constant =
      outputs.length > 1 &&
      new Set(outputs.map((o) => o.expected)).size > 1 &&
      new Set(outputs.map((o) => o.returns)).size === 1;
    // One failed example is a near miss, which has its own line (nearMissLine): a check needs two.
    if (fits && !constant && outputs.length >= 2) shown.push({ id, contract, outputs });
  }
  return shown;
}

/**
 * A run that reproduces all but one of three or more examples (#2347). Its one failure is shown
 * with what the module returned even when claims are not checked: the example a session wrote may
 * be the wrong one, and only the module's own answer shows that.
 */
export function nearMiss(run: ExampleRun | undefined): boolean {
  if (run === undefined || run.executable !== true) return false;
  const total = run.total ?? 0;
  return total >= 3 && run.passed === total - 1 && run.onlyThrows !== true;
}

/** What a `behaviour-differs` claim is answered with (#2129), or why it could not be checked. */
export type ClaimChecked =
  | {
      readonly input: string;
      readonly returns?: string;
      readonly throws?: string;
      readonly expected?: string;
      /** Whether the root returns the expected value on the input, compared as examples are. */
      readonly matches?: boolean;
    }
  | { readonly unchecked: string };

/**
 * Run a root on the input a session says it differs on, and say what it returns there (#2129). The
 * tool settles the claim with the module itself; nothing is asked of the model (#2023's lesson).
 * Loaded as find_modules loads a candidate: the stored module first, else its closure.
 */
export async function checkClaim(
  id: string,
  claim: {
    readonly input: readonly unknown[];
    readonly expected?: unknown;
    readonly hasExpected: boolean;
  },
  http: HttpClient,
  deps: Pick<ModuleToolDeps, "loadIndex" | "loadRunnable"> = defaultModuleDeps,
): Promise<ClaimChecked> {
  let index: ModuleIndex;
  try {
    index = await deps.loadIndex(http);
  } catch {
    return { unchecked: "the module index is unavailable" };
  }
  const entry = index.entries.find((e) => e.id === id);
  if (entry === undefined) return { unchecked: `no module ${id} in the index` };
  let loaded = await deps.loadRunnable?.(entry, http).catch(() => null);
  if (!loaded) {
    const source = await withValueLeaves(
      (moduleSource(index, id) ?? []).map((p) => p.source).join("\n"),
    );
    const asynchronous = asynchronousReason(source);
    if (asynchronous !== null) return { unchecked: asynchronous };
    const missing = await undefinedNames(source).catch(() => [] as string[]);
    if (missing.length > 0)
      return { unchecked: `its closure does not define ${missing.slice(0, 5).join(", ")}` };
    try {
      loaded = loadFunction(source, entry.name);
    } catch (err) {
      return { unchecked: err instanceof Error ? err.message : String(err) };
    }
  }
  const got = callShown(loaded, claim.input);
  return {
    input: shownKey(JSON.stringify(claim.input) ?? "[]"),
    ...("returns" in got ? { returns: got.returns } : { throws: got.throws }),
    ...(claim.hasExpected
      ? {
          expected: shownValue(claim.expected),
          matches:
            "key" in got &&
            matchesReturns({ ok: true, key: got.key, value: got.value }, claim.expected),
        }
      : {}),
  };
}

/**
 * The zones every candidate is run in (B18 S3, r1854c). The sandbox shares the host's zone, so a
 * module that formats in local time (date-fns `formatISO`) reproduced UTC examples on a UTC machine
 * and was decided for a need that asks for UTC everywhere. A candidate is run in UTC, and one that
 * passes there is run again in a zone with a negative, half-hour offset; one whose results change
 * is marked: it is preferred less, and a decision for it says so. It is not ruled out: parseISO
 * reads a string without an offset as local time, which a sort does not care about.
 */
export const EXAMPLE_ZONES = ["UTC", "America/St_Johns"] as const;

/**
 * The locale a candidate that passes is run again in (#2346, steward 12-24 19:40): Turkish, whose
 * numbers group with "." and decimal with ",", whose dates differ from English, and whose
 * `toLocaleUpperCase("i")` is "İ". The sandbox's locale-dependent defaults (`toLocaleString`,
 * `localeCompare`, `toLocaleUpperCase`, `Intl`'s constructors) are given it when called with none.
 */
export const OTHER_LOCALE = "tr-TR";

/**
 * Whether a candidate whose results depend on the machine can be decided "reuse" (#2346, 12-24
 * 19:40: never). `YAKCC_MACHINE_CHECK=off` keeps the old behavior (a caveat, and no locale run), for
 * replaying recorded lookups under both.
 */
export const machineCheckOn = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.YAKCC_MACHINE_CHECK !== "off";

const LOCALE_PATCH = `(function (L) {
  const save = [];
  const wrap = (o, k, mk) => { if (o && typeof o[k] === "function") { save.push([o, k, o[k]]); o[k] = mk(o[k]); } };
  const first = (f) => function (l, ...rest) { return f.call(this, l === undefined ? L : l, ...rest); };
  for (const k of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]) wrap(Date.prototype, k, first);
  wrap(Number.prototype, "toLocaleString", first);
  wrap(Array.prototype, "toLocaleString", first);
  for (const k of ["toLocaleUpperCase", "toLocaleLowerCase"]) wrap(String.prototype, k, first);
  wrap(String.prototype, "localeCompare", (f) => function (t, l, o) { return f.call(this, t, l === undefined ? L : l, o); });
  for (const k of ["DateTimeFormat", "NumberFormat", "Collator", "PluralRules", "RelativeTimeFormat", "ListFormat", "Segmenter"])
    wrap(typeof Intl === "object" ? Intl : undefined, k, (C) => {
      const W = function (l, o) { return new C(l === undefined ? L : l, o); };
      W.prototype = C.prototype;
      W.supportedLocalesOf = C.supportedLocalesOf;
      return W;
    });
  globalThis.__ykLocaleRestore = () => { for (const [o, k, f] of save.reverse()) o[k] = f; };
})`;

/** Run `run` with the sandbox's locale defaults set to `locale`, then restore them. */
function inLocale<T>(loaded: Loaded, locale: string, run: () => T): T {
  vm.runInContext(`${LOCALE_PATCH}(${JSON.stringify(locale)})`, loaded.context);
  try {
    return run();
  } finally {
    vm.runInContext(
      "globalThis.__ykLocaleRestore?.(); delete globalThis.__ykLocaleRestore;",
      loaded.context,
    );
  }
}

/**
 * The top-level statements of `source` that `root` reaches (#2346, steward 22:15 12-24): its own
 * declaration, every top-level declaration a reached statement names, and every statement that
 * declares nothing but names something reached (`Foo.prototype.x = …`), to a fixed point. The
 * code emitted beside a root and never called by it is left out. Where `root` declares nothing at
 * top level, or the source does not parse, the whole source.
 */
export async function reachedSource(source: string, root: string): Promise<string> {
  const { ts } = await import("ts-morph");
  const file = ts.createSourceFile("closure.ts", source, ts.ScriptTarget.Latest, true);
  if ((file as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length) return source;
  type Node = import("ts-morph").ts.Node;
  const statements = [...file.statements];
  const declares = new Map<Node, Set<string>>();
  const byName = new Map<string, Node[]>();
  const bind = (name: import("ts-morph").ts.BindingName, into: Set<string>): void => {
    if (ts.isIdentifier(name)) into.add(name.text);
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bind(el.name, into);
  };
  for (const st of statements) {
    const names = new Set<string>();
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name !== undefined)
      names.add(st.name.text);
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) bind(d.name, names);
    declares.set(st, names);
    for (const n of names) byName.set(n, [...(byName.get(n) ?? []), st]);
  }
  const start = byName.get(root);
  if (start === undefined) return source;
  const named = new Map<Node, Set<string>>();
  for (const st of statements) {
    const ids = new Set<string>();
    const visit = (n: Node): void => {
      if (ts.isIdentifier(n)) ids.add(n.text);
      n.forEachChild(visit);
    };
    visit(st);
    named.set(st, ids);
  }
  const reached = new Set<Node>(start);
  const names = new Set<string>([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const st of statements) {
      if (reached.has(st)) continue;
      const own = declares.get(st) as Set<string>;
      const ids = named.get(st) as Set<string>;
      const needed =
        own.size > 0 ? [...own].some((n) => names.has(n)) : [...ids].some((n) => names.has(n));
      if (!needed) continue;
      reached.add(st);
      grew = true;
    }
    for (const st of reached)
      for (const id of named.get(st) as Set<string>)
        if (byName.has(id) && !names.has(id)) {
          names.add(id);
          grew = true;
        }
  }
  return statements
    .filter((st) => reached.has(st))
    .map((st) => st.getText(file))
    .join("\n");
}

/** The top-level arguments of the call whose `(` is at `open`, as text; undefined if unclosed. */
function callArguments(source: string, open: number): string[] | undefined {
  const args: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let from = open + 1;
  for (let k = open; k < source.length; k++) {
    const c = source[k] as string;
    if (quote !== null) {
      if (c === "\\") k++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        args.push(source.slice(from, k));
        return args.map((a) => a.trim()).filter((a, n) => a !== "" || n > 0);
      }
    } else if (c === "," && depth === 1) {
      args.push(source.slice(from, k));
      from = k + 1;
    }
  }
  return undefined;
}

/**
 * Whether the code reads the host's default locale: a `toLocale*` call, `localeCompare` or an
 * `Intl.*` constructor with no locale named, or with one taken from a variable, which may be
 * `undefined` or `true` (steward 22:15 12-24). A string literal or an array of them names it.
 */
function readsDefaultLocale(source: string): boolean {
  const named = (a: string | undefined): boolean =>
    a !== undefined && /^(?:["'`]|\[\s*["'`])/.test(a);
  for (const m of source.matchAll(/\.(toLocale\w*|localeCompare)\s*\(|\bIntl\.\w+(\s*\()?/g)) {
    const open = m.index + m[0].length - 1;
    if (m[0].startsWith("Intl") && m[2] === undefined) return true;
    const args = callArguments(source, open);
    if (args === undefined) return true;
    const locale = m[1] === "localeCompare" ? args[1] : args[0];
    if (!named(locale)) return true;
  }
  return false;
}

/**
 * What a candidate's code reads of the machine it runs on (#2346, steward 12-24 19:40), from its
 * source: marked in the answer whether or not the examples differed on another machine. Read from
 * the text, so a name in a string can only over-mark. A locale call that names its locale
 * (`Intl.Collator("de")`, `n.toLocaleString("en-US")`, `a.localeCompare(b, "de")`) reads no
 * default (steward 22:15 12-24); one with no locale, or a locale from a variable, does. Pass the
 * source `reachedSource` gives for the root, so code emitted beside it is not counted.
 */
export function machineReads(source: string): string[] {
  const out: string[] = [];
  if (/\bDate\.now\s*\(|\bnew\s+Date\s*\(\s*\)|\bperformance\.now\s*\(/.test(source))
    out.push("the clock");
  if (
    /\bMath\.random\s*\(|\bgetRandomValues\s*\(|\brandomUUID\s*\(|\brandomBytes\s*\(/.test(source)
  )
    out.push("randomness");
  if (
    /\.(?:getHours|getMinutes|getSeconds|getDate|getDay|getMonth|getFullYear|getYear|getTimezoneOffset|setHours|setMinutes|setSeconds|setDate|setMonth|setFullYear|toDateString|toTimeString)\s*\(/.test(
      source,
    )
  )
    out.push("local time");
  if (readsDefaultLocale(source)) out.push("the locale");
  if (
    /\bprocess\.(?:env|platform|arch|cwd)\b|\bnavigator\.\w+|\bos\.(?:platform|homedir|hostname)\s*\(/.test(
      source,
    )
  )
    out.push("the environment");
  return out;
}

/**
 * Run a candidate on the examples in UTC and, when it passes there, in the other zone, then (unless
 * YAKCC_MACHINE_CHECK=off) in the other locale.
 */
export function runInZones(
  loaded: Loaded,
  examples: readonly ModuleExample[],
  postconditions: readonly string[] = [],
  /** Stop once this many checks have failed (runLoadedExamples). */
  maxFailures = Number.POSITIVE_INFINITY,
  /** The examples' calls in UTC, already made (runLoadedExamples). */
  madeInUtc?: readonly Run[],
): ExampleRun {
  const prev = process.env.TZ;
  try {
    process.env.TZ = EXAMPLE_ZONES[0];
    const utc = runLoadedExamples(loaded, examples, postconditions, maxFailures, madeInUtc);
    if (!utc.executable || utc.passed < utc.total) return utc;
    process.env.TZ = EXAMPLE_ZONES[1];
    const other = runLoadedExamples(loaded, examples, postconditions);
    if (!(other.executable && other.passed === other.total))
      return {
        ...utc,
        zone: `its results depend on the machine's time zone: in ${EXAMPLE_ZONES[1]} it reproduces ${other.executable ? other.passed : 0} of ${utc.total} checks`,
      };
    if (!machineCheckOn()) return utc;
    process.env.TZ = EXAMPLE_ZONES[0];
    let local: ExampleRun;
    try {
      local = inLocale(loaded, OTHER_LOCALE, () =>
        runLoadedExamples(loaded, examples, postconditions),
      );
    } catch {
      return utc;
    }
    if (local.executable && local.passed === local.total) return utc;
    return {
      ...utc,
      zone: `its results depend on the machine's locale: with ${OTHER_LOCALE} it reproduces ${local.executable ? local.passed : 0} of ${utc.total} checks`,
    };
  } finally {
    // biome-ignore lint/performance/noDelete: assigning undefined would set the string "undefined".
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
}

/**
 * Run a candidate as it is, and when it does not pass every check, behind each boundary adapter
 * (#1854) until one does. A run that passes only behind an adapter says which.
 */
export function runWithAdapters(
  loaded: Loaded,
  examples: readonly ModuleExample[],
  postconditions: readonly string[] = [],
): ExampleRun {
  const plain = runInZones(loaded, examples, postconditions);
  if (plain.executable && plain.passed === plain.total) return plain;
  // A trial stops at its second failing check: one that passes is used, and one that fails a
  // single check is kept as a near miss to show (never decided), when the run as it is does worse.
  let near: ExampleRun | undefined;
  const trials: { a: (typeof ADAPTER_TRIALS)[number]; l: Loaded }[] = [];
  for (const a of ADAPTER_TRIALS) {
    try {
      trials.push({ a, l: adapt(loaded, a) });
    } catch {
      // An adapter that does not apply to this candidate (a C one for a JavaScript closure).
    }
  }
  // Every trial's calls in UTC in one sandboxed run (callEach, #2347), when there are no
  // postconditions: one timeout watchdog for the candidate, not one per trial.
  let made: Run[][] | undefined;
  if (postconditions.length === 0 && trials.length > 1) {
    const prev = process.env.TZ;
    try {
      process.env.TZ = EXAMPLE_ZONES[0];
      made = callEach(
        trials.map((t) => t.l),
        examples.map((ex) => ex.args),
      );
    } finally {
      // biome-ignore lint/performance/noDelete: assigning undefined would set the string "undefined".
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  }
  for (const [i, { a, l }] of trials.entries()) {
    let r: ExampleRun;
    try {
      r = runInZones(l, examples, postconditions, 2, made?.[i]);
    } catch {
      continue;
    }
    if (r.executable && r.passed === r.total) return { ...r, adapter: adapterNote(a) };
    if (
      near === undefined &&
      plain.executable &&
      r.executable &&
      r.total === plain.total &&
      r.failed?.length === 1 &&
      r.passed > plain.passed
    )
      near = { ...r, adapter: adapterNote(a) };
  }
  return near ?? plain;
}

/**
 * The host APIs a candidate uses that the spec's `effects` do not allow (#1854). A module whose index
 * line says nothing about host APIs is not ruled out by it.
 */
export function outsideEffects(
  host: string | null,
  effects: readonly string[] | undefined,
): string[] {
  if (effects === undefined || host === null || !host.startsWith("uses ")) return [];
  // The index says "time" for any use of Date: it cannot tell a clock read from date arithmetic,
  // so it rules nothing out (B19 S2: specs that said [] for date code ruled out every date module).
  const allowed = new Set(["time", ...effects.map((e) => e.replace(/^node:/, ""))]);
  return host
    .slice("uses ".length)
    .split(/,\s*/)
    .map((u) => u.trim())
    .filter((u) => u.length > 0 && !allowed.has(u.replace(/^node:/, "")));
}

/**
 * The decision the examples support (DEC-V3-DISCOVERY-D4-001, revision 2): reuse a candidate only
 * when it is the one candidate that reproduces every example, and there are at least
 * MIN_EXAMPLES of them. A retrieval score is not a decision (B12: AUROC 0.64).
 */
export function decideByExamples(
  ids: readonly string[],
  runs: ReadonlyMap<string, ExampleRun>,
  exampleCount: number,
  closures: ReadonlyMap<string, readonly string[]> = new Map(),
  named: ReadonlySet<string> = new Set(),
): ReturnType<typeof decideUnchecked> {
  return decideUnchecked(ids, runs, exampleCount, closures, named);
}

function decideUnchecked(
  ids: readonly string[],
  runs: ReadonlyMap<string, ExampleRun>,
  exampleCount: number,
  closures: ReadonlyMap<string, readonly string[]> = new Map(),
  named: ReadonlySet<string> = new Set(),
): {
  readonly decision: "reuse" | "ambiguous" | "none" | "unverified";
  readonly id?: string;
  readonly equivalent?: readonly string[];
  readonly why: string;
  readonly caveat?: string;
  /** For "ambiguous": the candidates that each reproduce every example (#2023). */
  readonly passing?: readonly string[];
} {
  const all = ids.filter((id) => {
    const r = runs.get(id);
    return r?.executable === true && r.passed === r.total;
  });
  // One that does the need as it is beats one that needs an adapter (#1854); one whose results do
  // not depend on the machine's time zone beats one whose do (B18 S3).
  const cost = (id: string): number => {
    const r = runs.get(id);
    return r?.executable === true
      ? (r.zone !== undefined ? 2 : 0) + (r.adapter !== undefined ? 1 : 0)
      : 9;
  };
  const least = Math.min(...all.map(cost));
  const passing = all.filter((id) => cost(id) === least);
  const caveatOf = (id: string): { caveat?: string } => {
    const r = runs.get(id);
    if (r?.executable !== true) return {};
    const notes = [
      ...(r.zone !== undefined ? [r.zone] : []),
      ...(r.reads !== undefined && r.reads.length > 0
        ? [`its code reads ${r.reads.join(", ")}`]
        : []),
    ];
    return notes.length > 0
      ? { caveat: `${notes.join("; ")}. Use it only if that does not matter to your need.` }
      : {};
  };
  if (exampleCount < MIN_EXAMPLES)
    return {
      decision: "unverified",
      why: `${exampleCount} example(s): give at least ${MIN_EXAMPLES} to decide by running`,
    };
  // Those that pass only here are never decided (#2346, steward 12-24 19:40): a module whose answer
  // depends on the machine it runs on is not a reuse on the strength of examples run on ours.
  const zoneOf = (id: string): string | undefined => {
    const r = runs.get(id);
    return r?.executable === true ? r.zone : undefined;
  };
  if (machineCheckOn() && passing.length > 0 && passing.every((id) => zoneOf(id) !== undefined))
    return {
      decision: "unverified",
      why: `${passing.length === 1 ? `${passing[0]} reproduces` : `${passing.length} candidates reproduce`} every example on this machine, but ${zoneOf(passing[0] as string)}. Decide by reading it, or write it yourself`,
    };
  if (passing.length === 1)
    return {
      decision: "reuse",
      id: passing[0] as string,
      why: "the only candidate that reproduces every example",
      ...caveatOf(passing[0] as string),
    };
  // Several pass, and one of them calls every other (#1854): cloneDeep over baseClone, set over
  // baseSet. The outer one is decided. Its defaults are its documented behavior; a spec that
  // does not pin them cannot tell which matter, and the inner one run without them can differ
  // (B19 S2: Haiku's deep-copy specs never checked nested identity, both clones passed, and the
  // inner baseClone, shallow without its flags, was a false reuse 4 times out of 4).
  // Those the need names come first (#1885): "compare two versions" names semver's compare, and
  // compareLoose, which calls it with a flag the need did not ask for, is not decided over it.
  const said = passing.filter((id) => named.has(id));
  if (said.length === 1 && passing.length > 1)
    return {
      decision: "reuse",
      id: said[0] as string,
      equivalent: passing.filter((i) => i !== said[0]),
      ...caveatOf(said[0] as string),
      why: "the need names it, and it reproduces every example",
    };
  const among = said.length > 1 ? said : passing;
  const outer = among.filter((o) =>
    among.every((i) => i === o || (closures.get(o) ?? []).includes(i)),
  );
  if (among.length > 1 && outer.length === 1)
    return {
      decision: "reuse",
      id: outer[0] as string,
      equivalent: passing.filter((i) => i !== outer[0]),
      ...caveatOf(outer[0] as string),
      why: "it calls every other candidate that reproduces every example: the entry point, with its own defaults",
    };
  if (passing.length > 1)
    return {
      decision: "ambiguous",
      passing,
      why: `${passing.length} candidates reproduce every example: give an example that tells them apart`,
    };
  const ran = ids.some((id) => runs.get(id)?.executable === true);
  return ran
    ? { decision: "none", why: "no candidate reproduces every example: write it yourself" }
    : { decision: "unverified", why: "no candidate could be run on the examples" };
}

/**
 * The fixed rule among candidates that each reproduce every example and that nothing tells apart
 * (#2201): the smallest closure, then the most trusted, then the name, then the id.
 */
export function byFixedRule(
  ids: readonly string[],
  entries: readonly {
    readonly id: string;
    readonly name?: string;
    readonly closureTokens?: number;
    readonly trust?: Parameters<typeof trustRank>[0];
  }[],
): string {
  const byId = new Map(entries.map((e) => [e.id, e]));
  return [...ids].sort((x, y) => {
    const a = byId.get(x);
    const b = byId.get(y);
    return (
      (a?.closureTokens ?? Number.MAX_SAFE_INTEGER) -
        (b?.closureTokens ?? Number.MAX_SAFE_INTEGER) ||
      trustRank(a?.trust) - trustRank(b?.trust) ||
      (a?.name ?? "").localeCompare(b?.name ?? "") ||
      x.localeCompare(y)
    );
  })[0] as string;
}

/** How many roots a search tries fixed arguments of (#2022 step 3). */
export const BINDING_ROOTS = 3;

/** A root that reproduces the examples with one more argument fixed to a value its source names. */
export interface BoundPass {
  readonly id: string;
  readonly binding: Binding;
  /** How to call it: `isNumeric(x, {"no_symbols":true})`. */
  readonly call: string;
  /** Checks on the held-out examples it passed, of those run; absent when none were given. */
  readonly heldOut?: { readonly passed: number; readonly total: number };
}

/**
 * Fixed arguments, when no candidate reproduces the examples as called (#2022 step 3,
 * DEC-SPECIALIZE-001): for the first BINDING_ROOTS candidates (in the order given) whose module
 * source names values for the parameter just past the examples' arguments, each value is fixed
 * and the examples run again. A binding passes on every example; with held-out examples, on
 * those too. Values come only from the root's source (bindings.ts), never from the examples.
 */
export async function searchBindings(
  candidates: readonly {
    readonly id: string;
    readonly name: string;
    readonly loaded: Loaded;
    readonly source: string;
  }[],
  examples: readonly ModuleExample[],
  postconditions: readonly string[] = [],
  heldOut: readonly ModuleExample[] = [],
  roots = BINDING_ROOTS,
): Promise<{
  readonly tried: readonly { readonly id: string; readonly bindings: number }[];
  readonly passing: readonly BoundPass[];
  readonly ms: number;
}> {
  const started = Date.now();
  const arity = examples[0]?.args.length ?? 0;
  const tried: { id: string; bindings: number }[] = [];
  const passing: BoundPass[] = [];
  if (examples.length === 0 || examples.some((e) => e.args.length !== arity))
    return { tried, passing, ms: 0 };
  const allPass = (r: ExampleRun): boolean => r.executable && r.passed === r.total;
  for (const c of candidates) {
    if (tried.length >= roots) break;
    const bindings = await bindingsFromSource(c.source, c.name, arity, BINDINGS_PER_ROOT).catch(
      () => [] as Binding[],
    );
    if (bindings.length === 0) continue;
    tried.push({ id: c.id, bindings: bindings.length });
    for (const b of bindings) {
      let bound: Loaded;
      try {
        bound = withArgument(c.loaded, b.position, JSON.stringify(b.value));
      } catch {
        continue;
      }
      if (!allPass(runInZones(bound, examples, postconditions, 1))) continue;
      const pass: BoundPass = { id: c.id, binding: b, call: bindingCall(c.name, arity, b) };
      if (heldOut.length === 0) {
        passing.push(pass);
        continue;
      }
      const h = runInZones(bound, heldOut, postconditions);
      if (allPass(h) && h.executable)
        passing.push({ ...pass, heldOut: { passed: h.passed, total: h.total } });
    }
  }
  return { tried, passing, ms: Date.now() - started };
}

/**
 * The checks every candidate that ran fails, when at least three ran (B18 S3): a check no module
 * in the library passes is more often a wrong spec than a missing module.
 */
export function suspectChecks(runs: ReadonlyMap<string, ExampleRun>): string[] {
  const ran = [...runs.values()].filter(
    (r): r is Extract<ExampleRun, { executable: true }> => r.executable,
  );
  if (ran.length < 3) return [];
  const [first, ...rest] = ran;
  return (first?.failed ?? []).filter((c) => rest.every((r) => r.failed?.includes(c)));
}

/**
 * Prose search orders an entry point ahead of a helper it calls (#1854, B18 S3), the rule the spec
 * search decides by. Prose ranked spell-suggest's `distance` above `closest`, which calls it, and
 * lodash's `baseClone` above `cloneDeep`. Sessions took the first one that fit: correct, but not the
 * module the task needed. A candidate moves to just before the first one ahead of it, of the same
 * trust, that its closure contains; nothing else moves.
 */
export function entryPointsFirst<T>(
  items: readonly T[],
  key: (t: T) => { id: string; closure: readonly string[]; rank: number },
): T[] {
  const out = [...items];
  for (let j = 1; j < out.length; j++) {
    const b = key(out[j] as T);
    const calls = new Set(b.closure.filter((c) => c !== b.id));
    const i = out.findIndex((t, at) => {
      if (at >= j) return false;
      const a = key(t);
      return a.rank === b.rank && calls.has(a.id) && !a.closure.includes(b.id);
    });
    if (i >= 0) out.splice(i, 0, ...out.splice(j, 1));
  }
  return out;
}

/** Whether a value is a list of examples the tool accepts. */
function isExamples(v: unknown): v is ModuleExample[] {
  return (
    Array.isArray(v) &&
    v.length <= 20 &&
    v.every(
      (e) =>
        typeof e === "object" &&
        e !== null &&
        Array.isArray((e as ModuleExample).args) &&
        ("returns" in e || (e as ModuleExample).throws === true),
    )
  );
}

/** What the tools need from their environment; injected in tests. */
export interface ModuleToolDeps {
  /** The module index (cached by the caller if it likes), from the registry the client serves. */
  loadIndex(http: HttpClient): Promise<ModuleIndex>;
  /**
   * The index's entries without its vectors, for a fetch by id, which searches nothing (the steward,
   * #1667 12-27 02:45): the project's catalog read in a fraction of a second, where `loadIndex`
   * embeds every root a shave added before it answers. Absent, a fetch uses `loadIndex`.
   */
  loadCatalog?(http: HttpClient): Promise<ModuleIndex>;
  /**
   * The index build under way, if one is: how many of the catalog's roots are embedded, and about
   * how many seconds are left. A lookup asked meanwhile says so instead of waiting for it (the
   * steward, #1667 12-28 13:40). Absent, or null: no build is running.
   */
  indexBuilding?(): IndexBuilding | null;
  /** Embed a query with the index's model; returns the model id it used. */
  embed(text: string): Promise<{ vector: Float32Array; model: string }>;
  /**
   * The module's root loaded from its stored files (the whole module: its requires within the
   * package, its module-level constants and tables), or null when none are stored (#1705). When the
   * index is the registry server's, the files are the server's, fetched with `http` (#1885).
   */
  loadRunnable?(
    entry: {
      readonly pkg: string;
      readonly sourceFile: string;
      readonly name: string;
    },
    http?: HttpClient,
  ): Promise<Loaded | null>;
  /**
   * What a fetch of `entry` writes, only if it is at hand without emitting (fetchedIfReady): for a
   * lookup's card sizes. Without it, the cards use loadBundle.
   */
  bundleIfReady?(entry: {
    readonly pkg: string;
    readonly sourceFile: string;
    readonly name: string;
  }): string | null;
  /**
   * The emitter's raw text of `entry`, only if at hand (emittedIfReady): what the warm-up made to
   * run it. A fetch writes at most its lines (200 of 200 pinned roots), so a card gives "up to N
   * lines" from it before the fetch's own text exists.
   */
  emittedIfReady?(entry: {
    readonly pkg: string;
    readonly sourceFile: string;
    readonly name: string;
  }): string | null;
  /**
   * The module's root as one self-contained script: for a root the project's registry holds, what
   * `yakcc emit --target ts --strict` writes; otherwise from its stored files (bundleStored), or
   * null when none are stored (#1822).
   */
  loadBundle?(
    entry: {
      readonly pkg: string;
      readonly sourceFile: string;
      readonly name: string;
    },
    http?: HttpClient,
    lang?: "ts" | "js",
  ): Promise<string | null>;
  /**
   * Which text loadBundle last wrote for `entry`, from the project's registry (fetchWritten): the
   * fetch's answer says it. Undefined for a bundle from stored files.
   */
  bundleWritten?(entry: {
    readonly pkg: string;
    readonly sourceFile: string;
    readonly name: string;
  }): FetchWrittenNote | undefined;
  /**
   * Start making the text a fetch of `entry` will write (prepareFetch), for the candidate a lookup
   * decided "reuse": not waited for.
   */
  prepareBundle?(entry: {
    readonly pkg: string;
    readonly sourceFile: string;
    readonly name: string;
  }): void;
  /** A fetch answered not ready (the session's end counts it from the transcript). */
  recordNotReady?(entry: {
    readonly pkg: string;
    readonly sourceFile: string;
    readonly name: string;
  }): void;
  /**
   * The text of the module file a root is defined in, from its stored files (its tables and
   * defaults with it), or null when none are stored: where fixed arguments are read (#2022).
   */
  loadModuleSource?(
    entry: { readonly pkg: string; readonly sourceFile: string },
    http?: HttpClient,
  ): Promise<string | null>;
  /**
   * Derive the specialized root for a root with one argument bound (DEC-SPECIALIZE-001): the
   * root's graph, the argument fixed, reduced and checked against the general root, then stored.
   * Absent, or refused: the answer gives the general root and the call to make (#2022 step 3).
   */
  specialize?(id: string, position: number, value: BindingValue): Promise<SpecializedRoot>;
  /**
   * A package's notice as the project registry recorded it at its shave (#2960 row 6, schema
   * 39): its licence text and copyright lines. Null, or absent, when none was recorded, and the
   * fetched file's header says so.
   */
  loadNotice?(pkg: string): Promise<RecordedNotice | null>;
  /**
   * The packages other than `entry`'s own whose code the bundle loadBundle last made for `entry`
   * carries (the steward's decision 3 on #2960 row 6), each with its notice as recorded at its
   * shave: for a closure emitted from the project's registry, the packages of its other atoms
   * (closurePackages). None for a bundle of the package's stored files, which are its own, or a
   * root the registry server's catalog serves. Absent: the entry's package alone is credited.
   */
  loadPackages?(entry: {
    readonly pkg: string;
    readonly sourceFile: string;
    readonly name: string;
  }): Promise<readonly ModuleNotice[]>;
  /** The project's root, where `into` writes go (default: the working directory). */
  projectRoot?(): string;
  /**
   * Note a module handed over in the project's fetch ledger, so the end of the session can say
   * what became of it (#2031). Absent: nothing is noted.
   */
  recordFetch?(entry: FetchEntry, projectRoot: string): void;
  /** Recall by fit's time budget (default FIT_RECALL_MS); 0 turns it off (#2024). */
  readonly fitBudgetMs?: number;
}

const text = (v: unknown): MCPContent[] => [{ type: "text", text: JSON.stringify(v) }];
const error = (code: string, message: string): MCPContent[] => text({ error: code, message });

/**
 * A search that could not load the embedding model searched nothing (#1667, steward 12-23 12:45):
 * it is said as an error, `embedder_unavailable`, with what to do, never as an index that is
 * missing (which a lookup decides as none) or as no match. Any other failure keeps `code`.
 */
export function searchFailure(code: string, err: unknown): MCPContent[] {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if (e.name === "RegistryUnopenableError")
      return error(
        "registry_unopenable",
        `cannot search: the project's registry could not be opened (${e.message}). Nothing was searched, so this says nothing about whether a module fits. Run \`yakcc init\` again: it says what failed.`,
      );
    if (e.name === "EmbeddingModelUnavailableError")
      return error(
        "embedder_unavailable",
        `cannot search: ${e.message}. Nothing was searched, so this says nothing about whether a module fits. The model is fetched once and kept: search again in a few minutes. Air-gapped, put the model in ~/.yakcc/models first (or the directory YAKCC_MODEL_CACHE names).`,
      );
  }
  return error(code, err instanceof Error ? err.message : String(err));
}

let cachedIndex: Promise<ModuleIndex> | undefined;

/** An index build under way (ModuleToolDeps.indexBuilding). */
export interface IndexBuilding {
  readonly done: number;
  readonly total: number;
  /** About how long until it is built, from its rate so far; at least 1. */
  readonly secondsLeft: number;
}

/** The build loadIndex is running: its catalog's size, the roots embedded and when it began. */
let building: { done: number; total: number; started: number } | null = null;

/** The index build under way, if one is (defaultModuleDeps.indexBuilding). */
export function indexBuilding(now: number = Date.now()): IndexBuilding | null {
  if (building === null) return null;
  const { done, total, started } = building;
  // Before the first root is embedded, 50 ms a root (bge-small, one text at a time, here).
  const perRoot = done > 0 ? (now - started) / done : 50;
  const secondsLeft = Math.max(1, Math.ceil(((total - done) * perRoot) / 1000));
  return { done, total, secondsLeft };
}

/** The project's catalog as an index without vectors (loadCatalog), for the server's life. */
let cachedCatalog: Promise<ModuleIndex> | undefined;

/** How many yakcc_get_module calls are running (fetchesIdle). */
let fetchesRunning = 0;

/**
 * Resolves when no fetch is running, or after `maxMs` whatever: the server's background work (the
 * warm-up's emits, embedding the catalog) yields to a fetch, never waits on one for ever.
 */
async function fetchesIdle(maxMs = 60_000): Promise<void> {
  const until = Date.now() + maxMs;
  while (fetchesRunning > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
}

/**
 * Resolves when no fetch runs and no readable passes are in flight, or after `maxMs` whatever: the
 * warm-up's emits wait for both (preEmitRoots).
 */
async function fetchesAndPassesIdle(maxMs = 600_000): Promise<void> {
  const until = Date.now() + maxMs;
  while ((fetchesRunning > 0 || inFlight.size > 0) && Date.now() < until)
    await new Promise((r) => setTimeout(r, 200));
}

/** cachedIndex once it has resolved (loadCatalog reads it without waiting on one being built). */
let builtIndex: ModuleIndex | undefined;
let cachedEmbedder:
  | Promise<{ embed(t: string): Promise<Float32Array>; modelId: string }>
  | undefined;

/**
 * The examples of the verified written-instead-of links on these entries (#2793 P5 (3)), each an
 * argument list of the given arity, once each: inputs known to tell two atoms apart, which the
 * distinguishing run tries before the generated ones.
 */
export function linkInputs(
  entries: readonly (ModuleEntry | undefined)[],
  arity: number,
): unknown[][] {
  const seen = new Set<string>();
  const out: unknown[][] = [];
  for (const e of entries)
    for (const w of e?.writtenInstead ?? []) {
      if (w.example === undefined || w.example.length !== arity) continue;
      const k = JSON.stringify(w.example);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push([...w.example]);
    }
  return out;
}

/** A root of the registry's catalog, as GET /v1/roots serves it (#1657). */
export interface ServedRoot {
  readonly pkg: string;
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly exported: boolean;
  readonly closureChars: number;
  readonly rendered: string;
  readonly closure: readonly string[];
  readonly source: string;
  /** The serving registry's trust level of the root's graph, when it has one (#1570). */
  readonly trust?: TrustLevel | null;
  /** Catalog ids (`pkg/file#name`) of roots linked equivalent to this one (#1342 ask 4). */
  readonly equivalentTo?: readonly string[];
  /** Of those, the ones timed against this root: this root's time ÷ theirs, by catalog id. */
  readonly speedVs?: Readonly<Record<string, number>>;
  /** The licence the root's package declares, when the registry recorded one (#2130 ask 3). */
  readonly licence?: string | null;
  /** Verified written-instead-of links where this root was the one declined (#2793 P5). */
  readonly writtenInstead?: readonly WrittenInsteadNote[];
}

/**
 * A module index over the registry's root catalog (#1657): one entry per root, searched by
 * its rendered name (DEC-SHAVE-ROOT-NAMES-001), with its closure's sources from the same package.
 * Ids are `<package>/<file>#<name>`.
 */
export async function indexFromRoots(
  roots: readonly ServedRoot[],
  embed: (text: string) => Promise<{ vector: Float32Array; model: string }>,
): Promise<ModuleIndex> {
  const key = (pkg: string, id: string) => `${pkg}/${id}`;
  const sources: Record<string, string> = {};
  for (const r of roots) sources[key(r.pkg, r.id)] = r.source;
  // Every root (#2024): one its package does not export is indexed too, marked inner, for searches
  // that decide by running (B22: ms's inner parse is the floor for a short-duration need).
  const entries = roots;
  const vectors: Float32Array[] = [];
  let model = "";
  // onnxruntime-node runs each inference synchronously in a `process.nextTick`, and every await
  // here resolves on the microtask queue: a whole catalog's embedding never returned to the event
  // loop, so neither a signal nor a JSON-RPC request was handled until it ended. A server ended
  // during it took 7.4 s to go idle and 15 s loaded (Claude Code and the ship gate's `mcpSession`
  // do not wait that long), and a lookup sent during it waited for all of it (lane:c, #1667 12-28).
  let yielded = Date.now();
  for (const r of entries) {
    if (Date.now() - yielded > 50) {
      await new Promise((res) => setImmediate(res));
      yielded = Date.now();
    }
    const e = await embed(r.rendered);
    vectors.push(e.vector);
    model = e.model;
  }
  return {
    version: 1,
    model,
    entries: entries.map((r) => ({
      id: key(r.pkg, r.id),
      pkg: r.pkg,
      sourceFile: r.file,
      name: r.name,
      text: r.rendered,
      closureTokens: Math.round(r.closureChars / 4),
      closure: [key(r.pkg, r.id), ...r.closure.map((c) => key(r.pkg, c))],
      ...(r.exported ? {} : { inner: true as const }),
      ...(r.trust ? { trust: r.trust } : {}),
      ...(r.equivalentTo && r.equivalentTo.length > 0 ? { equivalentTo: r.equivalentTo } : {}),
      ...(r.speedVs && Object.keys(r.speedVs).length > 0 ? { speedVs: r.speedVs } : {}),
      ...(r.licence ? { licence: r.licence } : {}),
      ...(r.writtenInstead && r.writtenInstead.length > 0
        ? { writtenInstead: r.writtenInstead }
        : {}),
    })),
    vectors,
    sources,
  };
}

/**
 * Each shaved package's licence as the registry recorded it (#2130 ask 3): the `licence` of its
 * source rows (schema 34). A package with none recorded is absent.
 */
export async function packageLicences(registry: {
  listSources?(): Promise<readonly { readonly pkg: string; readonly licence?: string | null }[]>;
}): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const s of (await registry.listSources?.()) ?? [])
    if (s.licence && !out.has(s.pkg)) out.set(s.pkg, s.licence);
  return out;
}

/**
 * The roots in the project's registry (projectRegistryPath), as the catalog serves them; none when
 * there is no registry or it cannot be read.
 */
export async function localRoots(): Promise<readonly ServedRoot[]> {
  try {
    const { existsSync } = await import("node:fs");
    const { openRegistry, projectRegistryPath, rootCatalogEntry } = await import("@yakcc/registry");
    const path = projectRegistryPath();
    if (!existsSync(path)) return [];
    let registry: Awaited<ReturnType<typeof openRegistry>>;
    try {
      registry = await openRegistry(path);
    } catch (err) {
      // A registry that is there but cannot be opened (a native module that did not install, a
      // damaged file) is not an empty one (#2346 12-24, steward 10:10): said as an empty catalog,
      // the session was told there was nothing to look up and wrote the code.
      throw new RegistryUnopenableError(path, err);
    }
    try {
      const rows = await registry.listRootNames();
      const licences = await packageLicences(registry);
      const trust =
        (await registry.trustLevelsOf?.(
          rows.flatMap((r) => (r.graphRoot !== null ? [r.graphRoot] : [])),
        )) ?? new Map();
      // Roots linked equivalent (#1342 ask 4, DEC-REGISTRY-EQUIVALENCE-001), as catalog ids.
      const idsOf = new Map<string, string[]>();
      for (const r of rows)
        if (r.graphRoot !== null)
          idsOf.set(r.graphRoot, [...(idsOf.get(r.graphRoot) ?? []), `${r.pkg}/${r.id}`]);
      const linked = new Map<string, string[]>();
      // And, where the pair was timed, this root's time ÷ the other's (what search ranks by).
      const speeds = new Map<string, Record<string, number>>();
      if (registry.listEquivalents)
        for (const g of idsOf.keys()) {
          const links = (await registry.listEquivalents(g)).filter(
            (l) => l.verdict === "equivalent",
          );
          const ids = links.flatMap((l) => idsOf.get(l.b) ?? []);
          if (ids.length > 0) linked.set(g, ids);
          const speed: Record<string, number> = {};
          for (const l of links)
            if (l.timing && l.timing.aMs > 0 && l.timing.bMs > 0)
              for (const id of idsOf.get(l.b) ?? []) speed[id] = l.timing.aMs / l.timing.bMs;
          if (Object.keys(speed).length > 0) speeds.set(g, speed);
        }
      // Verified written-instead-of links where the root was the one declined (#2793 P5): each
      // atom written instead, by catalog id, with the example on which the two differ.
      const insteadOf = new Map<string, WrittenInsteadNote[]>();
      if (registry.listWrittenInsteadOf)
        for (const g of idsOf.keys()) {
          const notes = (await registry.listWrittenInsteadOf(g))
            .filter((l) => l.declinedRoot === g && l.status === "verified")
            .flatMap((l) =>
              (idsOf.get(l.newRoot) ?? []).map((id) => ({
                id,
                reason: l.reason,
                ...(l.example !== undefined ? { example: l.example } : {}),
                ...("declinedOut" in l ? { thisOut: l.declinedOut } : {}),
                ...("newOut" in l ? { thatOut: l.newOut } : {}),
                ...(l.detail !== undefined ? { detail: l.detail } : {}),
              })),
            );
          if (notes.length > 0) insteadOf.set(g, notes);
        }
      return rows.map((r) => {
        const writtenInstead = r.graphRoot !== null ? insteadOf.get(r.graphRoot) : undefined;
        const equivalentTo = r.graphRoot !== null ? linked.get(r.graphRoot) : undefined;
        const speedVs = r.graphRoot !== null ? speeds.get(r.graphRoot) : undefined;
        return {
          ...rootCatalogEntry(r),
          trust: r.graphRoot !== null ? (trust.get(r.graphRoot) ?? null) : null,
          ...(equivalentTo ? { equivalentTo } : {}),
          ...(speedVs ? { speedVs } : {}),
          ...(writtenInstead ? { writtenInstead } : {}),
          ...(licences.has(r.pkg) ? { licence: licences.get(r.pkg) as string } : {}),
        };
      });
    } finally {
      await registry.close();
    }
  } catch (err) {
    if (err instanceof RegistryUnopenableError) throw err;
    return [];
  }
}

/** The project's registry exists but could not be opened; `message` says why. */
export class RegistryUnopenableError extends Error {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(
      ((cause instanceof Error ? cause.message : String(cause)).split("\n")[0] ?? "").slice(0, 300),
      { cause },
    );
    this.name = "RegistryUnopenableError";
  }
}

let cachedBehavior: Promise<import("../behavior.js").BehaviorIndex | null> | undefined;
/** Whether the module index is the registry server's catalog: the project has none (#1885). */
let indexFromServer = false;
const servedBehavior = new Map<string, Promise<import("../behavior.js").BehaviorIndex | null>>();

/**
 * A package's behavior fragment from the registry server (GET /v1/behavior, #1885), as a behavior
 * index; null when what it answers is not one. Rejects as the client does (a 404 is an HttpError).
 */
export async function fetchServedBehavior(
  pkg: string,
  http: HttpClient,
): Promise<import("../behavior.js").BehaviorIndex | null> {
  const f = await http.get<{ entries?: unknown; files?: unknown }>(
    `v1/behavior?pkg=${encodeURIComponent(pkg)}`,
  );
  return Array.isArray(f.entries) &&
    typeof f.files === "object" &&
    f.files !== null &&
    !Array.isArray(f.files)
    ? {
        version: 1,
        entries: f.entries as import("../behavior.js").BehaviorEntry[],
        files: f.files as Record<string, import("../behavior.js").StoredFile>,
      }
    : null;
}

/**
 * The stored module files to run or bundle a package's roots from: the project's, or, when the
 * index is the registry server's, the server's fragment for the package (GET /v1/behavior, #1885),
 * fetched once per package. Null when there are none (a server without the route answers 404).
 */
async function behaviorFor(
  pkg: string,
  http: HttpClient | undefined,
): Promise<import("../behavior.js").BehaviorIndex | null> {
  if (process.env.YAKCC_MODULE_INDEX) return null;
  if (!indexFromServer) {
    cachedBehavior ??= localBehavior();
    return cachedBehavior;
  }
  if (http === undefined) return null;
  let hit = servedBehavior.get(pkg);
  if (hit === undefined) {
    hit = fetchServedBehavior(pkg, http).catch((err) => {
      // A server without the fragment (404) is asked no more; another failure, on the next call.
      if (!(err instanceof HttpError && err.status === 404)) servedBehavior.delete(pkg);
      return null;
    });
    servedBehavior.set(pkg, hit);
  }
  return hit;
}

/**
 * The stored module files `yakcc shave` recorded in the project registry's behavior fragments
 * (DEC-MCP-BEHAVIOR-BUILD-001), merged; null when there are none.
 */
async function localBehavior(): Promise<import("../behavior.js").BehaviorIndex | null> {
  try {
    const { existsSync } = await import("node:fs");
    const { openRegistry, projectRegistryPath } = await import("@yakcc/registry");
    const path = projectRegistryPath();
    if (!existsSync(path)) return null;
    const registry = await openRegistry(path);
    try {
      const fragments = (await registry.listBehavior?.()) ?? [];
      if (fragments.length === 0) return null;
      const { mergeBehavior } = await import("../behavior-build.js");
      return mergeBehavior(fragments);
    } finally {
      await registry.close();
    }
  } catch {
    return null;
  }
}

/**
 * The prompt hook's index (DEC-MCP-PROMPT-SEARCH-001), cached next to the project registry, if it
 * is of exactly these roots; else null. Its key holds its embedding model, and the find tool
 * refuses a query embedded with another (model_mismatch), so a stale model cannot mislead it.
 */
async function promptHookIndex(roots: readonly ServedRoot[]): Promise<ModuleIndex | null> {
  const { existsSync } = await import("node:fs");
  const { projectRegistryPath } = await import("@yakcc/registry");
  const file = joinPath(dirnamePath(projectRegistryPath()), "module-index.cache.json");
  if (!existsSync(file)) return null;
  const { model } = JSON.parse(await readFile(file, "utf8")) as { model?: unknown };
  if (typeof model !== "string") return null;
  const { catalogKey, readCachedIndex } = await import("./prompt-search.js");
  return readCachedIndex(file, catalogKey(roots, model));
}

/**
 * Where the index of a registry server's catalog is kept between starts (#1885):
 * `$XDG_CACHE_HOME/yakcc`, else `~/.cache/yakcc`, as the seed is. One file, keyed by the catalog's
 * rows and the embedding model, so another server's catalog, or a changed one, is built again.
 */
export function servedIndexFile(env: NodeJS.ProcessEnv = process.env): string {
  const base =
    env.XDG_CACHE_HOME !== undefined && env.XDG_CACHE_HOME !== ""
      ? env.XDG_CACHE_HOME
      : joinPath(homedir(), ".cache");
  return joinPath(base, "yakcc", "served-module-index.json");
}

async function servedIndex(roots: readonly ServedRoot[]): Promise<ModuleIndex | null> {
  const file = servedIndexFile();
  const { existsSync } = await import("node:fs");
  if (!existsSync(file)) return null;
  const { model } = JSON.parse(await readFile(file, "utf8")) as { model?: unknown };
  if (typeof model !== "string") return null;
  const { catalogKey, readCachedIndex } = await import("./prompt-search.js");
  return readCachedIndex(file, catalogKey(roots, model));
}

/** The project's last cached index as text → vector, with its model; null when there is none. */
async function priorProjectVectors(): Promise<{
  model: string;
  byText: Map<string, Float32Array>;
} | null> {
  const { existsSync } = await import("node:fs");
  const { projectRegistryPath } = await import("@yakcc/registry");
  const file = joinPath(dirnamePath(projectRegistryPath()), "module-index.cache.json");
  if (!existsSync(file)) return null;
  const o = JSON.parse(await readFile(file, "utf8")) as {
    model?: unknown;
    entries?: { text?: unknown }[];
    vectors?: number[][];
  };
  if (typeof o.model !== "string" || !Array.isArray(o.entries) || !Array.isArray(o.vectors))
    return null;
  const byText = new Map<string, Float32Array>();
  o.entries.forEach((e, i) => {
    const v = o.vectors?.[i];
    if (typeof e.text === "string" && Array.isArray(v)) byText.set(e.text, Float32Array.from(v));
  });
  return { model: o.model, byText };
}

/**
 * The index built of the project's own catalog, kept where promptHookIndex reads it, under the
 * same key (the catalog's rows and the embedding model), so the next server starts from it.
 */
async function saveProjectIndex(roots: readonly ServedRoot[], index: ModuleIndex): Promise<void> {
  const { projectRegistryPath } = await import("@yakcc/registry");
  const file = joinPath(dirnamePath(projectRegistryPath()), "module-index.cache.json");
  const { catalogKey, writeCachedIndex } = await import("./prompt-search.js");
  writeCachedIndex(file, catalogKey(roots, index.model), index);
}

async function saveServedIndex(roots: readonly ServedRoot[], index: ModuleIndex): Promise<void> {
  const file = servedIndexFile();
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dirnamePath(file), { recursive: true });
  const { catalogKey, writeCachedIndex } = await import("./prompt-search.js");
  writeCachedIndex(file, catalogKey(roots, index.model), index);
}

/**
 * The production dependencies: the index at YAKCC_MODULE_INDEX when it is set; else the project
 * registry's root catalog (#1658), else the registry server's (GET /v1/roots, #1657); the local
 * embedding provider.
 */
/**
 * A root with no stored module files, emitted from the project's registry (#2130 ask 5): its
 * closure collected by its links (as `yakcc emit` does) and lowered to TypeScript, with the C value
 * leaves it calls. A raised C library's roots are offered this way. Its exports are plain
 * declarations, as a bundle's are. Null where the closure cannot be emitted (a memory leaf, a hole),
 * or when the index is the registry server's.
 */
/**
 * A closure's text with the C value leaves it calls defined first (#2130): a raised C root served
 * as text by the commons calls `__ykU64` and its kin, which the TypeScript backend defines when it
 * emits from graphs. Unchanged for a text that calls none; memory leaves stay undefined.
 */
export async function withValueLeaves(text: string): Promise<string> {
  const { cValueLeavesFor } = await import("@yakcc/duc");
  const leaves = cValueLeavesFor(text);
  return leaves === undefined ? text : `${leaves}\n${text}`;
}

/**
 * A served C root's closure as a file (#2130): its text with the value leaves it calls, its
 * exports plain declarations as a bundle's are. Null for a text that calls none (an npm package's
 * root has stored files) or that still reads a name it does not define (a memory leaf).
 */
export async function servedCRoot(index: ModuleIndex, id: string): Promise<string | null> {
  const text = (moduleSource(index, id) ?? []).map((p) => p.source).join("\n");
  const code = await withValueLeaves(text);
  if (code === text) return null;
  if ((await undefinedNames(code).catch(() => ["?"])).length > 0) return null;
  return code
    .replace(/^export \{[^}]*\};\n?/gm, "")
    .replace(/^export (?=(async )?function |const |let |class )/gm, "");
}

/**
 * Emit every root in the index once, for the server's warm-up (#2347): a lookup's candidates then
 * load from emittedRoot's cache, not by emitting, so its budget covers running them. Each root
 * yields to the event loop first, so a session's call is not held behind the whole pass.
 *
 * The emits run on a worker under a capped heap (warm-worker.ts; the steward, #1667 12-27 12:45),
 * so their garbage never lands on the server's heap; the worker is ended whenever a fetch starts,
 * which frees its heap for the fetch, and started again once no fetch runs. A root whose emit runs
 * past the cap is left to a lookup, which emits it as before. Without a worker file (a single
 * executable, or `deps` that are not the server's own) the emits run here.
 */
export async function preEmitRoots(
  deps: ModuleToolDeps = defaultModuleDeps,
  http?: HttpClient,
): Promise<number> {
  if (indexFromServer) return 0;
  const index = await deps.loadIndex(http as HttpClient);
  const url = deps === defaultModuleDeps ? warmWorkerUrl() : null;
  let emitted = 0;
  if (url === null) {
    for (const entry of index.entries) {
      await new Promise((r) => setImmediate(r));
      await fetchesIdle();
      if ((await emittedRoot(entry)) !== null) emitted++;
    }
    await saveEmittedRoots();
    return emitted;
  }
  const { projectRegistryPath } = await import("@yakcc/registry");
  const path = projectRegistryPath();
  lastRegistryPath = path;
  await readEmittedDisk(path);
  const warm = new WarmWorker(url, path);
  try {
    for (const entry of index.entries) {
      await new Promise((r) => setImmediate(r));
      // Paused while a fetch runs, and until its readable passes are done (the steward, #1667
      // 12-27 14:45): the passes run on after the fetch answers, and a warm-up worker beside them
      // stacked on their memory.
      if (fetchesRunning > 0 || inFlight.size > 0) {
        warm.end();
        await fetchesAndPassesIdle();
      }
      const memo = `${path}\0${entry.pkg}/${entry.sourceFile}#${entry.name}`;
      const known = keyById.get(memo);
      const knownHit = known === undefined ? undefined : emittedCache.get(known);
      if (knownHit !== undefined) {
        if (knownHit !== null) emitted++;
        continue;
      }
      const made = await warm.emit(entry);
      if (made === undefined) continue;
      if (keyById.get(memo) !== made.key && emittedDisk !== undefined) emittedDisk.dirty = true;
      keyById.set(memo, made.key);
      if (made.out === undefined) {
        if ((emittedCache.get(made.key) ?? null) !== null) emitted++;
        continue;
      }
      if (emittedCache.size >= EMITTED_CACHE_MAX)
        emittedCache.delete(emittedCache.keys().next().value as string);
      emittedCache.set(made.key, made.out);
      if (emittedDisk !== undefined) emittedDisk.dirty = true;
      if (made.out !== null) emitted++;
    }
  } finally {
    warm.end();
  }
  await saveEmittedRoots();
  return emitted;
}

/** `YAKCC_WARM_HEAP_MB`: the warm-up worker's heap cap; 256 unset. */
export function warmHeapMb(): number {
  const v = Number(process.env.YAKCC_WARM_HEAP_MB);
  return Number.isFinite(v) && v > 0 ? v : 256;
}

/** The warm-up worker's file beside this one (built), or its source (tests); null where neither is. */
function warmWorkerUrl(): URL | null {
  for (const f of ["./warm-worker.js", "./warm-worker.ts"]) {
    const url = new URL(f, import.meta.url);
    try {
      if (existsSync(fileURLToPath(url))) return url;
    } catch {
      // Not a file URL (a single executable): no worker.
    }
  }
  return null;
}

/**
 * The warm-up's worker (warm-worker.ts), started when a root is asked of it and ended by end(): the
 * server's keys go with it at each start, so it emits only what the server does not hold.
 */
class WarmWorker {
  private worker: ChildProcess | undefined;

  constructor(
    private readonly url: URL,
    private readonly path: string,
  ) {}

  /** The root's key and text, or undefined where its emit failed or ran past the heap cap. */
  emit(entry: {
    readonly pkg: string;
    readonly sourceFile: string;
    readonly name: string;
  }): Promise<WarmEmitted | undefined> {
    if (this.worker === undefined) {
      // A process with its own heap cap (worker-cap.ts): past it V8 ends the process, and the root
      // it was emitting is left to a lookup.
      this.worker = forkCapped(this.url, warmHeapMb(), {
        path: this.path,
        cached: [...emittedCache.keys()],
      });
      // A server that is closing does not wait for its warm-up.
      unrefChild(this.worker);
    }
    const worker = this.worker;
    return new Promise((resolve) => {
      const done = (made: WarmEmitted | undefined) => {
        worker.off("message", onMessage);
        worker.off("error", onError);
        worker.off("exit", onExit);
        resolve(made);
      };
      const onMessage = (m: { made?: WarmEmitted }) => done(m.made);
      // Past the heap cap, or any other end of the worker: this root is left to a lookup, and the
      // next one starts a fresh worker.
      const onError = () => {
        if (this.worker === worker) this.worker = undefined;
        worker.kill();
        done(undefined);
      };
      const onExit = () => {
        if (this.worker === worker) this.worker = undefined;
        done(undefined);
      };
      worker.on("message", onMessage);
      worker.on("error", onError);
      worker.on("exit", onExit);
      worker.send({ entry });
    });
  }

  /** Ends the worker, freeing its heap; the next emit starts another. */
  end(): void {
    const w = this.worker;
    this.worker = undefined;
    if (w !== undefined) w.kill();
  }
}

/**
 * Emit every root of a project's catalog once and keep them on disk (#2347), for `init`: as the
 * search index is built there so the first lookup does not build it, a new server then loads every
 * candidate's emitted code from `emitted-roots.cache.json` instead of emitting it. The gate's
 * first-lookup-runs-all failed on a slower runner because the server's own warm-up (5 to 7 s) had
 * not finished when the session asked, 6 s after start.
 */
export async function emitRootsToDisk(
  registryPath: string,
  entries: readonly { readonly pkg: string; readonly sourceFile: string; readonly name: string }[],
  onProgress?: (done: number, total: number) => void,
): Promise<number> {
  let emitted = 0;
  let done = 0;
  for (const entry of entries) {
    if ((await emittedRoot(entry, registryPath)) !== null) emitted++;
    onProgress?.(++done, entries.length);
  }
  await saveEmittedRoots();
  return emitted;
}

/** Emitted roots by their closure's content (emittedRoot), the oldest dropped past the bound. */
const emittedCache = new Map<string, string | null>();
const EMITTED_CACHE_MAX = 2_000;

/** A project's emitted roots between servers (#2347): beside its registry. */
export function emittedCacheFile(registryPath: string): string {
  return joinPath(dirnamePath(registryPath), "emitted-roots.cache.json");
}

const EMITTED_DISK_FORMAT = 1;

/**
 * Which build emitted the cached roots: for this module's file and the emitter's, the package that
 * ships it (name and version: in the published CLI, which bundles them, the CLI's) and the file's
 * size and time. A cache written by another build is not read, so an upgraded emitter never serves
 * an older one's code (the steward, #2347 12-25 13:45); the closure in each key covers what the
 * emission reads.
 */
function emitterTag(): string {
  const stat = (url: string): string => {
    try {
      const file = fileURLToPath(url);
      const st = statSync(file);
      return `${shippedBy(file)}:${st.size}:${Math.floor(st.mtimeMs)}`;
    } catch {
      return "-";
    }
  };
  const resolved = (spec: string): string => {
    try {
      return import.meta.resolve(spec);
    } catch {
      return "";
    }
  };
  return [
    stat(import.meta.url),
    stat(resolved("@yakcc/duc")),
    stat(resolved("@yakcc/compile")),
  ].join("|");
}

/** The file `yakcc init` writes the seed's readable texts to, beside the registry. */
export async function seededTextsFile(registryPath: string): Promise<string> {
  const { READABLE_SEED_FILE } = await import("@yakcc/duc");
  return joinPath(dirnamePath(registryPath), READABLE_SEED_FILE);
}

const seededByFile = new Map<string, Promise<Map<string, string>>>();

/** The seed's readable texts by key (seededTextsFile), read once a server; none without the file. */
function seededTexts(registryPath: string): Promise<Map<string, string>> {
  let got = seededByFile.get(registryPath);
  if (got === undefined) {
    got = seededTextsFile(registryPath)
      .then((file) => readFile(file, "utf8"))
      .then((t) => {
        const j = JSON.parse(t) as { format?: unknown; texts?: unknown };
        const out = new Map<string, string>();
        if (j.format !== 1 || typeof j.texts !== "object" || j.texts === null) return out;
        for (const [k, v] of Object.entries(j.texts as Record<string, unknown>))
          if (typeof v === "string") out.set(k, v);
        return out;
      })
      .catch(() => new Map<string, string>());
    seededByFile.set(registryPath, got);
  }
  return got;
}

/** The registry emittedRoot last read (fetchedIfReady's default). */
let lastRegistryPath: string | undefined;

/** Each root's key (emittedRoot) by registry and root, for the server's life. */
const keyById = new Map<string, string>();

/** The name and version of the nearest package.json above a file: the package that ships it. */
function shippedBy(file: string): string {
  for (let dir = dirnamePath(file); ; dir = dirnamePath(dir)) {
    try {
      const p = JSON.parse(readFileSync(joinPath(dir, "package.json"), "utf8")) as {
        name?: unknown;
        version?: unknown;
      };
      if (typeof p.name === "string") return `${p.name}@${String(p.version)}`;
    } catch {
      // No package.json here: look higher.
    }
    if (dirnamePath(dir) === dir) return "?";
  }
}

/**
 * The disk cache this process reads and writes: read once (every caller waits for that read),
 * written when it gained roots. `catalog` is the registry's catalog as it was read (catalogStamp).
 */
let emittedDisk:
  | { file: string; path: string; dirty: boolean; catalog: string; read: Promise<void> }
  | undefined;

/**
 * The registry's catalog: every root's row as `listRootNames` gives it. The roots' keys are saved
 * with it and read back only while it is the same, so a shave makes the next server work them out
 * from the closures again; a registry that cannot be read has none, and no key is saved or read.
 */
async function catalogStamp(path: string): Promise<string> {
  try {
    const { openRegistry } = await import("@yakcc/registry");
    const registry = await openRegistry(path);
    try {
      return createHash("sha256")
        .update(JSON.stringify(await registry.listRootNames()))
        .digest("hex");
    } finally {
      await registry.close();
    }
  } catch {
    return "";
  }
}

function readEmittedDisk(registryPath: string): Promise<void> {
  const file = emittedCacheFile(registryPath);
  if (emittedDisk?.file === file) return emittedDisk.read;
  const disk = {
    file,
    path: registryPath,
    dirty: false,
    catalog: "",
    read: Promise.resolve(),
  };
  emittedDisk = disk;
  disk.read = (async () => {
    disk.catalog = await catalogStamp(registryPath);
    try {
      const j = JSON.parse(await readFile(file, "utf8")) as {
        format?: unknown;
        emitter?: unknown;
        roots?: unknown;
        catalog?: unknown;
        keys?: unknown;
        written?: unknown;
      };
      if (j.format !== EMITTED_DISK_FORMAT || j.emitter !== emitterTag()) return;
      if (typeof j.written === "object" && j.written !== null)
        for (const [k, v] of Object.entries(j.written as Record<string, unknown>)) {
          const w = v as { written?: unknown; note?: unknown };
          if (w.written === "types-unchecked" && typeof w.note === "string")
            writtenByKey.set(k, { written: w.written, note: w.note });
        }
      if (typeof j.roots !== "object" || j.roots === null) return;
      for (const [k, v] of Object.entries(j.roots as Record<string, unknown>))
        if ((typeof v === "string" || v === null) && emittedCache.size < EMITTED_CACHE_MAX)
          emittedCache.set(k, v);
      if (disk.catalog === "" || j.catalog !== disk.catalog) return;
      if (typeof j.keys !== "object" || j.keys === null) return;
      for (const [id, key] of Object.entries(j.keys as Record<string, unknown>))
        if (typeof key === "string") keyById.set(`${registryPath}\0${id}`, key);
    } catch {
      // No cache, or an unreadable one: roots are emitted as before.
    }
  })();
  return disk.read;
}

/** Write the roots emitted since the cache was read, atomically; false when there were none. */
export async function saveEmittedRoots(): Promise<boolean> {
  const disk = emittedDisk;
  if (disk === undefined || !disk.dirty) return false;
  try {
    // The keys only while the catalog is still the one they were worked out from.
    const prefix = `${disk.path}\0`;
    const keys =
      disk.catalog !== "" && (await catalogStamp(disk.path)) === disk.catalog
        ? Object.fromEntries(
            [...keyById]
              .filter(([memo]) => memo.startsWith(prefix))
              .map(([memo, key]) => [memo.slice(prefix.length), key]),
          )
        : {};
    const tmp = `${disk.file}.${process.pid}.tmp`;
    await writeFile(
      tmp,
      JSON.stringify({
        format: EMITTED_DISK_FORMAT,
        emitter: emitterTag(),
        roots: Object.fromEntries(emittedCache),
        // Which cached texts are not the strict readable text, and why (FetchWritten).
        written: Object.fromEntries([...writtenByKey].filter(([k]) => emittedCache.has(k))),
        catalog: disk.catalog,
        keys,
      }),
    );
    await rename(tmp, disk.file);
    disk.dirty = false;
    return true;
  } catch {
    // A read-only project still works: its roots are emitted in memory.
    return false;
  }
}

/**
 * Which text a fetch wrote (the steward, #1667 12-26 17:45, the fetch's ladder):
 * - `readable`: the strict readable text, as `yakcc emit --strict` writes it;
 * - `types-unchecked`: `tsc --strict` refused it, so the readable text without the declared types
 *   it could not check (as `yakcc emit` without `--strict` writes it), with the diagnostic;
 * - `emitter`: the readable text was not ready within the budget (readableBudgetMs), so the
 *   emitter's own text; the readable text is finished after the answer, for the next fetch.
 * All three lift back to the stored graphs; what does not is refused (FetchRefused).
 */
export type FetchWritten = "readable" | "types-unchecked" | "emitter";

/** What a fetch wrote, and what its answer says about it (absent for `readable`). */
export interface FetchWrittenNote {
  readonly written: FetchWritten;
  readonly note?: string;
}

/**
 * Keys whose readable passes ran past the worker's heap cap (readableHeapMb): not tried again in
 * this server, the fetch writing the emitter's text (the steward, #1667 12-27 03:45). Not kept on
 * disk: the next server tries the passes once again, since a verdict made on a loaded machine
 * should not follow a project for good (the steward, #1667 12-28 08:45; lane:native's three hours
 * measuring one). An older cache file's `tooLarge` list is ignored.
 */
const tooLarge = new Set<string>();

/** The least `YAKCC_READABLE_HEAP_MB` takes (the steward, #1667 12-28 09:45): at 16 MB the worker
 * could not start and the whole server died with it. A smaller value is raised, and said once. */
export const READABLE_HEAP_FLOOR_MB = 64;
let heapRaisedSaid = false;

/** `YAKCC_READABLE_HEAP_MB`: the readable passes' worker's heap cap; 512 unset (the steward, 04:10). */
export function readableHeapMb(): number {
  const v = Number(process.env.YAKCC_READABLE_HEAP_MB);
  if (!Number.isFinite(v) || v <= 0) return 512;
  if (v < READABLE_HEAP_FLOOR_MB) {
    if (!heapRaisedSaid) {
      heapRaisedSaid = true;
      process.stderr.write(
        `[mcp-registry] YAKCC_READABLE_HEAP_MB=${v} is under the floor; raised to ${READABLE_HEAP_FLOOR_MB} MB\n`,
      );
    }
    return READABLE_HEAP_FLOOR_MB;
  }
  return v;
}

/** The non-readable texts' notes, by key (emittedCache's), kept with them on disk. */
const writtenByKey = new Map<string, FetchWrittenNote>();

/** What the last fetch of each root wrote, by emittedRoot's memo (fetchWritten). */
const lastWritten = new Map<string, FetchWrittenNote>();

/**
 * The emitter's text the last fetch of a root wrote while its readable text was not made, by
 * emittedRoot's memo: never served again in place of the readable text, only counted, so a
 * lookup's card says how many lines that fetch wrote (fetchedIfReady; the steward, #1667 12-27
 * 06:45: a card said ~27 lines of a fetch that wrote 4,207).
 */
const emitterWritten = new Map<string, string>();

/**
 * The readable passes running for a key (startReadable): a second fetch waits on the same. With
 * when they were started and the size of the text, for how long a fetch says to wait (notReadyIn).
 */
const inFlight = new Map<
  string,
  { job: Promise<{ text: string; unchecked?: string }>; started: number; lines: number }
>();

/**
 * About how many seconds until the readable text for `key` is made: from the text's size (about 40
 * lines a second, the passes' pace on the pinned roots, one root at a time) less how long the passes
 * have run; 30 once they are past that estimate.
 */
export function notReadyIn(key: string, now = Date.now()): number {
  return notReadyState(key, now).seconds;
}

/**
 * For a fetch that cannot write yet (FetchNotReady): when to fetch again (notReadyIn), how long the
 * passes have run, and how long is left by the estimate, unknown once they are past it.
 */
function notReadyState(
  key: string,
  now = Date.now(),
): { seconds: number; ranSeconds: number; leftSeconds: number | undefined } {
  const f = inFlight.get(key);
  if (f === undefined) return { seconds: 30, ranSeconds: 0, leftSeconds: undefined };
  const ran = (now - f.started) / 1000;
  const left = Math.max(10, f.lines / 40) - ran;
  return left > 5
    ? {
        seconds: Math.min(600, Math.round(left)),
        ranSeconds: Math.round(ran),
        leftSeconds: Math.round(left),
      }
    : { seconds: 30, ranSeconds: Math.round(ran), leftSeconds: undefined };
}

/**
 * How many fetches in a row answered not ready for a key, while its passes run (the steward, #1667
 * 12-27 00:45: the second such answer is the limit, and it says how long it has run and is left).
 */
const notReadyTold = new Map<string, number>();

/** `YAKCC_READABLE_BUDGET_MS`: how long a fetch waits for the readable text; 15 s unset. */
export function readableBudgetMs(): number {
  const v = Number(process.env.YAKCC_READABLE_BUDGET_MS);
  return Number.isFinite(v) && v >= 0 && process.env.YAKCC_READABLE_BUDGET_MS !== "" ? v : 15_000;
}

/** The worker's file beside this one (built), or its source (tests); null where neither is. */
function readableWorkerUrl(): URL | null {
  for (const f of ["./readable-worker.js", "./readable-worker.ts"]) {
    const url = new URL(f, import.meta.url);
    try {
      if (existsSync(fileURLToPath(url))) return url;
    } catch {
      // Not a file URL (a single executable): no worker.
    }
  }
  return null;
}

/**
 * The readable passes, one root at a time: each worker loads the checker and the lifter (hundreds
 * of megabytes), and a session that fetched several large roots in a row would otherwise run them
 * all at once. A fetch whose turn has not come within its budget writes the emitter's text.
 */
let readableQueue: Promise<unknown> = Promise.resolve();

/** readableFetchText on a worker thread, after the ones before it, or here without a worker file. */
function readableOffThread(
  text: string,
  path: string,
  stored: unknown,
  undeclared?: string,
): Promise<{ text: string; unchecked?: string }> {
  const job = readableQueue.then(
    () => readableOnWorker(text, path, stored, undeclared),
    () => readableOnWorker(text, path, stored, undeclared),
  );
  readableQueue = job.catch(() => {});
  return job;
}

function readableOnWorker(
  text: string,
  path: string,
  stored: unknown,
  undeclared?: string,
): Promise<{ text: string; unchecked?: string }> {
  const url = readableWorkerUrl();
  if (url === null)
    return import("@yakcc/duc").then((d) =>
      d.readableFetchText(
        text,
        path,
        stored as Parameters<typeof d.readableFetchText>[2],
        undeclared,
      ),
    );
  return new Promise((resolve, reject) => {
    // The passes' heap is capped (the steward, #1667 12-27 03:45): uncapped, V8 grew it to 1.2 GB
    // of garbage on a 4,207-line text instead of collecting (lane:native, 03:34). In a process of
    // their own, started with that cap (worker-cap.ts).
    const child = forkCapped(url, readableHeapMb());
    // A server that is closing does not wait for a text nobody asked for yet.
    unrefChild(child);
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    child.once("message", (message) => {
      const m = message as { made?: { text: string; unchecked?: string }; error?: Error };
      settle(() => {
        child.kill();
        if (m.made !== undefined) resolve(m.made);
        else {
          const e = new Error(m.error?.message ?? "the readable passes failed");
          e.name = m.error?.name ?? "Error";
          reject(e);
        }
      });
    });
    child.once("error", (e) => settle(() => reject(e)));
    child.once("exit", (code, signal) =>
      settle(() => {
        if (endedPastCap(code, signal)) {
          const big = new Error(
            `the readable passes ran past their process's ${readableHeapMb()} MB heap`,
          );
          big.name = "ReadableTooLarge";
          reject(big);
        } else reject(new Error(`the readable passes' process exited (${signal ?? code})`));
      }),
    );
    child.send({ text, path, stored, undeclared });
  });
}

/**
 * The readable passes' text, if they finish by `deadline` (the fetch's start plus its budget);
 * "late" if not, the passes going on so their text is cached for the next fetch.
 */
async function readableBy(
  job: Promise<{ text: string; unchecked?: string }>,
  deadline: number,
): Promise<{ text: string; unchecked?: string } | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([job, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The readable passes for `key`, started once (a fetch, or the lookup that decided its root, joins
 * the same run); when they finish, `onDone` stores their text for the fetches after.
 */
function startReadable(
  id: string,
  key: string,
  text: string,
  path: string,
  stored: unknown,
  onDone: (made: { text: string; unchecked?: string }) => void,
  undeclared?: string,
): Promise<{ text: string; unchecked?: string }> {
  const running = inFlight.get(key);
  if (running !== undefined) return running.job;
  const job = readableOffThread(text, path, stored, undeclared);
  inFlight.set(key, { job, started: Date.now(), lines: text.split("\n").length });
  job.then(
    (made) => {
      inFlight.delete(key);
      notReadyTold.delete(key);
      onDone(made);
    },
    (e: unknown) => {
      inFlight.delete(key);
      notReadyTold.delete(key);
      if (e instanceof Error && e.name === "ReadableTooLarge") {
        tooLarge.add(key);
        // Said where it can be read (the steward, #1667 12-28 10:10): the ship gate's
        // `server-memory` fails by name on a pinned root ended as too large.
        process.stderr.write(`[mcp-registry] readable: ${id} too large, ${e.message}\n`);
        // The verdict is not saved (tooLarge), but the cache file is still written as each root's
        // passes end, whatever their outcome: the ship gate's `server-memory` counts those writes
        // to know the passes are over (lane:c, #1667 12-28, after cneckar/yakcc#2773).
        if (emittedDisk !== undefined) emittedDisk.dirty = true;
        void saveEmittedRoots();
      }
    },
  );
  return job;
}

/** What a fetch says of a readable text it wrote (FetchWritten). */
function noted(made: { text: string; unchecked?: string; budget?: string }): FetchWrittenNote {
  const budget = made.budget === undefined ? "" : `; ${made.budget}`;
  if (made.unchecked === undefined)
    return made.budget === undefined
      ? { written: "readable" }
      : { written: "readable", note: made.budget };
  return { written: "types-unchecked", note: `types not checked: ${made.unchecked}${budget}` };
}

/**
 * A readable text made after its fetch answered (or before any fetch, for a root the lookup
 * decided): cached as a fetch made in time would have cached it, so the next fetch reads it.
 */
function storeReadable(
  key: string,
  made: { text: string; unchecked?: string },
  exported: (text: string) => string,
): void {
  const note = noted(made);
  if (note.written !== "readable" || note.note !== undefined) writtenByKey.set(key, note);
  if (emittedCache.size >= EMITTED_CACHE_MAX)
    emittedCache.delete(emittedCache.keys().next().value as string);
  emittedCache.set(key, exported(made.text));
  if (emittedDisk !== undefined) emittedDisk.dirty = true;
  void saveEmittedRoots();
}

/**
 * Start the readable passes for a root the lookup decided "reuse" (the steward, #1667 12-26 18:45),
 * so the agent's fetch, a few seconds later, finds them further on or done. Nothing is waited for
 * and nothing is said; a root already cached, seeded or running is left as it is.
 */
export async function prepareFetch(
  entry: { readonly pkg: string; readonly sourceFile: string; readonly name: string },
  registryPath?: string,
): Promise<void> {
  if (indexFromServer && registryPath === undefined) return;
  try {
    const { openRegistry, projectRegistryPath } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const { emitClosure, exportedInPlace, readableKey, storedFunctions } = await import(
      "@yakcc/duc"
    );
    const path = registryPath ?? projectRegistryPath();
    await readEmittedDisk(path);
    const id = `${entry.pkg}/${entry.sourceFile}#${entry.name}`;
    const memo = `${path}\0${id}\0readable`;
    const known = keyById.get(memo);
    if (known !== undefined && (emittedCache.has(known) || inFlight.has(known))) return;
    const registry = await openRegistry(path);
    try {
      const closure = await collectClosure(registry, [await resolveGraphRoot(registry, id)]);
      // The key emittedRoot works out for a readable fetch of this root.
      const key = createHash("sha256")
        .update("readable strict\0")
        .update(entry.name)
        .update("\0")
        .update(JSON.stringify(closure))
        .digest("hex");
      keyById.set(memo, key);
      if (emittedCache.has(key) || inFlight.has(key) || tooLarge.has(key)) return;
      const [lowered] = emitClosure(closure, "ts", { name: entry.name });
      if (lowered === undefined || typeof lowered.contents !== "string") return;
      const stored = storedFunctions(lowered.from ?? closure);
      if ((await seededTexts(path)).has(readableKey(entry.name, lowered.contents, stored, closure)))
        return;
      startReadable(
        id,
        key,
        lowered.contents,
        lowered.path,
        stored,
        (done) => storeReadable(key, done, exportedInPlace),
        lowered.undeclared,
      ).catch(() => {});
    } finally {
      await registry.close();
    }
  } catch {
    // A lookup is never slowed or failed by this.
  }
}

/** What the last fetch of `entry` wrote here (emittedRoot, readable); undefined before one. */
export function fetchWritten(
  entry: { readonly pkg: string; readonly sourceFile: string; readonly name: string },
  registryPath?: string,
): FetchWrittenNote | undefined {
  const path = registryPath ?? lastRegistryPath;
  if (path === undefined) return undefined;
  return lastWritten.get(`${path}\0${entry.pkg}/${entry.sourceFile}#${entry.name}\0readable`);
}

export async function emittedRoot(
  entry: { readonly pkg: string; readonly sourceFile: string; readonly name: string },
  registryPath?: string,
  readable = false,
): Promise<string | null> {
  if (indexFromServer && registryPath === undefined) return null;
  // A fetch's budget counts from here, not from its wait (the steward, #1667 12-27 02:45).
  const started = Date.now();
  try {
    const { openRegistry, projectRegistryPath } = await import("@yakcc/registry");
    const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
    const { emitClosure, emitterFetchText, exportedInPlace, readableKey, storedFunctions } =
      await import("@yakcc/duc");
    const path = registryPath ?? projectRegistryPath();
    const emitterFallback = (
      text: string,
      stored: Parameters<typeof emitterFetchText>[1],
    ): { text: string } | { error: unknown } => {
      try {
        return { text: emitterFetchText(text, stored) };
      } catch (e) {
        return { error: e };
      }
    };
    lastRegistryPath = path;
    await readEmittedDisk(path);
    // A root whose key this server already worked out: its code without opening the registry or
    // collecting its closure again (#2347: under load on a 4-core machine those left a warm
    // server's first lookup over its budget). For the server's life, as its index is: a shave is
    // seen by the next server, whose keys are worked out from the closures again.
    const id = `${entry.pkg}/${entry.sourceFile}#${entry.name}`;
    const memo = `${path}\0${id}${readable ? "\0readable" : ""}`;
    const known = keyById.get(memo);
    const knownHit = known === undefined ? undefined : emittedCache.get(known);
    if (knownHit !== undefined) {
      if (readable && known !== undefined)
        lastWritten.set(memo, writtenByKey.get(known) ?? { written: "readable" });
      return knownHit;
    }
    const registry = await openRegistry(path);
    try {
      const root = await resolveGraphRoot(registry, id);
      const closure = await collectClosure(registry, [root]);
      rememberParts(`${path}\0${id}`, root, closure);
      // Emitting is most of a candidate's load (#2347: about 48 of 57 ms a root on the starter
      // pack, every root on every lookup, so a lookup's budget ran out before its candidates did).
      // The closure is what the emission reads, so its text keys the result: a re-shaved root or
      // callee is a different closure, emitted afresh.
      const key = readable
        ? createHash("sha256")
            .update("readable strict\0")
            .update(entry.name)
            .update("\0")
            .update(JSON.stringify(closure))
            .digest("hex")
        : runnableKey(entry.name, closure);
      if (keyById.get(memo) !== key && emittedDisk !== undefined) emittedDisk.dirty = true;
      keyById.set(memo, key);
      const hit = emittedCache.get(key);
      if (hit !== undefined) {
        if (readable) lastWritten.set(memo, writtenByKey.get(key) ?? { written: "readable" });
        return hit;
      }
      // What a fetch writes is what `yakcc emit --target ts --strict` writes (readableTypeScript,
      // the steward 12-25 19:45 on #1667); the candidates the lookup runs keep the raw lowering,
      // the same graph and behaviour at a tenth of the cost, since nothing shows their text.
      // A pinned root's readable text comes with the seed (the steward, #2348 12-26 01:10), under
      // the key of everything it is made from (readableKey): served only when this build computes
      // the same key from the same lowering and closure, so a text an older emitter wrote is never
      // served. Anything else is made here, as `yakcc emit` makes it.
      // A fetch refuses only what does not mean what the registry holds (the steward, #1667 12-26
      // 17:45): where the checker refuses the strict text, the readable text unchecked; where the
      // readable text is not made within the budget, the emitter's own, checked to lift back, and
      // the readable text finished after the answer. The answer says which (fetchWritten).
      const [lowered] = emitClosure(closure, "ts", { name: entry.name });
      let file = lowered;
      let written: FetchWrittenNote = { written: "readable" };
      if (readable && lowered !== undefined && typeof lowered.contents === "string") {
        const stored = storedFunctions(lowered.from ?? closure);
        const seeded = (await seededTexts(path)).get(
          readableKey(entry.name, lowered.contents, stored, closure),
        );
        let fallback: { text: string } | { error: unknown } | undefined;
        let made: { text: string; unchecked?: string } | "late" | "too large";
        if (seeded !== undefined) made = { text: seeded };
        else if (tooLarge.has(key)) made = "too large";
        else {
          const contents = lowered.contents;
          const job = startReadable(
            id,
            key,
            contents,
            lowered.path,
            stored,
            (done) => storeReadable(key, done, exportedInPlace),
            lowered.undeclared,
          );
          // The emitter's text, and its check that it lifts back, while the passes run on their
          // worker, not after the budget (the steward, #1667 12-27 02:45): for `csCzCheck`'s 4,207
          // lines they took 3.3 s, which came on top of the 15 s. Done only where the passes are
          // not finished by the time this thread gets to it.
          const finished = await Promise.race([
            job.then(
              () => true,
              () => true,
            ),
            new Promise<false>((r) => setImmediate(() => r(false))),
          ]);
          if (!finished) fallback = emitterFallback(contents, stored);
          made = await readableBy(job, started + readableBudgetMs()).catch((e: unknown) => {
            if (e instanceof Error && e.name === "ReadableTooLarge") return "too large" as const;
            throw e;
          });
        }
        if (made === "late" || made === "too large") {
          written = {
            written: "emitter",
            note:
              made === "late"
                ? "not yet made readable"
                : `too large to make readable here (its passes ran past the ${readableHeapMb()} MB heap their worker has)`,
          };
          const f = fallback ?? emitterFallback(lowered.contents, stored);
          if ("error" in f) {
            const e = f.error;
            // The emitter's text does not lift back to the stored graphs either: nothing is
            // written, and the answer says when to fetch again. The readable text is still being
            // made.
            if (e instanceof Error && e.name === "LiftBackError") {
              const told = (notReadyTold.get(key) ?? 0) + 1;
              notReadyTold.set(key, told);
              const state = notReadyState(key);
              throw new FetchNotReady(state.seconds, e.message, { ...state, told });
            }
            throw e;
          }
          file = { ...lowered, contents: f.text };
        } else {
          written = noted(made);
          file = { ...lowered, contents: made.text };
        }
      }
      // The fetched text keeps the root exported where it is declared, as `yakcc emit` writes it
      // (exportedInPlace; the steward, #2348 12-26 13:20); the candidates' raw text, which only
      // runs, is left without its exports.
      const out =
        file === undefined
          ? null
          : readable
            ? exportedInPlace(String(file.contents))
            : runnableText(String(file.contents));
      if (readable) lastWritten.set(memo, written);
      // The emitter's text stands in until the readable text is made: never cached in its place.
      if (written.written === "emitter") {
        if (readable && out !== null) {
          if (emitterWritten.size >= EMITTED_CACHE_MAX)
            emitterWritten.delete(emitterWritten.keys().next().value as string);
          emitterWritten.set(memo, out);
        }
        return out;
      }
      emitterWritten.delete(memo);
      if (written.written !== "readable") writtenByKey.set(key, written);
      if (emittedCache.size >= EMITTED_CACHE_MAX)
        emittedCache.delete(emittedCache.keys().next().value as string);
      emittedCache.set(key, out);
      if (emittedDisk !== undefined) emittedDisk.dirty = true;
      return out;
    } finally {
      await registry.close();
    }
  } catch (e) {
    // Where `yakcc emit` refuses (the text would not lift back to the stored graphs, or the checker
    // cannot type it), a fetch refuses too, with the same reason (the steward, #2348 12-25 23:40):
    // never the raw text in its place.
    if (e instanceof FetchNotReady) throw e;
    if (readable && e instanceof Error && REFUSALS.has(e.name)) throw new FetchRefused(e.message);
    return null;
  }
}

/**
 * The parts of each root's closure that emittedRoot last collected, by registry path and catalog id:
 * its root's graph and the other atoms' (closurePackages), so a fetch whose text was cached need not
 * collect it again to credit its packages. For the server's life, as keyById is.
 */
const closureParts = new Map<
  string,
  { root: ModulePart & { graphRoot: string }; parts: ModulePart[] }
>();

function rememberParts(
  memo: string,
  root: { readonly specHash: string; readonly graphRoot: string },
  closure: {
    readonly atoms: readonly { readonly specHash?: string; readonly graphRoot?: string }[];
  },
): void {
  const parts: ModulePart[] = [];
  for (const a of closure.atoms)
    if (a.specHash !== undefined && a.graphRoot !== undefined)
      parts.push({ specHash: a.specHash, graphRoot: a.graphRoot });
  if (closureParts.size >= EMITTED_CACHE_MAX)
    closureParts.delete(closureParts.keys().next().value as string);
  closureParts.set(memo, { root: { specHash: root.specHash, graphRoot: root.graphRoot }, parts });
}

/** Where loadBundle last took each root's bundle from, by catalog id: the project registry's
 * emitted closure, or elsewhere (its package's stored files, the registry server's text). */
const bundleFrom = new Map<string, "closure" | "other">();

/**
 * The packages other than the root's own whose code its closure in the project's registry carries
 * (the steward's decision 3 on #2960 row 6): `modulePackages` of its atoms but the root's own graph,
 * less the package the catalog id names (`rootPackages`). A callee's graph root that several
 * packages hold with the same code credits each of them, as `yakcc emit`'s lock credits a root
 * given by hash. The root's own graph is credited by its id alone, as emit's lock credits a catalog
 * id: another package holding the same code did not give it. An atom no package is recorded for
 * adds none, as a block with none adds none to a compiled module.
 */
export async function closurePackages(
  entry: { readonly pkg: string; readonly sourceFile: string; readonly name: string },
  registryPath?: string,
): Promise<ModuleNotice[]> {
  const { openRegistry, projectRegistryPath } = await import("@yakcc/registry");
  const path = registryPath ?? projectRegistryPath();
  if (!existsSync(path)) return [];
  const id = `${entry.pkg}/${entry.sourceFile}#${entry.name}`;
  const registry = await openRegistry(path);
  try {
    let known = closureParts.get(`${path}\0${id}`);
    if (known === undefined) {
      const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
      const root = await resolveGraphRoot(registry, id);
      rememberParts(`${path}\0${id}`, root, await collectClosure(registry, [root]));
      known = closureParts.get(`${path}\0${id}`);
      if (known === undefined) return [];
    }
    const { root, parts } = known;
    const others = parts.filter(
      (p) => !("graphRoot" in p && p.graphRoot === root.graphRoot && p.specHash === root.specHash),
    );
    if (others.length === 0) return [];
    const own = await rootPackages(registry, id, root);
    const ownNames = new Set([
      entry.pkg,
      ...(typeof own === "string" ? [] : own.map((p) => p.pkg)),
    ]);
    const pkgs = await modulePackages(registry, others, root.graphRoot);
    if (typeof pkgs === "string") return [];
    return pkgs.filter((p) => !ownNames.has(p.pkg)).map(moduleNotice);
  } finally {
    await registry.close();
  }
}

/** The errors with which `yakcc emit --target ts --strict` refuses a root (readableText). */
const REFUSALS = new Set(["LiftBackError", "StrictTypeScriptError"]);

/**
 * A fetch with nothing it may write yet (the fetch's ladder, rung 3): the readable text was not
 * made within the budget, and the emitter's own text does not lift back. The passes go on; the
 * next fetch reads their text.
 */
export class FetchNotReady extends Error {
  /** About how many seconds until it is ready (notReadyIn). */
  readonly seconds: number;
  /** How long the passes have run, in seconds. */
  readonly ranSeconds: number;
  /** About how long is left by the estimate; undefined once the passes are past it. */
  readonly leftSeconds: number | undefined;
  /** How many fetches in a row, this one included, answered not ready for this text. */
  readonly told: number;
  constructor(
    seconds: number,
    why: string,
    at: { ranSeconds?: number; leftSeconds?: number | undefined; told?: number } = {},
  ) {
    super(`not ready for about ${seconds} s: ${why}`);
    this.name = "FetchNotReady";
    this.seconds = seconds;
    this.ranSeconds = at.ranSeconds ?? 0;
    this.leftSeconds = at.leftSeconds;
    this.told = at.told ?? 1;
  }
}

/** A fetch refused where `yakcc emit` refuses: its message is emit's. */
export class FetchRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FetchRefused";
  }
}

/**
 * What a fetch of `entry` writes, if this server already has it (emittedRoot, readable): no
 * registry is opened and nothing is emitted, so a lookup's cards can count its lines within the
 * lookup's budget. Until its readable text is made, what the last fetch wrote in its place, the
 * emitter's text (emitterWritten). Null when it has not been fetched or emitted here.
 */
export function fetchedIfReady(
  entry: { readonly pkg: string; readonly sourceFile: string; readonly name: string },
  registryPath?: string,
): string | null {
  if (indexFromServer && registryPath === undefined) return null;
  const id = `${entry.pkg}/${entry.sourceFile}#${entry.name}`;
  const path = registryPath ?? lastRegistryPath;
  if (path === undefined) return null;
  const memo = `${path}\0${id}\0readable`;
  const key = keyById.get(memo);
  const made = key === undefined ? undefined : emittedCache.get(key);
  return made ?? emitterWritten.get(memo) ?? null;
}

/**
 * The emitter's raw text of `entry`, if this server already has it (emittedRoot, not readable:
 * what the warm-up and a lookup's runs make): no registry opened, nothing emitted. Its lines bound
 * what a fetch writes from above: over the 200 pinned roots neither the readable text nor the
 * emitter's fetch text is ever longer (lane:c, #1667 12-27), the readable median 2.19 times shorter.
 */
export function emittedIfReady(
  entry: { readonly pkg: string; readonly sourceFile: string; readonly name: string },
  registryPath?: string,
): string | null {
  if (indexFromServer && registryPath === undefined) return null;
  const id = `${entry.pkg}/${entry.sourceFile}#${entry.name}`;
  const path = registryPath ?? lastRegistryPath;
  if (path === undefined) return null;
  const key = keyById.get(`${path}\0${id}`);
  return key === undefined ? null : (emittedCache.get(key) ?? null);
}

export const defaultModuleDeps: ModuleToolDeps = {
  loadIndex(http) {
    const path = process.env.YAKCC_MODULE_INDEX;
    if (path) {
      cachedIndex ??= readFile(path, "utf8").then((s) => parseModuleIndex(JSON.parse(s)));
      return cachedIndex;
    }
    // The project's own catalog first (#1658): what `yakcc shave` recorded in the local registry.
    // A project with none asks the registry server's catalog.
    cachedIndex ??= localRoots()
      .then(async (local) => {
        indexFromServer = local.length === 0;
        return local.length > 0
          ? local
          : (await http.get<{ roots: ServedRoot[] }>("v1/roots")).roots;
      })
      .then(async (roots) => {
        // The prompt hook's cached index of the same catalog, when there is one (#1822): building
        // it embeds every root, which on a cold server outlasted the client's call timeout. For the
        // registry server's catalog, the index this machine built of it before (#1885: 19.7 s for
        // the commons' 2,450 roots).
        const cached = await (indexFromServer ? servedIndex(roots) : promptHookIndex(roots)).catch(
          () => null,
        );
        if (cached) return cached;
        // A catalog that changed by a shave keeps the vectors of the roots it already had (#2347):
        // the project's last index, read by text, once the embedder's own model is seen to match.
        const prior = indexFromServer ? null : await priorProjectVectors().catch(() => null);
        let model: string | undefined;
        building = { done: 0, total: roots.length, started: Date.now() };
        const progress = building;
        const built = await indexFromRoots(roots, async (t) => {
          progress.done++;
          // The project's catalog yields to a fetch, which reads it without vectors (loadCatalog).
          if (!indexFromServer) await fetchesIdle();
          if (prior !== null && model === prior.model) {
            const v = prior.byText.get(t);
            if (v !== undefined) return { vector: v, model: prior.model };
          }
          const e = await defaultModuleDeps.embed(t);
          model ??= e.model;
          return e;
        }).finally(() => {
          if (building === progress) building = null;
        });
        // Kept for the next server (#2347): without it every session after a shave embedded the
        // whole catalog again in its first lookup (137 s on a fresh init's 2,670 roots).
        await (indexFromServer
          ? saveServedIndex(roots, built)
          : saveProjectIndex(roots, built)
        ).catch(() => {});
        return built;
      })
      .then((index) => {
        if (index.entries.length === 0)
          throw new Error(
            "the registry has no shaved roots: shave a package with `yakcc shave <dir>`, or set YAKCC_MODULE_INDEX",
          );
        builtIndex = index;
        return index;
      });
    cachedIndex.catch(() => {
      cachedIndex = undefined;
    });
    return cachedIndex;
  },
  indexBuilding: () => indexBuilding(),
  loadCatalog(http) {
    // Where the embedded index is built, or is a file, the same entries from it; one still being
    // built (the server's warm-up starts it) is not waited for.
    if (builtIndex !== undefined) return Promise.resolve(builtIndex);
    if (process.env.YAKCC_MODULE_INDEX) return defaultModuleDeps.loadIndex(http);
    // The project's own catalog (#1658), its entries made as loadIndex makes them, without the
    // embedding: 0.1 s for 3,246 roots where embedding them took 40 s, inside a fetch, the first
    // call after a shave (the steward, #1667 12-27 02:45). A project with none: the server's index.
    cachedCatalog ??= localRoots().then((local) => {
      if (local.length === 0) return defaultModuleDeps.loadIndex(http);
      indexFromServer = false;
      return indexFromRoots(local, async () => ({ vector: new Float32Array(0), model: "" }));
    });
    cachedCatalog.catch(() => {
      cachedCatalog = undefined;
    });
    return cachedCatalog;
  },
  async loadRunnable(entry, http) {
    const index = await behaviorFor(entry.pkg, http);
    const { loadStored } = await import("../behavior.js");
    const stored =
      index === null ? null : loadStored(index, `${entry.pkg}/${entry.sourceFile}`, entry.name);
    if (stored !== null) return stored;
    // No module files: a raised C root, run as its emitted closure (#2130 ask 5).
    const code = await emittedRoot(entry);
    return code === null ? null : loadFunction(code, entry.name);
  },
  async loadModuleSource(entry, http) {
    const index = await behaviorFor(entry.pkg, http);
    return index?.files?.[`${entry.pkg}/${entry.sourceFile}`]?.js ?? null;
  },
  recordFetch(entry, projectRoot) {
    recordFetch(projectRoot, entry);
  },
  async loadNotice(pkg) {
    const { openRegistry, projectRegistryPath } = await import("@yakcc/registry");
    const path = projectRegistryPath();
    if (!existsSync(path)) return null;
    const registry = await openRegistry(path);
    try {
      return (await registry.getNotice?.(pkg)) ?? null;
    } finally {
      await registry.close();
    }
  },
  async loadBundle(entry, http, lang) {
    // A root the project's registry holds is written as `yakcc emit --target ts --strict` writes it
    // (the steward 12-25 19:45 on #1667): one function makes both texts.
    const id = `${entry.pkg}/${entry.sourceFile}#${entry.name}`;
    bundleFrom.delete(id);
    const fetched = await emittedRoot(entry, undefined, true);
    if (fetched !== null) {
      bundleFrom.set(id, "closure");
      return lang === "js" ? stripTypes(fetched) : fetched;
    }
    const index = await behaviorFor(entry.pkg, http);
    const { bundleStored } = await import("../behavior.js");
    const stored =
      index === null
        ? null
        : bundleStored(index, `${entry.pkg}/${entry.sourceFile}`, entry.name, lang);
    if (stored !== null) {
      // The package's own stored files, each file it requires among them: its code alone.
      bundleFrom.set(id, "other");
      return stored;
    }
    const emitted = await emittedRoot(entry);
    if (emitted !== null) bundleFrom.set(id, "closure");
    const code =
      emitted ??
      (indexFromServer && http !== undefined
        ? await servedCRoot(await defaultModuleDeps.loadIndex(http), id)
        : null);
    if (emitted === null && code !== null) bundleFrom.set(id, "other");
    return code === null ? null : lang === "js" ? stripTypes(code) : code;
  },
  async loadPackages(entry) {
    // Only a closure the project's registry emitted is known part by part.
    if (bundleFrom.get(`${entry.pkg}/${entry.sourceFile}#${entry.name}`) !== "closure") return [];
    return closurePackages(entry);
  },
  emittedIfReady(entry) {
    return emittedIfReady(entry);
  },
  bundleIfReady(entry) {
    return fetchedIfReady(entry);
  },
  bundleWritten(entry) {
    return fetchWritten(entry);
  },
  prepareBundle(entry) {
    void prepareFetch(entry);
  },
  async embed(t) {
    cachedEmbedder ??= import("@yakcc/contracts").then((c) => c.createLocalEmbeddingProvider());
    const p = await cachedEmbedder;
    return { vector: await p.embed(t), model: p.modelId };
  },
};

/**
 * How a candidate's trust is shown (#1570): its level, and for a claimed-only one, that nothing but
 * the sending peer's word stands behind its description and evidence.
 */
/** The licence of a module's package, where it is offered (#2130 ask 3): "unknown" when none is recorded. */
function licenceShown(e: { readonly licence?: string | null } | undefined): { licence: string } {
  return { licence: e?.licence ?? "unknown" };
}

function trustShown(t: TrustLevel | null | undefined): { trust?: string; caution?: string } {
  if (!t) return {};
  return t === "claimed"
    ? {
        trust: t,
        caution:
          "claimed by a peer only: its description and evidence were not checked by running; reuse it only if it reproduces your examples",
      }
    : { trust: t };
}

/** yakcc_find_modules, over the given dependencies. */
/**
 * The other builds folded into a hit (#1806), with what each says of host APIs, so a model whose
 * task rules out one build's `crypto` can take the one that has none. Absent when there are none.
 */
function otherBuildsShown(h: ModuleHit): { otherBuilds?: { id: string; host: string | null }[] } {
  if (h.otherBuilds.length === 0) return {};
  return { otherBuilds: h.otherBuilds.map((e) => ({ id: e.id, host: hostLine(e) })) };
}

/**
 * Other implementations of the same behavior (#1342 ask 4): definitions that running both on the
 * same inputs found equivalent, the measured-fastest first, then the untimed, smallest first. Any
 * of them does what this candidate does. `timeRatio`: its time ÷ this candidate's, on the inputs
 * both ran (below 1, it is faster there), when the two were timed.
 */
function equivalentsShown(h: ModuleHit): {
  equivalents?: { id: string; module: string; closureTokens: number; timeRatio?: number }[];
} {
  if (!h.equivalents || h.equivalents.length === 0) return {};
  return {
    equivalents: h.equivalents.map((e) => {
      const r = h.equivalentSpeed?.[e.id];
      return {
        id: e.id,
        module: e.text,
        closureTokens: e.closureTokens,
        ...(r !== undefined ? { timeRatio: Math.round(r * 100) / 100 } : {}),
      };
    }),
  };
}

/**
 * Recall by fit (#2024): run every entry outside `hits` whose signature fits the examples, smallest
 * closure first, until `budgetMs` is spent. Returns the runs, the entries that reproduce every
 * example (as hits, to be decided among the rest), and what it did.
 */
export async function recallByFit(
  index: ModuleIndex,
  hits: readonly ModuleHit[],
  examples: readonly ModuleExample[],
  runOne: (entry: ModuleEntry) => Promise<ExampleRun>,
  budgetMs: number = FIT_RECALL_MS,
  /** Retrieval rank by id, from a deeper search than the hits (#2347); unranked roots last. */
  rankOf?: ReadonlyMap<string, number>,
  /** The pack-first arm (#2346 19:15): roots this says are the project's own come after the rest. */
  isOwn?: (entry: ModuleEntry) => boolean,
): Promise<{
  runs: Map<string, ExampleRun>;
  hits: ModuleHit[];
  ids: Set<string>;
  ran: number;
  fitting: number;
  ms: number;
  /** Roots the budget ended before checking (reported; it changes no decision). */
  unchecked: number;
}> {
  const start = Date.now();
  const seen = new Set<string>();
  for (const h of hits) {
    seen.add(h.entry.id);
    for (const o of [...h.otherBuilds, ...(h.equivalents ?? [])]) seen.add(o.id);
  }
  // Those the need's words rank (rankOf: a deep retrieval, #2347) first, in that order; then the
  // smallest closures. B16's lowest-allowed-version: a session's long need kept semver's
  // minVersion (813 lines) out of the 40 recalled, and smallest-first never reached it.
  const order = index.entries
    .filter((e) => !seen.has(e.id))
    .sort(
      (x, y) =>
        (isOwn === undefined ? 0 : Number(isOwn(x)) - Number(isOwn(y))) ||
        (rankOf?.get(x.id) ?? Number.MAX_SAFE_INTEGER) -
          (rankOf?.get(y.id) ?? Number.MAX_SAFE_INTEGER) ||
        x.closure.length - y.closure.length ||
        x.closureTokens - y.closureTokens,
    );
  const runs = new Map<string, ExampleRun>();
  const found: ModuleHit[] = [];
  const ids = new Set<string>();
  let ran = 0;
  let fitting = 0;
  let nearMisses = 0;
  let unchecked = 0;
  for (const [n, e] of order.entries()) {
    if (Date.now() - start >= budgetMs) {
      unchecked = order.length - n;
      break;
    }
    const source = index.sources[e.closure[0] as string];
    if (source === undefined) continue;
    const read = await rootSignature(source, e.name).catch(() => null);
    const sig = read !== null && isCRoot(e) ? { ...read, c: true } : read;
    if (sig === null || !fitsExamples(sig, examples)) continue;
    fitting++;
    const r = await runOne(e);
    ran++;
    if (r.executable === true && r.passed === r.total) {
      runs.set(e.id, r);
      ids.add(e.id);
      found.push({ entry: e, score: 0, channels: [], otherBuilds: [] });
    } else if (
      // A near miss is listed too, never decided (#2347): every example but one, of three or
      // more. semver's minVersion throws where a task wants null for an invalid range; B16
      // phase 6 sessions shown it at 3 of 4 fetched it and caught the throw.
      r.executable === true &&
      r.total >= 3 &&
      r.passed === r.total - 1 &&
      r.onlyThrows !== true &&
      nearMisses < FIT_NEAR_MISSES
    ) {
      nearMisses++;
      runs.set(e.id, r);
      ids.add(e.id);
      found.push({ entry: e, score: 0, channels: [], otherBuilds: [] });
    }
  }
  return { runs, hits: found, ids, ran, fitting, ms: Date.now() - start, unchecked };
}

/**
 * Whether an entry is the project's own code (#2346, the pack-first arm): its package has no
 * version, or its name is the name in the package.json of the directory the server runs in. The
 * same rule as the gate's ownCardsFree (hooks-base isOwnPackage), read once per call.
 */
export function ownEntryTest(
  cwd: string = process.cwd(),
): (entry: { readonly pkg: string }) => boolean {
  let own: string | undefined;
  try {
    const name = (
      JSON.parse(readFileSync(joinPath(cwd, "package.json"), "utf8")) as {
        name?: unknown;
      }
    ).name;
    if (typeof name === "string") own = name;
  } catch {
    own = undefined;
  }
  return (entry) => {
    const at = entry.pkg.lastIndexOf("@");
    if (at <= 0) return true;
    return entry.pkg.slice(0, at) === own;
  };
}

/** The ask for parts (#2023): the parts the need reads as, when it reads as several. */
function partsAsk(need: string): { parts: { seen: string[]; want: string } } | undefined {
  const seen = splitParts(need);
  return seen.length >= 2
    ? {
        parts: {
          seen,
          want: "for each part you need, its signature and two or more examples (one item, not the list your task loops over)",
        },
      }
    : undefined;
}

const PARTS_ANSWER =
  "Your need reads as several parts. If a part is one you would write, call again with parts: [{ need, signature, examples }] (one entry per part, two or more examples each) and round: 2; each part is decided by running.";

/**
 * yakcc_find_modules over the given dependencies. `asks` is the project's experiment-arm setting
 * (#2034): off, the tool is as before #2023 (no `round` or `parts`, nothing asked); on, it asks
 * once (#2023, not adopted as the default).
 */
/** What `specialize` gives: the specialized root and its size, or why there is none. */
export type SpecializedRoot =
  | {
      readonly root: string;
      readonly exportName: string;
      readonly bytes: { readonly general: number; readonly specialized: number };
    }
  | { readonly refused: string };

/**
 * How an example is written so the call parses (the steward's 14:40 ruling 5, #1667 12-23). The
 * client parses a tool call's input as JSON before the server sees it, so the server cannot
 * tolerate what fails there; on cal.diy a session lost calls to `"args": [undefined]` (30111) and
 * to a line break inside an argument string (30461). Values JSON has no word for are written as the
 * tagged values the runner already decodes.
 */
export const EXAMPLES_JSON =
  'Write the examples as JSON, not JavaScript: a line break inside a string as \\n; undefined as { "$type": "undefined" }, NaN as { "$type": "NaN" }, Infinity as { "$type": "Infinity" }, a BigInt as { "$bigint": "123" }, bytes (a Uint8Array or Buffer) as { "$bytes": [97, 98, 99] }. Any other "$type" is refused, not guessed at.';

export function makeFindModulesTool(
  deps: ModuleToolDeps = defaultModuleDeps,
  opts: {
    readonly asks?: boolean;
    readonly checkClaims?: boolean;
    /** The pack-first arm (#2346 19:15); `yakcc_lookup` only runs on a budget, so only it differs. */
    readonly packFirst?: boolean;
  } = {},
): ToolModule {
  const asks = opts.asks ?? projectArm().settings.asks;
  const checkClaims = opts.checkClaims ?? projectArm().settings.checkClaims;
  const packFirst = opts.packFirst ?? projectArm().settings.packFirst;
  const tool: ToolModule = {
    name: "yakcc_find_modules",
    description:
      "Find existing modules that implement a capability you need, before writing it. Describe the need in one or two sentences, in your own words (what it takes, what it returns, the behavior that matters); no code. Returns up to k candidate modules with descriptive names. Read them and reuse one only if its description matches your need; if none does, write the code yourself. closureTokens is roughly what writing the module would cost.",
    inputSchema: {
      type: "object",
      properties: {
        need: { type: "string", description: "The capability you need, in one or two sentences." },
        spec: {
          type: "object",
          description:
            'A need-spec, instead of need and examples (#1854): { need, examples, postconditions?, effects?, inputs?, output? }. postconditions are JavaScript function expressions (out, ...args) => boolean, checked on every example that does not throw, so each must hold on every example: guard what an example lacks, e.g. "(out, v) => out !== v && (!v.a || out.a !== v.a)" for a deep copy; an example may then give args alone. Give examples of the part a module would do: one item, not the list the task loops over. effects lists the host APIs allowed, as the index names them: random, io, timers, node:<builtin>; [] for none (time, any use of Date, is always allowed). Every candidate is run on the examples and postconditions, and the result says which one to reuse, if any.',
          properties: {
            need: { type: "string" },
            examples: { type: "array", maxItems: 20, description: EXAMPLES_JSON },
            postconditions: { type: "array", maxItems: 10, items: { type: "string" } },
            heldOut: { type: "array", maxItems: 20 },
            effects: { type: "array", items: { type: "string" } },
            inputs: { type: "array" },
            output: { type: "string" },
          },
          required: ["need", "examples"],
        },
        examples: {
          type: "array",
          maxItems: 20,
          description: `Example calls of the need, from your task: { args: [...], returns: value } or { args: [...], throws: true }. Each candidate is run on them; with two or more, the result says which one to reuse, if any. ${EXAMPLES_JSON}`,
          items: {
            type: "object",
            properties: {
              args: { type: "array" },
              returns: {},
              throws: { type: "boolean" },
            },
            required: ["args"],
          },
        },
        heldOut: {
          type: "array",
          maxItems: 20,
          description:
            "Examples you did not use to choose, in the shape of examples. When no candidate reproduces your examples as called and one does with an argument fixed (isUUID(s, 4)), these decide it.",
        },
        k: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "How many candidates (default 5).",
        },
        ...(asks
          ? {
              round: {
                type: "integer",
                minimum: 1,
                maximum: 2,
                description:
                  "2 when you are answering this tool's ask (#2023): the result then asks nothing more and decides as it can.",
              },
              parts: {
                type: "array",
                maxItems: 6,
                description:
                  "Answering an ask for parts: each part of the need with its signature and two or more examples, { need, signature?, examples }. Each part is searched and decided by running; pass round: 2.",
                items: {
                  type: "object",
                  properties: {
                    need: { type: "string" },
                    signature: { type: "string" },
                    examples: { type: "array", maxItems: 20 },
                  },
                  required: ["need", "examples"],
                },
              },
            }
          : {}),
      },
      additionalProperties: false,
    },
    async handler(args, http) {
      const a = (args ?? {}) as {
        need?: unknown;
        k?: unknown;
        examples?: unknown;
        spec?: unknown;
        round?: unknown;
        parts?: unknown;
        heldOut?: unknown;
        /** The running budget, from yakcc_lookup only (#2347). */
        budgetMs?: unknown;
        /** When the call's budget ends, epoch ms, from yakcc_lookup only (#2346 19:15). */
        deadline?: unknown;
      };
      if (!asks) {
        // The arm without asks (#2034): the arguments of an answer are not this tool's.
        a.round = undefined;
        a.parts = undefined;
      }
      if (a.round !== undefined && a.round !== 1 && a.round !== 2)
        return error("invalid_input", "round must be 1 or 2");
      const answering = !asks || a.round === 2;
      // The answer round of an ask (#2023). Without asks (the default arm) there is no answer round, so
      // several candidates that pass are still told apart, or decided by the fixed rule, in the one call
      // (#2347, steward 00:05 UTC 12-28, (i)): only the ask itself is the asks arm's.
      const answerRound = asks && a.round === 2;
      if (a.parts !== undefined) {
        // Each part searched and decided as a need of its own, asking nothing (#2023).
        if (
          !Array.isArray(a.parts) ||
          a.parts.length === 0 ||
          a.parts.length > 6 ||
          !a.parts.every(
            (p) =>
              p !== null &&
              typeof p === "object" &&
              typeof (p as { need?: unknown }).need === "string" &&
              isExamples((p as { examples?: unknown }).examples),
          )
        )
          return error(
            "invalid_input",
            "parts must be 1 to 6 of { need: string, signature?: string, examples: [...] }",
          );
        const out: unknown[] = [];
        for (const p of a.parts as { need: string; signature?: string; examples: unknown }[]) {
          const need = p.signature ? `${p.need} (${p.signature})` : p.need;
          const r = await tool.handler(
            { need, examples: p.examples, round: 2, ...(a.k !== undefined ? { k: a.k } : {}) },
            http,
          );
          const body = JSON.parse((r[0] as { text: string }).text) as Record<string, unknown>;
          out.push({
            need: p.need,
            ...(body.error !== undefined
              ? { error: body.error, message: body.message }
              : {
                  decision: body.decision,
                  ...(body.id !== undefined ? { id: body.id } : {}),
                  ...(body.fetch !== undefined ? { fetch: body.fetch } : {}),
                  ...(body.caveat !== undefined ? { caveat: body.caveat } : {}),
                  why: body.why,
                  candidates: (body.candidates as unknown[] | undefined)?.slice(0, 3),
                }),
          });
        }
        return text({
          parts: out,
          note: "Each part was decided by running its examples. Reuse a part's decided module with its fetch line; write the parts decided none, and the code that joins them.",
        });
      }
      let spec: NeedSpec | undefined;
      const ignored: string[] = [];
      if (a.spec !== undefined) {
        // Lenient where nothing is decided (B18 S3: two valid specs were refused, a turn each):
        // a need or examples given beside the spec fill what it lacks, and inputs or output in
        // another shape are dropped, since they inform and do not decide.
        const raw = { ...(typeof a.spec === "object" && a.spec !== null ? a.spec : {}) } as Record<
          string,
          unknown
        >;
        if (raw.need === undefined && a.need !== undefined) raw.need = a.need;
        if (raw.examples === undefined && a.examples !== undefined) raw.examples = a.examples;
        if (raw.heldOut === undefined && a.heldOut !== undefined) raw.heldOut = a.heldOut;
        for (const k of ["inputs", "output"] as const)
          if (
            raw[k] !== undefined &&
            validateNeedSpec({ need: "x", examples: [], [k]: raw[k] }).ok !== true
          ) {
            delete raw[k];
            ignored.push(k);
          }
        a.need = undefined;
        a.examples = undefined;
        const v = validateNeedSpec(raw);
        if (!v.ok) return error("invalid_input", v.errors.join("; "));
        const read = (v.spec.postconditions ?? []).map((p) => ({ p, as: asPostcondition(p) }));
        const bad = read.filter((r) => r.as === undefined).map((r) => r.p);
        if (bad.length > 0)
          return error(
            "invalid_input",
            `not a function expression: ${bad.map((p) => p.slice(0, 60)).join("; ")}`,
          );
        // A postcondition that calls a helper it does not define fails on every candidate (B19 S2:
        // "dist(b, a)", "levenshteinCheck(a, b)"); say so, so the writer can inline it.
        const posts = read.map((r) => r.as as string);
        for (const p of posts) {
          const missing = await undefinedNames(`const __post = (${p});`).catch(() => []);
          if (missing.length > 0)
            return error(
              "invalid_input",
              `postcondition ${p.slice(0, 60)} reads ${missing.join(", ")}, which the sandbox does not define (no host globals, no helpers): write it inline`,
            );
        }
        spec = posts.length > 0 ? { ...v.spec, postconditions: posts } : v.spec;
        a.need = spec.need;
        a.examples = spec.examples;
        a.heldOut = spec.heldOut;
      }
      if (typeof a.need !== "string" || a.need.trim().length === 0)
        return error("invalid_input", "need (or spec) must be given: a non-empty string");
      if (spec === undefined && a.heldOut !== undefined && !isExamples(a.heldOut))
        return error(
          "invalid_input",
          "heldOut must be at most 20 of { args: [...], returns: value } or { args: [...], throws: true }",
        );
      if (spec === undefined && a.examples !== undefined && !isExamples(a.examples))
        return error(
          "invalid_input",
          "examples must be at most 20 of { args: [...], returns: value } or { args: [...], throws: true }",
        );
      // A value the runner cannot decode is refused by name, before anything runs on it (the
      // steward, #2347 12-29 18:45): run as a plain object, it fails the module that would do the job.
      {
        const unread =
          unreadExamples(a.examples as ModuleExample[] | undefined) ??
          unreadExamples(a.heldOut as ModuleExample[] | undefined, "heldOut");
        if (unread !== null) return error("invalid_input", unread);
      }
      if (
        a.k !== undefined &&
        (typeof a.k !== "number" || !Number.isInteger(a.k) || a.k < 1 || a.k > 10)
      )
        return error("invalid_input", "k must be an integer between 1 and 10");
      let index: ModuleIndex;
      try {
        index = await deps.loadIndex(http);
      } catch (err) {
        return searchFailure("index_unavailable", err);
      }
      try {
        const q = await deps.embed(a.need);
        if (q.model !== index.model)
          return error(
            "model_mismatch",
            `the index was built with ${index.model}, the query embedded with ${q.model}`,
          );
        // A spec decides by running, so it recalls wide (#1854: the oracle deep-copy need ranked
        // cloneDeep 25th) and shows only the k best after running.
        const shown = (a.k as number | undefined) ?? 5;
        const examples = (a.examples as ModuleExample[] | undefined) ?? [];
        // Examples decide by running too, so they recall as wide (#1885: semver's compare ranked
        // 11th for "compare two semantic version strings", among cards that read alike).
        const decides = spec !== undefined || examples.length > 0;
        const hits = searchModules(index, q.vector, a.need, {
          k: decides ? Math.max(SPEC_RECALL, shown) : shown,
        });
        // A package's inner roots are candidates only where running decides (#2024), recalled
        // apart from the exported ones.
        if (decides)
          hits.push(...searchModules(index, q.vector, a.need, { k: INNER_RECALL, inner: "only" }));
        const posts = spec?.postconditions ?? [];
        if (examples.length > 0) {
          // Decide by running, not by score (#1569): every candidate on the need's examples.
          const runs = new Map<string, ExampleRun>();
          // Each candidate as loaded, to run it again on generated inputs (#2023).
          const loadedById = new Map<string, Loaded>();
          const runOne = async (entry: ModuleEntry): Promise<ExampleRun> => {
            const ruledOut = outsideEffects(hostLine(entry), spec?.effects);
            if (ruledOut.length > 0)
              return {
                executable: false,
                reason: `uses ${ruledOut.join(", ")}, which the spec's effects do not allow`,
              };
            const parts = moduleSource(index, entry.id) ?? [];
            const source = await withValueLeaves(parts.map((p) => p.source).join("\n"));
            // What the root reaches, not its whole file: a sync root beside an async one runs.
            const asynchronous = asynchronousReason(source);
            if (asynchronous !== null) return { executable: false, reason: asynchronous };
            const own = index.sources[entry.closure[0] as string];
            const read =
              own === undefined ? null : await rootSignature(own, entry.name).catch(() => null);
            const sig = read !== null && isCRoot(entry) ? { ...read, c: true } : read;
            if (sig !== null && !kindsAdmit(sig, examples))
              return {
                executable: false,
                reason: `its parameters are declared (${sig.kinds.map((k) => k ?? "any").join(", ")}), which the examples' arguments are not`,
              };
            // The stored module first (#1705): a closure holds definitions, not the module-level
            // values they read (semver's MAX_LENGTH, uuid's byteToHex table), so most closures
            // cannot run.
            // What its code reads of the machine, marked whatever the runs show (#2346 12-24 19:40).
            const reads = machineCheckOn()
              ? machineReads(await reachedSource(source, entry.name).catch(() => source))
              : [];
            const marked = (r: ExampleRun): ExampleRun =>
              r.executable && reads.length > 0 ? { ...r, reads } : r;
            const stored = await deps.loadRunnable?.(entry, http).catch(() => null);
            if (stored) {
              loadedById.set(entry.id, stored);
              return marked(runWithAdapters(stored, examples, posts));
            }
            // A closure that reads a name it does not define cannot be judged by running it.
            const missing = await undefinedNames(source).catch(() => [] as string[]);
            return missing.length > 0
              ? {
                  executable: false,
                  reason: `its closure does not define ${missing.slice(0, 5).join(", ")}`,
                }
              : (() => {
                  let loaded: Loaded;
                  try {
                    loaded = loadFunction(source, entry.name);
                  } catch (err) {
                    return {
                      executable: false,
                      reason: err instanceof Error ? err.message : String(err),
                    };
                  }
                  loadedById.set(entry.id, loaded);
                  return marked(runWithAdapters(loaded, examples, posts));
                })();
          };
          // A time budget (#2347, yakcc_lookup only): candidates in rank order until it runs out;
          // the rest are listed as not run. find_modules passes none and runs every candidate.
          // yakcc_lookup passes the end of its whole call (#2346, steward 12-23 19:15: answers came
          // at 5.2-5.9 s on a 3.5 s budget, the search and the first load outside it); a candidate
          // still running when it ends is listed as not run, so one slow load does not overrun it.
          const deadline =
            typeof a.deadline === "number"
              ? a.deadline
              : typeof a.budgetMs === "number" && a.budgetMs > 0
                ? Date.now() + a.budgetMs
                : Number.POSITIVE_INFINITY;
          const left = () => deadline - Date.now();
          const inTime = async (entry: ModuleEntry): Promise<ExampleRun> => {
            if (left() <= 0) return NOT_RUN;
            if (deadline === Number.POSITIVE_INFINITY) return runOne(entry);
            let timer: ReturnType<typeof setTimeout> | undefined;
            const late = new Promise<ExampleRun>((res) => {
              timer = setTimeout(() => res(NOT_RUN), Math.max(0, left()));
            });
            try {
              return await Promise.race([runOne(entry), late]);
            } finally {
              clearTimeout(timer);
            }
          };
          const isOwn = packFirst ? ownEntryTest() : undefined;
          const runOrder =
            isOwn === undefined
              ? hits
              : [...hits].sort((x, y) => Number(isOwn(x.entry)) - Number(isOwn(y.entry)));
          for (const h of runOrder) runs.set(h.entry.id, await inTime(h.entry));
          // Recall by fit (#2024): past the prose, every root whose parameters fit the examples'
          // arguments, the smallest closures first, for FIT_RECALL_MS. What reproduces the examples
          // joins the candidates whatever its card says; what does not is not shown.
          const fit = await recallByFit(
            index,
            hits,
            examples,
            inTime,
            Math.max(0, Math.min(deps.fitBudgetMs ?? FIT_RECALL_MS, left())),
            new Map(
              searchModules(index, q.vector, a.need as string, {
                k: FIT_RECALL_RANKED,
                depth: FIT_RECALL_RANKED,
                inner: true,
              }).map((h, i) => [h.entry.id, i]),
            ),
            isOwn,
          );
          for (const [id, r] of fit.runs) runs.set(id, r);
          hits.push(...fit.hits);
          // Those that reproduce every example first; then those that ran and reproduce some; then
          // those that ran and reproduce none; then those that could not run. One that ran tells
          // the agent more (its failed examples, what it got) than one that could not: with those
          // that could not run first, a list cut at k could hold none that ran while the decision
          // says none reproduces the examples (#2200).
          const tier = (id: string): number => {
            const r = runs.get(id);
            if (r?.executable !== true) return 3;
            // One that passes only what should throw is no partial match (#2960 row 4).
            return r.passed === r.total ? 0 : r.passed > 0 && r.onlyThrows !== true ? 1 : 2;
          };
          const share = (id: string): number => {
            const r = runs.get(id);
            return r?.executable === true && r.total > 0 ? r.passed / r.total : 0;
          };
          // Within a tier, by trust (#1570): corroborated first, a peer's claimed-only one last.
          const ordered = hits
            .map((h, i) => ({ h, i }))
            .sort(
              (x, y) =>
                tier(x.h.entry.id) - tier(y.h.entry.id) ||
                // Among those that reproduce some, the one that reproduces more first (#2347): a
                // near miss recalled by fit is not cut below five that each reproduce one.
                share(y.h.entry.id) - share(x.h.entry.id) ||
                trustRank(x.h.entry.trust) - trustRank(y.h.entry.trust) ||
                x.i - y.i,
            )
            .map(({ h }) => h);
          // A package's inner root against its exported ones (#2024).
          const aside = innerSetAside(
            ordered.filter((h) => tier(h.entry.id) === 0).map((h) => h.entry),
          ).drop;
          let decided: ReturnType<typeof decideByExamples> & {
            fetch?: string;
            equivalentOnEvidence?: number;
          } = decideByExamples(
            ordered.map((h) => h.entry.id).filter((id) => !aside.has(id)),
            runs,
            examples.length,
            new Map(hits.map((h) => [h.entry.id, h.entry.closure])),
            new Set(
              namedBy(
                hits.map((h) => h.entry),
                a.need as string,
              ).map((i) => hits[i]?.entry.id as string),
            ),
          );
          const passingCount = ordered.filter((h) => tier(h.entry.id) === 0).length;
          // Several pass and none calls the others (#2023): run them on generated inputs and ask
          // which result the need wants; if none tells them apart, decide the smallest, saying so.
          let distinguishAsk: { args: readonly unknown[]; results: unknown }[] | undefined;
          // Validators the generated inputs never made accept anything (#2960 row 1): agreeing only
          // on rejections, they are not called equivalent, and no fixed rule picks one.
          let unexercised = false;
          const among = decided.passing ?? [];
          if (
            decided.decision === "ambiguous" &&
            !answerRound &&
            among.length > 1 &&
            among.every((id) => {
              const r = runs.get(id);
              return loadedById.has(id) && r?.executable === true && r.adapter === undefined;
            })
          ) {
            const { picked, tried, accepted, booleans } = distinguish(
              new Map(among.map((id) => [id, loadedById.get(id) as Loaded])),
              [
                // A written-instead-of link's example first (#2793 P5 (3)): an input already shown
                // to tell an atom apart from one written instead of it.
                ...linkInputs(
                  among.map((id) => hits.find((h) => h.entry.id === id)?.entry),
                  examples[0]?.args.length ?? 0,
                ),
                ...generateInputs(examples, spec?.inputs),
              ],
            );
            if (picked.length > 0) distinguishAsk = picked;
            else if (tried > 0 && booleans && accepted === 0) {
              unexercised = true;
              decided = {
                ...decided,
                why: `${among.length} candidates reproduce every example, but none of the ${tried} generated inputs was accepted by any of them, so nothing tested what each accepts: they may accept different inputs (read each card's description). Give an example of another input that should be accepted, or pick one by what it states`,
              };
            } else if (tried > 0) {
              const smallest = byFixedRule(
                among,
                hits.map((h) => h.entry),
              );
              decided = {
                decision: "reuse",
                id: smallest,
                equivalent: among.filter((i) => i !== smallest),
                equivalentOnEvidence: tried,
                why: `${among.length} candidates reproduce every example and give the same result on ${tried} generated inputs of the spec's types: equivalent on that evidence, so the smallest is decided`,
              };
            }
          }
          // Several still pass and nothing tells them apart (#2201): no generated input could be
          // made, or one of them needs an adapter or did not load, so none was run. They agree on
          // every input given, so a fixed rule decides instead of leaving the session a result it
          // drops (B3 v2 next-ai #1053: ran 8, passed 8, kept 0). Candidates that disagree keep
          // their ask; the answer round and the arm without asks (#2034) are as before.
          if (
            decided.decision === "ambiguous" &&
            !answerRound &&
            distinguishAsk === undefined &&
            !unexercised &&
            among.length > 1
          ) {
            const chosen = byFixedRule(
              among,
              hits.map((h) => h.entry),
            );
            decided = {
              decision: "reuse",
              id: chosen,
              equivalent: among.filter((i) => i !== chosen),
              why: `${among.length} candidates reproduce every example and nothing given tells them apart: the smallest is decided (then the most trusted, then by name); the others are listed as equivalent on the examples`,
            };
          }
          // Nothing reproduces the examples as called (#2022 step 3): a candidate may with one
          // more argument fixed to a value its own source names. Held-out examples decide it.
          const heldOut = (a.heldOut as ModuleExample[] | undefined) ?? [];
          let bound: Awaited<ReturnType<typeof searchBindings>> | undefined;
          if (decided.decision === "none" && examples.length >= MIN_EXAMPLES && left() > 0) {
            const tried = ordered
              .filter(
                (h) => runs.get(h.entry.id)?.executable === true && loadedById.has(h.entry.id),
              )
              .map((h, i) => {
                const r = runs.get(h.entry.id);
                return { h, i, passed: r?.executable === true ? r.passed : 0 };
              })
              .sort((x, y) => y.passed - x.passed || x.i - y.i);
            const candidates: Parameters<typeof searchBindings>[0][number][] = [];
            for (const { h } of tried) {
              if (candidates.length >= BINDING_ROOTS * 3) break;
              const source =
                (await deps.loadModuleSource?.(h.entry, http).catch(() => null)) ??
                (moduleSource(index, h.entry.id) ?? []).map((p) => p.source).join("\n");
              candidates.push({
                id: h.entry.id,
                name: h.entry.name,
                loaded: loadedById.get(h.entry.id) as Loaded,
                source,
              });
            }
            bound = await searchBindings(candidates, examples, posts, heldOut);
            const shownBound = bound.passing.map((p) => ({
              id: p.id,
              call: p.call,
              bind: { position: p.binding.position, value: p.binding.value },
              from: p.binding.from,
              ...(p.heldOut !== undefined ? { heldOut: p.heldOut } : {}),
            }));
            if (bound.passing.length > 0 && heldOut.length === 0)
              decided = {
                decision: "unverified",
                bound: shownBound,
                why: `no candidate reproduces every example as called; with one argument fixed to a value its source names, ${bound.passing.length === 1 ? "one does" : `${bound.passing.length} do`}. Give heldOut examples (two or more you did not use to choose) to decide`,
              } as typeof decided;
            else if (bound.passing.length === 1) {
              const p = bound.passing[0] as BoundPass;
              // The specialized root, where one can be derived: smaller, and checked against the
              // general root. Otherwise the general root, called as `call` (DEC-SPECIALIZE-001).
              let specialized: SpecializedRoot | undefined;
              if (deps.specialize !== undefined)
                specialized = await deps
                  .specialize(p.id, p.binding.position, p.binding.value)
                  .catch((e: unknown) => ({
                    refused: e instanceof Error ? e.message : String(e),
                  }));
              decided = {
                decision: "reuse",
                id: p.id,
                bound: {
                  ...shownBound[0],
                  ...(specialized !== undefined
                    ? "root" in specialized
                      ? { specialized }
                      : { specializeRefused: specialized.refused.slice(0, 300) }
                    : {}),
                },
                why: `reproduces every example and every held-out example called as ${p.call}, a value its own source names (${p.binding.from})${specialized !== undefined && "root" in specialized ? `; its specialized root ${specialized.root} is that call with the argument fixed, ${specialized.bytes.specialized} bytes against ${specialized.bytes.general}` : ""}`,
              } as typeof decided;
            } else if (bound.passing.length > 1)
              decided = {
                decision: "ambiguous",
                bound: shownBound,
                why: `${bound.passing.length} fixed arguments reproduce every example and every held-out example: give a held-out example that tells them apart`,
              } as typeof decided;
          }
          // None reproduces the examples, but the budget left some unrun: that is not a "none".
          const notRun = [...runs.values()].filter(
            (r) => r.executable === false && r.notRun,
          ).length;
          const ranAny = [...runs.values()].some((r) => r.executable === true);
          // Every card shown ran and failed an example (#2793 wave 1, the steward 14:40 UTC 01-02): the
          // answer says so, with how many ran and how many did not, and does not ask the session to
          // "decide by reading" cards that have each failed one of its examples. Cards that ran are
          // shown above those that did not (#2200), so every card shown ran when at least k ran; with
          // fewer, a card not run is shown, and reading it is still the way to decide.
          const ran = [...runs.values()].filter((r) => r.executable === true).length;
          if (decided.decision === "none" && notRun > 0 && ran >= shown) {
            decided = {
              decision: "unverified",
              why: `none of the ${ran} candidate${ran === 1 ? "" : "s"} that ran reproduces your examples; ${notRun} more ${notRun === 1 ? "was" : "were"} not run within the time budget. Write it yourself, or call again with a narrower need`,
            } as typeof decided;
          } else if (decided.decision === "none" && notRun > 0)
            decided = {
              decision: "unverified",
              why: `none of the candidates that ran reproduces every example; ${notRun} were not run within the time budget. Decide by reading, or write it yourself`,
            } as typeof decided;
          // The budget ran out before any candidate ran: say so, not that none could be run.
          else if (decided.decision === "unverified" && !ranAny && notRun > 0)
            decided = {
              decision: "unverified",
              why: `none of the candidates was run: the time budget ran out first (${notRun} not run). Decide by reading, or write it yourself`,
            } as typeof decided;
          // Examples that all expect one result (#2347, the steward 01:45 UTC 12-28) show nothing a
          // candidate that returns that result anywhere would not also show: on set 1's iban-valid,
          // four valid IBANs expecting true decided reuse of semver-parser's isString. No reuse or
          // ambiguous is decided from them; the answer asks for an example whose result differs (a
          // throw counts as one). The cards still show.
          const results = new Set(
            examples.map((e) =>
              e.throws === true ? "throws" : "returns" in e ? valueKey(e.returns) : "?",
            ),
          );
          if (
            (decided.decision === "reuse" || decided.decision === "ambiguous") &&
            examples.length >= MIN_EXAMPLES &&
            results.size === 1 &&
            // A function given the same arguments each time (a nullary one) has one result to give.
            new Set(examples.map((e) => JSON.stringify(e.args))).size > 1 &&
            !results.has("throws") &&
            !results.has("?")
          )
            decided = {
              decision: "same-result-examples",
              why: `every example expects the same result (${shownKey([...results][0] as string)}), so a candidate that reproduces them shows nothing about your need. Add an example whose result differs (for a check, one that fails) and call again`,
            } as unknown as typeof decided;
          // A reuse decided while the budget left candidates unrun says how many ran and how many
          // did not (the steward 01:45 UTC 12-28): "the only one of those run", not "the only one".
          else if (decided.decision === "reuse" && notRun > 0) {
            const ran = [...runs.values()].filter((r) => r.executable === true).length;
            decided = {
              ...decided,
              why: `${String(decided.why).replace("the only candidate that reproduces every example", `the only one of the ${ran} candidates run that reproduces every example`)}; ${notRun} were not run within the time budget`,
            } as typeof decided;
          }
          // Nothing reproduces the examples, but some return values of the same shape on every one
          // they fail (#2347 (ii)): the session's expected values may be the wrong ones. Their outputs
          // are shown beside them, with each one's contract line; nothing is decided.
          if (decided.decision === "none" && examples.length >= MIN_EXAMPLES) {
            const shown = checkCandidates(
              ordered.map((h) => ({
                id: h.entry.id,
                contract: (h.entry.text.split("\n")[0] ?? h.entry.id).slice(0, 300),
              })),
              runs,
              loadedById,
              examples,
            );
            if (shown.length > 0) {
              const differ = shown.some((x, i) =>
                shown
                  .slice(i + 1)
                  .some((y) =>
                    x.outputs.some((o) =>
                      y.outputs.some((p) => p.args === o.args && p.returns !== o.returns),
                    ),
                  ),
              );
              decided = {
                decision: "check",
                check: shown,
                ...(differ ? { checkDiffer: true } : {}),
                why: `no candidate reproduces your expected values, but ${shown.length === 1 ? "one returns values" : `${shown.length} return values`} of the same shape on your arguments: your expected values may be wrong`,
              } as unknown as typeof decided;
            }
          }
          const askParts =
            !answering && decided.decision !== "reuse" ? partsAsk(a.need as string) : undefined;
          const ask =
            distinguishAsk !== undefined || askParts !== undefined
              ? {
                  ...(distinguishAsk !== undefined ? { distinguish: distinguishAsk } : {}),
                  ...(askParts ?? {}),
                }
              : undefined;
          const decidedEntry =
            decided.decision === "reuse" ? hits.find((h) => h.entry.id === decided.id) : undefined;
          // Its text is made from now, so the agent's fetch finds it ready or nearer (the steward,
          // #1667 12-26 18:45).
          if (decidedEntry !== undefined) deps.prepareBundle?.(decidedEntry.entry);
          const suspect = decided.decision === "none" ? suspectChecks(runs) : [];
          const shownHits = ordered.slice(0, Math.max(shown, passingCount));
          // The lines a fetch writes, for the card's size (#2634 item 13: a card said ~8 lines from
          // the closure's tokens, and the fetch wrote 155). The bundle is the one yakcc_get_module
          // writes into a TypeScript file. Before it exists, the emitter's raw text the warm-up
          // made bounds it from above; a card never gives an estimate as a measure (the steward,
          // #1667 12-27 08:00: `~27 lines` for a fetch that wrote 4,207).
          const writes = new Map<string, number>();
          const upTo = new Map<string, number>();
          const shapes = new Map<string, string>();
          for (const h of shownHits) {
            const bundle =
              deps.bundleIfReady !== undefined
                ? deps.bundleIfReady(h.entry)
                : await deps.loadBundle?.(h.entry, http, "ts").catch(() => null);
            if (typeof bundle === "string") {
              writes.set(h.entry.id, bundle.split("\n").length);
              const line = machineShapedLine(textShape(bundle, h.entry.name));
              if (line !== undefined) shapes.set(h.entry.id, line);
            } else {
              const raw = deps.emittedIfReady?.(h.entry);
              if (typeof raw === "string") upTo.set(h.entry.id, raw.split("\n").length);
            }
          }
          return text({
            candidates: shownHits.map((h, i) => ({
              pick: i + 1,
              id: h.entry.id,
              module: h.entry.text,
              closureTokens: h.entry.closureTokens,
              ...((n) => (n !== undefined ? { writesLines: n } : {}))(writes.get(h.entry.id)),
              ...((n) => (n !== undefined ? { writesUpToLines: n } : {}))(upTo.get(h.entry.id)),
              ...((t) => (t !== undefined ? { textShape: t } : {}))(shapes.get(h.entry.id)),
              ...licenceShown(h.entry),
              ...trustShown(h.entry.trust),
              ...otherBuildsShown(h),
              ...equivalentsShown(h),
              examples: runs.get(h.entry.id),
              ...(checkClaims || nearMiss(runs.get(h.entry.id))
                ? ((got) => (got.length > 0 ? { got } : {}))(
                    ((loaded) =>
                      loaded === undefined
                        ? []
                        : failuresShown(loaded, examples, runs.get(h.entry.id)))(
                      loadedById.get(h.entry.id),
                    ),
                  )
                : {}),
              ...(h.entry.inner === true ? { inner: true } : {}),
              ...(fit.ids.has(h.entry.id) ? { recalled: "by fit" } : {}),
            })),
            ...(({ passing: _p, ...rest }) => rest)(decided),
            ...(ask !== undefined
              ? {
                  ask,
                  answer: [
                    distinguishAsk !== undefined
                      ? asks
                        ? "The candidates differ on these inputs. Add the result your need wants for each as an example (with the examples you gave) and call again with round: 2; the examples will decide."
                        : "The candidates differ on these inputs. Add the result your need wants for one of them as an example (with the examples you gave) and call again; the examples will decide."
                      : undefined,
                    askParts !== undefined ? PARTS_ANSWER : undefined,
                  ]
                    .filter(Boolean)
                    .join(" "),
                }
              : {}),
            ...(decidedEntry?.entry.inner === true
              ? {
                  inner: `not ${decidedEntry.entry.pkg}'s public entry: the package does not export it. yakcc_get_module writes it with what it reads.`,
                }
              : {}),
            fitRecall: { ran: fit.ran, fitting: fit.fitting, ms: fit.ms },
            ...(bound !== undefined
              ? {
                  bindingSearch: {
                    roots: bound.tried,
                    passing: bound.passing.length,
                    ms: bound.ms,
                  },
                }
              : {}),
            // The decided module's fetch, ready to call (B18 S3: 4 of 8 sessions whose spec
            // search decided a module wrote the code themselves instead).
            ...(decided.decision === "reuse" && decided.id !== undefined
              ? {
                  fetch: `yakcc_get_module({ id: ${JSON.stringify(decided.id)}, into: "<your file>", append: "<your code that calls it${(decided as { bound?: unknown }).bound !== undefined ? ", as bound.call shows" : ""}>" })`,
                }
              : {}),
            // B18 S3 r1854c: both deep-copy searches that decided none had a postcondition that
            // fails on an example it was not written for (out.nested !== v.nested, on a value
            // with no nested), which fails cloneDeep too.
            ...(suspect.length > 0
              ? {
                  suspect: `no candidate passes ${suspect.slice(0, 5).join(", ")}. If a module should, that part of the spec may be wrong: an expected value, or a postcondition that does not hold on every example (guard it, as in "(out, v) => !v.nested || out.nested !== v.nested"). Fix it and search again.`,
                }
              : {}),
            ...(ignored.length > 0
              ? { ignored: `${ignored.join(" and ")} not in the expected shape; not used` }
              : {}),
            note:
              decided.decision === "reuse" && decided.caveat !== undefined
                ? "The decided module reproduces every example in UTC; read its caveat before you use it. The examples, not the order, decided."
                : decided.decision === "reuse"
                  ? "Use the decided module: call its fetch line, then call it from your code. The examples, not the order, decided."
                  : "Reuse only the candidate the decision names; the examples, not the order, decide. Fetch the code with yakcc_get_module.",
          });
        }
        // Within the shown ones only. Pulling in a caller from past them (recall 10) crowded out
        // semver's satisfies with simplify, subset and outside, which all call it (B19).
        const byTrust = entryPointsFirst(
          hits
            .map((h, i) => ({ h, i }))
            .sort((x, y) => trustRank(x.h.entry.trust) - trustRank(y.h.entry.trust) || x.i - y.i)
            .map(({ h }) => h),
          (h) => ({ id: h.entry.id, closure: h.entry.closure, rank: trustRank(h.entry.trust) }),
        );
        // The lines a fetch writes, where this server already has the text (bundleIfReady): nothing
        // is emitted for a search that ran nothing (the steward, #1667 12-27 06:45: a card said ~27
        // lines of a root whose fetch had written 4,207).
        // Before that, at most the emitter's raw text the warm-up made (the steward, 08:00).
        const written = new Map<string, number>();
        const upTo = new Map<string, number>();
        const shapes = new Map<string, string>();
        for (const h of byTrust) {
          const bundle = deps.bundleIfReady?.(h.entry);
          if (typeof bundle === "string") {
            written.set(h.entry.id, bundle.split("\n").length);
            const line = machineShapedLine(textShape(bundle, h.entry.name));
            if (line !== undefined) shapes.set(h.entry.id, line);
          } else {
            const raw = deps.emittedIfReady?.(h.entry);
            if (typeof raw === "string") upTo.set(h.entry.id, raw.split("\n").length);
          }
        }
        return text({
          candidates: byTrust.map((h, i) => ({
            pick: i + 1,
            id: h.entry.id,
            module: h.entry.text,
            closureTokens: h.entry.closureTokens,
            ...((n) => (n !== undefined ? { writesLines: n } : {}))(written.get(h.entry.id)),
            ...((n) => (n !== undefined ? { writesUpToLines: n } : {}))(upTo.get(h.entry.id)),
            ...((t) => (t !== undefined ? { textShape: t } : {}))(shapes.get(h.entry.id)),
            ...licenceShown(h.entry),
            ...trustShown(h.entry.trust),
            ...otherBuildsShown(h),
            ...equivalentsShown(h),
          })),
          ...((ask) => (ask !== undefined ? { ask, answer: PARTS_ANSWER } : {}))(
            answering ? undefined : partsAsk(a.need as string),
          ),
          note: "Reuse a candidate only if its description matches the need; otherwise write it. Pass examples to decide by running them. Fetch the code with yakcc_get_module.",
        });
      } catch (err) {
        return searchFailure("search_failed", err);
      }
    },
  };
  return tool;
}

/**
 * The loader note, only for a bundle that has one (#1667, lane:c 12-29 item B). Sessions read a
 * bundle's `require(...)` as imports and rewrote it (B16 phase9f, #2347), so a bundle that carries
 * its own loader says so; a bundle without one gets no sentence about calls it does not make.
 */
export function loaderNote(bundle: string): string {
  return /\brequire\s*\(/.test(bundle)
    ? " (the `require` calls inside the bundle are its own loader over the files it carries, not imports)"
    : "";
}

/** yakcc_get_module, over the given dependencies. */
export function makeGetModuleTool(deps: ModuleToolDeps = defaultModuleDeps): ToolModule {
  return {
    name: "yakcc_get_module",
    description:
      "Get the source of a module returned by yakcc_find_modules: its root definition, which is what you call, and the ids of the definitions it depends on. Pass full: true to copy the whole module: a `bundle` that defines it with every file it needs and imports nothing, when the registry stores its files, else every definition's source.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "A module id from yakcc_find_modules." },
        full: {
          type: "boolean",
          description: "Every definition's source, not only the root's (default false).",
        },
        into: {
          type: "string",
          description:
            "A file in the project (relative to it) to append the module's bundle to, so you need not copy it: the tool writes it, and you add the code that calls it. Implies full. The tool writes the file itself, so the user's own Write/Edit hooks (a source-write policy, a formatter) never see that write; where they must, leave `into` out and write `bundle` with your own tool.",
        },
        append: {
          type: "string",
          description:
            "With into: your code that calls the module, written after the bundle in the same call, so you need not read the file and edit it. The card's signature says how to call it.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(args, http) {
      // The server's background work (the warm-up's emits, embedding a catalog) waits while a fetch
      // runs (the steward, #1667 12-27 02:45): on one thread with them, a fetch answered in 82 s.
      fetchesRunning++;
      try {
        return await getModule(args, http);
      } finally {
        fetchesRunning--;
      }
    },
  };
  async function getModule(args: Parameters<ToolModule["handler"]>[0], http: HttpClient) {
    const a = (args ?? {}) as { id?: unknown; full?: unknown; into?: unknown; append?: unknown };
    if (typeof a.id !== "string" || a.id.length === 0)
      return error("invalid_input", "id must be a non-empty string");
    if (a.full !== undefined && typeof a.full !== "boolean")
      return error("invalid_input", "full must be a boolean");
    if (a.into !== undefined && (typeof a.into !== "string" || a.into.length === 0))
      return error("invalid_input", "into must be a file path in the project");
    if (a.append !== undefined && (typeof a.append !== "string" || a.into === undefined))
      return error("invalid_input", "append must be a string, given with into");
    let index: ModuleIndex;
    try {
      index = await (deps.loadCatalog ?? deps.loadIndex)(http);
    } catch (err) {
      return searchFailure("index_unavailable", err);
    }
    const parts = moduleSource(index, a.id);
    if (parts === null) return error("not_found", `no module ${a.id} in the index`);
    // The root by default (#1569): it is what glue calls, and a whole closure (20k tokens for a
    // semver range function) is input the model pays for on every later turn. B14's routed arm
    // reused modules from the root definition alone.
    if (a.full === true || a.into !== undefined) {
      // The bundle first (#1822): the stored files make it self-contained and runnable, where
      // the closure's definitions miss the module-level values they read.
      const entry = index.entries.find((e) => e.id === a.id);
      // A JavaScript file gets the bundle without type annotations, so it runs as written.
      const lang = typeof a.into === "string" && /\.[cm]?jsx?$/.test(a.into) ? "js" : "ts";
      let refused: string | undefined;
      let notReady: FetchNotReady | undefined;
      const bundle = entry
        ? await deps.loadBundle?.(entry, http, lang).catch((e: unknown) => {
            if (e instanceof Error && e.name === "FetchRefused") refused = e.message;
            if (e instanceof FetchNotReady) notReady = e;
            return null;
          })
        : null;
      // Not a refusal (the steward, #1667 12-26 18:45): the module exists and is right for the
      // call, and is being prepared. An agent that reads an error writes its own.
      if (notReady !== undefined) {
        if (entry !== undefined) deps.recordNotReady?.(entry);
        if (notReady.told < 2)
          return text({
            id: a.id,
            ready: false,
            retryAfterSeconds: notReady.seconds,
            note: `${a.id} is the module for this call and is being prepared for your file: fetch it again in about ${notReady.seconds} s, with the same arguments. Nothing was written yet. (Its text is made readable before it is written; the emitter's own form does not lift back to the stored graphs, so it is not written in its place.)`,
          });
        // The second answer in a row is the limit (the steward, #1667 12-27 00:45): an agent told
        // to wait again is told the truth, how long it has run and is left, and that writing it
        // by hand is reasonable when that is more than a minute.
        const left = notReady.leftSeconds;
        const long = left === undefined || left > 60;
        return text({
          id: a.id,
          ready: false,
          retryAfterSeconds: notReady.seconds,
          ranSeconds: notReady.ranSeconds,
          leftSeconds: left ?? null,
          note: `${a.id} is still being prepared: it has run ${notReady.ranSeconds} s, ${left === undefined ? "past its estimate, so how long is left is not known" : `and about ${left} s is left`}. Nothing was written yet. ${long ? "That is more than a minute: writing it by hand is reasonable, and the module stays right for the call if you fetch it later." : `Fetch it again in about ${notReady.seconds} s, with the same arguments.`}`,
        });
      }
      if (refused !== undefined)
        return error(
          "refused",
          `${a.id}: ${refused}. \`yakcc emit\` refuses this root as well, so nothing was written.`,
        );
      // The package's notice (#2960 row 6): the copied code's header names the package, its
      // licence and each copyright line recorded at its shave, or says none was recorded.
      // Every package whose code the bundle carries (the steward's decision 3 on #2960 row 6): the
      // entry's, and those of the closure's other atoms, sorted by name.
      let notices: ModuleNotice[] = [];
      if (bundle && entry) {
        try {
          const own: ModuleNotice = {
            pkg: entry.pkg,
            licence: entry.licence ?? null,
            notice: (await deps.loadNotice?.(entry.pkg)) ?? null,
          };
          const more = ((await deps.loadPackages?.(entry)) ?? []).filter((n) => n.pkg !== own.pkg);
          notices = [own, ...more].sort((x, y) => (x.pkg < y.pkg ? -1 : x.pkg > y.pkg ? 1 : 0));
        } catch (err) {
          return error(
            "notice_unreadable",
            `${a.id}: the registry's record of ${entry.pkg}'s licence and copyright notice, or of the packages its module carries, could not be read (${String(err).slice(0, 200)}), so nothing was written: a copy must carry them`,
          );
        }
      }
      const several = notices.length > 1;
      const header = noticeHeader(notices);
      // Which text was written, and why it is not the strict readable one where it is not (the
      // steward, #1667 12-26 17:45): never silent.
      const w = bundle && entry ? deps.bundleWritten?.(entry) : undefined;
      const said = w === undefined ? {} : { written: w.written };
      const why = w?.note === undefined ? "" : `Written ${w.written}: ${w.note}. `;
      if (typeof a.into === "string") {
        if (!bundle || !entry)
          return error(
            "no_bundle",
            `the registry stores no files for ${a.id}, so it cannot be written; use full: true`,
          );
        // Written by the tool, so the model does not pay to copy thousands of lines (#1822).
        // Compared as real paths: the working directory comes back resolved (on macOS
        // /private/var/... for the /var/... a client names), and the file may not exist yet.
        const root = realPathOf((deps.projectRoot ?? (() => process.cwd()))());
        const target = realPathOf(resolvePath(root, a.into));
        if (target !== root && !target.startsWith(`${root}${pathSep}`))
          return error("invalid_input", "into must be inside the project");
        // The project's THIRD-PARTY-NOTICES.md, with the package's entry (#2960 row 6): worked out
        // before anything is written, so markers it cannot add to leave the project unchanged.
        const noticesPath = joinPath(root, NOTICES_FILE);
        let noticesNext: Buffer | null;
        try {
          const prior = await readFile(noticesPath).catch((e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT") return null;
            throw e;
          });
          noticesNext = withNoticeEntries(prior, notices);
        } catch (err) {
          if (err instanceof NoticesFileError) return error("notices_file", err.message);
          throw err;
        }
        const { appendFile, mkdir } = await import("node:fs/promises");
        await mkdir(dirnamePath(target), { recursive: true });
        // Once per file (#1822): a client that timed out and called again must not get a
        // second copy, which would declare the same const twice.
        const present = await readFile(target, "utf8").catch(() => "");
        // A machine-shaped text says so in the file's header, in one line (criterion 6b, the
        // steward, #1667 14:26 UTC 12-31); a readable one carries nothing.
        const shaped = machineShapedLine(textShape(bundle, entry.name));
        if (!present.includes(bundle))
          await appendFile(
            target,
            `${header}${shaped !== undefined ? `// ${shaped}\n` : ""}${bundle}\n`,
          );
        if (noticesNext !== null) await writeFile(noticesPath, noticesNext);
        const noticesSaid = {
          notices: several
            ? `${NOTICES_FILE} holds the licence and copyright notice of each of ${notices.map((n) => n.pkg).join(", ")}, whose code the module carries, as recorded at its shave; keep it with the project`
            : `${NOTICES_FILE} holds ${notices.map((n) => n.pkg).join(", ")}'s licence and copyright notice as recorded at its shave; keep it with the project`,
        };
        // The calling code in the same call (#1854 H4): Claude Code's Edit needs a Read of the
        // file first, so adding a few lines after the tool wrote the bundle cost a read of the
        // whole bundle and an edit turn. Written once, as the bundle is.
        const glue = typeof a.append === "string" ? a.append.replace(/\n*$/, "\n") : null;
        if (glue !== null && !present.includes(glue)) await appendFile(target, glue);
        deps.recordFetch?.(
          fetchEntry(bundle, entry.name, {
            file: relativePath(root, target),
            ...rootFields(a.id, root),
            ...(w !== undefined ? { written: w.written } : {}),
          }),
          root,
        );
        const signature = (parts[0]?.source ?? "").split("\n")[0]?.replace(/\s*\{\s*$/, "");
        if (glue !== null)
          return text({
            id: a.id,
            wrote: a.into,
            lines: bundle.split("\n").length + glue.split("\n").length - 1,
            defines: entry.name,
            ...said,
            ...licenceShown(entry),
            ...noticesSaid,
            note: `${why}${a.into} now ends with the bundle, which defines \`${entry.name}\`, then your code. The file is complete and runs as it is${loaderNote(bundle)}: do not copy the bundle again or rewrite it.`,
          });
        return text({
          id: a.id,
          wrote: a.into,
          lines: bundle.split("\n").length,
          defines: entry.name,
          ...said,
          ...licenceShown(entry),
          ...noticesSaid,
          definitions: parts.slice(0, 1),
          note: `${why}${a.into} now ends with the bundle, which defines \`${entry.name}\`: ${signature} (its whole source is in definitions). Add the code that calls ${entry.name} with the Edit tool, which needs a Read of the file first; passing that code as \`append\` with into writes it in the same call instead. Not Write: it replaces the file and loses the bundle. Not a shell append (cat >>, echo >>): it may need an approval the session does not get. Do not copy the bundle again.`,
        });
      }
      const projectRoot = (deps.projectRoot ?? (() => process.cwd()))();
      if (bundle && entry)
        deps.recordFetch?.(
          fetchEntry(bundle, entry.name, {
            ...rootFields(a.id, projectRoot),
            ...(w !== undefined ? { written: w.written } : {}),
          }),
          projectRoot,
        );
      if (bundle)
        return text({
          id: a.id,
          definitions: parts.slice(0, 1),
          // Its header first (#2960 row 6): the package, its licence and its copyright lines.
          bundle: `${header}${bundle}`,
          ...said,
          ...licenceShown(entry),
          ...(notices.length > 0 ? { notice: notices.map(noticeEntry).join("") } : {}),
          note: `${why}Paste \`bundle\` into your file as it is, its header comments included: it defines \`${entry?.name}\` with every file it needs, the module-level values included, and imports nothing. Call ${entry?.name} from your code.${notices.length > 0 ? ` Add \`notice\` to ${NOTICES_FILE} at the project root, between the lines ${NOTICES_BEGIN} and ${NOTICES_END} (written with them if the file has none), unless an entry with its heading is already there: ${several ? `the module carries code of ${notices.length} packages, and each one's licence requires its notice in copies` : "the package's licence requires its notice in copies"}.` : ""}`,
        });
      return text({ id: a.id, definitions: parts });
    }
    const [root, ...rest] = parts;
    const named = index.entries.find((e) => e.id === a.id);
    if (root && named) {
      const projectRoot = (deps.projectRoot ?? (() => process.cwd()))();
      deps.recordFetch?.(
        fetchEntry(root.source, named.name, rootFields(a.id, projectRoot)),
        projectRoot,
      );
    }
    return text({
      id: a.id,
      definitions: root ? [root] : [],
      dependsOn: rest.map((p) => p.id),
      ...(rest.length > 0
        ? { note: "Only the root's source; pass full: true for the definitions it depends on." }
        : {}),
    });
  }
}

export const findModulesTool = makeFindModulesTool();
export const getModuleTool = makeGetModuleTool();
