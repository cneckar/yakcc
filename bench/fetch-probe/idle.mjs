// SPDX-License-Identifier: Apache-2.0
// The server's memory with no call: start `yakcc mcp` over a registry and sample its RSS every 5 s for
// two minutes. Run from a built checkout whose node_modules holds the MCP SDK.
//   node bench/fetch-probe/idle.mjs <built checkout> <dir with registry.sqlite [, module-index.cache.json,
//     readable-seed.json]>
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [repo, regDir] = process.argv.slice(2);
const bin = join(repo, "packages/cli/dist/bin.js");
const dir = mkdtempSync(join(tmpdir(), "idle-"));
execFileSync("git", ["init", "-q"], { cwd: dir });
execFileSync(
  "node",
  [bin, "init", "--airgapped", "--no-seed", "--skip-polyglot-hints", "--ide", "claude-code"],
  { cwd: dir, stdio: "ignore" },
);
for (const f of ["registry.sqlite", "module-index.cache.json", "readable-seed.json"])
  if (existsSync(join(regDir, f))) copyFileSync(join(regDir, f), join(dir, ".yakcc", f));
const sdk = join(
  repo,
  "packages/mcp-registry/node_modules/@modelcontextprotocol/sdk/dist/esm/client",
);
const { Client } = await import(pathToFileURL(join(sdk, "index.js")).href);
const { StdioClientTransport } = await import(pathToFileURL(join(sdk, "stdio.js")).href);
const t = new StdioClientTransport({
  command: "node",
  args: [bin, "mcp"],
  cwd: dir,
  env: { ...process.env },
  stderr: "ignore",
});
const c = new Client({ name: "idle", version: "0" });
await c.connect(t);
const rss = () => {
  try {
    const kb = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${t.pid}/status`, "utf8"))?.[1];
    return Math.round(Number(kb) / 1024);
  } catch {
    return -1;
  }
};
const t0 = Date.now();
const line = [];
const tick = setInterval(
  () => line.push(`${Math.round((Date.now() - t0) / 1000)}s:${rss()}MB`),
  5000,
);
await new Promise((r) => setTimeout(r, 120000));
clearInterval(tick);
console.log(line.join(" "));
await c.close();
rmSync(dir, { recursive: true, force: true });
