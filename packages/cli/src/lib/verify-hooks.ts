// SPDX-License-Identifier: Apache-2.0
/**
 * `init` proves the hook commands it wrote (the steward's ruling of 12-23 17:45 on #1667).
 *
 * The published 0.8.0-alpha.0 wrote hooks as a bare `yakcc ...`, which a shell finds only after a
 * global install: after an `npx` install every hook exited 127 and Claude Code went on without it,
 * saying nothing. Before it reports success, `init` runs each command it wrote once, as the IDE
 * will: through the platform's shell, with the user's PATH, in the project. HOOK_CHECK_ENV makes
 * the hook exit 0 at once, so the check records nothing; what it proves is that the shell finds
 * and starts the pinned version.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { CLI_PACKAGE, HOOK_CHECK_ENV } from "./hook-command.js";

/** One written hook command and what running it showed. */
export interface HookCheck {
  readonly file: string;
  readonly command: string;
  readonly ok: boolean;
  /** Why it failed: the exit and the end of what it printed. Empty when it ran. */
  readonly why: string;
  /**
   * Set when the command ran only through its fallback: the launcher (`node .yakcc/hook.mjs …`)
   * did not, and why. The hook works, at npx's cost per call.
   */
  readonly fellBack?: string;
}

/** Runs one command as an IDE runs a hook; returns its exit and output. */
export type HookRunner = (
  command: string,
  cwd: string,
) => { code: number | null; out: string; timedOut: boolean };

const runInShell: HookRunner = (command, cwd) => {
  const r = spawnSync(command, {
    cwd,
    shell: true,
    env: { ...process.env, [HOOK_CHECK_ENV]: "1" },
    input: "{}",
    encoding: "utf8",
    // The first `npx` of a version fetches it: 10 s measured; a slow network, more.
    timeout: 180_000,
  });
  return {
    code: r.status,
    out: `${r.stderr ?? ""}${r.stdout ?? ""}`,
    timedOut: r.error !== undefined && /ETIMEDOUT/.test(String(r.error)),
  };
};

