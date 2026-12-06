// SPDX-License-Identifier: Apache-2.0
// @decision DEC-MUTATE-RUN-001
// title: runMutationTesting uses in-process vm execution for test isolation
// status: decided
// rationale:
//   Corpus test source is TypeScript with vitest/fast-check imports. Running
//   tests inside a node:vm context (with import-stripped source and shim
//   globals) avoids spawning child processes while keeping mutant execution
//   isolated from the main module scope. fast-check assertions that fail cause
//   vm.runInNewContext to throw, which we interpret as "mutant killed".
//   When the corpus test source does not reference the impl function name, all
//   mutants are treated as equivalent (the test can't reach any mutation site),
//   and the gate is skipped (kill rate = 1.0 by convention, skipped: true).
//
// @decision DEC-MUTATE-CONTEXT-001 (#1652)
// title: a test reaches an atom only through code; a mutant runs with the module functions it calls
// status: decided
// rationale:
//   (1) The coverage check looked for `name(` anywhere in the test file, so a generated stub whose
//   comment or title quotes the signature ("function digitSum3(n) -> number") counted as calling
//   the atom. Its properties are `return true`, nothing could be killed, and the atom was refused
//   at 0%. The check now reads only code: comments and string literals are skipped (a template's
//   `${...}` is code). A stub then skips the gate, as DEC-MUTATE-RUN-001 meant.
//   (2) The shave decomposes a function apart from a sibling it calls (`total + lastDigit(n)`), and
//   a raised Python function calls its lowering's helpers. Alone, such an atom throws on the call,
//   so a test that does call it fails for every mutant and the kill rate is meaningless. The caller
//   passes the module's other functions as `context` (types stripped); each mutant is evaluated
//   after them, and they are never mutated, so the kill rate measures the atom's own code. A
//   context that does not evaluate with the original atom is dropped: the gate then runs as before.

import { createHash } from "node:crypto";
import vm from "node:vm";

import * as fc from "fast-check";

import { generateMutants } from "./operators.js";
import type {
  Mutant,
  MutationInput,
  MutationOptions,
  MutationResult,
  SurvivorInfo,
} from "./types.js";

// ---------------------------------------------------------------------------
// In-memory result cache (canonicalAstHash → MutationResult).
// Avoids re-running mutation testing for atoms with identical AST across
// multiple shave invocations in the same process.
// ---------------------------------------------------------------------------

const _resultCache = new Map<string, MutationResult>();

/** Clear the in-process result cache (for tests). */
export function clearMutationCache(): void {
  _resultCache.clear();
}

// ---------------------------------------------------------------------------
// Source utilities
// ---------------------------------------------------------------------------

/**
 * Extract the primary exported function name from a TypeScript source string.
 * Handles `export function name`, `export default function name`, `export const name =`.
 */
