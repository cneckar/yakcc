#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * The packed @yakcc/cli works out of the box (#1653). From the tarball `npm pack` makes, installed
 * into an empty project with nothing else:
 *   1. `yakcc init --ide claude-code` writes a working MCP entry, and the prompt into the project;
 *   2. an MCP client, started exactly as that entry says, lists the `yakcc_*` tools;
 *   3. `init` seeds the pinned starter pack, and `yakcc_lookup` (the default, compact surface,
 *      #2347) decides reuse of one of its atoms;
 *   4. `yakcc --version` is the packed build's, and `roots` and `emit` run: a small file shaved
 *      offline is listed as a root, and emits to TypeScript (#2346, exit criterion 1);
 *   5. `yakcc uninstall --purge` returns the project to its starting tree.
 * Unlike smoke.mjs, a failure here exits 1: this is the gate the issue asks for.
 *
 * Expects `packages/cli` built for publishing (tsup, copy-seed-blocks, sync-publish-assets).
 * Usage: node bench/v0-release-smoke/packed-install.mjs
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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
// yakcc_lookup answers from the project's registry alone, not the commons.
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

// --local: nothing is sent, and the embedding model and the seed can still be fetched. --airgapped
// fetches nothing (DEC-CLI-NETWORK-MODES-001), and this runs on a machine with empty caches. The
// seed is the pinned starter pack, 3.1 MB (#2346): what a user's first `init` downloads.
run("npx", ["yakcc", "init", "--ide", "claude-code", "--local"], { timeout: 600_000 });
const mcp = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
check(
  "init writes the MCP entry `npx -y @yakcc/cli mcp`",
  JSON.stringify(mcp?.args) === '["-y","@yakcc/cli","mcp"]',
);
check(
  "init copies the discovery prompt into the project",
  // Since the rules were cut to routing (#2356, #2347 change 2) the prompt names the compact
  // surface's lookup, not yakcc_resolve, which only YAKCC_MCP_TOOLS=all serves.
  readFileSync(join(project, ".yakcc", "discovery-prompt.md"), "utf8").includes("yakcc_lookup"),
);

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
// The surface a user gets by default (#2347 change 2): yakcc_lookup and yakcc_get_module.
check(
  "an MCP client lists the yakcc tools",
  names.includes("yakcc_lookup") && names.includes("yakcc_get_module"),
  names.join(", "),
);
// The README's first example (#2346): with examples, the lookup runs the candidates and decides.
const result = await client.callTool(
  {
    name: "yakcc_lookup",
    arguments: {
      need: "Format a number of bytes as a human-readable string like 1.34 kB.",
      examples: [
        { args: [1337], returns: "1.34 kB" },
        { args: [0], returns: "0 B" },
      ],
    },
  },
  undefined,
  { timeout: 300_000 },
);
const text = (result.content ?? []).map((c) => c.text ?? "").join("\n");
const decided = /^Decision — reuse (\S+):/m.exec(text)?.[1];
check(
  "yakcc_lookup decides reuse of a seeded atom",
  !result.isError && decided?.startsWith("pretty-bytes@") === true,
  decided ?? text.split("\n")[0].slice(0, 200),
);
await client.close();

// Parity (#2346): the version is the build's; roots and emit run on what this install shaves.
const packed = JSON.parse(
  readFileSync(join(project, "node_modules", "@yakcc", "cli", "package.json"), "utf8"),
).version;
const version = run("npx", ["yakcc", "--version"]).trim();
check("yakcc --version is the packed build's", version === packed, `${version} (packed ${packed})`);
mkdirSync(join(project, "src"));
writeFileSync(
  join(project, "src", "clamp.ts"),
  "export function clamp(x: number, lo: number, hi: number): number {\n  return x < lo ? lo : x > hi ? hi : x;\n}\n",
);
run("npx", ["yakcc", "shave", "src", "--offline"]);
const listed = run("npx", ["yakcc", "roots"])
  .split("\n")
  .find((l) => /^[0-9a-f]{12}\s.*\bclamp\(/.test(l));
check("yakcc roots lists what was shaved", listed !== undefined, listed?.slice(0, 80) ?? "");
const root = listed?.split(/\s/)[0] ?? "none";
let emitted = "";
try {
  run("npx", ["yakcc", "emit", root, "--target", "ts", "-o", "emitted"]);
  emitted = readFileSync(join(project, "emitted", "closure.ts"), "utf8");
} catch (e) {
  emitted = String(e.stderr ?? e.message);
}
check(
  "yakcc emit writes the root as TypeScript",
  /export function clamp\(/.test(emitted),
  emitted.split("\n")[0].slice(0, 80),
);
for (const made of ["src", "emitted"])
  if (existsSync(join(project, made))) rmSync(join(project, made), { recursive: true });

run("npx", ["yakcc", "uninstall", "--purge"]);
const after = tree();
check(
  "uninstall --purge returns the project to its starting tree",
  JSON.stringify(after) === JSON.stringify(before),
  after.filter((p) => !before.includes(p)).join(", "),
);

// The default is global mode, and `init` says so (the owner's decision of 12-21; the README's
// first screen repeats it). A second, empty project: nothing seeded, nothing stored, and the
// commons pointed at a refused port, so the mirror ends at once and nothing leaves the machine.
const globalProject = join(work, "global-project");
mkdirSync(globalProject);
const globalInit = spawnSync(
  process.execPath,
  [
    join(project, "node_modules", "@yakcc", "cli", "dist", "bin.js"),
    "init",
    "--ide",
    "claude-code",
    "--no-seed",
  ],
  {
    cwd: globalProject,
    env: { ...env, YAKCC_COMMONS_URL: "http://127.0.0.1:9" },
    encoding: "utf8",
  },
);
check(
  "a default init says atoms are sent to the public commons, and how to send nothing",
  globalInit.status === 0 &&
    /This project is in global mode\. yakcc will send:/.test(globalInit.stderr) &&
    /yakcc init --local/.test(globalInit.stderr),
  globalInit.status === 0
    ? (globalInit.stderr.split("\n").find((l) => l.includes("global mode")) ?? "no notice")
    : `exit ${globalInit.status}`,
);

process.exit(failures.length === 0 ? 0 : 1);
