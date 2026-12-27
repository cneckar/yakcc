// SPDX-License-Identifier: Apache-2.0
//
// A package's root catalog and module records (#1657, #1309, #1871): every top-level definition
// named, its own graph lifted whole, each module stored whole with its record, and the catalog rows
// written. `yakcc shave <dir>` and `yakcc bootstrap` both write a package's catalog with this, so
// a seeded project has the catalog of yakcc's own packages that a shave of them would give.

import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { declarationsHash } from "@yakcc/contracts";
import type { DucImplementationRow, Registry, RootNameRow } from "@yakcc/registry";
import {
  type RootName,
  declaredDocs,
  declaredRecords,
  declaredSignatures,
  iifeModule,
  moduleImplementations,
  moduleLinkOf,
  namePackage,
  renderName,
  rootImplementations,
  runsStrict,
  sloppyContextOf,
  umdFactoryModule,
  withDeclaration,
} from "@yakcc/shave";
import type { ContractSurface } from "@yakcc/shave";
import { coveringAtom, packageName } from "./shave-dir.js";

/** An atom of a shave result: its range in the file and its block, when stored or matched. */
export interface ShavedAtom {
  readonly sourceRange: { readonly start: number; readonly end: number };
  readonly merkleRoot?: string | undefined;
}

/** What a package's catalog is made of, before its files are shaved. */
export interface PackagePlan {
  readonly root: string;
  readonly pkg: string;
  readonly names: readonly RootName[];
  readonly modules: ReturnType<typeof moduleImplementations>;
  /** Each exported root's signature as its package declares it (DEC-SHAVE-DECLARED-TYPES-001). */
  readonly declared: ReturnType<typeof declaredSignatures>;
}

/** The package at `root`, its TypeScript/JavaScript `files` (absolute paths): names and modules. */
export function planPackageCatalog(root: string, files: readonly string[]): PackagePlan {
  const pkg = packageName(root);
  const names = namePackage(root, files, pkg);
  // What the package declares of its roots: their own sources and the module statements that
  // define them are both lifted with it (DEC-SHAVE-DECLARED-TYPES-001).
  const declared = declaredSignatures(root, names);
  // Each module whole, an atom of its statements with its module record (DEC-SHAVE-MODULE-ATOMS-001).
  const modules = moduleImplementations(
    pkg,
    files.map((path) => ({
      file: relative(root, path),
      path,
      source: readFileSync(path, "utf8"),
    })),
    root,
    // Each top-level statement its own atom (#1958), when asked: off until emit reads such records.
    { split: process.env.YAKCC_SPLIT_MODULES === "1", declaredOf: (id) => declared.get(id) },
  );
  return { root, pkg, names, modules, declared };
}

/** Each name to what its module links it to; a name linked to nothing is left out (#2306). */
function linksTo(
  mod: PackagePlan["modules"][number],
  names: readonly string[],
): Map<string, string> {
  return new Map(
    names.flatMap((d) => {
      const to = moduleLinkOf(mod, d);
      return to !== undefined ? [[d, to] as const] : [];
    }),
  );
}

/**
 * The module-level names a file's atoms link to its module's atom: the names the module declares,
 * except its definitions', which link to their own atoms as a root's do (DEC-SHAVE-MODULE-ATOMS-001).
 */
export function moduleLinksOf(plan: PackagePlan, file: string): Map<string, string> | undefined {
  const rel = relative(plan.root, file);
  const mod = plan.modules.find((m) => m.file === rel);
  if (mod === undefined) return undefined;
  const defined = new Set(plan.names.filter((n) => n.file === rel).map((n) => n.name));
  return linksTo(
    mod,
    mod.declares.filter((d) => !defined.has(d)),
  );
}

/**
 * The file's own definitions its module declares, each to the module's atom (#1882): the link of a
 * reference that neither an atom of the plan nor a function stored whole declares.
 */
export function moduleFallbackLinksOf(
  plan: PackagePlan,
  file: string,
): Map<string, string> | undefined {
  const rel = relative(plan.root, file);
  const mod = plan.modules.find((m) => m.file === rel);
  if (mod === undefined) return undefined;
  const defined = new Set(plan.names.filter((n) => n.file === rel).map((n) => n.name));
  return linksTo(
    mod,
    mod.declares.filter((d) => defined.has(d)),
  );
}

/**
 * A root's catalog record: its name record, and `contract`, the contract its graph root is stored as
 * an implementation of for this root (#2437), which the emit names. Absent: the root has no graph.
 */
export function contractRecord(
  n: RootName,
  contract: string | undefined,
): RootName & { contract?: string } {
  return contract !== undefined ? { ...n, contract } : n;
}

export interface StoredCatalog {
  readonly rows: readonly RootNameRow[];
  readonly superseded: readonly { oldRoot: string; newRoot: string; pkg: string; id: string }[];
}

/**
 * Store the package's modules and root graphs, and write its catalog. `atomsOf` gives a file's
 * shaved atoms (absolute path): a definition that does not lift whole keeps the graph of the
 * smallest atom covering it.
 */
