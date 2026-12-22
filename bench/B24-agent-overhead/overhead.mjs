// SPDX-License-Identifier: Apache-2.0
// #2347 step 0: first-request context, plain vs yakcc-installed, for two prompts.
const repoRoot = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const WORK = process.env.WORK ?? (await import("node:os")).tmpdir();
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const shimDir = process.env.YAKCC_BIN_DIR ?? `${repoRoot}/bench/B3v2/.cache/bin`;
const env = { ...process.env, PATH: `${shimDir}:${process.env.PATH}`, YAKCC_TELEMETRY: "off" };
const ALLOWED = ["Read", "Write", "Edit", "Glob", "Grep", "mcp__yakcc"];
function mkRepo(yakcc) {
  const d = mkdtempSync(join(WORK, yakcc ? "y-" : "p-"));
  spawnSync("git", ["init", "-q"], { cwd: d });
  if (yakcc) {
    const r = spawnSync("yakcc", ["init", "--ide", "claude-code"], { cwd: d, env, encoding: "utf8", timeout: 20 * 60e3 });
    if (r.status !== 0) throw new Error(r.stderr.slice(-800));
  }
  return d;
}
// init's .mcp.json runs the published CLI (npx -y @yakcc/cli mcp); B24_WORKSPACE_MCP=1 serves the
// MCP server from the CLI on PATH instead, so a change not yet published is what is measured.
function mcpFor(d) {
  const f = join(d, ".mcp.json");
  if (!process.env.B24_WORKSPACE_MCP) return f;
  const m = JSON.parse(readFileSync(f, "utf8"));
  m.mcpServers.yakcc = { command: join(shimDir, "yakcc"), args: ["mcp"] };
  writeFileSync(join(d, "..", `ws-${d.split("/").pop()}.mcp.json`), JSON.stringify(m));
  return join(d, "..", `ws-${d.split("/").pop()}.mcp.json`);
}
function first(d, prompt, yakcc) {
  const mcp = yakcc && existsSync(join(d, ".mcp.json")) ? mcpFor(d) : join(d, "..", "empty.mcp.json");
  writeFileSync(join(d, "..", "empty.mcp.json"), '{"mcpServers":{}}');
  const r = spawnSync("claude", ["-p", prompt, "--model", "claude-haiku-5-5", "--output-format", "stream-json", "--verbose",
    "--setting-sources", "project", "--strict-mcp-config", "--mcp-config", mcp, "--allowedTools", ...ALLOWED,
    "--max-turns", "1", "--no-session-persistence"], { cwd: d, env, encoding: "utf8", timeout: 300e3, maxBuffer: 64e6 });
  const ev = r.stdout.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  const a = ev.find((e) => e.type === "assistant" && e.message?.usage);
  const u = a?.message.usage ?? {};
  const init = ev.find((e) => e.type === "system" && e.subtype === "init");
  return { ctx: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), tools: init?.tools?.length, mcp: init?.mcp_servers };
}
const P = { hi: "hi", need: "Write src/duration.ts exporting parseDuration(s: string): number that parses durations like '1h30m' or '45s' into milliseconds and throws on an unknown unit." };
const p = mkRepo(false), y = mkRepo(true);
const out = {};
for (const [k, pr] of Object.entries(P)) {
  out[k] = { plain: first(p, pr, false), yakcc: first(y, pr, true) };
}
console.log(JSON.stringify(out, null, 1));
console.log("files:", spawnSync("git", ["status", "--short"], { cwd: y, encoding: "utf8" }).stdout);
console.log("CLAUDE.md:", readFileSync(join(y, "CLAUDE.md"), "utf8"));
