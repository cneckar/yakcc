// SPDX-License-Identifier: Apache-2.0
/**
 * The tools a client loads upfront (#1854). Claude Code defers MCP tools behind ToolSearch, so a
 * session that reuses a module spent a turn loading the tool before calling it (B18 r1854t: every
 * fetching session's first call was ToolSearch). These two are the ones every reuse calls; the
 * rest stay deferred. `anthropic/alwaysLoad` is Claude Code's per-tool marker; other clients
 * ignore `_meta`.
 */
export const ALWAYS_LOADED: ReadonlySet<string> = new Set([
  "yakcc_lookup",
  "yakcc_find_modules",
  "yakcc_get_module",
]);

/**
 * The compact surface (#2347, DEC-MCP-LOOKUP-001): the lookup and the fetch. Each listed tool costs
 * tokens on every request (step 0: 16 tools, 1,576 tokens; these two, 809). The default since
 * the second change on #2347, together with the rules (revision 9) that name only these two.
 */
export const COMPACT_TOOLS: ReadonlySet<string> = new Set(["yakcc_lookup", "yakcc_get_module"]);

/** The default before #2347, served with `--tools legacy`: every tool but the lookup. */
export const LEGACY_EXCLUDED: ReadonlySet<string> = new Set(["yakcc_lookup"]);

/**
 * The tools to serve: unset, "" or "compact" (the default: the lookup and the fetch), "all"
 * (every one, find_modules and resolve included as aliases), "legacy" (the default before
 * #2347), or a comma list of names.
 */
export function servedTools<T extends { name: string }>(
  tools: readonly T[],
  which: string | undefined = process.env.YAKCC_MCP_TOOLS,
): T[] {
  const w = which?.trim();
  if (w === "all") return [...tools];
  if (w === "legacy") return tools.filter((t) => !LEGACY_EXCLUDED.has(t.name));
  const names =
    w === undefined || w === "" || w === "default" || w === "compact"
      ? COMPACT_TOOLS
      : new Set(
          (w as string)
            .split(",")
            .map((n) => n.trim())
            .filter(Boolean)
            .map((n) => (n.startsWith("yakcc_") ? n : `yakcc_${n}`)),
        );
  return tools.filter((t) => names.has(t.name));
}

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
