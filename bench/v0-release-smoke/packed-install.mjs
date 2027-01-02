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
 * And on every system (the steward, #1667 12-28 15:40): `yakcc query` finds the README's bytes
 * function, `yakcc_find_modules` with examples decides, the session-end hook records a fetched
 * module kept and called, and `yakcc stats --funnel` reports that session.
 * Unlike smoke.mjs, a failure here exits 1: this is the gate the issue asks for.
 *
 * Expects `packages/cli` built for publishing (tsup, copy-seed-blocks, sync-publish-assets).
 * Usage: node bench/v0-release-smoke/packed-install.mjs
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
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
// The funnel's events go to a directory of this run's own, read back by the kept and stats checks.
const telemetry = join(work, "telemetry");
const env = { ...process.env, HOME: home, USERPROFILE: home, YAKCC_TELEMETRY_DIR: telemetry };
/** Seconds each added check takes, for the job's summary (the steward, #1667 12-28 15:40). */
const added = [];
const timed = async (name, f) => {
  const t0 = performance.now();
  try {
    return await f();
  } finally {
    added.push([name, (performance.now() - t0) / 1000]);
  }
};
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
const initOut = run("npx", ["yakcc", "init", "--ide", "claude-code", "--local"], {
  timeout: 600_000,
});
const mcp = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
// Pinned to the version that ran init (the steward's ruling of 12-23 17:45 on #1667).
const packedVersion = JSON.parse(
  readFileSync(join(project, "node_modules", "@yakcc", "cli", "package.json"), "utf8"),
).version;
check(
  "init writes the MCP entry `npx -y --prefer-offline @yakcc/cli@<its version> mcp`",
  JSON.stringify(mcp?.args) ===
    JSON.stringify(["-y", "--prefer-offline", `@yakcc/cli@${packedVersion}`, "mcp"]),
  JSON.stringify(mcp?.args),
);
// init ran each hook command it wrote, through this system's shell, before it said it was done.
check(
  "init says the hooks it wrote were verified",
  /Hooks verified: the 3 commands in \.claude\/settings\.json ran through the shell\./.test(
    initOut,
  ),
  initOut.split("\n").find((l) => /Hooks verified|did not run/.test(l)) ??
    "init said nothing about the hooks",
);
check(
  "init copies the discovery prompt into the project",
  // Since the rules were cut to routing (#2356, #2347 change 2) the prompt names the compact
  // surface's lookup, not yakcc_resolve, which only YAKCC_MCP_TOOLS=all serves.
  readFileSync(join(project, ".yakcc", "discovery-prompt.md"), "utf8").includes("yakcc_lookup"),
);

// A stranger's first command, from the README (#2346): roots by default, the bytes formatter in
// the first three. The ship gate's query-finds-roots checks all three requests on Linux.
await timed("yakcc query", () => {
  const readme = readFileSync(resolve(here, "..", "..", "README.md"), "utf8");
  const asked = [...readme.matchAll(/^yakcc query "([^"]+)"$/gm)]
    .map((m) => m[1])
    .find((q) => /bytes/.test(q));
  let out = "";
  try {
    out =
      asked === undefined
        ? ""
        : // Through the shell on Windows (run), which joins the arguments unquoted.
          run(
            "npx",
            ["yakcc", "query", process.platform === "win32" ? `"${asked}"` : asked, "--top", "3"],
            { timeout: 300_000 },
          );
  } catch (e) {
    out = String(e.stdout ?? "") + String(e.stderr ?? e.message);
  }
  const top = out.split("\n").filter((l) => /^\d+\. /.test(l));
  check(
    "yakcc query finds the README's bytes formatter in its first three",
    top.some((l) => /root=bytes@[^/]+\/index\.js#(format|bytes)\b/.test(l)),
    asked === undefined
      ? "the README has no query about bytes"
      : top.map((l) => /root=(\S+)/.exec(l)?.[1] ?? l.slice(0, 40)).join(", ") ||
          out.trim().split("\n").at(-1)?.slice(0, 200),
  );
});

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
      need: "Format a number of bytes as a human-readable string like 1.31KB.",
      examples: [
        { args: [1337], returns: "1.31KB" },
        { args: [0], returns: "0B" },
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
  !result.isError && decided?.startsWith("bytes@") === true,
  decided ?? text.split("\n")[0].slice(0, 200),
);
// A fetch into a file named by its absolute path, as a client on that system gives it (#1667 12-23
// 16:10 item 3): `D:\\a\\...\\src\\bytes.ts` on Windows. The tool writes the module, then the code.
const into = join(project, "src", "bytes.ts");
const fetched = decided
  ? await client.callTool(
      {
        name: "yakcc_get_module",
        arguments: { id: decided, into, append: "export const shown = 1;" },
      },
      undefined,
      { timeout: 300_000 },
    )
  : undefined;
const written = existsSync(into) ? readFileSync(into, "utf8") : "";
check(
  "yakcc_get_module writes the module and the calling code into a file given by its absolute path",
  fetched !== undefined &&
    !fetched.isError &&
    written.includes("export const shown = 1;") &&
    written.length > 200,
  fetched === undefined
    ? "no module was decided"
    : fetched.isError
      ? (fetched.content ?? [])
          .map((c) => c.text ?? "")
          .join(" ")
          .slice(0, 200)
      : `${written.length} characters in ${into}`,
);
// The full surface's search with examples (YAKCC_MCP_TOOLS=all serves it; the default serves the
// lookup above): it runs the candidates and decides. A second server, as a client that asks for
// every tool starts it.
await timed("yakcc_find_modules with examples", async () => {
  const full = new Client({ name: "packed-install-smoke-all", version: "0" });
  await full.connect(
    new StdioClientTransport({
      command: mcp.command,
      args: mcp.args,
      cwd: project,
      env: { ...env, YAKCC_MCP_TOOLS: "all" },
      stderr: "ignore",
    }),
  );
  try {
    const found = await full.callTool(
      {
        name: "yakcc_find_modules",
        arguments: {
          need: "Format a number of bytes as a human-readable string like 1.31KB.",
          examples: [
            { args: [1337], returns: "1.31KB" },
            { args: [0], returns: "0B" },
          ],
        },
      },
      undefined,
      { timeout: 300_000 },
    );
    const said = (found.content ?? []).map((c) => c.text ?? "").join("");
    let r = {};
    try {
      r = JSON.parse(said);
    } catch {
      r = { error: said.slice(0, 200) };
    }
    check(
      "yakcc_find_modules with examples runs the candidates and decides reuse of a seeded atom",
      !found.isError && r.decision === "reuse" && String(r.id).startsWith("bytes@"),
      `${r.decision ?? r.error} ${r.id ?? ""}`.trim(),
    );
  } finally {
    await full.close();
  }
});
// A module handed over as text (no `into`), which the model writes itself: only the session-end
// hook, reading what was written from the transcript, can say what became of it (#2031).
const keptFile = join(project, "lib", "kept.ts");
const handed = decided
  ? await client.callTool({ name: "yakcc_get_module", arguments: { id: decided } }, undefined, {
      timeout: 300_000,
    })
  : undefined;
const handedSource = (() => {
  try {
    return JSON.parse((handed?.content ?? []).map((c) => c.text ?? "").join("")).definitions?.[0]
      ?.source;
  } catch {
    return undefined;
  }
})();
const calledName = decided?.split("#").at(-1) ?? "none";
if (typeof handedSource === "string") {
  mkdirSync(dirname(keptFile), { recursive: true });
  writeFileSync(keptFile, `${handedSource}\nexport const shown = ${calledName}(1337);\n`);
}
await client.close();
// The fetch into src/bytes.ts also wrote the module's notice into THIRD-PARTY-NOTICES.md (#2960 row 6);
// both are the project's files now, which uninstall keeps, so the check removes them as it wrote them.
rmSync(join(project, "src"), { recursive: true, force: true });
rmSync(join(project, "THIRD-PARTY-NOTICES.md"), { force: true });

// The hooks as init wrote them, run as the IDE runs them: through the system's shell, with the
// user's PATH and no global install (#1667 12-23 16:10 item 3). A bare `yakcc` there exited 127,
// and Claude Code went on without the hook and said nothing.
const settings = JSON.parse(readFileSync(join(project, ".claude", "settings.json"), "utf8"));
const commandOf = (event) =>
  settings.hooks?.[event]?.flatMap((h) => h.hooks ?? []).find((h) => h._yakcc)?.command;
const hook = (event, payload) => {
  const command = commandOf(event);
  if (command === undefined) return { command: "(none)", code: -1, out: "", err: "" };
  const r = spawnSync(command, {
    cwd: project,
    env,
    shell: true,
    encoding: "utf8",
    input: JSON.stringify({ session_id: `packed-${process.pid}`, cwd: project, ...payload }),
    timeout: 300_000,
  });
  return { command, code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const why = (r) => `\`${r.command}\` exited ${r.code}: ${(r.err || r.out).trim().slice(-200)}`;
const prompted = hook("UserPromptSubmit", {
  hook_event_name: "UserPromptSubmit",
  prompt: "Format a number of bytes as a human-readable string like 1.31KB.",
});
const card = (() => {
  try {
    return JSON.parse(prompted.out).hookSpecificOutput?.additionalContext ?? "";
  } catch {
    return "";
  }
})();
check(
  "the prompt hook, run as init wrote it, shows the modules it found",
  prompted.code === 0 && card.length > 0,
  prompted.code === 0 ? `${card.length} characters of context` : why(prompted),
);
// Claude Code keeps the card in the session's transcript, which the edit hook reads: a code write
// with modules shown and none looked at is held (DEC-HOOK-REUSE-GATE-001).
const transcript = join(work, "transcript.jsonl");
writeFileSync(
  transcript,
  `${JSON.stringify({ type: "attachment", attachment: { type: "hook_additional_context", content: [card] } })}\n`,
);
const lines = Array.from({ length: 15 }, (_, i) => `  const v${i} = values[${i}] ?? 0;`).join("\n");
const edited = hook("PreToolUse", {
  hook_event_name: "PreToolUse",
  transcript_path: transcript,
  tool_name: "Write",
  tool_input: {
    file_path: join(project, "src", "sum.ts"),
    content: `export function sum(values: number[]): number {\n${lines}\n  return v0 + v1;\n}\n`,
  },
});
check(
  "the edit hook, run as init wrote it, holds a code write when shown modules were not looked at",
  edited.code === 0 && /"permissionDecision":\s*"deny"/.test(edited.out),
  edited.code === 0 ? edited.out.slice(0, 160) || "no decision" : why(edited),
);
const ended = hook("SessionEnd", { hook_event_name: "SessionEnd", reason: "exit" });
check(
  "the session-end hook, run as init wrote it, exits 0",
  ended.code === 0,
  ended.code === 0 ? "" : why(ended),
);
/** Every funnel event this run recorded. */
const funnelEvents = () => {
  const dir = join(telemetry, "funnel");
  return (existsSync(dir) ? readdirSync(dir) : [])
    .flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n"))
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return JSON.parse(l).events ?? [];
      } catch {
        return [];
      }
    });
};
// The module handed over as text, written by the model into lib/kept.ts and called there: the
// session-end hook reads the write from the transcript and records it kept (#2031).
await timed("hook-end records a kept fetch", () => {
  const transcriptKept = join(work, "transcript-kept.jsonl");
  writeFileSync(
    transcriptKept,
    `${JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "g1",
            name: "mcp__yakcc__yakcc_get_module",
            input: { id: decided },
          },
          {
            type: "tool_use",
            id: "w1",
            name: "Write",
            input: {
              file_path: keptFile,
              content: existsSync(keptFile) ? readFileSync(keptFile, "utf8") : "",
            },
          },
        ],
      },
    })}\n`,
  );
  const settled = hook("SessionEnd", {
    hook_event_name: "SessionEnd",
    reason: "exit",
    transcript_path: transcriptKept,
  });
  const kept = funnelEvents().filter((e) => e.kind === "kept");
  check(
    "the session-end hook records a module the model wrote and called as kept",
    settled.code === 0 && kept.some((k) => k.verdict === "unchanged" && k.called === true),
    settled.code !== 0
      ? why(settled)
      : typeof handedSource !== "string"
        ? `the fetch without into gave no source: ${JSON.stringify(handed?.content ?? null).slice(0, 160)}`
        : `kept: ${kept.map((k) => `${k.verdict}${k.called ? ", called" : ""}`).join("; ") || "none"}`,
  );
});
rmSync(join(project, "lib"), { recursive: true, force: true });
// What this run recorded, as `yakcc stats --funnel` reports it (#2032).
await timed("yakcc stats --funnel", () => {
  let report;
  let said = "";
  try {
    said = run("npx", ["yakcc", "stats", "--funnel", "--json"]);
    report = JSON.parse(said).groups?.[0]?.report;
  } catch (e) {
    said = String(e.stderr ?? e.message);
  }
  const m = report?.metrics ?? {};
  const decidedRate = m["reuse.decided-per-search"];
  const keptRate = m["cheaper.kept-per-fetch"];
  check(
    "yakcc stats --funnel reports the session: its searches decided and its fetch kept",
    report !== undefined && report.sessions >= 1 && decidedRate?.num >= 1 && keptRate?.num >= 1,
    report === undefined
      ? said.trim().slice(0, 200)
      : `sessions ${report.sessions}; decided ${decidedRate?.num}/${decidedRate?.den}; kept ${keptRate?.num}/${keptRate?.den}`,
  );
});

// The launcher where the CLI is not installed (the steward's ruling 2 of 12-23 20:40): a teammate
// who cloned the project and installed nothing. `.yakcc/hook.mjs` finds no @yakcc/cli and runs
// `npx -y --prefer-offline @yakcc/cli@<pin>`. So that npx answers with this build, not the registry's, npm is
// pointed at a registry on this machine that serves the packed tarball as @yakcc/cli (and sends
// npm to the public registry for its dependencies); with one that knows nothing it must fail,
// which shows the launcher went through npx.
const bare = join(work, "not-installed");
mkdirSync(join(bare, ".yakcc"), { recursive: true });
writeFileSync(
  join(bare, ".yakcc", "hook.mjs"),
  readFileSync(join(project, ".yakcc", "hook.mjs"), "utf8"),
);
const tgz = readFileSync(join(work, tarball));
const manifest = JSON.parse(
  readFileSync(join(project, "node_modules", "@yakcc", "cli", "package.json"), "utf8"),
);
const registry = createServer((req, res) => {
  const base = `http://127.0.0.1:${registry.address().port}`;
  if (serveNothing) res.writeHead(404).end();
  else if (req.url.endsWith(".tgz")) res.writeHead(200).end(tgz);
  else if (/^\/@yakcc(%2f|\/)cli$/i.test(req.url)) {
    const dist = {
      tarball: `${base}/cli.tgz`,
      integrity: `sha512-${createHash("sha512").update(tgz).digest("base64")}`,
      shasum: createHash("sha1").update(tgz).digest("hex"),
    };
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        name: "@yakcc/cli",
        "dist-tags": { latest: manifest.version },
        versions: { [manifest.version]: { ...manifest, dist } },
      }),
    );
  } else res.writeHead(302, { location: `https://registry.npmjs.org${req.url}` }).end();
});
let serveNothing = false;
await new Promise((ok) => registry.listen(0, "127.0.0.1", ok));
// The first run uses the npm cache the install above filled (the CLI's dependencies are there, so
// npx fetches only the packed @yakcc/cli from the registry here); the second, an empty one.
const launcherAlone = (cache) =>
  new Promise((done) => {
    const child = spawn(`node ${join(".yakcc", "hook.mjs")} hook-end`, {
      cwd: bare,
      env: {
        ...env,
        npm_config_registry: `http://127.0.0.1:${registry.address().port}/`,
        // A proxy in the environment would be asked for this machine's address.
        npm_config_noproxy: "127.0.0.1",
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
        ...(cache !== null ? { npm_config_cache: cache } : { npm_config_prefer_offline: "true" }),
        YAKCC_HOOK_CHECK: "1",
      },
      shell: true,
    });
    let err = "";
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.stdin.end("{}");
    const timer = setTimeout(() => child.kill(), 600_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ status: code, stderr: err });
    });
  });
