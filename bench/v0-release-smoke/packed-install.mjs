#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * The packed @yakcc/cli works out of the box (#1653). From the tarball `npm pack` makes, installed
 * into an empty project with nothing else:
 *   1. `yakcc init --ide claude-code` writes a working MCP entry, and the prompt into the project;
 *   2. an MCP client, started exactly as that entry says, lists the `yakcc_*` tools;
 *   3. after `yakcc seed`, `yakcc_resolve` returns a seeded atom;
 *   4. `yakcc uninstall --purge` returns the project to its starting tree.
 * Unlike smoke.mjs, a failure here exits 1: this is the gate the issue asks for.
 *
 * Expects `packages/cli` built for publishing (tsup, copy-seed-blocks, sync-publish-assets).
 * Usage: node bench/v0-release-smoke/packed-install.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cliDir = resolve(here, "..", "..", "packages", "cli");
const require = createRequire(join(cliDir, "package.json"));
// import() takes a URL: a Windows path (`D:\\...`) reads as the scheme `d:` (#2346).
const load = (spec) => import(pathToFileURL(require.resolve(spec)).href);
const { Client } = await load("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await load("@modelcontextprotocol/sdk/client/stdio.js");

const work = mkdtempSync(join(tmpdir(), "yakcc-packed-"));
const project = join(work, "project");
const home = join(work, "home");
mkdirSync(project);
mkdirSync(join(home, ".claude"), { recursive: true });
// A fresh install fetches its embedding model once (seed); the MCP client is air-gapped so that
// yakcc_resolve answers from the project's registry alone, not the commons.
const env = { ...process.env, HOME: home, USERPROFILE: home };
// On Windows npm and npx are .cmd shims, which only a shell runs (the macOS, Linux and Windows
// jobs all run this, #2346).
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, {
    cwd: project,
    env,
    encoding: "utf8",
    stdio: "pipe",
    shell: process.platform === "win32",
    ...opts,
  });

/** Every path under the project but node_modules and the npm files the install made. */
const tree = () => {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const key = relative(project, path);
      if (["node_modules", "package.json", "package-lock.json"].includes(key)) continue;
      out.push(
        statSync(path).isDirectory() ? `${key}/` : `${key} ${readFileSync(path, "utf8").length}`,
      );
      if (statSync(path).isDirectory()) walk(path);
    }
  };
  walk(project);
  return out;
};

const failures = [];
const check = (name, ok, detail = "") => {
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}\n`);
  if (!ok) failures.push(name);
};

const tarball = run("npm", ["pack", "--pack-destination", work], { cwd: cliDir })
  .trim()
  .split("\n")
  .at(-1);
run("npm", ["init", "-y"]);
run("npm", ["install", "--no-audit", "--no-fund", join(work, tarball)]);
const before = tree();

// --local: nothing is sent, and the embedding model can still be fetched. --airgapped fetches
// nothing (DEC-CLI-NETWORK-MODES-001), and this runs on a machine with an empty model cache.
run("npx", ["yakcc", "init", "--ide", "claude-code", "--local", "--no-seed"]);
const mcp = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
check(
  "init writes the MCP entry `npx -y @yakcc/cli mcp`",
  JSON.stringify(mcp?.args) === '["-y","@yakcc/cli","mcp"]',
);
check(
  "init copies the discovery prompt into the project",
  readFileSync(join(project, ".yakcc", "discovery-prompt.md"), "utf8").includes("yakcc_resolve"),
);
run("npx", ["yakcc", "seed"]);

const client = new Client({ name: "packed-install-smoke", version: "0" });
await client.connect(
  new StdioClientTransport({
    command: mcp.command,
    args: mcp.args,
    cwd: project,
    // The project is local, so the server asks no remote registry.
    env,
    stderr: "ignore",
  }),
);
const { tools } = await client.listTools();
const names = tools.map((t) => t.name);
check("an MCP client lists the yakcc tools", names.includes("yakcc_resolve"), names.join(", "));
const result = await client.callTool({
  name: "yakcc_resolve",
  arguments: { intent: { title: "parse an integer from a string", description: "smoke" } },
});
const body = JSON.parse(result.content?.[0]?.text ?? "{}");
check(
  "yakcc_resolve returns a seeded atom",
  (body.candidates?.length ?? 0) > 0,
  `${body.confidence_tier}, ${body.candidates?.length ?? 0} candidate(s)`,
);
await client.close();

run("npx", ["yakcc", "uninstall", "--purge"]);
const after = tree();
check(
  "uninstall --purge returns the project to its starting tree",
  JSON.stringify(after) === JSON.stringify(before),
  after.filter((p) => !before.includes(p)).join(", "),
);

process.exit(failures.length === 0 ? 0 : 1);
