#!/usr/bin/env node
/**
 * @yakcc/mcp-registry — stdio MCP server entry point.
 *
 * @decision DEC-MCP-STDIO-TRANSPORT-002
 * @title Use StdioServerTransport as the sole transport for the MCP server
 * @status decided (wi-944, bite 3)
 * @rationale
 *   The MCP server is invoked by LLM hosts (Claude Desktop, Cline, etc.) as a
 *   child process. Stdio is the canonical transport for that deployment model.
 *   No HTTP server, no port binding — this is a pure stdio subprocess.
 *
 * @decision DEC-MCP-BIN-ENTRY-007
 * @title Package entry point doubles as the CLI binary (yakcc-mcp-registry)
 * @status decided (wi-944, bite 3)
 * @rationale
 *   The shebang + package.json#bin wiring means `npx @yakcc/mcp-registry` works
 *   out of the box. The binary and the ESM module export are the same file because
 *   the package has exactly one public surface: "boot an MCP server".
 *   Sacred Practice #12: one authority per operational fact.
 *
 * @decision DEC-MCP-STDERR-LOGGING-005
 * @title All diagnostic output goes to stderr; stdout is reserved for MCP wire
 * @status decided (wi-944, bite 1)
 * @rationale
 *   The MCP stdio transport uses stdout as its wire. Any non-MCP bytes on stdout
 *   will corrupt the JSON-RPC framing. All process.stderr.write() calls here are
 *   intentional. Never use console.log() in this file or in tool handlers.
 *
 * Implements: yakcc#944
 * Tracks: yakforge#49
 */

import { startMcpServer } from "./server.js";

// Run as the package's binary (`yakcc-mcp-registry`); `yakcc mcp` calls startMcpServer itself.
startMcpServer().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[mcp-registry] fatal: ${msg}\n`);
  process.exit(1);
});

// Re-export public API surface for library consumers (importers, not binary runners).
export { createHttpClient, DEFAULT_REGISTRY_URL, HttpClient, HttpError } from "./http-client.js";
export type { HttpClientOpts } from "./http-client.js";
export { MCP_SERVER_VERSION, startMcpServer } from "./server.js";
