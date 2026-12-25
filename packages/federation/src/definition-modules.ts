// SPDX-License-Identifier: Apache-2.0
// Which module record a definition's graph names (#2306), read the same way by the push to the
// commons and by `federation serve` for a mirror: the claim a receiver checks at check 5 and keeps
// (DEC-DUC-TRUST-MODEL-001, `duc_module_claims`).
import type { SpecYak } from "@yakcc/contracts";
import { BASE_SETS, closureOf, unpackGraph } from "@yakcc/duc";
import type { DucImplementationRow, Registry } from "@yakcc/registry";
import { sharedImplementationOf } from "./duc-receive.js";
import { type ModuleRecord, type SharedImplementation, moduleProvides } from "./duc-submission.js";

/** The registry's JavaScript module records, read once, by what a definition is found by. */
export interface DefinitionModules {
  /** Each record by its id, with its root. */
  readonly records: ReadonlyMap<string, { readonly root: string; readonly record: ModuleRecord }>;
  /** Every statement of every record, as `specHash|identity`: these need no claim. */
  readonly statements: ReadonlySet<string>;
  /** The record whose statement has a graph, by the graph's identity; the first record wins. */
  readonly byIdentity: ReadonlyMap<string, ModuleRecord>;
  /** The catalog files (`pkg/file`) that name a graph root. */
  readonly filesOf: ReadonlyMap<string, readonly string[]>;
  /** The same files, by the identity of the graph each names (a root under another link set). */
  readonly filesOfIdentity: ReadonlyMap<string, readonly string[]>;
}

export async function readDefinitionModules(registry: Registry): Promise<DefinitionModules> {
  const records = new Map<string, { root: string; record: ModuleRecord }>();
  const statements = new Set<string>();
  const byIdentity = new Map<string, ModuleRecord>();
  for (const row of await registry.listDucModules()) {
    const record = JSON.parse(row.record) as ModuleRecord;
    for (const st of record.statements) statements.add(`${st.specHash}|${st.identity}`);
    // A raised unit's record is not a JavaScript module (DEC-DUC-C-UNIT-RECORD-001).
    if (record.kind === "c-unit") continue;
    records.set(record.id, { root: row.moduleRoot, record });
    for (const st of record.statements)
      if (!byIdentity.has(st.identity)) byIdentity.set(st.identity, record);
  }
  const filesOf = new Map<string, string[]>();
  for (const n of await registry.listRootNames())
    if (n.graphRoot !== null)
      filesOf.set(n.graphRoot, [...(filesOf.get(n.graphRoot) ?? []), `${n.pkg}/${n.file}`]);
  const filesOfIdentity = new Map<string, string[]>();
  for (const [root, files] of filesOf)
    for (const row of await registry.findDucImplementationsByRoot(root))
      filesOfIdentity.set(row.graphIdentity, [
        ...(filesOfIdentity.get(row.graphIdentity) ?? []),
        ...files,
      ]);
  return { records, statements, byIdentity, filesOf, filesOfIdentity };
}

/**
 * The module a definition's graph names, or undefined when it is one of a record's statements
 * (which needs no claim) or no record is found. A root's or a callee's own graph is lifted from its
 * typed source, so it is not its statement's graph: it names the module of its catalog file. A file
 * function (DEC-SHAVE-FILE-FUNCTIONS-001) has no catalog row but is its statement's graph under
 * another contract: it names the module whose statement has its identity. A graph stored again
 * under another contract and other links (util's `formatValue`, under the contract its doc comment
 * gives) has a root of its own and no row, but is the catalog root's graph: it names that row's
 * module (#2306). Last, a claim the row already carries, when that record is here. A name is only
 * a claim: the receiver checks the graph against the named record at check 5.
 */
export function definitionModule(
  dm: DefinitionModules,
  impl: Pick<SharedImplementation, "specHash" | "identity" | "root" | "module">,
): string | undefined {
  if (dm.statements.has(`${impl.specHash}|${impl.identity}`)) return undefined;
  return (
    (dm.filesOf.get(impl.root) ?? []).find((f) => dm.records.has(f)) ??
    dm.byIdentity.get(impl.identity)?.id ??
    (dm.filesOfIdentity.get(impl.identity) ?? []).find((f) => dm.records.has(f)) ??
    (impl.module !== undefined && dm.records.has(impl.module) ? impl.module : undefined)
  );
}

/**
 * A block of a shave that its links do not close (DEC-SERVE-SHAREABLE-001) is still not a fragment
 * when its graph is one of a module's statements, found by identity only, and every name it leaves
 * unlinked is one that module provides: it is that statement's graph under the block's contract,
 * as a file function is (#2306: diff's `diffWordsWithSpace`, `return exports.wordsWithSpaceDiff…`).
 * It is shared naming that module, so the receiver checks it in the module's context. A real
 * fragment (a loop body reading its function's locals) is no module's statement and stays back.
 * Whether what it links to can be had is the caller's to decide.
 */
export function moduleClosedBlock(
  dm: DefinitionModules,
  row: DucImplementationRow,
  spec: SpecYak,
): SharedImplementation | undefined {
  const record = dm.byIdentity.get(row.graphIdentity);
  if (record === undefined) return undefined;
  const impl = sharedImplementationOf(row, spec);
  try {
    const graph = unpackGraph({
      formatVersion: row.formatVersion,
      structure: row.structure,
      links: row.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
    });
    const { unlinked } = closureOf(graph, { linked: new Set(row.links.map((l) => l.symbol)) });
    const base = BASE_SETS.find(
      (b) => b.target === impl.baseSet.target && b.version === impl.baseSet.version,
    );
    if (base === undefined) return undefined;
    const provided = moduleProvides(record, graph, base);
    if (!unlinked.every((n) => provided.has(n))) return undefined;
  } catch {
    return undefined;
  }
  return { ...impl, module: record.id };
}
