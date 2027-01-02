/**
 * Tool: yakcc_check_duplicates — before storing a function, find stored code that behaves the same.
 *
 * @decision DEC-MCP-CHECK-DUPLICATES-001
 * @title Return behaviorally verified neighbors of newly written code, with verdicts
 * @status decided (lane:reuse; evidence in bench/B15-upsert-dedup; registry side is #1342)
 * @rationale
 *   An agent that has written a function asks whether the registry already has it. The tool
 *   runs the new function (DEC-MCP-BEHAVIOR-001) and compares it with stored definitions'
 *   recorded outputs, and returns neighbors with a verdict each: equivalent, near (with the
 *   inputs where they differ), different, or inconclusive. The caller decides: use the stored
 *   one, keep its own, or store its own as an alternative. Candidates come from behavior (the
 *   probe fingerprint) and from text (BM25 over descriptions, when a description is given);
 *   B15 found the two sources complementary (each ~87% alone, 97% together).
 *
 *   The behavior index is read from the project's registry, where `yakcc shave` stores each
 *   package's fingerprints (#1658, DEC-MCP-BEHAVIOR-BUILD-001). YAKCC_BEHAVIOR_INDEX (a file
 *   built by scripts/build-behavior-index.mjs) overrides it, for experiments. Errors come back
 *   as content (DEC-MCP-ERROR-AS-CONTENT-004).
 *
 *   Recording (#1342 ask 3): given `root`, the root the caller's function is stored under, each
 *   equivalent or near neighbor is recorded in the registry as an equivalence link
 *   (DEC-REGISTRY-EQUIVALENCE-001): the inputs run, how many agreed, the counterexamples, and
 *   `observedBy` naming this tool. A neighbor's root is its own when its entry carries one (an
 *   atom `emit-atom` fingerprinted), else its catalog row's graph root; one with neither stays
 *   unrecorded and is listed so. Different and inconclusive neighbors are not links.
 *
 *   Each side's tests on the other (#1342 ask 1, B15): a neighbor that is a stored atom has its
 *   own property tests run on the caller's function (at most MAX_ATOM_TEST_RUNS per check), in a
 *   scratch folder under the project's .yakcc so the tests' imports resolve. An equivalent that
 *   fails them is reported, and linked, as near, with the failure as a counterexample.
 *
 *   Timing (#1342 ask 3): an equivalent or near neighbor whose code is stored is timed against the
 *   caller's function on the inputs both ran (timeBoth: alternating rounds, medians, the same
 *   sandbox call path on both sides). B15: speed counts only over shared behavior.
 */

import { readFile } from "node:fs/promises";
import { fileDisagreementFindings } from "@yakcc/compile";
import { bm25Rank } from "@yakcc/discovery-search";
import { type EquivalenceLink, type Registry, improvementFromEquivalence } from "@yakcc/registry";
import { mergeBehavior } from "../behavior-build.js";
import {
  type BehaviorIndex,
  type Loaded,
  call,
  findNeighbors,
  findingSandbox,
  loadFunction,
  loadStored,
  outputKey,
  parseBehaviorIndex,
  passesExamples,
  timeBoth,
} from "../behavior.js";
import { checkImprovementGraphs } from "../improvement-checks.js";
import { type AtomTestResult, runAtomTestsOn } from "../property-tests.js";
import { substitutions } from "./asks.js";
import type { MCPContent, ToolModule } from "./types.js";

/** One link to record: the caller's root and a neighbor's catalog id. */
export interface NeighborLink {
  readonly pkg: string;
  readonly id: string;
  /** The neighbor's own root, when its entry carries one (an atom); else read from the catalog. */
  readonly root?: string;
  readonly verdict: "equivalent" | "near";
  readonly agreed: number;
  readonly ran: number;
  readonly inputs: readonly unknown[];
  readonly counterexamples: readonly {
    readonly input: unknown;
    readonly a: unknown;
    readonly b: unknown;
  }[];
  /** Both timed on the same inputs: `newMs` the caller's, `storedMs` the neighbor's. */
  readonly timing?: { readonly inputs: number; readonly newMs: number; readonly storedMs: number };
}

