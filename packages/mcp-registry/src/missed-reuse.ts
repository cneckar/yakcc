/**
 * The missed-reuse scan (#2793 P3): what a session wrote by hand that a stored atom already does.
 *
 * @decision DEC-MCP-MISSED-REUSE-001
 * @title A written function over the 15-line rule that an atom reproduces is a missed reuse
 * @status decided (lane:reuse, #2793 P3; the steward's bar of 12-29 19:26 on #1667)
 * @rationale
 *   The funnel counts what was fetched, not what was written by hand although an atom existed, so
 *   adherence had no denominator. After a session, every function it wrote whose closure in the
 *   file is over the hook's 15-line rule (ROUTE_LINES, counted by `codeLines`) is checked against
 *   the registry with yakcc_check_duplicates itself: candidates by behaviour, each verified on the
 *   probes that fit its declared types and on the stored definition's own examples. A neighbour
 *   whose verdict is `equivalent` is a missed reuse, unless the session fetched that very atom (then
 *   what it wrote around it is reuse, not a rewrite). A function carried by a module the session
 *   fetched (its fetch text defines it) is reuse and is not checked; a root that hands back its
 *   first argument on every input it ran (a no-op) reproduces nothing worth naming. `near` is listed beside it and not counted:
 *   it differs on an input tried, which a none task's near variant is made to do.
 *
 *   The pinned pack's atoms carry no stored examples, so `pinBehaviorIndex` gives each one its own:
 *   inputs drawn by the kind of each declared parameter (`typedArgs`, a fixed list, the same for
 *   every atom), with the atom's own outputs on them. Atoms whose parameters it cannot read get
 *   probes only. No model is called.
 */

import { codeLines } from "@yakcc/contracts";
import { ts } from "ts-morph";
import {
  type BehaviorEntry,
  type BehaviorIndex,
  type StoredFile,
  call,
  kindsOf,
  loadStored,
  outputKey,
  probeArgs,
  stripTypes,
} from "./behavior.js";
import { makeCheckDuplicatesTool } from "./tools/check-duplicates.js";

/** The hook's rule (hooks-base ROUTE_LINES): code this long is worth looking up first. */
export const SCAN_LINES = 15;

/** How many own examples each atom gets. */
export const OWN_EXAMPLES = 16;

type Tagged = unknown;

/** A byte list a person might hash or encode: a run of every value, and a fixed mixed one. */
const run = (n: number, from = 0): number[] =>
  Array.from({ length: n }, (_, i) => (from + i) & 255);
const mixed = (n: number): number[] => Array.from({ length: n }, (_, i) => (i * 167 + 13) % 256);

/** Values by kind, varied enough that two different functions rarely agree on all of them. */
const POOLS: Record<string, readonly Tagged[]> = {
  string: [
    "abc",
    "",
    "Hello World",
    "Grüße aus München",
    "  padded text  ",
    "a-b_c d.e/f",
    "2024-02-29",
    "jane.doe+news@Example.com",
    "line one\nline two\n",
    "0-10/3",
    "The quick brown fox jumps over the lazy dog",
    "a+b/c=",
    "x".repeat(70),
    "123",
    "MiXeD CaSe",
    "tab\there",
  ],
  number: [0, 1, -1, 2.5, 3, 13, 59, 255, 1000, 2024, -7.5, 1e6, 0.1, 7, 64, 29],
  boolean: [true, false],
  bytes: [
    { $bytes: [97, 98, 99] },
    { $bytes: [] },
    { $bytes: [0] },
    { $bytes: run(55) },
    { $bytes: run(56, 7) },
    { $bytes: run(64, 200) },
    { $bytes: mixed(100) },
    { $bytes: [255, 0, 128, 1] },
    { $bytes: mixed(3) },
    { $bytes: run(119, 31) },
    { $bytes: mixed(17) },
    { $bytes: [104, 101, 108, 108, 111] },
  ],
  "number[]": [[1, 2, 3], [], [5, -2, 9, 0], [2.5], [10, 20, 30, 40, 50], [3, 3, 1]],
  "string[]": [["b", "a", "c"], [], ["x"], ["Hello", "World"], ["a", "a", "b"]],
};

