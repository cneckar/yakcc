// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc specialize <root> --bind '<json>'` (#2022, DEC-SPECIALIZE-001): a stored root with some
 * parameters bound to literals, reduced, checked against the general root, and stored as a root of
 * its own.
 *
 * The specialized root is an implementation like any other: the reduced graph (duc `specialize`)
 * under a contract derived from the general one (the bound parameters removed, the bindings in its
 * name, conditions that mention a bound parameter dropped), with the links the reduced graph still
 * reads. `yakcc emit` emits it as any other root. Before anything is stored, both roots' closures
 * are emitted as TypeScript, loaded in the sandbox `yakcc_check_duplicates` uses, and run on the
 * same probe inputs for the unbound parameters (the general one with the bound arguments put back
 * in place); a specialization that differs on any input, or that cannot be run, is refused with the
 * input. The inputs and outcomes are stored as the implementation's evidence, and the derivation in
 * the `specializations` table.
 */
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { type GraphRootRef, collectClosure, resolveGraphRoot } from "@yakcc/compile";
import { type SpecYak, canonicalize, specHash as specHashOf } from "@yakcc/contracts";
import {
  type DucGraph,
  type GraphClosure,
  LIFTER_VERSION,
  type Literal,
  SpecializeError,
  emitClosure,
  emitTypeScript,
  packGraph,
  specialize as reduce,
  unpackGraph,
  withBindings,
} from "@yakcc/duc";
import { call, loadFunction, probeArgs } from "@yakcc/mcp-registry/behavior";
import {
  type DucImplementationRow,
  type Registry,
  type RegistryOptions,
  openRegistry,
} from "@yakcc/registry";
import type { Logger } from "../index.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";
import { type LinkedCalls, homeOf, linkedCalls } from "./specialize-calls.js";

/** The reducer's name and version, recorded with every specialization. */
export const DERIVED_BY = "duc/specialize@4";

const USAGE = `yakcc specialize <root> --bind '<json>' [--registry <p>] [--json]

Bind some of a stored root's parameters to literal values, reduce, check the result against the
general root on probe inputs, and store it as a root of its own. <json> maps a parameter's name or
position to a literal: '{"options": {"no_symbols": true}}' or '{"1": 4}'.`;

/** Whether a literal is one DEC-SPECIALIZE-001 allows (JSON already excludes the rest). */
function isLiteral(v: unknown): v is Literal {
  if (v === null || ["string", "number", "boolean"].includes(typeof v)) return true;
  if (Array.isArray(v)) return v.every(isLiteral);
  return typeof v === "object" && Object.values(v as object).every(isLiteral);
}

/** A condition's text mentions a parameter. */
const mentions = (text: string, names: readonly string[]): boolean =>
  names.some((n) => new RegExp(`(^|[^\\w$])${n.replace(/\$/g, "\\$")}([^\\w$]|$)`).test(text));

/** The contract of the specialized root, derived from the general one. */
export function derivedSpec(
  spec: SpecYak,
  bindings: ReadonlyMap<number, Literal>,
  bindingsText: string,
): SpecYak {
  const bound = spec.inputs.filter((_, i) => bindings.has(i)).map((p) => p.name);
  const keep = (xs: readonly string[]) => xs.filter((x) => !mentions(x, bound));
  const {
    theory: _t,
    bounds: _b,
    totality_witness: _w,
    proof_kind: _k,
    propertyTests: _p,
    ...rest
  } = spec;
  return {
    ...rest,
    name: `${spec.name}${bindingsText}`,
    inputs: spec.inputs.filter((_, i) => !bindings.has(i)),
    preconditions: keep(spec.preconditions),
    postconditions: keep(spec.postconditions),
    invariants: keep(spec.invariants),
    level: "L0",
    ...(spec.behavior !== undefined
      ? { behavior: `${spec.behavior} (specialized: ${bindingsText})` }
      : {}),
    ...(spec.guarantees !== undefined
      ? { guarantees: spec.guarantees.filter((g) => !mentions(g.description, bound)) }
      : {}),
    ...(spec.errorConditions !== undefined
      ? { errorConditions: spec.errorConditions.filter((e) => !mentions(e.description, bound)) }
      : {}),
  };
}

/** A call's outcome as the differential compares it, or undefined when it could not be run. */
function outcome(run: ReturnType<typeof call>): string | undefined {
  if (run.ok) return `ok ${run.key}`;
  return run.error === "timeout" || run.error === "host" ? undefined : `throw ${run.error}`;
}