export async function storePackageCatalog(
  registry: Registry,
  plan: PackagePlan,
  atomsOf: (file: string) => readonly ShavedAtom[],
  /**
   * When the plan is some of the package's files (`yakcc shave <file>`, #2402): those files,
   * relative to its root. The catalog replaces only their rows and keeps the other files'.
   */
  only?: readonly string[],
): Promise<StoredCatalog> {
  const { root, pkg, names, modules } = plan;
  // Each file read once (#2128): a root's source is a slice of its file's text, and a slice keeps
  // the text it was cut from, so a read per root kept a copy of the file per root (rollup's 1 MB
  // node-entry.js, 611 roots: about a gigabyte).
  const texts = new Map<string, string>();
  const sourceOf = (n: RootName) => {
    const file = resolve(root, n.file);
    let text = texts.get(file);
    if (text === undefined) {
      text = readFileSync(file, "utf8");
      texts.set(file, text);
    }
    return text.slice(n.offset, n.end);
  };
  for (const m of modules) {
    // A split module stores its statements' atoms, which its record lists (#1958).
    for (const r of m.parts ?? [m.row]) await registry.storeDucImplementation(r);
    await registry.storeDucModule(m.record);
  }
  // Each root's own graph (DEC-SHAVE-ROOT-GRAPHS-001): the definition lifted whole, linked to the
  // roots it calls. A definition that does not lift whole keeps its covering atom's graph.
  const rootGraphs = new Map<string, string>();
  const rootRows = new Map<string, DucImplementationRow>();
  const declared = plan.declared;
  // What each exported root's declaration says of it for a reader (#1309): its rendered name, which
  // a session searches, reads it where the source says less.
  const docs = declaredDocs(root, names);
  for (const impl of rootImplementations(
    names.filter((n) => n.value !== true).map((n) => ({ name: n, source: sourceOf(n) })),
    modules,
    // A file with no module stored (one the lifter refused whole): whether it runs sloppy, read
    // from its text as CommonJS runs it, a wrapper unwrapped, and its bindings if so (#2348).
    (file) => {
      const text = texts.get(resolve(root, file)) ?? readFileSync(resolve(root, file), "utf8");
      const unwrapped = iifeModule(text) ?? umdFactoryModule(text) ?? text;
      return runsStrict(unwrapped, file) ? null : sloppyContextOf(unwrapped);
    },
    // Its signature as the package declares it (DEC-SHAVE-DECLARED-TYPES-001).
    (id) => declared.get(id),
  )) {
    await registry.storeDucImplementation(impl.row);
    rootGraphs.set(impl.id, impl.row.graphRoot);
    rootRows.set(impl.id, impl.row);
  }
  // The definition's stated contract (DEC-FINDINGS-PHASE2-001 §1): a root's own contract is named
  // from its intent and states no conditions; the `@requires`/`@ensures` are on the block shaved
  // for the definition. The root's graph is recorded as an implementation of that contract too, so
  // verify-l2 can check the root, with its links, against what its author stated. A later row than
  // the root's own, so a reader taking an implementation of the root first takes the same one.
  for (const n of names) {
    const row = rootRows.get(n.id);
    const atom = row && coveringAtom(atomsOf(resolve(root, n.file)), n.offset);
    if (row === undefined || atom?.merkleRoot === undefined || atom.sourceRange.end < n.end)
      continue;
    const block = await registry.getBlock(
      atom.merkleRoot as Parameters<typeof registry.getBlock>[0],
    );
    if (block === null || block.specHash === row.specHash || !statesConditions(block)) continue;
    await registry.storeDucImplementation({
      ...row,
      specHash: block.specHash,
      specCanonicalBytes: block.specCanonicalBytes,
      blockMerkleRoot: atom.merkleRoot,
      signature: null,
      createdAt: Date.now() + 1,
    });
  }
  // Each root's own contract (#2437): a graph root can implement several contracts (the root's, its
  // stated one, another package's with the same graph), so the catalog entry names the one that is
  // this root's, and the emit reads it from there, not from what else the registry holds.
  const rootContracts = new Map<string, string>();
  for (const [id, row] of rootRows) rootContracts.set(id, row.specHash);
  // An exported value's graph is its module's atom: the code that computes it (#1832).
  for (const n of names) {
    const mod = n.value === true ? modules.find((m) => m.file === n.file) : undefined;
    if (mod === undefined) continue;
    // Split: the statement that declares it, whose slice is what computes it (#1958).
    const spec = moduleLinkOf(mod, n.name);
    const part = (mod.parts ?? [mod.row]).find((r) => r.specHash === spec);
    if (part?.graphRoot !== undefined) {
      rootGraphs.set(n.id, part.graphRoot);
      rootContracts.set(n.id, part.specHash);
    }
  }
  // Each root's declarations record (DEC-CONTRACT-DECLARATIONS-001): stored beside its contract
  // once the receive check admits it, and named in the catalog entry by its hash, or the reason it
  // was refused, so an emit that needs it knows to refuse without it.
  const declarationsOf = new Map<
    string,
    { declarations: string } | { declarationsRefused: string }
  >();
  // A function root's contract surface: a declaration that names only TypeScript's own types is
  // recorded where it states something else, its parameters' names included (#1667 12-27 20:45).
  // Read from each root's own contract: a function's row, or the stored contract of a root a
  // module statement holds (an exported function expression, b2a's `btoau`).
  const specBytes = new Map<string, Uint8Array>();
  for (const [id, contract] of rootContracts) {
    const bytes = rootRows.get(id)?.specCanonicalBytes ?? (await registry.getDucContract(contract));
    if (bytes !== null && bytes !== undefined) specBytes.set(id, bytes);
  }
  const surfaceOf = (id: string): ContractSurface | undefined => {
    const bytes = specBytes.get(id);
    if (bytes === undefined) return undefined;
    try {
      const spec = JSON.parse(new TextDecoder().decode(bytes)) as {
        inputs?: { name?: string; type?: string; optional?: boolean; rest?: boolean }[];
        outputs?: { type?: string }[];
      };
      const inputs = spec.inputs ?? [];
      if (inputs.some((i) => typeof i.name !== "string" || typeof i.type !== "string"))
        return undefined;
      return {
        inputs: inputs.map((i) => ({
          name: i.name as string,
          type: i.type as string,
          optional: i.optional,
          rest: i.rest,
        })),
        output: spec.outputs?.[0]?.type ?? "void",
      };
    } catch {
      return undefined;
    }
  };
  for (const [id, r] of declaredRecords(root, names, surfaceOf)) {
    const contract = rootContracts.get(id);
    if (contract === undefined) continue;
    const refused =
      "refused" in r ? r.refused : await registry.storeDucDeclarations(contract, r.record);
    // A record written only because it differs from the contract leaves the root as it was when
    // the receive check refuses it: no record, and no refusal to name.
    if (refused !== undefined && "plain" in r) continue;
    const kept = refused === undefined ? await registry.getDucDeclarations(contract) : null;
    declarationsOf.set(
      id,
      kept !== null
        ? { declarations: declarationsHash(kept) }
        : { declarationsRefused: refused ?? "not stored" },
    );
  }
  const rows: RootNameRow[] = [];
  for (const n of names) {
    // A value whose module is not stored has no graph: a fragment's covers its declaration only.
    const atom =
      n.value === true ? undefined : coveringAtom(atomsOf(resolve(root, n.file)), n.offset);
    const block =
      !rootGraphs.has(n.id) && atom?.merkleRoot !== undefined
        ? await registry.getBlock(atom.merkleRoot as Parameters<typeof registry.getBlock>[0])
        : null;
    rows.push({
      pkg,
      id: n.id,
      name: n.name,
      file: n.file,
      exported: n.exported,
      graphRoot: rootGraphs.get(n.id) ?? block?.graphRoot ?? null,
      closureSize: n.closureSize,
      closureChars: n.closureChars,
      version: n.version,
      // The name record, with the root's own contract (#2437) where it has a graph, and what its
      // declaration says of it (#1309).
      record: JSON.stringify({
        ...contractRecord(
          withDeclaration(n, declared.get(n.id), docs.get(n.id)),
          rootContracts.get(n.id) ?? block?.specHash,
        ),
        ...declarationsOf.get(n.id),
      }),
      rendered: renderName(withDeclaration(n, declared.get(n.id), docs.get(n.id))),
      source: sourceOf(n),
    });
  }
  // Supersession (#1570): a root catalog entry whose graph root changed since the last shave of
  // this package from this directory (any version of it) keeps its old root addressable, marked as
  // replaced by the new one.
  const priorPkgs = new Set([
    pkg,
    ...((await registry.listSources?.()) ?? [])
      .filter((s) => s.rootPath === root)
      .map((s) => s.pkg),
  ]);
  const newRoots = new Map(rows.map((r) => [r.id, r.graphRoot]));
  const superseded: { oldRoot: string; newRoot: string; pkg: string; id: string }[] = [];
  for (const p of priorPkgs)
    for (const old of await registry.listRootNames(p)) {
      const now = newRoots.get(old.id);
      if (old.graphRoot && now && now !== old.graphRoot)
        superseded.push({ oldRoot: old.graphRoot, newRoot: now, pkg, id: old.id });
    }
  const replaced = new Set(only);
  const others =
    only !== undefined
      ? (await registry.listRootNames(pkg)).filter((r) => !replaced.has(r.file))
      : [];
  await registry.replaceRootNames(pkg, [...others, ...rows]);
  await registry.recordSuperseded?.(superseded);
  return { rows, superseded };
}

/** Whether a block's contract states a precondition or a postcondition. */
function statesConditions(block: { readonly specCanonicalBytes: Uint8Array }): boolean {
  try {
    const spec = JSON.parse(new TextDecoder().decode(block.specCanonicalBytes)) as {
      preconditions?: unknown[];
      postconditions?: unknown[];
    };
    return (spec.preconditions?.length ?? 0) + (spec.postconditions?.length ?? 0) > 0;
  } catch {
    return false;
  }
}