/** The pool for one declared parameter type, or null when this cannot read the type. */
function poolFor(type: string): readonly Tagged[] | null {
  const t = type.trim();
  const kinds = kindsOf(t);
  if (!kinds) return null;
  if (kinds.has("bytes")) return POOLS.bytes ?? null;
  if (kinds.size !== 1) return null;
  const k = [...kinds][0];
  if (k === "array") {
    const elem =
      /^(?:readonly\s+)?(.+)\[\]$/.exec(t)?.[1] ?? /^(?:Readonly)?Array<(.+)>$/.exec(t)?.[1];
    if (elem === "number") return POOLS["number[]"] ?? null;
    if (elem === "string") return POOLS["string[]"] ?? null;
    return null;
  }
  return k === "string" || k === "number" || k === "boolean" ? (POOLS[k] ?? null) : null;
}

/**
 * Argument lists drawn by the kinds of the declared parameter types, `n` of them, in a fixed order;
 * empty when a parameter's type is one this does not draw for.
 */
export function typedArgs(paramTypes: readonly string[], n = OWN_EXAMPLES): Tagged[][] {
  const pools = paramTypes.map(poolFor);
  if (paramTypes.length === 0 || pools.some((p) => p === null)) return [];
  const out: Tagged[][] = [];
  const seen = new Set<string>();
  for (let i = 0; out.length < n && i < n * 4; i++) {
    const args = pools.map((p, j) => {
      const pool = p as readonly Tagged[];
      return pool[(i * (j * 2 + 1) + j * 3) % pool.length];
    });
    const key = JSON.stringify(args);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(args);
  }
  return out;
}