/** What recording did: each neighbor's root, or why it has none. */
export interface Recorded {
  readonly recorded: readonly { readonly id: string; readonly root: string }[];
  readonly unrecorded: readonly { readonly id: string; readonly reason: string }[];
  /**
   * Improvements the links showed (#1694, DEC-IMPROVEMENTS-001): an equivalent neighbor faster by
   * the margin, registered when it passed the graph-only checks, refused with the reason when not.
   */
  /**
   * Findings filed from the near links (#1693): a side whose result on a disagreement breaks one
   * of its own contract's postconditions, checked and stored.
   */
  readonly findings?: readonly {
    readonly id: string;
    readonly name: string;
    readonly checkedBy: string;
  }[];
  readonly improvements?: {
    readonly registered: readonly {
      readonly id: string;
      readonly improves: string;
      readonly by: string;
    }[];
    readonly refused: readonly {
      readonly improves: string;
      readonly by: string;
      readonly reason: string;
    }[];
  };
}

export interface CheckDuplicatesDeps {
  loadIndex(): Promise<BehaviorIndex>;
  /**
   * Run the stored atom `root`'s property tests on the caller's function (#1342 ask 1). Absent:
   * atoms are compared on the probes and the caller's examples only.
   */
  runAtomTests?(
    root: string,
    atomName: string,
    code: string,
    callerName: string,
  ): Promise<AtomTestResult>;
  /** Store the links from `root` (#1342). Absent: the tool records nothing. */
  recordLinks?(root: string, links: readonly NeighborLink[]): Promise<Recorded>;
}

/** Who observed a link: this tool, and the version of its comparison rules. */
export const OBSERVED_BY = "yakcc_check_duplicates@1";

/** A root as the registry keys blocks and graphs: 64 lowercase hex digits. */
const ROOT = /^[0-9a-f]{64}$/;

const text = (v: unknown): MCPContent[] => [{ type: "text", text: JSON.stringify(v) }];
const error = (code: string, message: string): MCPContent[] => text({ error: code, message });

let cached: Promise<BehaviorIndex> | undefined;

/** The behavior fragments in the project's registry, merged; null when there is no registry. */
async function registryIndex(): Promise<BehaviorIndex | null> {
  const { existsSync } = await import("node:fs");
  const { openRegistry, projectRegistryPath } = await import("@yakcc/registry");
  const path = projectRegistryPath();
  if (!existsSync(path)) return null;
  const registry = await openRegistry(path);
  try {
    return mergeBehavior((await registry.listBehavior?.()) ?? []);
  } finally {
    await registry.close();
  }
}

/** The registry calls recording needs. */
type LinkStore = Pick<Registry, "listRootNames" | "storeEquivalence"> &
  Partial<Pick<Registry, "storeImprovement" | "findDucImplementationsByRoot">>;

/** Record links in a registry, each neighbor's root read from its catalog row. */
export async function recordLinksIn(
  registry: LinkStore,
  root: string,
  links: readonly NeighborLink[],
): Promise<Recorded> {
  if (!registry.storeEquivalence)
    return {
      recorded: [],
      unrecorded: links.map((l) => ({ id: l.id, reason: "the registry stores no links" })),
    };
  const rootsOf = new Map<string, Map<string, string | null>>();
  const recorded: { id: string; root: string }[] = [];
  const unrecorded: { id: string; reason: string }[] = [];
  const registered: { id: string; improves: string; by: string }[] = [];
  const refused: { improves: string; by: string; reason: string }[] = [];
  const findings: { id: string; name: string; checkedBy: string }[] = [];
  for (const l of links) {
    let b = l.root;
    if (b === undefined) {
      let roots = rootsOf.get(l.pkg);
      if (!roots) {
        roots = new Map((await registry.listRootNames(l.pkg)).map((r) => [r.id, r.graphRoot]));
        rootsOf.set(l.pkg, roots);
      }
      b = roots.get(l.id) ?? undefined;
    }
    if (!b) {
      unrecorded.push({ id: l.id, reason: "no stored root for this definition" });
      continue;
    }
    if (b === root) {
      unrecorded.push({ id: l.id, reason: "it is your own root" });
      continue;
    }
    const link: EquivalenceLink = {
      a: root,
      b,
      verdict: l.verdict,
      agreed: l.agreed,
      ran: l.ran,
      inputs: l.inputs,
      counterexamples: l.counterexamples,
      observedBy: OBSERVED_BY,
      ...(l.timing
        ? { timing: { inputs: l.timing.inputs, aMs: l.timing.newMs, bMs: l.timing.storedMs } }
        : {}),
    };
    await registry.storeEquivalence(link);
    recorded.push({ id: l.id, root: b });
    // A disagreement one side's own contract decides against it is a finding (#1693).
    if (link.verdict === "near" && canFile(registry)) {
      const r = await fileDisagreementFindings(registry, link, { sandbox: findingSandbox });
      for (const f of r.filed) findings.push({ id: f.id, name: f.name, checkedBy: f.checkedBy });
    }
    // An equivalent neighbor faster by the margin is an improvement of the slower (#1694), once
    // the graphs show it adds no influence and reaches no more.
    const improvement = improvementFromEquivalence(link);
    if (
      improvement !== undefined &&
      registry.storeImprovement &&
      registry.findDucImplementationsByRoot
    ) {
      const check = await checkImprovementGraphs(
        { findDucImplementationsByRoot: registry.findDucImplementationsByRoot.bind(registry) },
        improvement.improves,
        improvement.by,
      );
      if (check.ok) {
        await registry.storeImprovement(improvement);
        registered.push({ id: improvement.id, improves: improvement.improves, by: improvement.by });
      } else
        refused.push({ improves: improvement.improves, by: improvement.by, reason: check.reason });
    }
  }
  return {
    recorded,
    unrecorded,
    ...(registered.length + refused.length > 0 ? { improvements: { registered, refused } } : {}),
    ...(findings.length > 0 ? { findings } : {}),
  };
}

