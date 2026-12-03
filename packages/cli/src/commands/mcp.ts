// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc mcp`: run the yakcc MCP server on stdio (#1653).
 *
 * This is the server `yakcc init` registers in a project's `.mcp.json`. It is the same server as
 * the `yakcc-mcp-registry` binary of `@yakcc/mcp-registry`, bundled into the CLI so that the one
 * package a user installs is enough: there is nothing else to publish or to fetch with npx.
 *
 * Stdout is the MCP wire. Nothing here, and nothing the CLI does before dispatching here, may
 * write to it; diagnostics go to stderr.
 */
import type { Logger } from "../index.js";

export async function mcp(argv: readonly string[], logger: Logger): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    logger.error("Usage: yakcc mcp\n\nRuns the yakcc MCP server on stdio, until stdin closes.");
    return 0;
  }
  const { startServer } = await import("@yakcc/mcp-registry/server");
  await startServer();
  // The transport keeps the process alive; resolve when the client goes away.
  await new Promise<void>((resolve) => {
    process.stdin.on("close", resolve);
    process.stdin.on("end", resolve);
  });
  return 0;
}
