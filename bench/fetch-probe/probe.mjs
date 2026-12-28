#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// fetch-probe: one root fetched through a build's own MCP server, alone, with the server's memory
// sampled every 200 ms (steward, #1667 12-27 02:45). It is how the fetch's time, size and memory
// are checked: a fetch on an unseeded registry took 59.7 s, wrote 4,206 lines for a 20-line
// function and held 2.2 GB (12-27 02:05).
//
// Usage: node bench/fetch-probe/probe.mjs --registry <dir> --root <id> [--cli <bin.js>] [--idle 20]
//   --registry  a directory holding registry.sqlite, and readable-seed.json if the pack has one
//               (B25's make-registry --out writes both; a B18 fixture shave has no texts)
//   --root      the root to fetch, as yakcc_get_module takes it (package@version/file#name)
//   --cli       the CLI whose server runs (default: this checkout's packages/cli/dist/bin.js)
//   --idle      seconds to keep sampling after the last answer (default 20)
// A `ready: false` answer is fetched again after its retryAfterSeconds (at most 90 s), up to four
// fetches. Prints each answer's time, kind and lines, the peak during the fetches and the peak
// overall, and one JSON line at the end.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { values } = parseArgs({
  options: {
    registry: { type: "string" },
    root: { type: "string" },
    cli: { type: "string", default: join(REPO, "packages", "cli", "dist", "bin.js") },
    idle: { type: "string", default: "20" },
    // After the idle wait, fetch once more: `readable` says the readable text was made in the
    // background, `emitter` that it was not (for example its worker ran past its heap cap).
    again: { type: "boolean", default: false },
  },
});
if (!values.registry || !values.root)
  throw new Error("--registry <dir> and --root <id> are required");
const registryDir = resolve(values.registry);
const bin = resolve(values.cli);

const dir = mkdtempSync(join(tmpdir(), "fetch-probe-"));
try {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync(
    process.execPath,
    [bin, "init", "--airgapped", "--no-seed", "--skip-polyglot-hints", "--ide", "claude-code"],
    {
      cwd: dir,
      stdio: "ignore",
    },
  );
  copyFileSync(join(registryDir, "registry.sqlite"), join(dir, ".yakcc", "registry.sqlite"));
  const texts = join(registryDir, "readable-seed.json");
  const seeded = existsSync(texts);
  if (seeded) copyFileSync(texts, join(dir, ".yakcc", "readable-seed.json"));
  // The search index beside the registry, as init and a shave leave it. Without it the server's
  // first call embeds every root (lane:c, #1667 12-27 03:05: 40 s of a 59.7 s fetch).
  const index = join(registryDir, "module-index.cache.json");
  const indexed = existsSync(index);
  if (indexed) copyFileSync(index, join(dir, ".yakcc", "module-index.cache.json"));
  console.log(
    `${seeded ? "registry with the seed's readable texts" : "registry without readable texts (unseeded)"}; ${indexed ? "with" : "without"} its search index`,
  );

  const sdk = join(
    REPO,
    "packages",
    "mcp-registry",
    "node_modules",
    "@modelcontextprotocol",
    "sdk",
    "dist",
    "esm",
    "client",
  );
  const { Client } = await import(pathToFileURL(join(sdk, "index.js")).href);
  const { StdioClientTransport } = await import(pathToFileURL(join(sdk, "stdio.js")).href);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, "mcp"],
    cwd: dir,
    env: { ...process.env },
    stderr: "ignore",
  });
  const client = new Client({ name: "fetch-probe", version: "0" });
  await client.connect(transport);
  const pid = transport.pid;
  let peak = 0;
  // The server and its descendants: since cneckar/yakcc#2752 `yakcc mcp` relaunches itself with a
  // heap limit, so the process the transport started is a 50 MB parent and the server is its child.
  const tree = (p) => {
    let kids = [];
    try {
      for (const t of readdirSync(`/proc/${p}/task`))
        kids = kids.concat(
          readFileSync(`/proc/${p}/task/${t}/children`, "utf8").split(/\s+/).filter(Boolean),
        );
    } catch {
      // Gone, or not Linux.
    }
    return [p, ...kids.flatMap(tree)];
  };
  const sample = () => {
    let kb = 0;
    for (const p of tree(pid)) {
      try {
        const m = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"));
        if (m) kb += Number(m[1]);
      } catch {
        // The process exited, or this is not Linux: no sample.
      }
    }
    peak = Math.max(peak, kb);
  };
  const timer = setInterval(sample, 200);
  const answers = [];
  try {
    for (let k = 0; k < 4; k++) {
      const t0 = Date.now();
      const res = await client.callTool(
        { name: "yakcc_get_module", arguments: { id: values.root, into: "src/fetched.ts" } },
        undefined,
        { timeout: 600_000 },
      );
      sample();
      const text = res.content?.map((c) => c.text ?? "").join("\n") ?? "";
      let body = {};
      try {
        body = JSON.parse(text);
      } catch {
        // Not JSON: kept as text below.
      }
      const kind = body.error
        ? `refused: ${body.error}`
        : body.ready === false
          ? "ready: false"
          : (body.written ?? "wrote");
      const a = { seconds: (Date.now() - t0) / 1000, kind, lines: body.lines ?? null };
      answers.push(a);
      console.log(
        `fetch ${k + 1}: ${a.seconds.toFixed(1)} s, ${a.kind}${a.lines ? `, ${a.lines} lines` : ""}, peak so far ${(peak / 1024).toFixed(0)} MB`,
      );
      if (body.ready !== false) break;
      await new Promise((r) =>
        setTimeout(r, Math.min(Number(body.retryAfterSeconds ?? 30), 90) * 1000),
      );
    }
    const atFetch = peak;
    await new Promise((r) => setTimeout(r, Number(values.idle) * 1000));
    sample();
    if (values.again) {
      const t0 = Date.now();
      const res = await client.callTool(
        { name: "yakcc_get_module", arguments: { id: values.root, into: "src/again.ts" } },
        undefined,
        { timeout: 600_000 },
      );
      let body = {};
      try {
        body = JSON.parse(res.content?.map((c) => c.text ?? "").join("\n") ?? "");
      } catch {
        // Not JSON.
      }
      const a = {
        seconds: (Date.now() - t0) / 1000,
        kind: body.error ? `refused: ${body.error}` : (body.written ?? "wrote"),
        lines: body.lines ?? null,
        again: true,
      };
      answers.push(a);
      console.log(
        `fetch again after ${values.idle} s: ${a.seconds.toFixed(1)} s, ${a.kind}, ${a.lines} lines`,
      );
    }
    console.log(
      `peak during the fetches ${(atFetch / 1024).toFixed(0)} MB; overall ${(peak / 1024).toFixed(0)} MB`,
    );
    console.log(
      JSON.stringify({
        root: values.root,
        seeded,
        indexed,
        answers,
        peakAtFetchMB: Math.round(atFetch / 1024),
        peakMB: Math.round(peak / 1024),
      }),
    );
  } finally {
    clearInterval(timer);
    await client.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