/** The parameter types in a catalog line `name(a: T, b: U) → R`, split at top-level commas. */
export function signatureTypes(text: string, name: string): string[] | null {
  const line = text.split("\n")[0] ?? "";
  const at = line.indexOf(`${name}(`);
  if (at < 0) return null;
  let depth = 0;
  let i = at + name.length;
  let inner = "";
  for (; i < line.length; i++) {
    const ch = line[i] as string;
    if ("(<[{".includes(ch)) depth++;
    else if (")>]}".includes(ch)) depth--;
    if (depth === 0) break;
    if (i > at + name.length) inner += ch;
  }
  if (depth !== 0) return null;
  if (inner.trim() === "") return [];
  const parts: string[] = [];
  let d = 0;
  let cur = "";
  for (const ch of inner) {
    if ("(<[{".includes(ch)) d++;
    else if (")>]}".includes(ch)) d--;
    if (ch === "," && d === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => {
    const c = p.indexOf(":");
    return c < 0 ? "" : p.slice(c + 1).trim();
  });
}

/** A module index as lookup reads it: entries with their catalog line, and each root's source. */
export interface ModuleIndexLike {
  readonly entries: readonly {
    readonly id: string;
    readonly pkg: string;
    readonly sourceFile: string;
    readonly name: string;
    readonly text: string;
    /** The root first, then the definitions it calls. */
    readonly closure: readonly string[];
  }[];
  readonly sources: Readonly<Record<string, string>>;
}

/**
 * A behaviour index of the module index's roots, for yakcc_check_duplicates: each root's own
 * source as its stored file, its outputs on the probes, and its own examples (`typedArgs` of the
 * types in its catalog line) with its outputs on them. Roots that do not load are left out, listed.
 */
export function pinBehaviorIndex(
  m: ModuleIndexLike,
  /**
   * Each root's self-contained text by entry id: the readable module a fetch writes (the pin's
   * seeded texts). Where it is absent, the closure's sources joined, which load only when they
   * reach no module-level binding.
   */
  texts: Readonly<Record<string, string>> = {},
): {
  index: BehaviorIndex;
  skipped: { id: string; reason: string }[];
} {
  const files: Record<string, StoredFile> = {};
  const entries: BehaviorEntry[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const e of m.entries) {
    // The root's definition and the rest of its closure, as lookup runs it (moduleSource).
    const parts = e.closure.map((id) => m.sources[id]);
    const raw = texts[e.id] ?? (parts.every((p) => p !== undefined) ? parts.join("\n") : undefined);
    const source = raw?.replace(/^(\s*)export\s+(default\s+)?/gm, "$1");
    if (source === undefined || !/^[A-Za-z_$][\w$]*$/.test(e.name)) {
      skipped.push({ id: e.id, reason: "no source" });
      continue;
    }
    // Each root's own closure as one stored file: the module index's source is self-contained.
    const sourceFile = e.id;
    // A TypeScript source's types are stripped, as loadFunction strips a caller's.
    const typed = /:\s*\w|<\w|\binterface\b|\btype\s+\w+\s*=/.test(source);
    let js: string;
    try {
      js = typed ? stripTypes(source) : source;
    } catch {
      skipped.push({ id: e.id, reason: "types not strippable" });
      continue;
    }
    files[sourceFile] = { js: `${js}\n;module.__picked = { ${e.name} };`, deps: {} };
    const index: BehaviorIndex = { version: 1, entries: [], files };
    const f = loadStored(index, sourceFile, e.name);
    if (!f) {
      delete files[sourceFile];
      skipped.push({ id: e.id, reason: "does not load" });
      continue;
    }
    const types = signatureTypes(e.text, e.name) ?? [];
    const own =
      types.length === f.arity
        ? typedArgs(types).map((args) => ({ args, run: call(f, args) }))
        : [];
    entries.push({
      id: e.id,
      pkg: e.pkg,
      name: e.name,
      sourceFile,
      arity: f.arity,
      text: e.text,
      probes: probeArgs(f.arity).map((args) => call(f, args)),
      examples: own.filter((x) => x.run.ok),
    });
  }
  return { index: { version: 1, entries, files }, skipped };
}

/** A function a session wrote, as the scan sees it. */
export interface WrittenFunction {
  readonly name: string;
  /** Its declared parameter types ("" where none is written). */
  readonly paramTypes: readonly string[];
  /** Lines of code in it and the file's functions it calls, transitively (codeLines). */
  readonly lines: number;
}

/** The top-level functions in a file and their closures' size in lines of code. */
export function writtenFunctions(code: string): WrittenFunction[] {
  const file = ts.createSourceFile("written.ts", code, ts.ScriptTarget.Latest, true);
  const fns = new Map<string, { node: ts.Node; params: readonly ts.ParameterDeclaration[] }>();
  for (const st of file.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && st.body)
      fns.set(st.name.text, { node: st, params: st.parameters });
    else if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        const init = d.initializer;
        if (
          ts.isIdentifier(d.name) &&
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        )
          fns.set(d.name.text, { node: st, params: init.parameters });
      }
  }
  const calls = new Map<string, Set<string>>();
  for (const [name, { node }] of fns) {
    const used = new Set<string>();
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && n.text !== name && fns.has(n.text)) used.add(n.text);
      ts.forEachChild(n, visit);
    };
    visit(node);
    calls.set(name, used);
  }
  const own = new Map([...fns].map(([n, { node }]) => [n, codeLines(node.getText(file))]));
  return [...fns].map(([name, { params }]) => {
    const seen = new Set([name]);
    const todo = [name];
    while (todo.length > 0) {
      for (const c of calls.get(todo.pop() as string) ?? [])
        if (!seen.has(c)) {
          seen.add(c);
          todo.push(c);
        }
    }
    return {
      name,
      paramTypes: params.map((p) => (p.type ? p.type.getText(file) : "")),
      lines: [...seen].reduce((s, n) => s + (own.get(n) ?? 0), 0),
    };
  });
}

/**
 * Whether a stored definition hands back its first argument on everything it was run on: such a
 * root (a no-op jitter, say) agrees with any written function that leaves its input as it is on
 * the inputs tried, which says nothing about the written one. It is not counted as reproducing it.
 */
