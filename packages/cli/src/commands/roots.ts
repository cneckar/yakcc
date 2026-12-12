// SPDX-License-Identifier: Apache-2.0
//
// roots.ts — `yakcc roots [<package>]`: the root catalog of shaved packages (#1657, #1309).
//
// Lists the definitions `yakcc shave <dir>` named (DEC-SHAVE-ROOT-NAMES-001): exported first, then
// by closure size, each with the graph root of its atom when one was stored, and the first line of
// its rendered name, and the holes of its closure: names no link reaches and links to contracts with
// no stored implementation, which `yakcc emit` would refuse. `--all` includes unexported
// definitions; `--full` prints the whole rendered name.

import { parseArgs } from "node:util";
import { ClosureHolesError, collectClosure } from "@yakcc/compile";
import { emitTypeScript, unpackGraph } from "@yakcc/duc";
import { type DucImplementationRow, type RegistryOptions, openRegistry } from "@yakcc/registry";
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
    json?: boolean;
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
        json: { type: "boolean", default: false },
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
      "Usage: yakcc roots [<package>] [--registry <p>] [--all] [--full] [--json] [--emit <file#name>]\n  List the root catalog of shaved packages: exported definitions first, largest first.\n  --all: include unexported definitions. --full: print each whole rendered name.\n  --json: each root's package, id, name and whole graph root, as JSON.\n  --emit: print a root's TypeScript, written from its graph, and the roots its links reach.",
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
    // Machine-readable (#1694): each root whole, as `yakcc_check_duplicates`' `root` takes it.
    if (values.json === true) {
      logger.log(
        JSON.stringify(
          rows.map((r) => ({
            pkg: r.pkg,
            id: r.id,
            name: r.name,
            exported: r.exported,
            graphRoot: r.graphRoot,
          })),
          null,
          2,
        ),
      );
      return 0;
    }
    // Every root's closure is collected to list its holes; they share most atoms, the catalog and
    // the module records, so each is read once for the listing (2026-12-12: yakcc's seed, 400 s).
    const view = readOnce(registry);
    for (const r of rows) {
      const lines = r.rendered.split("\n");
      const root = r.graphRoot !== null ? r.graphRoot.slice(0, 12) : "—".padEnd(12);
      const holes =
        r.graphRoot !== null ? await closureHoles(view, r.graphRoot, `${r.pkg}/${r.file}`) : [];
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

/** The registry reads a closure makes, each answered once: for a command that only reads. */
const READS = new Set([
  "listRootNames",
  "listDucModules",
  "listDucImplementations",
  "getDucImplementation",
  "getDucContract",
  "getBlock",
  "findDucImplementationsByRoot",
  "getDucModule",
]);

function readOnce<R extends object>(registry: R): R {
  const answers = new Map<string, unknown>();
  return new Proxy(registry, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function" || typeof property !== "string" || !READS.has(property))
        return typeof value === "function" ? value.bind(target) : value;
      return (...args: unknown[]) => {
        const key = `${property}\u0000${JSON.stringify(args)}`;
        if (!answers.has(key)) answers.set(key, value.apply(target, args));
        return answers.get(key);
      };
    },
  });
}

/**
 * The holes of a root's closure (#1657): what `yakcc emit` would refuse, as its `collectClosure`
 * finds them, so the catalog and emit cannot disagree. A name no link reaches is listed as itself;
 * a link to a contract with no stored implementation as `name → <spec>`; a link to a module that
 * does not declare the name as `name (not declared by <spec>)`. Sorted; empty when the closure is
 * whole. A closure `collectClosure` cannot collect for another reason is one entry saying why.
 * `module` is the catalog row's (`<pkg>/<file>`): the definition in it (#1958).
 */
export async function closureHoles(
  registry: Awaited<ReturnType<typeof openRegistry>>,
  graphRoot: string,
  module?: string,
): Promise<string[]> {
  const first = (await registry.findDucImplementationsByRoot(graphRoot))[0];
  if (first === undefined) return [`(graph ${graphRoot.slice(0, 12)} not stored)`];
  try {
    await collectClosure(registry, [
      { specHash: first.specHash, graphRoot, ...(module !== undefined ? { module } : {}) },
    ]);
    return [];
  } catch (err) {
    if (!(err instanceof ClosureHolesError)) return [`(not collected: ${(err as Error).message})`];
    const holes = new Set<string>();
    for (const h of err.holes)
      holes.add(
        h.kind === "unlinked"
          ? h.symbol
          : h.kind === "unimplemented"
            ? `${h.symbol} → ${(h.spec ?? "").slice(0, 12)}`
            : `${h.symbol} (not declared by ${(h.spec ?? "").slice(0, 12)})`,
      );
    return [...holes].sort();
  }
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
      `// ${name}: graph ${impl.graphRoot}, contract ${impl.specHash}\n${impl.tsCache ?? typeScriptOf(impl)}`,
    );
  };
  await visit(first, row.name);
  for (const r of order) logger.log(texts.get(r) as string);
  if (unresolved.size > 0) logger.log(`// unresolved links: ${[...unresolved].sort().join(", ")}`);
  return 0;
}

/**
 * The TypeScript of an implementation stored without its cache: a graph too large to keep it
 * (TS_CACHE_MAX_NODES, llhttp's parser), emitted now; a comment when the emitter does not express it.
 */
function typeScriptOf(impl: DucImplementationRow): string {
  try {
    return emitTypeScript(
      unpackGraph({
        formatVersion: impl.formatVersion,
        structure: impl.structure,
        // A stored link's reason is one the store wrote: a diamond reason.
        links: impl.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
        ...(impl.annotations !== undefined && impl.annotations !== null
          ? { annotations: impl.annotations }
          : {}),
      }),
    );
  } catch {
    return "// (no TypeScript lowering)";
  }
}
