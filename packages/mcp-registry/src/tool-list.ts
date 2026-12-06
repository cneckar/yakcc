// SPDX-License-Identifier: Apache-2.0
/**
 * The tools a client loads upfront (#1854). Claude Code defers MCP tools behind ToolSearch, so a
 * session that reuses a module spent a turn loading the tool before calling it (B18 r1854t: every
 * fetching session's first call was ToolSearch). These two are the ones every reuse calls; the
 * rest stay deferred. `anthropic/alwaysLoad` is Claude Code's per-tool marker; other clients
 * ignore `_meta`.
 */
export const ALWAYS_LOADED: ReadonlySet<string> = new Set([
  "yakcc_find_modules",
  "yakcc_get_module",
]);

/** The tools/list entries. */
export function listedTools(
  tools: readonly { name: string; description: string; inputSchema: unknown }[],
) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    ...(ALWAYS_LOADED.has(t.name) ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
  }));
}
