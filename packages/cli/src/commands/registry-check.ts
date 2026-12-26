// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc registry check [--path <p>]`: opens the project's registry as the MCP server does, and
 * says how many roots it holds, or why it could not be opened (#2346, steward 12-24 10:10).
 *
 * `init` runs it through the `.mcp.json` entry it wrote (`npx -y --prefer-offline @yakcc/cli@<v> registry check` in
 * place of `… mcp`), so a native module that did not install, which leaves the server unable to
 * search, is said at setup instead of being found by a session.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { openRegistry, projectRegistryPath } from "@yakcc/registry";
import type { Logger } from "../index.js";

export async function registryCheck(argv: readonly string[], logger: Logger): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: { path: { type: "string", short: "p" } },
    allowPositionals: false,
    strict: true,
  });
  const path = values.path !== undefined ? resolve(values.path) : projectRegistryPath();
  if (!existsSync(path)) {
    logger.error(`no registry at ${path}`);
    return 1;
  }
  let registry: Awaited<ReturnType<typeof openRegistry>>;
  try {
    registry = await openRegistry(path);
  } catch (err) {
    const reason = ((err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "").slice(
      0,
      300,
    );
    logger.error(`the registry at ${path} could not be opened (${reason})`);
    return 1;
  }
  try {
    const roots = await registry.listRootNames();
    logger.log(`registry opened: ${roots.length} roots at ${path}`);
    return 0;
  } catch (err) {
    logger.error(`the registry at ${path} opened but could not be read (${String(err)})`);
    return 1;
  } finally {
    await registry.close();
  }
}