export interface SpecializeResult {
  readonly root: string;
  readonly fromRoot: string;
  readonly name: string;
  /** The name the specialized root's emitted closure exports it under. */
  readonly exportName: string;
  readonly bindings: string;
  readonly folded: number;
  readonly branches: number;
  readonly nodes: { readonly general: number; readonly specialized: number };
  readonly closureAtoms: { readonly general: number; readonly specialized: number };
  readonly bytes: { readonly general: number; readonly specialized: number };
  readonly checked: number;
  readonly stored: boolean;
}

class Refusal extends Error {}

/** A closure's TypeScript, emitted as `yakcc emit --target ts` writes it, and its export. */
function closureSource(closure: GraphClosure): { source: string; name: string } {
  const files = emitClosure(closure, "ts");
  const source = files
    .filter((f) => f.path.endsWith(".ts") && !f.path.endsWith(".d.ts"))
    .map((f) =>
      typeof f.contents === "string" ? f.contents : new TextDecoder().decode(f.contents),
    )
    .join("\n");
  // The file's leading comment says how its modules load ("at its first require (...)"), which the
  // sandbox's no-imports check reads as a call; only those leading lines go, nothing in the code.
  const lines = source.split("\n");
  let start = 0;
  while (start < lines.length && /^\s*\/\//.test(lines[start] as string)) start++;
  const name = closure.exports[0];
  if (name === undefined) throw new Refusal("the closure exports nothing");
  return { source: lines.slice(start).join("\n"), name };
}

/**
 * Derive, check and (unless `dryRun`) store a specialization of the root `text` (a graph root, a
 * root catalog id or a block id, as `yakcc emit` takes). Throws Refusal with the reason.
 */
export async function specializeRoot(
  registry: Registry,
  text: string,
  bind: Readonly<Record<string, unknown>>,
  opts: { readonly dryRun?: boolean } = {},
): Promise<SpecializeResult> {
  let ref: GraphRootRef;
  try {
    ref = await resolveGraphRoot(registry, text);
  } catch (e) {
    throw new Refusal(e instanceof Error ? e.message : String(e));
  }
  const impl = await registry.getDucImplementation(ref.specHash, ref.graphRoot);
  const contractBytes = impl?.specCanonicalBytes ?? (await registry.getDucContract(ref.specHash));
  if (impl === null || contractBytes === null || contractBytes === undefined)
    throw new Refusal(`the root ${text} has no stored graph and contract`);
  let spec: SpecYak;
  try {
    spec = JSON.parse(new TextDecoder().decode(contractBytes)) as SpecYak;
  } catch {
    throw new Refusal("the root's contract is not JSON");
  }
  if (!Array.isArray(spec.inputs)) throw new Refusal("the root's contract names no inputs");
  const graph = unpackGraph({
    formatVersion: impl.formatVersion,
    structure: impl.structure,
    links: impl.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
    ...(impl.annotations !== undefined && impl.annotations !== null
      ? { annotations: impl.annotations }
      : {}),
  });

  // Bindings by name or position, to positions.
  const bindings = new Map<number, Literal>();
  for (const [key, value] of Object.entries(bind)) {
    const index = /^\d+$/.test(key) ? Number(key) : spec.inputs.findIndex((p) => p.name === key);
    if (index < 0 || index >= spec.inputs.length)
      throw new Refusal(`the root has no parameter ${key}`);
    if (!isLiteral(value)) throw new Refusal(`the value for ${key} is not a literal`);
    bindings.set(index, value);
  }
  if (bindings.size === 0) throw new Refusal("nothing to bind");
  const sorted = [...bindings].sort(([a], [b]) => a - b);
  const bindingsJson = JSON.stringify(Object.fromEntries(sorted.map(([i, v]) => [String(i), v])));
  const bindingsText = `{${sorted
    .map(([i, v]) => `${spec.inputs[i]?.name ?? i}:${JSON.stringify(v)}`)
    .join(",")}}`;

  // Rule 7 and rule 8 (#2022): the root's module constants, and the calls of its module's functions
  // that can be evaluated, read by running the root's own closure.
  let linked: LinkedCalls | undefined;
  try {
    const own = (await collectClosure(registry, [ref])).atoms.find(
      (a) => a.graphRoot === ref.graphRoot,
    );
    linked = await linkedCalls(registry, graph, ref, own?.binding);
  } catch {
    linked = undefined;
  }
  let report: ReturnType<typeof reduce>;
  try {
    report = reduce(
      graph,
      bindings,
      linked !== undefined
        ? { constants: linked.constants, evaluateCall: linked.evaluateCall }
        : {},
    );
  } catch (e) {
    if (e instanceof SpecializeError) throw new Refusal(e.message);
    throw e;
  }

  // A binding that decides nothing gives a root no smaller than the general one: refused, not
  // stored (isURL's options go through a call, which the reduction does not evaluate). So is one
  // whose few folds do not pay for the literal it binds: the root, its closures' graphs counted,
  // would be no smaller.
  if (report.folded === 0 && report.branches === 0)
    throw new Refusal(
      "nothing folds or is decided with these bindings: the root would not be smaller",
    );
  const before = nodesWithin(graph);
  const after = nodesWithin(report.graph);
  if (after >= before)
    throw new Refusal(
      `the root would not be smaller with these bindings: ${before} nodes, ${after} specialized`,
    );

  // The specialized implementation: the reduced graph under the derived contract.
  const contract = derivedSpec(spec, bindings, bindingsText);
  const specCanonicalBytes = canonicalize(
    contract as unknown as Parameters<typeof canonicalize>[0],
  );
  const hash = specHashOf(contract);
  const packed = packGraph(report.graph);
  const output = contract.outputs[0]?.type;
  let tsCache: string | undefined;
  try {
    tsCache = emitTypeScript(
      report.graph,
      output !== undefined
        ? { inputs: contract.inputs.map((p) => p.type), output }
        : { inputs: contract.inputs.map((p) => p.type) },
    );
  } catch {
    tsCache = undefined;
  }
  const row: DucImplementationRow = {
    specHash: hash,
    specCanonicalBytes,
    graphIdentity: packed.identity,
    graphRoot: packed.root,
    formatVersion: packed.formatVersion,
    lifterVersion: LIFTER_VERSION,
    structure: packed.structure,
    links: packed.links as unknown as DucImplementationRow["links"],
    ...(packed.annotations !== undefined ? { annotations: packed.annotations } : {}),
    ...(tsCache !== undefined ? { tsCache } : {}),
  };

  // Check before storing: both closures emitted, both run on the same inputs. The registry is read
  // with the specialized implementation in it, not yet stored.
  const overlay = new Proxy(registry, {
    get(target, prop, receiver) {
      if (prop === "getDucImplementation")
        return async (s: string, r: string) =>
          s === hash && r === packed.root ? row : target.getDucImplementation(s, r);
      if (prop === "getDucContract")
        return async (s: string) => (s === hash ? specCanonicalBytes : target.getDucContract(s));
      if (prop === "listDucImplementations")
        return async (s: string) => {
          const had = await target.listDucImplementations(s);
          return s === hash && !had.includes(packed.root) ? [...had, packed.root] : had;
        };
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  let general: { source: string; name: string };
  let specialized: { source: string; name: string };
  let blocks: { general: number; specialized: number };
  try {
    const g = await collectClosure(overlay, [ref]);
    // Read in the general root's module: a statement its modules share is read from that one.
    const home = ref.module ?? (await homeOf(registry, ref.graphRoot));
    const s = await collectClosure(overlay, [
      { specHash: hash, graphRoot: packed.root, ...(home !== undefined ? { module: home } : {}) },
    ]);
    general = closureSource(g);
    specialized = closureSource(s);
    blocks = { general: g.atoms.length, specialized: s.atoms.length };
  } catch (e) {
    if (e instanceof Refusal) throw e;
    throw new Refusal(`could not emit to check: ${e instanceof Error ? e.message : e}`);
  }
  let g: ReturnType<typeof loadFunction>;
  let s: ReturnType<typeof loadFunction>;
  try {
    // An emitted closure's modules call its own require (#2022): validator's isNumeric requires
    // ./util/assertString from inside its module.
    g = loadFunction(general.source, general.name, { ownRequire: true });
    s = loadFunction(specialized.source, specialized.name, { ownRequire: true });
  } catch (e) {
    throw new Refusal(`could not load to check: ${e instanceof Error ? e.message : e}`);
  }
  const vectors: { args: unknown[]; outcome: string }[] = [];
  for (const args of probeArgs(contract.inputs.length)) {
    const a = outcome(call(g, withBindings(args, bindings)));
    const b = outcome(call(s, args));
    if (a === undefined || b === undefined)
      throw new Refusal(`could not run on ${JSON.stringify(args)} (a timeout or host error)`);
    if (a !== b)
      throw new Refusal(
        `the specialization differs on ${JSON.stringify(args)}: general ${a}, specialized ${b}`,
      );
    vectors.push({ args, outcome: a });
  }
  if (!vectors.some((v) => v.outcome.startsWith("ok ")))
    throw new Refusal("no probe input ran without throwing: nothing was checked");

  const result: SpecializeResult = {
    root: packed.root,
    fromRoot: ref.graphRoot,
    name: contract.name,
    exportName: specialized.name,
    bindings: bindingsJson,
    folded: report.folded,
    branches: report.branches,
    nodes: { general: report.nodesBefore, specialized: report.nodesAfter },
    closureAtoms: blocks,
    bytes: { general: general.source.length, specialized: specialized.source.length },
    checked: vectors.length,
    stored: opts.dryRun !== true,
  };
  if (opts.dryRun === true) return result;

  await registry.storeDucImplementation({
    ...row,
    evidence: JSON.stringify({ fromRoot: ref.graphRoot, bindings: bindingsJson, vectors }),
  });
  await registry.storeSpecialization?.({
    root: packed.root,
    fromRoot: ref.graphRoot,
    bindings: bindingsJson,
    derivedBy: DERIVED_BY,
    evidence: JSON.stringify({ ran: vectors.length, agreed: vectors.length }),
  });
  return result;
}

/** A graph's nodes, its closures' own graphs included. */
function nodesWithin(g: DucGraph): number {
  let n = 0;
  for (const node of g.nodes) n += 1 + (node.closure !== undefined ? nodesWithin(node.closure) : 0);
  return n;
}

export async function specialize(
  argv: readonly string[],
  logger: Logger,
  opts?: { readonly embeddings?: RegistryOptions["embeddings"] },
): Promise<number> {
  let values: {
    registry?: string;
    bind?: string;
    json?: boolean;
    "dry-run"?: boolean;
    help?: boolean;
  };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        registry: { type: "string", short: "r" },
        bind: { type: "string", short: "b" },
        json: { type: "boolean" },
        "dry-run": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (e) {
    logger.error(`error: ${e instanceof Error ? e.message : e}\n${USAGE}`);
    return 1;
  }
  if (values.help === true) {
    logger.log(USAGE);
    return 0;
  }
  const [root] = positionals;
  if (root === undefined || values.bind === undefined || positionals.length !== 1) {
    logger.error(`error: give one root and --bind\n${USAGE}`);
    return 1;
  }
  let bind: unknown;
  try {
    bind = JSON.parse(values.bind);
  } catch (e) {
    logger.error(`error: --bind is not JSON: ${e instanceof Error ? e.message : e}`);
    return 1;
  }
  if (bind === null || typeof bind !== "object" || Array.isArray(bind)) {
    logger.error("error: --bind must be a JSON object");
    return 1;
  }
  const registryPath = values.registry ?? DEFAULT_REGISTRY_PATH;
  if (!existsSync(registryPath)) {
    logger.error(`error: no registry at ${registryPath}`);
    return 1;
  }
  const registry = await openRegistry(
    registryPath,
    opts?.embeddings ? { embeddings: opts.embeddings } : {},
  );
  try {
    const r = await specializeRoot(registry, root, bind as Record<string, unknown>, {
      dryRun: values["dry-run"] === true,
    });
    if (values.json === true) {
      logger.log(JSON.stringify(r, null, 2));
      return 0;
    }
    logger.log(
      `${r.stored ? "stored" : "derived"} ${r.root}  ${r.name} (exported as ${r.exportName})`,
    );
    logger.log(
      `  nodes ${r.nodes.general} → ${r.nodes.specialized} (folded ${r.folded}, branches decided ${r.branches})`,
    );
    logger.log(
      `  closure ${r.closureAtoms.general} → ${r.closureAtoms.specialized} atoms, ${r.bytes.general} → ${r.bytes.specialized} bytes`,
    );
    logger.log(`  agreed with ${r.fromRoot.slice(0, 12)} on ${r.checked} inputs`);
    return 0;
  } catch (e) {
    if (e instanceof Refusal) {
      logger.error(`refused: ${e.message}`);
      return 2;
    }
    throw e;
  } finally {
    await registry.close();
  }
}

/**
 * The specializer `yakcc mcp` gives `yakcc_find_modules` (#2022 step 3, DEC-SPECIALIZE-001): when
 * a search decides a root with one argument fixed, the specialized root is derived, checked
 * against the general root and stored in the project's registry (`registryPath`, the project's by
 * default), and the answer names it. A refusal says why, and the answer keeps the general root
 * and the call to make. One registry is opened per call and closed after it.
 */
export function projectSpecializer(
  registryPath?: string,
  opts?: { readonly embeddings?: RegistryOptions["embeddings"] },
): (
  id: string,
  position: number,
  value: unknown,
) => Promise<
  | { root: string; exportName: string; bytes: { general: number; specialized: number } }
  | { refused: string }
> {
  return async (id, position, value) => {
    const { projectRegistryPath } = await import("@yakcc/registry");
    const path = registryPath ?? projectRegistryPath();
    if (!existsSync(path)) return { refused: "no project registry" };
    const registry = await openRegistry(
      path,
      opts?.embeddings ? { embeddings: opts.embeddings } : {},
    );
    try {
      const r = await specializeRoot(registry, id, { [String(position)]: value });
      return { root: r.root, exportName: r.exportName, bytes: r.bytes };
    } catch (e) {
      if (e instanceof Refusal) return { refused: e.message };
      throw e;
    } finally {
      await registry.close();
    }
  };
}
