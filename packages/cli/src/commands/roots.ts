// SPDX-License-Identifier: MIT
//
// roots.ts — `yakcc roots [<package>]`: the root catalog of shaved packages (#1657, #1309).
//
// Lists the definitions `yakcc shave <dir>` named (DEC-SHAVE-ROOT-NAMES-001): exported first, then
// by closure size, each with the graph root of its atom when one was stored, and the first line of
// its rendered name. `--all` includes unexported definitions; `--full` prints the whole rendered
// name.

import { parseArgs } from "node:util";
import { type RegistryOptions, openRegistry } from "@yakcc/registry";
import type { Logger } from "../index.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

export async function roots(
  argv: readonly string[],
  logger: Logger,
  opts?: { readonly embeddings?: RegistryOptions["embeddings"] },
): Promise<number> {
  let values: { registry?: string; all?: boolean; full?: boolean; help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: {
        registry: { type: "string", short: "r" },
        all: { type: "boolean", default: false },
        full: { type: "boolean", default: false },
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
      "Usage: yakcc roots [<package>] [--registry <p>] [--all] [--full]\n  List the root catalog of shaved packages: exported definitions first, largest first.\n  --all: include unexported definitions. --full: print each whole rendered name.",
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
      logger.log(
        `${root}  ${lines[0]}  (closure ${r.closureSize}, ${r.closureChars} chars)${pkg === undefined ? `  [${r.pkg}]` : ""}`,
      );
      if (values.full === true) for (const l of lines.slice(1)) logger.log(`              ${l}`);
    }
    return 0;
  } finally {
    await registry.close();
  }
}