export function extractFuncName(source: string): string | undefined {
  const patterns = [
    /\bexport\s+(?:default\s+)?function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/,
    /\bexport\s+(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=/,
  ];
  for (const re of patterns) {
    const m = source.match(re);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

/**
 * Check whether the corpus test source contains at least one call to the
 * impl function (indicating the tests can reach the impl). Only code counts: a call written in a
 * comment or a string literal reaches nothing (DEC-MUTATE-CONTEXT-001).
 */
export function hasImplReference(testSource: string, funcName: string): boolean {
  const escaped = funcName.replace(/\$/g, "\\$");
  const callRe = new RegExp(`(?<![\\w$])${escaped}\\s*\\(`, "");
  return callRe.test(codeOnly(testSource));
}

/**
 * The source with its comments and string literals blanked: each character in one becomes a
 * space, except newlines. A template literal's `${...}` substitutions are kept, since they are
 * code. Regular-expression literals are not recognised; one that holds a quote or `//` can blank
 * code after it.
 */
export function codeOnly(source: string): string {
  let out = "";
  let i = 0;
  // Each open template literal, with the brace depth of its current substitution.
  const templates: number[] = [];
  const blank = (c: string): string => (c === "\n" ? c : " ");
  const skipString = (quote: string): void => {
    out += " ";
    i++;
    while (i < source.length && source[i] !== quote && source[i] !== "\n") {
      if (source[i] === "\\") {
        out += blank(source[i] as string);
        i++;
      }
      if (i < source.length) out += blank(source[i] as string);
      i++;
    }
    if (i < source.length) {
      out += blank(source[i] as string);
      i++;
    }
  };
  // The literal part of a template, from after a backtick or a substitution's `}`.
  const skipTemplate = (): void => {
    while (i < source.length) {
      const c = source[i] as string;
      if (c === "\\") {
        out += " ";
        i++;
        if (i < source.length) out += blank(source[i] as string);
        i++;
      } else if (c === "`") {
        out += " ";
        i++;
        return;
      } else if (c === "$" && source[i + 1] === "{") {
        out += "${";
        i += 2;
        templates.push(0);
        return;
      } else {
        out += blank(c);
        i++;
      }
    }
  };
  while (i < source.length) {
    const c = source[i] as string;
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i++;
      }
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end < 0 ? source.length : end + 2;
      for (; i < stop; i++) out += blank(source[i] as string);
    } else if (c === '"' || c === "'") {
      skipString(c);
    } else if (c === "`") {
      out += " ";
      i++;
      skipTemplate();
    } else if (templates.length > 0 && c === "{") {
      templates[templates.length - 1] = (templates[templates.length - 1] as number) + 1;
      out += c;
      i++;
    } else if (templates.length > 0 && c === "}") {
      const depth = templates[templates.length - 1] as number;
      out += c;
      i++;
      if (depth === 0) {
        templates.pop();
        skipTemplate();
      } else templates[templates.length - 1] = depth - 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Strip TypeScript type annotations from a strict-subset atom implementation.
 * Handles: parameter types, return types, type casts, generics, readonly, export.
 *
 * This is intentionally limited to the TypeScript strict-subset IR (pure functions
 * with simple types) and will not correctly strip all valid TypeScript.
 */
export function stripTypes(source: string): string {
  return (
    source
      // Remove generic type parameters <T> or <T extends U> from function signatures
      .replace(/<[A-Za-z_$][A-Za-z0-9_$, extends|&\[\]()]*>/g, "")
      // Remove return type annotation: ): SomeType { → ) {
      .replace(/\)\s*:\s*[\w$[\]<>|&. ]+(?=\s*\{)/g, ")")
      // Remove optional parameter type annotation: param?: Type → param?
      .replace(/(\w+)\?:\s*[\w$[\]<>|&. ]+(?=[,)])/g, "$1?")
      // Remove parameter type annotation: param: Type → param
      .replace(/(\w+):\s*[\w$[\]<>|&. ]+(?=[,)])/g, "$1")
      // Remove "as Type" casts — match "as " followed by a type expression
      .replace(/\s+as\s+[\w$[\]<>|&. ]+/g, "")
      // Remove readonly modifier
      .replace(/\breadonly\s+/g, "")
      // Remove export keyword (functions defined at module scope need it removed)
      .replace(/\bexport\s+(?=(?:default\s+)?function|const|let|var)/g, "")
      // Remove type/interface declarations (whole lines)
      .replace(/^(?:type|interface)\s+[^\n{]*(?:\{[^}]*\})?[^\n]*/gm, "")
  );
}

/**
 * Create a callable JavaScript function from stripped source code.
 * Uses Function() constructor so the function runs in the main context.
 * Returns undefined if the source cannot be parsed/evaluated.
 */
export function createMutantFn(
  strippedSource: string,
  funcName: string,
  context = "",
): ((...args: unknown[]) => unknown) | undefined {
  try {
    // Wrap in an IIFE that returns the named function after defining it.
    // This pattern avoids hoisting issues with the Function constructor.
    // The context (DEC-MUTATE-CONTEXT-001) precedes the atom, so the atom's own definition wins.
    const wrapper = new Function(`
      "use strict";
      ${context}
      ${strippedSource}
      return typeof ${funcName} !== 'undefined' ? ${funcName} : undefined;
    `);
    const fn = (wrapper as () => unknown)();
    if (typeof fn === "function") return fn as (...args: unknown[]) => unknown;
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Strip import/require statements from corpus test source so it can run
 * in a vm context where those identifiers are provided as context globals.
 */
export function prepareTestScript(source: string): string {
  return (
    source
      // Remove ES module imports (single or multiline)
      .replace(/^import\s[^;]*;?\s*$/gm, "")
      // Remove multi-line import blocks
      .replace(/^import\s*\{[^}]*\}\s*from\s*["'][^"']*["'];?\s*$/gm, "")
  );
}

/**
 * Execute the (stripped) corpus test script against a single mutated function.
 *
 * Returns true if the mutant was KILLED (at least one assertion failed),
 * false if the mutant SURVIVED (all tests passed or no testable assertions found).
 *
 * A thrown error from the vm (typically from fc.assert failing) is interpreted
 * as a kill. A timeout error is interpreted as "survived" (can't determine).
 */
export function executeMutantTest(
  preparedTestScript: string,
  funcName: string,
  mutantFn: (...args: unknown[]) => unknown,
  timeoutMs: number,
): boolean {
  const contextObj: Record<string, unknown> = {
    fc,
    // Vitest shims: execute the callback immediately
    describe: (_label: string, fn: () => void) => fn(),
    it: (_label: string, fn: () => void) => fn(),
    test: (_label: string, fn: () => void) => fn(),
    // Provide expect as a no-op (fast-check handles assertions)
    expect: () => ({ toBe: () => undefined, toEqual: () => undefined }),
  };
  // Inject the mutated function under its original name so test calls resolve.
  contextObj[funcName] = mutantFn;

  const context = vm.createContext(contextObj);
  try {
    vm.runInNewContext(preparedTestScript, context, { timeout: timeoutMs });
    return false; // all tests passed → mutant survived
  } catch (err) {
    // vm.runInNewContext timeout throws from the outer Node.js context (instanceof Error = true).
    // A throw from *inside* the vm uses the vm's own Error constructor (instanceof = false),
    // so we extract the message safely without relying on instanceof.
    // Use String(err) for non-Error throws (e.g. vm-created errors where instanceof fails)
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("timed out")) {
      return false; // timeout → treat as survived (inconclusive)
    }
    return true; // fc.assert threw → mutant killed
  }
}

// ---------------------------------------------------------------------------
// Mutant selection
// ---------------------------------------------------------------------------

/**
 * Select up to `max` mutants from `all`, using a deterministic order.
 * When a seed is provided the order is permuted reproducibly.
 */
export function selectMutants(
  all: readonly Mutant[],
  max: number,
  seed?: number,
): readonly Mutant[] {
  if (all.length <= max) return all;
  if (seed === undefined) return all.slice(0, max);
  // Fisher-Yates partial shuffle deterministically seeded
  const arr = [...all];
  let s = seed;
  for (let i = 0; i < max; i++) {
    s = (s * 1664525 + 1013904223) >>> 0; // LCG
    const j = i + (s % (arr.length - i));
    const tmp = arr[i] as Mutant;
    arr[i] = arr[j] as Mutant;
    arr[j] = tmp;
  }
  return arr.slice(0, max);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Run the mutation-testing gate for a single atom.
 *
 * Steps:
 * 1. Check the in-process cache by canonicalAstHash.
 * 2. Extract the impl function name; if not found, skip (no named export).
 * 3. Check if the corpus test references the function (coverage check).
 *    If not, all mutants are equivalent — return skipped:true, killRate:1.0.
 * 4. Generate and (optionally) select a subset of mutants.
 * 5. For each mutant: strip types, build a callable function, run the test.
 * 6. Compute kill rate over non-equivalent mutants.
 */
export async function runMutationTesting(
  input: MutationInput,
  opts?: MutationOptions,
): Promise<MutationResult> {
  const start = Date.now();

  // Cache hit: the result depends on the context too (DEC-MUTATE-CONTEXT-001).
  // The context is keyed by its digest, not its text: a module's functions as JavaScript held once
  // per cached atom grew a whole-repository shave past its heap (the 2026-12-05 bootstrap, #1652).
  const cacheKey =
    input.context === undefined || input.context === ""
      ? input.canonicalAstHash
      : `${input.canonicalAstHash}\u0000${createHash("sha256").update(input.context).digest("hex")}`;
  const cached = _resultCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const maxMutants = opts?.maxMutants ?? 20;
  const timeoutMs = opts?.timeoutMs ?? 5000;

  // Step 2: function name
  const funcName = extractFuncName(input.implSource);
  if (funcName === undefined) {
    const r = makeSkippedResult(0, start);
    _resultCache.set(cacheKey, r);
    return r;
  }

  // Step 3: coverage check
  if (!hasImplReference(input.corpusTestSource, funcName)) {
    const allMutants = generateMutants(input.implSource);
    const r = makeSkippedResult(allMutants.length, start);
    _resultCache.set(cacheKey, r);
    return r;
  }

  // Step 4: generate mutants
  const allMutants = generateMutants(input.implSource);
  const selected = selectMutants(allMutants, maxMutants, opts?.seed);

  // Step 5: strip original impl for the test runner (unused directly here,
  // but validates that stripping works before testing mutants)
  const preparedTest = prepareTestScript(input.corpusTestSource);

  // The module functions the atom may call, kept only if they evaluate with the original atom
  // (DEC-MUTATE-CONTEXT-001).
  const context =
    input.context !== undefined &&
    input.context !== "" &&
    createMutantFn(stripTypes(input.implSource), funcName, input.context) !== undefined
      ? input.context
      : "";

  const survivors: SurvivorInfo[] = [];
  let killed = 0;

  for (const mutant of selected) {
    const stripped = stripTypes(mutant.mutatedSource);
    const mutantFn = createMutantFn(stripped, funcName, context);
    if (mutantFn === undefined) {
      // Can't evaluate the mutant → treat as equivalent (not a meaningful test)
      survivors.push({ mutant, reason: "equivalent" });
      continue;
    }
    const wasKilled = executeMutantTest(preparedTest, funcName, mutantFn, timeoutMs);
    if (wasKilled) {
      killed++;
    } else {
      survivors.push({ mutant, reason: "tests_passed" });
    }
  }

  const nonEquivalent = selected.filter((m) => {
    return !survivors.some((s) => s.mutant.id === m.id && s.reason === "equivalent");
  }).length;

  const killRate = nonEquivalent > 0 ? killed / nonEquivalent : 1.0;

  const result: MutationResult = {
    killRate,
    survivors,
    killed,
    total: selected.length,
    nonEquivalent,
    elapsed: Date.now() - start,
    skipped: false,
  };

  _resultCache.set(cacheKey, result);
  return result;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function makeSkippedResult(total: number, start: number): MutationResult {
  return {
    killRate: 1.0,
    survivors: [],
    killed: 0,
    total,
    nonEquivalent: 0,
    elapsed: Date.now() - start,
    skipped: true,
  };
}