/** Whether a registry can check and store findings: a full registry, not a test's link store. */
function canFile(registry: LinkStore): registry is LinkStore & Registry {
  const r = registry as Partial<Registry>;
  return (
    typeof r.storeFinding === "function" &&
    typeof r.getDucContract === "function" &&
    typeof r.findDucImplementationsByRoot === "function" &&
    typeof r.getDucImplementation === "function"
  );
}

/** Record links in the project's registry. */
async function recordInRegistry(root: string, links: readonly NeighborLink[]): Promise<Recorded> {
  const { existsSync } = await import("node:fs");
  const { openRegistry, projectRegistryPath } = await import("@yakcc/registry");
  const path = projectRegistryPath();
  if (!existsSync(path))
    return { recorded: [], unrecorded: links.map((l) => ({ id: l.id, reason: "no registry" })) };
  const registry = await openRegistry(path);
  try {
    return await recordLinksIn(registry, root, links);
  } finally {
    await registry.close();
  }
}

/** At most this many atom neighbors have their property tests run per check (each is a process). */
export const MAX_ATOM_TEST_RUNS = 3;

/** Run a stored atom's property tests on the caller's function, from the project's registry. */
async function atomTestsInRegistry(
  root: string,
  atomName: string,
  code: string,
  callerName: string,
): Promise<AtomTestResult> {
  const { existsSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { openRegistry, projectRegistryPath } = await import("@yakcc/registry");
  const path = projectRegistryPath();
  if (!existsSync(path)) return { ran: false, reason: "no registry" };
  const registry = await openRegistry(path);
  let block: Awaited<ReturnType<typeof registry.getBlock>>;
  try {
    block = await registry.getBlock(root as Parameters<typeof registry.getBlock>[0]);
  } finally {
    await registry.close();
  }
  if (!block) return { ran: false, reason: "no stored block for this root" };
  let testPaths: string[] = [];
  try {
    const manifest = JSON.parse(block.proofManifestJson) as {
      artifacts?: { kind?: string; path?: string }[];
    };
    testPaths = (manifest.artifacts ?? [])
      .filter((a) => a.kind === "property_tests" && typeof a.path === "string")
      .map((a) => a.path as string);
  } catch {
    return { ran: false, reason: "the block's proof manifest is not readable" };
  }
  return runAtomTestsOn({
    artifacts: block.artifacts,
    testPaths,
    atomName,
    code,
    callerName,
    // Inside the project (.yakcc/tmp), so the tests' imports resolve as the project's do.
    workDir: join(dirname(path), "tmp"),
  });
}

export const defaultCheckDuplicatesDeps: CheckDuplicatesDeps = {
  recordLinks: recordInRegistry,
  runAtomTests: atomTestsInRegistry,
  loadIndex() {
    const path = process.env.YAKCC_BEHAVIOR_INDEX;
    cached ??= path
      ? readFile(path, "utf8").then((s) => parseBehaviorIndex(JSON.parse(s)))
      : registryIndex().then((index) => {
          if (!index || index.entries.length === 0)
            throw new Error(
              "the registry has no behavior fingerprints: shave a package with `yakcc shave <dir>`, or set YAKCC_BEHAVIOR_INDEX",
            );
          return index;
        });
    cached.catch(() => {
      cached = undefined;
    });
    return cached;
  },
};

export function makeCheckDuplicatesTool(
  deps: CheckDuplicatesDeps = defaultCheckDuplicatesDeps,
): ToolModule {
  return {
    name: "yakcc_check_duplicates",
    description:
      "Before storing a function you wrote, check whether stored code already behaves the same. Pass the function's source (self-contained TypeScript or JavaScript, no imports), its parameter types, and optionally a one-sentence description and examples. The tool runs your function on fixed inputs and compares its outputs with stored definitions' recorded outputs. Each neighbor gets a verdict: equivalent (agrees on every input tried), near (agrees on most; counterexamples show where they differ), different, or inconclusive. Equivalent is evidence from the inputs tried, not proof. When a neighbor is a stored atom, its own property tests are run on your function too; an equivalent that fails them is reported as near. An equivalent or near neighbor whose code is stored also gets timing: both run on the inputs they share, ratio = stored time / yours (above 1, yours is faster there). With root, an equivalent neighbor at most 0.8 of the other's time is registered as a performance improvement of the slower one, if its graph adds no influence or capability; the result's links.improvements lists what was registered or refused.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "The function's source." },
        name: {
          type: "string",
          description: "The function to check, when the code declares several.",
        },
        paramTypes: {
          type: "array",
          items: { type: "string" },
          description:
            'Declared parameter types, in order (e.g. ["string", "number[]"]); the arity is their count.',
        },
        description: {
          type: "string",
          description: "What it does, in one sentence (adds text-matched candidates).",
        },
        examples: {
          type: "array",
          description:
            "Example calls ({ args: [...], returns: value }); the tool reports whether your function passes them.",
          items: { type: "object" },
        },
        root: {
          type: "string",
          description:
            "The root your function is stored under (64 hex digits). When given, each equivalent or near neighbor is recorded in the registry as an equivalence link, with the inputs run and any counterexamples.",
        },
        k: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "Candidates per source (default 5).",
        },
      },
      required: ["code", "paramTypes"],
      additionalProperties: false,
    },
    async handler(args: unknown): Promise<MCPContent[]> {
      const a = (args ?? {}) as Record<string, unknown>;
      if (typeof a.code !== "string" || a.code.trim() === "")
        return error("invalid_args", "code must be a non-empty string");
      if (!Array.isArray(a.paramTypes) || !a.paramTypes.every((t) => typeof t === "string"))
        return error("invalid_args", "paramTypes must be an array of strings");
      const paramTypes = a.paramTypes as string[];
      const k = Number.isInteger(a.k) ? Math.min(20, Math.max(1, a.k as number)) : 5;
      if (a.root !== undefined && (typeof a.root !== "string" || !ROOT.test(a.root)))
        return error("invalid_args", "root must be 64 lowercase hex digits");
      let index: BehaviorIndex;
      try {
        index = await deps.loadIndex();
      } catch (err) {
        return error("index_unavailable", String((err as Error).message));
      }
      let f: ReturnType<typeof loadFunction>;
      try {
        f = loadFunction(a.code, typeof a.name === "string" ? a.name : undefined);
      } catch (err) {
        return error("code_not_loadable", String((err as Error).message).slice(0, 300));
      }
      const textRanked =
        typeof a.description === "string" && a.description.trim()
          ? bm25Rank(
              index.entries.map((e) => `${e.name} ${e.text}`),
              a.description,
            )
          : [];
      const examples = Array.isArray(a.examples)
        ? (a.examples as { args?: unknown; returns?: unknown; throws?: unknown }[]).filter((e) =>
            Array.isArray(e?.args),
          )
        : [];
      const found = findNeighbors(index, f, {
        arity: paramTypes.length,
        paramTypes,
        textRanked,
        exampleArgs: examples.map((e) => e.args as unknown[]),
        k,
      });
      const { probesRun } = found;
      // A stored atom's own property tests, run on the caller's function (#1342 ask 1; B15: probes
      // alone let 9.7% of mutants that fail their own examples look equivalent). An equivalent
      // whose tests fail is near: it agreed on the inputs tried, not on what the atom promises.
      const atomTests = new Map<string, AtomTestResult>();
      if (deps.runAtomTests && f.name !== undefined) {
        for (const n of found.neighbors) {
          if (atomTests.size >= MAX_ATOM_TEST_RUNS) break;
          if (n.root === undefined || (n.verdict !== "equivalent" && n.verdict !== "near"))
            continue;
          atomTests.set(
            n.id,
            await deps.runAtomTests(n.root, n.name, a.code, f.name).catch((err: unknown) => ({
              ran: false as const,
              reason: String((err as Error)?.message ?? err).slice(0, 200),
            })),
          );
        }
      }
      const neighbors = found.neighbors.map((n0) => {
        // An equivalent is checked once more on inputs the fixed probes never hold (#2793 dry run:
        // a line-break normalizer and a first-line reader agreed on every probe, none of which has a
        // line break). Where the two differ on one, it is near, with that input as a counterexample.
        const n =
          n0.verdict === "equivalent"
            ? (() => {
                const s0 = loadStored(index, n0.sourceFile, n0.name);
                const dictionary = [
                  ...new Set([
                    ...stringLiterals(a.code as string),
                    ...stringLiterals(index.files?.[n0.sourceFile]?.js ?? ""),
                  ]),
                ];
                const d = s0 ? edgeDifference(f, s0, n0.inputs, dictionary) : undefined;
                if (!d && !doesSomething(f, [...n0.inputs, ...edgeInputs(n0.inputs, dictionary)]))
                  return {
                    ...n0,
                    verdict: "near" as const,
                    undecided:
                      "on every input tried, both only returned an argument, a constant, or threw: equivalence is not decided",
                  };
                return d
                  ? {
                      ...n0,
                      verdict: "near" as const,
                      counterexamples: [
                        ...n0.counterexamples,
                        { args: d.args, new: d.new, stored: d.stored },
                      ],
                    }
                  : n0;
              })()
            : n0;
        // Speed, only where the two agree (equivalent or near) and only over the inputs both ran
        // (#1342 ask 3's timing; B15: a speedup measured on less behavior is not one).
        const stored =
          n.verdict === "equivalent" || n.verdict === "near"
            ? loadStored(index, n.sourceFile, n.name)
            : null;
        const timing = stored ? timeBoth(f, stored, n.inputs) : null;
        const withTiming = timing ? { ...n, timing } : n;
        const t = atomTests.get(n.id);
        if (!t) return withTiming;
        const failed = t.ran && !t.passed;
        return {
          ...withTiming,
          ...(failed && n.verdict === "equivalent" ? { verdict: "near" as const } : {}),
          atomTests: t,
        };
      });
      let recording: Recorded | undefined;
      if (typeof a.root === "string") {
        const links: NeighborLink[] = [];
        for (const n of neighbors)
          if (n.verdict === "equivalent" || n.verdict === "near")
            links.push({
              pkg: n.pkg,
              id: n.id,
              ...(n.root !== undefined ? { root: n.root } : {}),
              verdict: n.verdict,
              agreed: n.agree,
              ran: n.comparable,
              inputs: n.inputs,
              counterexamples: [
                ...n.counterexamples.map((c) => ({ input: c.args, a: c.new, b: c.stored })),
                // A failed property test is a disagreement too, on inputs the tests generated.
                ...("atomTests" in n && n.atomTests.ran && !n.atomTests.passed
                  ? [
                      {
                        input: "the atom's property tests",
                        a: n.atomTests.detail ?? "fails",
                        b: "passes",
                      },
                    ]
                  : []),
              ],
              ...("timing" in n && n.timing
                ? {
                    timing: {
                      inputs: n.timing.inputs,
                      newMs: n.timing.newMs,
                      storedMs: n.timing.storedMs,
                    },
                  }
                : {}),
            });
        recording = deps.recordLinks
          ? await deps.recordLinks(a.root, links).catch((err: unknown) => ({
              recorded: [],
              unrecorded: links.map((l) => ({
                id: l.id,
                reason: String((err as Error)?.message ?? err).slice(0, 200),
              })),
            }))
          : {
              recorded: [],
              unrecorded: links.map((l) => ({ id: l.id, reason: "not recorded here" })),
            };
      }
      return text({
        probesRun,
        passesOwnExamples: examples.length > 0 ? passesExamples(f, examples) : null,
        // The inputs go into a recorded link, not the reply: the counts and counterexamples say it.
        neighbors: neighbors.map(({ inputs: _inputs, ...n }) => n),
        ...(recording ? { links: recording } : {}),
      });
    },
  };
}