const readJson = (path: string): Record<string, unknown> | null => {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/**
 * The commands of yakcc's own hook entries, per file, as `init` wrote them. With `ides`, only the
 * files of those agents: what this run wrote (the steward, #1667 01-02 05:45, item 6: an older
 * version's `.cursor/settings.json` was verified and named as this run's).
 */
export function writtenHookCommands(
  targetDir: string,
  ides?: readonly string[],
): { file: string; command: string }[] {
  const wants = (ide: string) => ides === undefined || ides.includes(ide);
  const out: { file: string; command: string }[] = [];
  const claude = readJson(join(targetDir, ".claude", "settings.json"));
  const hooks = (claude?.hooks ?? {}) as Record<
    string,
    { hooks?: { command?: unknown; _yakcc?: unknown }[] }[]
  >;
  for (const entries of Object.values(hooks))
    for (const entry of Array.isArray(entries) ? entries : [])
      for (const h of entry.hooks ?? [])
        if (typeof h._yakcc === "string" && typeof h.command === "string" && wants("claude-code"))
          out.push({ file: ".claude/settings.json", command: h.command });
  for (const dir of [".cursor", ".windsurf"]) {
    if (!wants(dir.slice(1))) continue;
    const settings = readJson(join(targetDir, dir, "settings.json"));
    const entry = (settings?.hooks as Record<string, { command?: unknown; _yakcc?: unknown }>)
      ?.yakcc;
    if (typeof entry?._yakcc === "string" && typeof entry.command === "string")
      out.push({ file: `${dir}/settings.json`, command: entry.command });
  }
  return out;
}

/**
 * The MCP entry `init` wrote, run with `registry check` in place of `mcp` (#2346, steward
 * 12-24 10:10): the same package, through the same shell, opening the registry as the server
 * will. `file` is `.mcp.json` for Claude Code, or the MCP file of an agent set up by its files
 * (`AgentSetup.mcpFile`, #2793 P2). null when there is no yakcc entry ending in `mcp`.
 */
export function verifyMcpEntry(
  targetDir: string,
  run: HookRunner = runInShell,
  file = ".mcp.json",
): { command: string; ok: boolean; said: string } | null {
  const servers = (readJson(join(targetDir, file))?.mcpServers ?? {}) as Record<
    string,
    { command?: unknown; args?: unknown }
  >;
  const entry = servers.yakcc;
  const args = Array.isArray(entry?.args) ? entry.args : [];
  if (typeof entry?.command !== "string" || args.at(-1) !== "mcp") return null;
  if (!args.every((a): a is string => typeof a === "string" && /^[\w@./:=+-]+$/.test(a)))
    return null;
  const command = [entry.command, ...args.slice(0, -1), "registry", "check"].join(" ");
  const r = run(command, targetDir);
  const lines = r.out.trim().split("\n");
  return r.code === 0
    ? { command, ok: true, said: lines.find((l) => l.startsWith("registry opened:")) ?? "" }
    : {
        command,
        ok: false,
        said: r.timedOut
          ? "did not finish in 180 s"
          : `exited ${r.code}: ${lines.slice(-2).join(" ").slice(0, 300)}`,
      };
}

/**
 * Whether the project has this version of the CLI installed: the first `node_modules/@yakcc/cli`
 * from the project up, where the launcher's lookup finds it.
 */
function pinInstalled(targetDir: string): boolean {
  for (let dir = resolve(targetDir); ; dir = dirname(dir)) {
    const manifest = join(dir, "node_modules", "@yakcc", "cli", "package.json");
    if (existsSync(manifest)) {
      try {
        return (
          (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version ===
          pkg.version
        );
      } catch {
        return false;
      }
    }
    if (dirname(dir) === dir) return false;
  }
}

/**
 * Asks the registry once for the pinned version, while `init` is online, so that the written
 * commands' `npx --prefer-offline` finds it in npm's cache later, with or without a network
 * (#1667, steward 12-24 17:40). Plain `npx -y` revalidates npm's cached listing of the package;
 * `--prefer-offline` does not, and npm does not ask again when a cached listing lacks the version
 * (pacote's "add ETARGET … revalidation" note), so a listing cached before this version was
 * published would refuse the pin. Skipped when the project has this version installed: the
 * launcher runs it, and npx answers from node_modules. Its result is not reported; the checks
 * after it say what does not run. Returns the command it ran, or null.
 */
export function refreshNpxPin(targetDir: string, run: HookRunner = runInShell): string | null {
  if (pinInstalled(targetDir)) return null;
  const command = `npx -y ${CLI_PACKAGE} --version`;
  run(command, targetDir);
  return command;
}

/** Runs each written hook command once, as the IDE will, and says which ran. */
export function verifyHooks(
  targetDir: string,
  run: HookRunner = runInShell,
  ides?: readonly string[],
): HookCheck[] {
  const seen = new Map<string, Omit<HookCheck, "file">>();
  return writtenHookCommands(targetDir, ides).map(({ file, command }) => {
    let result = seen.get(command);
    if (result === undefined) {
      const why = (r: ReturnType<HookRunner>) =>
        r.timedOut
          ? "did not finish in 180 s"
          : `exited ${r.code}: ${r.out.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`;
      // The launcher alone first (the part before ` || `), so a fallback to npx is said, not hidden.
      const first = command.split(" || ")[0] as string;
      const launched = first !== command ? run(first, targetDir) : null;
      if (launched !== null && launched.code === 0) result = { command, ok: true, why: "" };
      else {
        const r = run(command, targetDir);
        result =
          r.code !== 0
            ? { command, ok: false, why: why(r) }
            : launched !== null
              ? { command, ok: true, why: "", fellBack: why(launched) }
              : { command, ok: true, why: "" };
      }
      seen.set(command, result);
    }
    return { file, ...result };
  });
}

/**
 * yakcc's files for agents this run did not set up: another version's, or an earlier `init --ide`'s
 * (#1667 01-02 05:45, item 6). The owner's machine had `.cursor/settings.json` calling bare
 * `yakcc hook-intercept`, `.cursor/yakcc-cursor-hook.json`, `~/.config/cline/yakcc-cline-hook.json`
 * and `~/.continue/yakcc-continue-hook.json` from an older `init`. Each is named with its agent, so
 * `uninstall --ide <agents>` removes them. Paths under the home are written `~/…`.
 */
export function leftoverHookFiles(
  targetDir: string,
  home: string,
  installed: readonly string[],
): { ide: string; file: string }[] {
  const out: { ide: string; file: string }[] = [];
  const add = (ide: string, path: string, shown: string) => {
    if (!installed.includes(ide) && existsSync(path)) out.push({ ide, file: shown });
  };
  for (const ide of ["cursor", "windsurf"]) {
    const settings = readJson(join(targetDir, `.${ide}`, "settings.json"));
    const entry = (settings?.hooks as Record<string, { _yakcc?: unknown }> | undefined)?.yakcc;
    if (typeof entry?._yakcc === "string" && !installed.includes(ide))
      out.push({ ide, file: `.${ide}/settings.json` });
    add(
      ide,
      join(targetDir, `.${ide}`, `yakcc-${ide}-hook.json`),
      `.${ide}/yakcc-${ide}-hook.json`,
    );
  }
  add(
    "cline",
    join(home, ".config", "cline", "yakcc-cline-hook.json"),
    "~/.config/cline/yakcc-cline-hook.json",
  );
  add(
    "continue",
    join(home, ".continue", "yakcc-continue-hook.json"),
    "~/.continue/yakcc-continue-hook.json",
  );
  return out;
}
