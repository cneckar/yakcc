// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-HOOKS-CURSOR-INSTALL-001
// title: yakcc hooks cursor install — the MCP and rules files Cursor reads
// status: revised (#2793 P2, the steward on #1667 12-28 16:45; first decided WI-687)
// rationale:
//   The first version wrote a `hooks.yakcc` key in `.cursor/settings.json` and a marker file, a
//   stub "for when Cursor's API stabilises". Cursor never read either (lane:c's report, #1667
//   12-28 16:45). Cursor reads project MCP servers from `.cursor/mcp.json` and project rules from
//   `.cursor/rules/*.mdc` (docs.grok.com/build, 12-28). Those are written now
//   (DEC-CLI-AGENT-SETUP-001, `CURSOR_SETUP`), and the old stub is removed wherever it is found.
//   No hook is written: Cursor can read Claude Code's hooks, but none is shown to work for it in a
//   gate step yet.

import type { Logger } from "../index.js";
import { CURSOR_SETUP, agentInstall } from "../lib/agent-setup.js";

/** `yakcc hooks cursor install [--target <dir>] [--uninstall]`: see `agentInstall`. */
export function hooksCursorInstall(argv: readonly string[], logger: Logger): Promise<number> {
  return agentInstall(argv, logger, CURSOR_SETUP);
}