const viaNpx = await launcherAlone(null);
serveNothing = true;
const unserved = await launcherAlone(join(work, "npm-cache-empty"));
registry.close();
check(
  "where the CLI is not installed, the hook launcher runs it through npx of the pinned version",
  viaNpx.status === 0 && unserved.status !== 0,
  `with the packed build served: exit ${viaNpx.status}; with nothing served: exit ${unserved.status}${
    viaNpx.status === 0 ? "" : `: ${viaNpx.stderr.trim().slice(-300)}`
  }`,
);

// How long a hook takes to start, as written and through a project-local launcher (the steward's
// ruling 1 of 12-23 17:45 on #1667: "measure a project-local launcher against the pinned npx form,
// time per call, cold and warm, three systems"), printed and added to the job's summary.
// YAKCC_HOOK_CHECK=1 makes a hook exit 0 once its code has loaded, so this is the launch alone;
// the prompt hook's full run, with the search, is timed beside it. The hook as written is held to
// the steward's bar of 12-23 22:05 (ruling 2): a warm launch of at most 0.25 s on Linux and
// macOS, 0.5 s on Windows.
const launchers = [
  [
    "as written: `node .yakcc/hook.mjs hook-prompt || npx … hook-prompt`",
    commandOf("UserPromptSubmit"),
  ],
  [
    "the pinned npx form alone: `npx -y --prefer-offline @yakcc/cli@<version> hook-prompt`",
    `npx -y --prefer-offline @yakcc/cli@${packedVersion} hook-prompt`,
  ],
  [
    "the hook entry alone: `node node_modules/@yakcc/cli/dist/hook.js hook-prompt`",
    `node ${join("node_modules", "@yakcc", "cli", "dist", "hook.js")} hook-prompt`,
  ],
  [
    "the full CLI: `node node_modules/@yakcc/cli/dist/bin.js hook-prompt`",
    `node ${join("node_modules", "@yakcc", "cli", "dist", "bin.js")} hook-prompt`,
  ],
  // Node's own start on this system, for what the rows above add to it.
  ["Node alone: `node -e 0`", "node -e 0"],
];
const timeOnce = (command, extraEnv, prompt = "hi") => {
  const t0 = performance.now();
  const r = spawnSync(command, {
    cwd: project,
    env: { ...env, ...extraEnv },
    shell: true,
    encoding: "utf8",
    input: JSON.stringify({ session_id: `timing-${process.pid}`, cwd: project, prompt }),
    timeout: 300_000,
  });
  return r.status === 0 ? performance.now() - t0 : Number.NaN;
};
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const sec = (ms) => (Number.isNaN(ms) ? "failed" : `${(ms / 1000).toFixed(2)} s`);
const rows = [];
let asWrittenWarm = Number.NaN;
for (const [name, command] of launchers) {
  if (command === undefined) continue;
  const launch = [0, 1, 2, 3, 4, 5].map(() => timeOnce(command, { YAKCC_HOOK_CHECK: "1" }));
  const full = [0, 1, 2].map(() =>
    timeOnce(command, {}, "Format a number of bytes as a human-readable string like 1.31KB."),
  );
  if (command === launchers[0][1]) asWrittenWarm = median(launch.slice(1));
  rows.push(
    `| ${name} | ${sec(launch[0])} | ${sec(median(launch.slice(1)))} | ${sec(median(full))} |`,
  );
}
const table = [
  `Hook start-up on ${process.platform}-${process.arch}, node ${process.version}:`,
  "",
  "| Launcher | Launch, first call | Launch, warm (median of 5) | Prompt hook, full run (median of 3) |",
  "|---|---:|---:|---:|",
  ...rows,
  "",
].join("\n");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
const startBar = process.platform === "win32" ? 500 : 250;
check(
  `a hook as written starts, warm, in at most ${sec(startBar)} on this system`,
  asWrittenWarm <= startBar,
  `${sec(asWrittenWarm)} (median of 5)`,
);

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
    // init names itself as `yakcc`, or pinned as `npx @yakcc/cli@<version>` when the yakcc on PATH
    // is another version or none (#1667 item 6): both tell the user how to send nothing.
    /(?:yakcc|npx yakcc|npx @yakcc\/cli@\S+) init --local/.test(globalInit.stderr),
  globalInit.status === 0
    ? (globalInit.stderr.split("\n").find((l) => l.includes("global mode")) ?? "no notice")
    : `exit ${globalInit.status}`,
);

const addedTable = [
  `Time the checks added on 12-28 take on ${process.platform}-${process.arch}:`,
  "",
  "| Check | Seconds |",
  "|---|---:|",
  ...added.map(([name, s]) => `| ${name} | ${s.toFixed(1)} |`),
  `| all four | ${added.reduce((a, [, s]) => a + s, 0).toFixed(1)} |`,
  "",
].join("\n");
console.log(addedTable);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${addedTable}\n`);

process.exit(failures.length === 0 ? 0 : 1);