export const checkDuplicatesTool: ToolModule = makeCheckDuplicatesTool();

/** The most extra inputs an equivalent is run on at check time (#2793 dry run). */
export const MAX_EDGE_INPUTS = 192;
/** The most string literals taken from the two sources, and their longest length. */
const MAX_LITERALS = 24;
const MAX_LITERAL_LENGTH = 24;

/**
 * The short string literals in a source, in order, each once: the tokens its own code compares
 * input against ("${", "-- migrate:up", ":"), which generated inputs rarely hold by chance.
 */
export function stringLiterals(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g)) {
    let v: string;
    try {
      v =
        m[1] !== undefined
          ? JSON.parse(`"${m[1]}"`)
          : JSON.parse(`"${(m[2] ?? "").replace(/\\'/g, "'").replace(/"/g, '\\"')}"`);
    } catch {
      continue;
    }
    if (v.length === 0 || v.length > MAX_LITERAL_LENGTH) continue;
    out.add(v);
    if (out.size >= MAX_LITERALS) break;
  }
  return [...out];
}

/**
 * Inputs the fixed probes never hold, made from the ones both sides agreed on: each string
 * argument with a line break (LF, CRLF), a tab or surrounding spaces put in; with each string
 * literal of either source (`dictionary`) put in; and its same-class substitutions. Taken kind by
 * kind across the inputs, at most MAX_EDGE_INPUTS. The first on which the two return different
 * results (or one throws and the other does not), or undefined.
 */