export function returnsItsArgument(e: BehaviorEntry): boolean {
  if (e.arity < 1) return false;
  const runs = [
    ...probeArgs(e.arity).map((args, i) => ({ args, run: e.probes[i] })),
    ...e.examples.map((x) => ({ args: x.args, run: x.run })),
  ].filter((x) => x.run?.ok === true);
  return (
    runs.length >= 3 && runs.every((x) => x.run?.ok === true && x.run.key === outputKey(x.args[0]))
  );
}

/** One written function's result. */
export interface ScannedFunction {
  readonly name: string;
  readonly lines: number;
  /** The atom it reproduces (an `equivalent` neighbour), when there is one. */
  readonly reproduces?: string;
  /** Whether the session fetched that atom: then it is reuse, not a missed one. */
  readonly fetched?: boolean;
  /** Part of a module the session fetched (its text carries this function): reuse, not checked. */
  readonly fromFetch?: boolean;
  /** `near` neighbours, listed and not counted. */
  readonly near?: readonly string[];
  /** Why the check did not run (the code does not load, say). */
  readonly unchecked?: string;
}

/** A session's missed reuses: written functions an atom reproduces that it did not fetch. */
export interface SessionScan {
  readonly functions: readonly ScannedFunction[];
  readonly missed: readonly { readonly name: string; readonly atom: string }[];
}

/** Scan what a session wrote against a behaviour index, with yakcc_check_duplicates. */
export async function scanWritten(
  code: string,
  index: BehaviorIndex,
  fetched: readonly string[] = [],
  minLines = SCAN_LINES,
  /** The text each fetched root's fetch wrote, by id: functions it carries are reuse. */
  fetchTexts: Readonly<Record<string, string>> = {},
): Promise<SessionScan> {
  const tool = makeCheckDuplicatesTool({ loadIndex: async () => index });
  const trivial = new Set(index.entries.filter(returnsItsArgument).map((e) => e.id));
  const carried = new Set<string>();
  for (const id of fetched) {
    const t = fetchTexts[id];
    if (t === undefined) continue;
    try {
      for (const f of writtenFunctions(t)) carried.add(f.name);
    } catch {
      // A fetch text this cannot parse carries nothing it can name.
    }
  }
  const functions: ScannedFunction[] = [];
  let written: WrittenFunction[];
  try {
    written = writtenFunctions(code);
  } catch (err) {
    return {
      functions: [{ name: "", lines: 0, unchecked: String((err as Error).message).slice(0, 200) }],
      missed: [],
    };
  }
  for (const w of written) {
    if (w.lines < minLines) continue;
    if (carried.has(w.name)) {
      functions.push({ name: w.name, lines: w.lines, fromFetch: true });
      continue;
    }
    const out = (await tool.handler(
      { code, name: w.name, paramTypes: w.paramTypes, k: 5 },
      undefined as never,
    )) as { text: string }[];
    const r = JSON.parse(out[0]?.text ?? "{}") as {
      error?: string;
      message?: string;
      neighbors?: { id: string; verdict: string }[];
    };
    if (r.error !== undefined) {
      functions.push({ name: w.name, lines: w.lines, unchecked: `${r.error}: ${r.message ?? ""}` });
      continue;
    }
    const eq = (r.neighbors ?? [])
      .filter((n) => n.verdict === "equivalent" && !trivial.has(n.id))
      .map((n) => n.id);
    const near = (r.neighbors ?? []).filter((n) => n.verdict === "near").map((n) => n.id);
    const atom = eq.find((id) => fetched.includes(id)) ?? eq[0];
    functions.push({
      name: w.name,
      lines: w.lines,
      ...(atom !== undefined ? { reproduces: atom, fetched: fetched.includes(atom) } : {}),
      ...(near.length > 0 ? { near } : {}),
    });
  }
  return {
    functions,
    missed: functions
      .filter((f) => f.reproduces !== undefined && f.fetched === false)
      .map((f) => ({ name: f.name, atom: f.reproduces as string })),
  };
}
