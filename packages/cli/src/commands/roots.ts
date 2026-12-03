// SPDX-License-Identifier: MIT
//
// roots.ts — `yakcc roots [<package>]`: the root catalog of shaved packages (#1657, #1309).
//
// Lists the definitions `yakcc shave <dir>` named (DEC-SHAVE-ROOT-NAMES-001): exported first, then
// by closure size, each with the graph root of its atom when one was stored, and the first line of
// its rendered name, and the holes of its closure: names no link reaches and links to contracts with
// no stored implementation, which `yakcc emit` would refuse. `--all` includes unexported
// definitions; `--full` prints the whole rendered name.

import { parseArgs } from "node:util";
import { closureOf, declaredNamesOf, requireSpecifiers, unpackGraph } from "@yakcc/duc";
import { type RegistryOptions, openRegistry } from "@yakcc/registry";
import type { Logger } from "../index.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

export async function roots(
  argv: readonly string[],
  logger: Logger,
  opts?: { readonly embeddings?: RegistryOptions["embeddings"] },
): Promise<number> {
  let values: {
    registry?: string;
    all?: boolean;
    full?: boolean;
    emit?: string;
    help?: boolean;
  };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        registry: { type: "string", short: "r" },
        all: { type: "boolean", default: false },
        full: { type: "boolean", default: false },
        emit: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (err) {
    logger.error(`error: ${(err as Error).message}`);
    return 1;
  }
  if (values.help === true) {
    logger.log(
      "Usage: yakcc roots [<package>] [--registry <p>] [--all] [--full] [--emit <file#name>]\n  List the root catalog of shaved packages: exported definitions first, largest first.\n  --all: include unexported definitions. --full: print each whole rendered name.\n  --emit: print a root's TypeScript, written from its graph, and the roots its links reach.",
    );
    return 0;
  }
  const pkg = positionals[0];
  let registry: Awaited<ReturnType<typeof openRegistry>>;
  try {
    registry = await openRegistry(
      values.registry ?? DEFAULT_REGISTRY_PATH,
      opts?.embeddings !== undefined ? { embeddings: opts.embeddings } : undefined,
    );
  } catch (err) {
    logger.error(`error: failed to open registry: ${String(err)}`);
    return 1;
  }
  try {
    if (values.emit !== undefined) return await emitRoot(registry, pkg, values.emit, logger);
    const rows = (await registry.listRootNames(pkg)).filter(
      (r) => values.all === true || r.exported,
    );
    if (rows.length === 0) {
      logger.log(
        pkg === undefined
          ? "No roots: shave a package or project directory with `yakcc shave <dir>` first."
          : `No roots for ${pkg}.`,
      );
      return pkg === undefined ? 0 : 1;
    }
    for (const r of rows) {
      const lines = r.rendered.split("\n");
      const root = r.graphRoot !== null ? r.graphRoot.slice(0, 12) : "—".padEnd(12);
      const holes = r.graphRoot !== null ? await closureHoles(registry, r.graphRoot) : [];
      logger.log(
        `${root}  ${lines[0]}  (closure ${r.closureSize}, ${r.closureChars} chars${holes.length > 0 ? `; holes: ${holes.join(", ")}` : ""})${pkg === undefined ? `  [${r.pkg}]` : ""}`,
      );
      if (values.full === true) for (const l of lines.slice(1)) logger.log(`              ${l}`);
    }
    return 0;
  } finally {
    await registry.close();
  }
}

/** A stored module record (DEC-SHAVE-MODULE-ATOMS-001, #1290), as the shave writes it. */
interface StoredModule {
  readonly id: string;
  readonly statements: readonly { readonly specHash: string; readonly identity: string }[];
  readonly requires?: Readonly<Record<string, string>>;
}

/**
 * The holes of a root's closure, following its stored links (#1657): a name its graph or a graph it
 * reaches neither links nor has as a primitive or leaf, and a link to a contract with no stored
 * implementation (`name → <spec>`). A module's atom (DEC-SHAVE-MODULE-ATOMS-001) has its own
 * `module` and `exports`, and `require` when its record resolves every specifier it calls it with;
 * the modules it requires are followed. Sorted; empty when the closure is whole.
 */