export function edgeDifference(
  f: Loaded,
  s: Loaded,
  inputs: readonly (readonly unknown[])[],
  dictionary: readonly string[] = [],
): { args: unknown[]; new: string; stored: string } | undefined {
  const shown = (r: ReturnType<typeof call>): string => (r.ok ? r.key : `throws ${r.error}`);
  for (const args of edgeInputs(inputs, dictionary)) {
    const a = call(f, args);
    const b = call(s, args);
    if (!a.ok && !b.ok) continue;
    if (!a.ok && a.error === "timeout") continue;
    if (!b.ok && b.error === "timeout") continue;
    if (a.ok !== b.ok || (a.ok && b.ok && a.key !== b.key))
      return { args, new: shown(a), stored: shown(b) };
  }
  return undefined;
}

/** The edge inputs `edgeDifference` runs, in its order (at most MAX_EDGE_INPUTS). */
export function edgeInputs(
  inputs: readonly (readonly unknown[])[],
  dictionary: readonly string[] = [],
): unknown[][] {
  const seen = new Set(inputs.map((a) => JSON.stringify(a)));
  const extra: unknown[][] = [];
  const push = (args: unknown[]): void => {
    const k = JSON.stringify(args);
    if (seen.has(k) || extra.length >= MAX_EDGE_INPUTS) return;
    seen.add(k);
    extra.push(args);
  };
  const kinds: ((v: string, mid: number) => string[])[] = [
    (v, mid) => [
      `${v.slice(0, mid)}\n${v.slice(mid)}`,
      `${v.slice(0, mid)}\r\n${v.slice(mid)}`,
      `${v}\r\n`,
    ],
    (v, mid) => [`${v.slice(0, mid)}\t${v.slice(mid)}`, ` ${v} `],
    (v, mid) => dictionary.flatMap((t) => [`${v.slice(0, mid)}${t}${v.slice(mid)}`, t]),
    (v) => substitutions(v).slice(0, 8),
  ];
  for (const kind of kinds)
    for (const args of inputs)
      args.forEach((v, i) => {
        if (typeof v !== "string") return;
        const mid = Math.max(1, Math.floor(v.length / 2));
        for (const x of kind(v, mid)) push(args.map((a, j) => (j === i ? x : a)));
      });
  return extra;
}

/**
 * Whether some input made `f` do something other than return one of its arguments, return the
 * same constant, or throw (the steward's rule of 11:35 UTC 01-02 on #2793). Two functions that did
 * nothing else on every input tried agreed on inputs that never touch what either does (a line-break
 * normalizer and a first-line reader on strings with no line break; a substituter and a zero-padder
 * on strings with no "${"; two UUID validators on strings that are no UUID): equivalence is not
 * decided for them.
 */
export function doesSomething(f: Loaded, inputs: readonly (readonly unknown[])[]): boolean {
  let constant: string | undefined;
  for (const args of inputs) {
    const r = call(f, args);
    if (!r.ok) continue;
    if (args.some((a) => outputKey(a) === r.key)) continue;
    if (constant === undefined) constant = r.key;
    else if (constant !== r.key) return true;
  }
  return false;
}
