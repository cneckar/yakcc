// SPDX-License-Identifier: Apache-2.0
/**
 * @yakcc/mcp-registry — the stdio MCP server, as a function.
 *
 * All diagnostic output goes to stderr; stdout is reserved for the MCP wire
 * (DEC-MCP-STDERR-LOGGING-005).
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createHttpClient } from "./http-client.js";
import { TOOLS } from "./tools/index.js";

/** The server's version: keep it equal to this package's package.json. */
export const SERVER_VERSION = "0.0.2";

/**
 * Start the MCP server on stdio and resolve once it is connected. Stdout is the MCP wire from here
 * on: the caller must write nothing else to it.
 *
 * Exported so that `yakcc mcp` (the CLI, which bundles this package) can run the same server; the
 * `yakcc-mcp-registry` binary (index.ts) is a thin caller of it.
 */
export async function startServer(): Promise<void> {
  // exactOptionalPropertyTypes: omit baseUrl when env var is unset so
  // createHttpClient sees an absent key (not `undefined`) and falls back to
  // DEFAULT_REGISTRY_URL. DEC-MCP-FETCH-ONE-CLIENT-006.
  const httpOpts: { baseUrl?: string; timeoutMs: number } = { timeoutMs: 30_000 };
  const envUrl = process.env.YAKCC_REGISTRY_URL;
  if (envUrl !== undefined) {
    httpOpts.baseUrl = envUrl;
  }
  const http = createHttpClient(httpOpts);

  const server = new Server(
    { name: "@yakcc/mcp-registry", version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = TOOLS.find((t) => t.name === req.params.name);
    if (!tool) {
      return {
        content: [{ type: "text", text: `unknown tool: ${req.params.name}` }],
        isError: true,
      };
    }
    try {
      const content = await tool.handler(req.params.arguments ?? {}, http);
      return { content };
    } catch (err) {
      // Tool handlers must not throw — they map errors to content per
      // DEC-MCP-ERROR-AS-CONTENT-004. This catch is a fail-safe for unexpected
      // bugs in tool implementations.
      const msg = err instanceof Error ? err.message : String(err);
      // stderr ONLY — DEC-MCP-STDERR-LOGGING-005
      process.stderr.write(`[mcp-registry] tool ${req.params.name} threw: ${msg}\n`);
      return {
        content: [{ type: "text", text: `internal_error: ${msg}` }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr ONLY — DEC-MCP-STDERR-LOGGING-005
  process.stderr.write("[mcp-registry] ready\n");
}
