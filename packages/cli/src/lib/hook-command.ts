// SPDX-License-Identifier: Apache-2.0
import pkg from "../../package.json" with { type: "json" };
import { launchedCommand } from "./hook-launcher.js";

/**
 * The package `init` writes into a project's agent configuration: this version, pinned (the
 * steward's ruling of 12-23 17:45 on #1667).
 *
 * A hook runs in a shell with the user's PATH. A bare `yakcc` is found only after a global install,
 * so after the README's `npx @yakcc/cli init`, or a project-local install, every hook exited 127
 * and the IDE went on without it, saying nothing. The hooks and the MCP entry are run through npx,
 * which answers a project-local install of this version from node_modules and anything else from
 * its cache or the registry.
 *
 * Pinned, not floating: the files are committed, and an unpinned name would run whatever `latest`
 * is on each teammate's machine, so rules, hooks, registry and server could disagree inside one
 * project, and a publish would change every user's hooks. Upgrading is running a newer `init`,
 * which rewrites the pin.
 */
export const CLI_PACKAGE = `@yakcc/cli@${pkg.version}`;

/** The command an IDE's hook runs, as `init` writes it. */
export const hookCommand = (sub: string): string => launchedCommand(sub);

/**
 * Set in the environment of a hook command `init` runs to prove it (`yakcc init` verifies what it
 * wrote): the hook exits 0 at once, so the check shows the shell finds and starts this version
 * without recording a session, a search or a held write.
 */
export const HOOK_CHECK_ENV = "YAKCC_HOOK_CHECK";
