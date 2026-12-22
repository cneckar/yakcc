// SPDX-License-Identifier: Apache-2.0
/**
 * The search call the hooks name (#2347): the one the MCP server serves. The server reads
 * YAKCC_MCP_TOOLS (@yakcc/mcp-registry selectTools): unset, "compact" or "all" serve
 * yakcc_lookup; "legacy" (the surface before #2347) serves yakcc_find_modules and not the lookup.
 * Naming yakcc_lookup on the legacy surface sent sessions to a tool they did not have: B18's
 * same-build control on legacy (#2347, 12-22) searched in 1 of 9 best-compatible-version
 * sessions, against 6 of 6 before the cards named the lookup.
 */
export function searchCall(env: NodeJS.ProcessEnv = process.env): string {
  return env.YAKCC_MCP_TOOLS?.trim().toLowerCase() === "legacy"
    ? "yakcc_find_modules({ spec: { need, examples } })"
    : "yakcc_lookup({ need, examples })";
}
