// SPDX-License-Identifier: Apache-2.0
// @decision DEC-CLI-HOOKS-WINDSURF-INSTALL-001
// title: yakcc hooks windsurf install — the MCP and rules files Windsurf (Devin Desktop) reads
// status: revised (#2793 P2, the steward on #1667 12-28 16:45; first decided WI-687-S3)
// rationale:
//   The first version wrote a `hooks.yakcc` key in `.windsurf/settings.json` and a marker file,
//   "a stub configuration that documents the intended wiring". Windsurf never read either, so a
//   project set up for it never saw yakcc (lane:c's report, #1667 12-28 16:45). Windsurf is now
//   Devin Desktop, and reads project MCP servers from `.devin/mcp_config.json` and project rules
//   from `.devin/rules/*.md` (docs.devin.ai/desktop, 12-28). Those are written now
//   (DEC-CLI-AGENT-SETUP-001, `WINDSURF_SETUP`), and the old stub is removed wherever it is found.
//   No hook is written: none is shown to work for this agent in a gate step yet.

import type { Logger } from "../index.js";
import { WINDSURF_SETUP, agentInstall } from "../lib/agent-setup.js";

/** `yakcc hooks windsurf install [--target <dir>] [--uninstall]`: see `agentInstall`. */
export function hooksWindsurfInstall(argv: readonly string[], logger: Logger): Promise<number> {
  return agentInstall(argv, logger, WINDSURF_SETUP);
}
