// SPDX-License-Identifier: Apache-2.0
/**
 * The yakcc MCP server over stdio, as a function (#1653): the package's binary runs it, and so
 * does `yakcc mcp`, which is how `yakcc init` registers it. `@yakcc/mcp-registry` is not
 * published; `@yakcc/cli` bundles it, so the entry `init` writes starts without it.
 *
 * DEC-MCP-STDIO-TRANSPORT-002, DEC-MCP-STDERR-LOGGING-005 (stdout is the MCP wire),
 * DEC-MCP-ERROR-AS-CONTENT-004 and DEC-MCP-FETCH-ONE-CLIENT-006 apply as in index.ts.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createHttpClient } from "./http-client.js";
import { TOOLS } from "./tools/index.js";

/** The server's version: the package's (one authority, package.json). */
export const MCP_SERVER_VERSION = "0.0.2";

export interface StartMcpServerOptions {
  /** The name the server reports. */
  readonly name?: string;
  /** The version the server reports; the package's by default. */
  readonly version?: string;
}

/** Serve the yakcc tools over stdio until the client closes the stream. */
export async function startMcpServer(options: StartMcpServerOptions = {}): Promise<void> {
  // exactOptionalPropertyTypes: omit baseUrl when the variable is unset, so the client falls
  // back to DEFAULT_REGISTRY_URL (DEC-MCP-FETCH-ONE-CLIENT-006).
  const httpOpts: { baseUrl?: string; timeoutMs: number } = { timeoutMs: 30_000 };
  const envUrl = process.env.YAKCC_REGISTRY_URL;
  if (envUrl !== undefined) httpOpts.baseUrl = envUrl;
  const http = createHttpClient(httpOpts);

  const server = new Server(
    { name: options.name ?? "@yakcc/mcp-registry", version: options.version ?? MCP_SERVER_VERSION },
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
      // Tool handlers map errors to content (DEC-MCP-ERROR-AS-CONTENT-004); this is the
      // fail-safe for a bug in one.
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[mcp-registry] tool ${req.params.name} threw: ${msg}\n`);
      return {
        content: [{ type: "text", text: `internal_error: ${msg}` }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("[mcp-registry] ready\n");
}