export async function closureHoles(
  registry: Awaited<ReturnType<typeof openRegistry>>,
  graphRoot: string,
): Promise<string[]> {
  const first = (await registry.findDucImplementationsByRoot(graphRoot))[0];
  if (first === undefined) return [`(graph ${graphRoot.slice(0, 12)} not stored)`];
  type Impl = NonNullable<Awaited<ReturnType<typeof registry.getDucImplementation>>>;
  // The module records, by the statement atom each holds, and by id.
  const records: StoredModule[] = (await registry.listDucModules()).flatMap((m) => {
    try {
      return [JSON.parse(m.record) as StoredModule];
    } catch {
      return [];
    }
  });
  const recordOf = (spec: string, identity: string): StoredModule | undefined =>
    records.find((r) =>
      r.statements.some((st) => st.specHash === spec && st.identity === identity),
    );
  const byId = new Map(records.map((r) => [r.id, r]));
  const holes = new Set<string>();
  const seen = new Set<string>();
  const graphOf = (impl: Impl) =>
    unpackGraph({
      formatVersion: impl.formatVersion,
      structure: impl.structure,
      // A stored link's reason is one the store wrote: a diamond reason.
      links: impl.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
    });
  // A contract's implementation as `yakcc emit` chooses it (collectClosure): in root order, the
  // first with no unlinked name, else the first; or the one of a module record's statement.
  const implOf = async (spec: string, identity?: string): Promise<Impl | null> => {
    const impls: Impl[] = [];
    for (const root of [...(await registry.listDucImplementations(spec))].sort()) {
      const impl = await registry.getDucImplementation(spec, root);
      if (impl !== null && (identity === undefined || impl.graphIdentity === identity))
        impls.push(impl);
    }
    const closed = impls.find(
      (i) =>
        closureOf(graphOf(i), { linked: new Set(i.links.map((l) => l.symbol)) }).unlinked.length ===
        0,
    );
    return closed ?? impls[0] ?? null;
  };
  const visit = async (impl: Impl): Promise<void> => {
    if (seen.has(impl.graphRoot)) return;
    seen.add(impl.graphRoot);
    const graph = graphOf(impl);
    const linked = new Set(impl.links.map((l) => l.symbol));
    const own = new Set<string>();
    const record =
      declaredNamesOf(graph) !== undefined
        ? recordOf(impl.specHash, impl.graphIdentity)
        : undefined;
    if (record !== undefined) {
      own.add("module").add("exports");
      const specifiers = requireSpecifiers(graph);
      const required = specifiers.map((sp) =>
        sp === null ? undefined : byId.get(record.requires?.[sp] ?? ""),
      );
      if (required.every((r) => r !== undefined)) own.add("require");
      for (const r of required)
        for (const st of r?.statements ?? []) {
          const next = await implOf(st.specHash, st.identity);
          if (next === null) holes.add(`${r?.id} → ${st.specHash.slice(0, 12)}`);
          else await visit(next);
        }
    }
    for (const u of closureOf(graph, { linked }).unlinked) if (!own.has(u)) holes.add(u);
    for (const l of impl.links) {
      if (l.spec === impl.specHash) continue;
      const next = await implOf(l.spec);
      if (next === null) holes.add(`${l.symbol} → ${l.spec.slice(0, 12)}`);
      else await visit(next);
    }
  };
  await visit(first);
  return [...holes].sort();
}

/**
 * A root's TypeScript (DEC-SHAVE-ROOT-GRAPHS-001): its own graph's lowering, then each root its links
 * reach, by contract, callees first. A link to a contract with no implementation is listed, not
 * written.
 */
async function emitRoot(
  registry: Awaited<ReturnType<typeof openRegistry>>,
  pkg: string | undefined,
  id: string,
  logger: Logger,
): Promise<number> {
  if (pkg === undefined) {
    logger.error("error: --emit needs the package: yakcc roots <package> --emit <file#name>");
    return 1;
  }
  const row = (await registry.listRootNames(pkg)).find((r) => r.id === id);
  if (row === undefined || row.graphRoot === null) {
    logger.error(`error: ${pkg} has no root ${id} with a graph`);
    return 1;
  }
  const first = (await registry.findDucImplementationsByRoot(row.graphRoot))[0] ?? null;
  if (first === null) {
    logger.error(`error: the graph ${row.graphRoot} of ${id} is not stored`);
    return 1;
  }
  const order: string[] = [];
  const texts = new Map<string, string>();
  const unresolved = new Set<string>();
  const seen = new Set<string>();
  type Impl = NonNullable<Awaited<ReturnType<typeof registry.getDucImplementation>>>;
  const visit = async (impl: Impl, name: string): Promise<void> => {
    if (seen.has(impl.graphRoot)) return;
    seen.add(impl.graphRoot);
    for (const l of impl.links) {
      const roots = await registry.listDucImplementations(l.spec);
      const next =
        roots[0] !== undefined ? await registry.getDucImplementation(l.spec, roots[0]) : null;
      if (next === null) unresolved.add(`${l.symbol} → ${l.spec.slice(0, 12)}`);
      else await visit(next, l.symbol);
    }
    order.push(impl.graphRoot);
    texts.set(
      impl.graphRoot,
      `// ${name}: graph ${impl.graphRoot}, contract ${impl.specHash}\n${impl.tsCache ?? "// (no TypeScript lowering)"}`,
    );
  };
  await visit(first, row.name);
  for (const r of order) logger.log(texts.get(r) as string);
  if (unresolved.size > 0) logger.log(`// unresolved links: ${[...unresolved].sort().join(", ")}`);
  return 0;
}
