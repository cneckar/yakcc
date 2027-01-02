// SPDX-License-Identifier: Apache-2.0
//
// bench/ship-gate/gate.mjs — the executable definition of "shipped".
//
// It packs @yakcc/cli, installs the tarball into an empty directory with npm (no workspace, no
// repository files), and walks what an outside user does across the four parts: set up a project,
// let an agent see the tools, shave code, find it, emit it. Each step names the issue that tracks
// it. See README.md beside this file, and issue #1667 for the order of work.
//
// Unlike a smoke test that always exits 0, this compares each step with expected.json and fails on
// any difference: a step that regressed, or a gap that closed without its entry being flipped.
//
// Usage:
//   node bench/ship-gate/gate.mjs [--tarball <path>] [--keep] [--json <out>] [--only <step,step>]
//     [--shard <i>/<n>] [--plan] [--changed <file of changed paths>]
//
// With --shard, one of n parts of the run, for CI to run side by side; join.mjs joins them.
//
// Environment it sets for every command it runs, so a run publishes nothing:
//   YAKCC_COMMONS_URL=<a closed local port> (the commons push goes nowhere),
//   YAKCC_TELEMETRY_DISABLED=1, HOME=<scratch>/home.
// The mode-* steps point both at a listener of their own instead, to see what each mode sends.
// It stays online otherwise: npm packages, the seed registry and the embedding model are fetched.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { constants, availableParallelism, homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliDecompressSync, createBrotliDecompress } from "node:zlib";
import { fails, report, verdictOf } from "./report.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : (argv[i + 1] ?? "");
};
const KEEP = argv.includes("--keep");
const ONLY = flag("--only")?.split(",");
// --changed <file>: the paths a pull request changes, one a line (ship-gate.yml passes it on a
// pull request only). A step that names the paths it reads (`reads`) is reported `skipped` when
// none of them, and none of ALWAYS, is among those: the three heaviest steps are 85 of a run's 150
// step-minutes and most pull requests cannot change what they measure (#1667, the steward 12-31).
// Without the flag (main, the schedule, a release, a run by hand) every step runs.
const CHANGED_FILE = flag("--changed");
const CHANGED =
  CHANGED_FILE === undefined
    ? undefined
    : readFileSync(resolve(CHANGED_FILE), "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "");
/** Paths that can change any step: the gate itself, the workflows, the workspace's manifests. */
const ALWAYS = [
  "bench/ship-gate/",
  ".github/",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig",
  "scripts/",
];
/** Why a step with `reads` is not run on this pull request, or undefined when it runs. */
function unread(step) {
  if (CHANGED === undefined || step.reads === undefined) return undefined;
  const prefixes = [...ALWAYS, ...step.reads];
  if (CHANGED.some((path) => prefixes.some((p) => path.startsWith(p)))) return undefined;
  return `not run on this pull request: it changes nothing under ${step.reads.join(", ")}; the step runs on main`;
}
const SHARD = flag("--shard");
const EXPECTED = JSON.parse(readFileSync(join(HERE, "expected.json"), "utf8")).steps;

const scratch = mkdtempSync(join(tmpdir(), "yakcc-ship-gate-"));
const home = join(scratch, "home");
const project = join(scratch, "project");
mkdirSync(home, { recursive: true });
mkdirSync(project, { recursive: true });
// Another project on this machine that uses yakcc, as a developer's machine has: `uninstall --purge`
// removes ~/.yakcc and ~/.cache/yakcc only with the last project (the steward, #1667 12-25 15:40),
// so the steps that purge a project in this shared home (uninstall-clean, docs-commands) leave the
// model and the seed the later steps read. init-clean-home checks the last project's purge in a
// home of its own.
const otherProject = join(scratch, "another-project");
mkdirSync(otherProject, { recursive: true });
writeFileSync(join(otherProject, ".yakccrc.json"), '{"version":1}\n');
mkdirSync(join(home, ".yakcc"), { recursive: true });
writeFileSync(join(home, ".yakcc", "projects"), `${otherProject}\n`);

// The real home's Rust toolchain. HOME below is a scratch directory, and rustup keeps its chosen
// toolchain under HOME: without these two, cargo and rustc answer "rustup could not choose a
// version of cargo to run" and the Rust steps fail on a machine that has Rust.
const realHome = homedir();
const ENV = {
  ...process.env,
  RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(realHome, ".rustup"),
  CARGO_HOME: process.env.CARGO_HOME ?? join(realHome, ".cargo"),
  HOME: home,
  USERPROFILE: home,
  // New atoms are pushed to the commons unless a project is airgapped, and an airgapped project is
  // not seeded. So the gate stays online for the seed and points the push at a closed local port.
  YAKCC_COMMONS_URL: "http://127.0.0.1:9",
  YAKCC_TELEMETRY_DISABLED: "1",
  YAKCC_EMBEDDING_DISCLOSURE_ACK: "1",
};

/** Run a command; never throws. */
function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, {
    cwd: options.cwd ?? project,
    env: { ...ENV, ...(options.env ?? {}) },
    encoding: "utf8",
    timeout: options.timeout ?? 300_000,
    maxBuffer: 64 * 1024 * 1024,
    ...(options.input !== undefined ? { input: options.input } : {}),
  });
  return {
    // A process a signal ended has no status: the shell's 128 + its number, never 0, so a step
    // that checks the exit code fails on a crash (a segfault read as exit 0 before).
    code: r.status ?? (r.signal ? 128 + (constants.signals[r.signal] ?? 0) : r.error ? -1 : 0),
    out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`,
    // What the command printed as its result, without warnings and diagnostics.
    stdout: r.stdout ?? "",
  };
}

/**
 * What a documented `compile` or `emit` to TypeScript writes is code a reader runs (#1667, 04:35
 * UTC 01-02: a guide's `compile` exited 0 and wrote a function reading a name defined nowhere). It
 * loads, it exports a function, and no export, called on "0", throws a ReferenceError: a name it
 * reads that nothing defines. Undefined when it holds, or when the command writes no TypeScript.
 */
function writtenCodeFails(dir, args) {
  const valued = new Set(["--out", "-o", "--registry", "-r", "--granularity", "-g", "--target"]);
  const value = (...flags) => {
    const i = args.findIndex((a) => flags.includes(a));
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (!["compile", "emit"].includes(args[0]) || (value("--target") ?? "ts") !== "ts") return;
  let file;
  if (args[0] === "emit") {
    const out = value("-o", "--out");
    if (out === undefined) return;
    file = join(dir, out, "closure.ts");
  } else {
    const entry = args.find((a, i) => i > 0 && !a.startsWith("-") && !valued.has(args[i - 1]));
    const isDir =
      entry !== undefined && statSync(join(dir, entry), { throwIfNoEntry: false })?.isDirectory();
    file = join(
      dir,
      value("--out", "-o") ?? (isDir ? join(entry, "dist") : "yakcc-out"),
      "module.ts",
    );
  }
  if (!existsSync(file)) return `no ${relative(dir, file)}`;
  const script = `const m = await import(${JSON.stringify(pathToFileURL(file).href)});
    const fns = Object.entries(m).filter(([, f]) => typeof f === "function");
    if (fns.length === 0) { console.log("exports no function"); process.exit(2); }
    for (const [name, f] of fns) {
      try { await f("0"); } catch (e) {
        if (e instanceof ReferenceError) { console.log(name + ": " + e.message); process.exit(3); }
      }
    }`;
  const r = run(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script],
    { cwd: dir, timeout: 60_000 },
  );
  return r.code === 0 ? undefined : `(${relative(dir, file)}) does not run: ${tail(r.out, 2)}`;
}

const bin = () => join(project, "node_modules", ".bin", "yakcc");
const yakcc = (args, options) => run(bin(), args, options);
const tail = (s, n = 6) => s.trim().split("\n").slice(-n).join("\n");
// What a command that failed said: its exit code and its last lines. A step that fails without
// saying what failed cannot be told from a network blip (the steward, #1667 12-25 10:40: `init`
// failed one shard of five and printed nothing).
// The report keeps a detail's first 200 characters, so the end of what it printed, where the error
// is, is what is kept.
const failedWith = (r, n = 6) => {
  const said = tail(r.out, n);
  return `exit ${r.code}: ${said === "" ? "(printed nothing)" : said.length > 160 ? `…${said.slice(-160)}` : said}`;
};

/**
 * A listener in its own process (commands here run synchronously, so it cannot live in this one).
 * It answers a POST with 200 `{}` and anything else with 404, and appends `METHOD path` for every
 * request to a log, and each POST's body, on one line, to `<log>.bodies`. It stands in for the commons and the telemetry collector, to see what a
 * project sends.
 */
const LISTENER = `
const { createServer } = require("node:http");
const { appendFileSync } = require("node:fs");
const server = createServer((req, res) => {
  appendFileSync(process.argv[1], req.method + " " + req.url + "\\n");
  let body = "";
  req.on("data", (c) => {
    body += c;
  });
  req.on("end", () => {
    if (req.method === "POST") appendFileSync(process.argv[1] + ".bodies", body.replace(/\\n/g, " ") + "\\n");
    res.writeHead(req.method === "POST" ? 200 : 404, { "content-type": "application/json" });
    res.end(req.method === "POST" ? "{}" : '{"error":"not_found"}');
  });
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`;

/**
 * A registry for one package, in its own process: the packed tarball (argv[1]) under the name and
 * version of its manifest (argv[2]), with INTEGRITY and SHASUM as its dist. npm asks it for the
 * @yakcc scope only (`npm_config_@yakcc:registry`); every other package comes from the real one.
 */
const REGISTRY = `
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const [tgz, manifestJson] = process.argv.slice(1);
const m = JSON.parse(manifestJson);
const server = createServer((req, res) => {
  const base = "http://127.0.0.1:" + server.address().port;
  if (req.url.endsWith(".tgz")) {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    return res.end(readFileSync(tgz));
  }
  if (decodeURIComponent(req.url).replace(/^\\//, "") === m.name) {
    const dist = { tarball: base + "/cli.tgz", integrity: process.env.INTEGRITY, shasum: process.env.SHASUM };
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({
      name: m.name,
      "dist-tags": { latest: m.version },
      versions: { [m.version]: { ...m, _id: m.name + "@" + m.version, dist } },
    }));
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end('{"error":"not_found"}');
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`;

/**
 * Serves the packed tarball to npm for the @yakcc scope (REGISTRY, in its own process), so that a
 * command `init` writes (`npx -y --prefer-offline @yakcc/cli@<version>`) runs this build, as it
 * would run the published version of that number, and not the published build of the same number.
 * Resolves to the registry's URL, the tarball's manifest and `stop`.
 */
async function servePackedCli(tgz, cwd) {
  const manifest = JSON.parse(run("tar", ["-xzOf", tgz, "package/package.json"], { cwd }).stdout);
  const bytes = readFileSync(tgz);
  const reg = spawn(process.execPath, ["-e", REGISTRY, tgz, JSON.stringify(manifest)], {
    stdio: ["ignore", "pipe", "inherit"],
    env: {
      ...ENV,
      INTEGRITY: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      SHASUM: createHash("sha1").update(bytes).digest("hex"),
    },
  });
  try {
    const url = await new Promise((res, rej) => {
      reg.stdout.once("data", (d) => res(`http://127.0.0.1:${String(d).trim()}/`));
      reg.once("error", rej);
      setTimeout(() => rej(new Error("the registry did not start")), 10_000);
    });
    return { url, manifest, stop: () => reg.kill() };
  } catch (e) {
    reg.kill();
    throw e;
  }
}

async function withListener(name, body) {
  const log = join(scratch, `requests-${name}.log`);
  writeFileSync(log, "");
  const child = spawn(process.execPath, ["-e", LISTENER, log], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const port = await new Promise((res, rej) => {
      child.stdout.once("data", (d) => res(Number(String(d).trim())));
      child.once("error", rej);
      setTimeout(() => rej(new Error("the listener did not start")), 10_000);
    });
    const url = `http://127.0.0.1:${port}`;
    const seen = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
    const bodies = () =>
      existsSync(`${log}.bodies`)
        ? readFileSync(`${log}.bodies`, "utf8").split("\n").filter(Boolean)
        : [];
    return await body({ url, seen, bodies });
  } finally {
    child.kill();
  }
}

/**
 * What a project in one network mode does on the wire (#1661): `init`, a shave, then a hook call
 * on a Write, with the commons and the telemetry endpoint both pointed at a listener.
 */
async function modeRun(name, initArgs, extraEnv = {}) {
  const dir = join(scratch, `mode-${name}`);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "clamp.ts"), SOURCE_TS);
  return withListener(name, async ({ url, seen }) => {
    const env = {
      YAKCC_COMMONS_URL: url,
      YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
      YAKCC_TELEMETRY_DISABLED: "",
      ...extraEnv,
    };
    const go = (args, more = {}) => run(bin(), args, { cwd: dir, env, timeout: 900_000, ...more });
    const init = go(["init", ...initArgs, "--skip-hooks"]);
    const shave = go(["shave", "src", "--offline"]);
    const hook = go(["hook-intercept"], {
      input: JSON.stringify({
        session_id: `ship-gate-${name}`,
        hook_event_name: "PreToolUse",
        tool_name: "Write",
        tool_input: { file_path: join(dir, "src", "sum.ts"), content: SOURCE_HOOK_WRITE },
      }),
    });
    // The hook's work, and a send that was started, may outlive the command.
    await new Promise((r) => setTimeout(r, 4_000));
    const failed = [
      ["init", init],
      ["shave", shave],
      ["hook-intercept", hook],
    ].filter(([, r]) => r.code !== 0);
    return {
      init,
      shave,
      requests: seen(),
      stored: Number(/stored: (\d+) new/.exec(shave.out)?.[1] ?? 0),
      failed: failed.map(([n, r]) => `${n} exited ${r.code}: ${tail(r.out, 3)}`).join("; "),
    };
  });
}

/** Every file under a directory, as sorted relative paths (node_modules and .git left out). */
function tree(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      if (name === "node_modules" || name === ".git") continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out;
}

/** Speak MCP over stdio to the server a project's .mcp.json names. */
/**
 * A fetched file without the notice header `yakcc_get_module` heads it with (#2960 row 6): the
 * package, its licence and its copyright lines, one block per package. A file without one is
 * returned as it is.
 */
function withoutNoticeHeader(text) {
  return text.replace(
    /^(\/\/ From [^\n]*; its notice is in THIRD-PARTY-NOTICES\.md\.\n(\/\/ (?!From )[^\n]*\n)*)+/,
    "",
  );
}

async function mcpSession(entry, calls, cwd = project) {
  // In a process group of its own: `.mcp.json`'s `npx` runs the server under `npm exec` and a
  // shell, and a SIGTERM to `npm exec` alone left the server running after the session (its
  // background work then wrote into a project the gate was removing; #1667 12-26, the fetch's
  // ladder). The session ends as a client ends it: SIGTERM to every process of the server.
  const group = process.platform !== "win32";
  // `.mcp.json` names the CLI by its version (`npx @yakcc/cli@<version>`), and npx takes it from
  // the directory's `node_modules` when it is there. A step's own directory has none, so npx asked
  // the registry: for a version not yet published (the release's own version bump,
  // cneckar/yakcc#2924) the server never started. Every session runs the packed CLI the gate
  // installed.
  if (cwd !== project && !existsSync(join(cwd, "node_modules")))
    symlinkSync(join(project, "node_modules"), join(cwd, "node_modules"), "junction");
  const child = spawn(entry.command, entry.args ?? [], {
    cwd,
    env: { ...ENV, ...(entry.env ?? {}), PATH: `${dirname(bin())}:${ENV.PATH}` },
    stdio: ["pipe", "pipe", "pipe"],
    detached: group,
  });
  let buffer = "";
  let stderr = "";
  const waiting = new Map();
  child.stdout.on("data", (d) => {
    buffer += d;
    for (;;) {
      const nl = buffer.indexOf("\n");
      if (nl === -1) break;
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line === "") continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && waiting.has(msg.id)) {
          waiting.get(msg.id)(msg);
          waiting.delete(msg.id);
        }
      } catch {
        // Not a JSON-RPC line: a server must not write these to stdout, but the step reports
        // whether the calls were answered, so it is left to that.
      }
    }
  });
  child.stderr.on("data", (d) => {
    stderr += d;
  });
  const exited = new Promise((res) => child.on("exit", (code) => res(code)));
  const failed = new Promise((res) => child.on("error", (e) => res(e)));
  let id = 0;
  const request = (method, params, timeoutMs = 60_000) =>
    new Promise((res, rej) => {
      const mine = ++id;
      const timer = setTimeout(() => {
        waiting.delete(mine);
        rej(new Error(`no answer to ${method} in ${timeoutMs} ms; stderr: ${tail(stderr, 4)}`));
      }, timeoutMs);
      waiting.set(mine, (msg) => {
        clearTimeout(timer);
        res(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: mine, method, params })}\n`);
    });
  try {
    const first = await Promise.race([
      request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "yakcc-ship-gate", version: "1" },
      }),
      exited.then((code) => {
        throw new Error(`the server exited (${code}) before answering; stderr: ${tail(stderr, 4)}`);
      }),
      failed.then((e) => {
        throw new Error(`the server could not be started: ${e.message}`);
      }),
    ]);
    if (first.error) throw new Error(`initialize: ${JSON.stringify(first.error)}`);
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    let ended;
    child.once("exit", (code, signal) => {
      ended = { code, signal };
    });
    // The server's state, for a step that reports why it stopped hearing from it.
    const server = () => ({
      alive: ended === undefined,
      how:
        ended === undefined ? "" : ended.signal ? `signal ${ended.signal}` : `code ${ended.code}`,
      stderr: tail(stderr, 4),
      said: stderr,
    });
    return await calls(request, child.pid, server);
  } finally {
    const alive = () => {
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    if (group && child.pid !== undefined) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill();
      }
    } else child.kill();
    // Wait for it to exit (#1667, steward 12-25 08:40): a server ended by SIGTERM sends the events
    // still in flight before it exits, and a step that reads what was sent as soon as the kill is
    // issued raced that send (funnel-events lost its global `fetch` event on a loaded runner).
    // Bounded above the server's own exit flush (FUNNEL_EXIT_FLUSH_MS, 1 s): every process of
    // the group, not only `npm exec`.
    await Promise.race([exited, failed, new Promise((res) => setTimeout(res, 5_000))]);
    for (
      let t = Date.now();
      group && child.pid !== undefined && alive() && Date.now() - t < 5_000;
    )
      await new Promise((res) => setTimeout(res, 100));
    // A server still alive here (its event loop busy on a loaded runner) went on beside what the
    // step did next: `kept-after-fetch`'s `hook-end` then settled the fetch ledger at the same time
    // as the server's own close, and read the events before the server wrote them ("kept: none" on
    // cneckar/yakcc#2763; lane:c, #1667 12-28). It is ended, and the step can say so.
    sessionOutlived = group && child.pid !== undefined && alive();
    if (sessionOutlived) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Gone between the check and the kill.
      }
    }
  }
}

/** Whether the last `mcpSession`'s server outlived its SIGTERM and the wait, and was killed. */
let sessionOutlived = false;

/** The processes, other than this one, whose command line names the scratch directory. */
function scratchProcesses() {
  if (process.platform === "win32") return [];
  const ps = spawnSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
  if (ps.status !== 0) return [];
  return ps.stdout
    .split("\n")
    .filter((l) => l.includes(scratch))
    .map((l) => Number(l.trim().split(/\s+/)[0]))
    .filter((pid) => pid > 0 && pid !== process.pid);
}

/**
 * The scratch directory removed once nothing runs from it (cneckar/yakcc#2731, shard 1): a hook's
 * detached child (the edit hook's `hook-intercept --background`, with a step's HOME) can still be writing
 * when the last step ends, and `rmSync`'s own retries only retry the final rmdir, so a directory
 * made after its listing (`hook-entry-as-written/.yakcc/models`) failed it with ENOTEMPTY. Waits
 * up to 120 s for those processes, ends the rest, then removes it, listing it again each try.
 */
async function removeScratch() {
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  for (let t = Date.now(); scratchProcesses().length > 0 && Date.now() - t < 120_000; )
    await sleep(500);
  for (const pid of scratchProcesses()) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(scratch, { recursive: true, force: true });
      return;
    } catch (e) {
      if (attempt >= 10 || !["ENOTEMPTY", "EBUSY", "EPERM"].includes(e.code)) throw e;
      await sleep(1000);
    }
  }
}

// ---------------------------------------------------------------------------
// The steps. Each returns { ok, detail }. `needs` names steps that must have passed.
// ---------------------------------------------------------------------------

const SOURCE_TS = `/**
 * Clamp a number into the closed range [low, high].
 * @param value - the number to clamp
 * @param low - the lower bound
 * @param high - the upper bound
 * @returns low when value is below it, high when value is above it, value otherwise
 */
export function clampToRange(value: number, low: number, high: number): number {
  if (value < low) {
    return low;
  }
  if (value > high) {
    return high;
  }
  return value;
}
`;

// Two contracts the L2 verifier decides at shave (#1421): one it proves, one it disproves
// (x + 1 is not above x for a large x, or NaN).
const SOURCE_L2_PROVEN = `/**
 * Bound a reading between a floor and a ceiling.
 * @requires floor <= ceiling
 * @requires reading === reading
 * @ensures result >= floor
 * @ensures result <= ceiling
 */
export function boundReading(reading: number, floor: number, ceiling: number): number {
  return reading < floor ? floor : reading > ceiling ? ceiling : reading;
}
`;
const SOURCE_L2_DISPROVEN = `/**
 * Step a counter up by one.
 * @ensures result > counter
 */
export function stepCounter(counter: number): number {
  return counter + 1;
}
`;

// Two implementations of one need, one much slower (#1694): check_duplicates finds them
// equivalent and times them, and the faster is registered as an improvement of the slower.
/** #2022: a root with an options parameter; `no_symbols` makes the locale table unreachable. */
// Babel's CommonJS, as validator ships it (#2022): the hoisted function reads _check, which the
// module assigns after declaring it, so the lifter holds _check in a cell.
const SOURCE_SPECIALIZE_CJS = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = isDigitText;
var _check = _interopRequireDefault(require("./check"));
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
var digits = /^[0-9]+$/;
function isDigitText(str, options) {
  (0, _check.default)(str);
  if (options && options.no_symbols) return digits.test(str);
  return /^[+-]?[0-9]+(\\.[0-9]+)?$/.test(str);
}
module.exports = exports.default;
module.exports.default = exports.default;
`;
/**
 * validator 13.15's util/merge.js as Babel ships it (`_typeof` reassigns its own binding), and a
 * check that merges its options with a module constant (isURL's shape, #2022 rules 7 and 8).
 */
const SOURCE_SPECIALIZE_MERGE = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = merge;
function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }
function merge() {
  var obj = arguments.length > 0 && arguments[0] !== undefined ? arguments[0] : {};
  var defaults = arguments.length > 1 ? arguments[1] : undefined;
  if (_typeof(obj) !== 'object' || obj === null) {
    obj = {};
  }
  for (var key in defaults) {
    if (typeof obj[key] === 'undefined') {
      obj[key] = defaults[key];
    }
  }
  return obj;
}
module.exports = exports.default;
module.exports.default = exports.default;
`;
const SOURCE_SPECIALIZE_MERGED = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = isWord;
var _merge = _interopRequireDefault(require("./merge"));
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
var defaults = { strict: false, suffix: "!", min: 3 };
function isWord(s, options) {
  options = (0, _merge.default)(options, defaults);
  if (options.strict) {
    return s.length > options.min && s.indexOf(" ") < 0;
  }
  return (s + options.suffix).length > options.min;
}
module.exports = exports.default;
module.exports.default = exports.default;
`;
const SOURCE_SPECIALIZE_CHECK = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = check;
function check(s) { if (typeof s !== "string") throw new TypeError("Expected a string"); }
module.exports = exports.default;
module.exports.default = exports.default;
`;

/**
 * A package of two CommonJS modules (#2124): `main.js` logs, then requires `helper.js`, which
 * logs as it runs; its root has a try statement. Emitted to TypeScript: no loader and no runtime
 * primitive, and it runs in the package's order.
 */
const SOURCE_ONE_SCOPE_MAIN = `var log = require("./log");
log.push("main");
var helper = require("./helper");
log.push("end");
function parsed(text) {
  try {
    return helper.twice(JSON.parse(text)) + ":" + log.join(",");
  } catch (e) {
    return "bad:" + log.join(",");
  }
}
module.exports = { parsed: parsed };
`;
const SOURCE_ONE_SCOPE_HELPER = `var log = require("./log");
log.push("helper");
exports.twice = function (x) {
  return x * 2;
};
`;
const SOURCE_ONE_SCOPE_LOG = "module.exports = [];\n";

// #2128: TypeScript's CommonJS shape. `use.js` reads `quiet` of `str.js` by key; `loud`, and the
// `check.js` only it needs, are not what `shout` reaches.
const SOURCE_KEYS_CHECK = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
function ok(x) {
  return typeof x === "string";
}
exports.ok = ok;
`;
const SOURCE_KEYS_STR = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.loud = exports.quiet = void 0;
const check_1 = require("./check");
function quiet(x) {
  return x + ".";
}
exports.quiet = quiet;
function loud(x) {
  if (!(0, check_1.ok)(x)) {
    throw new TypeError("not a string");
  }
  return x.toUpperCase();
}
exports.loud = loud;
`;
/** A class with a method nothing reads (#2128): `bump` reads `inc` and `value`, not `double`. */
const SOURCE_MEMBERS = `class Counter {
  constructor(n) {
    this.n = n;
  }
  inc() {
    return new Counter(this.n + 1);
  }
  double() {
    return new Counter(this.n * 2);
  }
  get value() {
    return this.n;
  }
}
export function bump(x: number): number {
  return new Counter(x).inc().value;
}
`;

/** A package's ES entry of `export *` lines (#2128): `twice` imports `inc` through it. */
const SOURCE_ENTRY = {
  "inc.mjs": "export function inc(x) {\n  return x + 1;\n}\nexport default inc;\n",
  "dec.mjs": 'export function dec(x) {\n  return x - 1;\n}\nexport const label = "unused";\n',
  "fx.mjs": "globalThis.__entryRan = (globalThis.__entryRan ?? 0) + 1;\nexport const on = true;\n",
  "index.mjs":
    'export * from "./inc.mjs";\nexport * from "./dec.mjs";\nexport * from "./fx.mjs";\n',
  "twice.mjs":
    'import { inc } from "./index.mjs";\nexport function twice(x) {\n  return inc(x * 2);\n}\n',
};

const SOURCE_KEYS_USE = `"use strict";
const str_1 = require("./str");
function shout(x) {
  return (0, str_1.quiet)(x) + "!";
}
exports.shout = shout;
`;

// A function over a string's UTF-16 code units: its length, a slice that splits a character past
// U+FFFF, and a code unit's number (#1313).
const SOURCE_UTF16 = `/** A string's length in code units, its first code unit as JSON, and the code of its second. */
export function unitsOf(text: string): string {
  return \`\${text.length} \${JSON.stringify(text.slice(0, 1))} \${text.charCodeAt(1)}\`;
}
`;

// A function over the platform's collections and bytes: a Map and a Set iterated in insertion
// order, array destructuring (the iterator protocol), and a double's bytes through a DataView (#1313).
const SOURCE_PLATFORM = `/** Each word's count in order, the first two distinct words, and the bytes of a double. */
export function tally(words: string[], x: number): string {
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  const [first, second] = [...new Set(words)];
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x, true);
  const out: string[] = [];
  for (const [w, n] of counts) out.push(w + n);
  return JSON.stringify([out, first, second, Array.from(new Uint8Array(view.buffer))]);
}
`;

// Two functions whose emitted TypeScript calls the DUC runtime's primitives: a try statement and
// an object rest (#2004).
const SOURCE_RUNTIME_PRIMITIVES = `/** The number a string parses to as JSON, or a fallback when it does not parse. */
export function parseOr(text: string, fallback: number): number {
  try {
    return Number(JSON.parse(text));
  } catch {
    return fallback;
  }
}

/** The keys of an object other than its id, sorted and joined by commas. */
export function otherKeys(o: { id: number; [k: string]: unknown }): string {
  const { id, ...rest } = o;
  return Object.keys(rest).sort().join(",") + ":" + id;
}
`;

// A CommonJS module whose function reads module bindings and a caught value: what `tsc --strict`
// cannot type without help (#2348).
// A function to compile on its own (the steward's 15:40 step: `yakcc compile`'s provenance).
const SOURCE_COMPILE = `"use strict";
/** Convert a number of whole weeks to days. */
function weeksToDays(weeks) {
  return weeks * 7;
}
module.exports = { weeksToDays };
`;

// A library of four exports, one with a helper, for a multi-root emit: two roots chosen.
const SOURCE_LIBRARY = `"use strict";
function cents(x) {
  return Math.round(x * 100);
}
function addPrices(a, b) {
  return (cents(a) + cents(b)) / 100;
}
function shout(s) {
  return String(s).toUpperCase() + "!";
}
function whisper(s) {
  return String(s).toLowerCase() + "...";
}
module.exports = { addPrices, shout, whisper, cents };
`;

const SOURCE_STRICT = `var second = 1000;
var minute = second * 60;
function toMillis(text) {
  try {
    var n = parseFloat(text);
    if (text.endsWith("m")) return n * minute;
    return n * second;
  } catch (e) {
    return e.message;
  }
}
module.exports = { toMillis };
`;

// A Babel module whose general path reads a table module that the bound path never reaches.
const SOURCE_SPECIALIZE_SPLIT = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = isDigitText;
var _check = _interopRequireDefault(require("./check"));
var _marks = require("./marks");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
function isDigitText(str, options) {
  (0, _check.default)(str);
  if (options && options.no_symbols) return /^[0-9]+$/.test(str);
  var mark = _marks.decimal[(options && options.locale) || "en-US"];
  return new RegExp("^[+-]?([0-9]*[" + mark + "])?[0-9]+$").test(str);
}
module.exports = exports.default;
module.exports.default = exports.default;
`;
const SOURCE_SPECIALIZE_MARKS = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decimal = void 0;
var decimal = { "en-US": ".", "de-DE": ",", "fr-FR": ",", "ar-EG": "\u066b", "markOfTheMarksTable": "." };
exports.decimal = decimal;
`;

/**
 * A Babel-compiled package's entry (#2128, validator's shape): each module through Babel's interop
 * helpers, one object of their functions, and the `exports.default = o` trailer. A task reads one
 * function off the default import, as a method.
 */
const BABEL_LIB = (name, body, extra = "") =>
  [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    `exports.default = ${name};`,
    extra,
    `function ${name}(s) { ${body} }`,
    "module.exports = exports.default;",
    "module.exports.default = exports.default;",
    "",
  ].join("\n");
// Babel's anonymous default export (#2128): `exports.default = function (…) { … }`, the form the
// held-out emit census found in babel-register and three babel-plugin-* packages.
const SOURCE_BABEL_DEFAULT = {
  "package.json": JSON.stringify({ name: "bdef", version: "1.0.0", main: "lib/index.js" }),
  "lib/step.js": [
    '"use strict";',
    "exports.__esModule = true;",
    "exports.default = function (n) { return n * 2; };",
    'module.exports = exports["default"];',
    "",
  ].join("\n"),
  "lib/index.js": [
    '"use strict";',
    "exports.__esModule = true;",
    'var _step = require("./step");',
    "var _step2 = _interopRequireDefault(_step);",
    "exports.default = function (_ref) {",
    '  return { name: "bdef", twice: (0, _step2.default)(_ref.n) };',
    "};",
    "function _interopRequireDefault(obj) { return obj && obj.__esModule ? obj : { default: obj }; }",
    'module.exports = exports["default"];',
    "",
  ].join("\n"),
};

/**
 * A CommonJS module that lists a directory beside its file at load (#2128: eslint-plugin-jest lists
 * its rules directory by `__dirname`). The emitted module is not that file, so `yakcc emit` refuses
 * it, naming `__dirname`, rather than writing a module that throws where it loads.
 */
const SOURCE_DIRNAME = {
  "index.js": [
    '"use strict";',
    'const path = require("path");',
    'const fs = require("fs");',
    'const names = fs.readdirSync(path.join(__dirname, "parts")).sort();',
    "function partNames(sep) {",
    "  return names.join(sep);",
    "}",
    "exports.partNames = partNames;",
    "",
  ].join("\n"),
  "parts/a.js": "module.exports = 1;\n",
  "parts/b.js": "module.exports = 2;\n",
};

/**
 * A CommonJS module that declares `exports` (core-js's `_for-of.js`, #2128): `var exports =
 * module.exports = f` is the wrapper's own binding, and a write through it is its module's exports.
 */
const SOURCE_VAR_EXPORTS = {
  "forof.js": [
    "var BREAK = {};",
    "var exports = module.exports = function (list, fn) {",
    "  for (var i = 0; i < list.length; i++) if (fn(list[i]) === BREAK) return BREAK;",
    "};",
    "exports.BREAK = BREAK;",
    "",
  ].join("\n"),
  "index.js": [
    '"use strict";',
    'var forOf = require("./forof");',
    "function firstOver(list, n) {",
    "  var found;",
    "  forOf(list, function (x) { if (x > n) { found = x; return forOf.BREAK; } });",
    "  return found;",
    "}",
    "exports.firstOver = firstOver;",
    "",
  ].join("\n"),
};

// A host's global object found as core-js's `_global.js` finds it (#2128): `window` is read only
// where `typeof window` says it is there, which in Node it is not.
const SOURCE_GLOBAL_ARM = {
  "global.js": [
    "module.exports = typeof window != 'undefined' && window.Math == Math",
    "  ? window",
    "  : typeof self != 'undefined' && self.Math == Math ? self : Function('return this')();",
    "",
  ].join("\n"),
  "index.js": [
    '"use strict";',
    'var host = require("./global");',
    "function hostMax(a, b) {",
    "  return host.Math.max(a, b);",
    "}",
    "exports.hostMax = hostMax;",
    "",
  ].join("\n"),
};

const SOURCE_BABEL_ENTRY = {
  "lib/isA.js": BABEL_LIB("isA", 'return s === "a";'),
  // What the held-out census kept (#2128): the exports chain, `new Set` and `Object.keys` on
  // literals. No effect at load: left out.
  "lib/isB.js": BABEL_LIB(
    "isB",
    "return bTable[s] === true || bSet.has(s) || bKeys.length < 0;",
    "var bTable = exports.bTable = { b: true };\nvar bSet = new Set(['bb']);\nvar bKeys = Object.keys(bTable);",
  ),
  // A loop filling the module's own table at load: a form the census removed, so an effect, kept.
  "lib/isC.js": BABEL_LIB(
    "isC",
    "return cTable[s] === true;",
    "var cTable = { c: true };\nvar cMore = ['cc'];\nfor (var i = 0, k; i < cMore.length; i++) { k = cMore[i]; cTable[k] = true; }",
  ),
  "index.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.default = void 0;",
    'var _isA = _interopRequireDefault(require("./lib/isA"));',
    'var _isB = _interopRequireDefault(require("./lib/isB"));',
    'var _isC = _interopRequireDefault(require("./lib/isC"));',
    "function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }",
    "var api = { isA: _isA.default, isB: _isB.default, isC: _isC.default };",
    "var _default = exports.default = api;",
    "module.exports = exports.default;",
    "module.exports.default = exports.default;",
    "",
  ].join("\n"),
  "task.mjs": [
    'import api from "./index.js";',
    "export function task(s) {",
    "  return api.isA(s);",
    "}",
    "",
  ].join("\n"),
};

/**
 * CommonJS modules of lone arrow statements (#2128, cause B): semver's one-arrow function modules
 * under an index, and nanoid's module state a function assigns.
 */
const SOURCE_CJS_ARROWS = {
  "pool.js": [
    "let pool, offset",
    "let fill = (n) => {",
    "  if (!pool || pool.length < n) {",
    "    pool = new Array(n * 4).fill(7)",
    "    offset = 0",
    "  }",
    "  offset += n",
    "}",
    "let take = (n) => {",
    "  fill(n)",
    "  return pool.slice(offset - n, offset).length",
    "}",
    "module.exports = { take }",
    "",
  ].join("\n"),
  "inc.js": ["const inc = (x) => x + 1", "module.exports = inc", ""].join("\n"),
  "dec.js": ["const dec = (x) => x - 1", "module.exports = dec", ""].join("\n"),
  "index.js": [
    "const inc = require('./inc.js')",
    "const dec = require('./dec.js')",
    "module.exports = { inc, dec }",
    "",
  ].join("\n"),
  "task.mjs": [
    'import { inc } from "./index.js";',
    'import pool from "./pool.js";',
    "export function task(x) {",
    "  return inc(x) + pool.take(2);",
    "}",
    "",
  ].join("\n"),
};

/**
 * Two modules with the same first statement (#2022: Babel's `_assertString` import is one atom in
 * validator's isURL.js, isFQDN.js and isIP.js): a root specialized from one reads it from there.
 */
const SOURCE_SPECIALIZE_SHARED = {
  "util.js": `"use strict";
module.exports = function trim(s) {
  return String(s).trim();
};
`,
  "other.js": `"use strict";
var _u = require("./util");
function other(s) {
  return _u(s) + "!";
}
module.exports = other;
`,
  "check.js": `"use strict";
var _u = require("./util");
function trimCase(s, options) {
  if (options && options.lower) {
    return _u(s).toLowerCase();
  }
  if (options && options.upper) {
    return _u(s).toUpperCase();
  }
  return _u(s);
}
module.exports = trimCase;
`,
};

/** A general check whose option fixes the narrow need (#2022 step 3: the search decides the binding). */
const SOURCE_SPECIALIZE_DECIDED = `/** Whether a string is hexadecimal, optionally only in upper case, or with a 0x prefix. */
export function isHexText(str: string, options: { upper_only?: boolean; prefix?: boolean }): boolean {
  if (options && options.upper_only) {
    return /^[0-9A-F]+$/.test(str);
  }
  const body = options && options.prefix ? str.replace(/^0x/, "") : str;
  return /^[0-9a-fA-F]+$/.test(body);
}
`;

const SOURCE_SPECIALIZE = `const decimalBy: Record<string, string> = {
  "en-US": ".",
  "de-DE": ",",
  "fr-FR": ",",
  "ar-EG": "\u066b",
};

/** Whether a string is a number, optionally without a sign and in a locale's decimal mark. */
export function isNumberText(str: string, options: { no_symbols?: boolean; locale?: string }): boolean {
  if (options && options.no_symbols) {
    return /^[0-9]+$/.test(str);
  }
  const mark = options && options.locale ? decimalBy[options.locale] : ".";
  const pattern = new RegExp(\`^[+-]?([0-9]*[\${mark === undefined ? "." : mark}])?[0-9]+$\`);
  return pattern.test(str);
}
`;

const SOURCE_SLOW_REVERSE = `/** Reverse a string, character by character, the slow way. */
export function reverseSlowly(s: string): string {
  let out = "";
  for (let n = 0; n < 20000; n++) {
    out = "";
    for (let i = s.length - 1; i >= 0; i--) out = out + s[i];
  }
  return out;
}
`;
const SOURCE_FAST_REVERSE = `/** Reverse a string. */
export function reverseQuickly(s: string): string {
  return s.split("").reverse().join("");
}
`;

// What a service built on the engine imports (#1128). The last line holds only if the types
// are the real ones: against `any` the expected error does not come, and that is an error.
const CONSUMER_TS = `import { openRegistry, serveRegistry, shave, specHash } from "@yakcc/cli";
import type {
  BlockMerkleRoot, BlockOccurrenceEntry, BlockTripletRow, BootstrapManifestEntry, CandidateMatch,
  CanonicalAstHash, FindCandidatesByQueryOptions, FindCandidatesByQueryResult,
  FindCandidatesOptions, ForeignRefRow, IntentQuery, Provenance, QueryIntentCard, Registry,
  ServeHandle, ServeOptions, ShaveRegistryView, SourceFileGlueEntry, SpecHash, SpecYak,
  WorkspacePlumbingEntry,
} from "@yakcc/cli";

export type All = [
  BlockMerkleRoot, BlockOccurrenceEntry, BlockTripletRow, BootstrapManifestEntry, CandidateMatch,
  CanonicalAstHash, FindCandidatesByQueryOptions, FindCandidatesByQueryResult,
  FindCandidatesOptions, ForeignRefRow, IntentQuery, Provenance, QueryIntentCard, Registry,
  ServeHandle, ServeOptions, ShaveRegistryView, SourceFileGlueEntry, SpecHash, SpecYak,
  WorkspacePlumbingEntry,
];
export const used = [openRegistry, serveRegistry, shave, specHash];
export const root = (row: BlockTripletRow): BlockMerkleRoot => row.blockMerkleRoot;
// @ts-expect-error a registry is not a number
export const wrong: number = null as unknown as Registry;
`;

const SOURCE_C = `#include <stdint.h>
/* Adler-32 of a byte buffer. */
uint32_t adler32_bytes(const unsigned char *data, uint32_t length) {
  uint32_t a = 1, b = 0;
  for (uint32_t i = 0; i < length; i++) {
    a = (a + data[i]) % 65521u;
    b = (b + a) % 65521u;
  }
  return (b << 16) | a;
}
`;

/** A C function reading its unit's statics: a mutable counter and a constant table. */
const SOURCE_C_STATICS = `#include <stdint.h>
static uint32_t next_ticket = 1000;
static const uint32_t stride[4] = {1, 7, 13, 101};
/* Hands out the next ticket number from a running counter, advanced by one of four strides. */
uint32_t take_ticket(uint32_t kind) {
  uint32_t t = next_ticket;
  next_ticket += stride[kind & 3];
  return t;
}
`;

const SOURCE_C_MALLOC = `#include <stdlib.h>
/* Fills a freshly allocated buffer of several memory pages, one byte a page, and sums those bytes. */
int page_bytes_sum(int pages) {
  size_t size = (size_t)(pages & 127) * 4096 + 4096;
  unsigned char *p = malloc(size);
  int r = 0;
  for (size_t i = 0; i < size; i += 4096) { p[i] = (unsigned char)(i / 4096 * 3 + 1); r += p[i]; }
  free(p);
  return r;
}
`;

/** Calls an emitted native closure's export: `member argc args...` per line, in the runtime's text form. */
const NATIVE_HARNESS = `#include <stdio.h>
#include <stdint.h>
#include <string.h>
typedef uint64_t yk;
yk yk_read(FILE *); void yk_write(FILE *, yk);
yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);
extern yk ENTRY(void);
int main(void) {
  yk exports = ENTRY();
  char member[128]; unsigned argc;
  while (scanf("%127s %u", member, &argc) == 2) {
    yk argv[8];
    for (unsigned i = 0; i < argc; i++) argv[i] = yk_read(stdin);
    yk_write(stdout, yk_call_method(exports, member, strlen(member), argc, argv));
    fputc('\\n', stdout); fflush(stdout);
  }
  return 0;
}
`;

/** Atoms a peer holds beyond the seed, for the mirror step (#1862). */
const SOURCE_NEW_ATOMS = `/** Whether a ticket code is three capital letters, a dash and four digits. */
export function isTicketCode(code: string): boolean {
  if (code.length !== 8 || code[3] !== "-") return false;
  for (let i = 0; i < 8; i++) {
    if (i === 3) continue;
    const c = code.charCodeAt(i);
    if (i < 3 ? c < 65 || c > 90 : c < 48 || c > 57) return false;
  }
  return true;
}
`;

const SOURCE_C_LIBC = `#include <string.h>
/* Whether two buffers share a prefix; the length of a string, at most 64. */
int shares_prefix(const char *a, const char *b, unsigned n) { return memcmp(a, b, n % 32) == 0; }
size_t bounded_length(const char *s) { return strnlen(s, 64); }
`;

const SOURCE_CPP = `#include <cstddef>
#include <cstdint>
// A fixed-size ring of the last eight samples, and their running sum.
namespace yk {
class Ring {
 public:
  void push(int32_t x) {
    sum_ += x - buf_[at_];
    buf_[at_] = x;
    at_ = (at_ + 1) % 8;
  }
  int64_t sum() const { return sum_; }

 private:
  int32_t buf_[8] = {};
  size_t at_ = 0;
  int64_t sum_ = 0;
};
}  // namespace yk

extern "C" int64_t yk_ring_sum(int32_t start, int32_t step, uint32_t n) {
  yk::Ring r;
  for (uint32_t i = 0; i < n % 64; i++) r.push(start + (int32_t)i * step);
  return r.sum();
}
`;

const SOURCE_RUST_TOML = `[package]
name = "fletch"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["rlib"]
`;

const SOURCE_RUST = `/// Fletcher-16 checksum of a byte buffer.
#[no_mangle]
pub extern "C" fn fletcher16(data: *const u8, len: usize) -> u16 {
    let bytes = unsafe { std::slice::from_raw_parts(data, len) };
    let (mut a, mut b) = (0u16, 0u16);
    for &x in bytes {
        a = (a + x as u16) % 255;
        b = (b + a) % 255;
    }
    (b << 8) | a
}
`;

const SOURCE_PYTHON = `def half_down(n):
    """Half of an integer, rounded toward negative infinity."""
    return n // 2
`;

const SOURCE_HOOK_WRITE = `export function sumOfSquares(values: readonly number[]): number {
  let total = 0;
  for (const v of values) total += v * v;
  return total;
}
`;

// Functions whose \`name\` is observable (#1825): by binding, by key, by a computed key. Shaved
// only into the registry the mirror steps share, so no other step sees it.
const SOURCE_NAMED = `export function namesOf(k: string): string[] {
  const own = () => 0;
  const table = { plain: () => 1, [k]: () => 2 };
  return [own.name, table.plain.name, table[k].name];
}
`;

const SOURCE_MAIN = `const total = [1, 2, 3, 4].map((n) => n * n).reduce((a, b) => a + b, 0);
console.log("sum of squares " + total);
`;

/** True when an emit left a file, or a directory with something in it. */
const produced = (out) =>
  existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length > 0);

let treeBeforeInit = [];
let treeAfterInit = [];
let shavedRoot;

/** Runs `fn` with `registry` served on a local port; the server is stopped after. */
async function whileServing(registry, fn) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(
    bin(),
    ["federation", "serve", "--registry", registry, "--port", String(port), "--host", "127.0.0.1"],
    { cwd: scratch, env: ENV, stdio: "ignore" },
  );
  try {
    const remote = `http://127.0.0.1:${port}`;
    let up = false;
    for (let i = 0; i < 150 && !up; i++) {
      up = await fetch(`${remote}/schema-version`).then(
        (r) => r.ok,
        () => false,
      );
      if (!up) await new Promise((r) => setTimeout(r, 200));
    }
    if (!up) throw new Error(`federation serve of ${registry} did not answer /schema-version`);
    return await fn(remote);
  } finally {
    server.kill();
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** Runs `fn` with a proxy to `remote` that holds each request `ms` before forwarding it. */
async function withLatency(remote, ms, fn) {
  const target = new URL(remote);
  const proxy = createServer((req, res) => {
    setTimeout(() => {
      const up = request(
        {
          host: target.hostname,
          port: target.port,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
        },
      );
      up.on("error", () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(up);
    }, ms);
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${proxy.address().port}`);
  } finally {
    proxy.close();
  }
}

/** yakcc, without blocking the event loop (a proxy in this process must answer meanwhile). */
function yakccAsync(args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(bin(), args, { cwd: options.cwd ?? project, env: ENV });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    const timer = setTimeout(() => child.kill(), options.timeout ?? 300_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out });
    });
  });
}

/**
 * `yakcc emit` of each root into its own directory, as many at a time as the machine has CPUs (at
 * most 4): `args(i)` gives the arguments for the i-th. Each emit is its own process reading the
 * same registry, so the bytes are those of emits run one by one. The starter pack's 200 roots, two
 * strict emits each with the lift-back refusal, took 38 minutes in a row on CI (12-25); four at a
 * time, 18.6 minutes, and the readable step 10.2 (12-26).
 */
async function emitEach(count, args, cwd = project) {
  const results = new Array(count);
  let next = 0;
  const worker = async () => {
    while (next < count) {
      const i = next++;
      results[i] = await yakccAsync(args(i), { timeout: 600_000, cwd });
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(4, availableParallelism())) }, worker),
  );
  return results;
}

/** Every block root a registry holds, read through its served catalog (GET /v1/blocks). */
function catalogOf(registry) {
  return whileServing(registry, async (remote) => {
    const out = new Set();
    let after = null;
    for (;;) {
      const query = after === null ? "limit=1000" : `limit=1000&after=${after}`;
      const page = await (await fetch(`${remote}/v1/blocks?${query}`)).json();
      for (const b of page.blocks) out.add(b);
      if (page.nextCursor === null || page.blocks.length === 0) return out;
      after = page.nextCursor;
    }
  });
}

// Release exit criterion 4 (#2345, #2346): the lookup's latency, warm, on CI's runner, and the
// first lookup after init. The needs are generic, written before any run, and are about how long a
// lookup takes, not what it finds (relevance is measured with the starter pack, #2348). Bars fixed
// in the plan: the compact lookup's p95 at most 300 ms over at least 200 calls; a lookup that runs
// candidates at most 5 s p95 (p50 reported); the first lookup after init at most 5 s.
const LOOKUP_NEEDS = [
  [
    "Check whether a string is a syntactically valid email address.",
    [
      [["a@b.co"], true],
      [["nope"], false],
    ],
  ],
  [
    "Convert a string to a lowercase URL slug.",
    [
      [["Hello World"], "hello-world"],
      [["A  b"], "a-b"],
    ],
  ],
  [
    "Parse a duration like 1h30m into milliseconds.",
    [
      [["1h"], 3600000],
      [["30m"], 1800000],
    ],
  ],
  [
    "Compute the CRC32 checksum of a string.",
    [
      [["hello"], 907060870],
      [[""], 0],
    ],
  ],
  [
    "Encode a string as base64url without padding.",
    [
      [["hi"], "aGk"],
      [["?"], "Pw"],
    ],
  ],
  [
    "Compare two semantic version strings and return -1, 0 or 1.",
    [
      [["1.2.3", "1.2.4"], -1],
      [["2.0.0", "2.0.0"], 0],
    ],
  ],
  [
    "Check whether an IPv4 address is inside a CIDR range.",
    [
      [["10.0.0.5", "10.0.0.0/8"], true],
      [["11.0.0.1", "10.0.0.0/8"], false],
    ],
  ],
  [
    "Format a byte count as a human-readable size.",
    [
      [[1024], "1 KB"],
      [[0], "0 B"],
    ],
  ],
  [
    "Parse a URL query string into an object of strings.",
    [
      [["a=1&b=2"], { a: "1", b: "2" }],
      [[""], {}],
    ],
  ],
  [
    "Topologically sort a dependency graph given as an adjacency object.",
    [
      [[{ a: ["b"], b: [] }], ["b", "a"]],
      [[{}], []],
    ],
  ],
  [
    "Deep-merge two plain objects.",
    [
      [[{ a: { x: 1 } }, { a: { y: 2 } }], { a: { x: 1, y: 2 } }],
      [[{}, {}], {}],
    ],
  ],
  [
    "Check whether a string is a valid UUID.",
    [
      [["123e4567-e89b-12d3-a456-426614174000"], true],
      [["x"], false],
    ],
  ],
  [
    "Convert a hex string to an array of bytes.",
    [
      [["ff00"], [255, 0]],
      [[""], []],
    ],
  ],
  [
    "Compute the delay before retry n with exponential backoff from 100 ms, capped at 10 s.",
    [
      [[0], 100],
      [[3], 800],
    ],
  ],
  [
    "Escape a string for safe inclusion in HTML text.",
    [
      [["<a>"], "&lt;a&gt;"],
      [["x"], "x"],
    ],
  ],
  [
    "Split one CSV line with quoted fields into an array of strings.",
    [
      [['a,"b,c",d'], ["a", "b,c", "d"]],
      [["x"], ["x"]],
    ],
  ],
  [
    "Match a file path against a glob pattern with * and **.",
    [
      [["src/a.ts", "src/*.ts"], true],
      [["src/a/b.ts", "src/*.ts"], false],
    ],
  ],
  [
    "Compute the Levenshtein edit distance between two strings.",
    [
      [["kitten", "sitting"], 3],
      [["", ""], 0],
    ],
  ],
  [
    "Check whether a five-field cron expression is valid.",
    [
      [["* * * * *"], true],
      [["* *"], false],
    ],
  ],
  [
    "Compare two strings for equality in constant time.",
    [
      [["abc", "abc"], true],
      [["abc", "abd"], false],
    ],
  ],
].map(([need, ex]) => ({ need, examples: ex.map(([args, returns]) => ({ args, returns })) }));

/**
 * The requests the README's first screen offers a new user, each with the starter-pack atom it must
 * decide reuse of (`says` is the README's wording; the step fails if the README stops saying it).
 */
const README_EXAMPLES = [
  {
    says: "format a byte count",
    need: "Format a number of bytes as a human-readable string like 1.31KB.",
    examples: [
      { args: [1337], returns: "1.31KB" },
      { args: [0], returns: "0B" },
    ],
    reuses: "bytes@",
  },
  {
    says: "format a duration",
    need: "Format a duration in milliseconds as a short human-readable string.",
    examples: [
      { args: [1337], returns: "1.3s" },
      { args: [90061000], returns: "1d 1h 1m 1s" },
    ],
    reuses: "pretty-ms@",
  },
  {
    // Not "parse a size like 1.5MB": on the 105-root pack, bytes.parse, bytes() and @tkh44/bytes'
    // parse all reproduce those examples, and the lookup rightly asks for one that tells them apart.
    // Not "compute a CRC-32 checksum" since the 200-root pack (12-25): two CRC-32s reproduce ASCII
    // examples, and neither hashes a string's UTF-8 bytes past ASCII, so neither is right for the
    // words (the steward, #2348 12-25 18:45 item 2; the guide's reuse example, #1667 19:45 item 4).
    says: "escape a JSON Pointer token",
    need: "Escape a reference token for a JSON Pointer (RFC 6901): ~ becomes ~0 and / becomes ~1.",
    examples: [
      { args: ["a/b"], returns: "a~1b" },
      { args: ["m~n"], returns: "m~0n" },
    ],
    reuses: "rfc6902@",
  },
];

/** The project's MCP server, serving the lookup (the compact surface; #2347). */
function lookupEntry(dir = project) {
  const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
  return entry && { ...entry, env: { ...(entry.env ?? {}), YAKCC_MCP_TOOLS: "compact" } };
}

/** One yakcc_lookup call through `request`, timed; throws on an error answer. */
async function timedLookup(request, args) {
  const t = performance.now();
  const r = await request("tools/call", { name: "yakcc_lookup", arguments: args }, 300_000);
  const ms = performance.now() - t;
  if (r.error || r.result?.isError)
    throw new Error(`yakcc_lookup: ${JSON.stringify(r.error ?? r.result).slice(0, 200)}`);
  return ms;
}

const quantile = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
};

/** The functions lookup-decides shaves and asks for, one per case so neither finds the other's. */
const LOOKUP_DECIDES = {
  // An admitted starter-pack atom, from the seed `init` installed (the steward, #1667 12-22 13:40):
  // nothing is shaved first. The README's first example.
  pack: {
    dir: "src-pack",
    seeded: "bytes@",
    need: "Format a number of bytes as a human-readable string like 1.31KB.",
    examples: [
      { args: [1337], returns: "1.31KB" },
      { args: [0], returns: "0B" },
    ],
    call: (f) => `${f}(1337), ${f}(100)`,
    prints: "1.31KB 100B",
  },
  file: {
    dir: "src-lf",
    file: "year.ts",
    source:
      "/** The number of days in a Gregorian year: 366 in a leap year, else 365. */\nexport function daysInYear(year: number): number {\n  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;\n}\n",
    need: "The number of days in a given Gregorian year, 366 in a leap year and 365 otherwise.",
    examples: [
      { args: [2024], returns: 366 },
      { args: [2023], returns: 365 },
      { args: [1900], returns: 365 },
      { args: [2000], returns: 366 },
    ],
    call: (f) => `${f}(2000), ${f}(2100)`,
    prints: "366 365",
  },
};

/**
 * lookup-decides (#2347): shave a case's function (its directory, or with `shaveFile` the one
 * file), then, through .mcp.json's server as init writes it, a yakcc_lookup with examples must
 * decide reuse of that function and yakcc_get_module write it into a file that runs.
 */
/** The starter-pack module lookup-decides fetched: what stats-counts-reuse looks for. */
let packReused;

async function lookupDecides(c, shaveFile) {
  const dir = c.dir;
  // A function of this project's own, shaved first (lookup-decides-file: one file, which records the
  // same module root, #2402), or an atom the seed holds (`seeded`, lookup-decides on the starter
  // pack, whose contents admitted.json fixes).
  if (c.seeded === undefined) {
    mkdirSync(join(project, dir), { recursive: true });
    writeFileSync(join(project, dir, c.file), c.source);
    const shaved = yakcc(["shave", shaveFile ? `${dir}/${c.file}` : dir, "--offline"], {
      timeout: 900_000,
    });
    if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
  }
  // The surface a user gets: .mcp.json's server as written, no YAKCC_MCP_TOOLS (steward, #2347).
  const entry = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
  if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
  const file = join(project, `${dir}-run.mjs`);
  try {
    const r = await mcpSession(entry, async (request) => {
      const text = (a) => a.result?.content?.map((c) => c.text ?? "").join("") ?? "";
      const lookup = async () =>
        text(
          await request(
            "tools/call",
            {
              name: "yakcc_lookup",
              arguments: {
                need: c.need,
                examples: c.examples,
              },
            },
            300_000,
          ),
        );
      // A new server's first lookup can run out of its budget starting the runner; that cold
      // start is first-lookup's to measure. This step asks once more, warm, in the same server.
      let answer = await lookup();
      let warm = false;
      if (!/^Decision — reuse /m.test(answer)) {
        answer = await lookup();
        warm = true;
      }
      const id = /^Decision — reuse (\S+):/m.exec(answer)?.[1];
      if (id === undefined) return { answer, warm };
      const name = id.split("#").pop();
      const got = JSON.parse(
        text(
          await request(
            "tools/call",
            {
              name: "yakcc_get_module",
              arguments: {
                id,
                into: `${dir}-run.mjs`,
                append: `console.log(${c.call(name)});`,
              },
            },
            240_000,
          ),
        ) || "{}",
      );
      return { answer, id, got, warm };
    });
    if (r.id === undefined)
      return {
        ok: false,
        detail: `${r.warm ? "warm: " : ""}${r.answer.split("\n").slice(0, 4).join(" ⏎ ").slice(0, 400)}`,
      };
    if (!r.got?.wrote) return { ok: false, detail: JSON.stringify(r.got).slice(0, 200) };
    const ran = run(process.execPath, [file]);
    if (c === LOOKUP_DECIDES.pack) packReused = r.id;
    return {
      ok: r.id.startsWith(c.seeded ?? `${dir}/`) && ran.code === 0 && ran.out.trim() === c.prints,
      detail: `reuse ${r.id}${r.warm ? " (second lookup, warm)" : ""}; ${file.split("/").pop()} prints ${ran.out.trim() || tail(ran.out, 2)}`,
    };
  } catch (e) {
    return { ok: false, detail: e.message };
  }
}

/**
 * Whether the project's seed texts hold a readable text under the key this build computes for a
 * root (first-fetch-fast; the steward, #1667 12-26 13:20): the computation the fetch makes
 * (packages/mcp-registry/src/tools/modules.ts), with the repository's built packages, which are
 * the code the gate packed.
 */
async function seedHoldsReadableKey(id, name) {
  const dist = (p) => pathToFileURL(join(REPO, "packages", p, "dist", "index.js")).href;
  try {
    const { openRegistry } = await import(dist("registry"));
    const { collectClosure, resolveGraphRoot } = await import(dist("compile"));
    const duc = await import(dist("duc"));
    const registry = await openRegistry(join(project, ".yakcc", "registry.sqlite"));
    try {
      const root = await resolveGraphRoot(registry, id);
      const closure = await collectClosure(registry, [root]);
      const [lowered] = duc.emitClosure(closure, "ts", { name });
      if (lowered === undefined || typeof lowered.contents !== "string")
        return { error: `${id} has no TypeScript lowering` };
      const stored = duc.storedFunctions(lowered.from ?? closure);
      const key = duc.readableKey(name, lowered.contents, stored, closure);
      const seed = JSON.parse(
        readFileSync(join(project, ".yakcc", duc.READABLE_SEED_FILE), "utf8"),
      );
      const texts = seed.format === 1 && typeof seed.texts === "object" ? seed.texts : {};
      return { key, present: Object.hasOwn(texts ?? {}, key) };
    } finally {
      await registry.close();
    }
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * The gate step for an agent `init --ide` sets up by its files (#2793 P2; the steward, #1667 12-28
 * 16:45 and 17:45), with no model call. In a new project, `init --local --ide <agent>` must write
 * the yakcc server into the agent's MCP file as `.mcp.json` has it for Claude Code (this version
 * of @yakcc/cli, by npx), the discovery prompt into its rules file with the header that applies it
 * to every request, and nothing of another agent's. Then a server started exactly as that MCP file
 * says must decide a lookup with examples, write a fetch into `src/`, and record it kept when the
 * session closes. That proves the files and the server, not that the agent reads them: the step
 * is named "set up". No hook is written for these agents, so no cards are shown.
 */
async function agentSetupStep(spec) {
  const dir = join(scratch, `${spec.ide}-set-up`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
  symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
  const made = yakcc(["init", "--local", "--ide", spec.ide], { cwd: dir, timeout: 900_000 });
  if (made.code !== 0) return { ok: false, detail: `init ${failedWith(made, 3)}` };
  const misses = [];
  const read = (rel) => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), "utf8") : null);
  let entry;
  try {
    entry = JSON.parse(read(spec.mcpFile) ?? "{}").mcpServers?.yakcc;
  } catch (e) {
    misses.push(`${spec.mcpFile} is not JSON: ${e.message}`);
  }
  // As `.mcp.json` has it for Claude Code (YAKCC_MCP_ENTRY): this version of @yakcc/cli, by npx.
  const version = JSON.parse(
    readFileSync(join(project, "node_modules", "@yakcc", "cli", "package.json"), "utf8"),
  ).version;
  const args = entry?.args ?? [];
  if (entry?.command !== "npx" || args.at(-1) !== "mcp" || args.at(-2) !== `@yakcc/cli@${version}`)
    misses.push(
      `${spec.mcpFile} has ${JSON.stringify(entry)}, not \`npx … @yakcc/cli@${version} mcp\``,
    );
  const rules = read(spec.rulesFile) ?? "";
  const prompt = read(".yakcc/discovery-prompt.md") ?? "";
  if (!spec.header.test(rules) || prompt === "" || !rules.endsWith(prompt))
    misses.push(
      `${spec.rulesFile} is not the discovery prompt as a rule applied to every request (${rules.length} characters)`,
    );
  // init ran the entry it wrote as `registry check`, from the agent's own MCP file (#2793 P2).
  if (!made.out.includes("MCP server verified"))
    misses.push(`init did not verify the MCP entry in ${spec.mcpFile}: ${tail(made.out, 2)}`);
  for (const stray of spec.stray)
    if (existsSync(join(dir, stray))) misses.push(`${stray} was written`);
  if (misses.length > 0 || entry === undefined) return { ok: false, detail: misses.join("; ") };
  // A session as the agent starts it: the server from its own file, with examples.
  const telemetry = join(dir, "telemetry");
  let got;
  try {
    got = await mcpSession(
      { ...entry, env: { ...(entry.env ?? {}), YAKCC_TELEMETRY_DIR: telemetry } },
      async (request) => {
        const said = await request(
          "tools/call",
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
          300_000,
        );
        const text = said.result?.content?.map((c) => c.text ?? "").join("") ?? "";
        const id = /^Decision — reuse (\S+):/m.exec(text)?.[1];
        if (id === undefined) return { error: `the lookup did not decide: ${text.slice(0, 160)}` };
        const name = id.split("#").at(-1);
        const fetched = await request(
          "tools/call",
          {
            name: "yakcc_get_module",
            arguments: {
              id,
              into: "src/bytes.ts",
              append: `export const shown = ${name}(1337);`,
            },
          },
          300_000,
        );
        return {
          id,
          fetched: fetched.result?.content?.map((c) => c.text ?? "").join("") ?? "",
        };
      },
      dir,
    );
  } catch (e) {
    return { ok: false, detail: e.message };
  }
  if (got.error) return { ok: false, detail: got.error };
  const written = read("src/bytes.ts") ?? "";
  if (!written.includes("export const shown"))
    return { ok: false, detail: `the fetch wrote nothing: ${got.fetched.slice(0, 160)}` };
  // The server settles the fetch when its session ends (#2031).
  const funnel = join(telemetry, "funnel");
  const events = (existsSync(funnel) ? readdirSync(funnel) : [])
    .flatMap((f) => readFileSync(join(funnel, f), "utf8").split("\n"))
    .filter(Boolean)
    .flatMap((l) => JSON.parse(l).events ?? []);
  const kept = events.filter((e) => e.kind === "kept");
  const ok = kept.some((k) => k.verdict === "unchanged" && k.called === true);
  const outlived = sessionOutlived
    ? "; the server outlived its SIGTERM by 10 s and was killed"
    : "";
  const kinds = ok
    ? ""
    : `; events: ${events.map((e) => e.kind).join(", ") || "none"}; ledger left: ${existsSync(join(dir, ".yakcc", "fetched.jsonl"))}`;
  return {
    ok,
    detail: `${ok ? "" : "no kept fetch recorded; "}files: ${spec.mcpFile} (the .mcp.json entry, verified by init), ${spec.rulesFile} (the discovery prompt, every request); the session decided reuse ${got.id}, wrote src/bytes.ts, kept: ${kept.map((k) => `${k.verdict}${k.called ? ", called" : ""}`).join("; ") || "none"}; no prompt hook for this agent, so no cards${outlived}${kinds}`,
  };
}

/**
 * The public fixture package noticed-clamp@1.0.0, MIT with a LICENSE, shaved once into a project
 * and registry of its own under `scratch` for the notice steps (#2960 row 6): fetch-notices,
 * compile-notices and build-notices. Not in the shared project: a public clamp in the shared
 * registry would be another step's candidate (kept-after-fetch searches for a clamp, and its
 * events must hold no root's name), and a notices file another step's stray file. Whichever of the
 * three runs first shaves it; the shave takes minutes.
 */
let noticedShaved;
function noticedPackage() {
  if (noticedShaved !== undefined) return noticedShaved;
  const base = join(scratch, "notices");
  const registry = join(base, ".yakcc", "registry.sqlite");
  const dir = join(base, "vendor-noticed");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(base, ".yakccrc.json"), JSON.stringify({ mode: "local" }));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "noticed-clamp",
      version: "1.0.0",
      license: "MIT",
      main: "index.js",
    }),
  );
  const copyright = "Copyright (c) 2019 Gate Fixture Author";
  const permission =
    'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction.';
  writeFileSync(join(dir, "LICENSE"), `MIT License\n\n${copyright}\n\n${permission}\n`);
  writeFileSync(
    join(dir, "index.js"),
    "/** Clamp a number into the closed range from lo to hi. */\nfunction clampInto(x, lo, hi) {\n  return x < lo ? lo : x > hi ? hi : x;\n}\nmodule.exports = { clampInto };\n",
  );
  // A module stored whole, for compile-notices and build-notices: index.js, CommonJS, is stored
  // as fragments that read what their file gives them, which `yakcc compile` and `yakcc build`
  // refuse (`refused: the compiled module reads ...`); an ES module's file is one block.
  writeFileSync(
    join(dir, "range.ts"),
    "/** The width of the closed range from lo to hi. */\nexport function rangeWidth(lo: number, hi: number): number {\n  return hi - lo;\n}\n",
  );
  const shaved = yakcc(["shave", "vendor-noticed", "--offline"], {
    cwd: base,
    env: { YAKCC_REGISTRY_PATH: registry },
    timeout: 900_000,
  });
  noticedShaved =
    shaved.code === 0
      ? { base, registry, copyright, permission }
      : { failed: `the shave of noticed-clamp: ${tail(shaved.out, 3)}` };
  return noticedShaved;
}

/**
 * The start of the block of noticed-clamp's range.ts (its rangeWidth, stored whole), as
 * `yakcc query --atoms` shows it (as compile-provenance finds one), or why there is none.
 */
function noticedRangeBlock({ base, registry }) {
  let rows;
  try {
    rows = JSON.parse(yakcc(["roots", "--json", "--registry", registry], { cwd: base }).out);
  } catch {
    return { failed: "yakcc roots --json is not JSON" };
  }
  const graphRoot = rows.find(
    (r) => r.name === "rangeWidth" && String(r.pkg).startsWith("noticed-clamp"),
  )?.graphRoot;
  if (!graphRoot)
    return { failed: `rangeWidth has no root: ${JSON.stringify(rows).slice(0, 200)}` };
  const q = yakcc(
    [
      "query",
      "The width of the closed range from lo to hi",
      "--atoms",
      "--top",
      "50",
      "--registry",
      registry,
    ],
    { cwd: base },
  );
  const line = q.out.split("\n").find((l) => l.includes(`root=${graphRoot.slice(0, 12)}`));
  const block = /block=([0-9a-f]{8,})/.exec(line ?? "")?.[1];
  return block
    ? { block }
    : { failed: `the query lists no block of ${graphRoot.slice(0, 12)}: ${tail(q.out, 2)}` };
}

const STEPS = [
  {
    id: "install",
    part: "all",
    issue: 1653,
    what: "The packed CLI installs into an empty directory with npm alone",
    async run(ctx) {
      writeFileSync(
        join(project, "package.json"),
        `${JSON.stringify({ name: "gate", private: true }, null, 2)}\n`,
      );
      const r = run("npm", ["install", "--no-audit", "--no-fund", ctx.tarball], {
        timeout: 900_000,
      });
      return {
        ok: r.code === 0 && existsSync(bin()),
        detail: r.code === 0 ? "installed" : tail(r.out),
      };
    },
  },
  {
    id: "help",
    part: "all",
    needs: ["install"],
    what: "`yakcc --help` runs",
    async run() {
      const r = yakcc(["--help"]);
      return { ok: r.code === 0 && r.out.includes("USAGE"), detail: tail(r.out, 2) };
    },
  },
  {
    id: "fresh-install-parity",
    part: "all",
    issue: 2346,
    needs: ["install"],
    what: "`yakcc --version` is the packed build's, and `--help` names the commands a fresh install must have",
    async run() {
      const packed = JSON.parse(
        readFileSync(join(project, "node_modules", "@yakcc", "cli", "package.json"), "utf8"),
      ).version;
      const v = yakcc(["--version"]);
      const help = yakcc(["--help"]).out;
      // Release exit criterion 1 (#2345): init, mcp, emit and roots, on every fresh install.
      const missing = ["init", "mcp", "emit", "roots", "query"].filter(
        (c) => !new RegExp(`^\\s+${c}\\b`, "m").test(help),
      );
      const version = v.out.trim();
      return {
        ok: v.code === 0 && version === packed && missing.length === 0,
        detail: [
          `--version ${version} (packed ${packed})`,
          missing.length
            ? `--help lacks: ${missing.join(", ")}`
            : "init, mcp, emit, roots, query listed",
        ].join("; "),
      };
    },
  },
  {
    id: "install-without-sharp",
    part: "all",
    issue: 1667,
    needs: ["install"],
    what: "Where `sharp`'s binaries cannot be downloaded (its hosts at a closed port, a fresh npm cache), the packed CLI installs with npm, without `sharp`, and `init` and a query that embeds work",
    async run(ctx) {
      // The steward, #1667 12-28 06:45: the gate's `install` failed once because sharp's install
      // script could not download its binary from GitHub, and its fallback build failed; that is
      // what a user behind a proxy gets from `npx @yakcc/cli init`. sharp came with transformers,
      // which only its image pipelines use; the CLI bundles transformers with sharp replaced.
      // A fresh npm cache: sharp keeps libvips in it, and a cached copy would install it anyway.
      const dir = join(scratch, "no-sharp");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"no-sharp","version":"1.0.0"}');
      const blocked = {
        npm_config_cache: join(scratch, "no-sharp-npm"),
        npm_config_sharp_binary_host: "http://127.0.0.1:9",
        npm_config_sharp_libvips_binary_host: "http://127.0.0.1:9",
      };
      const i = run("npm", ["install", "--no-audit", "--no-fund", ctx.tarball], {
        cwd: dir,
        timeout: 900_000,
        env: blocked,
      });
      if (i.code !== 0) return { ok: false, detail: `npm install ${failedWith(i, 3)}` };
      const sharp = existsSync(join(dir, "node_modules", "sharp"));
      // The bundles import the stub in sharp's place, and the bundled code's notices ship.
      const pkgDir = join(dir, "node_modules", "@yakcc", "cli");
      const importsSharp = readdirSync(join(pkgDir, "dist"))
        .filter((f) => f.endsWith(".js"))
        .some((f) =>
          /from\s*["']sharp["']|require\(["']sharp["']\)/.test(
            readFileSync(join(pkgDir, "dist", f), "utf8"),
          ),
        );
      const notices = existsSync(join(pkgDir, "THIRD-PARTY-NOTICES.md"));
      const cli = join(dir, "node_modules", ".bin", "yakcc");
      const made = run(cli, ["init", "--local", "--skip-hooks"], {
        cwd: dir,
        timeout: 600_000,
        input: "",
      });
      if (made.code !== 0) return { ok: false, detail: `init ${failedWith(made, 3)}` };
      const q = run(cli, ["query", "format a number of bytes as a human-readable string"], {
        cwd: dir,
        timeout: 600_000,
      });
      const first = q.out.split("\n").find((l) => /similarity=/.test(l)) ?? "";
      return {
        ok: !sharp && !importsSharp && notices && q.code === 0 && first !== "",
        detail: [
          sharp ? "sharp was installed" : "installed without sharp",
          importsSharp ? "dist imports sharp" : "dist does not import sharp",
          notices ? "third-party notices shipped" : "no THIRD-PARTY-NOTICES.md",
          "init ran",
          q.code === 0 && first !== ""
            ? `query: ${first.trim().slice(0, 90)}`
            : `query ${failedWith(q, 2)}`,
        ].join("; "),
      };
    },
  },
  {
    id: "types",
    part: "all",
    issue: 1128,
    needs: ["install"],
    what: "A TypeScript consumer typechecks against the installed package alone: the engine's types and `shave`",
    async run() {
      // Beside the project, not in it: the project's tree is compared by `uninstall-clean`.
      const dir = join(scratch, "consumer");
      mkdirSync(join(dir, "node_modules", "@yakcc"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        '{ "name": "consumer", "private": true, "type": "module" }\n',
      );
      const tools = run(
        "npm",
        ["install", "--no-audit", "--no-fund", "typescript@5", "@types/node@22"],
        {
          cwd: dir,
          timeout: 300_000,
        },
      );
      if (tools.code !== 0) return { ok: false, detail: tail(tools.out, 3) };
      symlinkSync(
        join(project, "node_modules", "@yakcc", "cli"),
        join(dir, "node_modules", "@yakcc", "cli"),
        "dir",
      );
      writeFileSync(join(dir, "use.ts"), CONSUMER_TS);
      const r = run(
        join(dir, "node_modules", ".bin", "tsc"),
        [
          "--noEmit",
          "--strict",
          "--module",
          "nodenext",
          "--moduleResolution",
          "nodenext",
          "--target",
          "es2022",
          "use.ts",
        ],
        { cwd: dir, timeout: 300_000 },
      );
      return { ok: r.code === 0, detail: r.code === 0 ? "typechecks" : tail(r.out, 4) };
    },
  },
  {
    id: "usage-errors",
    part: "all",
    issue: 1970,
    needs: ["install"],
    what: "an unknown option is a usage error, not a stack trace; `yakcc build --help` prints the usage",
    async run() {
      const bad = yakcc(["query", "--no-such-option"]);
      const help = yakcc(["build", "--help"]);
      const ok =
        bad.code === 1 &&
        bad.out.includes("error: Unknown option '--no-such-option'") &&
        !/node:internal|\n\s+at /.test(bad.out) &&
        help.code === 0 &&
        help.out.includes("USAGE");
      return {
        ok,
        detail: `query: exit ${bad.code}, ${tail(bad.out, 1)}; build --help: exit ${help.code}`,
      };
    },
  },
  {
    id: "init",
    part: 2,
    issue: 1653,
    needs: ["install"],
    what: "`yakcc init` sets a project up and seeds its registry",
    async run() {
      treeBeforeInit = tree(project);
      const r = yakcc(["init", "--local", "--ide", "claude-code"], { timeout: 900_000 });
      treeAfterInit = tree(project);
      const made = [
        ".yakcc/registry.sqlite",
        ".yakccrc.json",
        ".claude/settings.json",
        ".mcp.json",
      ].filter((f) => !existsSync(join(project, f)));
      return {
        ok: r.code === 0 && made.length === 0,
        detail:
          r.code !== 0
            ? `init ${failedWith(r)}`
            : made.length
              ? `missing: ${made.join(", ")}`
              : "project files written",
      };
    },
  },
  {
    id: "init-gitignore",
    part: 2,
    issue: 2346,
    needs: ["init"],
    what: "After `init`, `git add -A` in the project would not commit the registry or its caches, and would commit `.yakcc/manifest.json`",
    async run() {
      // The outside developer's path (#2346, 12-23): in three repositories of other people's,
      // `.yakcc/` was untracked and not ignored, registry and all. A copy of the project's
      // .yakcc/ in a repository of its own, so the project itself is not made one.
      const dir = join(scratch, "init-gitignore");
      mkdirSync(dir, { recursive: true });
      cpSync(join(project, ".yakcc"), join(dir, ".yakcc"), { recursive: true });
      const git = (args) => run("git", args, { cwd: dir });
      const made = git(["init", "-q"]);
      if (made.code !== 0) return { ok: false, detail: `git init: ${tail(made.out, 2)}` };
      const added = git(["add", "-A", "--dry-run"]);
      if (added.code !== 0) return { ok: false, detail: `git add: ${tail(added.out, 2)}` };
      const files = added.stdout
        .split("\n")
        .map((l) => /^add '(.*)'$/.exec(l.trim())?.[1])
        .filter((f) => f !== undefined);
      const local = files.filter((f) => /registry\.sqlite|\.cache\.json$/.test(f));
      const kept = files.includes(".yakcc/manifest.json");
      return {
        ok: local.length === 0 && kept,
        detail: `git would add: ${files.join(", ") || "nothing"}`,
      };
    },
  },
  {
    id: "seed-present",
    part: 1,
    issue: 1656,
    needs: ["init"],
    what: "A fresh project's registry is seeded with atoms",
    async run() {
      const require = createRequire(join(project, "package.json"));
      const Database = require("better-sqlite3");
      const db = new Database(join(project, ".yakcc", "registry.sqlite"), { readonly: true });
      const blocks = db.prepare("select count(*) n from blocks").get().n;
      db.close();
      return { ok: blocks > 0, detail: `${blocks} atoms after init` };
    },
  },
  {
    id: "embedder-matches-seed",
    part: 1,
    issue: 1667,
    needs: ["init"],
    what: "The installed CLI's embedder reproduces the pinned seed's stored vectors: for twenty seeded contracts, `yakcc query --atoms` with the contract's own text ranks that contract first, at an L2 distance of at most 0.1",
    async run() {
      // The steward, #1667 12-28 07:10, on cneckar/yakcc#2769: the CLI bundles transformers, so if
      // the bundle ever drifts from the model the seed was built with, search quietly degrades and
      // nothing else would say so. A contract's vector is the embedding of its canonical JSON text
      // (`generateEmbedding`), which the registry keeps as `spec_canonical_bytes`; a query with that
      // text as its whole behavior embeds exactly it. Machine variance, not drift (cneckar/yakcc#2772):
      // the model is int8, and a CPU's kernel path moves the vector a little and always the same
      // way. On one kind of CI runner the stored vectors come back to 6e-6; on the other kind, and
      // here, the largest of these twenty is 0.081776 every time (over 300 contracts at most 0.082,
      // median 0.004), and the bundle matches the unbundled embedder to 1e-4. Hence 0.1.
      // A different model, tokenizer or pooling lands near 1 or more.
      const require = createRequire(join(project, "package.json"));
      const Database = require("better-sqlite3");
      const db = new Database(join(project, ".yakcc", "registry.sqlite"), { readonly: true });
      const specs = db
        .prepare(
          "select spec_hash h, spec_canonical_bytes t from blocks group by spec_hash order by spec_hash limit 20",
        )
        .all();
      const specOf = db.prepare("select spec_hash h from blocks where block_merkle_root like ?");
      const misses = [];
      let worst = 0;
      for (const { h, t } of specs) {
        const text = Buffer.from(t).toString("utf8");
        const q = yakcc(["query", "--atoms", "--top", "1", text], { timeout: 300_000 });
        const m = /^1\. cosine=([0-9.]+) .*?block=([0-9a-f]+)/m.exec(q.out);
        if (q.code !== 0 || m === null) {
          misses.push(`${h.slice(0, 12)}: ${tail(q.out, 1)}`);
          continue;
        }
        const d = Number(m[1]);
        const same = specOf.all(`${m[2]}%`).some((r) => r.h === h);
        worst = Math.max(worst, d);
        if (!same || d > 0.1)
          misses.push(`${h.slice(0, 12)}: ${same ? "itself" : `block ${m[2]}`} at ${d}`);
      }
      db.close();
      return {
        ok: specs.length === 20 && misses.length === 0,
        detail:
          misses.length === 0
            ? `${specs.length} contracts each first for their own text; largest distance ${worst.toFixed(6)} (bar 0.1)`
            : `${misses.length} of ${specs.length}: ${misses.slice(0, 3).join("; ")}`,
      };
    },
  },
  {
    id: "seed-has-graphs",
    part: 1,
    issue: 1656,
    needs: ["init"],
    what: "Seeded atoms have graphs and links, so they can be emitted and composed",
    async run() {
      const require = createRequire(join(project, "package.json"));
      const Database = require("better-sqlite3");
      const db = new Database(join(project, ".yakcc", "registry.sqlite"), { readonly: true });
      const count = (t) => {
        try {
          return db.prepare(`select count(*) n from ${t}`).get().n;
        } catch {
          return -1;
        }
      };
      const blocks = count("blocks");
      const graphs = count("duc_implementations");
      db.close();
      return { ok: blocks > 0 && graphs > 0, detail: `${blocks} atoms, ${graphs} with a graph` };
    },
  },
  {
    id: "seed-links-close",
    part: 1,
    issue: 2306,
    needs: ["init"],
    what: "Every link of every graph in the installed seed names a contract the seed implements (an operation's link names an atom of the library every yakcc carries): a receiver closes a graph by its links, so a link to a contract nothing implements is a graph the commons refuses and an emit cannot follow (the steward, #1667 12-23 12:45)",
    async run() {
      const require = createRequire(join(project, "package.json"));
      const Database = require("better-sqlite3");
      const db = new Database(join(project, ".yakcc", "registry.sqlite"), { readonly: true });
      try {
        const links = db
          .prepare(
            "select count(*) n from duc_links where target_spec is not null and reason != 'operation'",
          )
          .get().n;
        const dangling = db
          .prepare(
            `select distinct l.symbol s, l.target_spec t from duc_links l where l.target_spec is not null
              and l.reason != 'operation' and not exists (select 1 from duc_implementations i where i.spec_hash = l.target_spec)`,
          )
          .all();
        const shown = dangling.slice(0, 5).map((d) => `${d.s} -> ${d.t.slice(0, 12)}`);
        return {
          ok: links > 0 && dangling.length === 0,
          detail: `${links} links, ${dangling.length} to a contract the seed does not implement${shown.length > 0 ? ` (${shown.join(", ")})` : ""}`,
        };
      } finally {
        db.close();
      }
    },
  },
  {
    id: "seed-has-catalog",
    part: 1,
    issue: 1871,
    needs: ["init"],
    what: "A fresh local project has every root of the pack the pinned seed was built from as a root, and module search finds one offline",
    async run() {
      // Nothing is shaved yet: every root comes from the seed, which since the seed switch is the
      // starter pack (the steward, #1667 12-22 13:40), not yakcc's own packages. The project is
      // `--local`, so the commons is never asked.
      // Every root of the pack the pinned seed was built from, exported or not (`--all`), by its
      // key: the package and the id in it. That pack is `seeded.json`, `admitted.json` as it was
      // at the pin's commit, held to the sha256 recorded beside the pin; `admitted.json` itself
      // runs ahead of it from a pack change's merge until the pin moves, which the nightly's
      // `seeded-check.mjs --equal` makes a red run (#2348, the steward 12-25 17:40).
      const roots = yakcc(["roots", "--all", "--json"]);
      const seededText = readFileSync(join(REPO, "bench", "starter-pack", "seeded.json"), "utf8");
      const pinned = /seededSha256: "([0-9a-f]{64})"/.exec(
        readFileSync(join(REPO, "packages", "cli", "src", "seed-asset.ts"), "utf8"),
      )?.[1];
      const seededSha = createHash("sha256").update(seededText).digest("hex");
      if (pinned !== seededSha)
        return {
          ok: false,
          detail: `seeded.json is ${seededSha.slice(0, 12)}, the pin records ${pinned?.slice(0, 12) ?? "no seededSha256"}`,
        };
      const admitted = JSON.parse(seededText).roots;
      let rows;
      try {
        rows = JSON.parse(roots.stdout);
      } catch {
        return { ok: false, detail: `yakcc roots --all --json: ${tail(roots.out, 2)}` };
      }
      const have = new Set(rows.map((r) => `${r.pkg}|${r.id}`));
      const absent = admitted.filter((a) => {
        const name = a.package.slice(0, a.package.lastIndexOf("@"));
        return !have.has(`${a.package}|${a.root.slice(name.length + 1)}`);
      });
      const listed = rows.length;
      if (roots.code !== 0 || absent.length > 0)
        return {
          ok: false,
          detail: `${absent.length} of ${admitted.length} roots of the pinned pack not in the catalog: ${absent
            .slice(0, 3)
            .map((a) => a.root)
            .join(", ")}`,
        };
      const q = yakcc(["query", "format a number of bytes as a human-readable string", "--roots"], {
        timeout: 300_000,
      });
      const hit = q.out.split("\n").find((l) => /\b[0-9a-f]{12,64}\b/.test(l)) ?? "";
      return {
        ok: q.code === 0 && hit !== "",
        detail: hit !== "" ? `${listed} roots; query: ${hit.trim().slice(0, 100)}` : tail(q.out, 2),
      };
    },
  },
  {
    id: "query-finds-roots",
    part: 1,
    issue: 2346,
    needs: ["init"],
    what: "On a fresh install, plain `yakcc query` with each of the README's three requests has the expected package function in its first three",
    async run() {
      // A stranger's first command (#2346, steward 12-23 07:40): roots by default, not atoms. The
      // requests are read from the README, so the README and this step cannot drift apart.
      const readme = readFileSync(join(REPO, "README.md"), "utf8");
      const asked = [...readme.matchAll(/^yakcc query "([^"]+)"$/gm)].map((m) => m[1]);
      const expected = [
        [/bytes/, /root=bytes@[^/]+\/index\.js#(format|bytes)\b/],
        [/cookie/, /root=\S*cookie\S*#parse\b/],
        // Any package's function that validates an address: on the 200-root pack (12-25) the
        // nearest is email-tld-validator's validateEmail, not a helper of a validator package.
        [/email/, /root=\S*email\S*#(isEmail|validate|validateEmail|validateEmailAddress)\b/],
      ];
      const misses = [];
      for (const [topic, want] of expected) {
        const request = asked.find((q) => topic.test(q));
        if (request === undefined) {
          misses.push(`README has no query about ${topic.source}`);
          continue;
        }
        const q = yakcc(["query", request, "--top", "3"], { timeout: 300_000 });
        const lines = q.out.split("\n").filter((l) => /^\d+\. /.test(l));
        if (q.code !== 0 || !lines.some((l) => want.test(l))) {
          const got = lines.map((l) => /root=(\S+)/.exec(l)?.[1] ?? l.slice(0, 40)).join(", ");
          misses.push(`"${request}": ${got || tail(q.out, 1)}`);
        }
      }
      return {
        ok: misses.length === 0,
        detail:
          misses.length === 0
            ? `${expected.length} of ${expected.length} requests find their root in the first three`
            : misses.join("; "),
      };
    },
  },
  {
    id: "mcp-starts",
    part: 2,
    issue: 1653,
    needs: ["init"],
    what: "The MCP server `init` registered starts and lists the compact surface (yakcc_lookup, yakcc_get_module) by default, and every tool (yakcc_resolve, yakcc_find_modules) with YAKCC_MCP_TOOLS=all",
    async run(ctx) {
      const entry = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      // The steps after this one call every tool, so they get the full surface (#2347 change 2).
      const all = { ...entry, env: { ...(entry.env ?? {}), YAKCC_MCP_TOOLS: "all" } };
      ctx.mcpEntry = all;
      const list = async (e) =>
        (
          await mcpSession(
            e,
            async (request) => (await request("tools/list", {})).result?.tools ?? [],
          )
        ).map((t) => t.name);
      try {
        const compact = await list(entry);
        const full = await list(all);
        const compactOk =
          compact.length === 2 &&
          compact.includes("yakcc_lookup") &&
          compact.includes("yakcc_get_module");
        const fullOk = full.includes("yakcc_resolve") && full.includes("yakcc_find_modules");
        return {
          ok: compactOk && fullOk,
          detail: `${[entry.command, ...(entry.args ?? [])].join(" ")} → default [${compact.join(", ")}]; all ${full.length} tools`,
        };
      } catch (e) {
        return {
          ok: false,
          detail: `${[entry.command, ...(entry.args ?? [])].join(" ")}: ${e.message}`,
        };
      }
    },
  },
  {
    id: "first-lookup",
    part: 2,
    issue: 2346,
    needs: ["init"],
    what: "The first lookup after `init`, in a new MCP server, answers within 5 s (the median of three, each after a fresh `init`)",
    // One first lookup measured 5.0 s against the 5 s bar on 12-22 (#1667, cneckar/yakcc#2420):
    // a step on its bar fails the gate whichever way it is expected. The bar does not move; the
    // step takes the median of three, the project's and two more each after its own `init`, and
    // reports all three (the steward, #1667 12-22 12:35).
    async run() {
      const { need, examples } = LOOKUP_NEEDS[0];
      const times = [];
      for (let n = 0; n < 3; n++) {
        let dir = project;
        if (n > 0) {
          dir = join(scratch, `first-lookup-${n}`);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, "package.json"), "{}\n");
          // The packed CLI the gate installed: `.mcp.json` runs `npx -y @yakcc/cli`, which without
          // it fetches the published version instead (that has no yakcc_lookup before 0.8).
          symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
          const r = yakcc(["init", "--local", "--ide", "claude-code"], {
            cwd: dir,
            timeout: 900_000,
          });
          if (r.code !== 0)
            return { ok: false, detail: `init ${n + 1} exited ${r.code}: ${tail(r.out, 3)}` };
        }
        const entry = lookupEntry(dir);
        if (entry === undefined)
          return { ok: false, detail: `${dir}/.mcp.json has no yakcc server` };
        times.push(
          await mcpSession(entry, (request) => timedLookup(request, { need, examples }), dir),
        );
      }
      const median = quantile(times, 0.5);
      return {
        ok: median <= 5_000,
        detail: `median ${(median / 1000).toFixed(1)} s of ${times.map((t) => (t / 1000).toFixed(1)).join(", ")} s (bar 5 s)`,
      };
    },
  },
  {
    id: "first-lookup-runs-all",
    part: 2,
    issue: 2347,
    needs: ["init"],
    what: "In a new MCP server, the first lookup with examples, asked when a session asks it (6 s after the server starts), runs every candidate inside its budget on the seeded starter pack: none is left unrun",
    // Held-out set 2 (#2347, steward 12-25 05:45): a server's first lookup ran out of its budget
    // compiling and left candidates unrun, so 150 of 180 lookups on tasks with nothing to reuse
    // answered `unverified` where a warm server answers `none`. The server now warms itself at
    // start. Sessions asked their one lookup 6.4 s after the server started (the median in set 2's
    // funnel events); this step waits 6 s. A need nothing in the pack does, so every candidate runs.
    // The warm-up alone (5 to 7 s) did not always finish by then on a CI runner (#2347, lane:core
    // 12-25 13:05), so `init` also emits every root once and keeps them beside the registry: the
    // server loads them instead of emitting them, and is warm about a second after it starts.
    async run() {
      const entry = lookupEntry();
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const answer = await mcpSession(entry, async (request) => {
        await new Promise((r) => setTimeout(r, 6_000));
        const t = performance.now();
        const r = await request(
          "tools/call",
          {
            name: "yakcc_lookup",
            arguments: {
              // Set 2's base32 task, whose first lookup answered `unverified` cold in 29 of 30.
              need: "RFC 4648 base32 encoding (alphabet A-Z then 2-7, padded with = to a multiple of 8 chars) of the UTF-8 bytes of a string.",
              examples: [
                { args: [""], returns: "" },
                { args: ["f"], returns: "MY======" },
                { args: ["foo"], returns: "MZXW6===" },
                { args: ["foobar"], returns: "MZXW6YTBOI======" },
              ],
            },
          },
          300_000,
        );
        const text = r.result?.content?.map((c) => c.text ?? "").join("") ?? JSON.stringify(r);
        return { text, ms: performance.now() - t };
      });
      const head = answer.text.split("\n")[0];
      const unrun = /were not run within the time budget|the time budget ran out/.test(head);
      return {
        ok: head.startsWith("Decision — ") && !unrun,
        detail: `${(answer.ms / 1000).toFixed(1)} s: ${head.slice(0, 200)}`,
      };
    },
  },
  {
    id: "lookup-large-project",
    part: 2,
    issue: 2346,
    needs: ["init"],
    what: "In a project of 3,000 of its own roots, each a candidate the examples fit and none reproducing them, a lookup with examples answers within its 3.5 s budget plus 1 s: the first call in a new server and five warm",
    // The steward, #2346 12-23 19:15: cost run A's lookups answered at 5.2-5.9 s on a 3.5 s budget
    // (the search and the first loads outside it), and the project's own roots filled the run. The
    // index is generated (YAKCC_MODULE_INDEX, as a project's catalog reads): every root takes two
    // numbers and loops long enough that running them all does not fit, so each is run on the
    // examples and fails them, and the budget, not the candidates, ends the call.
    async run() {
      const entry = lookupEntry();
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const cache = join(project, ".yakcc", "module-index.cache.json");
      const model = existsSync(cache)
        ? JSON.parse(readFileSync(cache, "utf8")).model
        : "Xenova/bge-small-en-v1.5";
      const N = 3000;
      const DIM = 384;
      let seed = 7;
      const rand = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648 - 0.5;
      };
      const entries = [];
      const vectors = [];
      const sources = {};
      for (let i = 0; i < N; i++) {
        const id = `own-project/src/part${Math.floor(i / 100)}.ts#score${i}`;
        entries.push({
          id,
          pkg: "own-project",
          sourceFile: `src/part${Math.floor(i / 100)}.ts`,
          name: `score${i}`,
          text: `own-project › score${i}(a: number, b: number) → number [entry]\nScore two numbers for part ${i % 37} of the layout.\nno host APIs`,
          closureTokens: 60,
          closure: [id],
        });
        const v = Array.from({ length: DIM }, rand);
        const norm = Math.hypot(...v);
        vectors.push(v.map((x) => x / norm));
        sources[id] =
          `function score${i}(a: number, b: number): number { let s = ${i}; for (let k = 0; k < ${(1 + (i % 40)) * 50_000}; k++) s += a * k - b; return s; }`;
      }
      const indexFile = join(scratch, "large-project-index.json");
      writeFileSync(indexFile, JSON.stringify({ version: 1, model, entries, vectors, sources }));
      const big = { ...entry, env: { ...entry.env, YAKCC_MODULE_INDEX: indexFile } };
      const ask = {
        need: "combine two layout numbers into one score",
        examples: [
          { args: [2, 3], returns: -1 },
          { args: [10, 4], returns: 6 },
        ],
      };
      const BAR = 3_500 + 1_000;
      const { times, first } = await mcpSession(big, async (request) => {
        const times = [];
        let first = "";
        for (let i = 0; i < 6; i++) {
          const t = performance.now();
          const r = await request("tools/call", { name: "yakcc_lookup", arguments: ask }, 300_000);
          times.push(performance.now() - t);
          if (r.error || r.result?.isError)
            throw new Error(`yakcc_lookup: ${JSON.stringify(r.error ?? r.result).slice(0, 200)}`);
          if (i === 0) first = String(r.result?.content?.[0]?.text ?? "").split("\n")[0];
        }
        return { times, first };
      });
      const worst = Math.max(...times);
      return {
        ok: worst <= BAR,
        detail: `first ${(times[0] / 1000).toFixed(2)} s, warm ${times
          .slice(1)
          .map((t) => (t / 1000).toFixed(2))
          .join(
            ", ",
          )} s (bar ${BAR / 1000} s, ${N} own roots); first answer: ${first.slice(0, 120)}`,
      };
    },
  },
  {
    id: "lookup-latency",
    reads: [
      "packages/mcp-registry/",
      "packages/registry/",
      "packages/discovery-search/",
      "packages/cli/",
    ],
    part: 2,
    issue: 2346,
    needs: ["init"],
    what: "Warm, the compact lookup's p95 is at most 300 ms over 200 calls, and a lookup that runs candidates at most 5 s over 120",
    async run() {
      const entry = lookupEntry();
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const { compact, running } = await mcpSession(entry, async (request) => {
        // Warm: the index loaded, the model and the runner started.
        for (const n of LOOKUP_NEEDS.slice(0, 3)) await timedLookup(request, n);
        const compact = [];
        for (let i = 0; i < 200; i++)
          compact.push(await timedLookup(request, { need: LOOKUP_NEEDS[i % 20].need }));
        const running = [];
        for (let i = 0; i < 120; i++)
          running.push(await timedLookup(request, LOOKUP_NEEDS[i % 20]));
        return { compact, running };
      });
      const c95 = quantile(compact, 0.95);
      const r50 = quantile(running, 0.5);
      const r95 = quantile(running, 0.95);
      return {
        ok: c95 <= 300 && r95 <= 5_000,
        detail: `compact p50 ${quantile(compact, 0.5).toFixed(0)} ms, p95 ${c95.toFixed(0)} ms (bar 300, n 200); running p50 ${(r50 / 1000).toFixed(1)} s, p95 ${(r95 / 1000).toFixed(1)} s (bar 5 s, n 120)`,
      };
    },
  },
  {
    id: "lookup-decides",
    part: 2,
    issue: 2347,
    needs: ["init"],
    what: "Through the default (compact) surface `init` registered, a lookup with examples decides reuse of an admitted starter-pack atom (`bytes`' `bytes`) and yakcc_get_module writes it into a file that runs",
    async run() {
      return lookupDecides(LOOKUP_DECIDES.pack, false);
    },
  },
  {
    id: "seed-module-licence",
    part: 2,
    issue: 2634,
    needs: ["init"],
    what: "yakcc_get_module names the licence the module's package declares, as the pinned pack records it (`bytes`' MIT), not `unknown`, from the seed `init` installed",
    async run() {
      // The steward, #1667 12-25 13:15 (#2634 item 6): the seed's import dropped each package's
      // source rows, which carry its licence, so every seeded module said `unknown`.
      const admitted = JSON.parse(
        readFileSync(join(REPO, "bench", "starter-pack", "seeded.json"), "utf8"),
      ).roots.find((r) => r.package.startsWith("bytes@"));
      if (admitted === undefined) return { ok: false, detail: "seeded.json has no bytes root" };
      const id = `${admitted.package}/${admitted.root.slice(admitted.root.indexOf("/") + 1)}`;
      const entry = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      try {
        const got = await mcpSession(entry, async (request) =>
          JSON.parse(
            (
              await request(
                "tools/call",
                // As a session fetches it: written into a file, where the licence is reported.
                { name: "yakcc_get_module", arguments: { id, into: "src-licence.mjs" } },
                240_000,
              )
            ).result?.content
              ?.map((c) => c.text ?? "")
              .join("") || "{}",
          ),
        );
        return {
          ok: got.licence === admitted.licence,
          detail: `${id}: licence ${JSON.stringify(got.licence)} (admitted.json says ${admitted.licence})`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "fetch-is-emit",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "yakcc_get_module writes what `yakcc emit --target ts --strict` writes, byte for byte apart from emit's provenance header and the fetch's notice header, the root `export`ed in both, for two pinned roots (`rfc6902`'s `escapeToken`, `bytes`' `format`), and the fetch says it wrote the readable text (`written: readable`)",
    async run() {
      // The steward, #1667 12-25 19:45: a fetch writes exactly the bytes emit writes, through the
      // same code (readableTypeScript). Until then the fetch wrote the raw lowering, one temporary
      // per call, and 199 of the 200 pinned roots differed.
      const seeded = JSON.parse(
        readFileSync(join(REPO, "bench", "starter-pack", "seeded.json"), "utf8"),
      ).roots;
      const pinned = ["rfc6902/pointer.js#escapeToken", "bytes/index.js#format"];
      const entry = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const details = [];
      let ok = true;
      for (const [i, root] of pinned.entries()) {
        const admitted = seeded.find((r) => r.root === root);
        if (admitted === undefined) return { ok: false, detail: `seeded.json has no ${root}` };
        const id = `${admitted.package}/${root.slice(root.indexOf("/") + 1)}`;
        const out = join(project, `out-fetch-is-emit-${i}`);
        const r = yakcc(["emit", root, "--target", "ts", "--strict", "-o", out]);
        if (r.code !== 0) return { ok: false, detail: `emit ${root}: ${failedWith(r)}` };
        // The root is written `export`ed by both (the steward, #2348 12-26 13:20): only emit's
        // provenance header is emit's alone.
        const emitted = readFileSync(join(out, "closure.ts"), "utf8")
          .replace(/^(\/\/.*\n)+\n?/, "")
          .trimEnd();
        const into = `src-fetch-is-emit-${i}.ts`;
        let written;
        try {
          written = await mcpSession(entry, async (request) => {
            const m = await request(
              "tools/call",
              { name: "yakcc_get_module", arguments: { id, into } },
              240_000,
            );
            // Which text it wrote (the fetch's ladder, #1667 12-26 17:45): the readable one here.
            return JSON.parse(m.result?.content?.[0]?.text ?? "{}").written;
          });
        } catch (e) {
          return { ok: false, detail: `get_module ${id}: ${e.message}` };
        }
        // The fetch's own header, the package's notice (#2960 row 6), is the fetch's alone, as
        // emit's provenance header is emit's.
        const fetched = existsSync(join(project, into))
          ? withoutNoticeHeader(readFileSync(join(project, into), "utf8")).trimEnd()
          : "";
        const same = fetched === emitted && written === "readable";
        ok &&= same;
        details.push(
          `${root}: ${same ? "same" : "differs"} (emit ${emitted.split("\n").length} lines, fetch ${fetched.split("\n").length}, written ${written ?? "unsaid"})`,
        );
      }
      return { ok, detail: details.join("; ") };
    },
  },
  {
    id: "fetch-types-unchecked",
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "A root of the project's own shave whose strict text `tsc --strict` refuses by rule (a read of `window`, a global no Node type declares: TS2304) is still fetched: yakcc_get_module writes the readable text without the types it could not check, says `written: types-unchecked` with the diagnostic, and the text is `yakcc emit`'s without `--strict`; `yakcc emit --strict` still refuses it",
    async run() {
      // The steward, #1667 12-26 17:45, rung 2 of the fetch's ladder: a fetch refuses only what does
      // not mean what the registry holds. Until then this fetch wrote nothing (lane:reuse's (b)).
      // The budget is set past the readable passes' time, so this step sees rung 2 alone. The root's
      // refusal is the strict pass's rule, not a gap it will close (lane:native's review of #2690):
      // `window` is declared by no type Node has.
      const dir = join(scratch, "fetch-ladder");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
      // The packed CLI the gate installed: `.mcp.json` runs `npx -y @yakcc/cli`, which without it
      // fetches the published version instead.
      symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
      const go = (args, timeout = 900_000) => yakcc(args, { cwd: dir, timeout });
      const i = go(["init", "--local", "--ide", "claude-code"]);
      if (i.code !== 0) return { ok: false, detail: `init ${failedWith(i, 3)}` };
      const pkg = join(scratch, "window-greeting");
      mkdirSync(pkg, { recursive: true });
      writeFileSync(
        join(pkg, "package.json"),
        '{ "name": "window-greeting", "version": "1.0.0", "main": "index.js", "license": "MIT" }\n',
      );
      writeFileSync(
        join(pkg, "index.js"),
        [
          '"use strict";',
          "function greeting(prefix) {",
          '  const who = typeof window === "undefined" ? "friend" : window.name || "friend";',
          "  const words = [prefix, who];",
          '  return words.join(", ") + "!";',
          "}",
          "module.exports = { greeting };",
          "",
        ].join("\n"),
      );
      const sh = go(["shave", pkg, "--offline"]);
      if (sh.code !== 0) return { ok: false, detail: `shave ${failedWith(sh, 3)}` };
      const root = "window-greeting@1.0.0/index.js#greeting";
      const strict = go(["emit", root, "--target", "ts", "--strict", "-o", join(dir, "out-s")]);
      const plain = go(["emit", root, "--target", "ts", "-o", join(dir, "out-p")]);
      if (plain.code !== 0) return { ok: false, detail: `emit ${failedWith(plain, 3)}` };
      const emitted = readFileSync(join(dir, "out-p", "closure.ts"), "utf8")
        .replace(/^(\/\/.*\n)+\n?/, "")
        .trimEnd();
      const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      let answer;
      try {
        answer = await mcpSession(
          { ...entry, env: { ...(entry.env ?? {}), YAKCC_READABLE_BUDGET_MS: "600000" } },
          async (request) =>
            JSON.parse(
              (
                await request(
                  "tools/call",
                  { name: "yakcc_get_module", arguments: { id: root, into: "src/greeting.ts" } },
                  900_000,
                )
              ).result?.content?.[0]?.text ?? "{}",
            ),
          dir,
        );
      } catch (e) {
        return { ok: false, detail: `get_module: ${e.message}` };
      }
      const fetched = existsSync(join(dir, "src", "greeting.ts"))
        ? withoutNoticeHeader(readFileSync(join(dir, "src", "greeting.ts"), "utf8")).trimEnd()
        : "";
      const refused = strict.code !== 0 && /TS2304/.test(strict.out);
      const noted =
        answer.written === "types-unchecked" &&
        /types not checked: .*TS\d+/.test(answer.note ?? "");
      const same = fetched === emitted;
      return {
        ok: refused && noted && same,
        detail: `emit --strict ${refused ? "refuses (TS2304)" : `exit ${strict.code}`}; the fetch wrote ${answer.written ?? answer.error ?? "?"}${answer.note ? ` (${String(answer.note).slice(0, 140)})` : ""}, ${fetched.split("\n").length} lines, ${same ? "the same as" : "not"} emit's without --strict`,
      };
    },
  },
  {
    id: "fetch-within-budget",
    reads: [
      "packages/mcp-registry/",
      "packages/registry/",
      "packages/duc/",
      "packages/compile/",
      "packages/cli/",
      "packages/shave/",
    ],
    part: 2,
    issue: 1667,
    needs: ["fetch-types-unchecked"],
    what: "A fetch answers within 30 s whatever the root: semver 7.8.0's `maxSatisfying`, whose readable text takes about 60 s, is answered within 30 s (the emitter's text with `written: emitter`, or, since its emitter text does not lift back, `ready: false` with when to fetch again, no error, and nothing written), and a later fetch on the same server is answered within 30 s with the readable text and says which, and the one after it is a read (5 s); with a 1 s budget, `outside` is written as the emitter's text with `written: emitter` and `not yet made readable`; and after validator 13.15.35 is shaved into the same project, a new server's first fetch of `csCzCheck` (a 4,207-line closure) is answered within 30 s, written or `ready: false`, no error",
    async run() {
      // The steward, #1667 12-26 17:45, rung 3: a client gives a tool 60 s, so a fetch answers
      // within 30 s whatever the root, with the budget unset (15 s). Where the emitter's own text
      // does not lift back either (a return from a catch block), nothing is written, and the answer is
      // not an error: `ready: false` and `retryAfterSeconds` (the steward, #1667 12-26 18:45).
      const dir = join(scratch, "fetch-ladder");
      const fixture = join(REPO, "packages", "shave", "src", "__fixtures__", "module-graph");
      const sh = yakcc(["shave", join(fixture, "semver-7.8.0"), "--offline"], {
        cwd: dir,
        timeout: 900_000,
      });
      if (sh.code !== 0) return { ok: false, detail: `shave ${failedWith(sh, 3)}` };
      const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const session = (budget, calls) =>
        mcpSession(
          { ...entry, env: { ...(entry.env ?? {}), YAKCC_READABLE_BUDGET_MS: budget } },
          async (request) => {
            const fetch = async (id, into) => {
              const t = Date.now();
              const r = await request(
                "tools/call",
                { name: "yakcc_get_module", arguments: { id, into } },
                300_000,
              );
              return {
                ms: Date.now() - t,
                ...JSON.parse(r.result?.content?.[0]?.text ?? "{}"),
                lines: existsSync(join(dir, into))
                  ? readFileSync(join(dir, into), "utf8").split("\n").length
                  : 0,
              };
            };
            return calls(fetch);
          },
          dir,
        );
      const said = (f) =>
        `${f.written ?? f.error ?? (f.ready === false ? `not ready, again in ${f.retryAfterSeconds} s` : "?")} in ${(f.ms / 1000).toFixed(1)} s (${f.lines} lines${f.note || f.message ? `, "${String(f.note ?? f.message).slice(0, 90)}"` : ""})`;
      let slow;
      let quick;
      try {
        // Empty is unset: the 15 s default.
        slow = await session("", async (fetch) => {
          const id = "semver@7.8.0/ranges/max-satisfying.js#maxSatisfying";
          const first = await fetch(id, "src/max-1.ts");
          // The readable passes go on after the answer: fetched again until they are done.
          let later = first;
          const waits = [first];
          for (let n = 2; n <= 20 && (later.written === "emitter" || later.ready === false); n++) {
            await new Promise((r) => setTimeout(r, 20_000));
            later = await fetch(id, `src/max-${n}.ts`);
            waits.push(later);
          }
          // A fetch while the passes run waits on them for its budget; once they are done, a read.
          const again = await fetch(id, "src/max-again.ts");
          return { first, later, again, waits };
        });
        quick = await session("1000", (fetch) =>
          fetch("semver@7.8.0/ranges/outside.js#outside", "src/outside.ts"),
        );
      } catch (e) {
        return { ok: false, detail: `get_module: ${e.message}` };
      }
      // The second case (the steward, #1667 12-27 02:45): validator's `csCzCheck`, a 20-line check
      // whose closure is 4,207 lines, fetched by a new server right after a shave added 319 roots
      // to the catalog. It answered in 59.7 s: the fetch embedded the catalog first, and the server's
      // warm-up shared its thread.
      const shv = yakcc(["shave", join(fixture, "validator-13.15.35"), "--offline"], {
        cwd: dir,
        timeout: 900_000,
      });
      if (shv.code !== 0) return { ok: false, detail: `shave validator ${failedWith(shv, 3)}` };
      let big;
      try {
        big = await session("", (fetch) =>
          fetch("validator@13.15.35/lib/isTaxID.js#csCzCheck", "src/cs-cz.ts"),
        );
      } catch (e) {
        return { ok: false, detail: `get_module csCzCheck: ${e.message}` };
      }
      const bigAnswered =
        big.ms <= 30_000 &&
        big.error === undefined &&
        ((big.written !== undefined && big.lines > 0) ||
          (big.ready === false && big.retryAfterSeconds > 0 && big.lines === 0));
      const { first, later, again, waits } = slow;
      // The second not ready in a row and after it say how long the passes have run (the steward,
      // #1667 12-27 00:45). Holds of none where the first answer is the emitter's text.
      const notReady = waits.filter((f) => f.ready === false);
      const honest = notReady
        .slice(1)
        .every(
          (f) =>
            typeof f.ranSeconds === "number" &&
            /still being prepared: it has run \d+ s/.test(f.note ?? ""),
        );
      const answered =
        first.ms <= 30_000 &&
        ((first.written === "emitter" &&
          /not yet made readable/.test(first.note ?? "") &&
          first.lines > 0) ||
          (first.ready === false &&
            first.error === undefined &&
            first.retryAfterSeconds > 0 &&
            /being prepared/.test(first.note ?? "") &&
            first.lines === 0));
      const readable =
        later.written !== undefined &&
        later.written !== "emitter" &&
        later.ms <= 30_000 &&
        again.written === later.written &&
        again.ms <= 5_000;
      const emitter =
        quick.written === "emitter" &&
        /not yet made readable/.test(quick.note ?? "") &&
        quick.lines > 0;
      return {
        ok: answered && readable && emitter && honest && bigAnswered,
        detail: `maxSatisfying: first ${said(first)}, then ${said(later)}, then ${said(again)}; not ready ${notReady.length} times${honest ? "" : ", a later one not saying how long it has run"}; outside with a 1 s budget: ${said(quick)}; csCzCheck after validator's shave: ${said(big)}`,
      };
    },
  },
  {
    id: "lookup-prepares-fetch",
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "A lookup that decides `reuse` for a root of the project's own shave starts making that root's readable text, so a fetch of it 30 s later is a read with the readable text, even at a 1 s fetch budget; a sibling root fetched with no lookup first gets the emitter's text at that budget",
    async run() {
      // The steward, #1667 12-26 18:45, a condition of the fetch's ladder: "the lookup starts the
      // worker for the candidate it decides reuse", so the agent's fetch finds the text made or
      // nearer. A 1 s budget makes the difference visible: without the head start, a fetch writes
      // the emitter's text (the sibling shows it), with it, a read.
      const dir = join(scratch, "lookup-prepares");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
      // The packed CLI the gate installed, not the published one `.mcp.json`'s `npx` would fetch.
      symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
      const go = (args) => yakcc(args, { cwd: dir, timeout: 900_000 });
      const i = go(["init", "--local", "--ide", "claude-code"]);
      if (i.code !== 0) return { ok: false, detail: `init ${failedWith(i, 3)}` };
      const pkg = join(scratch, "window-farewell");
      mkdirSync(pkg, { recursive: true });
      writeFileSync(
        join(pkg, "package.json"),
        '{ "name": "window-farewell", "version": "1.0.0", "main": "index.js", "license": "MIT" }\n',
      );
      writeFileSync(
        join(pkg, "index.js"),
        [
          '"use strict";',
          "function farewell(name) {",
          '  const who = typeof window === "undefined" ? name : window.name || name;',
          '  const parts = ["Goodbye", who];',
          '  return parts.join(", ") + ".";',
          "}",
          "function farewellLoud(name) {",
          '  const who = typeof window === "undefined" ? name : window.name || name;',
          '  const parts = ["GOODBYE", String(who).toUpperCase()];',
          '  return parts.join(", ") + "!";',
          "}",
          "module.exports = { farewell, farewellLoud };",
          "",
        ].join("\n"),
      );
      const sh = go(["shave", pkg, "--offline"]);
      if (sh.code !== 0) return { ok: false, detail: `shave ${failedWith(sh, 3)}` };
      const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      let got;
      try {
        got = await mcpSession(
          { ...entry, env: { ...(entry.env ?? {}), YAKCC_READABLE_BUDGET_MS: "1000" } },
          async (request) => {
            const fetch = async (name, into) => {
              const t = Date.now();
              const r = await request(
                "tools/call",
                {
                  name: "yakcc_get_module",
                  arguments: { id: `window-farewell@1.0.0/index.js#${name}`, into },
                },
                300_000,
              );
              return { ms: Date.now() - t, ...JSON.parse(r.result?.content?.[0]?.text ?? "{}") };
            };
            const sibling = await fetch("farewellLoud", "src/loud.ts");
            const lookup = await request(
              "tools/call",
              {
                name: "yakcc_lookup",
                arguments: {
                  need: "a goodbye message for a name",
                  examples: [
                    { args: ["Ann"], returns: "Goodbye, Ann." },
                    { args: ["Bo"], returns: "Goodbye, Bo." },
                  ],
                },
              },
              300_000,
            );
            const decided = lookup.result?.content?.[0]?.text ?? "";
            await new Promise((r) => setTimeout(r, 30_000));
            const after = await fetch("farewell", "src/bye.ts");
            return { sibling, decided, after };
          },
          dir,
        );
      } catch (e) {
        return { ok: false, detail: `mcp: ${e.message}` };
      }
      const { sibling, decided, after } = got;
      const reuse = /reuse window-farewell@1\.0\.0\/index\.js#farewell\b/.test(decided);
      const ok =
        sibling.written === "emitter" &&
        reuse &&
        after.written !== undefined &&
        after.written !== "emitter" &&
        after.ms <= 5_000 &&
        existsSync(join(dir, "src", "bye.ts"));
      const said = (f) =>
        `${f.written ?? f.error ?? (f.ready === false ? "not ready" : "?")} in ${(f.ms / 1000).toFixed(1)} s`;
      return {
        ok,
        detail: `sibling with no lookup: ${said(sibling)}; lookup ${reuse ? "decided reuse farewell" : `did not decide farewell: "${decided.slice(0, 120)}"`}; farewell 30 s later: ${said(after)}`,
      };
    },
  },
  {
    id: "shave-refreshes-index",
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "`yakcc shave` refreshes the search index at its end, embedding only the roots it added and saying so with the time, so the first lookup after it embeds nothing (the index file is not rewritten) and finds the shaved package; after a shave with `--no-index`, the first lookup embeds the new roots (it rewrites the index), which shows the check sees embedding (the index names the shaved package after the shave, and the `--no-index` package only after the lookup)",
    async run() {
      // The steward, #1667 12-27 03:45: "the first lookup after it should not take another forty
      // seconds of someone's session ... Its own gate step: after a shave, the first lookup embeds
      // nothing." A server that embeds writes the index it built (saveProjectIndex); one that finds
      // it current reads it and writes nothing.
      const dir = join(scratch, "shave-index");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
      symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
      const go = (args) => yakcc(args, { cwd: dir, timeout: 900_000 });
      const i = go(["init", "--local", "--ide", "claude-code"]);
      if (i.code !== 0) return { ok: false, detail: `init ${failedWith(i, 3)}` };
      const fixture = join(REPO, "packages", "shave", "src", "__fixtures__", "module-graph");
      const index = join(dir, ".yakcc", "module-index.cache.json");
      const stamp = () => (existsSync(index) ? statSync(index).mtimeMs : 0);
      // Whether the index names a package's roots: what a lookup searches.
      const indexes = (pkg) => {
        try {
          return (JSON.parse(readFileSync(index, "utf8")).entries ?? []).some((e) => e.pkg === pkg);
        } catch {
          return false;
        }
      };
      const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const lookup = (need) =>
        mcpSession(
          entry,
          async (request) => {
            const t = Date.now();
            const r = await request(
              "tools/call",
              { name: "yakcc_lookup", arguments: { need } },
              300_000,
            );
            return { ms: Date.now() - t, text: r.result?.content?.[0]?.text ?? "" };
          },
          dir,
        );
      const a = go(["shave", join(fixture, "ms-2.1.3"), "--offline"]);
      if (a.code !== 0) return { ok: false, detail: `shave ms ${failedWith(a, 3)}` };
      const said = /search index: (\d+) roots \((\d+) embedded, the rest kept\) in \d+ s/.exec(
        a.out,
      );
      const before = stamp();
      const hasMs = indexes("ms@2.1.3");
      let first;
      let control;
      let controlSaid;
      let afterControlShave;
      let afterFirst;
      let toposortBefore;
      try {
        first = await lookup("parse a duration like 2h or 1d into milliseconds");
        afterFirst = stamp();
        const b = go(["shave", join(fixture, "toposort-2.0.2"), "--offline", "--no-index"]);
        if (b.code !== 0) return { ok: false, detail: `shave toposort ${failedWith(b, 3)}` };
        controlSaid = /search index:/.test(b.out);
        afterControlShave = stamp();
        toposortBefore = indexes("toposort@2.0.2");
        control = await lookup("sort the nodes of a graph so each comes before what depends on it");
      } catch (e) {
        return { ok: false, detail: `lookup: ${e.message}` };
      }
      const embeddedNothing = before > 0 && afterFirst === before;
      const ok =
        said !== null &&
        Number(said[2]) > 0 &&
        embeddedNothing &&
        hasMs &&
        !controlSaid &&
        !toposortBefore &&
        stamp() > afterControlShave &&
        indexes("toposort@2.0.2");
      return {
        ok,
        detail: `shave said ${said?.[0] ?? "nothing about the index"}; first lookup in ${(first.ms / 1000).toFixed(1)} s, index ${afterFirst === before ? "not rewritten" : "rewritten"}, the index ${hasMs ? "names" : "does not name"} ms's roots; after --no-index (${controlSaid ? "said it refreshed" : "said nothing"}), the lookup ${stamp() > afterControlShave ? "rewrote the index" : "did not rewrite the index"} in ${(control.ms / 1000).toFixed(1)} s and the index ${indexes("toposort@2.0.2") ? "then named" : "still did not name"} toposort's roots (${toposortBefore ? "already before" : "not before"})`,
      };
    },
  },
  {
    id: "first-fetch-fast",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "A first fetch of a pinned root answers within 5 s, the slowest of the pack to make afresh included (pure-xxhash's `xxh64`, 82 s made afresh): the seed carries each pinned root's readable text. Expected to pass where the seed holds a text under the key this build computes for the root; where it holds none (an emitter change before its pin) the step is reported and expects nothing",
    // The steward, #1667 12-26 12:30 and 13:20: a release always has the seed its emitter wrote,
    // so the step is expected to pass exactly when the pinned seed holds a text under the key this
    // build computes (readableKey: the readable passes' version, the raw lowering, the lifter, the
    // graph format and the closure), and to fail while a change to any of them runs ahead of its
    // pin. A READABLE_VERSION alone misses a lowering change (cneckar/yakcc#2669 moves the raw
    // text, not the version). The nightly fails while the versions differ (seeded-check.mjs
    // --readable), as for seeded.json. The steward, #1667 12-29 12:45: where the seed holds no text
    // under the build's key the step expects nothing (`none`), since a fetch inside the bar is never
    // a fault; it expected `fail` there until a change that made the root fast to make afresh
    // (cneckar/yakcc#2833) passed it.
    computesExpected: true,
    async run() {
      // The steward, #2348 12-26 01:10: a first fetch of 77 s is not something a session waits for.
      // The seed's text is served only under the key the fetch computes (readableKey). The root is
      // the pinned root slowest to make afresh, by measurement, so that a pass with the seed shows
      // the seed is what made it fast (the steward, #1667 12-29 12:45): email-validator's
      // `findingReasonCode` took 77 s until cneckar/yakcc#2833 left out its unread parts (3 s after);
      // pure-xxhash's `xxh64` takes AFRESH_S, the median of ten timings (the ship gate README).
      const AFRESH_S = 82;
      const build = /READABLE_VERSION = "([0-9a-f]{64})"/.exec(
        readFileSync(join(REPO, "packages", "duc", "src", "readable-version.ts"), "utf8"),
      )?.[1];
      const pin = readFileSync(join(REPO, "packages", "cli", "src", "seed-asset.ts"), "utf8");
      const sqliteSha = /sqliteSha256: "([0-9a-f]{64})"/.exec(pin)?.[1];
      const pinned = /readableVersion: "([0-9a-f]{64})"/.exec(pin)?.[1];
      const cache = ENV.XDG_CACHE_HOME ? ENV.XDG_CACHE_HOME : join(home, ".cache");
      const seedPath = join(cache, "yakcc", "seed", `${sqliteSha}.sqlite`);
      let seeded = [];
      try {
        const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
        const db = new DatabaseSync(seedPath, { readOnly: true });
        seeded = db
          .prepare("SELECT DISTINCT readable_version AS v FROM seed_readable_texts")
          .all()
          .map((r) => r.v);
        db.close();
      } catch (e) {
        return { ok: false, expected: "pass", detail: `the pinned seed's texts: ${e.message}` };
      }
      // The seed's rows are of one version, the one recorded beside the pin.
      if (build === undefined || seeded.length !== 1 || seeded[0] !== pinned)
        return {
          ok: false,
          expected: "pass",
          detail: `READABLE_VERSION: build ${build ?? "none"}, the seed's rows ${seeded.join(", ") || "none"}, the pin records ${pinned ?? "none"}`,
        };
      const admitted = JSON.parse(
        readFileSync(join(REPO, "bench", "starter-pack", "seeded.json"), "utf8"),
      ).roots.find((r) => r.root === "pure-xxhash/src/xxh64.ts#xxh64");
      if (admitted === undefined) return { ok: false, detail: "seeded.json has no xxh64 root" };
      const name = admitted.package.slice(0, admitted.package.lastIndexOf("@"));
      const id = `${admitted.package}/${admitted.root.slice(name.length + 1)}`;
      const entry = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      try {
        const { ms, answer } = await mcpSession(entry, async (request) => {
          const t = Date.now();
          const r = await request(
            "tools/call",
            { name: "yakcc_get_module", arguments: { id, into: "src-first-fetch.ts" } },
            240_000,
          );
          return {
            ms: Date.now() - t,
            answer: r.result?.content?.map((c) => c.text ?? "").join("") ?? "",
          };
        });
        const wrote = /"wrote"/.test(answer);
        // After the fetch, so nothing here warms it: the key the fetch computes, from this build's
        // own packages (the code the gate packed) and the project's registry, as
        // mcp-registry's modules.ts computes it; and whether the seed's texts beside the registry
        // (READABLE_SEED_FILE, what the fetch reads) hold it.
        const fn = admitted.root.slice(admitted.root.lastIndexOf("#") + 1);
        const held = await seedHoldsReadableKey(id, fn);
        if (held.error !== undefined)
          return { ok: false, expected: "pass", detail: `the build's key: ${held.error}` };
        const lag = held.present
          ? `the seed holds the build's key ${held.key.slice(0, 12)}`
          : `the seed holds no text under the build's key ${held.key.slice(0, 12)}: reported, expecting nothing until the pin`;
        return {
          ok: wrote && ms <= 5_000,
          expected: held.present ? "pass" : "none",
          detail: `${id}: ${wrote ? "written" : `not written (${answer.slice(0, 80)})`} in ${(ms / 1000).toFixed(1)} s (bar 5 s; ${AFRESH_S} s made afresh, measured); ${lag}`,
        };
      } catch (e) {
        return { ok: false, expected: "pass", detail: e.message };
      }
    },
  },
  {
    id: "readable-heap-floor",
    reads: ["packages/mcp-registry/", "packages/registry/", "packages/duc/", "packages/cli/"],
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "A server started with YAKCC_READABLE_HEAP_MB=16 raises it to the 64 MB floor and says so on stderr, and a fetch whose readable passes run in that worker is answered and written, the server still up",
    async run() {
      // The steward, #1667 12-28 09:45: at 16 MB the readable worker could not start and the whole
      // server died with it. Since cneckar/yakcc#2787 a value under 64 is raised to 64 and said once.
      // validator's csCzCheck is a user's own shaved root, so its readable passes run when fetched;
      // at 64 MB they may run past the heap, and then the emitter's text is written: either way the
      // fetch is answered and the server stays up.
      const shaved = shavedServerProject();
      if (shaved.error) return { ok: false, detail: shaved.error };
      const { dir, entry } = shaved;
      // Made here, not read from an earlier step's cache.
      rmSync(join(dir, ".yakcc", "emitted-roots.cache.json"), { force: true });
      const into = join(dir, "src", "floor.ts");
      rmSync(into, { force: true });
      let got;
      try {
        got = await mcpSession(
          { ...entry, env: { ...(entry.env ?? {}), YAKCC_READABLE_HEAP_MB: "16" } },
          async (request, _pgid, server) => {
            const t0 = Date.now();
            let last = {};
            let asks = 0;
            while (Date.now() - t0 < 600_000) {
              asks++;
              const r = await request(
                "tools/call",
                {
                  name: "yakcc_get_module",
                  arguments: {
                    id: "validator@13.15.35/lib/isTaxID.js#csCzCheck",
                    into: "src/floor.ts",
                  },
                },
                240_000,
              );
              const text = r.result?.content?.map((c) => c.text ?? "").join("") ?? "";
              try {
                last = JSON.parse(text);
              } catch {
                last = { text: text.slice(0, 200) };
              }
              if (last.ready !== false) break;
              await sleep(Math.min(30, last.retryAfterSeconds ?? 5) * 1000);
            }
            return { last, asks, state: server() };
          },
          dir,
        );
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      const { last, asks, state } = got;
      const raised = /YAKCC_READABLE_HEAP_MB=16 is under the floor; raised to 64 MB/.test(
        state.said,
      );
      const written = existsSync(into) && readFileSync(into, "utf8").includes("csCzCheck");
      const tooLarge = /readable: \S+ too large/.test(state.said);
      return {
        ok: raised && state.alive && written,
        detail: [
          raised ? "raised to 64 MB, said on stderr" : "stderr did not say the cap was raised",
          state.alive ? "the server stayed up" : `the server exited (${state.how})`,
          written
            ? `the fetch wrote src/floor.ts after ${asks} ask(s)${tooLarge ? " (its readable passes ran past 64 MB, so the emitter's text)" : ""}`
            : `nothing written: ${JSON.stringify(last).slice(0, 160)}`,
          ...(state.alive ? [] : [state.stderr]),
        ].join("; "),
      };
    },
  },
  {
    id: "mcp-exits-on-sigterm",
    reads: [
      "packages/mcp-registry/",
      "packages/registry/",
      "packages/cli/",
      "packages/discovery-search/",
      "packages/duc/",
    ],
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "An MCP server ended by SIGTERM, as a client ends it, is gone, its whole process group, within 2 s: while its warm-up builds the project's search index, and while a fetched root's readable passes run",
    async run() {
      // The steward, #1667 12-28 11:40: "a server still alive ten seconds after SIGTERM is itself a
      // finding. Claude Code ends its servers the same way and will not wait longer." It was: the
      // index build embedded a whole catalog without returning to the event loop (onnxruntime-node
      // runs each inference synchronously in a nextTick), so the server handled SIGTERM 7.5 s late
      // idle and 15 s on a loaded machine, and `kept-after-fetch`'s `hook-end` then settled the
      // fetch ledger beside it ("kept: none" on cneckar/yakcc#2763). Bar stated before the fix:
      // 2 s; with the fix, 0.03 to 0.19 s here, idle or with four busy cores.
      if (process.platform === "win32") return { ok: false, detail: "needs process groups" };
      const made = shavedServerProject();
      if (made.error) return { ok: false, detail: made.error };
      const { dir, entry } = made;
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      // The processes of a group, named by what they run.
      const groupMembers = (pgid) => {
        const out = [];
        for (const pid of readdirSync("/proc")) {
          if (!/^\d+$/.test(pid)) continue;
          try {
            const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
            if (Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]) !== pgid) continue;
            const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
            const what = cmd.some((a) => a.endsWith("npm-cli.js") || a === "exec")
              ? "npm exec"
              : /node/.test(cmd[0] ?? "") && cmd.includes("mcp")
                ? readFileSync(`/proc/${pid}/environ`, "utf8").includes("YAKCC_MCP_RELAUNCHED=1")
                  ? "the server (yakcc mcp, run again)"
                  : "yakcc mcp's first process"
                : (cmd[0] ?? "?").split("/").pop();
            out.push({ pid: Number(pid), what });
          } catch {
            // Ended between the listing and the read.
          }
        }
        return out;
      };
      const ended = {};
      for (const when of ["warm-up", "readable pass"]) {
        // The index as a clone of the project has it, not built here yet: the warm-up builds it.
        rmSync(join(dir, ".yakcc", "module-index.cache.json"), { force: true });
        try {
          ended[when] = await mcpSession(
            entry,
            async (request, pgid) => {
              if (when === "warm-up") await sleep(5_000);
              else {
                await request(
                  "tools/call",
                  {
                    name: "yakcc_get_module",
                    arguments: {
                      id: "validator@13.15.35/lib/isTaxID.js#csCzCheck",
                      into: "src/exit.ts",
                    },
                  },
                  240_000,
                );
                // Its readable passes run in their worker now.
                await sleep(3_000);
              }
              // Each process of the group, by its command, and when it ended: the server itself,
              // and \`npx\`'s \`npm exec\` and shell around it.
              const members = groupMembers(pgid);
              const t0 = Date.now();
              process.kill(-pgid, "SIGTERM");
              // Ended means exited: a process whose shell parent ended first is a zombie until
              // something reaps it, still in /proc and still answering kill(0), for 1.6 s here.
              const ended = (pid) => {
                try {
                  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
                  return stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
                } catch {
                  return true;
                }
              };
              const gone = new Map();
              while (gone.size < members.length && Date.now() - t0 < 30_000) {
                for (const m of members)
                  if (!gone.has(m.pid) && ended(m.pid)) gone.set(m.pid, Date.now() - t0);
                await sleep(20);
              }
              const all = Date.now() - t0;
              const each = members.map((m) => `${m.what} ${gone.get(m.pid) ?? all} ms`);
              // Measured on the server itself, or not at all.
              const server = members.some((m) => m.what.startsWith("the server"));
              return { all, each, server };
            },
            dir,
          );
        } catch (e) {
          return { ok: false, detail: `${when}: ${e.message}` };
        }
      }
      const said = Object.entries(ended)
        .map(
          ([when, r]) =>
            `during the ${when} in ${r.all >= 30_000 ? "over 30 s" : `${r.all} ms`} (${r.each.join(", ")})`,
        )
        .join("; ");
      if (!Object.values(ended).every((r) => r.server))
        return { ok: false, detail: `the server's own process was not in the group: ${said}` };
      return {
        ok: Object.values(ended).every((r) => r.all < 2_000),
        detail: `gone after SIGTERM ${said} (bar 2,000 ms)`,
      };
    },
  },
  {
    id: "lookup-during-index-build",
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "A lookup sent while a new server builds the project's search index is answered within the first lookup's bar, 5 s, that the index is being built (with its progress and when to ask again, deciding nothing), and asked again after that wait it decides as usual",
    async run() {
      // The steward, #1667 12-28 12:40: the index build held the server's main thread, so "a
      // lookup sent while a project's index is building waited for the whole build, which is what
      // a user does in the first minute after `init` or a shave". The project is
      // shavedServerProject's, its index removed as a clone of it has it, so the warm-up builds it.
      const made = shavedServerProject();
      if (made.error) return { ok: false, detail: made.error };
      const { dir, entry } = made;
      const index = join(dir, ".yakcc", "module-index.cache.json");
      rmSync(index, { force: true });
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      // One lookup, its text and how long it took.
      const lookup = async (request) => {
        const t = Date.now();
        const r = await request(
          "tools/call",
          { name: "yakcc_lookup", arguments: LOOKUP_NEEDS[0] },
          300_000,
        );
        const text = r.result?.content?.map((c) => c.text ?? "").join("") ?? "";
        let building = null;
        try {
          const o = JSON.parse(text);
          if (o.index === "building") building = o;
        } catch {
          // A decision's text, not JSON.
        }
        return { ms: Date.now() - t, text, building };
      };
      let got;
      try {
        got = await mcpSession(
          entry,
          async (request) => {
            const t0 = Date.now();
            // Into the warm-up: the index build starts once the server is up.
            await sleep(3_000);
            const wasBuilding = !existsSync(index);
            const first = await lookup(request);
            // Then as a client told to ask again: after the stated wait, until it decides.
            let later = first;
            let asks = 1;
            while (later.building !== null && Date.now() - t0 < 300_000) {
              await sleep(later.building.retryAfterSeconds * 1000);
              later = await lookup(request);
              asks++;
            }
            return { first, later, asks, wasBuilding };
          },
          dir,
        );
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      const { first, later, asks, wasBuilding } = got;
      const decided = /^Decision — /.test(later.text);
      const said = first.building
        ? `the first lookup answered "building" (${first.building.progress?.done} of ${first.building.progress?.total}, ask again in ${first.building.retryAfterSeconds} s) in ${(first.ms / 1000).toFixed(1)} s (bar 5 s)`
        : `the first lookup answered in ${(first.ms / 1000).toFixed(1)} s without saying the index was building: ${first.text.slice(0, 80)}`;
      return {
        ok: wasBuilding && first.building !== null && first.ms <= 5_000 && decided,
        detail: `${wasBuilding ? "" : "the index was built before the lookup was sent; "}${said}; ${decided ? `asked again as told, it decided on ask ${asks}: ${later.text.slice(0, 60)}` : `it never decided: ${later.text.slice(0, 80)}`}`,
      };
    },
  },
  {
    id: "server-memory",
    reads: [
      "packages/mcp-registry/",
      "packages/registry/",
      "packages/cli/",
      "packages/discovery-search/",
      "packages/node-platform/",
      "packages/duc/",
      "packages/shave/",
    ],
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "The first MCP server after a shave of two packages (a seeded `init`, then `yakcc shave` of semver and of validator: the server's warm-up makes their new roots runnable) never holds more than 1.5 GB, itself and the processes it starts for its capped work together, with a fetch of two of those new roots made during that warm-up, whose readable passes run (semver's `maxSatisfying` and validator's `csCzCheck`, each written or `ready: false` as `fetch-within-budget` takes it; a pack root's readable text comes with the seed), and holds under 600 MB once the warm-up, the fetches and their readable passes are over (the median of 5 s, 30 s after the last of them, nothing asked; the server writes its cache as each root's passes end and as the warm-up ends)",
    async run() {
      // The steward, #1667 12-27 03:45 and 04:10: "peak for a fetch of any pinned root under 1.5
      // GB, idle server under 600 MB ... A gate step on the probe holds both." The server is the
      // largest process of the session's group (`npx` runs it under `npm exec` and a shell), read
      // from /proc every 200 ms: its resident set, and those of the processes it started (below).
      if (process.platform !== "linux") return { ok: false, detail: "needs Linux's /proc" };
      // Two roots of the packages this step shaves, whose readable passes run when fetched: since
      // the nightly pin serves the pack's readable texts with the seed, a fetch of a pack root
      // (diff's `applyPatches`, the email validator's `findingReasonCode`, the step's first pair)
      // starts no passes, and the warm-up skips it. A user's own shaved roots are what still runs
      // passes during the warm-up: semver's `maxSatisfying` (its readable text about 60 s) and
      // validator's `csCzCheck` (a 4,207-line closure), the two `fetch-within-budget` fetches.
      const ids = [
        "semver@7.8.0/ranges/max-satisfying.js#maxSatisfying",
        "validator@13.15.35/lib/isTaxID.js#csCzCheck",
      ];
      // What the server says when a root's readable passes run past their process's heap:
      // `[mcp-registry] readable: <id> too large, the readable passes ran past their process's N MB heap`.
      const tooLargeIn = (said) =>
        [...said.matchAll(/\[mcp-registry\] readable: (\S+) too large, (.*)/g)].map(
          (m) => `${m[1]} (${m[2]})`,
        );
      // The heaviest start a user meets: a project whose registry holds roots no server has made
      // runnable yet, and a fetch while it makes them. Right after `init` the warm-up has nothing to
      // do (init made the pack's roots runnable), and the server idles near 340 MB; after a shave of
      // two packages it makes the new ones for about a minute, and a fetch inside that minute took
      // the server to about 1.6 GB (the steward, #1667 12-27 12:45, on lane:reuse's probe: "a user
      // who shaves their own packages is exactly who fetches during the warm-up").
      const dir = join(scratch, "server-memory");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
      symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
      const go = (args) => yakcc(args, { cwd: dir, timeout: 900_000 });
      const made = go(["init", "--local", "--ide", "claude-code"]);
      if (made.code !== 0) return { ok: false, detail: `init ${failedWith(made, 3)}` };
      const fixture = join(REPO, "packages", "shave", "src", "__fixtures__", "module-graph");
      for (const pkg of ["semver-7.8.0", "validator-13.15.35"]) {
        const sh = go(["shave", join(fixture, pkg), "--offline"]);
        if (sh.code !== 0) return { ok: false, detail: `shave ${pkg} ${failedWith(sh, 3)}` };
      }
      const cache = join(dir, ".yakcc", "emitted-roots.cache.json");
      const written = () => (existsSync(cache) ? statSync(cache).mtimeMs : 0);
      const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      // The server and the processes it started: its capped work (the warm-up's emits, the
      // readable passes) runs in child processes with their own heap flag (worker-cap.ts, #1667
      // 12-29), where it ran on worker threads the server's resident set counted. The server is the
      // innermost process of the group whose last argument is `mcp` (`npx` runs it under `npm exec`
      // and a shell, and the CLI runs itself again with its memory bounded); the largest process
      // stands in where none says `mcp`.
      const serverMb = (pgid) => {
        const procs = [];
        for (const pid of readdirSync("/proc")) {
          if (!/^\d+$/.test(pid)) continue;
          try {
            const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
            // pgrp is the 5th field and ppid the 4th, after the parenthesised command (which may
            // hold spaces).
            const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
            if (Number(fields[2]) !== pgid) continue;
            // A process that has exited and is not yet reaped (a zombie) has no VmRSS line and
            // holds no memory: 0, not NaN (a capped child ended at a fetch's end read NaN, and with
            // it the peak, on cneckar/yakcc#2832's gate).
            const kb = Number(
              /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0,
            );
            const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
            procs.push({
              pid: Number(pid),
              ppid: Number(fields[1]),
              kb,
              mcp: args.at(-1) === "mcp",
            });
          } catch {
            // The process ended between the listing and the read.
          }
        }
        const mcp = procs.filter((p) => p.mcp);
        const server =
          mcp.find((p) => !mcp.some((c) => c.ppid === p.pid)) ??
          procs.reduce((a, p) => (p.kb > (a?.kb ?? -1) ? p : a), undefined);
        if (server === undefined) return 0;
        // Its descendants, at any depth.
        const tree = new Set([server.pid]);
        for (let grew = true; grew; ) {
          grew = false;
          for (const p of procs)
            if (!tree.has(p.pid) && tree.has(p.ppid)) {
              tree.add(p.pid);
              grew = true;
            }
        }
        return procs.filter((p) => tree.has(p.pid)).reduce((n, p) => n + p.kb, 0) / 1024;
      };
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      let got;
      try {
        const before = written();
        got = await mcpSession(
          entry,
          async (request, pgid, server) => {
            const t0 = Date.now();
            const samples = [];
            const timer = setInterval(
              () => samples.push({ t: Date.now() - t0, mb: serverMb(pgid) }),
              200,
            );
            try {
              // The fetches start while the warm-up runs: it writes the cache once, at its end
              // (preEmitRoots), and on two packages it runs about a minute.
              await sleep(5_000);
              const fetches = [];
              for (const [k, id] of ids.entries()) {
                const t = Date.now();
                const during = written() <= before;
                const r = await request(
                  "tools/call",
                  { name: "yakcc_get_module", arguments: { id, into: `src/memory-${k}.ts` } },
                  240_000,
                );
                const text = r.result?.content?.map((c) => c.text ?? "").join("") ?? "";
                // Written, or `ready: false` with when to fetch again, as `fetch-within-budget`
                // takes it: `maxSatisfying`'s emitter text does not lift back, so until its readable
                // text is made the server says so and writes nothing.
                let notReady = false;
                try {
                  notReady = JSON.parse(text).ready === false;
                } catch {
                  // Not JSON: an error's text.
                }
                const wrote = /"wrote"/.test(text);
                fetches.push({ id, ms: Date.now() - t, wrote, notReady, during });
              }
              const fetched = Date.now() - t0;
              // Idle is after the server settles: at 10–15 s after the warm-up one run in three read
              // 1,004 MB, the warm-up's garbage not yet given back (lane:c, #1667 12-27).
              // Idle is read 30 s after the last worker ends (the steward, #1667 12-27 14:45). The
              // server writes its emitted-roots cache once when each fetched root's readable passes
              // end (their text is cached, or the root is marked too large), and once when the
              // warm-up ends; it is paused while passes run, so it ends after them. A fetch writes
              // nothing to it. So the step counts the cache's writes, asking nothing: fetching again
              // to see would make the server write the emitter's text again, and measure that.
              const writes = [];
              const counter = setInterval(() => {
                const m = written();
                if (m > (writes.at(-1)?.m ?? before)) writes.push({ m, t: Date.now() - t0 });
              }, 100);
              try {
                while (writes.length < ids.length + 1 && Date.now() - t0 < 600_000)
                  await sleep(500);
              } finally {
                clearInterval(counter);
              }
              if (writes.length < ids.length + 1)
                return {
                  warmUpUnfinished: true,
                  tooLargeRoots: tooLargeIn(server().said),
                  server: server(),
                  writesAt: writes.map((w) => Math.round(w.t / 1000)),
                  fetches,
                  writes: writes.length,
                  n: samples.length,
                  most: Math.max(0, ...samples.map((x) => x.mb)),
                  last: samples.at(-1)?.mb ?? 0,
                };
              const passed = writes[ids.length - 1].t;
              const warmed = writes[ids.length].t;
              const settled = Math.max(warmed, fetched, passed);
              while (Date.now() - t0 < settled + 35_000) await sleep(500);
              const window = samples
                .filter((x) => x.t >= settled + 30_000)
                .map((x) => x.mb)
                .sort((a, b) => a - b);
              const idle = window[Math.floor(window.length / 2)] ?? Number.NaN;
              return {
                warmed,
                fetched,
                passed,
                idle,
                peak: Math.max(0, ...samples.map((x) => x.mb)),
                // When the peak came, and the server's size at each milestone: what to look at
                // when the bar is missed.
                peakAt: samples.reduce((a, x) => (x.mb > a.mb ? x : a), { t: 0, mb: 0 }).t,
                at: Object.fromEntries(
                  Object.entries({ fetched, passed, warmed }).map(([k, t]) => [
                    k,
                    samples.findLast((x) => x.t <= t)?.mb ?? 0,
                  ]),
                ),
                fetches,
                tooLargeRoots: tooLargeIn(server().said),
                n: samples.length,
              };
            } finally {
              clearInterval(timer);
            }
          },
          dir,
        );
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      // Each cause by name (the steward, #1667 12-28 10:10): a root ended as too large is a failure
      // (since cneckar/yakcc#2770 the worker's limit is real, and these roots were measured as
      // affordable), the server gone is a crash, and only a running server still in its passes at
      // the limit is slow.
      if (got.tooLargeRoots.length > 0)
        return {
          ok: false,
          detail: `ended as too large: ${got.tooLargeRoots.join("; ")}`,
        };
      if (got.warmUpUnfinished && !got.server.alive)
        return {
          ok: false,
          detail: `the server exited (${got.server.how}) before the passes and the warm-up ended; stderr: ${got.server.stderr || "none"}; the cache was written ${got.writes} times of the ${ids.length + 1} expected, at ${got.writesAt.join(", ") || "-"} s (at most ${got.most.toFixed(0)} MB)`,
        };
      if (got.warmUpUnfinished)
        return {
          ok: false,
          detail: `the passes or the warm-up were still running at 600 s; the cache was written ${got.writes} times of the ${ids.length + 1} expected (each fetched root's passes, then the warm-up) within 600 s, at ${got.writesAt.join(", ") || "-"} s (${got.n} samples; the server held at most ${got.most.toFixed(0)} MB, ${got.last.toFixed(0)} MB at the end); fetches: ${got.fetches.map((f) => `${f.id.split("#")[1]} ${f.wrote ? "written" : f.notReady ? "not ready" : "other"} in ${(f.ms / 1000).toFixed(1)} s`).join(", ")}${got.server.stderr ? `; stderr: ${got.server.stderr}` : ""}`,
        };
      const wrote = got.fetches.every((f) => f.wrote || f.notReady);
      // The step measures a fetch inside the warm-up: a warm-up over before the first fetch began
      // measured none.
      const during = got.fetches[0]?.during === true;
      const ok = got.n > 0 && got.idle < 600 && got.peak < 1536 && wrote && during;
      return {
        ok,
        detail: `peak ${got.peak.toFixed(0)} MB (bar 1,536), idle ${got.idle.toFixed(0)} MB (bar 600); the warm-up ended at ${(got.warmed / 1000).toFixed(0)} s, the fetches at ${(got.fetched / 1000).toFixed(0)} s, their readable passes by ${(got.passed / 1000).toFixed(0)} s; ${got.fetches.map((f) => `${f.id.slice(f.id.lastIndexOf("#") + 1)} ${f.wrote ? "written" : f.notReady ? "not ready" : "not written"} in ${(f.ms / 1000).toFixed(1)} s ${f.during ? "during" : "after"} the warm-up`).join(", ")}; ${got.n} samples; peak at ${(got.peakAt / 1000).toFixed(0)} s; ${Object.entries(
          got.at,
        )
          .map(([k, mb]) => `${mb.toFixed(0)} MB when ${k}`)
          .join(", ")}`,
      };
    },
  },
  // In three steps of 10 servers, so that three shards run them side by side: as one step of 30 it
  // was a shard by itself and the longest, 57 minutes of a run's 59 (#1667, the steward 12-31).
  // The 30 servers, the three at a time and the bar (none exits) are as before.
  ...[1, 2, 3].map((third) => ({
    id: `server-no-crash-${third}`,
    part: 2,
    issue: 1667,
    needs: ["install"],
    // The server, its store, the children it starts and its native modules.
    reads: [
      "packages/mcp-registry/",
      "packages/registry/",
      "packages/cli/",
      "packages/discovery-search/",
      "packages/node-platform/",
    ],
    what: `Third ${third} of 3 (the three steps together are 30 servers). The server-memory sequence 10 times, three servers at a time, each on a fresh copy of one project (a seeded \`init\`, then \`yakcc shave\` of semver and of validator): start the server from \`.mcp.json\`, fetch semver's \`maxSatisfying\` and validator's \`csCzCheck\` 5 s in, during the warm-up, wait for the passes and the warm-up to end (the cache's three writes), stop it. No server exits before it is stopped`,
    async run() {
      // The steward, #1667 12-29 08:45, step 5: "a gate step that loops the sequence 30 times stays
      // afterwards, whatever the cause was". The server crashed natively (`corrupted double-linked
      // list`, `free(): invalid next size`, exit 129) in 6 of 18 runs of this sequence while it set
      // V8's heap flag at run time to cap a worker, and in 1 of 18 without the flip, where capped
      // threads were still ended with native work in flight; its capped work now runs in child
      // processes (worker-cap.ts). A crash at that rate fails 30 runs all but certainly.
      if (process.platform === "win32") return { ok: false, detail: "needs a POSIX process group" };
      const ids = [
        "semver@7.8.0/ranges/max-satisfying.js#maxSatisfying",
        "validator@13.15.35/lib/isTaxID.js#csCzCheck",
      ];
      const base = join(scratch, `server-no-crash-${third}`);
      mkdirSync(base, { recursive: true });
      writeFileSync(join(base, "package.json"), '{"name":"app","version":"1.0.0"}');
      const go = (args) => yakcc(args, { cwd: base, timeout: 900_000 });
      const made = go(["init", "--local", "--ide", "claude-code"]);
      if (made.code !== 0) return { ok: false, detail: `init ${failedWith(made, 3)}` };
      const fixture = join(REPO, "packages", "shave", "src", "__fixtures__", "module-graph");
      for (const pkg of ["semver-7.8.0", "validator-13.15.35"]) {
        const sh = go(["shave", join(fixture, pkg), "--offline"]);
        if (sh.code !== 0) return { ok: false, detail: `shave ${pkg} ${failedWith(sh, 3)}` };
      }
      const entry = JSON.parse(readFileSync(join(base, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      const once = async (n) => {
        const dir = join(scratch, `server-no-crash-${third}-run-${n}`);
        rmSync(dir, { recursive: true, force: true });
        cpSync(base, dir, { recursive: true });
        // The packed CLI the gate installed, not the published one `.mcp.json`'s `npx` would fetch.
        symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
        const cache = join(dir, ".yakcc", "emitted-roots.cache.json");
        const written = () => (existsSync(cache) ? statSync(cache).mtimeMs : 0);
        try {
          return await mcpSession(
            entry,
            async (request, _pgid, server) => {
              const before = written();
              const t0 = Date.now();
              await sleep(5_000);
              for (const [k, id] of ids.entries()) {
                if (!server().alive) break;
                await request(
                  "tools/call",
                  { name: "yakcc_get_module", arguments: { id, into: `src/crash-${k}.ts` } },
                  240_000,
                ).catch(() => {});
              }
              let writes = 0;
              let last = before;
              while (server().alive && writes < ids.length + 1 && Date.now() - t0 < 600_000) {
                const m = written();
                if (m > last) {
                  writes++;
                  last = m;
                }
                await sleep(250);
              }
              const s = server();
              return { n, writes, alive: s.alive, how: s.how, stderr: s.stderr };
            },
            dir,
          );
        } catch (e) {
          // The server gone before it answered, or a call it never answered.
          return { n, writes: 0, alive: false, how: "", stderr: e.message };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      };
      const runs = [];
      let next = 0;
      await Promise.all(
        [0, 1, 2].map(async () => {
          while (next < 10) runs.push(await once(next++));
        }),
      );
      const crashed = runs.filter((r) => !r.alive);
      const unfinished = runs.filter((r) => r.alive && r.writes < ids.length + 1);
      return {
        ok: crashed.length === 0,
        detail:
          crashed.length === 0
            ? `10 of 10 servers ran to their stop (${10 - unfinished.length} with the passes and the warm-up over, ${unfinished.length} still in them at 600 s)`
            : `${crashed.length} of 10 servers exited before they were stopped: ${crashed
                .slice(0, 3)
                .map(
                  (r) =>
                    `run ${r.n} (${r.how || "no exit status"}, after ${r.writes} of the cache's ${ids.length + 1} writes): ${r.stderr || "nothing on stderr"}`,
                )
                .join("; ")}`,
      };
    },
  })),
  {
    id: "card-size-bounds-fetch",
    reads: [
      "packages/mcp-registry/",
      "packages/registry/",
      "packages/duc/",
      "packages/compile/",
      "packages/cli/",
      "packages/shave/",
    ],
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "A lookup's card never gives an estimate as a size: for a root the project shaved whole (semver's `satisfies`), once the warm-up has made its emitter's text, the card says `up to N lines` (or the lines a fetch wrote), never `~N`, and the fetch then writes at most N lines",
    async run() {
      // The steward, #1667 12-27 08:00: "a card never shows an estimate as if it were measured ...
      // A gate step: for an unseeded whole-module root, the card's number is at least what the
      // fetch then writes." The closure-token estimate it replaced said ~27 lines for a fetch that
      // wrote 4,207 (lane:core, 06:57).
      const dir = join(scratch, "card-size");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
      symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
      const go = (args) => yakcc(args, { cwd: dir, timeout: 900_000 });
      const made = go(["init", "--local", "--ide", "claude-code"]);
      if (made.code !== 0) return { ok: false, detail: `init ${failedWith(made, 3)}` };
      const fixture = join(REPO, "packages", "shave", "src", "__fixtures__", "module-graph");
      const sh = go(["shave", join(fixture, "semver-7.8.0"), "--offline"]);
      if (sh.code !== 0) return { ok: false, detail: `shave ${failedWith(sh, 3)}` };
      const cache = join(dir, ".yakcc", "emitted-roots.cache.json");
      const written = () => (existsSync(cache) ? statSync(cache).mtimeMs : 0);
      const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const id = "semver@7.8.0/functions/satisfies.js#satisfies";
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      let got;
      try {
        const before = written();
        got = await mcpSession(
          // A budget past the readable passes, so the fetch writes a text whose lines are counted.
          { ...entry, env: { ...(entry.env ?? {}), YAKCC_READABLE_BUDGET_MS: "600000" } },
          async (request) => {
            const t0 = Date.now();
            while (written() <= before && Date.now() - t0 < 180_000) await sleep(500);
            if (written() <= before) return { warmUpUnfinished: true };
            const l = await request(
              "tools/call",
              {
                name: "yakcc_lookup",
                arguments: {
                  need: "whether a version satisfies a semver range",
                  examples: [
                    { args: ["1.2.3", "^1.0.0"], returns: true },
                    { args: ["2.0.0", "^1.0.0"], returns: false },
                  ],
                },
              },
              120_000,
            );
            const text = l.result?.content?.[0]?.text ?? "";
            const card = text.split(/\n(?=\d+\. )/).find((c) => c.includes(`id: ${id}`));
            const r = await request(
              "tools/call",
              { name: "yakcc_get_module", arguments: { id, into: "src/satisfies.ts" } },
              700_000,
            );
            const answer = JSON.parse(r.result?.content?.[0]?.text ?? "{}");
            return { card: card?.split("\n")[0], answer, approx: /~\d+ lines/.test(text) };
          },
          dir,
        );
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      if (got.warmUpUnfinished)
        return { ok: false, detail: "the warm-up did not write its cache within 180 s" };
      const size = /(?:up to )?(\d+) lines$/.exec(got.card ?? "");
      const file = join(dir, "src", "satisfies.ts");
      const lines = existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").length : 0;
      const ok = size !== null && !got.approx && lines > 0 && lines <= Number(size[1]);
      return {
        ok,
        detail: `card: "${(got.card ?? "no card for satisfies").replace(/^.*\]\s+/, "")}"; the fetch wrote ${lines} lines (${got.answer.written ?? got.answer.error ?? (got.answer.ready === false ? "not ready" : "?")})${got.approx ? "; a card gave ~N lines" : ""}`,
      };
    },
  },
  {
    id: "stats-counts-reuse",
    part: 2,
    issue: 2634,
    needs: ["lookup-decides"],
    what: "`yakcc stats` in the project counts that project, and names the module lookup-decides just fetched; `--all` counts the machine, at least as much",
    async run() {
      // The steward, #1667 12-25 13:15 (#2634 item 5): stats in a project reports that project,
      // --all the machine, and a reuse just made is counted. The fetch is lookup-decides', through
      // the MCP server `init` registered; no hook session is needed for it to count.
      if (packReused === undefined) return { ok: false, detail: "lookup-decides fetched nothing" };
      const json = (args) => {
        const r = yakcc(["stats", ...args, "--json"]);
        try {
          return { r, out: JSON.parse(r.out.trim().split("\n").pop()) };
        } catch {
          return { r, out: undefined };
        }
      };
      const here = json([]);
      const all = json(["--all"]);
      if (here.out === undefined || all.out === undefined)
        return { ok: false, detail: `stats --json: ${tail((here.out ? all : here).r.out, 2)}` };
      const text = yakcc(["stats"]);
      // The gate's MCP client is `yakcc-ship-gate`, so its session is an automated run: counted
      // apart from the project's totals, under `funnel.automated` and "In the automated runs:"
      // (#2960 row 8). The reuse is named there.
      const reuse = (o) => o.funnel?.automated?.reuse;
      const named = reuse(here.out)?.modules?.some((m) => m.root === packReused) === true;
      const line =
        text.out.split("\n").find((l) => l.startsWith("In the automated runs: Reused: ")) ??
        "(no automated Reused line)";
      return {
        ok:
          here.out.scope?.kind === "project" &&
          named &&
          line.includes(packReused) &&
          all.out.scope?.kind === "machine" &&
          reuse(all.out)?.fetched >= reuse(here.out)?.fetched,
        detail: `in the project: ${reuse(here.out)?.fetched} reused in automated runs (${packReused} ${named ? "named" : "not named"}); --all: ${reuse(all.out)?.fetched}; "${line}"`,
      };
    },
  },
  {
    id: "lookup-decides-file",
    part: 2,
    issue: 2402,
    needs: ["init"],
    what: "As lookup-decides, with one file shaved (`yakcc shave src-lf/year.ts`): the lookup decides reuse of daysInYear",
    async run() {
      return lookupDecides(LOOKUP_DECIDES.file, true);
    },
  },
  {
    id: "readme-examples",
    part: 2,
    issue: 2346,
    needs: ["init"],
    what: "Each request the README's first screen names decides reuse of its starter-pack atom on a fresh install, through the default surface",
    async run() {
      const readme = readFileSync(join(REPO, "README.md"), "utf8").replace(/\s+/g, " ");
      const absent = README_EXAMPLES.filter((e) => !readme.includes(e.says));
      if (absent.length > 0)
        return {
          ok: false,
          detail: `README no longer says: ${absent.map((e) => e.says).join("; ")}`,
        };
      const entry = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers?.yakcc;
      if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
      const got = await mcpSession(entry, async (request) => {
        const out = [];
        for (const e of README_EXAMPLES) {
          const ask = async () =>
            (
              await request(
                "tools/call",
                { name: "yakcc_lookup", arguments: { need: e.need, examples: e.examples } },
                300_000,
              )
            ).result?.content
              ?.map((c) => c.text ?? "")
              .join("") ?? "";
          // A new server's first lookup is first-lookup's to time: asked once more, warm.
          let answer = await ask();
          if (!/^Decision — reuse /m.test(answer)) answer = await ask();
          out.push({ e, id: /^Decision — reuse (\S+):/m.exec(answer)?.[1], answer });
        }
        return out;
      });
      const wrong = got.filter((g) => !g.id?.startsWith(g.e.reuses));
      return {
        ok: wrong.length === 0,
        detail: got
          .map((g) =>
            g.id?.startsWith(g.e.reuses)
              ? `${g.e.says}: reuse ${g.id}`
              : `${g.e.says}: ${g.answer.split("\n")[0].slice(0, 160)}`,
          )
          .join("; "),
      };
    },
  },
  {
    id: "prompt-in-project",
    part: 2,
    issue: 1653,
    needs: ["init"],
    what: "The discovery prompt that CLAUDE.md imports exists in the project",
    async run() {
      const path = join(project, "CLAUDE.md");
      if (!existsSync(path)) return { ok: false, detail: "no CLAUDE.md" };
      const imports = [...readFileSync(path, "utf8").matchAll(/^@(\S+)$/gm)].map((m) => m[1]);
      if (imports.length === 0) return { ok: false, detail: "CLAUDE.md imports nothing" };
      const missing = imports.filter((p) => !existsSync(join(project, p)));
      return {
        ok: missing.length === 0,
        detail: missing.length ? `imported but absent: ${missing.join(", ")}` : imports.join(", "),
      };
    },
  },
  {
    id: "hook-entry-identical",
    part: 2,
    issue: 1667,
    needs: ["init"],
    what: "The hooks' own entry (`dist/hook.js`, which `.yakcc/hook.mjs` runs) and the full CLI give byte-identical output and exit codes for the same payloads: a prompt that shows modules, a code write held because none was looked at, a small write, a prompt with nothing to show, a session's end",
    async run() {
      // The steward's ruling 2 of 12-23 22:05 on #1667: one implementation, two entries, not a
      // fork. Each side runs the same session from its own home, sessions and telemetry, so the
      // state one leaves cannot answer for the other; the command `init` wrote is a third side.
      const dist = join(project, "node_modules", "@yakcc", "cli", "dist");
      const settings = JSON.parse(readFileSync(join(project, ".claude", "settings.json"), "utf8"));
      const written = (event) =>
        settings.hooks?.[event]?.flatMap((h) => h.hooks ?? []).find((h) => h._yakcc)?.command;
      const lines = Array.from({ length: 15 }, (_, i) => `  const v${i} = values[${i}] ?? 0;`);
      const session = (name, runHook) => {
        const home = join(scratch, `hook-entry-${name}`);
        mkdirSync(home, { recursive: true });
        const env = {
          HOME: home,
          USERPROFILE: home,
          YAKCC_SESSIONS_DIR: join(home, "sessions"),
          YAKCC_TELEMETRY_DIR: join(home, "telemetry"),
        };
        const call = (sub, payload) =>
          runHook(
            sub,
            env,
            JSON.stringify({ session_id: "ship-gate-hook-entry", cwd: project, ...payload }),
          );
        const out = [];
        out.push([
          "the prompt",
          call("hook-prompt", {
            hook_event_name: "UserPromptSubmit",
            prompt: "Format a number of bytes as a human-readable string like 1.31KB.",
          }),
        ]);
        let card = "";
        try {
          card = JSON.parse(out[0][1].stdout).hookSpecificOutput?.additionalContext ?? "";
        } catch {}
        // Claude Code keeps the card in the transcript, which the edit hook reads.
        const transcript = join(home, "transcript.jsonl");
        writeFileSync(
          transcript,
          `${JSON.stringify({ type: "attachment", attachment: { type: "hook_additional_context", content: [card] } })}\n`,
        );
        out.push([
          "the held write",
          call("hook-intercept", {
            hook_event_name: "PreToolUse",
            transcript_path: transcript,
            tool_name: "Write",
            tool_input: {
              file_path: join(project, "src", "sum.ts"),
              content: `export function sum(values: number[]): number {\n${lines.join("\n")}\n  return v0 + v1;\n}\n`,
            },
          }),
        ]);
        out.push([
          "the small write",
          call("hook-intercept", {
            hook_event_name: "PreToolUse",
            tool_name: "Write",
            tool_input: {
              file_path: join(project, "src", "squares.ts"),
              content: SOURCE_HOOK_WRITE,
            },
          }),
        ]);
        out.push([
          "the prompt with nothing to show",
          call("hook-prompt", { hook_event_name: "UserPromptSubmit", prompt: "hi" }),
        ]);
        out.push([
          "the session's end",
          call("hook-end", { hook_event_name: "SessionEnd", reason: "exit" }),
        ]);
        return { out, card };
      };
      const node = (file) => (sub, env, input) =>
        run(process.execPath, [join(dist, file), sub], { env, input, timeout: 300_000 });
      const full = session("full", node("bin.js"));
      const entry = session("entry", node("hook.js"));
      const event = {
        "hook-prompt": "UserPromptSubmit",
        "hook-intercept": "PreToolUse",
        "hook-end": "SessionEnd",
      };
      const asWritten = session("as-written", (sub, env, input) => {
        const r = spawnSync(written(event[sub]) ?? "false", {
          cwd: project,
          env: { ...ENV, ...env },
          shell: true,
          encoding: "utf8",
          input,
          timeout: 300_000,
        });
        return {
          code: r.status,
          stdout: r.stdout ?? "",
          out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
        };
      });
      const differ = [];
      for (const [name, other] of [
        ["dist/hook.js", entry],
        ["the command init wrote", asWritten],
      ])
        full.out.forEach(([what, r], i) => {
          const o = other.out[i][1];
          if (o.code !== r.code || o.stdout !== r.stdout)
            differ.push(
              `${what}: ${name} exited ${o.code} with ${JSON.stringify(o.stdout.slice(0, 80))}, the full CLI ${r.code} with ${JSON.stringify(r.stdout.slice(0, 80))}`,
            );
        });
      const held = /"permissionDecision":\s*"deny"/.test(full.out[1][1].stdout);
      const problems = [
        full.card === "" && "the prompt showed no modules",
        !held && "the write was not held",
        ...differ,
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : `${full.out.length} payloads, byte-identical from bin.js, hook.js and the command init wrote (a card of ${full.card.length} characters; the write held)`,
      };
    },
  },
  {
    id: "shave-ts",
    part: 1,
    needs: ["init"],
    what: "`yakcc shave` stores a TypeScript function as an atom",
    async run() {
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "src", "clamp.ts"), SOURCE_TS);
      const r = yakcc(["shave", "src", "--offline"], { timeout: 900_000 });
      // A count of atoms seen is not enough: the command once reported atoms and stored nothing.
      const stored = Number(/stored: (\d+) new/.exec(r.out)?.[1] ?? 0);
      return { ok: r.code === 0 && stored > 0, detail: tail(r.out, 4) };
    },
  },
  {
    id: "query-finds-shaved",
    part: 1,
    needs: ["shave-ts"],
    what: "`yakcc query` finds the atom that was just shaved",
    async run() {
      const r = yakcc(["query", "--atoms", "clamp a number into a closed range", "--top", "5"], {
        timeout: 600_000,
      });
      const first = r.out.split("\n").find((l) => /^1\. /.test(l)) ?? "";
      return { ok: r.code === 0 && /clamp/i.test(first), detail: first || tail(r.out, 3) };
    },
  },
  {
    id: "shave-l2",
    part: 1,
    issue: 1421,
    needs: ["init"],
    what: "`yakcc shave` proves one contract and disproves another, and `yakcc query` shows both verdicts",
    async run() {
      const dir = join(project, "src-l2");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "bound.ts"), SOURCE_L2_PROVEN);
      writeFileSync(join(dir, "step.ts"), SOURCE_L2_DISPROVEN);
      const r = yakcc(["shave", "src-l2", "--offline"], { timeout: 900_000 });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 3) };
      // The verdict on the line of the atom itself: its contract is named after its summary.
      const verdictOf = (query, name) => {
        const q = yakcc(["query", "--atoms", query, "--top", "5"], { timeout: 600_000 });
        const line = q.out.split("\n").find((l) => l.includes(name)) ?? "";
        return /l2=([a-z-]+)/.exec(line)?.[1];
      };
      const proven = verdictOf("bound a reading between a floor and a ceiling", "Bound-a-reading");
      const disproven = verdictOf("step a counter up by one", "Step-a-counter");
      return {
        ok: proven === "proven" && disproven === "not-proven",
        detail: `bound: l2=${proven ?? "none"}; step: l2=${disproven ?? "none"}`,
      };
    },
  },
  {
    id: "specialize",
    part: 2,
    issue: 2022,
    needs: ["init"],
    what: "`yakcc specialize` binds an option to a literal, stores a smaller root that agrees with the general one, and `yakcc emit` emits it and it runs",
    async run() {
      const dir = join(project, "src-spec");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "numeric.ts"), SOURCE_SPECIALIZE);
      const shaved = yakcc(["shave", "src-spec", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-spec", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const general = rows.find((r) => r.name === "isNumberText")?.graphRoot;
      if (!general) return { ok: false, detail: "isNumberText has no root" };
      const spec = yakcc([
        "specialize",
        general,
        "--bind",
        '{"options":{"no_symbols":true}}',
        "--json",
      ]);
      let r;
      try {
        r = JSON.parse(spec.out);
      } catch {
        return { ok: false, detail: tail(spec.out, 2) };
      }
      const numbers = `nodes ${r.nodes.general}→${r.nodes.specialized}, atoms ${r.closureAtoms.general}→${r.closureAtoms.specialized}, bytes ${r.bytes.general}→${r.bytes.specialized}, agreed on ${r.checked}`;
      if (!r.stored || r.closureAtoms.specialized >= r.closureAtoms.general)
        return { ok: false, detail: numbers };
      const out = join(project, "out-spec");
      const emitted = yakcc(["emit", r.root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); const f = m[${JSON.stringify(r.exportName)}]; console.log(f("123"), f("12.5"), f("-1"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "true false false",
        detail: `${numbers}; ran: ${ran.stdout.trim() || tail(ran.out, 1)}`,
      };
    },
  },
  {
    id: "specialize-pure-call",
    part: 2,
    issue: 2022,
    needs: ["init"],
    what: "`yakcc specialize` of a function that merges its options with a module constant through its module's own `merge` (validator's isURL, as Babel ships it) folds the merge by running `merge` once its graph shows it writes only its first argument, stores the smaller root, and its emitted TypeScript runs",
    async run() {
      const dir = join(project, "src-spec-merge");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "merge.js"), SOURCE_SPECIALIZE_MERGE);
      writeFileSync(join(dir, "isWord.js"), SOURCE_SPECIALIZE_MERGED);
      const shaved = yakcc(["shave", "src-spec-merge", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-spec-merge", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const general = rows.find((r) => r.name === "isWord")?.graphRoot;
      if (!general) return { ok: false, detail: "isWord has no root" };
      const spec = yakcc([
        "specialize",
        general,
        "--bind",
        '{"options":{"strict":true}}',
        "--json",
      ]);
      let r;
      try {
        r = JSON.parse(spec.out);
      } catch {
        return { ok: false, detail: tail(spec.out, 2) };
      }
      if (!r.stored || r.branches < 1)
        return { ok: false, detail: `not folded through merge: ${tail(spec.out, 2)}` };
      const out = join(project, "out-spec-merge");
      const emitted = yakcc(["emit", r.root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); const f = m[${JSON.stringify(r.exportName)}]; console.log(f("abcd"), f("ab cd"), f("ab"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "true false false",
        detail: `nodes ${r.nodes.general}→${r.nodes.specialized}, folded ${r.folded}, branches ${r.branches}, agreed on ${r.checked}; ran: ${ran.stdout.trim() || tail(ran.out, 1)}`,
      };
    },
  },
  {
    id: "specialize-module-binding",
    part: 2,
    issue: 2022,
    needs: ["init"],
    what: "`yakcc specialize` of a function that reads a name its CommonJS module assigns (Babel's output, as validator ships it) checks and stores it, and its emitted TypeScript runs",
    async run() {
      const dir = join(project, "src-spec-cjs");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "isDigitText.js"), SOURCE_SPECIALIZE_CJS);
      writeFileSync(join(dir, "check.js"), SOURCE_SPECIALIZE_CHECK);
      const shaved = yakcc(["shave", "src-spec-cjs", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-spec-cjs", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const general = rows.find((r) => r.name === "isDigitText")?.graphRoot;
      if (!general) return { ok: false, detail: "isDigitText has no root" };
      const spec = yakcc([
        "specialize",
        general,
        "--bind",
        '{"options":{"no_symbols":true}}',
        "--json",
      ]);
      let r;
      try {
        r = JSON.parse(spec.out);
      } catch {
        return { ok: false, detail: tail(spec.out, 2) };
      }
      if (!r.stored) return { ok: false, detail: `not stored: ${tail(spec.out, 2)}` };
      const out = join(project, "out-spec-cjs");
      const emitted = yakcc(["emit", r.root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); const f = m[${JSON.stringify(r.exportName)}]; let t; try { f(5); } catch (e) { t = e.name; } console.log(f("123"), f("12.5"), f("-1"), t);`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "true false false TypeError",
        detail: `nodes ${r.nodes.general}→${r.nodes.specialized}, agreed on ${r.checked}; ran: ${ran.stdout.trim() || tail(ran.out, 1)}`,
      };
    },
  },
  {
    id: "emit-ts-runtime-primitives",
    part: 2,
    issue: 2004,
    needs: ["init"],
    what: "`yakcc emit --target ts` of a function with try/catch and of one with an object rest writes TypeScript that needs nothing but itself, and both run",
    async run() {
      const dir = join(project, "src-rt");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "prims.ts"), SOURCE_RUNTIME_PRIMITIVES);
      const shaved = yakcc(["shave", "src-rt", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-rt", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const outs = {};
      for (const name of ["parseOr", "otherKeys"]) {
        const root = rows.find((r) => r.name === name)?.graphRoot;
        if (!root) return { ok: false, detail: `${name} has no root` };
        const out = join(project, `out-rt-${name}`);
        const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
        if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
        const text = readFileSync(join(out, "closure.ts"), "utf8");
        if (/^import\s/m.test(text))
          return { ok: false, detail: `${name}: imports ${/^import.*$/m.exec(text)?.[0]}` };
        outs[name] = join(out, "closure.ts");
      }
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const a = await import(${JSON.stringify(`file://${outs.parseOr}`)}); const b = await import(${JSON.stringify(`file://${outs.otherKeys}`)}); console.log(a.parseOr("12", 0), a.parseOr("{", 7), b.otherKeys({ id: 3, z: 1, a: 2 }));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "12 7 a,z:3",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-ts-strict",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc emit --target ts --strict` writes TypeScript that `tsc --strict` accepts (what the checker cannot type given `any`), with no import, the same bytes twice, and it runs",
    async run() {
      const dir = join(project, "src-strict");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "units.js"), SOURCE_STRICT);
      const shaved = yakcc(["shave", "src-strict", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-strict", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "toMillis")?.graphRoot;
      if (!root) return { ok: false, detail: "toMillis has no root" };
      const texts = [];
      for (const side of ["a", "b"]) {
        const out = join(project, `out-strict-${side}`);
        const emitted = yakcc(["emit", root, "--target", "ts", "--strict", "-o", out]);
        if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
        texts.push(readFileSync(join(out, "closure.ts"), "utf8"));
      }
      if (texts[0] !== texts[1]) return { ok: false, detail: "two emits of one root differ" };
      if (/^import\s/m.test(texts[0]))
        return { ok: false, detail: `imports ${/^import.*$/m.exec(texts[0])?.[0]}` };
      // TypeScript's own checker, as the installed package has it, with every strict option, for
      // the ES2024 that `--strict` writes for (what Node 20 and later run).
      const require = createRequire(join(project, "package.json"));
      const { Project, ts } = require("ts-morph");
      const checker = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          strict: true,
          target: ts.ScriptTarget.ES2024,
          module: ts.ModuleKind.ES2022,
          lib: ["lib.es2024.d.ts"],
          noEmit: true,
        },
      });
      const errors = checker
        .createSourceFile("closure.ts", texts[0])
        .getPreEmitDiagnostics()
        .filter((d) => d.getCategory() === ts.DiagnosticCategory.Error);
      if (errors.length > 0)
        return {
          ok: false,
          detail: `tsc --strict: ${errors.length} error(s), first TS${errors[0].getCode()}`,
        };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(project, "out-strict-a", "closure.ts")}`)}); console.log(m.toMillis("2m"), m.toMillis("3"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "120000 3000",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "compile-provenance",
    part: 3,
    issue: 1667,
    needs: ["init"],
    what: "`yakcc compile` of a shaved block (by the start of its root, as `yakcc query --atoms` shows it) writes a module whose header names each block's root above its code and a manifest whose entries are the registry's (root, spec hash, the shaved graph's block) with the code written and a verification status; a second compile gives the same bytes",
    async run() {
      const dir = join(project, "src-compile");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "weeks.js"), SOURCE_COMPILE);
      const shaved = yakcc(["shave", "src-compile", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-compile", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const graphRoot = rows.find((r) => r.name === "weeksToDays")?.graphRoot;
      if (!graphRoot) return { ok: false, detail: "weeksToDays has no root" };
      const q = yakcc([
        "query",
        "convert a number of whole weeks to days",
        "--atoms",
        "--top",
        "50",
      ]);
      const line = q.out.split("\n").find((l) => l.includes(`root=${graphRoot.slice(0, 12)}`));
      const prefix = /block=([0-9a-f]{8,})/.exec(line ?? "")?.[1];
      if (!prefix)
        return { ok: false, detail: `the query lists no block of ${graphRoot.slice(0, 12)}` };
      const files = [];
      for (const out of ["out-compile-a", "out-compile-b"]) {
        const c = yakcc(["compile", prefix, "-o", join(project, out)]);
        if (c.code !== 0) return { ok: false, detail: tail(c.out, 2) };
        files.push([
          readFileSync(join(project, out, "module.ts"), "utf8"),
          readFileSync(join(project, out, "manifest.json"), "utf8"),
        ]);
      }
      if (files[0][0] !== files[1][0] || files[0][1] !== files[1][1])
        return { ok: false, detail: "a second compile differs" };
      const [text, manifestText] = files[0];
      let manifest;
      try {
        manifest = JSON.parse(manifestText);
      } catch {
        return { ok: false, detail: "manifest.json is not JSON" };
      }
      if (!manifest.entry?.startsWith(prefix) || !Array.isArray(manifest.entries))
        return { ok: false, detail: `the manifest's entry is ${manifest.entry}` };
      const Database = createRequire(join(project, "package.json"))("better-sqlite3");
      const db = new Database(join(project, ".yakcc", "registry.sqlite"), { readonly: true });
      try {
        for (const e of manifest.entries) {
          const row = db
            .prepare("SELECT spec_hash, graph_root FROM blocks WHERE block_merkle_root = ?")
            .get(e.blockMerkleRoot);
          if (!row) return { ok: false, detail: `${e.blockMerkleRoot} is not in the registry` };
          if (row.spec_hash !== e.specHash)
            return { ok: false, detail: `${e.blockMerkleRoot}'s spec hash is not the registry's` };
          if (typeof e.verificationStatus !== "string")
            return { ok: false, detail: `${e.blockMerkleRoot} has no verification status` };
          const header = `// --- block: ${e.blockMerkleRoot} ---\n`;
          const at = text.indexOf(header);
          if (at < 0 || !text.slice(at + header.length).startsWith(e.source))
            return {
              ok: false,
              detail: `the module lacks ${e.blockMerkleRoot}'s header above its code`,
            };
        }
        const entryRow = db
          .prepare("SELECT graph_root FROM blocks WHERE block_merkle_root = ?")
          .get(manifest.entry);
        if (entryRow?.graph_root !== graphRoot)
          return { ok: false, detail: "the entry block is not the shaved root's" };
      } finally {
        db.close();
      }
      if (!text.startsWith("// Assembled by @yakcc/compile"))
        return { ok: false, detail: "the module has no header" };
      return {
        ok: true,
        detail: `${manifest.entries.length} block(s) from ${prefix}, each the registry's, the same bytes twice`,
      };
    },
  },
  {
    id: "emit-multi-root",
    part: 3,
    issue: 1667,
    needs: ["init"],
    what: "`yakcc emit <root> <root>` writes exactly those roots' union as one library: both exported, the helper one of them calls kept and not exported, the package's other exports left out, and it runs",
    async run() {
      const dir = join(project, "src-library");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "prices.js"), SOURCE_LIBRARY);
      const shaved = yakcc(["shave", "src-library", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-library", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = (name) => rows.find((r) => r.name === name)?.graphRoot;
      if (!root("addPrices") || !root("shout"))
        return { ok: false, detail: "addPrices or shout has no root" };
      const out = join(project, "out-multi-root");
      const emitted = yakcc([
        "emit",
        root("addPrices"),
        root("shout"),
        "--target",
        "ts",
        "-o",
        out,
      ]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      if (/whisper/.test(text)) return { ok: false, detail: "the library carries whisper" };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(Object.keys(m).sort().join(","), m.addPrices(0.1, 0.2), m.shout("hi"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "addPrices,shout 0.3 HI!",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 1)}`,
      };
    },
  },
  {
    id: "registry-rebuild",
    part: 1,
    issue: 1667,
    // init provisions the embedding model the offline shave reads.
    needs: ["init"],
    what: "A registry embedded with another model is refused by a search that names its provider, with `yakcc registry rebuild` named as the fix; the rebuild re-embeds every block, and the search then answers as it did before",
    async run() {
      const dir = join(scratch, "rebuild");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "units.js"), SOURCE_COMPILE);
      // A provider named, as a user who changed models names one; the shave stays offline.
      const named = { YAKCC_EMBEDDING_PROVIDER: "local" };
      const go = (args, env = named) => run(bin(), args, { cwd: dir, env, timeout: 900_000 });
      const init = go(["init", "--local", "--no-seed", "--skip-hooks"], {});
      if (init.code !== 0) return { ok: false, detail: `init ${failedWith(init, 4)}` };
      const shaved = go(["shave", "src", "--offline"], {});
      if (shaved.code !== 0) return { ok: false, detail: `shave: ${tail(shaved.out, 2)}` };
      const original = join(dir, ".yakcc", "registry.sqlite");
      const ask = (registry) =>
        go(["query", "convert a number of whole weeks to days", "--atoms", "--registry", registry]);
      const before = ask(original);
      if (before.code !== 0) return { ok: false, detail: `query: ${tail(before.out, 2)}` };
      // The same registry as if it had been embedded with another model.
      const other = join(dir, "other-model.sqlite");
      copyFileSync(original, other);
      const Database = createRequire(join(project, "package.json"))("better-sqlite3");
      const db = new Database(other);
      db.prepare("UPDATE registry_meta SET value = ? WHERE key = ?").run(
        "other/model",
        "embedding_model_id",
      );
      const blocks = db.prepare("SELECT COUNT(*) AS n FROM blocks").get().n;
      db.close();
      const refused = ask(other);
      if (refused.code === 0) return { ok: false, detail: "the search did not refuse" };
      if (!/yakcc registry rebuild/.test(refused.out))
        return { ok: false, detail: `the refusal names no fix: ${tail(refused.out, 1)}` };
      const rebuilt = go(["registry", "rebuild", "--path", other]);
      const n = Number(/(\d+) blocks re-embedded with model/.exec(rebuilt.out)?.[1] ?? -1);
      if (rebuilt.code !== 0 || n !== blocks)
        return { ok: false, detail: `rebuild: ${tail(rebuilt.out, 1)} (${blocks} blocks)` };
      const after = ask(other);
      return {
        ok:
          after.code === 0 &&
          after.stdout === before.stdout &&
          /block=[0-9a-f]{12}/.test(after.stdout),
        detail:
          after.stdout === before.stdout
            ? `refused, ${n} blocks re-embedded, the same answer after`
            : `after: ${tail(after.out, 2)}`,
      };
    },
  },
  {
    id: "emit-ts-provenance",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc emit --target ts` heads the module with the root's content hashes, its contract in one line and what it reaches, and records it in `yakcc.lock.json` by hash with its verification status; both are the same bytes on a second emit, and the module is the same bytes from a registry that records other checks of the root",
    async run() {
      const dir = join(project, "src-provenance");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "units.js"), SOURCE_STRICT);
      const shaved = yakcc(["shave", "src-provenance", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-provenance", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const row = rows.find((r) => r.name === "toMillis");
      if (!row?.graphRoot) return { ok: false, detail: "toMillis has no root" };
      const out = join(project, "out-provenance");
      const files = [];
      for (let i = 0; i < 2; i++) {
        const emitted = yakcc(["emit", row.graphRoot, "--target", "ts", "--strict", "-o", out]);
        if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
        files.push([
          readFileSync(join(out, "closure.ts"), "utf8"),
          readFileSync(join(out, "yakcc.lock.json"), "utf8"),
        ]);
      }
      if (files[0][0] !== files[1][0] || files[0][1] !== files[1][1])
        return { ok: false, detail: "a second emit differs" };
      const [text, lockText] = files[0];
      const head = text.slice(0, text.indexOf("\n\n"));
      const missing = [
        [row.graphRoot, "the graph root"],
        ["toMillis(", "the contract line"],
        ["// pure:", "what it reaches"],
        [`yakcc emit ${row.graphRoot} --target ts --strict`, "how to regenerate it"],
      ].find(([needle]) => !head.includes(needle));
      if (missing) return { ok: false, detail: `the header lacks ${missing[1]}` };
      if (head.includes("verification"))
        return { ok: false, detail: "the header names a registry's verification status" };
      let lock;
      try {
        lock = JSON.parse(lockText);
      } catch {
        return { ok: false, detail: "yakcc.lock.json is not JSON" };
      }
      const entry = lock.files?.["closure.ts"];
      const sha = createHash("sha256").update(text).digest("hex");
      if (!(entry?.sha256 === sha && entry.roots?.[0]?.graphRoot === row.graphRoot))
        return {
          ok: false,
          detail: entry
            ? `locked ${entry.sha256.slice(0, 12)} (file ${sha.slice(0, 12)})`
            : "no lock entry",
        };
      if (typeof entry.roots[0].verification !== "string")
        return { ok: false, detail: "the lock entry has no verification status" };
      // A registry that records an L2 verdict for the root writes the same module; its lock entry
      // says what it records.
      const other = join(project, "provenance-other.sqlite");
      copyFileSync(join(project, ".yakcc", "registry.sqlite"), other);
      const Database = createRequire(join(project, "package.json"))("better-sqlite3");
      const db = new Database(other);
      db.prepare(
        "INSERT INTO l2_root_verdicts (graph_root, spec_hash, verdict, record, record_hash, at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(row.graphRoot, entry.roots[0].specHash, "proven", "{}", "0".repeat(64), 1);
      db.close();
      const outOther = join(project, "out-provenance-other");
      const again = yakcc([
        "emit",
        row.graphRoot,
        "--target",
        "ts",
        "--strict",
        "-o",
        outOther,
        "--registry",
        other,
      ]);
      if (again.code !== 0) return { ok: false, detail: tail(again.out, 2) };
      const otherText = readFileSync(join(outOther, "closure.ts"), "utf8");
      const otherLock = JSON.parse(readFileSync(join(outOther, "yakcc.lock.json"), "utf8"));
      const otherVerification = otherLock.files?.["closure.ts"]?.roots?.[0]?.verification;
      if (otherText !== text)
        return { ok: false, detail: "a registry recording other checks writes other bytes" };
      return {
        ok: typeof otherVerification === "string" && otherVerification.includes("L2 proven"),
        detail: `locked ${sha.slice(0, 12)} from both registries; lock: "${entry.roots[0].verification}", then "${otherVerification}"`,
      };
    },
  },
  {
    id: "emit-readable-cache",
    part: 2,
    issue: 2348,
    needs: ["emit-ts-provenance"],
    what: "`YAKCC_READABLE_CACHE=<dir>` keeps the readable pass's lift checks in the directory, and `yakcc emit --target ts` writes the same bytes with it, cold and warm, as without it",
    run() {
      const rows = JSON.parse(yakcc(["roots", "src-provenance", "--json"]).out);
      const row = rows.find((r) => r.name === "toMillis");
      if (!row?.graphRoot) return { ok: false, detail: "toMillis has no root" };
      const cache = join(project, "readable-cache");
      const texts = [];
      for (const [tag, env] of [
        ["plain", {}],
        ["cold", { YAKCC_READABLE_CACHE: cache }],
        ["warm", { YAKCC_READABLE_CACHE: cache }],
      ]) {
        const out = join(project, `out-readable-cache-${tag}`);
        const emitted = yakcc(["emit", row.graphRoot, "--target", "ts", "-o", out], { env });
        if (emitted.code !== 0) return { ok: false, detail: `${tag}: ${tail(emitted.out, 2)}` };
        texts.push(readFileSync(join(out, "closure.ts"), "utf8"));
      }
      if (texts[1] !== texts[0] || texts[2] !== texts[0])
        return { ok: false, detail: "the text differs with the cache" };
      const kept = existsSync(cache)
        ? readdirSync(cache, { recursive: true }).filter((f) => String(f).endsWith(".json")).length
        : 0;
      if (kept === 0) return { ok: false, detail: "nothing kept in YAKCC_READABLE_CACHE" };
      return { ok: true, detail: `${kept} checks kept; the same bytes cold and warm` };
    },
  },
  {
    id: "starter-pack-emit",
    part: 2,
    issue: 2348,
    needs: ["init"],
    reads: [
      "packages/duc/",
      "packages/compile/",
      "packages/cli/",
      "packages/registry/",
      "packages/shave/",
      "packages/ir/",
      "bench/starter-pack/",
    ],
    what: "Every atom of the pack the pinned seed holds (`bench/starter-pack/seeded.json`, which `seed-has-catalog` holds to the pin) emits from the seeded registry with `yakcc emit --target ts --strict`: no import, `tsc --strict` accepts it in a Node project (Node's own types), and a second emit gives the same bytes",
    async run() {
      let roots;
      try {
        roots = JSON.parse(
          readFileSync(join(REPO, "bench", "starter-pack", "seeded.json"), "utf8"),
        ).roots.map((r) => r.root);
      } catch {
        return { ok: false, detail: "bench/starter-pack/seeded.json is missing or not JSON" };
      }
      if (roots.length === 0) return { ok: false, detail: "no admitted roots" };
      // TypeScript's checker as the installed package has it, as in a Node project: every strict
      // option, ES2024, and Node's own types (`@types/node`, which the CLI brings).
      const require = createRequire(join(project, "package.json"));
      const { Project, ts } = require("ts-morph");
      const checker = new Project({
        skipAddingFilesFromTsConfig: true,
        compilerOptions: {
          strict: true,
          target: ts.ScriptTarget.ES2024,
          module: ts.ModuleKind.ES2022,
          lib: ["lib.es2024.d.ts"],
          types: ["node"],
          typeRoots: [join(project, "node_modules", "@types")],
          noEmit: true,
        },
      });
      const failed = [];
      // Every root's first emit, then every root's second: no root is emitted twice at once.
      const emits = {};
      for (const side of ["a", "b"])
        emits[side] = await emitEach(roots.length, (i) => [
          "emit",
          roots[i],
          "--target",
          "ts",
          "--strict",
          "-o",
          join(project, "out-starter", String(i), side),
        ]);
      for (const [i, root] of roots.entries()) {
        const texts = [];
        let why;
        for (const side of ["a", "b"]) {
          const emitted = emits[side][i];
          if (emitted.code !== 0) {
            why = tail(emitted.out, 1);
            break;
          }
          texts.push(
            readFileSync(join(project, "out-starter", String(i), side, "closure.ts"), "utf8"),
          );
        }
        if (why === undefined && texts[0] !== texts[1]) why = "two emits differ";
        if (why === undefined && /^import\s/m.test(texts[0])) why = "imports";
        if (why === undefined) {
          const file = checker.addSourceFileAtPath(
            join(project, "out-starter", String(i), "a", "closure.ts"),
          );
          const errors = file
            .getPreEmitDiagnostics()
            .filter((d) => d.getCategory() === ts.DiagnosticCategory.Error);
          checker.removeSourceFile(file);
          if (errors.length > 0) why = `tsc --strict: TS${errors[0].getCode()}`;
        }
        // The first failure decides the step; stopping there keeps a failing run short.
        if (why !== undefined) {
          failed.push(`${root}: ${why}`);
          break;
        }
      }
      return {
        ok: failed.length === 0,
        detail:
          failed.length === 0
            ? `${roots.length} of ${roots.length} emit clean`
            : `fails at root ${roots.length === 0 ? 0 : roots.findIndex((r) => failed[0].startsWith(r)) + 1} of ${roots.length}: ${failed[0]}`,
      };
    },
  },
  {
    id: "upgrade-over-existing-project",
    part: 2,
    issue: 2348,
    needs: ["install"],
    reads: [
      "packages/duc/",
      "packages/compile/",
      "packages/cli/",
      "packages/registry/",
      "packages/shave/",
      "packages/ir/",
      "packages/federation/",
      "bench/ship-gate/previous-seed.json",
    ],
    what: "A project an earlier graph format's seed made (`bench/ship-gate/previous-seed.json`: the last pin of the format before this build's) is used by this build as it stands, with nothing re-seeded: every root it holds emits with `yakcc emit --target ts --strict`, no import (DEC-DUC-FORMAT-001: a graph stored at an older format is held to what the emitter's text of it lifts to under the current rules), and its graphs, served from it and mirrored into an empty registry, pass this build's receiver with none refused on integrity (a graph stored at an earlier format is checked by that format's rules, #2896)",
    async run() {
      let previous;
      try {
        previous = JSON.parse(readFileSync(join(HERE, "previous-seed.json"), "utf8"));
      } catch {
        return { ok: false, detail: "bench/ship-gate/previous-seed.json is missing or not JSON" };
      }
      // The earlier seed, as an install of that version downloaded it, checked by its pin's hashes.
      const dir = join(scratch, "upgrade");
      mkdirSync(dir, { recursive: true });
      const seedFile = join(scratch, "previous-seed.sqlite");
      let compressed;
      try {
        const got = await fetch(previous.url);
        if (!got.ok) return { ok: false, detail: `${previous.url}: HTTP ${got.status}` };
        compressed = Buffer.from(await got.arrayBuffer());
      } catch (e) {
        return { ok: false, detail: `${previous.url}: ${e.message}` };
      }
      const sha = (b) => createHash("sha256").update(b).digest("hex");
      if (sha(compressed) !== previous.compressedSha256)
        return {
          ok: false,
          detail: `the earlier seed is ${sha(compressed).slice(0, 12)}, not its pin's`,
        };
      const raw = brotliDecompressSync(compressed);
      if (sha(raw) !== previous.sqliteSha256)
        return { ok: false, detail: "the earlier seed decompresses to other bytes than its pin's" };
      writeFileSync(seedFile, raw);
      writeFileSync(join(dir, "package.json"), "{}\n");
      symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
      const made = yakcc(["init", "--local", "--skip-hooks", "--seed-file", seedFile], {
        cwd: dir,
        timeout: 900_000,
        input: "",
      });
      if (made.code !== 0) return { ok: false, detail: `init ${failedWith(made, 3)}` };
      const listed = yakcc(["roots", "--all", "--json"], { cwd: dir, timeout: 300_000 });
      let roots;
      try {
        roots = JSON.parse(listed.stdout).map((r) => {
          const name = r.pkg.slice(0, r.pkg.lastIndexOf("@"));
          return `${name}/${r.id}`;
        });
      } catch {
        return { ok: false, detail: `yakcc roots --all --json: ${tail(listed.out, 2)}` };
      }
      if (roots.length === 0) return { ok: false, detail: "the earlier seed holds no roots" };
      const emits = await emitEach(
        roots.length,
        (i) => ["emit", roots[i], "--target", "ts", "--strict", "-o", join(dir, "out", String(i))],
        dir,
      );
      const failed = [];
      for (const [i, root] of roots.entries()) {
        const e = emits[i];
        if (e.code !== 0) failed.push(`${root}: ${tail(e.out, 1)}`);
        else if (/^import\s/m.test(readFileSync(join(dir, "out", String(i), "closure.ts"), "utf8")))
          failed.push(`${root}: imports`);
      }
      if (failed.length > 0)
        return {
          ok: false,
          detail: `${failed.length} of ${roots.length} refused; first ${failed[0]}`,
        };
      // And its graphs, as they are stored, pass this build's receiver: served from the upgraded
      // project and mirrored into an empty registry, none is refused on integrity. A graph stored
      // at an earlier format is checked by that format's rules (DEC-DUC-FORMAT-001, #2896: format
      // 9's exit rules recomputed the identity of 167 of this seed's 1,806 as another).
      const into = join(scratch, "upgrade-mirror.sqlite");
      yakcc(["registry", "init", "--path", into]);
      const mirrored = await whileServing(join(dir, ".yakcc", "registry.sqlite"), async (remote) =>
        yakcc(["federation", "mirror", "--remote", remote, "--registry", into], {
          timeout: 1_800_000,
        }),
      );
      let duc;
      try {
        duc = JSON.parse(mirrored.stdout).duc;
      } catch {
        return { ok: false, detail: `federation mirror: ${tail(mirrored.out, 2)}` };
      }
      if (mirrored.code !== 0 || duc === undefined)
        return { ok: false, detail: `federation mirror: ${tail(mirrored.out, 2)}` };
      const integrity = duc.refused.filter((r) => r.check === "integrity");
      return {
        ok: integrity.length === 0,
        detail:
          integrity.length === 0
            ? `${roots.length} of ${roots.length} roots of the format-${previous.graphFormat} seed emit clean; mirrored through this build's receiver, ${duc.stored} of ${duc.fetched} stored, none refused on integrity`
            : `${integrity.length} of ${duc.fetched} of the format-${previous.graphFormat} seed's graphs refused on integrity by this build's receiver; first ${integrity[0].reason}`,
      };
    },
  },
  {
    id: "starter-pack-readable",
    part: 2,
    issue: 2348,
    needs: ["init"],
    reads: [
      "packages/duc/",
      "packages/compile/",
      "packages/cli/",
      "packages/registry/",
      "packages/shave/",
      "packages/ir/",
      "bench/starter-pack/",
    ],
    what: "Every atom of the pack the pinned seed holds (`seeded.json`), emitted as a user gets it (`yakcc emit <root> --target ts --strict`), meets the readability bars (the steward, #2348 12-22 16:36; `bench/starter-pack/readable.mjs`): its exported function is the declared signature with no `any` or `unknown`, no `$`-prefixed parameter and at most 10% `$`-prefixed locals, no empty block, `(0 as any, …)`, parenthesised literal, `new RegExp` of literals or `else { if }`, no module-replay wrapper or issue number, no `require(` in a pure root's file, and a median of at most 1.5 emitted lines per source line",
    async run() {
      let admitted;
      let sourceLines;
      try {
        admitted = JSON.parse(
          readFileSync(join(REPO, "bench", "starter-pack", "seeded.json"), "utf8"),
        ).roots;
        sourceLines = new Map(
          JSON.parse(
            readFileSync(join(REPO, "bench", "starter-pack", "readable.json"), "utf8"),
          ).rows.map((r) => [r.root, r.sourceLines]),
        );
      } catch {
        return {
          ok: false,
          detail: "bench/starter-pack/seeded.json or readable.json is missing",
        };
      }
      const { measure, summarize } = await import(
        pathToFileURL(join(REPO, "bench", "starter-pack", "readable.mjs")).href
      );
      const require = createRequire(join(project, "package.json"));
      const { ts } = require("ts-morph");
      const rows = [];
      const emits = await emitEach(admitted.length, (i) => [
        "emit",
        admitted[i].root,
        "--target",
        "ts",
        "--strict",
        "-o",
        join(project, "out-readable", String(i)),
      ]);
      for (const [i, a] of admitted.entries()) {
        const name = a.root.slice(a.root.lastIndexOf("#") + 1);
        const out = join(project, "out-readable", String(i));
        const emitted = emits[i];
        if (emitted.code !== 0) return { ok: false, detail: `${a.root}: ${tail(emitted.out, 1)}` };
        const text = readFileSync(join(out, "closure.ts"), "utf8");
        rows.push({
          root: a.root,
          ...measure(ts, text, name, a.surface?.signature),
          sourceLines: sourceLines.get(a.root) ?? null,
        });
      }
      const t = summarize(rows);
      const missed = Object.entries(t.bars)
        .filter(([, held]) => !held)
        .map(([bar]) => bar);
      return {
        ok: missed.length === 0,
        detail: `${t.roots} roots; declared surface ${t.surfaceDeclared}, $ params ${t.dollarParams}, files over 10% $ locals ${t.filesOverDollarLocalShare}, empty blocks ${t.emptyBlocks}, (0 as any) ${t.zeroAsAny}, (literal) ${t.parenLiterals}, new RegExp ${t.regexpCalls}, else { if } ${t.elseIf}, invisible characters ${t.invisibleChars}, unread bindings ${t.unreadBindings}, global names ${t.globalNames}, let once ${t.onceLets}, (call) ${t.parenOperands}, quoted keys ${t.quotedKeys}, !! ${t.doubleNegations}, wrappers ${t.wrappers}, issue numbers ${t.issueNumbers}, size median ${t.sizeMedian}${missed.length > 0 ? `; bars missed: ${missed.join(", ")}` : ""}`,
      };
    },
  },
  {
    id: "emit-ts-one-scope",
    part: 2,
    issue: 2124,
    needs: ["init"],
    what: "`yakcc emit --target ts` of a root in a package of CommonJS modules writes each module as a block of one scope and its try statement as a `try`: no loader, no `require`, no runtime primitive, and it runs in the package's order",
    async run() {
      const dir = join(project, "src-one-scope");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "main.js"), SOURCE_ONE_SCOPE_MAIN);
      writeFileSync(join(dir, "helper.js"), SOURCE_ONE_SCOPE_HELPER);
      writeFileSync(join(dir, "log.js"), SOURCE_ONE_SCOPE_LOG);
      const shaved = yakcc(["shave", "src-one-scope", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-one-scope", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "parsed")?.graphRoot;
      if (!root) return { ok: false, detail: "parsed has no root" };
      const out = join(project, "out-one-scope");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      const kept = /function module_|__yk_require|__yakccTry/.exec(text);
      if (kept) return { ok: false, detail: `still written: ${kept[0]}` };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.parsed("21"), m.parsed("{"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "42:main,helper,end bad:main,helper,end",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-exports-by-key",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a root that reads one export of a module (`(0, m.quiet)(x)`, modules stored as their statements) leaves out the module's other exports and the module only they require, and runs",
    async run() {
      const dir = join(project, "src-keys");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "check.js"), SOURCE_KEYS_CHECK);
      writeFileSync(join(dir, "str.js"), SOURCE_KEYS_STR);
      writeFileSync(join(dir, "use.js"), SOURCE_KEYS_USE);
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-keys", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-keys", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "shout")?.graphRoot;
      if (!root) return { ok: false, detail: "shout has no root" };
      const out = join(project, "out-keys");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      const kept = /toUpperCase|typeof|function loud/.exec(text);
      if (kept) return { ok: false, detail: `still written: ${kept[0]}` };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.shout("a"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "a.!",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-class-members",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit --slice-members` leaves out a class's method no reached code reads (DEC-EMIT-MEMBER-SLICE-001), keeps every member without the flag (the default), and runs",
    async run() {
      const dir = join(project, "src-members");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "counter.ts"), SOURCE_MEMBERS);
      const shaved = yakcc(["shave", "src-members", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-members", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "bump")?.graphRoot;
      if (!root) return { ok: false, detail: "bump has no root" };
      const out = join(project, "out-members");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out, "--slice-members"]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      if (!/left out 1 member\(s\) of Counter: double/.test(emitted.out))
        return { ok: false, detail: `no slice reported: ${tail(emitted.out, 2)}` };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      if (/double/.test(text)) return { ok: false, detail: "double is still written" };
      const whole = join(project, "out-members-whole");
      const kept = yakcc(["emit", root, "--target", "ts", "-o", whole]);
      if (kept.code !== 0 || !/double/.test(readFileSync(join(whole, "closure.ts"), "utf8")))
        return { ok: false, detail: "without --slice-members, double was not kept" };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.bump(4));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "5",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-entry-import",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function that imports one name through a package's ES entry (`export * from` lines; modules stored as their statements) leaves out the entry's other exports, keeps a re-exported module's effect, and runs",
    async run() {
      const dir = join(project, "src-entry");
      mkdirSync(dir, { recursive: true });
      for (const [f, text] of Object.entries(SOURCE_ENTRY)) writeFileSync(join(dir, f), text);
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-entry", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-entry", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "twice")?.graphRoot;
      if (!root) return { ok: false, detail: "twice has no root" };
      const out = join(project, "out-entry");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      const kept = /x - 1|"unused"/.exec(text);
      if (kept) return { ok: false, detail: `still written: ${kept[0]}` };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.twice(4), globalThis.__entryRan);`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "9 1",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-babel-entry",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function that calls one function off a Babel-compiled package's default import (the interop helper, one object of every function, the `exports.default` trailer; modules stored as their statements) leaves out a module whose load-time work the shave shows has no effect, keeps one whose load-time loop it does not, and runs",
    async run() {
      const dir = join(project, "src-bbl");
      for (const [f, text] of Object.entries(SOURCE_BABEL_ENTRY)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-bbl", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-bbl", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "task")?.graphRoot;
      if (!root) return { ok: false, detail: "task has no root" };
      const out = join(project, "out-bbl");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      if (/bTable|bSet/.test(text)) return { ok: false, detail: "isB's module is still written" };
      // A loop filling a table at load is a form the held-out census removed (#2128): it runs.
      if (!/cTable/.test(text)) return { ok: false, detail: "isC's load-time loop was dropped" };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.task("a"), m.task("b"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "true false",
        detail: `isB left out, isC's load-time loop kept; ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-babel-default",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a Babel-compiled package's anonymous default export (`exports.default = function (…) { … }`, which reads the module's interop-required names) names its root after its file, emits it, and runs as the package does",
    async run() {
      const dir = join(project, "src-bdef");
      for (const [f, text] of Object.entries(SOURCE_BABEL_DEFAULT)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      const shaved = yakcc(["shave", "src-bdef", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "bdef@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "lib/index.js#lib")?.graphRoot;
      if (!root) return { ok: false, detail: "no root lib/index.js#lib" };
      const out = join(project, "out-bdef");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(JSON.stringify(m.lib({ n: 21 })));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === '{"name":"bdef","twice":42}',
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-refuses-dirname",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function whose CommonJS module reads `__dirname` at load (it lists a directory beside its file; modules stored as their statements) refuses, naming `__dirname`, instead of writing a module that throws where it loads",
    async run() {
      const dir = join(project, "src-dirname");
      for (const [f, text] of Object.entries(SOURCE_DIRNAME)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-dirname", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-dirname", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "partNames")?.graphRoot;
      if (!root) return { ok: false, detail: "partNames has no root" };
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", join(project, "out-dirname")]);
      return {
        ok: emitted.code !== 0 && /reads __dirname, its source file's directory/.test(emitted.out),
        detail: `exit ${emitted.code}: ${tail(emitted.out, 1)}`,
      };
    },
  },
  {
    id: "emit-babel-preset",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a Babel-compiled package whose default export is an object literal of data (a preset's `{ plugins: [...] }`, reading an interop-required module) names it after its file, emits it, and gives the same value",
    async run() {
      const dir = join(project, "src-bpre");
      const files = {
        ...SOURCE_BABEL_DEFAULT,
        "package.json": JSON.stringify({ name: "bpre", version: "1.0.0", main: "lib/preset.js" }),
        "lib/preset.js": [
          '"use strict";',
          "exports.__esModule = true;",
          'var _step = require("./step");',
          "var _step2 = _interopRequireDefault(_step);",
          "function _interopRequireDefault(obj) { return obj && obj.__esModule ? obj : { default: obj }; }",
          "exports.default = { plugins: [_step2.default], env: { test: { plugins: [] } } };",
          'module.exports = exports["default"];',
          "",
        ].join("\n"),
      };
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      const shaved = yakcc(["shave", "src-bpre", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "bpre@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "lib/preset.js#preset")?.graphRoot;
      if (!root) return { ok: false, detail: "no root lib/preset.js#preset" };
      const out = join(project, "out-bpre");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.preset.plugins[0](21), JSON.stringify(m.preset.env));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === '42 {"test":{"plugins":[]}}',
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-names-missing-package",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function that requires a package not installed (a peer dependency, eslint-plugin-flowtype's `eslint`) refuses, and names the package to install and shave",
    async run() {
      const dir = join(project, "src-peer");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name: "peerapp",
          version: "1.0.0",
          main: "index.js",
          peerDependencies: { "@peer/host": "1" },
        }),
      );
      writeFileSync(
        join(dir, "index.js"),
        'exports.version = function version() { return require("@peer/host/package.json").version; };\n',
      );
      const shaved = yakcc(["shave", "src-peer", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "peerapp@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "index.js#version")?.graphRoot;
      if (!root) return { ok: false, detail: "no root index.js#version" };
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", join(project, "out-peer")]);
      const line = emitted.out.split("\n").find((l) => l.includes("install: "));
      return {
        ok:
          emitted.code === 2 &&
          line !== undefined &&
          line.includes("install: @peer/host:") &&
          line.includes("yakcc shave node_modules/@peer/host"),
        detail: `exit ${emitted.code}: ${line?.trim() ?? tail(emitted.out, 1)}`,
      };
    },
  },
  {
    id: "shave-module-opaque-loop",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc shave` stores a module whose function has a loop the lifter only summarizes (rimraf's `do { try … finally … } while (true)`), so a package requiring it finds its module: no module is dropped in silence",
    async run() {
      const dir = join(project, "src-oploop");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "oploop", version: "2.7.1", main: "retry.js" }),
      );
      writeFileSync(
        join(dir, "retry.js"),
        "module.exports = retry;\nfunction retry(f) { var r; do { var threw = true; try { r = f(); threw = false; } finally { if (threw) continue; } } while (true); return r; }\n",
      );
      writeFileSync(
        join(dir, "other.js"),
        "exports.twice = function twice(n) { return n * 2; };\n",
      );
      const shaved = yakcc(["shave", "src-oploop", "--offline"], { timeout: 900_000 });
      const line = shaved.out.split("\n").find((l) => l.includes("modules stored whole"));
      return {
        ok: shaved.code === 0 && line !== undefined && /2 of 2 modules stored whole/.test(line),
        detail: line?.trim() ?? tail(shaved.out, 3),
      };
    },
  },
  {
    id: "emit-loop-body-var",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function whose loop body declares a `var` its condition and its return read (the `private` package's `do var uniqueKey = …; while (hasOwn.call(uniqueKeys, uniqueKey))`): called three times, it returns what the package's does, where the second call never ended",
    async run() {
      const dir = join(project, "src-lvar");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "lvar", version: "1.0.0", main: "keys.js" }),
      );
      writeFileSync(
        join(dir, "keys.js"),
        [
          "var hasOwn = Object.prototype.hasOwnProperty;",
          "var uniqueKeys = Object.create(null);",
          "var n = 0;",
          "function makeUniqueKey() {",
          "  do var uniqueKey = 'k' + (n++ % 3);",
          "  while (hasOwn.call(uniqueKeys, uniqueKey));",
          "  return uniqueKeys[uniqueKey] = uniqueKey;",
          "}",
          "exports.makeUniqueKey = makeUniqueKey;",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-lvar", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "lvar@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "keys.js#makeUniqueKey")?.graphRoot;
      if (!root) return { ok: false, detail: "no root keys.js#makeUniqueKey" };
      const out = join(project, "out-lvar");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log([m.makeUniqueKey(), m.makeUniqueKey(), m.makeUniqueKey()].join(","));`,
        ],
        { timeout: 60_000 },
      );
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "k0,k1,k2",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-try-continue-switch",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function whose `catch` continues its loop from inside a `switch` case (minimatch's `case ']': try { RegExp(…) } catch (er) { …; continue }`): the emit is not refused for an opaque try, and the function returns what the package's does",
    async run() {
      const dir = join(project, "src-tcs");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "tcs", version: "1.0.0", main: "classes.js" }),
      );
      writeFileSync(
        join(dir, "classes.js"),
        [
          "exports.classes = function classes(s) {",
          "  var re = '';",
          "  for (var i = 0; i < s.length; i++) {",
          "    var c = s[i];",
          "    switch (c) {",
          "      case ']':",
          "        try { RegExp('[' + s.slice(0, i) + ']'); } catch (er) { re += '!'; continue; }",
          "        re += c;",
          "        break;",
          "      default:",
          "        re += c;",
          "    }",
          "  }",
          "  return re;",
          "};",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-tcs", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "tcs@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "classes.js#classes")?.graphRoot;
      if (!root) return { ok: false, detail: "no root classes.js#classes" };
      const out = join(project, "out-tcs");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(JSON.stringify([m.classes("z-a]x"), m.classes("ab]")]));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === '["z-a!x","ab]"]',
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-for-in-try-rebind",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function whose callback's `for (var p in …)` key a `try` reassigns (glob's `_finish`: `try { p = self._makeAbs(p); … } catch (er) { … }`): the emit is not refused for an opaque closure, and the function returns what the package's does",
    async run() {
      const dir = join(project, "src-fht");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "fht", version: "1.0.0", main: "finish.js" }),
      );
      writeFileSync(
        join(dir, "finish.js"),
        [
          "var paths = { abs: function (p) { return '/' + p; } };",
          "exports.finish = function finish(matches) {",
          "  var out = [];",
          "  matches.forEach(function (matchset, index) {",
          "    var set = out[index] = {};",
          "    for (var p in matchset) {",
          "      try { p = paths.abs(p); if (p === '/bad') throw { syscall: 'stat' }; set[p] = true; }",
          "      catch (er) { if (er.syscall === 'stat') set[p + '!'] = true; else throw er; }",
          "    }",
          "  });",
          "  return JSON.stringify(out);",
          "};",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-fht", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "fht@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "finish.js#finish")?.graphRoot;
      if (!root) return { ok: false, detail: "no root finish.js#finish" };
      const out = join(project, "out-fht");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.finish([{ a: 1, bad: 1 }, { c: 1 }]));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === '[{"/a":true,"/bad!":true},{"/c":true}]',
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-shadowed-global",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function that reads module bindings named like platform globals (`var self = …`, `var global = …`): the emitted root reads the module's bindings, not the globals, and returns what the package's does",
    async run() {
      const dir = join(project, "src-amb");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "amb", version: "1.0.0", main: "lib.js" }),
      );
      writeFileSync(
        join(dir, "lib.js"),
        [
          "var self = { prefix: 'mod:' };",
          "var global = { count: 2 };",
          "exports.tag = function tag(x) { return self.prefix + x + '#' + global.count; };",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-amb", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "amb@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "lib.js#tag")?.graphRoot;
      if (!root) return { ok: false, detail: "no root lib.js#tag" };
      const out = join(project, "out-amb");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.tag("x"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "mod:x#2",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-iife-module",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` (modules as statements) of a file that is one immediately called function (lodash's `(function () { … }.call(this))`): its definitions are roots, and the emitted root keeps only the statements it reads and returns what the package's does",
    async run() {
      const dir = join(project, "src-iife");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "iifepkg", version: "1.0.0", main: "lib.js" }),
      );
      writeFileSync(
        join(dir, "lib.js"),
        [
          ";(function () {",
          "  var FACTOR = 3;",
          "  var calls = 0;",
          "  function scale(x) { calls++; return x * FACTOR; }",
          "  function scaleAll(xs) { return xs.map(scale).join(','); }",
          "  function count() { return calls; }",
          "  module.exports = { scaleAll: scaleAll, count: count };",
          "}.call(this));",
          "",
        ].join("\n"),
      );
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-iife", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "iifepkg@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "lib.js#scaleAll")?.graphRoot;
      if (!root) return { ok: false, detail: "no root lib.js#scaleAll" };
      const out = join(project, "out-iife");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      if (text.includes("function count"))
        return { ok: false, detail: "kept count, which scaleAll never reads" };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.scaleAll([1, 2, 5]));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "3,6,15",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-revealing-module",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` of the revealing-module pattern (fnv-plus's `var X = (function () { …; return { … }; })();` exported as `module.exports = X`): the function's definitions are roots, exported by the object it returns, and the emitted root returns what the package's does",
    async run() {
      const dir = join(project, "src-reveal");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "revealpkg", version: "1.0.0", main: "index.js" }),
      );
      writeFileSync(
        join(dir, "index.js"),
        [
          "var hashes = (function(){",
          "  var table = [];",
          "  for (var i = 0; i < 16; i++) table[i] = (i * 7) % 16;",
          "  var verbose = false;",
          "  function setVerbose(v) { verbose = v; }",
          "  function mix(str) {",
          "    var h = 0;",
          "    for (var j = 0; j < str.length; j++) h = (h * 31 + table[str.charCodeAt(j) % 16]) % 65536;",
          "    return h;",
          "  }",
          "  return {",
          "    fastMix: mix,",
          "    useVerbose: setVerbose",
          "  };",
          "})();",
          "",
          'if (typeof module != "undefined" && typeof module.exports != "undefined") module.exports = hashes;',
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-reveal", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "revealpkg@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const row = rows.find((r) => r.id === "index.js#mix");
      if (!row?.graphRoot) return { ok: false, detail: "no root index.js#mix" };
      if (!row.exported) return { ok: false, detail: "index.js#mix is not exported" };
      const out = join(project, "out-reveal");
      const emitted = yakcc(["emit", row.graphRoot, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.mix("abc"), m.mix(""));`,
      ]);
      const want = (() => {
        const table = [];
        for (let i = 0; i < 16; i++) table[i] = (i * 7) % 16;
        const mix = (str) => {
          let h = 0;
          for (let j = 0; j < str.length; j++) h = (h * 31 + table[str.charCodeAt(j) % 16]) % 65536;
          return h;
        };
        return `${mix("abc")} ${mix("")}`;
      })();
      return {
        ok: ran.code === 0 && ran.stdout.trim() === want,
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)} (want ${want})`,
      };
    },
  },
  {
    id: "roots-commonjs-guard",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` of a module that exports under a test every CommonJS module passes (ipaddr.js's `if (typeof module !== 'undefined' && module.exports) { module.exports = ipaddr; } else { … }`): the functions on the exported object are exported roots",
    async run() {
      const dir = join(project, "src-cjsguard");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "cjsguard", version: "1.0.0", main: "lib.js" }),
      );
      writeFileSync(
        join(dir, "lib.js"),
        [
          "const ipaddr = {};",
          "ipaddr.isDotted = function (s) { return s.split('.').length === 4; };",
          "if (typeof module !== 'undefined' && module.exports) {",
          "  module.exports = ipaddr;",
          "} else {",
          "  this.ipaddr = ipaddr;",
          "}",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-cjsguard", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "cjsguard@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const row = rows.find((r) => r.id === "lib.js#isDotted");
      return {
        ok: row?.exported === true && Boolean(row.graphRoot),
        detail: row === undefined ? "no root lib.js#isDotted" : `exported: ${row.exported}`,
      };
    },
  },
  {
    id: "roots-exported-as",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` of a module that exports a definition under another name (querystringify's `exports.parse = querystring`, utf8's `root.encode = utf8encode` with `root` its exports): the root is exported and records the name it is exported as",
    async run() {
      const dir = join(project, "src-exportedas");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "exportedas", version: "1.0.0", main: "lib.js" }),
      );
      writeFileSync(
        join(dir, "lib.js"),
        [
          "var root = typeof exports === 'undefined' ? {} : exports;",
          "function querystring(q) { return q.split('&').length; }",
          "root.parse = querystring;",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-exportedas", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const listed = yakcc(["roots", "exportedas@1.0.0", "--full"]);
      const line = listed.out.split("\n").find((l) => l.includes("querystring"));
      return {
        ok: listed.code === 0 && line?.includes("[entry] (exported as parse)") === true,
        detail: line?.trim() ?? tail(listed.out, 2),
      };
    },
  },
  {
    id: "roots-member-export",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` of a module whose exported object has a function of the module set on it (papaparse's `Papa.parse = CsvToJson`): the function is an exported root, exported as the property",
    async run() {
      const dir = join(project, "src-memberexport");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "memberexport", version: "1.0.0", main: "lib.js" }),
      );
      writeFileSync(
        join(dir, "lib.js"),
        [
          "var Papa = {};",
          "Papa.parse = CsvToJson;",
          "function CsvToJson(input) { return input.split(',').length; }",
          "module.exports = Papa;",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-memberexport", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const listed = yakcc(["roots", "memberexport@1.0.0", "--full"]);
      const line = listed.out.split("\n").find((l) => l.includes("CsvToJson"));
      return {
        ok: listed.code === 0 && line?.includes("[entry] (exported as parse)") === true,
        detail: line?.trim() ?? tail(listed.out, 2),
      };
    },
  },
  {
    id: "emit-literal-member",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` of a module that exports an object literal of functions (`module.exports = { add: function add(a, b) {…}, mul(a, b) {…} }`): each function member is an exported root, and the emitted root returns what the package's does",
    async run() {
      const dir = join(project, "src-literal");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "literalpkg", version: "1.0.0", main: "index.js" }),
      );
      writeFileSync(
        join(dir, "index.js"),
        [
          '"use strict";',
          "module.exports = {",
          "  add: function add(a, b) { return a + b; },",
          "  mul(a, b) { return a * b; },",
          "};",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-literal", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "literalpkg@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const row = rows.find((r) => r.id === "index.js#mul");
      if (!row?.graphRoot) return { ok: false, detail: "no root index.js#mul" };
      const out = join(project, "out-literal");
      const emitted = yakcc(["emit", row.graphRoot, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.mul(6, 7));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "42",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "roots-declared-types",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` of a JavaScript package with its own `.d.ts`: an exported root's contract states the declared types, an interface the package declares written as its structure, which the emitted file's contract line writes, and the emitted root returns what the package's does",
    async run() {
      const dir = join(project, "src-declared");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name: "declaredpkg",
          version: "1.0.0",
          main: "index.js",
          types: "index.d.ts",
        }),
      );
      writeFileSync(
        join(dir, "index.js"),
        '"use strict";\nexports.pad = function pad(s, n) {\n  while (s.length < n) s = "0" + s;\n  return s;\n};\nexports.width = function width(span) {\n  return span.to - span.from;\n};\n',
      );
      writeFileSync(
        join(dir, "index.d.ts"),
        "export declare function pad(s: string, n: number): string;\ninterface Span { from: number; to: number }\nexport declare function width(span: Span): number;\n",
      );
      const shaved = yakcc(["shave", "src-declared", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "declaredpkg@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const row = rows.find((r) => r.id === "index.js#pad");
      if (!row?.graphRoot) return { ok: false, detail: "no root index.js#pad" };
      const out = join(project, "out-declared");
      const emitted = yakcc(["emit", row.graphRoot, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      const typed = /pad\(s: string, n: number\): string/.test(text);
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.pad("7", 3));`,
      ]);
      // The interface `Span` is in the package's declarations only: the contract writes its
      // structure, so the emitted file needs nothing beside it.
      const width = rows.find((r) => r.id === "index.js#width");
      if (!width?.graphRoot) return { ok: false, detail: "no root index.js#width" };
      const outW = join(project, "out-declared-width");
      const emittedW = yakcc(["emit", width.graphRoot, "--target", "ts", "-o", outW]);
      if (emittedW.code !== 0) return { ok: false, detail: tail(emittedW.out, 2) };
      const textW = readFileSync(join(outW, "closure.ts"), "utf8");
      const structural = /width\(span: \{ from: number; to: number; \}\): number/.test(textW);
      const ranW = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(outW, "closure.ts")}`)}); console.log(m.width({ from: 2, to: 9 }));`,
      ]);
      return {
        ok:
          typed &&
          ran.code === 0 &&
          ran.stdout.trim() === "007" &&
          structural &&
          ranW.code === 0 &&
          ranW.stdout.trim() === "7",
        detail: `contract line typed: ${typed}; ran: ${ran.stdout.trim() || tail(ran.out, 2)}; interface as its structure: ${structural}; ran: ${ranW.stdout.trim() || tail(ranW.out, 2)}`,
      };
    },
  },
  {
    id: "roots-function-members",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` of a Rollup-built CommonJS package that sets members on its exported function (`crc32.signed = function …`, exported through `getDefaultExportFromCjs`): the function and its members are exported roots, and the function emitted by its catalog id has the members the package gives it",
    async run() {
      const dir = join(project, "src-members-fn");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "crcpkg", version: "1.0.0", main: "index.cjs" }),
      );
      writeFileSync(
        join(dir, "index.cjs"),
        [
          "'use strict';",
          "function getDefaultExportFromCjs (x) {",
          "  return x && x.__esModule && Object.prototype.hasOwnProperty.call(x, 'default') ? x['default'] : x;",
          "}",
          "function _crc(n) { return n * 2; }",
          "function crc() { return _crc.apply(null, arguments) + 1; }",
          "crc.signed = function () { return _crc.apply(null, arguments); };",
          "var lib = crc;",
          "const index = /*@__PURE__*/getDefaultExportFromCjs(lib);",
          "module.exports = index;",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-members-fn", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "crcpkg@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const exported = ["crc", "signed"].filter(
        (n) => rows.find((r) => r.id === `index.cjs#${n}`)?.exported === true,
      );
      const out = join(project, "out-members-fn");
      const emitted = yakcc(["emit", "crcpkg@1.0.0/index.cjs#crc", "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.crc(5), m.crc.signed(5));`,
      ]);
      return {
        ok: exported.length === 2 && ran.code === 0 && ran.stdout.trim() === "11 10",
        detail: `exported roots: ${exported.join(", ") || "none"}; ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "roots-source-names",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` of a JavaScript package: an exported root's contract, the one its catalog entry names, carries the source's names for its values (its parameter, its loop variable, its declared locals), keyed by the emitter's names, so every registry holding the contract can write them (DEC-CONTRACT-SOURCE-NAMES-001)",
    async run() {
      const dir = join(project, "src-names");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "namespkg", version: "1.0.0", main: "index.js" }),
      );
      writeFileSync(
        join(dir, "index.js"),
        '"use strict";\nexports.subtotal = function subtotal(items) {\n  let sum = 0;\n  for (const item of items) sum = sum + item.price;\n  const tax = sum / 10;\n  return sum + tax + tax;\n};\n',
      );
      const shaved = yakcc(["shave", "src-names", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const require = createRequire(join(project, "package.json"));
      const Database = require("better-sqlite3");
      const db = new Database(join(project, ".yakcc", "registry.sqlite"), { readonly: true });
      let names;
      try {
        const row = db
          .prepare("select record from root_names where pkg = ? and id = ?")
          .get("namespkg@1.0.0", "index.js#subtotal");
        const contract = row ? JSON.parse(row.record).contract : undefined;
        const spec = contract
          ? db
              .prepare("select spec_canonical_bytes b from duc_contracts where spec_hash = ?")
              .get(contract)
          : undefined;
        names = spec ? JSON.parse(Buffer.from(spec.b).toString("utf8")).names : undefined;
      } finally {
        db.close();
      }
      if (names === undefined) return { ok: false, detail: "no names on the root's contract" };
      const given = Object.values(names);
      const keyed = Object.keys(names).every((k) => /^\$(?:n\d+_)*v\d+$/.test(k));
      const want = ["items", "sum", "item", "tax"];
      return {
        ok: keyed && want.every((n) => given.includes(n)),
        detail: `names: ${JSON.stringify(names)}`,
      };
    },
  },
  {
    id: "roots-comma-exports",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` of a minified CommonJS build that exports in one comma sequence (`exports.a = f, exports.b = function (…) {…}`): each export is an exported root",
    async run() {
      const dir = join(project, "src-comma");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "commapkg", version: "1.0.0", main: "index.cjs" }),
      );
      writeFileSync(
        join(dir, "index.cjs"),
        '"use strict";function g(e){return e*2}exports.double=g,exports.triple=function(e){return e*3};\n',
      );
      const shaved = yakcc(["shave", "src-comma", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "commapkg@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const triple = rows.find((r) => r.id === "index.cjs#triple");
      const double = rows.find((r) => r.id === "index.cjs#g");
      return {
        ok: Boolean(triple?.graphRoot) && triple.exported === true && double?.exported === true,
        detail: `triple: ${triple ? `exported ${triple.exported}` : "none"}; g: ${double ? `exported ${double.exported}` : "none"}`,
      };
    },
  },
  {
    id: "emit-iife-params",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` of a file that is one immediately called function whose parameter receives an argument (ipaddr.js's `(function (root) { … }(this))`): its definitions are roots, the parameter is bound to the argument, and the emitted root returns what the package's does",
    async run() {
      const dir = join(project, "src-iifep");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "iifep", version: "1.0.0", main: "lib.js" }),
      );
      writeFileSync(
        join(dir, "lib.js"),
        [
          "(function (root) {",
          "  'use strict';",
          "  function scale(x) { return x * root.factor; }",
          "  module.exports = { scale: scale };",
          "}({ factor: 3 }));",
          "",
        ].join("\n"),
      );
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-iifep", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "iifep@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "lib.js#scale")?.graphRoot;
      if (!root) return { ok: false, detail: "no root lib.js#scale" };
      const out = join(project, "out-iifep");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.scale(2));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "6",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-umd-rollup",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` of rollup's UMD build (`factory(exports)` under CommonJS, a browser global otherwise; compare-versions', hash-wasm's) and babel's (`factory(exports, module)`, toposort-class's): the factory's functions are exported roots, and each emitted root returns what the package's does",
    async run() {
      const dir = join(project, "src-umdr");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "umdr", version: "1.0.0", main: "index.js" }),
      );
      writeFileSync(
        join(dir, "index.js"),
        [
          "(function (global, factory) {",
          "    typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) :",
          "    typeof define === 'function' && define.amd ? define(['exports'], factory) :",
          "    (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory(global.lib = {}));",
          "})(this, (function (exports) { 'use strict';",
          "    const twice = (x) => x * 2;",
          "    function quad(x) { return twice(twice(x)); }",
          "    exports.twice = twice;",
          "    exports.quad = quad;",
          "}));",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "babel.js"),
        [
          "(function (global, factory) {",
          "  if (typeof define === 'function' && define.amd) { define('Lib', ['exports', 'module'], factory); }",
          "  else if (typeof exports !== 'undefined' && typeof module !== 'undefined') { factory(exports, module); }",
          "  else { var mod = { exports: {} }; factory(mod.exports, mod); global.Lib = mod.exports; }",
          "})(this, function (exports, module) {",
          "  'use strict';",
          "  function half(x) { return x / 2; }",
          "  function eighth(x) { return half(half(half(x))); }",
          "  module.exports = { half: half, eighth: eighth };",
          "});",
          "",
        ].join("\n"),
      );
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-umdr", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "umdr@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const details = [];
      for (const [id, name, arg, want] of [
        ["index.js#quad", "quad", 3, "12"],
        ["babel.js#eighth", "eighth", 16, "2"],
      ]) {
        const root = rows.find((r) => r.id === id)?.graphRoot;
        if (!root) return { ok: false, detail: `no root ${id}` };
        const out = join(project, `out-umdr-${name}`);
        const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
        if (emitted.code !== 0) return { ok: false, detail: `${id}: ${tail(emitted.out, 2)}` };
        const ran = run(process.execPath, [
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.${name}(${arg}));`,
        ]);
        if (ran.code !== 0 || ran.stdout.trim() !== want)
          return { ok: false, detail: `${id} ran: ${ran.stdout.trim() || tail(ran.out, 2)}` };
        details.push(`${name}(${arg}) = ${want}`);
      }
      return { ok: true, detail: details.join(", ") };
    },
  },
  {
    id: "emit-regex-per-evaluation",
    part: 2,
    issue: 2367,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` of a function that makes a global regex once and runs `exec` in a loop (querystringify's `querystring`): the regex is made where the source makes it, its `lastIndex` carried, and the emitted function returns what the package's does, where before it looped forever",
    async run() {
      const dir = join(project, "src-regex");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "regexpkg", version: "1.0.0", main: "index.js" }),
      );
      writeFileSync(
        join(dir, "index.js"),
        [
          "function pairs(query) {",
          "  var parser = /([^=?#&]+)=?([^&]*)/g, result = {}, part;",
          "  while (part = parser.exec(query)) result[part[1]] = part[2];",
          "  return result;",
          "}",
          "exports.pairs = pairs;",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-regex", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "regexpkg@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "index.js#pairs")?.graphRoot;
      if (!root) return { ok: false, detail: "no root index.js#pairs" };
      const out = join(project, "out-regex");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(JSON.stringify(m.pairs("a=1&b=2")));`,
        ],
        { timeout: 20_000 },
      );
      return {
        ok: ran.code === 0 && ran.stdout.trim() === '{"a":"1","b":"2"}',
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-empty-if-body",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` of a JavaScript function with an empty `if` body (`if (c);`, csv-parse's, acorn's, rollup's built files): valid JavaScript that TypeScript's own rule refuses is stored, and the emitted root keeps the condition's effects and returns what the package's does",
    async run() {
      const dir = join(project, "src-emptyif");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "emptyif", version: "1.0.0", main: "index.js" }),
      );
      writeFileSync(
        join(dir, "index.js"),
        [
          "function skip(xs) {",
          "  var i = 0, seen = 0;",
          "  while (i < xs.length && xs[i++] === ' ') if (++seen > 100);",
          "  if (i > 0); else return -1;",
          "  return seen;",
          "}",
          "exports.skip = skip;",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-emptyif", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "emptyif@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "index.js#skip")?.graphRoot;
      if (!root) return { ok: false, detail: "no root index.js#skip" };
      const out = join(project, "out-emptyif");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.skip("  ab"), m.skip(""));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "2 -1",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-default-expression",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` (modules as statements) of an ES module whose default export is an expression (uuid's `export default /^…$/i`), read by another module's function: the module splits, its default a statement, and the emitted function returns what the package's does",
    async run() {
      const dir = join(project, "src-defexpr");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "defexpr", version: "1.0.0", type: "module", main: "use.js" }),
      );
      writeFileSync(
        join(dir, "re.js"),
        ['const D = "[0-9]";', 'export default new RegExp("^" + D + "+$");', ""].join("\n"),
      );
      writeFileSync(
        join(dir, "use.js"),
        [
          'import re from "./re.js";',
          "export function digits(s) { return re.test(s); }",
          "export function size(s) { return s.length; }",
          "",
        ].join("\n"),
      );
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-defexpr", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "defexpr@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "use.js#digits")?.graphRoot;
      if (!root) return { ok: false, detail: "no root use.js#digits" };
      const out = join(project, "out-defexpr");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.digits("123"), m.digits("1a"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "true false",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-ts-helper",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: "`yakcc shave` and `yakcc emit` of TypeScript's CommonJS output with an inline helper (`var __clamp = (this && this.__clamp) || function …`, as tsc writes `__importDefault`, `__awaiter`): the helper is a root by its name, and it and the function calling it, emitted, return what the package's do",
    async run() {
      const dir = join(project, "src-tshelper");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "tshelper", version: "1.0.0", main: "index.js" }),
      );
      writeFileSync(
        join(dir, "index.js"),
        [
          '"use strict";',
          "var __clamp = (this && this.__clamp) || function (x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; };",
          'Object.defineProperty(exports, "__esModule", { value: true });',
          "exports.clampAll = void 0;",
          "function clampAll(xs) { return xs.map(function (x) { return __clamp(x, 0, 10); }).join(','); }",
          "exports.clampAll = clampAll;",
          "",
        ].join("\n"),
      );
      // A registry of its own: `__clamp` stored in the project's would answer funnel-events' search
      // for a clamp in place of the project's own function, in a run where this step comes first.
      const registry = join(scratch, "tshelper.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaved = yakcc(["shave", "src-tshelper", "--offline", "--registry", registry], {
        timeout: 900_000,
      });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(
          yakcc(["roots", "tshelper@1.0.0", "--all", "--json", "--registry", registry]).out,
        );
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const details = [];
      for (const [id, name, call, want] of [
        ["index.js#__clamp", "__clamp", "__clamp(12, 0, 10)", "10"],
        ["index.js#clampAll", "clampAll", "clampAll([-3, 4, 12])", "0,4,10"],
      ]) {
        const root = rows.find((r) => r.id === id)?.graphRoot;
        if (!root) return { ok: false, detail: `no root ${id}` };
        const out = join(project, `out-tshelper-${name}`);
        const emitted = yakcc(["emit", root, "--target", "ts", "-o", out, "--registry", registry]);
        if (emitted.code !== 0) return { ok: false, detail: `${id}: ${tail(emitted.out, 2)}` };
        const ran = run(process.execPath, [
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.${call});`,
        ]);
        if (ran.code !== 0 || ran.stdout.trim() !== want)
          return { ok: false, detail: `${id} ran: ${ran.stdout.trim() || tail(ran.out, 2)}` };
        details.push(`${call} = ${want}`);
      }
      return { ok: true, detail: details.join(", ") };
    },
  },
  {
    id: "emit-sloppy-refused",
    part: 2,
    issue: 2348,
    needs: ["init"],
    what: '`yakcc emit` of a function shaved from sloppy-mode CommonJS (no `"use strict"`) that writes a member of its argument, which sloppy mode ignores on a primitive and strict mode throws for: refused, naming why, since every emit is strict; its module\'s function that does nothing mode-sensitive still emits and runs',
    async run() {
      const dir = join(project, "src-sloppy");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "sloppypkg", version: "1.0.0", main: "index.js" }),
      );
      writeFileSync(
        join(dir, "index.js"),
        [
          "function tag(o) { o.tagged = true; return 'tagged'; }",
          "function twice(n) { return n * 2; }",
          "exports.tag = tag;",
          "exports.twice = twice;",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-sloppy", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "sloppypkg@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const tag = rows.find((r) => r.id === "index.js#tag")?.graphRoot;
      const twice = rows.find((r) => r.id === "index.js#twice")?.graphRoot;
      if (!tag || !twice) return { ok: false, detail: "no root index.js#tag or #twice" };
      const refused = yakcc(["emit", tag, "--target", "ts", "-o", join(project, "out-sloppy-tag")]);
      if (refused.code === 0)
        return { ok: false, detail: "emitted tag, which runs otherwise in strict mode" };
      if (!/sloppy-mode source/.test(refused.out) || !/writes a member/.test(refused.out))
        return { ok: false, detail: `refused, not saying why: ${tail(refused.out, 2)}` };
      const out = join(project, "out-sloppy-twice");
      const emitted = yakcc(["emit", twice, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: `twice: ${tail(emitted.out, 2)}` };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.twice(21));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "42",
        detail: `tag refused (writes a member); twice ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-nested-var-read",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` (modules as statements) of a function that reads a `var` its module declares in a loop's header (babel-traverse's `for (var _iterator = …, _isArray = …; ;)` read by `_loop2`): the module is kept whole, and the emitted function returns what the package's does",
    async run() {
      const dir = join(project, "src-nvar");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "nvar", version: "1.0.0", main: "loop.js" }),
      );
      writeFileSync(
        join(dir, "loop.js"),
        [
          "var seen = [];",
          "var step = function step() { seen.push(_isArray ? _i : -1); };",
          "for (var _it = [7, 8], _isArray = Array.isArray(_it), _i = 0; _i < 2; _i++) { step(); }",
          "exports.history = function history() { return seen.join(','); };",
          "",
        ].join("\n"),
      );
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-nvar", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "nvar@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "loop.js#history")?.graphRoot;
      if (!root) return { ok: false, detail: "no root loop.js#history" };
      const out = join(project, "out-nvar");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.history());`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "0,1",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-same-atom-modules",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` where two modules of a package have the same text (core-js's `_export.js` at `library/modules/` and `modules/library/`, only one resolving its `require`s): the emit reads the record of the module the `require` names, and the emitted root runs",
    async run() {
      const dir = join(project, "src-sameatom");
      const same = 'var g = require("./_g");\nmodule.exports = function x() { return g.v * 2; };\n';
      const files = {
        "package.json": JSON.stringify({ name: "sameatom", version: "1.0.0", main: "index.js" }),
        "library/modules/_x.js": same,
        "library/modules/_g.js": "exports.v = 21;\n",
        "modules/library/_x.js": same,
        "index.js":
          'var x = require("./library/modules/_x");\nexports.run = function run() { return x(); };\n',
      };
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      const shaved = yakcc(["shave", "src-sameatom", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "sameatom@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "index.js#run")?.graphRoot;
      if (!root) return { ok: false, detail: "no root index.js#run" };
      const out = join(project, "out-sameatom");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.run());`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "42",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "shave-no-root-reason",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc shave` of a package whose entry exports no root says why (a bundler's bootstrap: one wrapper call) instead of counting nothing",
    async run() {
      const dir = join(project, "src-bundle");
      mkdirSync(join(dir, "dist"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "bundled", version: "1.0.0", main: "dist/index.js" }),
      );
      writeFileSync(
        join(dir, "dist", "index.js"),
        [
          "(() => {",
          '  "use strict";',
          "  var __modules__ = { a(m) { m.exports = function twice(n) { return n * 2; }; } };",
          "  var cache = {};",
          "  function load(id) { var m = cache[id] = { exports: {} }; __modules__[id](m); return m.exports; }",
          '  module.exports = load("a");',
          "})();",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-bundle", "--offline"], { timeout: 900_000 });
      const line = shaved.out.split("\n").find((l) => l.includes("no exported root in"));
      return {
        ok:
          shaved.code === 0 &&
          line !== undefined &&
          line.includes("dist/index.js") &&
          line.includes("one call of a function written there"),
        detail: line?.trim() ?? tail(shaved.out, 3),
      };
    },
  },
  {
    id: "emit-var-exports",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function that requires a CommonJS module declaring `exports` (`var exports = module.exports = f`, the wrapper's own binding; modules stored as their statements) writes the module's exports through it, and runs",
    async run() {
      const dir = join(project, "src-varexp");
      mkdirSync(dir, { recursive: true });
      for (const [f, text] of Object.entries(SOURCE_VAR_EXPORTS)) writeFileSync(join(dir, f), text);
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-varexp", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-varexp", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "firstOver")?.graphRoot;
      if (!root) return { ok: false, detail: "firstOver has no root" };
      const out = join(project, "out-varexp");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.firstOver([1, 5, 9], 4), m.firstOver([1, 2], 4));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "5 undefined",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-arm-free-global",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function over a module that finds the host's global as core-js does (`typeof window != 'undefined' ? window : …`) reads `window` only on its own side of the conditional, and runs in Node",
    async run() {
      const dir = join(project, "src-globalarm");
      mkdirSync(dir, { recursive: true });
      for (const [f, text] of Object.entries(SOURCE_GLOBAL_ARM)) writeFileSync(join(dir, f), text);
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-globalarm", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-globalarm", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "hostMax")?.graphRoot;
      if (!root) return { ok: false, detail: "hostMax has no root" };
      const out = join(project, "out-globalarm");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.hostMax(3, 9));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "9",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-require-in-iife",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function that reads a CommonJS module whose `require`s are inside an IIFE its top level calls (esutils' `utils.js`) links those requires, and the emitted module loads and runs",
    async run() {
      const dir = join(project, "src-iife");
      mkdirSync(dir, { recursive: true });
      const files = {
        "package.json": JSON.stringify({ name: "iife", version: "1.0.0", main: "index.js" }),
        "ast.js": "exports.isA = function isA(s) { return s === 'a'; };\n",
        "utils.js": "(function () {\n  'use strict';\n  exports.ast = require('./ast');\n}());\n",
        "index.js":
          "var utils = require('./utils');\nexports.check = function check(s) { return utils.ast.isA(s); };\n",
      };
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
      const shaved = yakcc(["shave", "src-iife", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "iife@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "index.js#check")?.graphRoot;
      if (!root) return { ok: false, detail: "no root index.js#check" };
      const out = join(project, "out-iife");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.check("a"), m.check("b"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "true false",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-require-in-root",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a Babel plugin's default export whose function calls `require(…)` in its body (babel-plugin-transform-object-rest-spread's shape): the `require` is its module's, what it requires is linked, and the emitted function returns what the package's does",
    async run() {
      const dir = join(project, "src-reqroot");
      mkdirSync(join(dir, "lib"), { recursive: true });
      const files = {
        "package.json": JSON.stringify({
          name: "reqroot",
          version: "1.0.0",
          main: "lib/plugin.js",
        }),
        "lib/syntax.js": '"use strict";\nmodule.exports = function syntax(n) { return n * 2; };\n',
        "lib/plugin.js": [
          '"use strict";',
          "exports.__esModule = true;",
          "exports.default = function (n) {",
          '  return { inherits: typeof require("./syntax"), twice: require("./syntax")(n) };',
          "};",
          'module.exports = exports["default"];',
          "",
        ].join("\n"),
      };
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
      const shaved = yakcc(["shave", "src-reqroot", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "reqroot@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "lib/plugin.js#plugin")?.graphRoot;
      if (!root) return { ok: false, detail: "no root lib/plugin.js#plugin" };
      const out = join(project, "out-reqroot");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(JSON.stringify(m.plugin(21)));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === '{"inherits":"function","twice":42}',
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "shave-package-entry",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc shave` of a published package with a `bin/` beside its `dist/` reads the `main` its manifest names (schema-utils' shape: nothing under `bin/` requires it), so a package requiring it links it, and the emitted function runs",
    async run() {
      const dir = join(project, "src-entry");
      const dep = join(dir, "node_modules", "dep");
      const files = {
        [join(dir, "package.json")]: JSON.stringify({
          name: "entryapp",
          version: "1.0.0",
          main: "index.js",
          dependencies: { dep: "1.0.0" },
        }),
        [join(dir, "index.js")]:
          'const { validate } = require("dep");\nexports.check = function check(x) { return validate(x); };\n',
        [join(dep, "package.json")]: JSON.stringify({
          name: "dep",
          version: "1.0.0",
          main: "dist/index.js",
          bin: { dep: "bin/cli.js" },
        }),
        [join(dep, "bin", "cli.js")]: 'require("../dist/cli");\n',
        [join(dep, "dist", "cli.js")]: "module.exports = function cli() { return 0; };\n",
        [join(dep, "dist", "index.js")]:
          'const { validate } = require("./validate");\nmodule.exports = { validate };\n',
        [join(dep, "dist", "validate.js")]:
          'function validate(x) { return typeof x === "number"; }\nmodule.exports = { validate };\n',
      };
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, text);
      }
      const shavedDep = yakcc(["shave", join("src-entry", "node_modules", "dep"), "--offline"], {
        timeout: 900_000,
      });
      if (shavedDep.code !== 0) return { ok: false, detail: tail(shavedDep.out, 3) };
      const shaved = yakcc(["shave", "src-entry", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "entryapp@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "index.js#check")?.graphRoot;
      if (!root) return { ok: false, detail: "no root index.js#check" };
      const out = join(project, "out-entry");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.check(3), m.check("3"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "true false",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-super-in-try",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function whose class's methods call `super.x(…)` inside a `try` and its `catch` (awaited in one) lifts them as closures, not opaque, emits, and runs as the source does",
    async run() {
      const dir = join(project, "src-sup");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "sup.js"),
        [
          "export function fileOf(k) {",
          "  class Base { m(x) { return x + 1; } async load(x) { if (x < 0) throw new Error('neg'); return x * 2; } }",
          "  class Files extends Base {",
          "    m(x) { try { if (x > 5) throw new Error('big'); return 0; } catch (e) { return super.m(x); } }",
          "    async load(x) { let r; try { r = await super.load(x); } catch (e) { r = -1; } return r; }",
          "  }",
          "  const f = new Files();",
          "  return Promise.all([f.m(k), f.load(k), f.load(-k)]);",
          "}",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-sup", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-sup", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.name === "fileOf")?.graphRoot;
      if (!root) return { ok: false, detail: "fileOf has no root" };
      const out = join(project, "out-sup");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      if (!/super\.m\(/.test(text))
        return { ok: false, detail: "no super.m( in the emitted closure" };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(JSON.stringify(await m.fileOf(9)));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "[10,18,-1]",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-require-json-noext",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a function whose module requires its package.json with no extension (babel-register's `require(\"../../package\")`) links the JSON, and the emitted function returns what the package's does",
    async run() {
      const dir = join(project, "src-jsonext");
      mkdirSync(join(dir, "lib"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "jsonext", version: "6.26.0", main: "lib/node.js" }),
      );
      writeFileSync(
        join(dir, "lib", "node.js"),
        'var pkg = require("../package");\nexports.version = function version() { return pkg.version; };\n',
      );
      const shaved = yakcc(["shave", "src-jsonext", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "jsonext@6.26.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "lib/node.js#version")?.graphRoot;
      if (!root) return { ok: false, detail: "no root lib/node.js#version" };
      const out = join(project, "out-jsonext");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.version());`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "6.26.0",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "shave-exports-reach",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc shave` of an installed package with `exports` reads only the files they reach (patterns over the files there, and what those require), not the stubs beside them (`@ant-design/icons`' shape)",
    async run() {
      const dir = join(project, "src-exreach", "node_modules", "iconsish");
      const files = {
        "package.json": JSON.stringify({
          name: "iconsish",
          version: "6.0.0",
          main: "./lib/index.js",
          exports: {
            ".": { import: "./es/index.js", require: "./lib/index.js" },
            "./*": { import: "./es/icons/*.js", require: "./lib/icons/*.js" },
          },
        }),
        "lib/index.js": 'exports.A = require("./icons/A");\n',
        "lib/icons/A.js": 'module.exports = require("../components/icon")("A");\n',
        "lib/icons/B.js": 'module.exports = require("../components/icon")("B");\n',
        "lib/components/icon.js": "module.exports = function icon(name) { return { name }; };\n",
        "es/index.js": 'export { default as A } from "./icons/A.js";\n',
        "es/icons/A.js": 'export default { name: "A" };\n',
        "A.js": 'module.exports = require("./lib/icons/A");\n',
        "B.js": 'module.exports = require("./lib/icons/B");\n',
      };
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      const at = join("src-exreach", "node_modules", "iconsish");
      const shaved = yakcc(["shave", at, "--offline"], { timeout: 900_000 });
      const line = shaved.out.split("\n").find((l) => l.includes("files:"));
      return {
        ok: shaved.code === 0 && line !== undefined && /files: 6 TypeScript\/JavaScript/.test(line),
        detail: line?.trim() ?? tail(shaved.out, 3),
      };
    },
  },
  {
    id: "emit-finally-continue",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "`yakcc emit` of a retry loop whose `finally` continues (rimraf's `do { try { … return ret } finally { if (++i < retries && threw) continue } } while (true)`): it lifts with its body, and the emitted function returns, retries and rethrows as Node does",
    async run() {
      const dir = join(project, "src-fincont");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "fincont", version: "1.0.0", main: "retry.js" }),
      );
      writeFileSync(
        join(dir, "retry.js"),
        [
          "exports.retry = function retry(failures, retries) {",
          "  var i = 0, calls = 0;",
          "  var op = function () { calls++; if (calls <= failures) throw new Error('busy ' + calls); return 'ok after ' + calls; };",
          "  do { var threw = true; try { var ret = op(); threw = false; return ret; } finally { if (++i < retries && threw) continue; } } while (true);",
          "};",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-fincont", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "fincont@1.0.0", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const root = rows.find((r) => r.id === "retry.js#retry")?.graphRoot;
      if (!root) return { ok: false, detail: "no root retry.js#retry" };
      const out = join(project, "out-fincont");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); const t = (f, r) => { try { return m.retry(f, r); } catch (e) { return "threw " + e.message; } }; console.log([t(0, 3), t(2, 3), t(5, 3)].join("|"));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "ok after 1|ok after 3|threw busy 3",
        detail: `ran: ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "emit-cjs-arrows",
    part: 2,
    issue: 2128,
    needs: ["init"],
    what: "CommonJS modules whose functions are lone `const f = (…) => …` statements (modules stored as their statements) split: an index's unread module is left out, and a root whose function assigns module state is read from its module; both run",
    async run() {
      const dir = join(project, "src-arw");
      mkdirSync(dir, { recursive: true });
      for (const [f, text] of Object.entries(SOURCE_CJS_ARROWS)) writeFileSync(join(dir, f), text);
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-arw", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-arw", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const results = [];
      for (const [name, call, want] of [
        ["task", "m.task(1)", "4"],
        ["take", "m.take(3)", "3"],
      ]) {
        const root = rows.find((r) => r.name === name)?.graphRoot;
        if (!root) return { ok: false, detail: `${name} has no root` };
        const out = join(project, `out-arw-${name}`);
        const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
        if (emitted.code !== 0) return { ok: false, detail: `${name}: ${tail(emitted.out, 2)}` };
        const text = readFileSync(join(out, "closure.ts"), "utf8");
        if (name === "task" && /x - 1/.test(text))
          return { ok: false, detail: "dec.js is still written" };
        const ran = run(process.execPath, [
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(${call});`,
        ]);
        if (ran.code !== 0 || ran.stdout.trim() !== want)
          return { ok: false, detail: `${name} ran: ${ran.stdout.trim() || tail(ran.out, 2)}` };
        results.push(`${name} ${ran.stdout.trim()}`);
      }
      return { ok: true, detail: `dec.js left out; ran: ${results.join(", ")}` };
    },
  },
  {
    id: "specialize-drops-unreached",
    part: 2,
    issue: 2022,
    needs: ["init"],
    what: "A function specialized from a Babel module stored as its statements (`YAKCC_SPLIT_MODULES=1`) emits without the module its bound path no longer reaches, smaller than the general one, and runs",
    async run() {
      const dir = join(project, "src-spec-split");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "isDigitText.js"), SOURCE_SPECIALIZE_SPLIT);
      writeFileSync(join(dir, "check.js"), SOURCE_SPECIALIZE_CHECK);
      writeFileSync(join(dir, "marks.js"), SOURCE_SPECIALIZE_MARKS);
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-spec-split", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-spec-split", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const general = rows.find((r) => r.name === "isDigitText")?.graphRoot;
      if (!general) return { ok: false, detail: "isDigitText has no root" };
      const spec = yakcc([
        "specialize",
        general,
        "--bind",
        '{"options":{"no_symbols":true}}',
        "--json",
      ]);
      let r;
      try {
        r = JSON.parse(spec.out);
      } catch {
        return { ok: false, detail: tail(spec.out, 2) };
      }
      if (!r.stored) return { ok: false, detail: `not stored: ${tail(spec.out, 2)}` };
      const outGeneral = join(project, "out-spec-split-general");
      const out = join(project, "out-spec-split");
      for (const [root, o] of [
        [general, outGeneral],
        [r.root, out],
      ]) {
        const emitted = yakcc(["emit", root, "--target", "ts", "-o", o]);
        if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      }
      const generalText = readFileSync(join(outGeneral, "closure.ts"), "utf8");
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); const f = m[${JSON.stringify(r.exportName)}]; let t; try { f(5); } catch (e) { t = e.name; } console.log(f("123"), f("12.5"), f("-1"), t);`,
      ]);
      const dropped =
        generalText.includes("markOfTheMarksTable") && !text.includes("markOfTheMarksTable");
      return {
        ok:
          dropped &&
          text.length < generalText.length &&
          ran.code === 0 &&
          ran.stdout.trim() === "true false false TypeError",
        detail: `closure ${generalText.length}→${text.length} bytes, marks module ${dropped ? "dropped" : "kept"}; ran: ${ran.stdout.trim() || tail(ran.out, 1)}`,
      };
    },
  },
  {
    id: "specialize-shared-statement",
    part: 2,
    issue: 2022,
    needs: ["init"],
    what: "A stored root specialized from a module stored as its statements, reading a binding whose statement two modules share, emits from its general root's module without the general function, and runs",
    async run() {
      const dir = join(project, "src-spec-shared");
      mkdirSync(dir, { recursive: true });
      for (const [f, text] of Object.entries(SOURCE_SPECIALIZE_SHARED))
        writeFileSync(join(dir, f), text);
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "src-spec-shared", "--offline"], { timeout: 900_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-spec-shared", "--json"]).out);
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      const general = rows.find((r) => r.name === "trimCase")?.graphRoot;
      if (!general) return { ok: false, detail: "trimCase has no root" };
      const spec = yakcc(["specialize", general, "--bind", '{"options":{"lower":true}}', "--json"]);
      let r;
      try {
        r = JSON.parse(spec.out);
      } catch {
        return { ok: false, detail: tail(spec.out, 2) };
      }
      if (!r.stored) return { ok: false, detail: `not stored: ${tail(spec.out, 2)}` };
      const out = join(project, "out-spec-shared");
      const emitted = yakcc(["emit", r.root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m[${JSON.stringify(r.exportName)}]("  AbC "));`,
      ]);
      const general_ = text.includes("toUpperCase");
      return {
        ok: !general_ && ran.code === 0 && ran.stdout.trim() === "abc",
        detail: `general function ${general_ ? "kept" : "left out"}; ran: ${ran.stdout.trim() || tail(ran.out, 1)}`,
      };
    },
  },
  {
    id: "specialize-decided",
    part: 2,
    issue: 2022,
    needs: ["mcp-starts"],
    what: "A need-spec nothing meets as called, but a shaved general check meets with one option fixed, decides that binding on held-out examples, and the answer names its specialized root",
    async run(ctx) {
      const dir = join(project, "src-spec-decided");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "hex.ts"), SOURCE_SPECIALIZE_DECIDED);
      const shaved = yakcc(["shave", "src-spec-decided", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const spec = {
        need: "Check that a string is made only of the digits 0-9 and the upper-case letters A to F.",
        inputs: [{ name: "text", type: "string" }],
        output: "boolean",
        effects: [],
        examples: [
          { args: ["1F"], returns: true },
          { args: ["1f"], returns: false },
          { args: ["G1"], returns: false },
        ],
        heldOut: [
          { args: ["ABC0"], returns: true },
          { args: ["abc0"], returns: false },
        ],
      };
      try {
        const r = await mcpSession(ctx.mcpEntry, async (request) => {
          const found = await request(
            "tools/call",
            { name: "yakcc_find_modules", arguments: { spec } },
            300_000,
          );
          return JSON.parse(found.result?.content?.map((c) => c.text ?? "").join("") || "{}");
        });
        const b = r.bound ?? {};
        const detail = `decision ${r.decision ?? r.error}${r.id ? ` ${r.id}` : ""}; call ${b.call ?? "none"}; specialized ${b.specialized ? `${b.specialized.root.slice(0, 12)}… ${b.specialized.bytes.general}→${b.specialized.bytes.specialized} bytes` : (b.specializeRefused ?? "none")}`;
        return {
          ok:
            r.decision === "reuse" &&
            /isHexText/.test(r.id ?? "") &&
            JSON.stringify(b.bind?.value) === JSON.stringify({ upper_only: true }) &&
            typeof b.specialized?.root === "string" &&
            b.specialized.bytes.specialized < b.specialized.bytes.general,
          detail,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "improve-from-duplicates",
    part: 2,
    issue: 1694,
    needs: ["mcp-starts"],
    what: "check_duplicates registers a faster equivalent as an improvement, and `yakcc improve` lists it",
    async run(ctx) {
      const dir = join(project, "src-impr");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "slow.ts"), SOURCE_SLOW_REVERSE);
      writeFileSync(join(dir, "fast.ts"), SOURCE_FAST_REVERSE);
      const shaved = yakcc(["shave", "src-impr", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const listed = yakcc(["roots", "src-impr", "--json"]);
      let rows;
      try {
        rows = JSON.parse(listed.out);
      } catch {
        return { ok: false, detail: `yakcc roots --json: ${tail(listed.out, 2)}` };
      }
      const rootOf = (name) => rows.find((r) => r.name === name)?.graphRoot;
      const [slow, fast] = [rootOf("reverseSlowly"), rootOf("reverseQuickly")];
      if (!slow || !fast) return { ok: false, detail: "the shaved functions have no roots" };
      try {
        const answer = await mcpSession(ctx.mcpEntry, async (request) =>
          request(
            "tools/call",
            {
              name: "yakcc_check_duplicates",
              arguments: { code: SOURCE_FAST_REVERSE, paramTypes: ["string"], root: fast },
            },
            300_000,
          ),
        );
        const text = answer.result?.content?.map((c) => c.text ?? "").join("") ?? "";
        const registered = JSON.parse(text).links?.improvements?.registered ?? [];
        if (!registered.some((r) => r.improves === slow && r.by === fast))
          return { ok: false, detail: `no improvement registered: ${text.slice(0, 200)}` };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      const improve = yakcc(["improve", slow]);
      const line = improve.out.split("\n").find((l) => l.includes(fast.slice(0, 12))) ?? "";
      return {
        ok: improve.code === 0 && /performance/.test(line),
        detail: line.trim() || tail(improve.out, 2),
      };
    },
  },
  {
    id: "finding-from-disagreement",
    part: 2,
    issue: 1693,
    needs: ["mcp-starts"],
    what: "check_duplicates, given a root, files a finding against a near neighbor whose result on an input they disagree on breaks the neighbor's own postcondition",
    async run(ctx) {
      const dir = join(project, "src-cx");
      mkdirSync(dir, { recursive: true });
      const clamp = (name, body) =>
        [
          "/**",
          " * Clamp a percentage into 0 to 100.",
          " * @ensures result >= 0",
          " * @ensures result <= 100",
          " */",
          `export function ${name}(x: number): number {`,
          ...body,
          "}",
          "",
        ].join("\n");
      const FULL = clamp("clampFully", [
        "  if (x > 100) return 100;",
        "  if (x < 0) return 0;",
        "  return x;",
      ]);
      writeFileSync(
        join(dir, "half.ts"),
        clamp("clampAbove", ["  if (x > 100) return 100;", "  return x;"]),
      );
      writeFileSync(join(dir, "full.ts"), FULL);
      const shaved = yakcc(["shave", "src-cx", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-cx", "--json"]).out);
      } catch (e) {
        return { ok: false, detail: `yakcc roots --json: ${e.message}` };
      }
      const rootOf = (name) => rows.find((r) => r.name === name)?.graphRoot;
      const [half, full] = [rootOf("clampAbove"), rootOf("clampFully")];
      if (!half || !full) return { ok: false, detail: "the shaved functions have no roots" };
      try {
        const answer = await mcpSession(ctx.mcpEntry, async (request) =>
          request(
            "tools/call",
            {
              name: "yakcc_check_duplicates",
              arguments: { code: FULL, paramTypes: ["number"], root: full },
            },
            300_000,
          ),
        );
        const text = answer.result?.content?.map((c) => c.text ?? "").join("") ?? "";
        const filed = JSON.parse(text).links?.findings ?? [];
        const hit = filed.find((f) => /postcondition 0 \(result >= 0\) is false/.test(f.checkedBy));
        if (hit === undefined)
          return { ok: false, detail: `no finding filed: ${text.slice(0, 300)}` };
        const audit = yakcc(["audit", half.slice(0, 12), "--json"]);
        const found = JSON.parse(audit.out.slice(audit.out.indexOf("{"))).findings ?? [];
        const ok = found.some((f) => f.id === hit.id && f.status === "reproduced");
        return {
          ok,
          detail: ok
            ? `filed against clampAbove, reproduced: ${hit.checkedBy.replace(/^[^:]*: /, "")}`
            : `audit of clampAbove: ${tail(audit.out, 3)}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "emit-atom",
    part: 2,
    issue: 2092,
    needs: ["init"],
    what: "`yakcc emit-atom <dir>` stores an atom written in the project, its property tests run (fast-check comes with the CLI)",
    run() {
      const dir = join(project, "atoms-own", "half");
      mkdirSync(join(dir, "proof"), { recursive: true });
      writeFileSync(
        join(dir, "spec.yak"),
        JSON.stringify(
          {
            name: "halfOf",
            inputs: [{ name: "x", type: "number" }],
            outputs: [{ name: "result", type: "number" }],
            preconditions: [],
            postconditions: ["result * 2 === x"],
            invariants: [],
            effects: [],
            level: "L0",
            behavior: "Half of a number.",
            guarantees: [{ id: "half", description: "Twice the result is the input." }],
            errorConditions: [],
            nonFunctional: { purity: "pure", threadSafety: "safe" },
            propertyTests: [{ id: "half", description: "Twice the result is the input." }],
          },
          null,
          2,
        ),
      );
      writeFileSync(
        join(dir, "impl.ts"),
        "export function halfOf(x: number): number {\n  return x / 2;\n}\n",
      );
      writeFileSync(
        join(dir, "proof", "manifest.json"),
        JSON.stringify({ artifacts: [{ kind: "property_tests", path: "tests.fast-check.ts" }] }),
      );
      writeFileSync(
        join(dir, "proof", "tests.fast-check.ts"),
        [
          'import * as fc from "fast-check";',
          'import { halfOf } from "../impl.js";',
          "fc.assert(fc.property(fc.integer(), (x) => halfOf(x) * 2 === x));",
          'console.log("halfOf property tests: ok");',
          "",
        ].join("\n"),
      );
      const emitted = yakcc(["emit-atom", join("atoms-own", "half")], { timeout: 300_000 });
      const ok =
        emitted.code === 0 &&
        emitted.out.includes("halfOf property tests: ok") &&
        /stored: [0-9a-f]{64}/.test(emitted.out);
      return { ok, detail: tail(emitted.out, ok ? 2 : 4) };
    },
  },
  {
    id: "emit-atom-sends",
    part: 2,
    issue: 2346,
    needs: ["emit-atom"],
    what: "In a default (global) project, `yakcc emit-atom <dir>` sends the atom it stores to the commons and says so; in a `--local` project it makes no connection",
    async run() {
      // The steward, #1667 12-26 21:40 item 2: `emit-atom` is the command an agent is told to run
      // (AGENTS.md step 7), so its send is gated as `mode-global` gates `shave`'s. `seed` and
      // `bootstrap` are this repository's own tooling: stated in the release notes, not gated.
      const atom = join(project, "atoms-own", "half");
      const once = (mode) =>
        withListener(`emit-atom-${mode}`, async ({ url, seen }) => {
          const dir = join(scratch, `emit-atom-sends-${mode}`);
          mkdirSync(dir, { recursive: true });
          cpSync(atom, join(dir, "half"), { recursive: true });
          const env = {
            YAKCC_COMMONS_URL: url,
            YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
            YAKCC_TELEMETRY_DISABLED: "1",
          };
          const go = (args) => run(bin(), args, { cwd: dir, env, timeout: 600_000 });
          const flags = ["init", "--skip-hooks", "--no-seed"];
          const i = go(mode === "local" ? [...flags, "--local"] : flags);
          if (i.code !== 0) return { failed: `init ${failedWith(i, 3)}` };
          const before = seen().length;
          const emitted = go(["emit-atom", "half", "--skip-tests"]);
          if (emitted.code !== 0) return { failed: `emit-atom ${failedWith(emitted, 3)}` };
          // A send that was started may outlive the command.
          await new Promise((r) => setTimeout(r, 2_000));
          const after = seen().slice(before);
          return {
            submits: after.filter((x) => x === "POST /v1/blocks/submit").length,
            requests: after.length,
            named: /sending new atoms to http:\/\/127\.0\.0\.1/.test(emitted.out),
            stored: /stored: [0-9a-f]{64}/.test(emitted.out),
          };
        });
      let global;
      let local;
      try {
        global = await once("global");
        local = await once("local");
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      if (global.failed || local.failed)
        return {
          ok: false,
          detail: `global: ${global.failed ?? "ok"}; local: ${local.failed ?? "ok"}`,
        };
      return {
        ok:
          global.stored &&
          global.submits >= 1 &&
          global.named &&
          local.stored &&
          local.requests === 0,
        detail: `global: stored, ${global.submits} submit post(s)${global.named ? ", named the commons" : ", did not name the commons"}; local: stored ${local.stored ? "yes" : "no"}, ${local.requests} request(s)`,
      };
    },
  },
  {
    id: "finding-contract-disagreement",
    part: 2,
    issue: 1693,
    needs: ["mcp-starts"],
    what: "Two atoms written for one spec.yak are stored by `yakcc emit-atom` as two implementations of one contract; check_duplicates, given a root, files a finding against the contract where they return different results on an input it allows",
    async run(ctx) {
      // Cap a percentage at 100: the contract says nothing below 0, so a version that also floors
      // at 0 meets it as well as one that does not.
      const spec = {
        name: "capPercent",
        inputs: [{ name: "x", type: "number" }],
        outputs: [{ name: "result", type: "number" }],
        preconditions: [],
        postconditions: ["result <= 100"],
        invariants: [],
        effects: [],
        level: "L0",
        behavior: "Cap a percentage at 100.",
        guarantees: [{ id: "capped", description: "The result is at most 100." }],
        errorConditions: [],
        nonFunctional: { purity: "pure", threadSafety: "safe" },
        propertyTests: [{ id: "capped", description: "The result is at most 100." }],
      };
      const PLAIN =
        "export function capPercent(x: number): number {\n  if (x > 100) return 100;\n  return x;\n}\n";
      const FLOORED =
        "export function capPercent(x: number): number {\n  if (x > 100) return 100;\n  if (x < 0) return 0;\n  return x;\n}\n";
      const roots = [];
      for (const [name, impl] of [
        ["plain", PLAIN],
        ["floored", FLOORED],
      ]) {
        const dir = join(project, "atoms-dx", name);
        mkdirSync(join(dir, "proof"), { recursive: true });
        writeFileSync(join(dir, "spec.yak"), JSON.stringify(spec, null, 2));
        writeFileSync(join(dir, "impl.ts"), impl);
        writeFileSync(
          join(dir, "proof", "manifest.json"),
          JSON.stringify({ artifacts: [{ kind: "property_tests", path: "tests.fast-check.ts" }] }),
        );
        writeFileSync(
          join(dir, "proof", "tests.fast-check.ts"),
          [
            'import * as fc from "fast-check";',
            'import { capPercent } from "../impl.js";',
            "fc.assert(fc.property(fc.integer(), (x) => capPercent(x) <= 100));",
            "fc.assert(fc.property(fc.integer({ min: 0, max: 100 }), (x) => capPercent(x) === x));",
            "",
          ].join("\n"),
        );
        const emitted = yakcc(["emit-atom", join("atoms-dx", name), "--json"], {
          timeout: 300_000,
        });
        let out;
        try {
          out = JSON.parse(emitted.out.slice(emitted.out.lastIndexOf("{")));
        } catch {
          return { ok: false, detail: `emit-atom ${name}: ${tail(emitted.out, 3)}` };
        }
        if (typeof out.graphRoot !== "string")
          return {
            ok: false,
            detail: `emit-atom ${name} stored no graph: ${tail(emitted.out, 2)}`,
          };
        roots.push({ name, specHash: out.specHash, graphRoot: out.graphRoot });
      }
      if (roots[0].specHash !== roots[1].specHash)
        return { ok: false, detail: "the two atoms for one spec.yak have different spec hashes" };
      try {
        const answers = await mcpSession(ctx.mcpEntry, async (request) =>
          Promise.all(
            roots.map((root) =>
              request(
                "tools/call",
                {
                  name: "yakcc_check_duplicates",
                  arguments: { code: FLOORED, paramTypes: ["number"], root: root.graphRoot },
                },
                300_000,
              ),
            ),
          ),
        );
        const filed = answers.flatMap((answer) => {
          const text = answer.result?.content?.map((c) => c.text ?? "").join("") ?? "";
          try {
            return JSON.parse(text).links?.findings ?? [];
          } catch {
            return [];
          }
        });
        const hit = filed.find((f) => /both meet the contract's preconditions/.test(f.checkedBy));
        if (hit === undefined)
          return {
            ok: false,
            detail: `no contract finding filed: ${JSON.stringify(filed.map((f) => f.checkedBy)).slice(0, 200)}`,
          };
        const audit = yakcc(["audit", roots[0].graphRoot.slice(0, 12), "--json"]);
        const found = JSON.parse(audit.out.slice(audit.out.indexOf("{"))).findings ?? [];
        const ok = found.some((f) => f.id === hit.id && f.status === "reproduced");
        return {
          ok,
          detail: ok
            ? `filed against capPercent's contract, reproduced: ${hit.checkedBy}`
            : `audit of capPercent: ${tail(audit.out, 3)}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "shave-l2-roots",
    part: 2,
    issue: 1693,
    needs: ["init"],
    what: "`yakcc shave <dir>` runs verify-l2 on a named root with its callees, finds a call that can break the callee's precondition, and files it as a finding",
    async run() {
      const dir = join(project, "src-l2");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "half.ts"),
        [
          "/**",
          " * Half of a non-negative number.",
          " * @requires x >= 0",
          " * @ensures result >= 0",
          " */",
          "export function half(x: number): number {",
          "  return x / 2;",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "shifted.ts"),
        [
          'import { half } from "./half.js";',
          "/**",
          " * Half of a number shifted down by ten.",
          " * @ensures result >= -100",
          " */",
          "export function shifted(x: number): number {",
          "  return half(x - 10);",
          "}",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "src-l2", "--offline"], { timeout: 900_000 });
      const line = shaved.out.split("\n").find((l) => l.includes("verify-l2:"));
      const ok =
        shaved.code === 0 &&
        /1 call can break a callee's precondition/.test(line ?? "") &&
        shaved.out.includes("findings: 1 filed from verify-l2");
      return {
        ok,
        detail: ok ? `${line.trim()}; filed as an smt_result finding` : tail(shaved.out, 4),
      };
    },
  },
  {
    id: "finding-graph-flow",
    part: 2,
    issue: 1693,
    needs: ["init"],
    what: "`yakcc audit` shows a chain of value edges from a root's parameter to a finding's trigger, and that chain, submitted as graph_flow evidence, is re-derived and stored",
    async run() {
      const dir = join(project, "src-flow");
      mkdirSync(dir, { recursive: true });
      const write = (file, lines) => writeFileSync(join(dir, file), [...lines, ""].join("\n"));
      write("third.ts", [
        "/**",
        " * A third of a non-negative number.",
        " * @requires x >= 0",
        " * @ensures result >= 0",
        " */",
        "export function third(x: number): number {",
        "  return x / 3;",
        "}",
      ]);
      write("lowered.ts", [
        'import { third } from "./third.js";',
        "/**",
        " * A third of a number lowered by twenty.",
        " * @ensures result >= -100",
        " */",
        "export function lowered(x: number): number {",
        "  return third(x - 20);",
        "}",
      ]);
      write("raised.ts", [
        'import { lowered } from "./lowered.js";',
        "/** Lowered, two up. */",
        "export function raised(y: number): number {",
        "  return lowered(y + 2);",
        "}",
      ]);
      const shaved = yakcc(["shave", "src-flow", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0 || !shaved.out.includes("findings: 1 filed from verify-l2"))
        return { ok: false, detail: tail(shaved.out, 4) };
      let rows;
      try {
        rows = JSON.parse(yakcc(["roots", "src-flow", "--json"]).out);
      } catch (e) {
        return { ok: false, detail: `yakcc roots --json: ${e.message}` };
      }
      const raised = rows.find((r) => r.name === "raised")?.graphRoot;
      if (!raised) return { ok: false, detail: "raised has no root" };
      const audited = yakcc(["audit", raised, "--json"]);
      let audit;
      try {
        audit = JSON.parse(audited.out.slice(audited.out.indexOf("{")));
      } catch {
        return { ok: false, detail: `audit: ${tail(audited.out, 2)}` };
      }
      const hit = audit.findings?.[0];
      if (hit?.shown?.source?.kind !== "parameter")
        return {
          ok: false,
          detail: `audit of raised: ${JSON.stringify(hit ?? audit).slice(0, 300)}`,
        };
      const d = join(scratch, "finding-graph-flow");
      mkdirSync(join(d, "evidence"), { recursive: true });
      writeFileSync(
        join(d, "finding.json"),
        JSON.stringify({
          subject: {
            implementation: { specHash: hit.subject.specHash, graphRoot: hit.subject.graphRoot },
          },
          claim: {
            kind: "violates-property",
            statement: "a number raised's caller hands it reaches lowered's x",
          },
          trigger: { inputs: ["x"], by: "raised's caller", params: [hit.shown.param] },
        }),
      );
      writeFileSync(
        join(d, "evidence", "manifest.json"),
        JSON.stringify({
          form: "graph_flow",
          policy: "uncontrolled-reaches-parameter",
          root: audit.root,
          witness: hit.shown,
        }),
      );
      const submitted = yakcc(["finding", "submit", d]);
      const ok =
        /\(reproduced\): raised's parameter 0 reaches parameter 0 of lowered: \d+ value edges re-derived/.test(
          submitted.out,
        );
      return {
        ok,
        detail: ok
          ? `shown and stored: ${hit.shown.steps.length} value edges from raised's parameter 0 to lowered's x`
          : `submit: ${tail(submitted.out, 2)}`,
      };
    },
  },
  {
    id: "mcp-resolve",
    part: 2,
    issue: 1653,
    needs: ["mcp-starts", "shave-ts"],
    what: "yakcc_resolve finds the atom that was just shaved",
    async run(ctx) {
      try {
        const answer = await mcpSession(ctx.mcpEntry, async (request) =>
          request(
            "tools/call",
            {
              name: "yakcc_resolve",
              arguments: { intent: { title: "clamp a number into a closed range" } },
            },
            240_000,
          ),
        );
        const text =
          answer.result?.content?.map((c) => c.text ?? "").join("") ?? JSON.stringify(answer.error);
        const tier = /"confidence_tier"\s*:\s*"([a-z_]+)"/.exec(text)?.[1];
        return {
          ok: tier === "auto_accept" || tier === "candidate_list",
          detail: `confidence_tier: ${tier ?? text.slice(0, 160)}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "holdout",
    part: 2,
    issue: 2457,
    needs: ["mcp-starts"],
    what: "About one session in ten is held out (8 to 12% of 1,000 session ids), and `init` says so; in a global project a held-out session is shown no card, holds no write, its tools answer that yakcc is not in use, and its session.end carries the arm holdout; a local project has no holdout",
    async run(ctx) {
      // The owner's decision (#2457, 12-23): HOLDOUT_SHARE is 0.1. The ids are fixed, UUID-shaped,
      // and chosen before the bar: the sha256 of their index.
      const ids = Array.from({ length: 1000 }, (_, i) => {
        const h = createHash("sha256").update(`ship-gate-holdout-${i}`).digest("hex");
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
      });
      const points = run(
        "node",
        [
          "--input-type=module",
          "-e",
          `const m = await import("@yakcc/cli"); const ids = ${JSON.stringify(ids)}; console.log(JSON.stringify({ share: m.HOLDOUT_SHARE, points: ids.map((i) => m.holdoutPoint(i)) }));`,
        ],
        // The installed CLI, which exports @yakcc/contracts' functions (it bundles them).
        { cwd: project },
      );
      let share;
      let points_;
      try {
        ({ share, points: points_ } = JSON.parse(points.stdout));
      } catch {
        return { ok: false, detail: `the installed @yakcc/cli: ${tail(points.out, 3)}` };
      }
      const out = points_.filter((p) => p < share).length;
      const held = ids[points_.findIndex((p) => p < share)];
      if (out < 80 || out > 120 || held === undefined)
        return { ok: false, detail: `${out} of 1,000 ids held out at a share of ${share}` };

      // A global project, with telemetry on (to a file), as a user's would be.
      const dir = join(scratch, "holdout-global");
      mkdirSync(dir, { recursive: true });
      const tele = join(dir, "telemetry");
      const env = {
        YAKCC_TELEMETRY_DISABLED: "",
        YAKCC_TELEMETRY_ENDPOINT: `file://${join(dir, "sent.jsonl")}`,
        YAKCC_TELEMETRY_DIR: tele,
      };
      const go = (args, more = {}) =>
        run(bin(), args, { cwd: dir, env, timeout: 300_000, ...more });
      const init = go(["init", "--no-seed", "--skip-hooks"]);
      if (init.code !== 0)
        return { ok: false, detail: `init exited ${init.code}: ${tail(init.out, 3)}` };
      const told = /one session in ten runs without yakcc/.test(init.out);
      const prompt = go(["hook-prompt"], {
        input: JSON.stringify({
          session_id: held,
          prompt: "Format a number of bytes as a human-readable string",
        }),
      });
      const edit = go(["hook-intercept"], {
        input: JSON.stringify({
          session_id: held,
          hook_event_name: "PreToolUse",
          tool_name: "Write",
          tool_input: { file_path: join(dir, "bytes.ts"), content: SOURCE_HOOK_WRITE },
        }),
      });
      const answer = async (cwd, more) =>
        mcpSession(
          {
            // The packed binary itself: `.mcp.json`'s `npx -y @yakcc/cli` would fetch the
            // published package in a directory with no node_modules.
            command: bin(),
            args: ["mcp"],
            env: { ...(ctx.mcpEntry.env ?? {}), ...more, CLAUDE_CODE_SESSION_ID: held },
          },
          async (request) => {
            const r = await request("tools/call", { name: "yakcc_emission_guide", arguments: {} });
            return r.result?.content?.map((c) => c.text ?? "").join("") ?? "";
          },
          cwd,
        );
      let inGlobal;
      let inLocal;
      try {
        inGlobal = await answer(dir, env);
        // The gate's project is local: the same session there has no holdout.
        inLocal = await answer(project, {});
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      const ended = go(["hook-end"], {
        input: JSON.stringify({ session_id: held, reason: "exit" }),
      });
      const file = join(tele, "funnel", `${held}.jsonl`);
      const envelopes = existsSync(file)
        ? readFileSync(file, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [];
      const endArm = envelopes.find((e) => e.events?.some((v) => v.kind === "session.end"))?.context
        ?.arm;
      const problems = [
        !told && "init's notice does not say one session in ten runs without yakcc",
        (prompt.code !== 0 || prompt.stdout.trim() !== "") &&
          `the prompt hook printed ${tail(prompt.stdout, 1)}`,
        (edit.code !== 0 || edit.stdout.trim() !== "") &&
          `the edit hook printed ${tail(edit.stdout, 1)}`,
        !/not in use this session/.test(inGlobal) && `a tool answered ${inGlobal.slice(0, 80)}`,
        /not in use this session/.test(inLocal) && "the local project held the session out",
        ended.code !== 0 && `hook-end exited ${ended.code}`,
        endArm !== "holdout" && `session.end carried the arm ${endArm}`,
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : `${out} of 1,000 ids held out (share ${share}); held-out session: no card, no write held, tools say not in use, session.end under holdout; local project: not held out`,
      };
    },
  },
  {
    id: "session-spend",
    part: 2,
    issue: 2457,
    needs: ["install"],
    what: "At the end of a session, `yakcc hook-end` records what it spent and did from the client's transcript: tokens by kind (a repeated line counted once), model, requests, tool calls, seconds, lines written and files touched; with Claude Code's own running total in the record, its tokens and cost are the ones recorded; no prompt text, path or code",
    async run() {
      // #2457 point 7: the fields lane:reuse added in #2465, through the packed CLI. The fixture
      // is Claude Code's transcript shape: assistant lines with message.id and usage, and in the
      // second session a cost-state line (its total also counts retried requests).
      const dir = join(scratch, "spend");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".yakccrc.json"), JSON.stringify({ mode: "local" }));
      const at = (s) => new Date(Date.UTC(2026, 11, 23, 9, 0, s)).toISOString();
      const secret = ["SECRET-PROMPT-TEXT", "/secret/path/a.ts", "const answer"];
      const first = {
        type: "assistant",
        timestamp: at(10),
        message: {
          id: "msg_1",
          model: "fixture-model",
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 1000,
            cache_creation_input_tokens: 200,
            cache_creation: { ephemeral_1h_input_tokens: 50 },
            output_tokens: 40,
          },
          content: [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "Write",
              input: {
                file_path: secret[1],
                content: `${secret[2]} = 42;\nexport default answer;\n// a comment\n`,
              },
            },
          ],
        },
      };
      const lines = [
        { type: "user", timestamp: at(0), message: { role: "user", content: secret[0] } },
        first,
        first, // Claude Code writes a message once per content block: counted once.
        {
          type: "assistant",
          timestamp: at(90),
          message: {
            id: "msg_2",
            model: "fixture-model",
            usage: { input_tokens: 10, output_tokens: 5 },
            content: [{ type: "text", text: "done" }],
          },
        },
      ];
      const session = (name, extra) => {
        const tele = join(dir, `telemetry-${name}`);
        const transcript = join(dir, `${name}.jsonl`);
        writeFileSync(transcript, [...lines, ...extra].map((l) => JSON.stringify(l)).join("\n"));
        const ended = yakcc(["hook-end"], {
          cwd: dir,
          env: { YAKCC_TELEMETRY_DIR: tele },
          input: JSON.stringify({
            session_id: `spend-${name}`,
            transcript_path: transcript,
            cwd: dir,
          }),
        });
        const funnel = join(tele, "funnel");
        const text = (existsSync(funnel) ? readdirSync(funnel) : [])
          .map((f) => readFileSync(join(funnel, f), "utf8"))
          .join("\n");
        const end = text
          .split("\n")
          .filter(Boolean)
          .flatMap((l) => JSON.parse(l).events ?? [])
          .find((e) => e.kind === "session.end");
        return { code: ended.code, end, text };
      };
      const want = (got, expected) =>
        Object.entries(expected)
          .filter(([k, v]) => got?.[k] !== v)
          .map(([k, v]) => `${k} ${got?.[k]} (want ${v})`);
      const plain = session("messages", []);
      const own = session("cost-state", [
        {
          type: "cost-state",
          timestamp: at(91),
          totalCostUSD: 0.42,
          modelUsage: {
            "fixture-model": {
              inputTokens: 500,
              cacheReadInputTokens: 3000,
              cacheCreationInputTokens: 400,
              outputTokens: 60,
            },
          },
        },
      ]);
      const problems = [
        plain.code !== 0 && `hook-end exited ${plain.code}`,
        own.code !== 0 && `hook-end exited ${own.code} (cost-state)`,
        ...want(plain.end, {
          usageKnown: true,
          inputTokens: 110,
          cacheReadTokens: 1000,
          cacheWriteTokens: 200,
          cacheWrite1hTokens: 50,
          outputTokens: 45,
          model: "fixture-model",
          requests: 2,
          toolCalls: 1,
          seconds: 90,
          linesWritten: 2,
          filesTouched: 1,
        }),
        ...want(own.end, {
          inputTokens: 500,
          cacheReadTokens: 3000,
          cacheWriteTokens: 400,
          outputTokens: 60,
          clientCost: 0.42,
        }).map((p) => `cost-state: ${p}`),
        ...secret
          .filter((x) => plain.text.includes(x) || own.text.includes(x))
          .map((x) => `recorded ${x}`),
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : "session.end: 110 in, 1,000 cache read, 200 cache written (50 for an hour), 45 out, 2 requests, 1 tool call, 90 s, 2 lines in 1 file; from Claude Code's total: 500 in, 60 out, $0.42; no prompt, path or code recorded",
      };
    },
  },
  {
    id: "commons-wanted",
    part: 2,
    issue: 2033,
    needs: ["mcp-starts"],
    what: "A module search that decides nothing records the need's shape on this machine, and `yakcc commons wanted` lists it by its types, without the need's words",
    async run(ctx) {
      // DEC-FIELD-FEEDBACK-001: a need no module meets, by its examples and types.
      const NEED = "Read a Roman numeral written with a vinculum bar as its integer value";
      const dir = join(scratch, "funnel-wanted");
      try {
        const r = await mcpSession(
          { ...ctx.mcpEntry, env: { ...(ctx.mcpEntry.env ?? {}), YAKCC_TELEMETRY_DIR: dir } },
          async (request) => {
            const found = await request(
              "tools/call",
              {
                name: "yakcc_find_modules",
                arguments: {
                  spec: {
                    need: NEED,
                    inputs: [{ name: "numeral", type: "string" }],
                    output: "number",
                    effects: [],
                    examples: [
                      { args: ["\u0058\u0304"], returns: 10000 },
                      { args: ["\u0056\u0304MMXXV"], returns: 7025 },
                    ],
                  },
                },
              },
              240_000,
            );
            return JSON.parse(found.result?.content?.map((c) => c.text ?? "").join("") || "{}");
          },
        );
        if (r.decision !== "none")
          return { ok: false, detail: `the search decided ${r.decision ?? r.error}, not none` };
        const listed = run(bin(), ["commons", "wanted", "--json"], {
          env: { YAKCC_TELEMETRY_DIR: dir },
        });
        let out;
        try {
          out = JSON.parse(listed.out);
        } catch {
          return { ok: false, detail: tail(listed.out, 2) };
        }
        const top = out.local?.[0];
        const ok =
          listed.code === 0 &&
          top?.types === "(string) => number" &&
          top?.count >= 1 &&
          /^[0-9a-f]{64}$/.test(top?.shape ?? "") &&
          !listed.out.includes(NEED);
        return {
          ok,
          detail: top
            ? `${top.count}× ${top.types} (${Object.keys(top.reasons).join(", ")})`
            : "no shape listed",
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "module-licence",
    part: 2,
    issue: 2130,
    needs: ["mcp-starts", "init"],
    what: "A shaved package's licence, from its package.json, is shown on its modules where yakcc_find_modules offers them",
    async run(ctx) {
      // DEC-COMMONS-BREADTH-001 (#2130 ask 3): recorded at the shave, shown where it is offered.
      const dir = join(project, "vendor-licensed");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name: "licensed-ruler",
          version: "1.0.0",
          license: "MIT",
          main: "index.js",
        }),
      );
      writeFileSync(
        join(dir, "index.js"),
        "/** Draw a ruler line of the given width with a tick every ten columns. */\nmodule.exports = function drawRuler(width) {\n  let s = '';\n  for (let i = 0; i < width; i++) s += i % 10 === 0 ? '|' : '-';\n  return s;\n};\n",
      );
      const shaved = yakcc(["shave", "vendor-licensed", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      try {
        const r = await mcpSession(ctx.mcpEntry, async (request) => {
          const found = await request(
            "tools/call",
            {
              name: "yakcc_find_modules",
              arguments: { need: "Draw a ruler line with a tick every ten columns", k: 10 },
            },
            240_000,
          );
          return JSON.parse(found.result?.content?.map((c) => c.text ?? "").join("") || "{}");
        });
        const hit = (r.candidates ?? []).find((c) => c.id?.startsWith("licensed-ruler@"));
        const others = (r.candidates ?? []).filter((c) => !c.id?.startsWith("licensed-ruler@"));
        return {
          ok: hit?.licence === "MIT" && others.every((c) => typeof c.licence === "string"),
          detail: hit
            ? `${hit.id}: licence ${hit.licence}`
            : `not offered: ${(r.candidates ?? []).map((c) => c.id).join(", ") || r.error}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "fetch-notices",
    part: 2,
    issue: 2960,
    needs: ["mcp-starts", "init"],
    what: "A module of a shaved package with a LICENSE is fetched with its notice: yakcc_get_module with into heads the file with the package, its SPDX id and its copyright line, and writes the licence text into the project's THIRD-PARTY-NOTICES.md once; a second fetch adds nothing",
    async run(ctx) {
      // The steward's ruling on #2960 row 6: MIT, BSD, ISC and Apache require the copyright notice
      // and the permission notice in copies; six modules shaved from MIT packages were fetched
      // into a project with neither. In a project and registry of its own: a public clamp in the
      // shared registry would be another step's candidate (kept-after-fetch searches for a clamp,
      // and its events must hold no root's name), and the notices file another step's stray file.
      const fixture = noticedPackage();
      if (fixture.failed) return { ok: false, detail: fixture.failed };
      const { base, registry, copyright, permission } = fixture;
      const id = "noticed-clamp@1.0.0/index.js#clampInto";
      const entry = {
        ...ctx.mcpEntry,
        env: {
          ...(ctx.mcpEntry.env ?? {}),
          YAKCC_READABLE_BUDGET_MS: "600000",
          YAKCC_REGISTRY_PATH: registry,
        },
      };
      const fetch = (request, into) =>
        request("tools/call", { name: "yakcc_get_module", arguments: { id, into } }, 900_000).then(
          (m) => JSON.parse(m.result?.content?.map((c) => c.text ?? "").join("") || "{}"),
        );
      const noticesFile = join(base, "THIRD-PARTY-NOTICES.md");
      const count = (text, part) => text.split(part).length - 1;
      try {
        const got = await mcpSession(
          entry,
          async (request) => {
            const first = await fetch(request, "src-notices-a.js");
            const once = existsSync(noticesFile) ? readFileSync(noticesFile, "utf8") : "";
            const second = await fetch(request, "src-notices-b.js");
            return { first, second, once };
          },
          base,
        );
        const file = existsSync(join(base, "src-notices-a.js"))
          ? readFileSync(join(base, "src-notices-a.js"), "utf8")
          : "";
        const twice = existsSync(noticesFile) ? readFileSync(noticesFile, "utf8") : "";
        const header = `// From noticed-clamp@1.0.0, licence MIT; its notice is in THIRD-PARTY-NOTICES.md.\n// ${copyright}\n`;
        const problems = [
          got.first.error && `the fetch answered ${got.first.error}: ${got.first.message}`,
          got.first.ready === false && "the fetch was not ready within the budget",
          !file.startsWith(header) && `the file's header is ${JSON.stringify(file.slice(0, 200))}`,
          count(got.once, permission) !== 1 &&
            `THIRD-PARTY-NOTICES.md holds the licence text ${count(got.once, permission)} times after one fetch`,
          count(got.once, "### noticed-clamp@1.0.0\n") !== 1 &&
            "THIRD-PARTY-NOTICES.md has no single entry for noticed-clamp@1.0.0",
          !got.once.includes(`- ${copyright}`) && "THIRD-PARTY-NOTICES.md lacks the copyright line",
          got.second.error && `the second fetch answered ${got.second.error}`,
          twice !== got.once && "the second fetch changed THIRD-PARTY-NOTICES.md",
        ].filter(Boolean);
        return {
          ok: problems.length === 0,
          detail:
            problems.join("; ") ||
            "header names noticed-clamp@1.0.0, MIT and its copyright line; THIRD-PARTY-NOTICES.md holds the licence text once, after two fetches",
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "compile-notices",
    part: 2,
    issue: 2960,
    needs: ["init"],
    what: "`yakcc compile` of a block of a shaved package with a LICENSE writes yakcc.lock.json beside module.ts, whose root's notice names the package, its SPDX id, its copyright line and its licence file; no THIRD-PARTY-NOTICES.md is written in the build output",
    async run() {
      // The steward's decision on #2960 row 6: compile's out directory is build output, so the
      // notice is locked beside module.ts, the licence text named, not copied. The package and
      // registry are fetch-notices' own (noticedPackage), not the shared project's.
      const fixture = noticedPackage();
      if (fixture.failed) return { ok: false, detail: fixture.failed };
      const found = noticedRangeBlock(fixture);
      if (found.failed) return { ok: false, detail: found.failed };
      const dir = join(scratch, "notices-compile");
      const out = join(dir, "out");
      mkdirSync(dir, { recursive: true });
      const c = yakcc(["compile", found.block, "-o", out, "--registry", fixture.registry], {
        cwd: dir,
        timeout: 600_000,
      });
      if (c.code !== 0) return { ok: false, detail: tail(c.out, 2) };
      const lockPath = join(out, "yakcc.lock.json");
      if (!existsSync(lockPath))
        return { ok: false, detail: `no yakcc.lock.json beside module.ts: ${tail(c.out, 1)}` };
      const lockText = readFileSync(lockPath, "utf8");
      let lock;
      try {
        lock = JSON.parse(lockText);
      } catch {
        return { ok: false, detail: "yakcc.lock.json is not JSON" };
      }
      const root = lock.files?.["module.ts"]?.roots?.[0];
      const notice = Array.isArray(root?.notice) ? root.notice : [];
      const pkg = notice.find((n) => n.package === "noticed-clamp@1.0.0");
      const problems = [
        !existsSync(join(out, "module.ts")) && "no module.ts",
        !root && `the lock has no root for module.ts: ${lockText.slice(0, 200)}`,
        root &&
          !pkg &&
          `the root's notice is ${JSON.stringify(root.notice).slice(0, 200)}, with no noticed-clamp@1.0.0`,
        pkg && pkg.licence !== "MIT" && `its licence is ${pkg.licence}`,
        pkg &&
          JSON.stringify(pkg.copyright) !== JSON.stringify([fixture.copyright]) &&
          `its copyright lines are ${JSON.stringify(pkg.copyright)}`,
        pkg && pkg.licenceFile !== "LICENSE" && `its licence file is ${pkg.licenceFile}`,
        lockText.includes(fixture.permission) && "the lock copies the licence text",
        (existsSync(join(out, "THIRD-PARTY-NOTICES.md")) ||
          existsSync(join(dir, "THIRD-PARTY-NOTICES.md"))) &&
          "compile wrote a THIRD-PARTY-NOTICES.md",
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail:
          problems.join("; ") ||
          `yakcc.lock.json beside module.ts: module.ts's root ${found.block.slice(0, 12)} credits noticed-clamp@1.0.0, MIT, "${fixture.copyright}", LICENSE; no THIRD-PARTY-NOTICES.md`,
      };
    },
  },
  {
    id: "build-notices",
    part: 2,
    issue: 2960,
    needs: ["mcp-starts", "init"],
    what: "In a project whose .yakcc/manifest.json references (`yakcc_reference`) a block of a shaved package with a LICENSE, `yakcc build` writes the package's licence text into THIRD-PARTY-NOTICES.md at the project root once, with its copyright line; a second build leaves the file byte-identical",
    async run(ctx) {
      // The steward's decision on #2960 row 6: build copies modules into the project, so it keeps
      // their notices there, as a fetch does. The package and registry are fetch-notices' own
      // (noticedPackage), and the project one of its own: the shared project's notices file would
      // be another step's stray file, and fetch-notices' its own.
      const fixture = noticedPackage();
      if (fixture.failed) return { ok: false, detail: fixture.failed };
      const found = noticedRangeBlock(fixture);
      if (found.failed) return { ok: false, detail: found.failed };
      const dir = join(scratch, "notices-build");
      mkdirSync(join(dir, ".yakcc"), { recursive: true });
      writeFileSync(join(dir, ".yakccrc.json"), JSON.stringify({ mode: "local" }));
      const entry = {
        ...ctx.mcpEntry,
        env: { ...(ctx.mcpEntry.env ?? {}), YAKCC_REGISTRY_PATH: fixture.registry },
      };
      let referenced;
      try {
        referenced = await mcpSession(
          entry,
          async (request) => {
            const r = await request(
              "tools/call",
              { name: "yakcc_reference", arguments: { atom_id: found.block, project_root: dir } },
              240_000,
            );
            return JSON.parse(r.result?.content?.map((c) => c.text ?? "").join("") || "{}");
          },
          dir,
        );
      } catch (e) {
        return { ok: false, detail: `yakcc_reference: ${e.message}` };
      }
      if (referenced.applied !== true)
        return {
          ok: false,
          detail: `yakcc_reference: ${JSON.stringify(referenced).slice(0, 200)}`,
        };
      const noticesFile = join(dir, "THIRD-PARTY-NOTICES.md");
      const read = () => (existsSync(noticesFile) ? readFileSync(noticesFile) : null);
      const b1 = yakcc(["build", "--registry", fixture.registry], { cwd: dir, timeout: 600_000 });
      if (b1.code !== 0) return { ok: false, detail: `the first build: ${tail(b1.out, 2)}` };
      const once = read();
      const b2 = yakcc(["build", "--registry", fixture.registry], { cwd: dir, timeout: 600_000 });
      if (b2.code !== 0) return { ok: false, detail: `the second build: ${tail(b2.out, 2)}` };
      const twice = read();
      const text = once?.toString("utf8") ?? "";
      const count = (part) => text.split(part).length - 1;
      const problems = [
        once === null && `the build wrote no THIRD-PARTY-NOTICES.md: ${tail(b1.out, 2)}`,
        once !== null &&
          count(fixture.permission) !== 1 &&
          `THIRD-PARTY-NOTICES.md holds the licence text ${count(fixture.permission)} times after one build`,
        once !== null &&
          count("### noticed-clamp@1.0.0\n") !== 1 &&
          "THIRD-PARTY-NOTICES.md has no single entry for noticed-clamp@1.0.0",
        once !== null &&
          !text.includes(`- ${fixture.copyright}`) &&
          "THIRD-PARTY-NOTICES.md lacks the copyright line",
        once !== null &&
          (twice === null || !once.equals(twice)) &&
          "the second build changed THIRD-PARTY-NOTICES.md",
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail:
          problems.join("; ") ||
          `referenced ${found.block.slice(0, 12)}, built twice: THIRD-PARTY-NOTICES.md at the project root holds noticed-clamp@1.0.0's licence text once, with its copyright line, byte-identical after the second build`,
      };
    },
  },
  {
    id: "find-c-module",
    part: 2,
    issue: 2130,
    needs: ["mcp-starts", "init"],
    what: "A shaved C function with 64-bit integers is decided by yakcc_find_modules' examples, and yakcc_get_module writes it into a JavaScript file that runs",
    async run(ctx) {
      // #2130 ask 5: a C library offered as a JavaScript one is. Its uint64_t is a bigint in the
      // emitted code, with the C value leaves it calls; the examples' numbers go in as BigInt.
      mkdirSync(join(project, "src-c64"), { recursive: true });
      writeFileSync(
        join(project, "src-c64", "pages.c"),
        "#include <stdint.h>\n/* The number of 4096-byte pages that hold a count of bytes, rounded up. */\nuint64_t pages_for_bytes(uint64_t bytes) { return (bytes + 4095) >> 12; }\n",
      );
      const shaved = yakcc(["shave", "src-c64/pages.c", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const file = join(project, "pages-run.mjs");
      try {
        const r = await mcpSession(ctx.mcpEntry, async (request) => {
          const body = (a) =>
            JSON.parse(a.result?.content?.map((c) => c.text ?? "").join("") || "{}");
          const found = body(
            await request(
              "tools/call",
              {
                name: "yakcc_find_modules",
                arguments: {
                  need: "The number of 4096-byte pages needed to hold a count of bytes, rounded up",
                  examples: [
                    { args: [1], returns: 1 },
                    { args: [4096], returns: 1 },
                    { args: [4097], returns: 2 },
                    { args: [0], returns: 0 },
                  ],
                },
              },
              240_000,
            ),
          );
          if (found.decision !== "reuse") return { found };
          const got = body(
            await request(
              "tools/call",
              {
                name: "yakcc_get_module",
                arguments: {
                  id: found.id,
                  into: "pages-run.mjs",
                  append:
                    "console.log(String(pages_for_bytes(8193n)), String(pages_for_bytes(2n ** 64n - 1n)));",
                },
              },
              240_000,
            ),
          );
          return { found, got };
        });
        if (r.found.decision !== "reuse")
          return {
            ok: false,
            detail: `decided ${r.found.decision ?? r.found.error}: ${(r.found.candidates ?? [])
              .slice(0, 3)
              .map((c) => `${c.id} ${c.examples?.passed}/${c.examples?.total}`)
              .join(", ")}`,
          };
        if (!r.got?.wrote) return { ok: false, detail: JSON.stringify(r.got).slice(0, 200) };
        const ran = run(process.execPath, [file]);
        // 8193 bytes are 3 pages; 2^64 - 1 wraps as uint64_t does: 4095 >> 12 = 0.
        return {
          ok: /\bpages_for_bytes$/.test(r.found.id) && ran.code === 0 && ran.out.trim() === "3 0",
          detail: `${r.found.id} decided; ${file.split("/").pop()} prints ${ran.out.trim() || tail(ran.out, 2)}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "find-c-memory-module",
    part: 2,
    issue: 2130,
    needs: ["mcp-starts", "init"],
    what: "A shaved C function that reads a buffer through a pointer is decided by yakcc_find_modules' string examples, and yakcc_get_module writes it, with ykBytes, into a JavaScript file that runs",
    async run(ctx) {
      // #2130 ask 5, step 2: a C function's (pointer, length) takes the need's strings through
      // the C memory (ykBytes), its size_t as BigInt.
      mkdirSync(join(project, "src-cbuf"), { recursive: true });
      writeFileSync(
        join(project, "src-cbuf", "vowels.c"),
        "#include <stddef.h>\n/* The number of vowels (a, e, i, o, u, either case) in a buffer of bytes. */\nsize_t count_vowels(const char *s, size_t n) {\n  size_t k = 0;\n  for (size_t i = 0; i < n; i++) {\n    char c = s[i] | 32;\n    if (c == 'a' || c == 'e' || c == 'i' || c == 'o' || c == 'u') k++;\n  }\n  return k;\n}\n",
      );
      const shaved = yakcc(["shave", "src-cbuf/vowels.c", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const file = join(project, "vowels-run.mjs");
      try {
        const r = await mcpSession(ctx.mcpEntry, async (request) => {
          const body = (a) =>
            JSON.parse(a.result?.content?.map((c) => c.text ?? "").join("") || "{}");
          const found = body(
            await request(
              "tools/call",
              {
                name: "yakcc_find_modules",
                arguments: {
                  need: "Count the vowels (a, e, i, o, u, upper or lower case) in a string",
                  examples: [
                    { args: ["hello"], returns: 2 },
                    { args: ["AEIOU xyz"], returns: 5 },
                    { args: ["rhythm"], returns: 0 },
                  ],
                },
              },
              240_000,
            ),
          );
          if (found.decision !== "reuse") return { found };
          const got = body(
            await request(
              "tools/call",
              {
                name: "yakcc_get_module",
                arguments: {
                  id: found.id,
                  into: "vowels-run.mjs",
                  append:
                    'const b = new TextEncoder().encode("Programming in C");\nconsole.log(String(count_vowels(ykBytes(b), BigInt(b.length))));',
                },
              },
              240_000,
            ),
          );
          return { found, got };
        });
        if (r.found.decision !== "reuse")
          return {
            ok: false,
            detail: `decided ${r.found.decision ?? r.found.error}: ${(r.found.candidates ?? [])
              .slice(0, 3)
              .map(
                (c) =>
                  `${c.id} ${c.examples?.passed}/${c.examples?.total} ${c.examples?.reason ?? ""}`,
              )
              .join(", ")}`,
          };
        const adapter = (r.found.candidates ?? []).find((c) => c.id === r.found.id)?.examples
          ?.adapter;
        if (!r.got?.wrote) return { ok: false, detail: JSON.stringify(r.got).slice(0, 200) };
        const ran = run(process.execPath, [file]);
        // o, a, i, i: 4 vowels.
        return {
          ok:
            /\bcount_vowels$/.test(r.found.id) &&
            /ykBytes/.test(adapter ?? "") &&
            ran.code === 0 &&
            ran.out.trim() === "4",
          detail: `${r.found.id} decided (${adapter ?? "no adapter"}); ${file.split("/").pop()} prints ${ran.out.trim() || tail(ran.out, 2)}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "commons-c-module",
    part: 2,
    issue: 2130,
    needs: ["mcp-starts"],
    what: "In a project with nothing shaved, a C library's function in a served registry (the commons) is decided by yakcc_find_modules' examples with its licence shown, and yakcc_get_module writes it into a file that runs",
    async run(ctx) {
      // The owner's decision on #2130: breadth lives in the commons, fetched on demand. A C
      // library shaved there with the licence its list gives is served as text that calls the C
      // value leaves; the client defines them, so the examples run and the file it writes runs.
      const src = join(scratch, "commons-c");
      mkdirSync(src, { recursive: true });
      writeFileSync(
        join(src, "align.c"),
        "#include <stdint.h>\n/* Round a size up to a multiple of a power-of-two alignment. */\nuint64_t align_up(uint64_t n, uint64_t a) { return (n + a - 1) & ~(a - 1); }\n",
      );
      const registry = join(scratch, "commons-c.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaved = yakcc(
        ["shave", join(src, "align.c"), "--licence", "Zlib", "--registry", registry, "--offline"],
        { cwd: src, timeout: 900_000 },
      );
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const empty = join(scratch, "commons-c-project");
      mkdirSync(empty, { recursive: true });
      try {
        const r = await whileServing(registry, (remote) =>
          mcpSession(
            {
              command: bin(),
              args: ["mcp"],
              env: { ...(ctx.mcpEntry.env ?? {}), YAKCC_REGISTRY_URL: remote },
            },
            async (request) => {
              const body = (a) =>
                JSON.parse(a.result?.content?.map((c) => c.text ?? "").join("") || "{}");
              const found = body(
                await request(
                  "tools/call",
                  {
                    name: "yakcc_find_modules",
                    arguments: {
                      need: "Round a size up to the next multiple of a power-of-two alignment",
                      examples: [
                        { args: [0, 8], returns: 0 },
                        { args: [1, 8], returns: 8 },
                        { args: [8, 8], returns: 8 },
                        { args: [13, 16], returns: 16 },
                      ],
                    },
                  },
                  240_000,
                ),
              );
              if (found.decision !== "reuse") return { found };
              const got = body(
                await request(
                  "tools/call",
                  {
                    name: "yakcc_get_module",
                    arguments: {
                      id: found.id,
                      into: "align-run.mjs",
                      append: "console.log(String(align_up(4097n, 4096n)));",
                    },
                  },
                  240_000,
                ),
              );
              return { found, got };
            },
            empty,
          ),
        );
        if (r.found.decision !== "reuse")
          return {
            ok: false,
            detail: `decided ${r.found.decision ?? r.found.error}: ${(r.found.candidates ?? [])
              .slice(0, 3)
              .map((c) => `${c.id} ${c.examples?.passed ?? c.examples?.reason}`)
              .join(", ")}`,
          };
        const licence = r.found.candidates?.find((c) => c.id === r.found.id)?.licence;
        if (!r.got?.wrote) return { ok: false, detail: JSON.stringify(r.got).slice(0, 200) };
        const ran = run(process.execPath, [join(empty, "align-run.mjs")]);
        return {
          ok:
            /#align_up$/.test(r.found.id) &&
            licence === "Zlib" &&
            r.got.licence === "Zlib" &&
            ran.code === 0 &&
            ran.out.trim() === "8192",
          detail: `${r.found.id} decided, licence ${licence}; align-run.mjs prints ${ran.out.trim() || tail(ran.out, 2)}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "commons-c-memory-module",
    part: 2,
    issue: 2130,
    needs: ["mcp-starts"],
    what: "In a project with nothing shaved, a served C library's function that reads memory (a pointer and a length) is decided by yakcc_find_modules' string examples, and yakcc_get_module writes it, with ykBytes, into a file that runs",
    async run(ctx) {
      // #2130 ask 5: the catalog's text for a C root holds no statics or memory. The shave stores
      // each unit's roots as one module file, emitted to TypeScript, with the package's behavior;
      // the commons serves it, and the client runs and writes the root from it.
      const src = join(scratch, "commons-cmem");
      mkdirSync(src, { recursive: true });
      writeFileSync(
        join(src, "levels.c"),
        '#include <stddef.h>\nstatic const char *const names[4] = {"none", "low", "medium", "high"};\n/* The name of a level from 0 to 3, or "unknown". */\nconst char *level_name(int level) { return level >= 0 && level < 4 ? names[level] : "unknown"; }\n/* The number of vowels (a, e, i, o, u, either case) in a buffer of bytes. */\nsize_t count_vowels(const char *s, size_t n) {\n  size_t k = 0;\n  for (size_t i = 0; i < n; i++) {\n    char c = s[i] | 32;\n    if (c == \'a\' || c == \'e\' || c == \'i\' || c == \'o\' || c == \'u\') k++;\n  }\n  return k;\n}\n',
      );
      const registry = join(scratch, "commons-cmem.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaved = yakcc(
        ["shave", join(src, "levels.c"), "--licence", "Zlib", "--registry", registry, "--offline"],
        { cwd: src, timeout: 900_000 },
      );
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const empty = join(scratch, "commons-cmem-project");
      mkdirSync(empty, { recursive: true });
      try {
        const r = await whileServing(registry, (remote) =>
          mcpSession(
            {
              command: bin(),
              args: ["mcp"],
              env: { ...(ctx.mcpEntry.env ?? {}), YAKCC_REGISTRY_URL: remote },
            },
            async (request) => {
              const body = (a) =>
                JSON.parse(a.result?.content?.map((c) => c.text ?? "").join("") || "{}");
              const found = body(
                await request(
                  "tools/call",
                  {
                    name: "yakcc_find_modules",
                    arguments: {
                      need: "Count the vowels (a, e, i, o, u, upper or lower case) in a string",
                      examples: [
                        { args: ["hello"], returns: 2 },
                        { args: ["AEIOU xyz"], returns: 5 },
                        { args: ["rhythm"], returns: 0 },
                      ],
                    },
                  },
                  240_000,
                ),
              );
              if (found.decision !== "reuse") return { found };
              const got = body(
                await request(
                  "tools/call",
                  {
                    name: "yakcc_get_module",
                    arguments: {
                      id: found.id,
                      into: "vowels-run.mjs",
                      append:
                        'const b = new TextEncoder().encode("Programming in C");\nconsole.log(String(count_vowels(ykBytes(b), BigInt(b.length))));',
                    },
                  },
                  240_000,
                ),
              );
              return { found, got };
            },
            empty,
          ),
        );
        if (r.found.decision !== "reuse")
          return {
            ok: false,
            detail: `decided ${r.found.decision ?? r.found.error}: ${(r.found.candidates ?? [])
              .slice(0, 3)
              .map((c) => `${c.id} ${c.examples?.passed ?? c.examples?.reason}`)
              .join(", ")}`,
          };
        if (!r.got?.wrote) return { ok: false, detail: JSON.stringify(r.got).slice(0, 200) };
        const ran = run(process.execPath, [join(empty, "vowels-run.mjs")]);
        // o, a, i, i: 4 vowels.
        return {
          ok: /#count_vowels$/.test(r.found.id) && ran.code === 0 && ran.out.trim() === "4",
          detail: `${r.found.id} decided; vowels-run.mjs prints ${ran.out.trim() || tail(ran.out, 2)}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "what-leaves",
    part: 2,
    issue: 2960,
    needs: ["mcp-starts"],
    what: "In a global project with nothing seeded, a session on the tools init serves (`yakcc_lookup`, `yakcc_get_module`) sends no need text and no example value: every request is a kind init's notice names (the commons' `/v1/roots` and `/v1/behavior` reads, telemetry to the endpoint it names), and the notice says a lookup's need and examples stay on the machine (#2960 row 7)",
    async run() {
      // Words no yakcc code or catalog holds, so any request that carries one carries the session's.
      const NEED = "quuxfrobnicate a zorbleprefixed duration string into minutes";
      const ARG = "ZQX7781QARG";
      const RET = "RTN9931RRET";
      const SAID = [NEED, "quuxfrobnicate", ARG, RET];
      return withListener("what-leaves", async ({ url, seen, bodies }) => {
        const dir = join(scratch, "what-leaves");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
        const env = {
          YAKCC_COMMONS_URL: url,
          YAKCC_REGISTRY_URL: url,
          YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
          YAKCC_TELEMETRY_DISABLED: "",
        };
        const i = run(bin(), ["init", "--no-seed", "--skip-hooks"], { cwd: dir, env });
        if (i.code !== 0) return { ok: false, detail: `init exited ${i.code}: ${tail(i.out, 2)}` };
        const notice = i.out.replace(/\s+/g, " ");
        const says = [
          "A lookup's need and examples stay on this machine",
          `telemetry, from the hooks and the MCP server, to ${url}/v1/telemetry/ingest`,
          "never a need, an example, a prompt, code or a path",
        ].filter((s) => !notice.includes(s));
        if (says.length > 0)
          return { ok: false, detail: `init's notice does not say: ${says.join("; ")}` };
        // The server init wrote into the gate project's .mcp.json, with no YAKCC_MCP_TOOLS: the
        // surface a user gets (ctx.mcpEntry serves every tool). It runs from this step's project,
        // so this project's mode is the one read. (`init --skip-hooks` writes no .mcp.json here.)
        const entry = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers
          ?.yakcc;
        if (entry === undefined) return { ok: false, detail: ".mcp.json has no yakcc server" };
        const tools = await mcpSession(
          {
            ...entry,
            env: { ...(entry.env ?? {}), ...env, CLAUDE_CODE_SESSION_ID: "ship-gate-what-leaves" },
          },
          async (request) => {
            const listed = await request("tools/list", {});
            await request(
              "tools/call",
              {
                name: "yakcc_lookup",
                arguments: {
                  need: NEED,
                  examples: [
                    { args: [ARG], returns: RET },
                    { args: [`${ARG}2`], returns: `${RET}2` },
                  ],
                },
              },
              240_000,
            );
            await request(
              "tools/call",
              { name: "yakcc_get_module", arguments: { id: "pure-math@1.0.0/index.js#sumOf" } },
              120_000,
            );
            return (listed.result?.tools ?? []).map((t) => t.name);
          },
          dir,
        );
        // Telemetry batches every 2 s and flushes at exit; the session has ended.
        await new Promise((r) => setTimeout(r, 3_000));
        const requests = seen();
        const sent = [...requests, ...bodies()].join("\n");
        const named = [
          /^GET \/v1\/roots(\?|$)/,
          /^GET \/v1\/behavior\?/,
          /^POST \/v1\/telemetry\/ingest$/,
        ];
        const unnamed = requests.filter((q) => !named.some((n) => n.test(q)));
        const leaked = SAID.filter((s) => sent.includes(s));
        const problems = [
          tools.join(",") !== "yakcc_get_module,yakcc_lookup" &&
            tools.slice().sort().join(",") !== "yakcc_get_module,yakcc_lookup" &&
            `the server offers ${tools.join(", ")}, not the two tools the notice is about`,
          leaked.length > 0 && `sent off the machine: ${leaked.join(", ")}`,
          unnamed.length > 0 &&
            `requests the notice does not name: ${[...new Set(unnamed)].join(", ")}`,
          !requests.some((q) => q.startsWith("POST /v1/telemetry/ingest")) &&
            "no telemetry arrived, so the check saw no traffic to test",
        ].filter(Boolean);
        return problems.length > 0
          ? { ok: false, detail: problems.join("; ") }
          : {
              ok: true,
              detail: `${requests.length} requests (${[...new Set(requests.map((q) => q.split("?")[0]))].join(", ")}), none carrying the need or an example; the notice says so`,
            };
      });
    },
  },
  {
    id: "resolve-local-first",
    part: 2,
    issue: 2960,
    needs: ["mcp-starts"],
    what: "In a global project, `yakcc_resolve` (served by YAKCC_MCP_TOOLS=all) sends nothing when the registry here has candidates, answering local_only, and sends its query to the commons' search only when it has none, as init's notice says (the steward, #1667 01-02 06:35)",
    async run(ctx) {
      // A need the pack holds nothing close to: its local answer is a list of weak candidates, not an
      // auto-accept. An auto-accept never asked the commons; a candidate list asked it until the
      // ruling, so that is the answer this step reads.
      const TITLE = "turn a weather report into a short sentence about a city's afternoon";
      // Each project is global (the default) with the commons and the registry at a listener; one
      // holds the gate project's registry (seeded), the other nothing.
      const once = (name, withRegistry) =>
        withListener(`resolve-${name}`, async ({ url, seen }) => {
          const dir = join(scratch, `resolve-local-first-${name}`);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
          const env = {
            YAKCC_COMMONS_URL: url,
            YAKCC_REGISTRY_URL: url,
            YAKCC_TELEMETRY_DISABLED: "1",
          };
          const i = run(bin(), ["init", "--no-seed", "--skip-hooks"], { cwd: dir, env });
          if (i.code !== 0) return { failed: `init exited ${i.code}: ${tail(i.out, 2)}` };
          if (withRegistry)
            for (const f of ["registry.sqlite", "registry.sqlite-wal", "registry.sqlite-shm"])
              if (existsSync(join(project, ".yakcc", f)))
                copyFileSync(join(project, ".yakcc", f), join(dir, ".yakcc", f));
          const answer = await mcpSession(
            { ...ctx.mcpEntry, env: { ...(ctx.mcpEntry.env ?? {}), ...env } },
            async (request) =>
              request(
                "tools/call",
                { name: "yakcc_resolve", arguments: { intent: { title: TITLE } } },
                240_000,
              ),
            dir,
          );
          const text = answer.result?.content?.map((c) => c.text ?? "").join("") ?? "";
          let r = {};
          try {
            r = JSON.parse(text);
          } catch {}
          return {
            source: r.source,
            tier: r.confidence_tier,
            n: r.candidates?.length ?? 0,
            requests: seen(),
            text,
          };
        });
      try {
        const here = await once("here", true);
        const none = await once("none", false);
        const searches = (x) => (x.requests ?? []).filter((q) => q.startsWith("GET /v1/search?"));
        const problems = [
          here.failed && `with candidates: ${here.failed}`,
          none.failed && `with none: ${none.failed}`,
          !here.failed &&
            here.n === 0 &&
            `the copied registry gave no candidate (${here.text.slice(0, 160)})`,
          !here.failed &&
            here.tier !== "candidate_list" &&
            `with candidates it answered ${here.tier}, not a candidate list, so the rule was not tested`,
          !here.failed &&
            here.source !== "local_only" &&
            `with candidates it answered source ${here.source}`,
          !here.failed &&
            (here.requests ?? []).length > 0 &&
            `with candidates it sent ${[...new Set(here.requests)].join(", ")}`,
          !none.failed &&
            searches(none).length === 0 &&
            `with none it sent no search (${[...new Set(none.requests ?? [])].join(", ") || "no request"}), so the listener saw nothing to compare`,
        ].filter(Boolean);
        return problems.length > 0
          ? { ok: false, detail: problems.join("; ") }
          : {
              ok: true,
              detail: `with ${here.n} candidates here (a candidate list): local_only, 0 requests; with none: ${searches(none).length} search (${searches(none)[0]?.slice(0, 60)}…)`,
            };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "funnel-events",
    part: 2,
    issue: 2029,
    needs: ["mcp-starts", "shave-ts"],
    what: "A scripted MCP session records its funnel events on this machine, and in a global project sends version-3 envelopes with no need text, source or path, each naming the CLI's version",
    async run(ctx) {
      // DEC-FIELD-FEEDBACK-001: a search that decides the shaved clamp, then its fetch.
      const NEED = "Clamp a number into the closed range between a low and a high bound";
      const calls = async (request) => {
        const found = await request(
          "tools/call",
          {
            name: "yakcc_find_modules",
            arguments: {
              need: NEED,
              examples: [
                { args: [5, 0, 3], returns: 3 },
                { args: [-1, 0, 3], returns: 0 },
                { args: [2, 0, 3], returns: 2 },
              ],
            },
          },
          240_000,
        );
        const r = JSON.parse(found.result?.content?.map((c) => c.text ?? "").join("") || "{}");
        // In the full gate, earlier steps store other clamps that pass too (improve-from-duplicates,
        // specialize), so the search may decide ambiguous: then the first passing candidate is
        // fetched. Which module wins is not this step's question.
        const pick =
          r.decision === "reuse"
            ? r.id
            : r.decision === "ambiguous"
              ? r.candidates?.find((c) => c.examples?.passed === c.examples?.total)?.id
              : undefined;
        if (pick)
          await request(
            "tools/call",
            { name: "yakcc_get_module", arguments: { id: pick } },
            120_000,
          );
        return r;
      };
      const forbidden = [NEED, "clampToRange", "clamp.ts", project];
      const leaks = (text) => forbidden.filter((f) => text.includes(f));
      const kindsIn = (envelopes) => envelopes.flatMap((e) => (e.events ?? []).map((v) => v.kind));
      const badFrame = (e) =>
        e.schemaVersion !== 3 ||
        typeof e.sessionId !== "string" ||
        typeof e.context !== "object" ||
        !Array.isArray(e.events) ||
        e.events.some((v) => typeof v.t !== "number" || typeof v.kind !== "string");
      const want = ["session.start", "search", "fetch"];
      try {
        // 1. Local (the project's own mode): recorded on this machine, nothing sent.
        const localDir = join(scratch, "funnel-local");
        // Claude Code gives the MCP server its session id (CLAUDE_CODE_SESSION_ID) and each hook
        // the same id in its payload: both recorders file under it, so a session's events join.
        const JOIN = "ship-gate-join-2029";
        const decided = await mcpSession(
          {
            ...ctx.mcpEntry,
            env: {
              ...(ctx.mcpEntry.env ?? {}),
              YAKCC_TELEMETRY_DIR: localDir,
              CLAUDE_CODE_SESSION_ID: JOIN,
            },
          },
          calls,
        );
        const ended = run(bin(), ["hook-end"], {
          cwd: project,
          env: { YAKCC_TELEMETRY_DIR: localDir },
          input: JSON.stringify({ session_id: JOIN, reason: "exit" }),
          timeout: 60_000,
        });
        if (ended.code !== 0) return { ok: false, detail: `hook-end exited ${ended.code}` };
        if (decided.decision !== "reuse" && decided.decision !== "ambiguous")
          return { ok: false, detail: `the search decided ${decided.decision ?? decided.error}` };
        const files = existsSync(join(localDir, "funnel"))
          ? readdirSync(join(localDir, "funnel"))
          : [];
        const local = files.flatMap((f) =>
          readFileSync(join(localDir, "funnel", f), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l)),
        );
        const localKinds = kindsIn(local);
        const search = local.flatMap((e) => e.events).find((v) => v.kind === "search");
        const localText = files
          .map((f) => readFileSync(join(localDir, "funnel", f), "utf8"))
          .join("");
        if (!want.every((k) => localKinds.includes(k)))
          return { ok: false, detail: `local events: ${localKinds.join(", ") || "none"}` };
        // The tool events and the hook's session.end, in one session's file.
        const joined = new Set(local.map((e) => e.sessionId));
        if (
          files.length !== 1 ||
          joined.size !== 1 ||
          !joined.has(JOIN) ||
          !localKinds.includes("session.end")
        )
          return {
            ok: false,
            detail: `sessions: ${[...joined].join(", ")} in ${files.length} file(s); kinds ${localKinds.join(", ")}`,
          };
        if (local.some(badFrame))
          return { ok: false, detail: "a local line is not a version-3 envelope" };
        if (local[0].context?.client?.name !== "yakcc-ship-gate")
          return { ok: false, detail: `context: ${JSON.stringify(local[0].context)}` };
        // A decided root shaved from the project's own code is `own: true`, never its id.
        if (
          search.decision !== decided.decision ||
          search.root !== undefined ||
          (decided.decision === "reuse" && search.own !== true)
        )
          return { ok: false, detail: `search event: ${JSON.stringify(search)}` };
        if (leaks(localText).length > 0)
          return { ok: false, detail: `the local file holds: ${leaks(localText).join(", ")}` };
        // One version, the CLI's (#2457's fix found on the way: hook events once carried
        // hooks-base's own package version while the server's carried the CLI's).
        const cliVersion = JSON.parse(
          readFileSync(join(project, "node_modules", "@yakcc", "cli", "package.json"), "utf8"),
        ).version;
        const otherVersion = (envelopes) =>
          envelopes.map((e) => e.source?.cliVersion).filter((v) => v !== cliVersion);
        if (otherVersion(local).length > 0)
          return {
            ok: false,
            detail: `local envelopes name ${[...new Set(otherVersion(local))].join(", ")}, not the CLI's ${cliVersion}`,
          };
        // 2. Global: the same session, sent to a listener as version-3 envelopes of wire fields.
        const globalDir = join(scratch, "funnel-global");
        mkdirSync(globalDir, { recursive: true });
        writeFileSync(join(globalDir, ".yakccrc.json"), JSON.stringify({ mode: "global" }));
        return await withListener("funnel-global", async ({ url, bodies }) => {
          // The project's own binary: npx in a directory with no install would fetch the
          // published CLI instead.
          await mcpSession(
            {
              command: bin(),
              args: ["mcp"],
              env: {
                ...(ctx.mcpEntry.env ?? {}),
                YAKCC_REGISTRY_PATH: join(project, ".yakcc", "registry.sqlite"),
                YAKCC_TELEMETRY_DIR: join(globalDir, "telemetry"),
                YAKCC_TELEMETRY_DISABLED: "",
                YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
              },
            },
            calls,
            globalDir,
          );
          const sent = bodies()
            .map((b) => JSON.parse(b))
            .filter((e) => e.schemaVersion === 3);
          const sentKinds = kindsIn(sent);
          const sentText = bodies().join("\n");
          if (!want.every((k) => sentKinds.includes(k)))
            return { ok: false, detail: `sent events: ${sentKinds.join(", ") || "none"}` };
          if (sent.some(badFrame)) return { ok: false, detail: "a sent envelope is malformed" };
          if (otherVersion(sent).length > 0)
            return {
              ok: false,
              detail: `sent envelopes name ${[...new Set(otherVersion(sent))].join(", ")}, not the CLI's ${cliVersion}`,
            };
          if (leaks(sentText).length > 0)
            return { ok: false, detail: `what was sent holds: ${leaks(sentText).join(", ")}` };
          return {
            ok: true,
            detail: `local: ${localKinds.join(" → ")}; global: ${sent.length} envelope(s), ${sentKinds.join(" → ")}; every envelope names the CLI's ${cliVersion}`,
          };
        });
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "kept-after-fetch",
    part: 2,
    issue: 2031,
    needs: ["mcp-starts", "shave-ts"],
    what: "At the end of a session, `yakcc hook-end` records what became of each module fetched into a file: one kept and called, one discarded, with no path or source",
    async run(ctx) {
      // #2031: a fetch is not a reuse. Two fetches of the shaved clamp into files of a fresh
      // project; one is called, the other file is replaced before the session ends.
      const dir = join(scratch, "kept");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, ".yakccrc.json"), JSON.stringify({ mode: "local" }));
      const telemetry = join(dir, "telemetry");
      const env = {
        ...(ctx.mcpEntry.env ?? {}),
        YAKCC_REGISTRY_PATH: join(project, ".yakcc", "registry.sqlite"),
        YAKCC_TELEMETRY_DIR: telemetry,
      };
      try {
        const picked = await mcpSession(
          { command: bin(), args: ["mcp"], env },
          async (request) => {
            const found = await request(
              "tools/call",
              {
                name: "yakcc_find_modules",
                arguments: {
                  need: "Clamp a number into the closed range between a low and a high bound",
                  examples: [
                    { args: [5, 0, 3], returns: 3 },
                    { args: [-1, 0, 3], returns: 0 },
                    { args: [2, 0, 3], returns: 2 },
                  ],
                },
              },
              240_000,
            );
            const r = JSON.parse(found.result?.content?.map((c) => c.text ?? "").join("") || "{}");
            // Which clamp wins is not this step's question (see funnel-events).
            const id =
              r.decision === "reuse"
                ? r.id
                : r.candidates?.find((c) => c.examples?.passed === c.examples?.total)?.id;
            if (!id) return { error: `the search decided ${r.decision ?? r.error}` };
            const fetch = async (into, append) => {
              const g = await request(
                "tools/call",
                {
                  name: "yakcc_get_module",
                  arguments: { id, into, ...(append ? { append } : {}) },
                },
                120_000,
              );
              return JSON.parse(g.result?.content?.map((c) => c.text ?? "").join("") || "{}");
            };
            const kept = await fetch("src/kept.ts");
            if (!kept.defines)
              return { error: `get_module: ${JSON.stringify(kept).slice(0, 200)}` };
            await fetch("src/kept.ts", `export const r = ${kept.defines}(5, 0, 3);`);
            await fetch("src/dropped.ts");
            // The model's own version replaces the second before the session ends.
            writeFileSync(join(dir, "src", "dropped.ts"), "export const lim = (x: number) => x;\n");
            return { id, name: kept.defines };
          },
          dir,
        );
        if (picked.error) return { ok: false, detail: picked.error };
        const transcript = join(dir, "transcript.jsonl");
        writeFileSync(
          transcript,
          ["src/kept.ts", "src/dropped.ts"]
            .map((into) =>
              JSON.stringify({
                type: "assistant",
                message: {
                  content: [
                    {
                      type: "tool_use",
                      name: "mcp__yakcc__yakcc_get_module",
                      input: { id: picked.id, into },
                    },
                  ],
                },
              }),
            )
            .join("\n"),
        );
        const ended = yakcc(["hook-end"], {
          cwd: dir,
          env: { YAKCC_TELEMETRY_DIR: telemetry },
          input: JSON.stringify({ transcript_path: transcript, cwd: dir }),
        });
        if (ended.code !== 0) return { ok: false, detail: `hook-end exited ${ended.code}` };
        const outlived = sessionOutlived
          ? "; the server outlived its SIGTERM by 10 s and was killed"
          : "";
        const funnel = join(telemetry, "funnel");
        const text = (existsSync(funnel) ? readdirSync(funnel) : [])
          .map((f) => readFileSync(join(funnel, f), "utf8"))
          .join("\n");
        const events = text
          .split("\n")
          .filter(Boolean)
          .flatMap((l) => JSON.parse(l).events ?? []);
        const kept = events.filter((e) => e.kind === "kept");
        const end = events.find((e) => e.kind === "session.end");
        const says = kept.map((k) => `${k.verdict}${k.called ? ", called" : ""}`).sort();
        if (says.join("; ") !== "gone; unchanged, called")
          return { ok: false, detail: `kept: ${says.join("; ") || "none"}${outlived}` };
        if (end?.fetched !== 2)
          return { ok: false, detail: `session.end: ${JSON.stringify(end ?? null)}` };
        const leaked = ["src/kept.ts", "dropped.ts", dir, picked.name].filter((f) =>
          text.includes(f),
        );
        if (leaked.length > 0) return { ok: false, detail: `recorded: ${leaked.join(", ")}` };
        return { ok: true, detail: `kept: ${says.join("; ")}; session.end fetched 2` };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "stats-funnel",
    part: 2,
    issue: 2032,
    needs: ["funnel-events", "kept-after-fetch"],
    what: "`yakcc stats --funnel` reads the funnel events the scripted session recorded on this machine and reports its north stars, the same computation the lab benchmarks report",
    async run() {
      // The session funnel-events recorded in the project's local mode: one search, one fetch.
      const env = { YAKCC_TELEMETRY_DIR: join(scratch, "funnel-local") };
      const r = yakcc(["stats", "--funnel", "--json"], { env });
      if (r.code !== 0) return { ok: false, detail: tail(r.out) };
      let j;
      try {
        j = JSON.parse(r.stdout);
      } catch {
        return { ok: false, detail: `not JSON: ${tail(r.stdout)}` };
      }
      const report = j.groups?.[0]?.report;
      const m = report?.metrics ?? {};
      const searched = m["reuse.decided-per-search"];
      const fetched = m["cheaper.fetched-per-request"];
      if (report === undefined || report.sessions < 1 || searched?.den < 1)
        return { ok: false, detail: `report: ${JSON.stringify(report ?? j).slice(0, 300)}` };
      // The search decided (reuse or ambiguous), and its request ended in a fetch. Every clamp it
      // can fetch was shaved from this project's own src/clamp.ts, so the fetch is a self-fetch: in
      // no reuse rate and reported beside it (the steward's ruling 3, #1667 12-23 14:40).
      if (fetched?.num !== 0 || fetched?.den < 1)
        return { ok: false, detail: `fetched per request: ${JSON.stringify(fetched)}` };
      if (!(report.own?.fetched >= 1))
        return { ok: false, detail: `own: ${JSON.stringify(report.own)}` };
      // kept-after-fetch's sessions: two modules fetched into files, one kept and called, one
      // discarded by the end, as the SessionEnd hook settles them.
      const k = yakcc(["stats", "--funnel", "--json"], {
        env: { YAKCC_TELEMETRY_DIR: join(scratch, "kept", "telemetry") },
      });
      if (k.code !== 0) return { ok: false, detail: tail(k.out) };
      const kr = JSON.parse(k.stdout).groups?.[0]?.report;
      const keptFetch = kr?.metrics?.["cheaper.kept-per-fetch"];
      // Both modules are this gate project's own shaved clamps (ids with no version), so both
      // settle beside the rate, not in it (ruling 3, #1667 12-23 14:40): three get_module calls (into
      // kept.ts, its append, into dropped.ts), one module kept, and kept per fetch has nothing to count.
      if (kr?.own?.fetched !== 3 || kr?.own?.kept !== 1 || keptFetch?.den !== 0)
        return {
          ok: false,
          detail: `own ${JSON.stringify(kr?.own)}; kept per fetch ${JSON.stringify(keptFetch)}`,
        };
      const human = yakcc(["stats", "--funnel", "--by", "client"], { env });
      if (human.code !== 0 || !human.stdout.includes("client: yakcc-ship-gate"))
        return { ok: false, detail: tail(human.out) };
      return {
        ok: true,
        detail: `sessions ${report.sessions}; decided ${searched.num}/${searched.den}; fetched per request ${fetched.num}/${fetched.den} (own fetched ${report.own.fetched}); own kept ${kr.own.kept} of ${kr.own.fetched}`,
      };
    },
  },
  {
    id: "commons-modules-run",
    part: 2,
    issue: 1885,
    needs: ["mcp-starts"],
    what: "In a project with nothing shaved, yakcc_find_modules runs a served registry's semver against the examples and decides",
    async run(ctx) {
      // semver, shaved into a registry that is then served: what the commons holds for a package.
      const src = join(scratch, "commons-semver");
      mkdirSync(src, { recursive: true });
      const got = run("npm", ["install", "--no-audit", "--no-fund", "semver@7.7.4"], {
        cwd: src,
        timeout: 300_000,
      });
      if (got.code !== 0) return { ok: false, detail: `npm install semver: ${tail(got.out, 2)}` };
      const registry = join(scratch, "commons-semver.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaved = yakcc(["shave", join(src, "node_modules", "semver"), "--registry", registry], {
        cwd: src,
        timeout: 900_000,
      });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const empty = join(scratch, "commons-empty-project");
      mkdirSync(empty, { recursive: true });
      try {
        const answer = await whileServing(registry, (remote) =>
          // The installed binary: `npx @yakcc/cli` in a directory without it would fetch the
          // published one, not the package under test.
          mcpSession(
            {
              command: bin(),
              args: ["mcp"],
              env: { ...(ctx.mcpEntry.env ?? {}), YAKCC_REGISTRY_URL: remote },
            },
            (request) =>
              request(
                "tools/call",
                {
                  name: "yakcc_find_modules",
                  arguments: {
                    need: "Compare two semantic version strings and tell which is greater, following semver precedence rules",
                    examples: [
                      { args: ["1.2.3", "1.10.0"], returns: -1 },
                      { args: ["2.0.0", "2.0.0"], returns: 0 },
                    ],
                  },
                },
                240_000,
              ),
            empty,
          ),
        );
        const text = answer.result?.content?.map((c) => c.text ?? "").join("") ?? "";
        const r = JSON.parse(text || "{}");
        ctx.commonsDecision = r;
        const blocked = (r.candidates ?? []).filter((c) => c.examples?.executable !== true);
        return {
          ok: (r.candidates ?? []).length > 0 && blocked.length === 0 && r.decision === "reuse",
          detail:
            blocked.length > 0
              ? `${blocked.length} not run: ${blocked[0].examples?.reason ?? "?"}`
              : `decision ${r.decision ?? r.error}: ${r.id ?? r.message ?? r.why ?? ""}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "commons-modules-decide",
    part: 2,
    issue: 1885,
    needs: ["commons-modules-run"],
    what: "That decision is semver's compare, the function the need describes, not a wrapper of it",
    async run(ctx) {
      const r = ctx.commonsDecision ?? {};
      return { ok: /#compare$/.test(r.id ?? ""), detail: `decided ${r.id ?? r.decision}` };
    },
  },
  {
    id: "commons-modules-inner",
    part: 2,
    issue: 2024,
    needs: ["mcp-starts"],
    what: "yakcc_find_modules decides ms's inner parse, the least function that does a short duration, says the package does not export it, and yakcc_get_module writes it so it runs",
    async run(ctx) {
      // ms exports one function that formats and parses; its inner parse alone does the need.
      const src = join(scratch, "commons-ms");
      mkdirSync(src, { recursive: true });
      const got = run("npm", ["install", "--no-audit", "--no-fund", "ms@2.1.3"], {
        cwd: src,
        timeout: 300_000,
      });
      if (got.code !== 0) return { ok: false, detail: `npm install ms: ${tail(got.out, 2)}` };
      const registry = join(scratch, "commons-ms.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaved = yakcc(["shave", join(src, "node_modules", "ms"), "--registry", registry], {
        cwd: src,
        timeout: 900_000,
      });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const empty = join(scratch, "commons-ms-project");
      mkdirSync(empty, { recursive: true });
      try {
        const [found, wrote] = await whileServing(registry, (remote) =>
          mcpSession(
            {
              command: bin(),
              args: ["mcp"],
              env: { ...(ctx.mcpEntry.env ?? {}), YAKCC_REGISTRY_URL: remote },
            },
            async (request) => {
              const found = await request(
                "tools/call",
                {
                  name: "yakcc_find_modules",
                  arguments: {
                    need: "The number of milliseconds in a short duration string such as 2s or 5ms",
                    examples: [
                      { args: ["2s"], returns: 2000 },
                      { args: ["5ms"], returns: 5 },
                    ],
                  },
                },
                240_000,
              );
              const r = JSON.parse(
                found.result?.content?.map((c) => c.text ?? "").join("") || "{}",
              );
              if (r.decision !== "reuse") return [r, null];
              const wrote = await request(
                "tools/call",
                {
                  name: "yakcc_get_module",
                  arguments: {
                    id: r.id,
                    into: "duration.js",
                    append: `console.log(${r.id.split("#").pop()}("2s"));`,
                  },
                },
                240_000,
              );
              return [r, wrote];
            },
            empty,
          ),
        );
        if (found.decision !== "reuse" || !/#parse$/.test(found.id ?? ""))
          return { ok: false, detail: `decided ${found.id ?? found.decision ?? found.error}` };
        if (!/public entry/.test(found.inner ?? ""))
          return { ok: false, detail: `${found.id}: no note that the package does not export it` };
        const w = JSON.parse(wrote?.result?.content?.map((c) => c.text ?? "").join("") || "{}");
        if (!w.wrote) return { ok: false, detail: `get_module: ${w.message ?? JSON.stringify(w)}` };
        const ran = run("node", ["duration.js"], { cwd: empty, timeout: 60_000 });
        return {
          ok: ran.code === 0 && ran.stdout.trim() === "2000",
          detail: `decided ${found.id}; duration.js printed ${tail(ran.out, 1)}`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "shave-c",
    part: 1,
    issue: 1652,
    needs: ["init"],
    what: "`yakcc shave` stores a C function as an atom",
    async run() {
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "src", "adler.c"), SOURCE_C);
      const r = yakcc(["shave", "src/adler.c"], { timeout: 900_000 });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 3) };
      const q = yakcc(["query", "--atoms", "adler-32 checksum of a byte buffer", "--top", "5"], {
        timeout: 600_000,
      });
      return { ok: /adler/i.test(q.out), detail: tail(q.out, 3) };
    },
  },
  {
    id: "shave-runtime",
    reads: [
      "packages/duc/",
      "packages/shave/",
      "packages/cli/",
      "packages/registry/",
      "packages/ir/",
    ],
    part: 1,
    issue: 2150,
    needs: ["init"],
    what: "`yakcc shave` stores every function of the native runtime's own C source, refusing none, at least 200 of them reproducing the native original",
    async run() {
      if (run("clang", ["--version"]).code !== 0) return { skipped: "clang is not on the PATH" };
      // The runtime as the package ships it, copied into the project: the source a native build
      // compiles today.
      const from = join(project, "node_modules", "@yakcc", "cli", "runtime");
      const to = join(project, "rt");
      mkdirSync(to, { recursive: true });
      for (const f of readdirSync(from)) copyFileSync(join(from, f), join(to, f));
      // Into a registry of its own: about a thousand blocks, which the steps that read the
      // project's registry as "the seed and a few atoms" (init-mirror's peer) are not about.
      const r = yakcc(["shave", "rt/yk.c", "--registry", join(scratch, "runtime.sqlite")], {
        timeout: 900_000,
      });
      const m = /functions: (\d+) seen, (\d+) raised, (\d+) stored, (\d+) refused/.exec(r.out);
      if (r.code !== 0 || m === null) return { ok: false, detail: tail(r.out, 3) };
      const [seen, , stored, refused] = m.slice(1).map(Number);
      // (260 on 2026-12-16: the bar leaves room for a slow runner, where a call that takes more
      // than its second is no vector.)
      const confirmed = Number(
        /evidence: (\d+) reproduce the native original/.exec(r.out)?.[1] ?? 0,
      );
      return {
        ok: refused === 0 && stored >= seen && seen > 700 && confirmed >= 200,
        detail: `${seen} seen, ${stored} stored, ${refused} refused, ${confirmed} reproduce native`,
      };
    },
  },
  {
    id: "shave-c-libc-evidence",
    part: 1,
    issue: 1652,
    needs: ["init"],
    what: "`yakcc shave` of C calling the C library stores its functions with evidence",
    async run() {
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "src", "prefix.c"), SOURCE_C_LIBC);
      const r = yakcc(["shave", "src/prefix.c"], { timeout: 900_000 });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 3) };
      const line = r.out.split("\n").find((l) => /evidence:/.test(l)) ?? "";
      return { ok: /evidence: 2 reproduce/.test(line), detail: line.trim() || tail(r.out, 3) };
    },
  },
  {
    id: "shave-c-budget",
    reads: [
      "packages/duc/",
      "packages/shave/",
      "packages/cli/",
      "packages/registry/",
      "packages/ir/",
    ],
    part: 1,
    issue: 1652,
    needs: ["init"],
    what: "`yakcc shave` of llhttp.c (64 functions), under `--max-old-space-size=4096` as the release notes advise for C (#2764), finishes inside 300 s, every function stored",
    async run() {
      // The bar stated on #1652: Node's vendored llhttp.c, through a compilation database, into an
      // empty registry, offline, in under 300 s. The step stops the shave at the bar.
      const BUDGET_MS = 300_000;
      const from = join(REPO, "packages", "duc", "vendor", "node", "deps", "llhttp");
      const dir = join(project, "llhttp");
      mkdirSync(join(dir, "src"), { recursive: true });
      mkdirSync(join(dir, "include"), { recursive: true });
      copyFileSync(join(from, "src", "llhttp.c"), join(dir, "src", "llhttp.c"));
      copyFileSync(join(from, "include", "llhttp.h"), join(dir, "include", "llhttp.h"));
      const file = join(dir, "src", "llhttp.c");
      writeFileSync(
        join(dir, "compile_commands.json"),
        JSON.stringify([
          { directory: dir, file, arguments: ["clang", `-I${join(dir, "include")}`, "-c", file] },
        ]),
      );
      const registry = join(scratch, "budget.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const started = Date.now();
      // Under the heap limit the release notes name for shaving C (#2764): Node's default, about
      // 2 GB on a machine with under 16 GB, runs out of heap on this file (a 3,576 MB peak at a
      // 3 GB limit), and the step's result must not depend on the runner's default (the steward,
      // #1667 12-28 04:10).
      const r = yakcc(["shave", "compile_commands.json", "--offline", "--registry", registry], {
        cwd: dir,
        timeout: BUDGET_MS,
        env: {
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=4096`.trim(),
        },
      });
      const seconds = Math.round((Date.now() - started) / 1000);
      if (r.code !== 0) {
        return { ok: false, detail: `stopped or failed after ${seconds} s: ${tail(r.out, 2)}` };
      }
      const line = r.out.split("\n").find((l) => /functions:/.test(l)) ?? "";
      return {
        ok: /64 stored, 0 refused/.test(line) && seconds * 1000 < BUDGET_MS,
        detail: `${seconds} s; ${line.trim() || tail(r.out, 2)}`,
      };
    },
  },
  {
    id: "shave-cpp",
    part: 1,
    issue: 1652,
    needs: ["init"],
    what: "`yakcc shave` of C++ stores a class's methods and its callers with evidence",
    async run() {
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "src", "ring.cc"), SOURCE_CPP);
      const r = yakcc(["shave", "src/ring.cc"], { timeout: 900_000 });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 3) };
      // (The function, the class's two methods and its constructor, each run natively and as its
      // atom on the same vectors.)
      const fns = r.out.split("\n").find((l) => /functions:/.test(l)) ?? "";
      const line = r.out.split("\n").find((l) => /evidence:/.test(l)) ?? "";
      return {
        ok: /4 stored, 0 refused/.test(fns) && /evidence: 4 reproduce/.test(line),
        detail: `${fns.trim()} / ${line.trim()}` || tail(r.out, 3),
      };
    },
  },
  {
    id: "shave-rust",
    part: 1,
    issue: 1652,
    needs: ["init"],
    what: "`yakcc shave` of a Cargo crate stores its functions with evidence, found by query",
    async run() {
      const crate = join(project, "fletch");
      mkdirSync(join(crate, "src"), { recursive: true });
      writeFileSync(join(crate, "Cargo.toml"), SOURCE_RUST_TOML);
      writeFileSync(join(crate, "src", "lib.rs"), SOURCE_RUST);
      const r = yakcc(["shave", "fletch"], { timeout: 900_000 });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 3) };
      const line = r.out.split("\n").find((l) => /evidence:/.test(l)) ?? "";
      if (!/evidence: 1 reproduce/.test(line))
        return { ok: false, detail: line.trim() || tail(r.out, 3) };
      const q = yakcc(["query", "--atoms", "fletcher-16 checksum of a byte buffer", "--top", "5"], {
        timeout: 600_000,
      });
      // (A result shows its behavior: the doc comment's words, `Fletcher-16 checksum…`, #1652.)
      const found = q.out.split("\n").find((l) => /fletcher-?16/i.test(l));
      return {
        ok: found !== undefined,
        detail: `${line.trim()} ⏎ ${(found ?? tail(q.out, 3)).trim()}`,
      };
    },
  },
  {
    id: "query-finds-raised-by-doc",
    part: 1,
    issue: 1652,
    needs: ["shave-rust"],
    what: "`yakcc query` finds a raised function by its source's doc comment, not its name",
    async run() {
      // (SOURCE_RUST's `///` line; the words are not in the function's name or signature.)
      const r = yakcc(["query", "--atoms", "checksum of a byte buffer", "--top", "5"], {
        timeout: 600_000,
      });
      const first = r.out.split("\n").find((l) => /^1\. /.test(l)) ?? "";
      return { ok: r.code === 0 && /fletcher-?16/i.test(first), detail: first || tail(r.out, 3) };
    },
  },
  {
    id: "shave-rust-file",
    part: 1,
    issue: 1652,
    needs: ["init"],
    what: "`yakcc shave` of one .rs file stores its function with evidence",
    async run() {
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "src", "fletch.rs"), SOURCE_RUST);
      const r = yakcc(["shave", "src/fletch.rs"], { timeout: 900_000 });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 3) };
      const line = r.out.split("\n").find((l) => /evidence:/.test(l)) ?? "";
      return { ok: /evidence: 1 reproduce/.test(line), detail: line.trim() || tail(r.out, 3) };
    },
  },
  {
    id: "shave-python-file",
    part: 1,
    issue: 1652,
    needs: ["init"],
    what: "`yakcc shave` of one .py file stores its function",
    async run() {
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "src", "halves.py"), SOURCE_PYTHON);
      const r = yakcc(["shave", "src/halves.py"], { timeout: 600_000 });
      const line = r.out.split("\n").find((l) => /functions:/.test(l)) ?? "";
      const stored = r.out.split("\n").find((l) => /stored:/.test(l)) ?? "";
      return {
        ok:
          r.code === 0 &&
          /1 seen, 1 shaved, 0 refused/.test(line) &&
          !/stored: 0 new, 0 /.test(stored),
        detail: `${line.trim()}; ${stored.trim()}` || tail(r.out, 3),
      };
    },
  },
  {
    id: "roundtrip-python",
    part: 1,
    issue: 1652,
    needs: ["shave-python-file"],
    what: "`yakcc roundtrip` of a .py file raises, compiles back to Python and diffs each function",
    async run() {
      const r = yakcc(["roundtrip", "src/halves.py"], { timeout: 600_000 });
      const row = r.out.split("\n").find((l) => /^\s*half_down\s*\|/.test(l)) ?? "";
      const cells = row.split("|").map((c) => c.trim());
      return {
        // The graph's Python backend refuses what it cannot express: compile is pass or error.
        ok: r.code === 0 && cells[1] === "pass" && cells[2] === "pass",
        detail: row.trim() || tail(r.out, 3),
      };
    },
  },
  {
    id: "emit-source-utf16",
    part: 3,
    issue: 1313,
    needs: ["init"],
    what: "`yakcc emit --target python|go|rust` of a string function counts, slices and reads UTF-16 code units as JavaScript does, past U+FFFF too",
    async run() {
      const dir = join(project, "src-u16");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "units.ts"), SOURCE_UTF16);
      const shaved = yakcc(["shave", "src-u16", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let root;
      try {
        root = JSON.parse(yakcc(["roots", "src-u16", "--json"]).out).find(
          (r) => r.name === "unitsOf",
        )?.graphRoot;
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      if (!root) return { ok: false, detail: "unitsOf has no root" };
      // What JavaScript gives for "😀!": three code units, a lone high surrogate, the low one's code.
      const want = '3 "\\ud83d" 56832';
      const got = {};
      for (const [target, ext] of [
        ["python", "py"],
        ["go", "go"],
        ["rust", "rs"],
      ]) {
        const out = join(project, `out-u16-${target}`);
        const emitted = yakcc(["emit", root, "--target", target, "-o", out]);
        if (emitted.code !== 0) return { ok: false, detail: `${target}: ${tail(emitted.out, 2)}` };
        const file = join(out, `closure.${ext}`);
        let ran;
        if (target === "python") {
          ran = run("python3", [
            "-c",
            "import sys; sys.path.insert(0, sys.argv[1]); from closure import unitsOf; print(unitsOf('\\U0001F600!'))",
            out,
          ]);
        } else if (target === "go") {
          const prog = join(out, "prog");
          mkdirSync(prog, { recursive: true });
          writeFileSync(join(prog, "go.mod"), "module u16\n\ngo 1.21\n");
          writeFileSync(
            join(prog, "main.go"),
            `${readFileSync(file, "utf8")}\nfunc main() { println(str(Atom_unitsOf("\\U0001F600!"))) }\n`,
          );
          ran = run("go", ["run", "."], { cwd: prog, timeout: 600_000 });
        } else {
          const main = join(out, "main.rs");
          writeFileSync(
            main,
            `${readFileSync(file, "utf8")}\nfn main() { println!("{}", str_of(&Atom_unitsOf(vec![s("\\u{1F600}!")]))); }\n`,
          );
          const built = run("rustc", ["--edition", "2021", "-o", join(out, "prog"), main], {
            timeout: 600_000,
          });
          ran = built.code === 0 ? run(join(out, "prog"), []) : built;
        }
        got[target] = ran.code === 0 ? ran.out.trim() : `exit ${ran.code}: ${tail(ran.out, 2)}`;
      }
      return {
        ok: Object.values(got).every((g) => g === want),
        detail: Object.entries(got)
          .map(([t, g]) => `${t}: ${g}`)
          .join(" ⏎ "),
      };
    },
  },
  {
    id: "emit-source-platform",
    part: 3,
    issue: 1313,
    needs: ["init"],
    what: "`yakcc emit --target python|go|rust` of a function over a Map, a Set, array destructuring and a DataView gives what JavaScript gives",
    async run() {
      const dir = join(project, "src-platform");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "tally.ts"), SOURCE_PLATFORM);
      const shaved = yakcc(["shave", "src-platform", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      let root;
      try {
        root = JSON.parse(yakcc(["roots", "src-platform", "--json"]).out).find(
          (r) => r.name === "tally",
        )?.graphRoot;
      } catch {
        return { ok: false, detail: "yakcc roots --json is not JSON" };
      }
      if (!root) return { ok: false, detail: "tally has no root" };
      // What JavaScript gives for tally(["b", "a", "b"], 1.5).
      const want = '[["b2","a1"],"b","a",[0,0,0,0,0,0,248,63]]';
      const got = {};
      for (const [target, ext] of [
        ["python", "py"],
        ["go", "go"],
        ["rust", "rs"],
      ]) {
        const out = join(project, `out-platform-${target}`);
        const emitted = yakcc(["emit", root, "--target", target, "-o", out]);
        if (emitted.code !== 0) return { ok: false, detail: `${target}: ${tail(emitted.out, 2)}` };
        const file = join(out, `closure.${ext}`);
        let ran;
        if (target === "python") {
          ran = run("python3", [
            "-c",
            "import sys; sys.path.insert(0, sys.argv[1]); from closure import tally; print(tally(['b', 'a', 'b'], 1.5))",
            out,
          ]);
        } else if (target === "go") {
          const prog = join(out, "prog");
          mkdirSync(prog, { recursive: true });
          writeFileSync(join(prog, "go.mod"), "module platform\n\ngo 1.21\n");
          writeFileSync(
            join(prog, "main.go"),
            `${readFileSync(file, "utf8")}\nfunc main() { println(str(Atom_tally(arr("b", "a", "b"), 1.5))) }\n`,
          );
          ran = run("go", ["run", "."], { cwd: prog, timeout: 600_000 });
        } else {
          const main = join(out, "main.rs");
          writeFileSync(
            main,
            `${readFileSync(file, "utf8")}\nfn main() { println!("{}", str_of(&Atom_tally(vec![arr(vec![s("b"), s("a"), s("b")]), n(1.5)]))); }\n`,
          );
          const built = run("rustc", ["--edition", "2021", "-o", join(out, "prog"), main], {
            timeout: 600_000,
          });
          ran = built.code === 0 ? run(join(out, "prog"), []) : built;
        }
        got[target] = ran.code === 0 ? ran.out.trim() : `exit ${ran.code}: ${tail(ran.out, 2)}`;
      }
      return {
        ok: Object.values(got).every((g) => g === want),
        detail: Object.entries(got)
          .map(([t, g]) => `${t}: ${g}`)
          .join(" ⏎ "),
      };
    },
  },
  {
    id: "roots",
    part: 1,
    issue: 1657,
    needs: ["shave-ts"],
    what: "The shaved project's exports are cataloged as roots",
    async run() {
      const r = yakcc(["roots"]);
      const line = r.out.split("\n").find((l) => /clampToRange/.test(l)) ?? "";
      shavedRoot = /\b[0-9a-f]{12,64}\b/.exec(line)?.[0];
      return {
        ok: r.code === 0 && shavedRoot !== undefined,
        detail: line.trim() || tail(r.out, 3),
      };
    },
  },
  ...[
    ["emit-ts", "ts", "TypeScript source", produced],
    ["emit-native-object", "native", "a native object file", produced],
    ["emit-wasm", "wasm-gc", "a WebAssembly module", produced],
  ].map(([id, target, what, check]) => ({
    id,
    part: 3,
    // The native target is slow for the reason `build --native` is: the cold build (#1681).
    issue: target === "native" ? 1681 : 1651,
    needs: ["roots"],
    what: `\`yakcc emit <root>\` lowers a registry root to ${what}`,
    async run() {
      if (shavedRoot === undefined)
        return { ok: false, detail: "the catalog gave no root to emit" };
      const out = join(project, `out-${target}`);
      const r = yakcc(["emit", shavedRoot, "--target", target, "-o", out], { timeout: 300_000 });
      if (/ETIMEDOUT/.test(r.out)) return { ok: false, detail: "not emitted within 5 minutes" };
      return { ok: r.code === 0 && check(out), detail: tail(r.out, 2) };
    },
  })),
  {
    id: "roots-made-by-call",
    part: 1,
    issue: 2024,
    needs: ["init"],
    what: "A value made by a call (lodash's `camelCase = createCompounder(…)`) is a root with the closure the call reaches, and a chained export (date-fns's `exports.format = exports.formatDate = format`) is a root that emits and runs",
    async run() {
      const dir = join(project, "callpkg");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        '{ "name": "callpkg", "version": "1.0.0", "main": "camelCase.js" }\n',
      );
      writeFileSync(
        join(dir, "createCompounder.js"),
        "function createCompounder(callback) {\n  return function (string) {\n    return String(string).split(/[^A-Za-z0-9]+/).filter(Boolean).reduce(callback, '');\n  };\n}\nmodule.exports = createCompounder;\n",
      );
      writeFileSync(
        join(dir, "camelCase.js"),
        "var createCompounder = require('./createCompounder');\nvar camelCase = createCompounder(function (result, word, index) {\n  word = word.toLowerCase();\n  return result + (index ? word.charAt(0).toUpperCase() + word.slice(1) : word);\n});\nmodule.exports = camelCase;\n",
      );
      writeFileSync(
        join(dir, "format.cjs"),
        '"use strict";\nexports.format = exports.formatDate = format;\nfunction pad(n) { return String(n).padStart(2, "0"); }\nfunction format(date) { return date.getUTCFullYear() + "-" + pad(date.getUTCMonth() + 1) + "-" + pad(date.getUTCDate()); }\n',
      );
      const shaved = yakcc(["shave", "callpkg"], { timeout: 600_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const listed = yakcc(["roots", "callpkg@1.0.0"]).out.split("\n");
      const camel = listed.find((l) => /› camelCase\b/.test(l)) ?? "";
      const format = listed.find((l) => /› format\(/.test(l)) ?? "";
      const closure = Number(/closure (\d+)/.exec(camel)?.[1] ?? 0);
      const root = /\b[0-9a-f]{12,64}\b/.exec(format)?.[0];
      if (closure < 1 || root === undefined)
        return {
          ok: false,
          detail: `camelCase: ${camel.trim() || "none"}; format: ${format.trim() || "none"}`,
        };
      const out = join(project, "out-format");
      const r = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 2) };
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.format(new Date(Date.UTC(2024, 0, 31))));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "2024-01-31",
        detail: `camelCase closure ${closure}; format ran: ${ran.stdout.trim() || tail(ran.out, 1)}`,
      };
    },
  },
  {
    id: "emit-esm",
    part: 3,
    issue: 1882,
    needs: ["init"],
    what: "`yakcc emit` of an ES module's function runs the module it imports first and reads its export",
    async run() {
      const dir = join(project, "esmpkg");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        '{ "name": "esmpkg", "version": "1.0.0", "type": "module" }\n',
      );
      writeFileSync(join(dir, "rate.js"), 'export const rate = 3;\nexport const label = "rate";\n');
      writeFileSync(
        join(dir, "scale.js"),
        'import { rate } from "./rate.js";\nexport function scaleBy(x) { return x * rate + 1; }\nexport const unit = 1;\n',
      );
      const shaved = yakcc(["shave", "esmpkg"], { timeout: 600_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const roots = yakcc(["roots", "esmpkg@1.0.0"]);
      const line = roots.out.split("\n").find((l) => /scaleBy/.test(l)) ?? "";
      const root = /\b[0-9a-f]{12,64}\b/.exec(line)?.[0];
      if (root === undefined) return { ok: false, detail: line.trim() || tail(roots.out, 3) };
      const out = join(project, "out-esm");
      const r = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 2) };
      // Node runs the emitted TypeScript (its types stripped): 2 * 3 + 1.
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.scaleBy(2));`,
      ]);
      // Its standard output alone: on a Node that warns about the emitted file's module type,
      // the warning on stderr made a right answer read as a wrong one.
      return { ok: ran.code === 0 && ran.stdout.trim() === "7", detail: tail(ran.out, 2) };
    },
  },
  {
    id: "emit-module-names",
    part: 3,
    issue: 1832,
    needs: ["init"],
    what: "`yakcc emit` of a function a CommonJS module assigns to a property reads the module's names, and a required module's anonymous export, from them",
    async run() {
      const dir = join(project, "cjspkg");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        '{ "name": "cjspkg", "version": "1.0.0", "main": "lib.js" }\n',
      );
      // bcryptjs's shape: `scale` reads `k` and `lib`, which only the module binds; and ms's,
      // which jsonwebtoken requires: `sq` is a module whose export is an anonymous function.
      writeFileSync(join(dir, "sq.js"), "module.exports = function (x) { return x * x; };\n");
      writeFileSync(
        join(dir, "lib.js"),
        'var sq = require("./sq");\nvar lib = {};\nvar k = 5;\nlib.scale = function (x) { return sq(x) * k + lib.base; };\nlib.base = 1;\nmodule.exports = lib;\n',
      );
      const shaved = yakcc(["shave", "cjspkg"], { timeout: 600_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const roots = yakcc(["roots", "cjspkg@1.0.0"]);
      const line = roots.out.split("\n").find((l) => /› scale\(/.test(l)) ?? "";
      const root = /\b[0-9a-f]{12,64}\b/.exec(line)?.[0];
      if (root === undefined) return { ok: false, detail: line.trim() || tail(roots.out, 3) };
      const out = join(project, "out-cjs");
      const r = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 2) };
      // Node runs the emitted TypeScript (its types stripped): 2 * 2 * 5 + 1.
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.scale(2));`,
      ]);
      return { ok: ran.code === 0 && ran.stdout.trim() === "21", detail: tail(ran.out, 2) };
    },
  },
  {
    id: "emit-split-modules",
    part: 3,
    issue: 1958,
    needs: ["init"],
    what: "`yakcc emit` over modules shaved as their statements keeps what the root reaches and every effect, and runs as Node runs the package",
    async run() {
      const dir = join(project, "splitpkg");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        '{ "name": "splitpkg", "version": "1.0.0", "main": "lib.js" }\n',
      );
      // `used` reads `twice` (a require) and `log`, which a statement with an effect writes when
      // the module runs; `unused` and big.js are what a module emitted whole would bring in.
      writeFileSync(
        join(dir, "twice.js"),
        "function twice(x) {\n  return x * 2;\n}\nmodule.exports = twice;\n",
      );
      writeFileSync(
        join(dir, "big.js"),
        "function huge() {\n  return 1e9;\n}\nmodule.exports = huge;\n",
      );
      writeFileSync(
        join(dir, "lib.js"),
        [
          'var twice = require("./twice");',
          'var huge = require("./big");',
          "var log = [];",
          'log.push("ran");',
          "function used(x) {",
          "  return twice(x) + log.length;",
          "}",
          "function unused() {",
          "  return huge();",
          "}",
          "module.exports = { used: used, unused: unused };",
          "",
        ].join("\n"),
      );
      const env = { YAKCC_SPLIT_MODULES: "1" };
      const shaved = yakcc(["shave", "splitpkg"], { timeout: 600_000, env });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const roots = yakcc(["roots", "splitpkg@1.0.0"]);
      const line = roots.out.split("\n").find((l) => /› used\(/.test(l)) ?? "";
      const root = /\b[0-9a-f]{12,64}\b/.exec(line)?.[0];
      if (root === undefined) return { ok: false, detail: line.trim() || tail(roots.out, 3) };
      const out = join(project, "out-split");
      const r = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 2) };
      const text = readFileSync(join(out, "closure.ts"), "utf8");
      if (/\bunused\b|\bhuge\b/.test(text))
        return {
          ok: false,
          detail: "the closure keeps `unused` or big.js, which `used` does not reach",
        };
      // Node runs the emitted TypeScript (its types stripped): 2 * 3 + 1.
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${join(out, "closure.ts")}`)}); console.log(m.used(3));`,
      ]);
      return { ok: ran.code === 0 && ran.stdout.trim() === "7", detail: tail(ran.out, 2) };
    },
  },
  {
    id: "emit-native-cjs",
    part: 3,
    issue: 1958,
    needs: ["init"],
    what: "A shaved CommonJS package's function emits to native and gives what Node gives",
    async run() {
      if (["llc", "clang", "cc"].some((t) => run(t, ["--version"]).code !== 0))
        return { skipped: "llc, clang and cc are not all on the PATH" };
      const dir = join(project, "kindpkg");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        '{ "name": "kindpkg", "version": "1.0.0", "main": "lib.js" }\n',
      );
      // lodash's _root.js finds the global object through Node's `global`; validator reads a
      // value's `constructor.name` (#1958).
      writeFileSync(
        join(dir, "lib.js"),
        [
          'var freeGlobal = typeof global == "object" && global && global.Object === Object && global;',
          'var root = freeGlobal || Function("return this")();',
          'function kind(x) { return x.constructor.name + (root.Math === Math ? "!" : "?"); }',
          "module.exports = { kind: kind };",
          "",
        ].join("\n"),
      );
      const shaved = yakcc(["shave", "kindpkg"], { timeout: 600_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const roots = yakcc(["roots", "kindpkg@1.0.0"]);
      const line = roots.out.split("\n").find((l) => /› kind\(/.test(l)) ?? "";
      const root = /\b[0-9a-f]{12,64}\b/.exec(line)?.[0];
      if (root === undefined) return { ok: false, detail: line.trim() || tail(roots.out, 3) };
      const out = join(project, "out-native-cjs");
      const r = yakcc(["emit", root, "--target", "native", "-o", out], { timeout: 300_000 });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 2) };
      writeFileSync(join(out, "h.c"), NATIVE_HARNESS);
      const symbol = readFileSync(join(out, "closure.symbol"), "utf8").trim();
      const link = run("cc", [`-DENTRY=${symbol}`, "h.c", "closure.o", "-lm", "-o", "run"], {
        cwd: out,
      });
      if (link.code !== 0) return { ok: false, detail: tail(link.out, 3) };
      // kind(5): "Number!", as Node gives it; yk_write writes a string as s<length>: and its units.
      writeFileSync(join(out, "in.txt"), "kind 1 n4014000000000000\n");
      const called = run("sh", ["-c", "./run < in.txt"], { cwd: out });
      const line2 = called.out.split("\n").find((l) => /^s\d+:/.test(l)) ?? "";
      const units = line2.slice(line2.indexOf(":") + 1).match(/.{4}/g) ?? [];
      const got = String.fromCharCode(...units.map((u) => Number.parseInt(u, 16)));
      return { ok: got === "Number!", detail: `kind(5): ${got || tail(called.out, 2)}` };
    },
  },
  {
    id: "mirror",
    part: 1,
    issue: 1816,
    needs: ["shave-ts", "shave-c"],
    what: "A second registry mirrors the project's registry over `federation serve`",
    async run(ctx) {
      // What was shaved here, not the seed: a registry holding only this project's atoms is what a
      // teammate or the commons would receive, and mirroring the 23,000 seeded atoms would take the
      // step past any useful time limit. So the project's sources are shaved again into a registry
      // of their own, and that one is served.
      ctx.share = join(scratch, "share.sqlite");
      yakcc(["registry", "init", "--path", ctx.share]);
      const shaved = yakcc(["shave", "src", "--offline", "--registry", ctx.share], {
        timeout: 900_000,
      });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      // A directory shave takes the TypeScript; the C file is shaved by name.
      const shavedC = yakcc(["shave", "src/adler.c", "--offline", "--registry", ctx.share], {
        timeout: 900_000,
      });
      if (shavedC.code !== 0) return { ok: false, detail: tail(shavedC.out, 3) };
      // Named functions (#1825), from a directory outside \`src\` (a directory shave records its
      // roots): into this registry only.
      const named = join(scratch, "named");
      mkdirSync(named, { recursive: true });
      writeFileSync(join(named, "named.ts"), SOURCE_NAMED);
      const shavedNamed = yakcc(["shave", named, "--offline", "--registry", ctx.share], {
        timeout: 900_000,
      });
      if (shavedNamed.code !== 0) return { ok: false, detail: tail(shavedNamed.out, 3) };
      const port = 20000 + Math.floor(Math.random() * 20000);
      const server = spawn(
        bin(),
        [
          "federation",
          "serve",
          "--registry",
          ctx.share,
          "--port",
          String(port),
          "--host",
          "127.0.0.1",
        ],
        { cwd: project, env: ENV, stdio: "ignore" },
      );
      try {
        const remote = `http://127.0.0.1:${port}`;
        let up = false;
        for (let i = 0; i < 100 && !up; i++) {
          up = await fetch(`${remote}/schema-version`).then(
            (r) => r.ok,
            () => false,
          );
          if (!up) await new Promise((r) => setTimeout(r, 200));
        }
        if (!up) return { ok: false, detail: "`federation serve` did not answer /schema-version" };
        ctx.mirror = join(scratch, "mirror.sqlite");
        yakcc(["registry", "init", "--path", ctx.mirror]);
        const r = yakcc(["federation", "mirror", "--remote", remote, "--registry", ctx.mirror], {
          timeout: 900_000,
        });
        return { ok: r.code === 0, detail: tail(r.out, 3) };
      } finally {
        server.kill();
      }
    },
  },
  {
    id: "emit-from-mirror",
    part: 1,
    issue: 1816,
    needs: ["mirror"],
    what: "A root emits from the mirror, byte for byte as it does from the registry it was shaved into",
    async run(ctx) {
      // The TypeScript function: the same root must be in the mirror's catalog, and must lower to
      // the same bytes there.
      const source = yakcc(["roots", "--all", "--registry", ctx.share]).out.split("\n");
      const mirrored = yakcc(["roots", "--all", "--registry", ctx.mirror]).out.split("\n");
      const report = [];
      let ok = true;
      // And a function with named closures (#1825), to TypeScript and to LLVM: a closure's name is
      // in its graph, so the mirror, which holds no source text, emits the same names.
      for (const [name, target] of [
        ["clampToRange", "ts"],
        ["namesOf", "ts"],
        ["namesOf", "llvm"],
      ]) {
        const root = /\b[0-9a-f]{12,64}\b/.exec(source.find((l) => l.includes(name)) ?? "")?.[0];
        if (root === undefined) {
          report.push(`${name}: not in the source catalog`);
          ok = false;
          continue;
        }
        if (!mirrored.some((l) => l.includes(root))) {
          report.push(`${name}: its root is not in the mirror's catalog`);
          ok = false;
          continue;
        }
        const here = join(project, `out-share-${name}-${target}`);
        const there = join(project, `out-mirror-${name}-${target}`);
        const a = yakcc(["emit", root, "--target", target, "-o", here, "--registry", ctx.share]);
        const b = yakcc(["emit", root, "--target", target, "-o", there, "--registry", ctx.mirror]);
        if (a.code !== 0 || b.code !== 0) {
          report.push(`${name} (${target}): ${tail(b.code !== 0 ? b.out : a.out, 1)}`);
          ok = false;
          continue;
        }
        const same =
          readdirSync(here).length > 0 &&
          readdirSync(here).every(
            (f) =>
              existsSync(join(there, f)) &&
              readFileSync(join(here, f)).equals(readFileSync(join(there, f))),
          );
        report.push(
          `${name} (${target}): ${same ? "emits identically" : "emits differently from the mirror"}`,
        );
        ok &&= same;
      }
      // The C function: the same block must be the first thing a search finds in both. (It cannot
      // be emitted by what a search prints yet: the next step.)
      const found = (registry) =>
        / block=([0-9a-f]+)/.exec(
          yakcc(
            [
              "query",
              "--atoms",
              "adler-32 checksum of a byte buffer",
              "--top",
              "1",
              "--registry",
              registry,
            ],
            {
              timeout: 600_000,
            },
          ).out,
        )?.[1];
      ctx.cBlock = found(ctx.share);
      const cThere = found(ctx.mirror);
      const arrived = ctx.cBlock !== undefined && ctx.cBlock === cThere;
      report.push(
        `adler32_bytes: ${arrived ? "arrived" : `source ${ctx.cBlock}, mirror ${cThere}`}`,
      );
      ok &&= arrived;
      return { ok, detail: report.join("; ") };
    },
  },
  {
    id: "init-mirror",
    part: 2,
    issue: 1862,
    needs: ["init"],
    what: "`yakcc init --peer <url>` against a peer holding the seed and a few new atoms mirrors just those, inside its bound, and says so in one line",
    async run() {
      // The peer: this project's seeded registry, plus a file of atoms the seed does not hold.
      const peerDir = join(scratch, "peer");
      mkdirSync(join(peerDir, "src"), { recursive: true });
      const peer = join(peerDir, "registry.sqlite");
      copyFileSync(join(project, ".yakcc", "registry.sqlite"), peer);
      const seeded = await catalogOf(peer);
      writeFileSync(join(peerDir, "src", "ticket.ts"), SOURCE_NEW_ATOMS);
      const shaved = yakcc(["shave", "src/ticket.ts", "--offline", "--registry", peer], {
        cwd: peerDir,
        timeout: 900_000,
      });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const added = [...(await catalogOf(peer))].filter((b) => !seeded.has(b));
      if (added.length === 0) return { ok: false, detail: "the shave added no block to the peer" };
      // A new project joining it: init seeds, then mirrors what the seed lacks.
      const joiner = join(scratch, "joiner");
      mkdirSync(joiner, { recursive: true });
      // Through a proxy adding 20 ms to each request, as a peer across a network does: what the
      // bound is for. (Walking contract by contract, ~45,000 requests in turn, does not fit in it.)
      const r = await whileServing(peer, (remote) =>
        withLatency(remote, 20, (slow) =>
          yakccAsync(["init", "--peer", slow, "--ide", "claude-code"], {
            cwd: joiner,
            timeout: 900_000,
          }),
        ),
      );
      if (r.code !== 0) return { ok: false, detail: `init ${failedWith(r, 4)}` };
      const note = r.out.split("\n").find((l) => /Note: mirror/.test(l));
      // One line: `Mirror from <peer>: N blocks added, M already held` (#1667 01-02 05:45).
      const skipped = Number(/Mirror from .*?(\d+) already held/.exec(r.out)?.[1] ?? "0");
      const quiet = !/"blocksSkipped"/.test(r.out) && /Mirror from .* blocks added/.test(r.out);
      const lock = existsSync(join(joiner, ".yakcc", ".write.lock"));
      const held = await catalogOf(join(joiner, ".yakcc", "registry.sqlite"));
      const missing = added.filter((b) => !held.has(b));
      return {
        ok: note === undefined && quiet && !lock && missing.length === 0,
        detail: [
          `${added.length - missing.length} of the peer's ${added.length} new block(s) mirrored, ${skipped} held`,
          note ?? "within the bound",
          quiet ? "" : "the mirror's report was not one line",
          lock ? "write lock left" : "",
        ]
          .filter(Boolean)
          .join("; "),
      };
    },
  },
  {
    id: "model-host-unreachable",
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "With the embedding model's host unreachable and no model cached, a fresh `init` still ends with a working search: the model comes from yakcc's own copy on its release, checked by hash",
    async run() {
      // A fresh user on the day huggingface.co is down (12-23): a new HOME, an empty model cache,
      // and the model's host a closed port. The seed and yakcc's copy come from GitHub as usual.
      const dir = join(scratch, "model-host-unreachable");
      const h = join(dir, "home");
      const cache = join(dir, "model-cache");
      mkdirSync(h, { recursive: true });
      mkdirSync(cache, { recursive: true });
      const env = {
        ...ENV,
        HOME: h,
        USERPROFILE: h,
        XDG_CACHE_HOME: join(h, ".cache"),
        YAKCC_MODEL_CACHE: cache,
        YAKCC_MODEL_HOST: "http://127.0.0.1:9",
      };
      const i = run(bin(), ["init", "--ide", "claude-code"], { cwd: dir, env, timeout: 600_000 });
      const notYet = i.out.split("\n").find((l) => /Search will not work yet/.test(l));
      const model = join(cache, "Xenova", "bge-small-en-v1.5", "onnx", "model_quantized.onnx");
      const q = run(
        bin(),
        ["query", "format a number of bytes as a human-readable string", "--top", "3"],
        { cwd: dir, env, timeout: 600_000 },
      );
      const first = q.out.split("\n").find((l) => /^1\. /.test(l));
      return {
        ok: i.code === 0 && notYet === undefined && existsSync(model) && q.code === 0 && !!first,
        detail: [
          i.code !== 0
            ? `init ${failedWith(i, 4)}`
            : `init: exit 0${notYet ? `, said: ${notYet.trim()}` : ""}`,
          `model ${existsSync(model) ? "in the cache" : "not cached"}`,
          `query: exit ${q.code}, ${first ? `first: ${first.trim().slice(0, 80)}` : `nothing returned (${tail(q.out, 2)})`}`,
        ].join("; "),
      };
    },
  },
  {
    id: "model-one-cache",
    reads: ["packages/cli/", "packages/discovery-search/"],
    part: 2,
    issue: 1667,
    needs: ["install"],
    what: "On a fresh machine, through the commands `init` writes, as written: after `init`, the embedding model is on disk once, in `~/.yakcc/models`; then with nothing off the machine reachable (the registry, the model's host, yakcc's copy), the MCP entry in `.mcp.json` (`npx` of the pinned CLI) answers within 30 s and decides a lookup, and the prompt hook in `.claude/settings.json` shows a card within 30 s, in a default and an `--airgapped` project",
    async run(ctx) {
      // The steward's rulings of 12-24 02:40 and 17:40 on #1667. After `npx @yakcc/cli init` the
      // MCP server and the hooks run `npx -y --prefer-offline @yakcc/cli@<pin>`: npm installs the
      // pinned version into its own cache, apart from the one that ran init. Here npm gets the
      // packed tarball from a registry on this machine for the @yakcc scope (the real one for
      // everything else), as it would get the published version, so the commands run as written;
      // npm's logs under the step's home show each npx call's registry and cache.
      // Plain `npx -y` with no network retried the registry for about 70 s before using its cache.
      const dir = join(scratch, "model-one-cache");
      const h = join(dir, "home");
      mkdirSync(h, { recursive: true });
      let served;
      try {
        served = await servePackedCli(ctx.tarball, dir);
      } catch (e) {
        return { ok: false, detail: e.message };
      }
      const { url: regUrl, manifest } = served;
      // In an .npmrc, not `npm_config_@yakcc:registry`: init's checks and the hooks run through a
      // shell, and /bin/sh drops a variable whose name is not an identifier.
      const npmrc = join(h, ".npmrc");
      writeFileSync(npmrc, `@yakcc:registry=${regUrl}\n`);
      const online = {
        HOME: h,
        USERPROFILE: h,
        XDG_CACHE_HOME: join(h, ".cache"),
        YAKCC_MODEL_CACHE: "",
        NPM_CONFIG_USERCONFIG: npmrc,
        npm_config_userconfig: npmrc,
      };
      const dead = "http://127.0.0.1:9";
      const offline = {
        ...online,
        YAKCC_MODEL_HOST: dead,
        NODE_OPTIONS: `--require ${join(HERE, "fixtures", "offline.cjs")}`,
        // A proxy on this machine would carry npm out; offline.cjs only refuses other hosts.
        npm_config_proxy: dead,
        npm_config_https_proxy: dead,
        HTTPS_PROXY: dead,
        https_proxy: dead,
        HTTP_PROXY: dead,
        http_proxy: dead,
      };
      const global = join(dir, "global");
      mkdirSync(global, { recursive: true });
      // init through one install (the gate's, as `npx @yakcc/cli init` is one); what it writes,
      // and the checks it runs, use the pinned npx.
      const i = run(bin(), ["init", "--ide", "claude-code"], {
        cwd: global,
        env: online,
        timeout: 900_000,
      });
      const pin = `@yakcc/cli@${manifest.version}`;
      const npx = (args, cwd, env, timeout = 600_000) =>
        run("npx", ["-y", "--prefer-offline", pin, ...args], { cwd, env, timeout });
      // An airgapped project, set up while the registry still answers (the user's npx is cached
      // by then either way), seeded from the file the first init downloaded.
      const seedDir = join(h, ".cache", "yakcc", "seed");
      const seed = existsSync(seedDir)
        ? readdirSync(seedDir).find((f) => f.endsWith(".sqlite"))
        : undefined;
      served.stop();
      if (i.code !== 0) return { ok: false, detail: `init ${failedWith(i, 4)}` };
      const copies = [];
      const find = (d) => {
        for (const name of existsSync(d) ? readdirSync(d) : []) {
          const p = join(d, name);
          if (statSync(p).isDirectory()) find(p);
          else if (name.endsWith(".onnx") && /bge-small/i.test(p)) copies.push(relative(dir, p));
        }
      };
      // Every place a copy could be: this step's directory (npm's cache and its npx installs are
      // under its home) and the gate's install.
      find(dir);
      find(join(project, "node_modules"));
      const expected = join("home", ".yakcc", "models", "Xenova", "bge-small-en-v1.5", "onnx");
      const airgapped = join(dir, "airgapped");
      mkdirSync(airgapped, { recursive: true });
      // With nothing reachable from here on.
      const a =
        seed === undefined
          ? { code: -1, out: "no seed file in the first init's cache" }
          : npx(
              ["init", "--airgapped", "--ide", "claude-code", "--seed-file", join(seedDir, seed)],
              airgapped,
              offline,
            );
      const need = "Format a number of bytes as a human-readable string like 1.31KB.";
      const LIMIT = 30_000;
      const searched = async (cwd) => {
        const entry = JSON.parse(readFileSync(join(cwd, ".mcp.json"), "utf8")).mcpServers?.yakcc;
        const settings = JSON.parse(readFileSync(join(cwd, ".claude", "settings.json"), "utf8"));
        const hookCommand = settings.hooks?.UserPromptSubmit?.[0]?.hooks?.[0]?.command;
        const started = Date.now();
        let startup = -1;
        const text = await mcpSession(
          { command: entry.command, args: entry.args, env: offline },
          async (request) => {
            startup = Date.now() - started;
            const r = await request(
              "tools/call",
              {
                name: "yakcc_lookup",
                arguments: {
                  need,
                  examples: [
                    { args: [1337], returns: "1.31KB" },
                    { args: [0], returns: "0B" },
                  ],
                },
              },
              300_000,
            );
            return (r.result?.content ?? []).map((c) => c.text ?? "").join("\n");
          },
          cwd,
        ).catch((e) => `failed: ${e.message}`);
        const t0 = Date.now();
        const hook = spawnSync(hookCommand, {
          cwd,
          shell: true,
          env: { ...ENV, ...offline },
          encoding: "utf8",
          timeout: 180_000,
          input: JSON.stringify({
            session_id: "model-one-cache",
            cwd,
            hook_event_name: "UserPromptSubmit",
            prompt: need,
          }),
        });
        const hookMs = Date.now() - t0;
        let card = "";
        try {
          card = JSON.parse(hook.stdout).hookSpecificOutput?.additionalContext ?? "";
        } catch {}
        return {
          startup,
          hookMs,
          lookup: /^Decision — reuse bytes@/m.test(text),
          said: (/^Decision — .*$/m.exec(text)?.[0] ?? text.split("\n")[0]).slice(0, 120),
          card: /\bbytes@[^\s]*#(format|bytes)\b/.test(card),
          entry: [entry.command, ...entry.args].join(" "),
          hookCommand,
        };
      };
      const g = await searched(global);
      const ag =
        a.code === 0
          ? await searched(airgapped)
          : { lookup: false, card: false, said: tail(a.out, 2), startup: -1, hookMs: -1 };
      const timely = (r, name) => [
        !(r.startup >= 0 && r.startup <= LIMIT) &&
          `offline, the ${name} project's MCP entry (${r.entry}) answered in ${r.startup} ms, over ${LIMIT} ms`,
        !(r.hookMs <= LIMIT) &&
          `offline, the ${name} project's prompt hook took ${r.hookMs} ms, over ${LIMIT} ms`,
      ];
      // Each npx call took @yakcc/cli from this step's registry or npm's cache of it: the packed
      // package, never the published one of the same version.
      const logs = join(h, ".npm", "_logs");
      const npxRuns = existsSync(logs)
        ? readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8"))
        : [];
      const published = npxRuns.filter((l) => /registry\.npmjs\.org\/@yakcc/.test(l)).length;
      const problems = [
        npxRuns.length === 0 && "npm logged no npx call under the step's home",
        published > 0 && `${published} npx calls took @yakcc/cli from the public registry`,
        !(copies.length === 1 && copies[0].startsWith(expected)) &&
          `the model is on disk ${copies.length} times: ${copies.join(", ") || "nowhere"}`,
        ...timely(g, "default"),
        !g.lookup && `offline, the default project's lookup did not decide: ${g.said}`,
        !g.card && `offline, the default project's prompt hook (${g.hookCommand}) showed no card`,
        a.code !== 0 && `the airgapped init ${failedWith(a, 4)}`,
        ...(a.code === 0 ? timely(ag, "airgapped") : []),
        a.code === 0 &&
          !ag.lookup &&
          `offline, the airgapped project's lookup did not decide: ${ag.said}`,
        a.code === 0 && !ag.card && "offline, the airgapped project's prompt hook showed no card",
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : `one copy, in ~/.yakcc/models; ${npxRuns.length} npx calls, each from this registry or its cache; with nothing reachable, \`${g.entry}\` answered in ${g.startup} ms (airgapped ${ag.startup} ms) and decided reuse of bytes, and the prompt hook showed its card in ${g.hookMs} ms (airgapped ${ag.hookMs} ms)`,
      };
    },
  },
  {
    id: "init-commons-unreachable",
    part: 2,
    issue: 2346,
    needs: ["install"],
    what: "With the commons refused, and with it accepting and never answering, a fresh `init` exits 0 within 90 s with atoms seeded, and within 60 s where it is refused; then an airgapped query answers with no connection attempted",
    async run() {
      // A host that accepts a connection and never answers, in this process (the inits run async).
      const held = [];
      const silent = createNetServer((s) => {
        held.push(s);
        s.on("error", () => {});
      });
      await new Promise((r) => silent.listen(0, "127.0.0.1", r));
      // Every outbound connection a command attempts, logged by a preload, so "none attempted" is
      // read from the process itself rather than from what a listener happened to see.
      const preload = join(scratch, "connect-log.cjs");
      writeFileSync(
        preload,
        [
          'const net = require("node:net"), fs = require("node:fs");',
          "const connect = net.Socket.prototype.connect;",
          "net.Socket.prototype.connect = function (...a) {",
          "  const o = typeof a[0] === 'object' && a[0] !== null ? a[0] : { port: a[0], host: a[1] };",
          "  if (o.path === undefined) fs.appendFileSync(process.env.YAKCC_GATE_CONNECT_LOG, `${o.host ?? 'localhost'}:${o.port}\\n`);",
          "  return connect.apply(this, a);",
          "};",
        ].join("\n"),
      );
      const fresh = (name, url) =>
        new Promise((resolve) => {
          const dir = join(scratch, `unreachable-${name}`);
          const h = join(dir, "home");
          mkdirSync(h, { recursive: true });
          const t0 = Date.now();
          // A fresh user: a new HOME and cache, so the seed is fetched as a first `init` fetches it.
          const env = {
            ...ENV,
            HOME: h,
            USERPROFILE: h,
            XDG_CACHE_HOME: join(h, ".cache"),
            YAKCC_COMMONS_URL: url,
          };
          const child = spawn(bin(), ["init", "--ide", "claude-code"], { cwd: dir, env });
          let out = "";
          child.stdout.on("data", (d) => {
            out += d;
          });
          child.stderr.on("data", (d) => {
            out += d;
          });
          const timer = setTimeout(() => child.kill(), 300_000);
          child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ name, dir, env, code: code ?? -1, out, s: (Date.now() - t0) / 1000 });
          });
        });
      try {
        const report = [];
        let ok = true;
        // In turn, not together: each is timed against the bar on its own.
        for (const [name, url] of [
          ["refused", "http://127.0.0.1:9"],
          ["silent", `http://127.0.0.1:${silent.address().port}`],
        ]) {
          const r = await fresh(name, url);
          const db = join(r.dir, ".yakcc", "registry.sqlite");
          let blocks = 0;
          if (existsSync(db)) {
            const Database = createRequire(join(project, "package.json"))("better-sqlite3");
            const d = new Database(db, { readonly: true });
            blocks = d.prepare("select count(*) n from blocks").get().n;
            d.close();
          }
          const said = r.out
            .split("\n")
            .find((l) => /Note: mirror|could not reach|unreachable/i.test(l));
          // `init`'s own bar (the steward, #1667 12-26 21:40): 60 s with the commons refused, so a
          // change that moves work into `init` is seen and ruled on, as #2636's index and runnable
          // candidates (2.9 s on 12-22, 25.5 to 43.6 s on CI on 12-26) were not. 90 s for both.
          const bar = name === "refused" ? 60 : 90;
          const pass = r.code === 0 && r.s <= bar && blocks > 0 && said !== undefined;
          ok &&= pass;
          // A failing case says what init printed last, so a failure on CI reads without a rerun
          // (main 12-23 01:34: "silent: exit 1 in 121.1 s, 0 atoms", and nothing else to go on).
          report.push(
            `${name}: exit ${r.code} in ${r.s.toFixed(1)} s (bar ${bar} s), ${blocks} atoms${said ? "" : ", nothing said about the commons"}${pass ? "" : `; init said: ${tail(r.out, 4)}`}`,
          );
          if (name !== "refused" || r.code !== 0) continue;
          const log = join(scratch, "connects-airgapped.log");
          writeFileSync(log, "");
          const q = run(bin(), ["query", "--atoms", "parse a JSON value", "--top", "3"], {
            cwd: r.dir,
            env: {
              ...r.env,
              YAKCC_AIRGAP: "1",
              YAKCC_GATE_CONNECT_LOG: log,
              NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${preload}`.trim(),
            },
            timeout: 600_000,
          });
          const connects = readFileSync(log, "utf8").split("\n").filter(Boolean);
          const first = q.out.split("\n").find((l) => /^1\. /.test(l));
          const qok = q.code === 0 && first !== undefined && connects.length === 0;
          ok &&= qok;
          report.push(
            `airgapped query: exit ${q.code}, ${first ? "an atom returned" : `none returned (${tail(q.out, 1)})`}, ${connects.length} connection(s) attempted${connects.length ? ` (${[...new Set(connects)].slice(0, 3).join(", ")})` : ""}`,
          );
        }
        return { ok, detail: report.join("; ") };
      } finally {
        for (const s of held) s.destroy();
        silent.close();
      }
    },
  },
  {
    id: "emit-found-c",
    part: 3,
    issue: 1819,
    needs: ["emit-from-mirror"],
    what: "A C function found by `query` emits by the id `query` printed",
    async run(ctx) {
      // To llvm: the function reads its buffer through the memory leaves, which llvm and native
      // define and a source target refuses (#1852).
      const out = join(project, "out-found-c");
      const r = yakcc(["emit", ctx.cBlock, "--target", "llvm", "-o", out, "--registry", ctx.share]);
      return { ok: r.code === 0 && produced(out), detail: tail(r.out, 1) };
    },
  },
  {
    id: "emit-c-ts-memory",
    part: 3,
    issue: 2130,
    needs: ["init"],
    what: "`yakcc emit --target ts` of a shaved C function that reads its caller's buffer and a static table writes TypeScript that runs: the bytes go in through ykBytes",
    async run() {
      // #2130 ask 5: the TypeScript backend defines C's memory and statics from the memory model
      // the evidence runs on, so a C function that reads memory runs from JavaScript.
      mkdirSync(join(project, "src-cmem"), { recursive: true });
      writeFileSync(
        join(project, "src-cmem", "wsum.c"),
        "#include <stddef.h>\n#include <stdint.h>\nstatic const uint8_t weights[4] = {1, 3, 7, 9};\n/* The bytes' sum, each weighted by its position modulo 4. */\nuint32_t weighted_sum(const uint8_t *buf, size_t len) {\n  uint32_t s = 0;\n  for (size_t i = 0; i < len; i++) s += buf[i] * weights[i & 3];\n  return s;\n}\n",
      );
      const shaved = yakcc(["shave", "src-cmem/wsum.c", "--offline"], { timeout: 900_000 });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const listed = yakcc(["roots", "wsum.c", "--json"]);
      let root;
      try {
        const j = JSON.parse(listed.out);
        root = (Array.isArray(j) ? j : j.roots)?.find((r) => r.name === "weighted_sum")?.graphRoot;
      } catch {
        return { ok: false, detail: tail(listed.out, 2) };
      }
      if (!root) return { ok: false, detail: "weighted_sum has no root" };
      const out = join(project, "out-cmem");
      const emitted = yakcc(["emit", root, "--target", "ts", "-o", out]);
      if (emitted.code !== 0) return { ok: false, detail: tail(emitted.out, 2) };
      const file = join(out, "closure.ts");
      // "hello": 104*1 + 101*3 + 108*7 + 108*9 + 111*1.
      const ran = run(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(`file://${file}`)}); const b = new TextEncoder().encode("hello"); console.log(m.weighted_sum(m.ykBytes(b), BigInt(b.length)));`,
      ]);
      return {
        ok: ran.code === 0 && ran.stdout.trim() === "2246",
        detail: `weighted_sum("hello") prints ${ran.stdout.trim() || tail(ran.out, 2)}`,
      };
    },
  },
  {
    id: "roots-raised",
    part: 3,
    issue: 1819,
    needs: ["emit-from-mirror"],
    what: "A shaved C function is a root of the catalog, here and in the mirror, and emits by its root",
    async run(ctx) {
      // DEC-CLI-SHAVE-RAISED-ROOTS-001: the C unit's function nothing else calls is listed under
      // the unit's file with its graph root, and the mirror copies the catalog.
      const here = yakcc(["roots", "--registry", ctx.share]).out.split("\n");
      const there = yakcc(["roots", "--registry", ctx.mirror]).out.split("\n");
      const line = here.find((l) => /adler\.c › adler32_bytes\(/.test(l));
      const root = /^[0-9a-f]{12}\b/.exec(line ?? "")?.[0];
      if (root === undefined)
        return {
          ok: false,
          detail: "adler32_bytes is not in the catalog of the registry shaved into",
        };
      if (!there.some((l) => l.startsWith(root) && /adler32_bytes/.test(l)))
        return { ok: false, detail: "adler32_bytes is not in the mirror's catalog" };
      const out = join(project, "out-roots-raised");
      // To llvm: the function reads memory through leaves a source target does not define and
      // refuses by name (#1852, #1861), from either registry. emit-found-c emits the same way.
      const r = yakcc(["emit", root, "--target", "llvm", "-o", out, "--registry", ctx.mirror]);
      return { ok: r.code === 0 && produced(out), detail: line?.trim().slice(0, 120) ?? "" };
    },
  },
  {
    id: "doctor",
    part: 2,
    issue: 2957,
    needs: ["init"],
    what: "`yakcc doctor` in a set-up project says its registry holds roots, that no other install is in a parent folder, and that the installed reuse gate, driven as Claude Code drives it (the prompt hook, the edit hook, a `yakcc_lookup` through the project's MCP server), holds a code write before a lookup and releases it after one, as the main session and as a subagent (#2957, fixed by #2958); in a folder under a second install, with an empty registry, it names both",
    async run() {
      const r = yakcc(["doctor"], { timeout: 600_000 });
      const has = (re) => re.test(r.out);
      const seeded = has(/^ok {7}registry .*: \d+ roots$/m);
      const alone = has(/^ok {7}no other yakcc install in a parent folder$/m);
      // Since #2958 the gate reads the session's events, whichever agent acts: a subagent's lookup
      // releases its write, and doctor says `problem` when it does not (the steward, #2961 07:25).
      const line = (who) =>
        new RegExp(
          `^ok {7}the reuse gate, as ${who}: held a code write before a lookup, released it after one through the project's MCP server$`,
          "m",
        );
      const gate = has(line("the main session"));
      const sub = has(line("a subagent"));
      // A project under this one, with an empty registry: both are named.
      const nested = join(project, "nested-doctor");
      mkdirSync(join(nested, ".yakcc"), { recursive: true });
      writeFileSync(join(nested, ".yakccrc.json"), '{ "version": 1, "mode": "local" }\n');
      yakcc(["registry", "init", "--path", join(nested, ".yakcc", "registry.sqlite")]);
      const n = yakcc(["doctor"], { cwd: nested, timeout: 600_000 });
      rmSync(nested, { recursive: true, force: true });
      const empty = /^problem {2}the registry at .* holds no roots/m.test(n.out);
      const parent = /^problem {2}a second yakcc install in a parent folder: /m.test(n.out);
      return {
        ok: seeded && alone && gate && sub && n.code === 1 && empty && parent,
        detail: !seeded
          ? `registry: ${tail(r.out, 6)}`
          : !alone
            ? "a parent install was reported for the gate's own project"
            : !gate
              ? `the main-session gate: ${tail(r.out, 3)}`
              : !sub
                ? `the subagent's gate: ${r.out.split("\n").find((l) => l.includes("as a subagent")) ?? tail(r.out, 3)}`
                : !empty || !parent
                  ? `nested: empty registry ${empty}, parent install ${parent}`
                  : "registry seeded, no parent install; the gate held a code write before a lookup and released it after one through the MCP server, as the main session and as a subagent; a nested empty project named both",
      };
    },
  },
  {
    id: "mode-local",
    part: 2,
    issue: 1661,
    needs: ["shave-ts"],
    what: "A `--local` project sends nothing: no atom, no telemetry, no query",
    async run() {
      const r = await modeRun("local", ["--local", "--no-seed"]);
      if (r.failed) return { ok: false, detail: r.failed };
      return {
        ok: r.stored > 0 && r.requests.length === 0,
        detail:
          r.requests.length > 0
            ? `sent: ${r.requests.slice(0, 4).join(", ")}`
            : `${r.stored} atoms stored, 0 requests`,
      };
    },
  },
  {
    id: "mode-local-kept",
    part: 2,
    issue: 1661,
    needs: ["shave-ts"],
    what: "A project whose `.yakccrc.json` says `local` stays local when `init` runs again with no flag, and sends nothing",
    async run() {
      // Running init never widens what a project sends: only `--peer` makes a local project global.
      const dir = join(scratch, "mode-local-kept");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".yakccrc.json"), '{ "mode": "local" }\n');
      const r = await modeRun("local-kept", ["--no-seed"]);
      if (r.failed) return { ok: false, detail: r.failed };
      const rc = JSON.parse(readFileSync(join(dir, ".yakccrc.json"), "utf8"));
      return {
        ok: rc.mode === "local" && r.stored > 0 && r.requests.length === 0,
        detail:
          rc.mode !== "local"
            ? `init wrote mode ${rc.mode}`
            : r.requests.length > 0
              ? `sent: ${r.requests.slice(0, 4).join(", ")}`
              : `mode local, ${r.stored} atoms stored, 0 requests`,
      };
    },
  },
  {
    id: "mode-airgapped",
    part: 2,
    issue: 1661,
    needs: ["shave-ts"],
    what: "YAKCC_AIRGAP=1 sends nothing and fetches nothing, with no flag and no project setting; it is an override for the run, so `init` says so, does not write `airgapped` into `.yakccrc.json`, and says then what the project will send once the variable is unset; a later plain `init` without it is global (#1667 01-02 05:30)",
    async run() {
      // The model is in the cache from the steps before; the seed is not, and is not downloaded.
      const r = await modeRun("airgapped", [], { YAKCC_AIRGAP: "1" });
      if (r.failed) return { ok: false, detail: r.failed };
      const dir = join(scratch, "mode-airgapped");
      const rc = JSON.parse(readFileSync(join(dir, ".yakccrc.json"), "utf8"));
      const downloaded = /downloading the bootstrap registry/.test(r.init.out);
      const said = /Mode: airgapped for this run only \(YAKCC_AIRGAP=1/.test(r.init.out);
      // The file says global, so the run says what a later session without the variable sends,
      // before it can send, and records that it did (the steward, #2956 06:00).
      const toldAhead =
        /When YAKCC_AIRGAP is unset, this project is in global mode and will send:/.test(
          r.init.out,
        ) && rc.notices?.global === true;
      // The same project after the variable is gone: global, and it says what it will send. The
      // commons is a closed port, so the mirror fails at once and nothing is sent.
      const later = run(bin(), ["init", "--no-seed", "--skip-hooks"], {
        cwd: dir,
        env: { YAKCC_AIRGAP: "", YAKCC_COMMONS_URL: "http://127.0.0.1:9" },
        timeout: 900_000,
      });
      const after = JSON.parse(readFileSync(join(dir, ".yakccrc.json"), "utf8"));
      // Told once, at the run under the variable: not again.
      const toldAfter = !/This project is in global mode/.test(later.out);
      return {
        ok:
          r.stored > 0 &&
          r.requests.length === 0 &&
          rc.mode === "global" &&
          said &&
          toldAhead &&
          !downloaded &&
          later.code === 0 &&
          after.mode === "global" &&
          toldAfter,
        detail:
          r.requests.length > 0
            ? `sent: ${r.requests.slice(0, 4).join(", ")}`
            : downloaded
              ? "init downloaded the seed"
              : rc.mode !== "global"
                ? `init under YAKCC_AIRGAP=1 wrote mode ${rc.mode}`
                : !said
                  ? "init did not say the run was airgapped by the variable"
                  : !toldAhead
                    ? "init under the variable left a global file without saying what it will send"
                    : later.code !== 0
                      ? `the later init ${failedWith(later, 3)}`
                      : after.mode !== "global" || !toldAfter
                        ? `the later init: mode ${after.mode}, notice printed again: ${!toldAfter}`
                        : `run airgapped, file global, global notice said ahead, ${r.stored} atoms stored, 0 requests; a later plain init is global`,
      };
    },
  },
  {
    id: "mode-global-flag",
    part: 2,
    issue: 1667,
    needs: ["shave-ts"],
    what: "After `init --local`, a plain `init` stays local and names the one command that changes it, `init --global`; that makes the project global and prints what will be sent",
    async run() {
      const dir = join(scratch, "mode-global-flag");
      mkdirSync(dir, { recursive: true });
      // The commons is a closed port: nothing is sent, and the mirror fails at once.
      const go = (flags) =>
        run(bin(), ["init", "--no-seed", "--skip-hooks", ...flags], {
          cwd: dir,
          env: { YAKCC_COMMONS_URL: "http://127.0.0.1:9" },
          timeout: 900_000,
        });
      const mode = () => JSON.parse(readFileSync(join(dir, ".yakccrc.json"), "utf8")).mode;
      const local = go(["--local"]);
      if (local.code !== 0) return { ok: false, detail: `init --local ${failedWith(local, 3)}` };
      const plain = go([]);
      if (plain.code !== 0) return { ok: false, detail: `init ${failedWith(plain, 3)}` };
      const kept = mode();
      const named = /Kept mode local from \.yakccrc\.json .*init --global` makes it global/.test(
        plain.out,
      );
      const global = go(["--global"]);
      if (global.code !== 0) return { ok: false, detail: `init --global ${failedWith(global, 3)}` };
      const now = mode();
      const told =
        /This project is in global mode\. yakcc will send:/.test(global.out) &&
        /Mode changed by --global: this project was local, now global/.test(global.out);
      return {
        ok: kept === "local" && named && now === "global" && told,
        detail:
          kept !== "local"
            ? `a plain init after --local wrote mode ${kept}`
            : !named
              ? `the plain init did not name init --global: ${tail(plain.out, 3)}`
              : now !== "global"
                ? `init --global wrote mode ${now}`
                : !told
                  ? `init --global did not say what is sent: ${tail(global.out, 3)}`
                  : "kept local and named init --global; --global made it global and said what is sent",
      };
    },
  },
  {
    id: "mode-global",
    part: 2,
    issue: 1661,
    needs: ["shave-ts"],
    what: "A default project says what it sends at `init`, then sends its atoms, graphs, catalog and telemetry",
    async run() {
      const r = await modeRun("global", ["--no-seed"]);
      if (r.failed) return { ok: false, detail: r.failed };
      const told =
        /global mode/.test(r.init.out) &&
        /public domain/.test(r.init.out) &&
        // The CLI as the user can run it again: bare `yakcc` only when that is this version on the
        // PATH, else the pinned npx form (#1667 01-02 05:45, item 6).
        /(?:yakcc|npx yakcc|npx @yakcc\/cli@\S+) init --local/.test(r.init.out);
      const submits = r.requests.filter((q) => q === "POST /v1/blocks/submit").length;
      const telemetry = r.requests.filter((q) => q === "POST /v1/telemetry/ingest").length;
      const named = /sending new atoms to http:\/\/127\.0\.0\.1/.test(r.shave.out);
      // Its graphs and its package's root catalog follow (DEC-COMMONS-FEED-GRAPHS-001, -CATALOGS-001).
      const graphs = r.requests.filter((q) => q === "POST /v1/duc/submit").length;
      const catalogs = r.requests.filter((q) => q === "POST /v1/roots/submit").length;
      return {
        ok:
          told &&
          named &&
          submits === r.stored &&
          r.stored > 0 &&
          graphs > 0 &&
          catalogs > 0 &&
          telemetry > 0,
        detail: !told
          ? "init did not print the notice"
          : !named
            ? "the first send did not name the commons"
            : `${r.stored} atoms stored, ${submits} submitted, ${graphs} graph and ${catalogs} catalog posts, ${telemetry} telemetry posts`,
      };
    },
  },
  {
    id: "telemetry-disabled-sends-none",
    part: 2,
    issue: 1667,
    needs: ["init"],
    what: "With `YAKCC_TELEMETRY_DISABLED=1` in a default (global) project, a session's hooks (prompt, edit, end), a fetch through the MCP server and `commons flush` post no telemetry to a listening collector (the same session with telemetry on posts some); with `YAKCC_AIRGAP=1` in the project with telemetry on they make no connection at all",
    async run() {
      // The steward, #1667 12-26 15:40 item 3: the release notes say the variable sends no
      // telemetry or funnel events, so the gate shows it. It is not airgapped: a global project
      // still sends its atoms to the commons (RELEASE-NOTES; `mode-global`), so commons posts are
      // allowed here and reported, and only `/v1/telemetry/ingest` is counted. Beside it, the
      // steward's 16:10: `YAKCC_AIRGAP=1` in the same project makes no request at all.
      const admitted = JSON.parse(
        readFileSync(join(REPO, "bench", "starter-pack", "seeded.json"), "utf8"),
      ).roots.find((r) => r.package.startsWith("bytes@"));
      if (admitted === undefined) return { ok: false, detail: "seeded.json has no bytes root" };
      const id = `${admitted.package}/${admitted.root.slice(admitted.root.indexOf("/") + 1)}`;
      // `name` is the project's directory; `airgap` runs in a project an earlier call set up.
      const once = (name, disabled, airgap = false) =>
        withListener(`telemetry-${name}${airgap ? "-airgap" : ""}`, async ({ url, seen }) => {
          const dir = join(scratch, `telemetry-disabled-${name}`);
          mkdirSync(join(dir, "src"), { recursive: true });
          writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
          // The packed CLI the gate installed: `.mcp.json` runs `npx -y @yakcc/cli`, which without
          // it fetches the published version instead (the airgapped run reuses the project).
          if (!existsSync(join(dir, "node_modules")))
            symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
          const env = {
            YAKCC_COMMONS_URL: url,
            YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
            YAKCC_TELEMETRY_DISABLED: disabled ? "1" : "",
            YAKCC_TELEMETRY_DIR: join(dir, "telemetry"),
            ...(airgap ? { YAKCC_AIRGAP: "1" } : {}),
          };
          const go = (args, input) => run(bin(), args, { cwd: dir, env, input, timeout: 600_000 });
          if (!airgap) {
            // As the gate's `init` step sets a project up, with Claude Code's hooks and `.mcp.json`.
            const i = go(["init", "--ide", "claude-code"]);
            if (i.code !== 0) return { failed: `init ${failedWith(i, 3)}` };
          }
          // Each run's fetch writes this file afresh.
          rmSync(join(dir, "src", "bytes.ts"), { force: true });
          const telemetry = () => seen().filter((q) => q === "POST /v1/telemetry/ingest").length;
          const failed = [];
          // One session in ten is held out when telemetry is on (#2457), and a held-out session's
          // hooks do nothing; the control tries up to five sessions for one that posts.
          for (let n = 0; n < (disabled ? 1 : 5); n++) {
            const sid = `ship-gate-telemetry-${name}${airgap ? "-airgap" : ""}-${n}`;
            const call = (sub, payload) => {
              const r = go([sub], JSON.stringify({ session_id: sid, cwd: dir, ...payload }));
              if (r.code !== 0) failed.push(`${sub} ${failedWith(r, 2)}`);
            };
            call("hook-prompt", {
              hook_event_name: "UserPromptSubmit",
              prompt: "Format a number of bytes as a human-readable string like 1.31KB.",
            });
            call("hook-intercept", {
              hook_event_name: "PreToolUse",
              tool_name: "Write",
              tool_input: { file_path: join(dir, "src", "sum.ts"), content: SOURCE_HOOK_WRITE },
            });
            call("hook-end", { hook_event_name: "SessionEnd", reason: "exit" });
            // A send that was started may outlive the command.
            await new Promise((r) => setTimeout(r, 3_000));
            if (telemetry() > 0) break;
          }
          const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
          if (entry === undefined) return { failed: ".mcp.json has no yakcc server" };
          const fetched = await mcpSession(
            { ...entry, env: { ...(entry.env ?? {}), ...env } },
            async (request) =>
              (
                await request(
                  "tools/call",
                  { name: "yakcc_get_module", arguments: { id, into: "src/bytes.ts" } },
                  240_000,
                )
              ).result?.isError !== true,
            dir,
          ).catch((e) => {
            failed.push(`fetch: ${e.message}`);
            return false;
          });
          // Airgapped, the flush may refuse to send; what counts is that it connects to nothing.
          const flush = go(["commons", "flush"]);
          if (!airgap && flush.code !== 0 && !/Sent \d+/.test(flush.out))
            failed.push(`commons flush ${failedWith(flush, 2)}`);
          await new Promise((r) => setTimeout(r, 3_000));
          const commons = seen().filter(
            (q) => q.startsWith("POST /v1/") && !q.includes("telemetry"),
          );
          return {
            failed: failed.join("; "),
            fetched: fetched && existsSync(join(dir, "src", "bytes.ts")),
            telemetry: telemetry(),
            commons: commons.length,
            requests: seen(),
          };
        });
      const off = await once("off", true);
      const on = await once("on", false);
      // Airgapped in the project whose session does post (telemetry on): the same calls that
      // reached the listener there reach nothing under the variable. (The control was the
      // telemetry-off project until #2961: its init's mirror was the only request it made, and a
      // default init no longer mirrors, so its zero proved nothing about the variable.)
      const air = await once("on", false, true);
      const failed = [
        off.failed && `off: ${off.failed}`,
        on.failed && `on: ${on.failed}`,
        air.failed && `airgap: ${air.failed}`,
      ]
        .filter(Boolean)
        .join("; ");
      return {
        ok:
          !failed &&
          off.fetched &&
          on.fetched &&
          air.fetched &&
          off.telemetry === 0 &&
          on.telemetry > 0 &&
          // The same calls without airgap do connect, so the airgapped zero is the variable's doing.
          on.requests.length > 0 &&
          air.requests.length === 0,
        detail:
          failed ||
          `telemetry posts: ${off.telemetry} with YAKCC_TELEMETRY_DISABLED=1, ${on.telemetry} without; commons posts ${off.commons} and ${on.commons}; with YAKCC_AIRGAP=1 and telemetry on, ${air.requests.length} requests (${on.requests.length} without)${air.requests.length > 0 ? ` (${[...new Set(air.requests)].slice(0, 3).join(", ")})` : ""}; fetched ${off.fetched}, ${on.fetched} and ${air.fetched}`,
      };
    },
  },
  {
    id: "reuse-gate-subagent",
    part: 2,
    issue: 2957,
    needs: ["init"],
    what: "The reuse gate decides from the session's events, whichever agent acted (#2957): a subagent's lookup, made through the project's MCP server, lets its write through; a subagent that never looks is denied twice, then let through; transcript lines that merely quote the gate's words do not open it; a subagent's report gets no cards and starts no new gate",
    async run() {
      // Claude Code gives the hooks `session_id` and stdio MCP servers `CLAUDE_CODE_SESSION_ID`, the
      // same id for every agent (its env-vars documentation; checked on 2.1.358, #2957). Each case
      // is a session of its own: its id, its sessions directory.
      const binJs = join(project, "node_modules", "@yakcc", "cli", "dist", "bin.js");
      const lines = Array.from({ length: 15 }, (_, i) => `  const v${i} = values[${i}] ?? 0;`);
      const content = `export function sum(values: number[]): number {\n${lines.join("\n")}\n  return v0 + v1;\n}\n`;
      const prompt = "Format a number of bytes as a human-readable string like 1.31KB.";
      const jl = (...objs) => objs.map((o) => `${JSON.stringify(o)}\n`).join("");
      const session = (name) => {
        const home = join(scratch, `gate-subagent-${name}`);
        mkdirSync(home, { recursive: true });
        const sid = `ship-gate-subagent-${name}`;
        const sessions = join(home, "sessions");
        const env = {
          HOME: home,
          USERPROFILE: home,
          YAKCC_SESSIONS_DIR: sessions,
          YAKCC_TELEMETRY_DIR: join(home, "telemetry"),
        };
        const call = (sub, payload) =>
          run(process.execPath, [binJs, sub], {
            env,
            input: JSON.stringify({ session_id: sid, cwd: project, ...payload }),
            timeout: 300_000,
          });
        // The person's prompt: cards, in the transcript as Claude Code keeps them and in the events.
        const shown = call("hook-prompt", { hook_event_name: "UserPromptSubmit", prompt });
        let card = "";
        try {
          card = JSON.parse(shown.stdout).hookSpecificOutput?.additionalContext ?? "";
        } catch {}
        const transcript = join(home, "main.jsonl");
        writeFileSync(
          transcript,
          jl({
            type: "attachment",
            attachment: { type: "hook_additional_context", content: [card] },
          }),
        );
        const write = (agent) =>
          call("hook-intercept", {
            hook_event_name: "PreToolUse",
            transcript_path: transcript,
            ...(agent ? { agent_id: "a1", agent_type: "general-purpose" } : {}),
            tool_name: "Write",
            tool_input: { file_path: join(project, "src", `${name}.ts`), content },
          });
        const lookup = async () => {
          const entry = lookupEntry(project);
          return mcpSession(
            { ...entry, env: { ...entry.env, ...env, CLAUDE_CODE_SESSION_ID: sid } },
            (request) =>
              request(
                "tools/call",
                {
                  name: "yakcc_lookup",
                  arguments: {
                    need: "format bytes as a human-readable string",
                    examples: [{ args: [1337], returns: "1.31KB" }],
                  },
                  _meta: { "claudecode/toolUseId": "toolu_gate_1" },
                },
                300_000,
              ),
          );
        };
        const denied = (r) => /"permissionDecision":\s*"deny"/.test(r.stdout);
        return { card, call, transcript, write, lookup, denied };
      };
      const problems = [];
      // 1. A subagent's lookup, through the MCP server; nothing of it in any transcript.
      const a = session("looks");
      if (a.card === "") problems.push("the prompt showed no modules, so no gate was tested");
      if (!a.denied(a.write(true)))
        problems.push("a subagent that had made no lookup was not held");
      await a.lookup();
      if (a.denied(a.write(true)))
        problems.push("a subagent's write after its lookup through the MCP server was denied");
      // 2. A subagent that never looks: denied twice, then through, with no denial in a transcript.
      const b = session("never");
      const tries = [b.write(true), b.write(true), b.write(true), b.write(true)].map(b.denied);
      if (tries.join() !== "true,true,false,false")
        problems.push(
          `a subagent that never looked was ${tries.map((d) => (d ? "denied" : "allowed")).join(", ")}, not denied twice then allowed`,
        );
      // 3. Two transcript lines that quote the gate's words, and no lookup: still held (gap 1).
      const c = session("quoted");
      const quote = {
        type: "assistant",
        message: { content: [{ type: "text", text: "The yakcc reuse gate held my write." }] },
      };
      writeFileSync(c.transcript, `${readFileSync(c.transcript, "utf8")}${jl(quote, quote)}`);
      if (!c.denied(c.write(false))) problems.push("two lines quoting the gate's words opened it");
      // 4. A lookup, then a subagent's report, then a write: no cards for the report, the write goes through (gap 2).
      const d = session("report");
      await d.lookup();
      const report = d.call("hook-prompt", {
        hook_event_name: "UserPromptSubmit",
        prompt:
          "<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Format a number of bytes as a human-readable string like 1.31KB, written to src/bytes.ts</summary>\n</task-notification>",
      });
      if (report.stdout.trim() !== "")
        problems.push(`a subagent's report was given cards: ${report.stdout.slice(0, 80)}`);
      if (d.denied(d.write(false)))
        problems.push("a write after a lookup and a subagent's report was denied");
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : "a subagent was held, then let through after its lookup through the MCP server; one that never looked was denied twice, then allowed; two quoting lines did not open the gate; a report got no cards and the write after the lookup went through",
      };
    },
  },
  {
    id: "prompt-cards-uncovered",
    part: 2,
    issue: 2957,
    needs: ["init"],
    what: "A request in a domain the pack does not cover (the owner's chess build, and two written blind) is shown no modules and no write of its code is held; a request the pack does cover is still shown its module (the card floor, DEC-MCP-PROMPT-CARD-FLOOR-001; the steward, #2957 06:30 UTC 01-02)",
    async run() {
      const binJs = join(project, "node_modules", "@yakcc", "cli", "dist", "bin.js");
      const lines = Array.from({ length: 15 }, (_, i) => `  const v${i} = values[${i}] ?? 0;`);
      const content = `export function board(values: number[]): number {\n${lines.join("\n")}\n  return v0 + v1;\n}\n`;
      const UNCOVERED = [
        "build me a cli chess game",
        "Make a small React to-do list app with add, complete and delete, saved in localStorage.",
        "Write a Discord bot in TypeScript that rolls dice when someone types !roll 2d6 and replies with the total.",
      ];
      const problems = [];
      const ask = (name, prompt) => {
        const home = join(scratch, `cards-uncovered-${name}`);
        mkdirSync(home, { recursive: true });
        const env = {
          HOME: home,
          USERPROFILE: home,
          YAKCC_SESSIONS_DIR: join(home, "sessions"),
          YAKCC_TELEMETRY_DIR: join(home, "telemetry"),
        };
        const sid = `ship-gate-cards-${name}`;
        const call = (sub, payload) =>
          run(process.execPath, [binJs, sub], {
            env,
            input: JSON.stringify({ session_id: sid, cwd: project, ...payload }),
            timeout: 300_000,
          });
        const shown = call("hook-prompt", { hook_event_name: "UserPromptSubmit", prompt });
        let card = "";
        try {
          card = JSON.parse(shown.stdout).hookSpecificOutput?.additionalContext ?? "";
        } catch {}
        const transcript = join(home, "main.jsonl");
        writeFileSync(
          transcript,
          card
            ? `${JSON.stringify({ type: "attachment", attachment: { type: "hook_additional_context", content: [card] } })}\n`
            : "",
        );
        const write = call("hook-intercept", {
          hook_event_name: "PreToolUse",
          transcript_path: transcript,
          tool_name: "Write",
          tool_input: { file_path: join(project, "src", `${name}.ts`), content },
        });
        const then = (next) => {
          call("hook-prompt", { hook_event_name: "UserPromptSubmit", prompt: next });
          const w = call("hook-intercept", {
            hook_event_name: "PreToolUse",
            transcript_path: transcript,
            tool_name: "Write",
            tool_input: { file_path: join(project, "src", `${name}-next.ts`), content },
          });
          return /"permissionDecision":\s*"deny"/.test(w.stdout);
        };
        return { card, held: /"permissionDecision":\s*"deny"/.test(write.stdout), then };
      };
      UNCOVERED.forEach((prompt, i) => {
        const r = ask(`u${i}`, prompt);
        if (r.card.includes("yakcc searched its module library"))
          problems.push(
            `"${prompt.slice(0, 40)}" was shown modules: ${r.card.match(/id: \S+/g)?.join(", ") ?? r.card.slice(0, 120)}`,
          );
        if (r.held) problems.push(`a write for "${prompt.slice(0, 40)}" was held`);
      });
      const covered = ask(
        "covered",
        "Format a number of bytes as a human-readable string like 1.31KB.",
      );
      if (!covered.card.includes("yakcc searched its module library"))
        problems.push("a request the pack covers (bytes) was shown no modules");
      // The same session's next request is the chess build: the bytes request's cards hold none of its writes.
      if (covered.then(UNCOVERED[0]))
        problems.push(
          "after a covered request, a write for the chess build in the same session was held",
        );
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : "the chess build and two blind-written uncovered requests were shown no modules and their writes went through; the bytes request was still shown its module, and the chess request after it in the same session held nothing",
      };
    },
  },
  {
    id: "lookup-no-narrower-equivalent",
    part: 2,
    issue: 2960,
    needs: ["init"],
    what: 'The no-wrong-reuse rule (#2960 row 1): for "validate a UUID" with one valid v1 UUID, the lookup does not decide the v1-only validator as equivalent to ones that accept every version; it answers ambiguous and names an input on which they differ',
    async run() {
      const entry = lookupEntry(project);
      const r = await mcpSession(entry, (request) =>
        request(
          "tools/call",
          {
            name: "yakcc_lookup",
            arguments: {
              need: "validate a UUID string: true for a well-formed UUID, false otherwise",
              examples: [
                { args: ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"], returns: true },
                { args: ["not-a-uuid"], returns: false },
                { args: [""], returns: false },
              ],
            },
          },
          300_000,
        ),
      );
      const text = r?.result?.content?.[0]?.text ?? JSON.stringify(r).slice(0, 300);
      const head = text.split("\n")[0] ?? "";
      const problems = [];
      if (/^Decision — reuse\b/.test(head)) problems.push(`it decided: ${head.slice(0, 160)}`);
      if (!/^Decision — ambiguous\b/.test(head))
        problems.push(`not ambiguous: ${head.slice(0, 160)}`);
      if (!/They differ on: .*is-uuid@[^"]*#v1/.test(text.replace(/\n/g, " ")))
        problems.push("no input on which the v1-only validator differs is named");
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : `ambiguous, with the difference named: ${head.slice(0, 120)}`,
      };
    },
  },
  {
    id: "reuse-gate-released-files",
    part: 2,
    issue: 2960,
    needs: ["init"],
    what: "The owner's config-linter session (#2960 row 2): after twelve lookups and nine files written, a prompt that asks for no code shows no modules, and none of the nine writes made again is held; nor are they under a later request's cards",
    async run() {
      const binJs = join(project, "node_modules", "@yakcc", "cli", "dist", "bin.js");
      const home = join(scratch, "gate-released");
      mkdirSync(home, { recursive: true });
      const sid = "ship-gate-released";
      const env = {
        HOME: home,
        USERPROFILE: home,
        YAKCC_SESSIONS_DIR: join(home, "sessions"),
        YAKCC_TELEMETRY_DIR: join(home, "telemetry"),
      };
      const call = (sub, payload) =>
        run(process.execPath, [binJs, sub], {
          env,
          input: JSON.stringify({ session_id: sid, cwd: project, ...payload }),
          timeout: 300_000,
        });
      const lines = Array.from({ length: 15 }, (_, i) => `  const v${i} = values[${i}] ?? 0;`);
      const content = (n) =>
        `export function rule${n}(values: number[]): number {\n${lines.join("\n")}\n  return v0 + v${n};\n}\n`;
      const transcript = join(home, "main.jsonl");
      const prompt = (text) => {
        const r = call("hook-prompt", { hook_event_name: "UserPromptSubmit", prompt: text });
        let card = "";
        try {
          card = JSON.parse(r.stdout).hookSpecificOutput?.additionalContext ?? "";
        } catch {}
        if (card)
          writeFileSync(
            transcript,
            `${existsSync(transcript) ? readFileSync(transcript, "utf8") : ""}${JSON.stringify({ type: "attachment", attachment: { type: "hook_additional_context", content: [card] } })}\n`,
          );
        return card;
      };
      const writeAll = () =>
        Array.from({ length: 9 }, (_, n) =>
          /"permissionDecision":\s*"deny"/.test(
            call("hook-intercept", {
              hook_event_name: "PreToolUse",
              transcript_path: transcript,
              tool_name: "Write",
              tool_input: {
                file_path: join(project, "src", "lint", `rule${n}.ts`),
                content: content(n),
              },
            }).stdout,
          ),
        ).filter(Boolean).length;
      writeFileSync(transcript, "");
      const problems = [];
      const covered = "Format a number of bytes as a human-readable string like 1.31KB.";
      if (!prompt(covered))
        problems.push("the covered request was shown no modules, so no gate was tested");
      const entry = lookupEntry(project);
      await mcpSession(
        { ...entry, env: { ...entry.env, ...env, CLAUDE_CODE_SESSION_ID: sid } },
        async (request) => {
          for (let i = 0; i < 12; i++)
            await request(
              "tools/call",
              {
                name: "yakcc_lookup",
                arguments: {
                  need: "format bytes as a human-readable string",
                  examples: [{ args: [1337 + i], returns: "x" }],
                },
              },
              300_000,
            );
        },
      );
      const first = writeAll();
      if (first > 0) problems.push(`${first} of nine writes after twelve lookups were held`);
      const offCard = prompt("Turn off the source-write hook");
      if (offCard)
        problems.push(
          `a prompt that asks for no code was shown modules: ${offCard.match(/id: \S+/g)?.join(", ") ?? offCard.slice(0, 80)}`,
        );
      const again = writeAll();
      if (again > 0) problems.push(`${again} of the nine writes made again after it were held`);
      prompt(covered);
      const later = writeAll();
      if (later > 0) problems.push(`${later} of the nine were held under a later request's cards`);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : "twelve lookups, nine writes through; the non-code prompt was shown nothing, and none of the nine made again was held, then or under a later request's cards",
      };
    },
  },
  {
    id: "session-end-contribute-subagent",
    part: 2,
    issue: 2957,
    needs: ["init"],
    what: "At a session's end, in a default (global) project, the function a subagent wrote after a lookup the MCP server answered `none` is sent, exactly that function, with its `writtenInsteadOf` link, though nothing of the lookup or the write is in the main transcript; a `local` project sends nothing (the steward, #2957 05:50 UTC 01-02)",
    async run() {
      const binJs = join(project, "node_modules", "@yakcc", "cli", "dist", "bin.js");
      const fn = `export function weightedMix(a: number, b: number): number {\n  const x = a * 7;\n  const y = b * 3;\n  return x - y + 11;\n}\n`;
      const once = (name, initArgs) =>
        withListener(`end-sub-${name}`, async ({ url, seen, bodies }) => {
          const dir = join(scratch, `session-end-sub-${name}`);
          mkdirSync(join(dir, "src"), { recursive: true });
          writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
          const sid = `ship-gate-end-sub-${name}`;
          const env = {
            HOME: dir,
            USERPROFILE: dir,
            YAKCC_SESSIONS_DIR: join(dir, "sessions"),
            YAKCC_COMMONS_URL: url,
            YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
            YAKCC_TELEMETRY_DISABLED: "1",
          };
          const i = run(bin(), ["init", "--no-seed", "--skip-hooks", ...initArgs], {
            cwd: dir,
            env,
          });
          if (i.code !== 0) return { failed: `init exited ${i.code}: ${tail(i.out, 2)}` };
          // The main agent's lookup, answered by the seeded project's MCP server under this session.
          const entry = lookupEntry(project);
          const answer = await mcpSession(
            { ...entry, env: { ...entry.env, ...env, CLAUDE_CODE_SESSION_ID: sid } },
            (request) =>
              request(
                "tools/call",
                {
                  name: "yakcc_lookup",
                  arguments: {
                    need: "seven times a minus three times b plus eleven",
                    examples: [
                      { args: [1, 2], returns: 12 },
                      { args: [0, 0], returns: 11 },
                    ],
                  },
                  _meta: { "claudecode/toolUseId": "toolu_gate_end" },
                },
                300_000,
              ),
          );
          const said = answer?.result?.content?.[0]?.text ?? "";
          // The subagent's write, through the edit hook; the main transcript holds neither.
          const transcript = join(dir, "main.jsonl");
          writeFileSync(transcript, "");
          const w = run(process.execPath, [binJs, "hook-intercept"], {
            cwd: dir,
            env,
            input: JSON.stringify({
              session_id: sid,
              cwd: dir,
              transcript_path: transcript,
              agent_id: "a1",
              agent_type: "general-purpose",
              hook_event_name: "PreToolUse",
              tool_name: "Write",
              tool_input: { file_path: join(dir, "src", "mix.ts"), content: fn },
            }),
          });
          const h = run(bin(), ["hook-end"], {
            cwd: dir,
            env,
            input: JSON.stringify({ session_id: sid, cwd: dir, transcript_path: transcript }),
          });
          if (h.code !== 0) return { failed: `hook-end exited ${h.code}: ${tail(h.out, 2)}` };
          for (let until = Date.now() + 60_000; Date.now() < until; ) {
            if (seen().some((q) => q === "POST /v1/blocks/submit")) break;
            await new Promise((r) => setTimeout(r, 1_000));
          }
          await new Promise((r) => setTimeout(r, 3_000));
          const sent = bodies();
          return {
            said,
            write: w,
            posts: seen().filter((q) => q.startsWith("POST ")),
            withLinks: sent.filter(
              (b) => /"writtenInsteadOf":\[\{/.test(b) && b.includes("weightedMix"),
            ),
            submits: sent.filter((b) => b.includes('"blockMerkleRoot"')),
          };
        });
      const global = await once("global", []);
      const local = await once("local", ["--local"]);
      const problems = [
        global.failed && `global: ${global.failed}`,
        local.failed && `local: ${local.failed}`,
        !global.failed &&
          !/Decision — none\b/.test(global.said) &&
          `global: the lookup did not answer none: ${global.said.slice(0, 120)}`,
        !global.failed &&
          global.withLinks.length !== 1 &&
          `global: ${global.withLinks.length} submissions carried the subagent's function with its link (${global.posts.join(", ") || "no posts"})`,
        !global.failed &&
          global.submits.length !== 1 &&
          `global: ${global.submits.length} atom submissions, not 1`,
        !local.failed && local.posts.length > 0 && `local: sent ${local.posts.join(", ")}`,
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : "global: the subagent's `weightedMix`, written after a lookup that answered none, sent once with its link; local: nothing posted",
      };
    },
  },
  {
    id: "hook-contribute",
    part: 2,
    issue: 1654,
    needs: ["init"],
    what: 'The edit hook in a default (global) project: with `hook.contribute` off, as `init` leaves it, it stores the code it atomizes locally and sends none of it; with `"hook": { "contribute": true }`, it sends each atom it stored, as `POST /v1/blocks/submit`, and nothing else of the code',
    async run() {
      // INTEGRATION.md's edit hook, step 3, and REGISTRY.md (#1654; the steward's 17:40 item 3 on
      // #1667). The commons and the telemetry endpoint are a listener; telemetry is on, so its
      // posts are read too. The hook atomizes in a detached process, so the step waits for the
      // atom in the project's registry, then for what that process sends.
      const lines = SOURCE_HOOK_WRITE.split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 3);
      const once = (name, contribute) =>
        withListener(`hook-${name}`, async ({ url, seen, bodies }) => {
          const dir = join(scratch, `hook-contribute-${name}`);
          mkdirSync(join(dir, "src"), { recursive: true });
          writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
          const env = {
            YAKCC_COMMONS_URL: url,
            YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
            YAKCC_TELEMETRY_DISABLED: "",
          };
          const i = run(bin(), ["init", "--no-seed", "--skip-hooks"], { cwd: dir, env });
          if (i.code !== 0) return { failed: `init exited ${i.code}: ${tail(i.out, 2)}` };
          if (contribute) {
            const rc = JSON.parse(readFileSync(join(dir, ".yakccrc.json"), "utf8"));
            writeFileSync(
              join(dir, ".yakccrc.json"),
              JSON.stringify({ ...rc, hook: { contribute: true } }, null, 2),
            );
          }
          // One session in ten is held out when telemetry is on in a global project (#2457): the
          // hook does nothing in it, and writes no session file. Such a session is counted, and
          // the write is made again in the next session.
          let h;
          let sid;
          let heldOut = 0;
          for (let n = 0; n < 8; n++) {
            sid = `ship-gate-hook-${name}-${n}`;
            h = run(bin(), ["hook-intercept"], {
              cwd: dir,
              env,
              input: JSON.stringify({
                session_id: sid,
                hook_event_name: "PreToolUse",
                tool_name: "Write",
                tool_input: {
                  file_path: join(dir, "src", "squares.ts"),
                  content: SOURCE_HOOK_WRITE,
                },
              }),
            });
            if (h.code !== 0)
              return { failed: `hook-intercept exited ${h.code}: ${tail(h.out, 2)}` };
            if (existsSync(join(home, ".yakcc", "sessions", `${sid}.json`))) break;
            heldOut++;
          }
          const Database = createRequire(join(project, "package.json"))("better-sqlite3");
          const stored = () => {
            const path = join(dir, ".yakcc", "registry.sqlite");
            if (!existsSync(path)) return [];
            const db = new Database(path, { readonly: true });
            try {
              return db
                .prepare("SELECT block_merkle_root AS r FROM blocks")
                .all()
                .map((x) => x.r);
            } catch {
              return [];
            } finally {
              db.close();
            }
          };
          for (const until = Date.now() + 60_000; stored().length === 0 && Date.now() < until; )
            await new Promise((r) => setTimeout(r, 1_000));
          // The background process's sends, after its atom is stored.
          await new Promise((r) => setTimeout(r, 6_000));
          const posts = seen().filter((q) => q.startsWith("POST "));
          const sent = bodies();
          return {
            heldOut,
            hookSaid: `exit ${h.code}, ${h.out.trim().slice(0, 300) || "nothing on its output"}, ${heldOut} sessions held out`,
            stored: stored(),
            posts,
            submits: posts.filter((q) => q === "POST /v1/blocks/submit").length,
            submitted: sent
              .map((b) => /"blockMerkleRoot":"([0-9a-f]{64})"/.exec(b)?.[1])
              .filter(Boolean),
            // Bodies that carry the code: its function's name or one of its lines.
            withCode: sent.filter(
              (b) => b.includes("sumOfSquares") || lines.some((l) => b.includes(l)),
            ),
            telemetryWithCode: sent.filter(
              (b) =>
                b.includes('"events"') &&
                (b.includes("sumOfSquares") || lines.some((l) => b.includes(l))),
            ),
          };
        });
      const off = await once("off", false);
      const on = await once("on", true);
      const sameSet = (a, b) =>
        a.length === b.length && [...a].sort().join() === [...b].sort().join();
      const otherPosts = (r) =>
        r.posts.filter((q) => q !== "POST /v1/blocks/submit" && q !== "POST /v1/telemetry/ingest");
      const problems = [
        off.failed && `off: ${off.failed}`,
        on.failed && `on: ${on.failed}`,
        !off.failed &&
          off.stored.length === 0 &&
          `off: the hook stored no atom, so its silence shows nothing (${off.hookSaid})`,
        !off.failed &&
          off.withCode.length > 0 &&
          `off: ${off.withCode.length} posts carried the code`,
        !off.failed && off.submits > 0 && `off: ${off.submits} atom submissions`,
        !off.failed && otherPosts(off).length > 0 && `off: sent ${otherPosts(off).join(", ")}`,
        !on.failed && on.stored.length === 0 && `on: the hook stored no atom (${on.hookSaid})`,
        !on.failed &&
          !sameSet(on.submitted, on.stored) &&
          `on: submitted ${on.submitted.length} atoms (${on.submitted.map((r) => r.slice(0, 8)).join(", ")}), stored ${on.stored.length} (${on.stored.map((r) => r.slice(0, 8)).join(", ")})`,
        !on.failed && otherPosts(on).length > 0 && `on: also sent ${otherPosts(on).join(", ")}`,
        !on.failed && on.telemetryWithCode.length > 0 && "on: telemetry carried the code",
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : `off: ${off.stored.length} atom stored locally, 0 of the code sent (${off.posts.length} telemetry posts, none with code); on: the ${on.stored.length} stored atom sent as ${on.submits} \`POST /v1/blocks/submit\`, nothing else of the code${off.heldOut + on.heldOut > 0 ? `; ${off.heldOut + on.heldOut} held-out sessions, which did nothing` : ""}`,
      };
    },
  },
  {
    id: "session-end-contribute",
    part: 2,
    issue: 1667,
    needs: ["init"],
    what: "At a session's end, in a default (global) project, the one pure function the session wrote after a lookup with stated examples, which reproduces every one of them, is stored and sent with its `writtenInsteadOf` links, as `POST /v1/blocks/submit`; not a second function in the same file, a later unrelated file, a write after a lookup with no examples, or an impure function that reproduces its lookup's examples; a `local` and an `airgapped` project send nothing; `init` says in its output what will be sent (the steward, #1667 14:50 and 16:00 UTC 12-31)",
    async run() {
      // The transcript is a session's own record. Only `sumOfSquares` may be sent: it is pure and
      // reproduces the examples of the lookup before it. Each other function is one of the steward's
      // cases (16:00): a write before any lookup; a write after a lookup with no examples; a second
      // function in the same file that does not reproduce them; a later unrelated file; and an
      // impure function that does reproduce its own lookup's examples. hook-end starts the
      // contributing process detached, so the step waits for what it sends.
      const NOT_SENT = [
        "notAfterALookup",
        "noExamplesAsked",
        "secondInFile",
        "laterUnrelated",
        "laterUnrelatedTwo",
        "laterUnrelatedThree",
        "impureSquares",
      ];
      const fn3 = (name, params, body) =>
        `export function ${name}(${params}): number {\n  const a = 1;\n  const b = 2;\n  return ${body};\n}\n`;
      const noExamples = fn3("noExamplesAsked", "x: number", "x * a + b");
      const second = fn3("secondInFile", "x: number", "x - a - b");
      const unrelated = [
        fn3("laterUnrelated", "x: number", "x * b - a"),
        fn3("laterUnrelatedTwo", "x: number", "x + a * b"),
        fn3("laterUnrelatedThree", "x: number", "(x + a) * b"),
      ].join("\n");
      const impure = `let hits = 0;
export function impureSquares(values: readonly number[]): number {
  hits++;
  let total = 0;
  for (const v of values) total += v * v;
  return total;
}
`;
      const NONE_ANSWER =
        "Decision — none: no candidate reproduces every example: write it yourself.\n1. pure-math@1 › sumOf\n   id: pure-math@1.0.0/index.js#sumOf";
      const other = `export function notAfterALookup(a: number, b: number): number {
  const s = a + b;
  const d = a - b;
  return s * d;
}
`;
      const tool = (id, name, input) =>
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "tool_use", id, name, input }] },
        });
      const answer = (id, text) =>
        JSON.stringify({
          type: "user",
          message: {
            content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }],
          },
        });
      const once = (name, initArgs) =>
        withListener(`end-${name}`, async ({ url, seen, bodies }) => {
          const dir = join(scratch, `session-end-${name}`);
          mkdirSync(join(dir, "src"), { recursive: true });
          writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
          const env = {
            YAKCC_COMMONS_URL: url,
            YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
            YAKCC_TELEMETRY_DISABLED: "1",
          };
          const i = run(bin(), ["init", "--no-seed", "--skip-hooks", ...initArgs], {
            cwd: dir,
            env,
          });
          if (i.code !== 0) return { failed: `init exited ${i.code}: ${tail(i.out, 2)}` };
          const transcript = join(dir, "session.jsonl");
          writeFileSync(
            transcript,
            [
              tool("w0", "Write", { file_path: join(dir, "src", "other.ts"), content: other }),
              tool("l0", "mcp__yakcc__yakcc_lookup", { need: "scale and shift a number" }),
              answer("l0", NONE_ANSWER),
              tool("w0b", "Write", {
                file_path: join(dir, "src", "scale.ts"),
                content: noExamples,
              }),
              tool("l1", "mcp__yakcc__yakcc_lookup", {
                need: "the sum of the squares of a list of numbers",
                examples: [{ args: [[1, 2]], returns: 5 }],
              }),
              answer("l1", NONE_ANSWER),
              tool("w1", "Write", {
                file_path: join(dir, "src", "squares.ts"),
                content: `${second}\n${SOURCE_HOOK_WRITE}`,
              }),
              tool("w2", "Write", { file_path: join(dir, "src", "later.ts"), content: unrelated }),
              tool("l2", "mcp__yakcc__yakcc_lookup", {
                need: "the sum of the squares, counted",
                examples: [{ args: [[2, 3]], returns: 13 }],
              }),
              answer("l2", NONE_ANSWER),
              tool("w3", "Write", { file_path: join(dir, "src", "impure.ts"), content: impure }),
            ].join("\n"),
          );
          const h = run(bin(), ["hook-end"], {
            cwd: dir,
            env,
            input: JSON.stringify({
              session_id: `ship-gate-end-${name}`,
              cwd: dir,
              transcript_path: transcript,
            }),
          });
          if (h.code !== 0) return { failed: `hook-end exited ${h.code}: ${tail(h.out, 2)}` };
          for (let until = Date.now() + 60_000; Date.now() < until; ) {
            if (seen().some((q) => q === "POST /v1/blocks/submit")) break;
            await new Promise((r) => setTimeout(r, 1_000));
          }
          // A local or airgapped project waits the whole minute: nothing may arrive in it.
          await new Promise((r) => setTimeout(r, 3_000));
          const sent = bodies();
          return {
            notice: i.out,
            posts: seen().filter((q) => q.startsWith("POST ")),
            submits: sent.filter((b) => b.includes('"blockMerkleRoot"')),
            withLinks: sent.filter(
              (b) => /"writtenInsteadOf":\[\{/.test(b) && b.includes("sumOfSquares"),
            ),
            withOther: sent.filter((b) => NOT_SENT.some((n) => b.includes(n))),
          };
        });
      const global = await once("global", []);
      const local = await once("local", ["--local"]);
      const air = await once("airgapped", ["--airgapped"]);
      const problems = [
        global.failed && `global: ${global.failed}`,
        local.failed && `local: ${local.failed}`,
        air.failed && `airgapped: ${air.failed}`,
        !global.failed &&
          !/a function your agent writes when no existing atom fits, and that passes the examples it searched with,\s+is sent to the public commons at the end of the session, with the atoms it was written instead of;\s+nothing else the session writes or edits is sent; `(?:yakcc|npx yakcc|npx @yakcc\/cli@\S+) init --local` sends nothing/.test(
            global.notice,
          ) &&
          "global: init's output does not say what a session's end sends",
        !global.failed &&
          global.withLinks.length !== 1 &&
          `global: ${global.withLinks.length} submissions carried the function written after the lookup with its links (${global.posts.join(", ") || "no posts"})`,
        !global.failed &&
          global.submits.length !== 1 &&
          `global: ${global.submits.length} atom submissions, not 1`,
        !global.failed &&
          global.withOther.length > 0 &&
          `global: a function that must not be sent was (${NOT_SENT.filter((n) => global.withOther.some((b) => b.includes(n))).join(", ")})`,
        !global.failed &&
          global.posts.some((q) => q !== "POST /v1/blocks/submit") &&
          `global: also sent ${global.posts.filter((q) => q !== "POST /v1/blocks/submit").join(", ")}`,
        !local.failed && local.posts.length > 0 && `local: sent ${local.posts.join(", ")}`,
        !air.failed && air.posts.length > 0 && `airgapped: sent ${air.posts.join(", ")}`,
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : `global: init said what is sent; \`sumOfSquares\` sent once with its link; not sent: ${NOT_SENT.join(", ")}; nothing else posted; local and airgapped: nothing posted`,
      };
    },
  },
  {
    id: "commons-flush",
    part: 2,
    issue: 2306,
    needs: ["init"],
    what: "What a default project could not send stays queued: `commons status` counts it, `commons flush` sends it to a receiver (a local `federation serve`), the receiver holds every atom and graph accepted, and `commons status` then counts nothing queued",
    async run() {
      // REGISTRY.md's queue and INTERFACES' `commons status` and `commons flush` rows (#2306; the
      // steward's 17:40 item 3 on #1667). The shave runs with the commons unreachable, so its
      // sends are queued; the flush goes to an empty registry served on this machine.
      const dir = join(scratch, "commons-flush");
      const receiver = join(scratch, "commons-flush-receiver");
      mkdirSync(join(dir, "src"), { recursive: true });
      mkdirSync(receiver, { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
      writeFileSync(join(dir, "src", "clamp.ts"), SOURCE_TS);
      writeFileSync(join(receiver, "package.json"), '{"name":"receiver","version":"1.0.0"}');
      const dead = { YAKCC_COMMONS_URL: "http://127.0.0.1:9" };
      const go = (args, env = dead, cwd = dir) => run(bin(), args, { cwd, env, timeout: 900_000 });
      const r0 = go(["init", "--local", "--no-seed", "--skip-hooks"], {}, receiver);
      const i = go(["init", "--no-seed", "--skip-hooks"]);
      const shave = go(["shave", "src", "--offline"]);
      const failed = [
        ["receiver init", r0],
        ["init", i],
        ["shave", shave],
      ].find(([, r]) => r.code !== 0);
      if (failed)
        return {
          ok: false,
          detail: `${failed[0]} exited ${failed[1].code}: ${tail(failed[1].out, 3)}`,
        };
      const queued = (out) => ({
        atoms: Number(/Queued, not confirmed sent: (\d+) atoms/.exec(out)?.[1] ?? -1),
        graphs: Number(
          /Queued, not confirmed sent: (\d+) graph implementations/.exec(out)?.[1] ?? -1,
        ),
        catalogs: Number(/(\d+) package catalogs/.exec(out)?.[1] ?? -1),
      });
      const before = go(["commons", "status"]);
      const q0 = queued(before.out);
      const receiverDb = join(receiver, ".yakcc", "registry.sqlite");
      const Database = createRequire(join(project, "package.json"))("better-sqlite3");
      const rows = (path, sql) => {
        const db = new Database(path, { readonly: true });
        try {
          return db.prepare(sql).all();
        } finally {
          db.close();
        }
      };
      const flushed = await whileServing(receiverDb, async (url) => {
        const flush = go(["commons", "flush"], { YAKCC_COMMONS_URL: url });
        const after = go(["commons", "status"], { YAKCC_COMMONS_URL: url });
        return { flush, after };
      }).catch((e) => ({ error: e.message }));
      if (flushed.error) return { ok: false, detail: flushed.error };
      const q1 = queued(flushed.after.out);
      const sentAtoms = Number(/Sent (\d+) atoms/.exec(flushed.flush.out)?.[1] ?? -1);
      const sentGraphs = Number(
        /Sent (\d+) of \d+ graph implementations/.exec(flushed.flush.out)?.[1] ?? -1,
      );
      const projectDb = join(dir, ".yakcc", "registry.sqlite");
      const mine = rows(projectDb, "SELECT block_merkle_root AS r FROM blocks").map((x) => x.r);
      const held = new Set(
        rows(receiverDb, "SELECT block_merkle_root AS r FROM blocks").map((x) => x.r),
      );
      const myGraphs = rows(
        projectDb,
        "SELECT spec_hash AS s, graph_root AS g FROM duc_implementations WHERE submitted_at > 0",
      );
      const theirs = new Set(
        rows(receiverDb, "SELECT spec_hash AS s, graph_root AS g FROM duc_implementations").map(
          (x) => `${x.s}|${x.g}`,
        ),
      );
      const missingAtoms = mine.filter((r) => !held.has(r));
      const missingGraphs = myGraphs.filter((x) => !theirs.has(`${x.s}|${x.g}`));
      const problems = [
        !(q0.atoms > 0 && q0.graphs > 0) &&
          `before the flush, \`commons status\` counted ${q0.atoms} atoms and ${q0.graphs} graph implementations queued: ${tail(before.out, 3)}`,
        flushed.flush.code !== 0 &&
          `\`commons flush\` exited ${flushed.flush.code}: ${tail(flushed.flush.out, 3)}`,
        sentAtoms !== q0.atoms && `the flush sent ${sentAtoms} of ${q0.atoms} queued atoms`,
        !(sentGraphs > 0) &&
          `the flush sent ${sentGraphs} graph implementations: ${tail(flushed.flush.out, 3)}`,
        !(q1.atoms === 0 && q1.graphs === 0 && q1.catalogs === 0) &&
          `after the flush, \`commons status\` counted ${q1.atoms} atoms, ${q1.graphs} graph implementations and ${q1.catalogs} catalogs queued`,
        missingAtoms.length > 0 &&
          `${missingAtoms.length} of the project's ${mine.length} atoms are not in the receiver`,
        missingGraphs.length > 0 &&
          `${missingGraphs.length} graphs marked sent are not in the receiver`,
      ].filter(Boolean);
      return {
        ok: problems.length === 0,
        detail: problems.length
          ? problems.join("; ")
          : `queued ${q0.atoms} atoms, ${q0.graphs} graph implementations and ${q0.catalogs} catalogs with the commons unreachable; \`commons flush\` sent ${sentAtoms} atoms and ${sentGraphs} graphs to a local receiver, which holds all ${mine.length} atoms and ${myGraphs.length} graphs; \`commons status\` then counted 0 queued`,
      };
    },
  },
  {
    id: "shave-no-init-sends-nothing",
    part: 2,
    issue: 1667,
    needs: ["shave-ts"],
    what: "A shave where no one ran `init` stores its atoms, sends nothing to the commons, and says so",
    async run() {
      // The owner's decision (12-21): a fresh install is global and says so on init's first screen.
      // A directory with no .yakccrc.json never showed that, so nothing leaves it (steward 12-24
      // 00:40, item 2). mode-global, beside this, is the same shave after `init`, which sends.
      const dir = join(scratch, "no-init");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "clamp.ts"), SOURCE_TS);
      return withListener("no-init", async ({ url, seen }) => {
        // No `.yakcc/` here either, so the registry is named.
        const shave = run(
          bin(),
          ["shave", "src", "--offline", "--registry", join(dir, "registry.sqlite")],
          {
            cwd: dir,
            env: {
              YAKCC_COMMONS_URL: url,
              YAKCC_TELEMETRY_ENDPOINT: `${url}/v1/telemetry/ingest`,
              YAKCC_TELEMETRY_DISABLED: "",
            },
            timeout: 900_000,
          },
        );
        // A send that was started may outlive the command.
        await new Promise((r) => setTimeout(r, 4_000));
        const stored = Number(/stored: (\d+) new/.exec(shave.out)?.[1] ?? 0);
        const requests = seen();
        const said =
          /nothing was sent to the commons/.test(shave.out) && /yakcc init/.test(shave.out);
        return {
          ok: shave.code === 0 && stored > 0 && requests.length === 0 && said,
          detail:
            shave.code !== 0
              ? `shave exited ${shave.code}: ${tail(shave.out, 3)}`
              : requests.length > 0
                ? `${requests.length} requests reached the commons: ${requests.slice(0, 3).join(", ")}`
                : !said
                  ? "the shave did not say that nothing was sent"
                  : `${stored} atoms stored, 0 requests, and the line printed`,
        };
      });
    },
  },
  {
    id: "arms",
    part: 2,
    issue: 2034,
    needs: ["mode-local", "mode-airgapped", "mode-global", "mcp-starts"],
    what: "A global project is given an experiment arm at `init`, in its .yakccrc.json, and every funnel event carries it; a local or airgapped project is given none",
    async run(ctx) {
      // DEC-FIELD-FEEDBACK-001 point 6: the arm is seen in the project file, and recorded.
      const rcOf = (name) =>
        JSON.parse(readFileSync(join(scratch, `mode-${name}`, ".yakccrc.json"), "utf8"));
      const global = rcOf("global");
      if (typeof global.arm !== "string" || global.arm === "")
        return {
          ok: false,
          detail: `the global project's file names no arm: ${JSON.stringify(global)}`,
        };
      // A project set up `--airgapped`: mode-airgapped's is set up under YAKCC_AIRGAP=1, which is
      // not recorded, so its file says global (#1667 01-02 05:30).
      const airgappedDir = join(scratch, "arms-airgapped");
      mkdirSync(airgappedDir, { recursive: true });
      const made = yakcc(["init", "--airgapped", "--no-seed", "--skip-hooks"], {
        cwd: airgappedDir,
        timeout: 900_000,
      });
      if (made.code !== 0) return { ok: false, detail: `init --airgapped ${failedWith(made, 3)}` };
      const airgapped = JSON.parse(readFileSync(join(airgappedDir, ".yakccrc.json"), "utf8"));
      for (const [name, rc] of [
        ["local", rcOf("local")],
        ["airgapped", airgapped],
      ])
        if (rc.arm !== undefined)
          return { ok: false, detail: `the ${name} project was given arm ${rc.arm}` };
      const dir = join(scratch, "mode-global");
      // A session in the global project, in its own arm and then with YAKCC_ARM naming the asks
      // arm; recorded on this machine only (YAKCC_LOCAL), so the arm is read from the file.
      const session = async (tag, armEnv) => {
        const telemetry = join(scratch, `arms-${tag}`);
        const props = await mcpSession(
          {
            command: bin(),
            args: ["mcp"],
            env: {
              ...(ctx.mcpEntry.env ?? {}),
              YAKCC_REGISTRY_PATH: join(project, ".yakcc", "registry.sqlite"),
              YAKCC_TELEMETRY_DIR: telemetry,
              YAKCC_LOCAL: "1",
              ...armEnv,
            },
          },
          async (request) => {
            const listed = await request("tools/list", {}, 60_000);
            await request(
              "tools/call",
              { name: "yakcc_find_modules", arguments: { need: "Clamp a number into a range" } },
              240_000,
            );
            const find = (listed.result?.tools ?? []).find((t) => t.name === "yakcc_find_modules");
            return Object.keys(find?.inputSchema?.properties ?? {});
          },
          dir,
        );
        const funnel = join(telemetry, "funnel");
        const envelopes = (existsSync(funnel) ? readdirSync(funnel) : []).flatMap((f) =>
          readFileSync(join(funnel, f), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l)),
        );
        return {
          props,
          arms: [...new Set(envelopes.map((e) => e.context?.arm))],
          n: envelopes.length,
        };
      };
      try {
        const own = await session("own", {});
        if (own.n === 0) return { ok: false, detail: "the session recorded no events" };
        if (own.arms.length !== 1 || own.arms[0] !== global.arm)
          return {
            ok: false,
            detail: `events carry arm(s) ${own.arms.join(", ")}, the file names ${global.arm}`,
          };
        const asks = await session("asks", { YAKCC_ARM: "asks-on" });
        if (asks.arms.length !== 1 || asks.arms[0] !== "asks-on")
          return {
            ok: false,
            detail: `with YAKCC_ARM=asks-on, events carry ${asks.arms.join(", ")}`,
          };
        // The asks arm's tool takes an answer; the default's does not (#2023, off by default).
        const ownAsks = global.arm === "asks-on";
        if (own.props.includes("round") !== ownAsks || !asks.props.includes("round"))
          return {
            ok: false,
            detail: `find_modules arguments: own arm ${own.props.join(",")}; asks arm ${asks.props.join(",")}`,
          };
        return {
          ok: true,
          detail: `global project in arm ${global.arm}, ${own.n} events carry it; YAKCC_ARM=asks-on: ${asks.n} events, round offered; local and airgapped: no arm`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "arms-compare",
    part: 2,
    issue: 2034,
    needs: ["arms"],
    what: "`yakcc stats --funnel --arms` compares each experiment arm with the default arm over the same window, metric by metric, by the drift rule",
    async run() {
      // The arms step's two sessions, the global project's own arm and YAKCC_ARM=asks-on, read
      // together: a real event from each arm, too few to call a difference.
      const merged = join(scratch, "arms-compare");
      mkdirSync(join(merged, "funnel"), { recursive: true });
      for (const tag of ["own", "asks"]) {
        const dir = join(scratch, `arms-${tag}`, "funnel");
        // Each session keeps its own id: under a shell that sets CLAUDE_CODE_SESSION_ID, both
        // sessions record that one id, and read together they would be one session.
        for (const f of existsSync(dir) ? readdirSync(dir) : [])
          writeFileSync(
            join(merged, "funnel", `${tag}-${f}`),
            readFileSync(join(dir, f), "utf8")
              .split("\n")
              .filter(Boolean)
              .map((l) => {
                const e = JSON.parse(l);
                return `${JSON.stringify({ ...e, sessionId: `${tag}-${e.sessionId}` })}\n`;
              })
              .join(""),
          );
      }
      const read = (telemetry) => {
        const r = yakcc(["stats", "--funnel", "--arms", "--json"], {
          env: { YAKCC_TELEMETRY_DIR: telemetry },
        });
        if (r.code !== 0) throw new Error(tail(r.out));
        return JSON.parse(r.stdout);
      };
      try {
        const real = read(merged);
        const asks = real.arms?.find((a) => a.arm === "asks-on");
        if (real.kind !== "funnel-arms" || asks === undefined)
          return { ok: false, detail: `report: ${JSON.stringify(real).slice(0, 300)}` };
        // The global project's own arm is the default unless asks-on has been given a share.
        if (real.baseline !== "default" || real.baselineReport.sessions < 1)
          return {
            ok: false,
            detail: `baseline: ${real.baseline}, ${real.baselineReport?.sessions} session(s)`,
          };
        const searched = asks.metrics["reuse.decided-per-search"];
        if (searched?.verdict !== "too-few" && searched?.verdict !== "no-value")
          return { ok: false, detail: `one session a side gave ${JSON.stringify(searched)}` };
        // Forty sessions a side, written as the recorder writes them: 10 and 30 decided of 40.
        const synthetic = join(scratch, "arms-compare-40");
        mkdirSync(join(synthetic, "funnel"), { recursive: true });
        const t = Date.now() - 60_000;
        for (const [arm, reuse] of [
          ["default", 10],
          ["asks-on", 30],
        ])
          for (let i = 0; i < 40; i++)
            writeFileSync(
              join(synthetic, "funnel", `${arm}-${i}.jsonl`),
              `${JSON.stringify({
                schemaVersion: 3,
                sessionId: `${arm}-${i}`,
                emittedAt: t + i,
                source: {
                  cliVersion: "0",
                  platform: process.platform,
                  nodeVersion: process.version,
                },
                context: { arm },
                events: [
                  {
                    t: t + i,
                    kind: "search",
                    tool: "yakcc_find_modules",
                    examples: 2,
                    spec: false,
                    decision: i < reuse ? "reuse" : "none",
                    ms: 5,
                  },
                ],
              })}\n`,
            );
        const forty = read(synthetic).arms?.[0]?.metrics?.["reuse.decided-per-search"];
        if (forty?.verdict !== "differs")
          return { ok: false, detail: `25% against 75% of 40 gave ${JSON.stringify(forty)}` };
        return {
          ok: true,
          detail: `real: asks-on (${asks.report.sessions}) against default (${real.baselineReport.sessions}), decided-per-search ${searched.verdict}; 40 a side, 25% against 75%: differs (+${forty.delta.toFixed(2)}, threshold ${forty.threshold.toFixed(3)})`,
        };
      } catch (e) {
        return { ok: false, detail: e.message };
      }
    },
  },
  {
    id: "emit-c-statics",
    part: 3,
    issue: 1652,
    needs: ["init"],
    what: "A shaved C function that reads its unit's statics emits to native and gives what the C gives",
    async run() {
      if (["llc", "clang", "cc"].some((t) => run(t, ["--version"]).code !== 0))
        return { skipped: "llc, clang and cc are not all on the PATH" };
      const dir = join(project, "ticket");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "ticket.c"), SOURCE_C_STATICS);
      const registry = join(scratch, "statics.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaved = yakcc(["shave", "src/ticket.c", "--offline", "--registry", registry], {
        cwd: dir,
        timeout: 900_000,
      });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      const q = yakcc(
        [
          "query",
          "--atoms",
          "hand out the next ticket number from a running counter",
          "--top",
          "1",
        ].concat(["--registry", registry]),
        { timeout: 600_000 },
      );
      const block = / block=([0-9a-f]+)/.exec(q.out)?.[1];
      if (block === undefined) return { ok: false, detail: tail(q.out, 2) };
      const out = join(dir, "out");
      const r = yakcc(["emit", block, "--target", "native", "-o", out, "--registry", registry], {
        timeout: 300_000,
      });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 2) };
      writeFileSync(join(out, "h.c"), NATIVE_HARNESS);
      const symbol = readFileSync(join(out, "closure.symbol"), "utf8").trim();
      const link = run("cc", [`-DENTRY=${symbol}`, "h.c", "closure.o", "-lm", "-o", "run"], {
        cwd: out,
      });
      if (link.code !== 0) return { ok: false, detail: tail(link.out, 3) };
      // take_ticket(0..3) in turn: the counter starts at 1000 and keeps what each call added.
      const arg = (x) => {
        const d = new DataView(new ArrayBuffer(8));
        d.setFloat64(0, x);
        return `n${d.getBigUint64(0).toString(16).padStart(16, "0")}`;
      };
      writeFileSync(
        join(out, "in.txt"),
        [0, 1, 2, 3].map((k) => `take_ticket 1 ${arg(k)}\n`).join(""),
      );
      const called = run("sh", ["-c", "./run < in.txt"], { cwd: out });
      const got = called.out
        .split("\n")
        .filter((l) => /^n[0-9a-f]{16}$/.test(l))
        .map((l) =>
          new DataView(new BigUint64Array([BigInt(`0x${l.slice(1)}`)]).buffer).getFloat64(0, true),
        );
      return {
        ok: got.join(" ") === "1000 1001 1008 1021",
        detail: `take_ticket: ${got.join(" ") || tail(called.out, 2)}`,
      };
    },
  },
  {
    id: "emit-c-libc-startup",
    part: 3,
    issue: 1652,
    needs: ["init"],
    what: "A shaved C function that calls malloc emits to native, running the C library's startup first, and gives what the C gives",
    async run() {
      if (["llc", "clang", "cc"].some((t) => run(t, ["--version"]).code !== 0))
        return { skipped: "llc, clang and cc are not all on the PATH" };
      const dir = join(project, "pages");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "pages.c"), SOURCE_C_MALLOC);
      const registry = join(scratch, "malloc.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaved = yakcc(["shave", "src/pages.c", "--offline", "--registry", registry], {
        cwd: dir,
        timeout: 900_000,
      });
      if (shaved.code !== 0) return { ok: false, detail: tail(shaved.out, 3) };
      // (The registry holds the C library's functions the unit calls too: the root by its name in
      // the catalog, as roots-raised finds one.)
      const listed = yakcc(["roots", "--registry", registry]).out.split("\n");
      const line = listed.find((l) => /pages\.c › page_bytes_sum\(/.test(l));
      const block = /^[0-9a-f]{12}\b/.exec(line ?? "")?.[0];
      if (block === undefined) return { ok: false, detail: "page_bytes_sum is not in the catalog" };
      const out = join(dir, "out");
      const r = yakcc(["emit", block, "--target", "native", "-o", out, "--registry", registry], {
        timeout: 300_000,
      });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 2) };
      writeFileSync(join(out, "h.c"), NATIVE_HARNESS);
      const symbol = readFileSync(join(out, "closure.symbol"), "utf8").trim();
      const link = run("cc", [`-DENTRY=${symbol}`, "h.c", "closure.o", "-lm", "-o", "run"], {
        cwd: out,
      });
      if (link.code !== 0) return { ok: false, detail: tail(link.out, 3) };
      const arg = (x) => {
        const d = new DataView(new ArrayBuffer(8));
        d.setFloat64(0, x);
        return `n${d.getBigUint64(0).toString(16).padStart(16, "0")}`;
      };
      // 0, 1 and 40 pages past the first: 40 is past malloc's threshold for mapping its own pages.
      const pages = [0, 1, 40, 127];
      const want = pages.map((k) => {
        let sum = 0;
        for (let j = 0; j <= k; j++) sum += (j * 3 + 1) & 255;
        return sum;
      });
      writeFileSync(join(out, "in.txt"), pages.map((k) => `page_bytes_sum 1 ${arg(k)}\n`).join(""));
      const called = run("sh", ["-c", "./run < in.txt"], { cwd: out });
      const got = called.out
        .split("\n")
        .filter((l) => /^n[0-9a-f]{16}$/.test(l))
        .map((l) =>
          new DataView(new BigUint64Array([BigInt(`0x${l.slice(1)}`)]).buffer).getFloat64(0, true),
        );
      return {
        ok: got.join(" ") === want.join(" "),
        detail: `page_bytes_sum: ${got.join(" ") || tail(called.out, 2)} (C: ${want.join(" ")})`,
      };
    },
  },
  {
    id: "audit-finding-zlib",
    reads: [
      "packages/duc/",
      "packages/shave/",
      "packages/cli/",
      "packages/registry/",
      "packages/ir/",
    ],
    part: 1,
    issue: 1693,
    needs: ["init"],
    what: "A real finding (CVE-2022-37434 in zlib 1.2.12's inflate) is re-checked and stored; `yakcc audit` reports it on a root reaching that inflate, not on one that does not, and says it is triggerable from a root that hands inflate its caller's bytes and not from the probe, whose bytes are constants; on zlib 1.3.1 the same probe's claim is refused; 1.3.1's inflate is registered as the fix (`yakcc finding fix --in`), the finding shows resolved, and the probe audited `--improved` has none",
    async run() {
      if (run("clang", ["--version"]).code !== 0) return { skipped: "clang is not on the PATH" };
      const vendor = join(REPO, "packages", "duc", "vendor");
      const fixture = join(vendor, "zlib-1.2.12");
      const SOURCES = ["inflate.c", "inftrees.c", "inffast.c", "adler32.c", "crc32.c", "zutil.c"];
      const HEADERS = ["zlib.h", "zconf.h", "zutil.h", "inflate.h", "inftrees.h", "inffast.h"];
      const PROBE = "cve_2022_37434_probe.c";
      // A program's use of inflate on bytes its caller hands it (ours, like the probe).
      const READER = "gzip_header_reader.c";
      // Each version's inflate and what it needs, with the same probe, shaved into its own registry.
      const shaveVersion = (name, from, into) => {
        const dir = join(project, name);
        mkdirSync(dir, { recursive: true });
        for (const f of [...SOURCES, ...HEADERS, "inffixed.h", "crc32.h", "gzguts.h"])
          copyFileSync(join(from, f), join(dir, f));
        for (const f of [PROBE, READER]) copyFileSync(join(fixture, f), join(dir, f));
        const registry = into ?? join(scratch, `${name}.sqlite`);
        if (into === undefined) yakcc(["registry", "init", "--path", registry]);
        const r = yakcc(["shave", name, "--offline", "--registry", registry], {
          cwd: project,
          timeout: 900_000,
        });
        return { registry, r };
      };
      const vulnerable = shaveVersion("zlib-1.2.12", fixture);
      if (vulnerable.r.code !== 0) return { ok: false, detail: tail(vulnerable.r.out, 3) };
      const submitted = yakcc([
        "finding",
        "submit",
        join(fixture, "finding"),
        "--registry",
        vulnerable.registry,
      ]);
      const findingId = /stored finding ([0-9a-f]{64}) \(reproduced\)/.exec(submitted.out)?.[1];
      if (findingId === undefined)
        return { ok: false, detail: `submit: ${tail(submitted.out, 2)}` };
      const manifest = JSON.parse(
        readFileSync(join(fixture, "finding", "evidence", "manifest.json"), "utf8"),
      );
      const auditOf = (root, registry) => {
        const r = yakcc(["audit", root, "--registry", registry, "--json"]);
        try {
          return JSON.parse(r.out.slice(r.out.indexOf("{")));
        } catch {
          return { error: tail(r.out, 2) };
        }
      };
      const hit = auditOf(manifest.probe.graphRoot, vulnerable.registry);
      const found = hit.findings?.[0];
      const chain = found?.chain?.map((c) => c.name).join(" → ");
      if (
        hit.findings?.length !== 1 ||
        !found.class?.aliases?.includes("CVE-2022-37434") ||
        chain !== "yk_cve_2022_37434 → inflate"
      )
        return { ok: false, detail: `audit of the probe: ${JSON.stringify(hit).slice(0, 300)}` };
      // The probe feeds inflate its own constants: no value it does not control reaches strm.
      if (found.triggerable?.verdict !== "no")
        return { ok: false, detail: `the probe: triggerable ${JSON.stringify(found.triggerable)}` };
      const listed = yakcc(["roots", "--registry", vulnerable.registry]).out.split("\n");
      const rootOf = (name) =>
        /^[0-9a-f]{12}\b/.exec(listed.find((l) => l.includes(` › ${name}(`)) ?? "")?.[0];
      // A root that hands inflate its caller's bytes: triggerable, by that parameter.
      const reader = rootOf("yk_read_gzip_header");
      if (reader === undefined) return { ok: false, detail: "the reader is not in the catalog" };
      const fed = auditOf(reader, vulnerable.registry).findings?.[0];
      const by = fed?.triggerable;
      if (by?.verdict !== "yes" || by.by?.kind !== "parameter" || by.by.index !== 0)
        return { ok: false, detail: `the reader: ${JSON.stringify(fed ?? null).slice(0, 300)}` };
      // (A root of the same shave whose closure does not reach inflate.)
      const other = /^[0-9a-f]{12}\b/.exec(
        listed.find((l) => / › inflateCopy\(/.test(l)) ?? "",
      )?.[0];
      if (other === undefined) return { ok: false, detail: "inflateCopy is not in the catalog" };
      const clean = auditOf(other, vulnerable.registry);
      if (clean.findings?.length !== 0)
        return {
          ok: false,
          detail: `audit of inflateCopy: ${JSON.stringify(clean).slice(0, 300)}`,
        };
      // zlib 1.3.1, fixed, into the same registry: the probe, as a finding against itself, does not
      // give the trap.
      const fixed = shaveVersion("zlib-1.3.1", join(vendor, "zlib"), vulnerable.registry);
      if (fixed.r.code !== 0) return { ok: false, detail: tail(fixed.r.out, 3) };
      const line = yakcc(["roots", "--registry", fixed.registry])
        .out.split("\n")
        // (Both versions' probes are in the catalog: 1.3.1's is the one that is not 1.2.12's.)
        .find(
          (l) =>
            / › yk_cve_2022_37434\(/.test(l) &&
            !l.startsWith(manifest.probe.graphRoot.slice(0, 12)),
        );
      const probe = auditOf(/^[0-9a-f]{12}/.exec(line ?? "")?.[0] ?? "none", fixed.registry).root;
      if (probe === undefined)
        return { ok: false, detail: "the 1.3.1 probe is not in the catalog" };
      const against = join(scratch, "finding-1.3.1");
      mkdirSync(join(against, "evidence"), { recursive: true });
      const claimed = JSON.parse(readFileSync(join(fixture, "finding", "finding.json"), "utf8"));
      writeFileSync(
        join(against, "finding.json"),
        JSON.stringify({ ...claimed, subject: { implementation: probe } }),
      );
      writeFileSync(
        join(against, "evidence", "manifest.json"),
        JSON.stringify({ ...manifest, probe }),
      );
      const refused = yakcc(["finding", "submit", against, "--registry", fixed.registry]);
      if (refused.code === 0 || !/does not give its verdict .*returned 0/.test(refused.out))
        return { ok: false, detail: `1.3.1 submit: ${tail(refused.out, 2)}` };
      // 1.3.1's inflate, the function of the subject's name in 1.3.1's probe, registered as the fix
      // of 1.2.12's (#1694): the probe run with it in inflate's place returns Z_OK.
      const fix = yakcc([
        "finding",
        "fix",
        findingId,
        "--in",
        probe.graphRoot,
        "--registry",
        vulnerable.registry,
      ]);
      if (fix.code !== 0 || !/^stored fix .*returned 0, not its verdict/m.test(fix.out))
        return { ok: false, detail: `finding fix: ${tail(fix.out, 2)}` };
      const resolved = auditOf(manifest.probe.graphRoot, vulnerable.registry).findings?.[0];
      const improvedAudit = yakcc([
        "audit",
        manifest.probe.graphRoot,
        "--improved",
        "--registry",
        vulnerable.registry,
      ]);
      const ok =
        resolved?.status === "resolved" &&
        /\(improved\): \d+ atom\(s\) in its closure, 0 finding\(s\)/.test(improvedAudit.out);
      return {
        ok,
        detail: ok
          ? `1.2.12: ${chain}, not triggerable; yk_read_gzip_header → inflate, triggerable by its parameter 0; 1.3.1: refused, the probe returns Z_OK; 1.3.1's inflate stored as the fix, the finding resolved, the probe audited --improved clean`
          : `resolved: ${JSON.stringify(resolved ?? null).slice(0, 200)}; improved: ${tail(improvedAudit.out, 1)}`,
      };
    },
  },
  {
    id: "audit-finding-zlib-carries",
    part: 1,
    issue: 2882,
    needs: ["init"],
    what: "A finding follows its source shaved again: zlib 1.2.12 shaved and CVE-2022-37434 submitted, then inflate.c edited (one error message) and shaved again, the finding is checked again on the new inflate, stored there, and `yakcc audit` of the new probe reports it; then the fix of zlib 1.2.13 applied and shaved again, the finding does not reproduce and is reported, not stored, and the probe audits clean",
    async run() {
      if (run("clang", ["--version"]).code !== 0) return { skipped: "clang is not on the PATH" };
      const fixture = join(REPO, "packages", "duc", "vendor", "zlib-1.2.12");
      const at = join(scratch, "carry");
      const dir = join(at, "zlib-1.2.12");
      mkdirSync(dir, { recursive: true });
      for (const f of [
        ...["inflate.c", "inftrees.c", "inffast.c", "adler32.c", "crc32.c", "zutil.c"],
        ...["zlib.h", "zconf.h", "zutil.h", "inflate.h", "inftrees.h", "inffast.h"],
        ...["inffixed.h", "crc32.h", "gzguts.h", "cve_2022_37434_probe.c", "gzip_header_reader.c"],
      ])
        copyFileSync(join(fixture, f), join(dir, f));
      const registry = join(scratch, "carry.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shave = () =>
        yakcc(["shave", "zlib-1.2.12", "--offline", "--registry", registry], {
          cwd: at,
          timeout: 900_000,
        });
      const edit = (from, to) => {
        const file = join(dir, "inflate.c");
        const text = readFileSync(file, "utf8");
        if (text.split(from).length !== 2) return false;
        writeFileSync(file, text.replace(from, to));
        return true;
      };
      const probeNow = () =>
        /^[0-9a-f]{12}\b/.exec(
          yakcc(["roots", "--registry", registry])
            .out.split("\n")
            .find((l) => / › yk_cve_2022_37434\(/.test(l)) ?? "",
        )?.[0];
      const audit = (root) => {
        const r = yakcc(["audit", root ?? "none", "--registry", registry, "--json"]);
        try {
          return JSON.parse(r.out.slice(r.out.indexOf("{")));
        } catch {
          return { error: tail(r.out, 2) };
        }
      };
      const first = shave();
      if (first.code !== 0) return { ok: false, detail: `first shave: ${tail(first.out, 3)}` };
      const submitted = yakcc([
        "finding",
        "submit",
        join(fixture, "finding"),
        "--registry",
        registry,
      ]);
      const id = /stored finding ([0-9a-f]{64}) \(reproduced\)/.exec(submitted.out)?.[1];
      if (id === undefined) return { ok: false, detail: `submit: ${tail(submitted.out, 2)}` };
      const before = audit(probeNow()).findings?.[0]?.chain?.at(-1)?.graphRoot;
      // An edit that changes inflate's graph and not what it does to the probe's bytes.
      if (!edit('"incorrect header check"', '"incorrect header check (zlib)"'))
        return { ok: false, detail: "inflate.c: the message to edit is not there once" };
      const edited = shave();
      const carried = /^ {2}findings: 1 of 1 on replaced roots carried/m.test(edited.out);
      const hit = audit(probeNow()).findings?.[0];
      const chain = hit?.chain?.map((c) => c.name).join(" → ");
      const after = hit?.chain?.at(-1)?.graphRoot;
      if (
        edited.code !== 0 ||
        !carried ||
        hit?.id === id ||
        hit?.status !== "reproduced" ||
        !hit.class?.aliases?.includes("CVE-2022-37434") ||
        chain !== "yk_cve_2022_37434 → inflate" ||
        after === undefined ||
        after === before
      )
        return {
          ok: false,
          detail: `edited: ${tail(
            edited.out
              .split("\n")
              .filter((l) => /findings|carried/.test(l))
              .join("\n") || edited.out,
            3,
          )}; audit: ${JSON.stringify(hit ?? null).slice(0, 300)}`,
        };
      // zlib 1.2.13's fix (madler/zlib eff308a): copy only while len < head->extra_max.
      if (
        !edit(
          `                    if (state->head != Z_NULL &&
                        state->head->extra != Z_NULL) {
                        len = state->head->extra_len - state->length;
`,
          `                    if (state->head != Z_NULL &&
                        state->head->extra != Z_NULL &&
                        (len = state->head->extra_len - state->length) <
                            state->head->extra_max) {
`,
        )
      )
        return { ok: false, detail: "inflate.c: the lines the fix changes are not there once" };
      const fixed = shave();
      const refused =
        /^ {2}findings: 0 of 1 on replaced roots carried/m.test(fixed.out) &&
        /not carried: does not reproduce on the new roots/.test(fixed.out);
      const clean = audit(probeNow());
      const ok = fixed.code === 0 && refused && clean.findings?.length === 0;
      return {
        ok,
        detail: ok
          ? `edited: carried to inflate ${after.slice(0, 12)} (was ${before?.slice(0, 12)}), reproduced, audited on the new probe; fixed: not carried (does not reproduce), the probe audits clean`
          : `fixed: ${tail(
              fixed.out
                .split("\n")
                .filter((l) => /findings|carried/.test(l))
                .join("\n") || fixed.out,
              3,
            )}; audit: ${JSON.stringify(clean).slice(0, 300)}`,
      };
    },
  },
  {
    id: "finding-counterexample",
    part: 1,
    issue: 1693,
    needs: ["init"],
    what: "Shaving a TypeScript function whose JSDoc `@ensures` verify-l2 disproves files a finding; a finding with counterexample evidence (an argument its `@requires` allows) is re-run and stored; arguments on which the postcondition holds are refused; `yakcc audit` reports the finding on the function's root",
    async run() {
      const pkg = join(scratch, "pct");
      mkdirSync(join(pkg, "src"), { recursive: true });
      writeFileSync(
        join(pkg, "package.json"),
        JSON.stringify({ name: "pct", version: "1.0.0", main: "src/index.ts" }),
      );
      // The contract says 0 to 100; the function clamps only from above.
      writeFileSync(
        join(pkg, "src", "index.ts"),
        [
          "/**",
          " * Clamp a percentage.",
          " * @requires x >= -1000 && x <= 1000",
          " * @ensures result >= 0",
          " * @ensures result <= 100",
          " */",
          "export function clampPercent(x: number): number {",
          "  if (x > 100) return 100;",
          "  return x;",
          "}",
          "",
        ].join("\n"),
      );
      // (In local mode: the step's function is not sent anywhere.)
      writeFileSync(join(pkg, ".yakccrc.json"), JSON.stringify({ mode: "local" }));
      const registry = join(scratch, "counterexample.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaved = yakcc(["shave", ".", "--offline", "--registry", registry], { cwd: pkg });
      if (shaved.code !== 0) return { ok: false, detail: `shave: ${tail(shaved.out, 3)}` };
      // verify-l2 disproves the postcondition at shave: the shave files the finding itself.
      if (!/findings: 1 filed from verify-l2/.test(shaved.out))
        return { ok: false, detail: `shave filed nothing: ${tail(shaved.out, 3)}` };
      const line = yakcc(["roots", "--registry", registry])
        .out.split("\n")
        .find((l) => / › clampPercent\(/.test(l));
      const prefix = /^[0-9a-f]{12}/.exec(line ?? "")?.[0];
      if (prefix === undefined) return { ok: false, detail: "clampPercent is not in the catalog" };
      const auditOf = () => {
        const r = yakcc(["audit", prefix, "--registry", registry, "--json"]);
        try {
          return JSON.parse(r.out.slice(r.out.indexOf("{")));
        } catch {
          return { error: tail(r.out, 2) };
        }
      };
      const root = auditOf().root;
      if (root === undefined) return { ok: false, detail: "the audit names no root" };
      const findingOf = (name, args) => {
        const d = join(scratch, name);
        mkdirSync(join(d, "evidence"), { recursive: true });
        writeFileSync(
          join(d, "finding.json"),
          JSON.stringify({
            subject: { implementation: root },
            claim: {
              kind: "violates-contract",
              statement: "clampPercent returns a negative number",
            },
            trigger: { inputs: ["x"], by: "a negative number", params: [0] },
          }),
        );
        writeFileSync(
          join(d, "evidence", "manifest.json"),
          JSON.stringify({ form: "counterexample", postcondition: 0, args }),
        );
        return yakcc(["finding", "submit", d, "--registry", registry]);
      };
      const held = findingOf("counterexample-holds", [50]);
      if (held.code === 0 || !/postcondition 0 holds/.test(held.out))
        return { ok: false, detail: `a result that keeps the postcondition: ${tail(held.out, 2)}` };
      const stored = findingOf("counterexample", [-5]);
      if (stored.code !== 0 || !/\(reproduced\): .*returned -5/.test(stored.out))
        return { ok: false, detail: `submit: ${tail(stored.out, 2)}` };
      const hit = auditOf().findings?.[0];
      const ok = hit?.claim?.kind === "violates-contract" && hit.status === "reproduced";
      return {
        ok,
        detail: ok
          ? "filed at shave from verify-l2; stored, reproduced: returned -5, postcondition 0 false; 50 refused; the audit reports it"
          : `audit: ${JSON.stringify(auditOf()).slice(0, 300)}`,
      };
    },
  },
  {
    id: "finding-fix",
    part: 1,
    issue: 1694,
    needs: ["init"],
    what: "A function shaved again from patched source is registered as a fix of the finding verify-l2 filed against it (`yakcc finding fix`): the finding's evidence, re-run on the new root, no longer shows the claim; the finding's own subject is refused; `yakcc improve` lists the fix, also from a caller whose closure holds the function; the caller emitted and audited `--improved` has the fix and no finding; and `yakcc audit` shows the finding resolved",
    async run() {
      const source = (below) =>
        [
          "/**",
          " * Clamp a percentage.",
          " * @requires x >= -1000 && x <= 1000",
          " * @ensures result >= 0",
          " * @ensures result <= 100",
          " */",
          "export function clampPercent(x: number): number {",
          "  if (x > 100) return 100;",
          ...(below ? ["  if (x < 0) return 0;"] : []),
          "  return x;",
          "}",
          "",
        ].join("\n");
      const registry = join(scratch, "fix.sqlite");
      yakcc(["registry", "init", "--path", registry]);
      const shaveAt = (name, below) => {
        const pkg = join(scratch, name);
        mkdirSync(join(pkg, "src"), { recursive: true });
        writeFileSync(
          join(pkg, "package.json"),
          JSON.stringify({ name: "pct", version: below ? "1.0.1" : "1.0.0", main: "src/index.ts" }),
        );
        writeFileSync(join(pkg, "src", "index.ts"), source(below));
        // (A caller in the broken package: its closure holds clampPercent, so the fix is listed
        // from it with the chain down.)
        if (!below)
          writeFileSync(
            join(pkg, "src", "score.ts"),
            'import { clampPercent } from "./index.js";\n/** A score as a percentage. */\nexport function score(hits: number, total: number): number {\n  return clampPercent((hits * 100) / total);\n}\n',
          );
        // (In local mode: the step's functions are not sent anywhere.)
        writeFileSync(join(pkg, ".yakccrc.json"), JSON.stringify({ mode: "local" }));
        return yakcc(["shave", ".", "--offline", "--registry", registry], { cwd: pkg });
      };
      const rootNow = () =>
        /^[0-9a-f]{12}/.exec(
          yakcc(["roots", "--registry", registry])
            .out.split("\n")
            .find((l) => / › clampPercent\(/.test(l)) ?? "",
        )?.[0];
      const auditOf = (prefix) => {
        const r = yakcc(["audit", prefix, "--registry", registry, "--json"]);
        try {
          return JSON.parse(r.out.slice(r.out.indexOf("{")));
        } catch {
          return { error: tail(r.out, 2) };
        }
      };
      const broken = shaveAt("fix-broken", false);
      if (broken.code !== 0 || !/findings: 1 filed from verify-l2/.test(broken.out))
        return { ok: false, detail: `the broken shave filed nothing: ${tail(broken.out, 3)}` };
      const brokenPrefix = rootNow();
      const before = auditOf(brokenPrefix ?? "?");
      const id = before.findings?.[0]?.id;
      if (id === undefined)
        return { ok: false, detail: `no finding: ${JSON.stringify(before).slice(0, 200)}` };
      const patched = shaveAt("fix-patched", true);
      if (patched.code !== 0 || /findings: [1-9]/.test(patched.out))
        return { ok: false, detail: `the patched shave: ${tail(patched.out, 3)}` };
      const fixedPrefix = rootNow();
      if (fixedPrefix === undefined || fixedPrefix === brokenPrefix)
        return { ok: false, detail: "the patched shave gave no new clampPercent root" };
      const self = yakcc(["finding", "fix", id.slice(0, 12), brokenPrefix, "--registry", registry]);
      if (self.code === 0 || !/it is the finding's own subject/.test(self.out))
        return { ok: false, detail: `the subject as its own fix: ${tail(self.out, 2)}` };
      const fixed = yakcc(["finding", "fix", id.slice(0, 12), fixedPrefix, "--registry", registry]);
      if (
        fixed.code !== 0 ||
        !/^stored fix [0-9a-f]{64}: .*on which postcondition \d+ holds/m.test(fixed.out)
      )
        return { ok: false, detail: `fix: ${tail(fixed.out, 2)}` };
      const scorePrefix = /^[0-9a-f]{12}/.exec(
        yakcc(["roots", "--registry", registry])
          .out.split("\n")
          .find((l) => / › score\(/.test(l)) ?? "",
      )?.[0];
      const fromCaller = yakcc(["improve", scorePrefix ?? "?", "--registry", registry]);
      if (
        !/fix \(finding [0-9a-f]{12}\) \[checked\] .* in [0-9a-f]{12}: score › clampPercent/.test(
          fromCaller.out,
        )
      )
        return { ok: false, detail: `improve from the caller: ${tail(fromCaller.out, 2)}` };
      // Emitted and audited with the fix in clampPercent's place (`--improved`).
      const outDir = join(scratch, "fix-improved");
      const emitted = yakcc([
        "emit",
        scorePrefix ?? "?",
        "--target",
        "ts",
        "--improved",
        "--registry",
        registry,
        "--out",
        outDir,
      ]);
      const code = existsSync(outDir)
        ? readdirSync(outDir)
            .map((f) => readFileSync(join(outDir, f), "utf8"))
            .join("\n")
        : "";
      if (
        emitted.code !== 0 ||
        !/^took .* fix \[checked\]/m.test(emitted.out) ||
        !/< 0\b/.test(code)
      )
        return { ok: false, detail: `emit --improved: ${tail(emitted.out, 2)}` };
      const improvedAudit = yakcc([
        "audit",
        scorePrefix ?? "?",
        "--improved",
        "--registry",
        registry,
      ]);
      if (!/\(improved\): \d+ atom\(s\) in its closure, 0 finding\(s\)/.test(improvedAudit.out))
        return { ok: false, detail: `audit --improved: ${tail(improvedAudit.out, 2)}` };
      const listed = yakcc(["improve", brokenPrefix, "--registry", registry]);
      if (
        !new RegExp(`→ ${fixedPrefix}  fix \\(finding ${id.slice(0, 12)}\\) \\[checked\\]`).test(
          listed.out,
        )
      )
        return { ok: false, detail: `improve: ${tail(listed.out, 2)}` };
      const hit = auditOf(brokenPrefix).findings?.[0];
      const ok =
        hit?.status === "resolved" &&
        hit.checked === "reproduced" &&
        hit.fixes?.[0]?.by?.startsWith(fixedPrefix) === true;
      return {
        ok,
        detail: ok
          ? "verify-l2's finding fixed by the patched shave: re-run, the postcondition holds; the subject refused; improve lists it, and from a caller with the chain down; the caller emitted --improved has the fix and audits clean; the audit shows it resolved"
          : `audit: ${JSON.stringify(hit).slice(0, 300)}`,
      };
    },
  },
  {
    id: "apply-fix",
    part: 2,
    issue: 1694,
    needs: ["mcp-starts"],
    what: "A project that references a function (`yakcc_reference`) takes a stored fix of it with `yakcc improve --apply`: the manifest gets a substitution, its reference unchanged, and `yakcc build` builds the fix in its place",
    async run(ctx) {
      const dir = join(scratch, "apply-fix");
      const registry = join(dir, ".yakcc", "registry.sqlite");
      mkdirSync(join(dir, ".yakcc"), { recursive: true });
      // (In local mode: the step's functions are not sent anywhere.)
      writeFileSync(join(dir, ".yakccrc.json"), JSON.stringify({ mode: "local" }));
      yakcc(["registry", "init", "--path", registry]);
      const shaveAt = (name, below) => {
        const src = join(scratch, name, "src");
        mkdirSync(src, { recursive: true });
        writeFileSync(
          join(src, "index.ts"),
          [
            "/**",
            " * Clamp a percentage.",
            " * @requires x >= -1000 && x <= 1000",
            " * @ensures result >= 0",
            " * @ensures result <= 100",
            " */",
            "export function clampPercent(x: number): number {",
            "  if (x > 100) return 100;",
            ...(below ? ["  if (x < 0) return 0;"] : []),
            "  return x;",
            "}",
            "",
          ].join("\n"),
        );
        return yakcc(["shave", src, "--offline", "--registry", registry]);
      };
      const broken = shaveAt("apply-broken", false);
      const id = /^ {4}([0-9a-f]{12}) Clamp-a-percentage/m.exec(broken.out)?.[1];
      if (broken.code !== 0 || id === undefined)
        return { ok: false, detail: `the broken shave filed no finding: ${tail(broken.out, 3)}` };
      const block = /block=([0-9a-f]{12})/.exec(
        yakcc(["query", "--atoms", "Clamp a percentage", "--registry", registry]).out,
      )?.[1];
      if (block === undefined) return { ok: false, detail: "query found no block" };
      let referenced;
      try {
        referenced = await mcpSession(
          ctx.mcpEntry,
          async (request) => {
            const r = await request(
              "tools/call",
              { name: "yakcc_reference", arguments: { atom_id: block, project_root: dir } },
              120_000,
            );
            return JSON.parse(r.result?.content?.map((c) => c.text ?? "").join("") || "{}");
          },
          dir,
        );
      } catch (e) {
        return { ok: false, detail: `yakcc_reference: ${e.message}` };
      }
      if (referenced.applied !== true)
        return {
          ok: false,
          detail: `yakcc_reference: ${JSON.stringify(referenced).slice(0, 200)}`,
        };
      const manifestPath = join(dir, ".yakcc", "manifest.json");
      const manifest = () => JSON.parse(readFileSync(manifestPath, "utf8"));
      const atom = () => {
        const alias = manifest().references?.[0]?.alias;
        const p = join(dir, ".yakcc", "atoms", `${alias}.ts`);
        return existsSync(p) ? readFileSync(p, "utf8") : "";
      };
      const b1 = yakcc(["build"], { cwd: dir, timeout: 600_000 });
      if (b1.code !== 0 || !atom().includes("if (x > 100) return 100;") || atom().includes("x < 0"))
        return { ok: false, detail: `the first build: ${tail(b1.out, 2)}` };
      const references = JSON.stringify(manifest().references);
      shaveAt("apply-patched", true);
      const fixedRoot = /^[0-9a-f]{12}/.exec(
        yakcc(["roots", "--registry", registry])
          .out.split("\n")
          .find((l) => / › clampPercent\(/.test(l)) ?? "",
      )?.[0];
      const fixed = yakcc(["finding", "fix", id, fixedRoot ?? "?", "--registry", registry]);
      if (fixed.code !== 0) return { ok: false, detail: `finding fix: ${tail(fixed.out, 2)}` };
      const applied = yakcc(["improve", "--apply"], { cwd: dir, timeout: 600_000 });
      if (
        applied.code !== 0 ||
        !/^took [0-9a-f]{12} → [0-9a-f]{12} {2}fix \(finding/m.test(applied.out)
      )
        return { ok: false, detail: `apply: ${tail(applied.out, 2)}` };
      const b2 = yakcc(["build"], { cwd: dir, timeout: 600_000 });
      const listed = yakcc(["improve"], { cwd: dir });
      const ok =
        b2.code === 0 &&
        atom().includes("if (x < 0) return 0;") &&
        JSON.stringify(manifest().references) === references &&
        manifest().substitutions?.length === 1 &&
        /\[taken\]/.test(listed.out);
      return {
        ok,
        detail: ok
          ? "referenced, built; the fix taken as a substitution, the reference unchanged; built again: the fix; improve lists it taken"
          : `build: ${tail(b2.out, 1)}; improve: ${tail(listed.out, 1)}; substitutions ${JSON.stringify(manifest().substitutions)?.slice(0, 120)}`,
      };
    },
  },
  {
    id: "build-native",
    part: 3,
    issue: 1681,
    needs: ["install"],
    what: "`yakcc build --native` builds a program that runs and prints what Node prints",
    async run() {
      if (run("llc", ["--version"]).code !== 0 || run("clang", ["--version"]).code !== 0) {
        return { skipped: "llc and clang are not on the PATH" };
      }
      writeFileSync(join(project, "main.ts"), SOURCE_MAIN);
      // Five minutes is already generous for a two-line program; the step fails beyond it.
      const r = yakcc(["build", "--native", "main.ts", "-o", "main-native"], { timeout: 300_000 });
      if (r.code !== 0)
        return {
          ok: false,
          detail: /ETIMEDOUT/.test(r.out) ? "not built within 5 minutes" : tail(r.out, 4),
        };
      const native = run(join(project, "main-native"), []);
      return {
        ok: native.out.trim() === "sum of squares 30",
        detail: native.out.trim().slice(0, 120),
      };
    },
  },
  {
    id: "build-native-libc",
    part: 3,
    issue: 2153,
    needs: ["build-native"],
    what: "`yakcc build --native` on Linux links no C library by default (a static executable, no program interpreter), and `--libc` links one; both print what Node prints",
    async run() {
      if (run("llc", ["--version"]).code !== 0 || run("clang", ["--version"]).code !== 0) {
        return { skipped: "llc and clang are not on the PATH" };
      }
      // build-native built main-native with the default; a dynamically linked executable names
      // its program interpreter (ld-linux) in a PT_INTERP segment, which a static one has none of.
      const interp = (exe) => readFileSync(exe).includes("ld-linux");
      const r = yakcc(["build", "--native", "--libc", "main.ts", "-o", "main-libc"], {
        timeout: 300_000,
      });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 4) };
      const out = run(join(project, "main-libc"), []).out.trim();
      const both = yakcc(["build", "--native", "--libc", "--no-libc", "main.ts", "-o", "x"]);
      const ok =
        !interp(join(project, "main-native")) &&
        interp(join(project, "main-libc")) &&
        out === "sum of squares 30" &&
        both.code !== 0 &&
        /opposite builds/.test(both.out);
      return {
        ok,
        detail: `default interpreter ${interp(join(project, "main-native"))}, --libc interpreter ${interp(join(project, "main-libc"))}, --libc prints ${out.slice(0, 60)}; both flags: exit ${both.code}`,
      };
    },
  },
  {
    id: "build-native-locale-refuses",
    part: 3,
    issue: 2315,
    needs: ["install"],
    what: "a `yakcc build --native` program calling a locale method it has no locale data for (Number's, Date's, Array's toLocaleString) gets a TypeError, not a wrong string",
    async run() {
      if (run("llc", ["--version"]).code !== 0 || run("clang", ["--version"]).code !== 0) {
        return { skipped: "llc and clang are not on the PATH" };
      }
      writeFileSync(
        join(project, "locale.ts"),
        [
          "const tries: Array<[string, () => string]> = [",
          '  ["number", () => (1234.5).toLocaleString()],',
          '  ["date", () => new Date(0).toLocaleDateString("en-US", { timeZone: "UTC" })],',
          '  ["array", () => [1, 2.5].toLocaleString()],',
          '  ["object", () => ({}).toLocaleString()],',
          "];",
          "for (const [name, f] of tries) {",
          "  try { console.log(name, 'returned', f()); }",
          "  catch (e: any) { console.log(name, e instanceof TypeError ? 'TypeError' : 'other', e.message); }",
          "}",
        ].join("\n"),
      );
      const r = yakcc(["build", "--native", "locale.ts", "-o", "locale-native"], {
        timeout: 600_000,
      });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 4) };
      const out = run(join(project, "locale-native"), []).out.trim().split("\n");
      // Object.prototype.toLocaleString is this.toString(): no locale in it, so it still answers.
      const ok =
        out.length === 4 &&
        out.slice(0, 3).every((l) => / TypeError .*toLocale/.test(l)) &&
        out[3] === "object returned [object Object]";
      return { ok, detail: out.join(" | ").slice(0, 300) };
    },
  },
  {
    id: "build-native-recursion",
    part: 3,
    issue: 1961,
    needs: ["install"],
    what: "a `yakcc build --native` program that recurses without end throws V8's RangeError, which a catch sees",
    async run() {
      if (run("llc", ["--version"]).code !== 0 || run("clang", ["--version"]).code !== 0) {
        return { skipped: "llc and clang are not on the PATH" };
      }
      // The function calls itself directly (no closure between): the call a stack check missed.
      writeFileSync(
        join(project, "recurse.ts"),
        [
          "const down = (n: number): number => down(n + 1);",
          "let e1: unknown;",
          "try { down(0); } catch (e: any) { e1 = [e instanceof RangeError, e.name, e.message]; }",
          "console.log(JSON.stringify(e1));",
          "",
        ].join("\n"),
      );
      const r = yakcc(["build", "--native", "recurse.ts", "-o", "recurse-native"], {
        timeout: 300_000,
      });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 4) };
      const native = run(join(project, "recurse-native"), []);
      return {
        ok:
          native.code === 0 &&
          native.out.trim() === '[true,"RangeError","Maximum call stack size exceeded"]',
        detail: `exit ${native.code}: ${native.out.trim().slice(0, 120)}`,
      };
    },
  },
  {
    id: "build-native-for-var",
    part: 3,
    issue: 2128,
    needs: ["install"],
    what: "a `yakcc build --native` program whose top-level `for (var i = 0, len = …)` a later statement and a function reusing the names both read (base64-js's shape) builds, and prints what Node prints",
    async run() {
      if (run("llc", ["--version"]).code !== 0 || run("clang", ["--version"]).code !== 0) {
        return { skipped: "llc and clang are not on the PATH" };
      }
      writeFileSync(
        join(project, "forvar.ts"),
        [
          "const lookup: string[] = [];",
          'const code = "ABCD";',
          "for (var i = 0, len = code.length; i < len; ++i) { lookup[i] = code[i]; }",
          "function at(n: number): string { var i = n; var len = 2; return lookup[i].repeat(len); }",
          'console.log(at(2), lookup.join(""), i, len);',
          "",
        ].join("\n"),
      );
      const r = yakcc(["build", "--native", "forvar.ts", "-o", "forvar-native"], {
        timeout: 600_000,
      });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 4) };
      const native = run(join(project, "forvar-native"), []);
      return {
        ok: native.code === 0 && native.out.trim() === "CC ABCD 4 4",
        detail: `exit ${native.code}: ${native.out.trim().slice(0, 120)}`,
      };
    },
  },
  {
    id: "build-native-shaved",
    part: 3,
    issue: 2153,
    needs: ["install"],
    what: "`yakcc build --native --no-libc` links the runtime as stored atoms, not reading the package's runtime/ (moved away for the step), and builds a program that runs and prints what Node prints",
    async run() {
      if (run("llc", ["--version"]).code !== 0 || run("clang", ["--version"]).code !== 0) {
        return { skipped: "llc and clang are not on the PATH" };
      }
      writeFileSync(join(project, "main.ts"), SOURCE_MAIN);
      // The runtime is yk.c's stored atoms (src/atoms/runtime*.ts), lowered freestanding: the
      // default with no C library (#2153 Step A). The packed package's runtime/ is moved away for
      // the build, so a build that read it fails here.
      const rt = join(project, "node_modules", "@yakcc", "cli", "runtime");
      const away = `${rt}.away`;
      if (!existsSync(rt)) return { ok: false, detail: "the packed package has no runtime/" };
      renameSync(rt, away);
      let r;
      try {
        r = yakcc(["build", "--native", "--no-libc", "main.ts", "-o", "main-shaved"], {
          timeout: 600_000,
        });
      } finally {
        renameSync(away, rt);
      }
      if (r.code !== 0)
        return {
          ok: false,
          detail: /ETIMEDOUT/.test(r.out) ? "not built within 10 minutes" : tail(r.out, 4),
        };
      const native = run(join(project, "main-shaved"), []);
      return {
        ok: native.code === 0 && native.out.trim() === "sum of squares 30",
        detail: `exit ${native.code}: ${native.out.trim().slice(0, 120)}`,
      };
    },
  },
  {
    id: "build-native-shaved-stack",
    part: 3,
    issue: 2153,
    needs: ["install"],
    what: "a `yakcc build --native --no-libc` program's error stack names its frames' file, as with a C library (the shaved runtime keeps its frame pointers)",
    async run() {
      if (run("llc", ["--version"]).code !== 0 || run("clang", ["--version"]).code !== 0) {
        return { skipped: "llc and clang are not on the PATH" };
      }
      writeFileSync(
        join(project, "stack.ts"),
        [
          'function inner(): string[] { return String(new Error("boom").stack).split("\\n"); }',
          "console.log(JSON.stringify(inner()));",
          "",
        ].join("\n"),
      );
      const r = yakcc(["build", "--native", "--no-libc", "stack.ts", "-o", "stack-native"], {
        timeout: 600_000,
      });
      if (r.code !== 0) return { ok: false, detail: tail(r.out, 4) };
      const native = run(join(project, "stack-native"), []);
      let lines = [];
      try {
        lines = JSON.parse(native.out.trim());
      } catch {}
      return {
        ok:
          native.code === 0 &&
          lines[0] === "Error: boom" &&
          lines.length > 1 &&
          lines.slice(1).every((l) => /^ {4}at .*stack\.ts$/.test(l)),
        detail: `exit ${native.code}: ${native.out.trim().slice(0, 160)}`,
      };
    },
  },
  {
    id: "build-native-shaved-libc",
    part: 3,
    issue: 2153,
    needs: ["install"],
    what: "`yakcc build --native --libc` links the runtime as stored atoms raised with the C library's headers, not reading the package's runtime/ (moved away for the step), and builds a program that runs and prints what Node prints",
    async run() {
      if (run("llc", ["--version"]).code !== 0 || run("clang", ["--version"]).code !== 0) {
        return { skipped: "llc and clang are not on the PATH" };
      }
      writeFileSync(join(project, "main.ts"), SOURCE_MAIN);
      // With a C library the runtime is yk.c's stored atoms raised with glibc's headers
      // (RUNTIME_RAISED_LIBC), lowered with the C library's variadic functions called as their
      // va_list forms (#2153 `--libc`). runtime/ is moved away, so a build that read it fails here.
      const rt = join(project, "node_modules", "@yakcc", "cli", "runtime");
      const away = `${rt}.away`;
      if (!existsSync(rt)) return { ok: false, detail: "the packed package has no runtime/" };
      renameSync(rt, away);
      let r;
      try {
        r = yakcc(["build", "--native", "--libc", "main.ts", "-o", "main-shaved-libc"], {
          timeout: 600_000,
        });
      } finally {
        renameSync(away, rt);
      }
      if (r.code !== 0)
        return {
          ok: false,
          detail: /ETIMEDOUT/.test(r.out) ? "not built within 10 minutes" : tail(r.out, 4),
        };
      const native = run(join(project, "main-shaved-libc"), []);
      return {
        ok: native.code === 0 && native.out.trim() === "sum of squares 30",
        detail: `exit ${native.code}: ${native.out.trim().slice(0, 120)}`,
      };
    },
  },
  {
    id: "uninstall-clean",
    part: 2,
    issue: 1653,
    needs: ["init"],
    what: "`yakcc uninstall --purge` removes everything `init` made and all of `.yakcc/`, and nothing else",
    async run() {
      // What is yakcc's to remove: the files `init` made, and anything under .yakcc/ (the registry
      // and what later commands keep there). Everything else in the project by now is a source
      // file a step wrote or an output a step asked for, and must still be there afterwards. This
      // is stated from the two trees, not from a list of the steps' fixtures: such a list went
      // stale as steps were added, and the step failed for them, not for uninstall.
      const before = new Set(treeBeforeInit);
      const initMade = new Set(treeAfterInit.filter((f) => !before.has(f)));
      const yakccs = (f) => f.startsWith(".yakcc/") || initMade.has(f);
      const had = tree(project);
      const r = yakcc(["uninstall", "--purge"]);
      const has = new Set(tree(project));
      const left = [...has].filter(yakccs);
      const taken = had.filter((f) => !has.has(f) && !yakccs(f));
      return {
        ok: r.code === 0 && left.length === 0 && taken.length === 0,
        detail:
          r.code !== 0
            ? tail(r.out)
            : left.length
              ? `left behind: ${left.join(", ")}`
              : taken.length
                ? `removed what was not yakcc's: ${taken.join(", ")}`
                : `clean: ${had.length - has.size} files removed, ${has.size} kept`,
      };
    },
  },
  {
    id: "docs-commands",
    part: 2,
    issue: 2346,
    needs: ["install"],
    what: "Every `yakcc` command (or `npx @yakcc/cli` one, with any `VAR=value` before it) in a shell block of README, USING_YAKCC, INTEGRATION, TROUBLESHOOTING, FIRST-TEN-MINUTES and SHAVING runs as written in a new project, and exits 0; the TypeScript a `compile` or `emit` among them writes loads, exports a function, and no export throws a ReferenceError; the one the docs say runs in this repository is named as not run here",
    async run(ctx) {
      // Every command the docs show, run (the steward's 16:10 queue item 5, #1667 12-23). Read from
      // the documents, so a command added there is run here. In a project of the step's own: `init`
      // first and `uninstall` last; the files a command names are written (`src/`) or copied from
      // this repository (`examples/`, which the docs say is the repository's); a server runs in the
      // background and the doc's teammate host is that server.
      const docs = [
        "README.md",
        "docs/USING_YAKCC.md",
        "docs/INTEGRATION.md",
        "docs/TROUBLESHOOTING.md",
        // The page for an outside developer (#2432), whose commands are `npx @yakcc/cli …`: run as
        // this build's `yakcc …`.
        "docs/FIRST-TEN-MINUTES.md",
        // The shave's page (the steward's 17:40 item 3, #1667 12-24).
        "docs/SHAVING.md",
      ];
      // What a doc says runs in this repository, not in a project: named in the detail, not run.
      // `bootstrap --verify` shaves all of yakcc's source; the nightly runs it, twice.
      const elsewhere = new Map([
        ["yakcc bootstrap --verify", "shaves this repository; the nightly runs it"],
      ]);
      const commands = [];
      for (const doc of docs) {
        let inBlock = false;
        let shell = false;
        for (const line of readFileSync(join(REPO, doc), "utf8").split("\n")) {
          const fence = /^\s*```(\w*)\s*$/.exec(line);
          if (fence) {
            shell = !inBlock && ["bash", "sh", "shell", ""].includes(fence[1]);
            inBlock = !inBlock;
            continue;
          }
          // `VAR=value …` before the command is its environment, as a shell reads it.
          const [, assigns = "", rest = ""] =
            /^((?:[A-Z_][A-Z0-9_]*=\S*\s+)*)(.*)$/.exec(line.trim()) ?? [];
          const env = Object.fromEntries(
            [...assigns.matchAll(/([A-Z_][A-Z0-9_]*)=(\S*)/g)].map((m) => [m[1], m[2]]),
          );
          const cmd = rest.replace(/^npx @yakcc\/cli(@\S+)?( |$)/, "yakcc$2");
          const shown = `${assigns}${cmd}`;
          if (
            inBlock &&
            shell &&
            /^yakcc( |$)/.test(cmd) &&
            !commands.some((c) => c.shown === shown)
          )
            commands.push({ doc, cmd, env, shown });
        }
      }
      const words = (cmd) =>
        [...cmd.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(1);
      const first = commands.filter((c) => c.cmd === "yakcc init");
      const last = commands.filter((c) => /^yakcc uninstall\b/.test(c.cmd));
      const notRun = commands.filter((c) => elsewhere.has(c.shown));
      const ordered = [
        ...first,
        ...commands.filter((c) => !first.includes(c) && !last.includes(c) && !notRun.includes(c)),
        ...last,
      ];
      if (first.length === 0) return { ok: false, detail: "no doc shows `yakcc init`" };
      const dir = join(scratch, "docs-commands");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"docs-reader","version":"1.0.0"}');
      run("git", ["init", "-q"], { cwd: dir });
      for (const { cmd } of commands)
        for (const w of words(cmd)) {
          if (/^src\/[\w./-]+\.ts$/.test(w) && !existsSync(join(dir, w))) {
            mkdirSync(dirname(join(dir, w)), { recursive: true });
            writeFileSync(join(dir, w), /main\.ts$/.test(w) ? SOURCE_MAIN : SOURCE_TS);
          } else if (/^examples\/[\w-]+$/.test(w) && existsSync(join(REPO, w, "spec.yak"))) {
            mkdirSync(join(dir, w), { recursive: true });
            copyFileSync(join(REPO, w, "spec.yak"), join(dir, w, "spec.yak"));
          }
        }
      const failed = [];
      // Every command here, and the checks `init` runs through the commands it writes
      // (`npx … @yakcc/cli@<version>`), gets this build, as a reader's get the published one.
      // Unserved, npm fetched the published build of the same number: `init`'s MCP check failed
      // quietly, and the guide's block below matched the failure (lane:c's first-ten-minutes run,
      // the steward's 07:45, #1667 12-29). In an .npmrc outside the projects, as model-one-cache.
      const packed = await servePackedCli(ctx.tarball, dir);
      const npmrc = join(scratch, "docs-commands.npmrc");
      writeFileSync(npmrc, `@yakcc:registry=${packed.url}\n`);
      // npm's cache of its own too: npx keeps what it installed under the spec alone
      // (`~/.npm/_npx/<hash of @yakcc/cli@<version>>`), whichever registry it came from, so a step
      // before this one whose `init` ran the published build unserved left it there for this
      // step's npx to run (CI, cneckar/yakcc#2827's shard 5: `init`'s MCP check failed).
      const npmCache = join(scratch, "docs-commands-npm");
      const npmEnv = {
        NPM_CONFIG_USERCONFIG: npmrc,
        npm_config_userconfig: npmrc,
        NPM_CONFIG_CACHE: npmCache,
        npm_config_cache: npmCache,
      };
      // Ended when the step returns, or with the gate if the step throws.
      process.once("exit", () => packed.stop());
      let served;
      let server;
      try {
        for (const { doc, cmd, env, shown } of ordered) {
          let args = words(cmd);
          if (args[0] === "federation" && args[1] === "serve") {
            const port = 20000 + Math.floor(Math.random() * 20000);
            args = args.map((a, i) => (args[i - 1] === "--port" ? String(port) : a));
            server = spawn(bin(), args, { cwd: dir, env: ENV, stdio: "ignore" });
            served = `http://127.0.0.1:${port}`;
            let up = false;
            for (let i = 0; i < 150 && !up; i++) {
              up = await fetch(`${served}/schema-version`).then(
                (r) => r.ok,
                () => false,
              );
              if (!up) await new Promise((r) => setTimeout(r, 200));
            }
            if (!up) failed.push(`${doc}: \`${cmd}\` did not answer`);
            continue;
          }
          if (args[0] === "federation" && args.includes("--remote")) {
            if (served === undefined) {
              failed.push(`${doc}: \`${cmd}\` names a remote and no doc command serves one`);
              continue;
            }
            args = args.map((a, i) => (args[i - 1] === "--remote" ? served : a));
          }
          // `yakcc mcp` serves on stdin: closed, it ends.
          const r = run(bin(), args, {
            cwd: dir,
            timeout: 600_000,
            input: "",
            env: { ...env, ...npmEnv },
          });
          if (r.code !== 0) failed.push(`${doc}: \`${shown}\` exited ${r.code}: ${tail(r.out, 2)}`);
          else {
            const why = writtenCodeFails(dir, args);
            if (why !== undefined) failed.push(`${doc}: what \`${shown}\` writes ${why}`);
          }
        }
      } finally {
        server?.kill();
      }
      // The guide's `init` block is what `init` prints (#2634 item 1, the steward 12-25 13:15): from
      // a real run in a new project whose files are committed, as an outside developer's are, with
      // telemetry as a user has it and Claude Code's directory in their home. Compared line for
      // line from "yakcc is set up" to the end, with the project's and home's paths, and the npx
      // form of a command, written as the guide does.
      const guideFile = "docs/FIRST-TEN-MINUTES.md";
      const guideLines = readFileSync(join(REPO, guideFile), "utf8").split("\n");
      const endsAt = guideLines.findIndex((l) => /It ends like this:\s*$/.test(l));
      const open = guideLines.findIndex((l, i) => i > endsAt && /^```text\s*$/.test(l));
      const close = guideLines.findIndex((l, i) => i > open && /^```\s*$/.test(l));
      if (endsAt < 0 || open < 0 || close < 0)
        failed.push(`${guideFile}: no \`text\` block after "It ends like this:"`);
      else {
        const gdir = join(scratch, "docs-guide-init");
        mkdirSync(gdir, { recursive: true });
        writeFileSync(join(gdir, "package.json"), '{"name":"guide-reader","version":"1.0.0"}');
        run("git", ["init", "-q"], { cwd: gdir });
        run("git", ["add", "-A"], { cwd: gdir });
        run("git", ["-c", "user.name=g", "-c", "user.email=g@g", "commit", "-qm", "start"], {
          cwd: gdir,
        });
        // The guide's reader has Claude Code, whose own directory `init` finds: made for this run.
        const claudeDir = join(home, ".claude");
        const madeClaude = !existsSync(claudeDir);
        if (madeClaude) mkdirSync(claudeDir);
        let r;
        try {
          r = run(bin(), ["init"], {
            cwd: gdir,
            timeout: 600_000,
            input: "",
            env: { YAKCC_TELEMETRY_DISABLED: "", ...npmEnv },
          });
        } finally {
          if (madeClaude) rmSync(claudeDir, { recursive: true, force: true });
        }
        const asGuide = (l) =>
          l
            .split(realpathSync(gdir))
            .join("/path/to/your/repo")
            .split(gdir)
            .join("/path/to/your/repo")
            .split(home)
            .join("~")
            .replace(/npx @yakcc\/cli(@\S+)? /g, "yakcc ")
            .replace(/@yakcc\/cli@[^\s`]+/g, "@yakcc/cli@<version>")
            .trimEnd();
        const printed = (r.stdout ?? r.out).split("\n").map(asGuide);
        const from = printed.findIndex((l) => l.startsWith("yakcc is set up in "));
        const real = from < 0 ? [] : printed.slice(from).filter((l) => l !== "");
        const shown = guideLines.slice(open + 1, close).map(asGuide);
        const warned = r.out
          .split("\n")
          .filter((l) => l.startsWith("warning:"))
          .map(asGuide);
        if (r.code !== 0)
          failed.push(`${guideFile}: \`yakcc init\` exited ${r.code}: ${tail(r.out, 2)}`);
        else if (shown.join("\n") !== real.join("\n"))
          failed.push(
            `${guideFile}: its \`init\` block is not what \`init\` prints; the block, from this run: ${real.join(" ⏎ ")}${
              warned.length > 0 ? `; its warnings: ${warned.join(" ⏎ ")}` : ""
            }`,
          );
      }
      packed.stop();
      return {
        ok: failed.length === 0,
        detail:
          failed.length > 0
            ? failed.join("; ")
            : `${ordered.length} commands from ${docs.length} documents ran and exited 0, and FIRST-TEN-MINUTES' \`init\` block is what \`init\` prints${
                notRun.length > 0
                  ? `; not run here: ${notRun.map((c) => `\`${c.shown}\` (${c.doc}: ${elsewhere.get(c.shown)})`).join(", ")}`
                  : ""
              }`,
      };
    },
  },
  {
    id: "windsurf-set-up",
    part: 2,
    issue: 2793,
    needs: ["install"],
    what: "`yakcc init --ide windsurf` sets Windsurf (Devin Desktop) up, as docs.devin.ai/desktop said on 2026-12-28; not run in the agent: the yakcc MCP server in `.devin/mcp_config.json` as Claude Code's `.mcp.json` has it, and the discovery prompt as an always-on rule in `.devin/rules/`; a server started exactly as that file says decides a lookup, writes a fetch and records it kept. No model is called",
    run: () =>
      agentSetupStep({
        ide: "windsurf",
        mcpFile: ".devin/mcp_config.json",
        rulesFile: ".devin/rules/yakcc.md",
        header: /^---\ntrigger: always_on\n---\n/,
        stray: [".claude", ".windsurf", ".mcp.json"],
      }),
  },
  {
    id: "cursor-set-up",
    part: 2,
    issue: 2793,
    needs: ["install"],
    what: "`yakcc init --ide cursor` sets Cursor (Grok Build) up, as docs.grok.com/build said on 2026-12-28; not run in the agent: the yakcc MCP server in `.cursor/mcp.json` as Claude Code's `.mcp.json` has it, and the discovery prompt as an always-applied rule in `.cursor/rules/`; a server started exactly as that file says decides a lookup, writes a fetch and records it kept. No model is called",
    run: () =>
      agentSetupStep({
        ide: "cursor",
        mcpFile: ".cursor/mcp.json",
        rulesFile: ".cursor/rules/yakcc.mdc",
        header: /^---\n(?:.*\n)*?alwaysApply: true\n---\n/,
        stray: [".claude", ".cursor/settings.json", ".mcp.json"],
      }),
  },
  {
    id: "init-clean-home",
    part: 2,
    issue: 2634,
    needs: ["install"],
    what: "`yakcc init` in a new project, in a home with Claude Code's, Continue's and Cline's directories, sets up Claude Code alone, writes nothing in the home but its own (`~/.yakcc`, and the starter pack's download in `~/.cache/yakcc`) and names both; `uninstall --purge` in that home's only project removes both, and the `~/.cache` that `init` made, leaving the home as it was",
    async run() {
      // The steward, #1667 12-25 13:15 (#2634 item 2): `init` hooks an agent only when its own
      // directory exists or when asked, never creates another tool's directory, and the others are
      // set up by flag. npm's cache is npm's: kept in the scratch, outside the home looked at. The
      // embedding model is read from the gate's cache, as a second project on a machine does.
      const h = join(scratch, "clean-home");
      const dir = join(scratch, "clean-home-project");
      // Claude Code's directory, and two agents whose integrations are not yet stable, as a
      // developer who tried them has (the first-ten-minutes run found markers written in both).
      const theirs = [".claude", ".continue", ".config/cline"];
      for (const d of theirs) mkdirSync(join(h, d), { recursive: true });
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"clean-home","version":"1.0.0"}');
      run("git", ["init", "-q"], { cwd: dir });
      const r = run(bin(), ["init"], {
        cwd: dir,
        timeout: 600_000,
        input: "",
        env: {
          HOME: h,
          USERPROFILE: h,
          npm_config_cache: join(scratch, "clean-home-npm"),
          YAKCC_MODEL_CACHE: process.env.YAKCC_MODEL_CACHE ?? join(home, ".yakcc", "models"),
        },
      });
      if (r.code !== 0) return { ok: false, detail: `init exited ${r.code}: ${tail(r.out, 2)}` };
      const found = [];
      const walk = (d, rel) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = rel === "" ? e.name : `${rel}/${e.name}`;
          // Its own: the directory and everything in it.
          if (p === ".yakcc" || p === ".cache/yakcc") continue;
          // The directories made above, and the ones holding them: what is inside is looked at.
          if (e.isDirectory() && [".cache", ".config", ...theirs].includes(p))
            walk(join(d, e.name), p);
          else found.push(p);
        }
      };
      walk(h, "");
      const hooked = existsSync(join(dir, ".claude", "settings.json"));
      const named = r.out.includes(join(h, ".yakcc")) && r.out.includes(join(h, ".cache", "yakcc"));
      // Then `uninstall --purge` in this home's only project takes yakcc's two places with it (the
      // steward, 15:40), and ~/.cache too, which `init` made here and nothing else wrote in: the
      // home is left as it was (the steward, #1667 12-29 07:45).
      const u = run(bin(), ["uninstall", "--purge"], {
        cwd: dir,
        env: { HOME: h, USERPROFILE: h },
      });
      const left = [];
      const rest = (d, rel) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = rel === "" ? e.name : `${rel}/${e.name}`;
          if (theirs.includes(p)) continue;
          if (e.isDirectory() && p === ".config") rest(join(d, e.name), p);
          else left.push(p);
        }
      };
      rest(h, "");
      return {
        ok: found.length === 0 && hooked && named && u.code === 0 && left.length === 0,
        detail: [
          hooked ? "Claude Code set up in the project" : "Claude Code was not set up",
          found.length === 0
            ? "nothing in the home but ~/.yakcc and ~/.cache/yakcc"
            : `also in the home: ${found.map((p) => `~/${p}`).join(", ")}`,
          named ? "init's output names both" : "init's output does not name both",
          u.code !== 0
            ? `uninstall --purge exited ${u.code}: ${tail(u.out, 2)}`
            : left.length === 0
              ? "uninstall --purge left the home as it was"
              : `uninstall --purge left ${left.map((p) => `~/${p}`).join(", ")}`,
        ].join("; "),
      };
    },
  },
  {
    id: "upgrade-from-0.8.0",
    part: 2,
    issue: 2346,
    needs: ["install"],
    what: "`init` run over a project set up with the published 0.8.0-alpha.0 ends with the agent's files a fresh install writes, and says which it changed",
    async run() {
      // Upgrading (the steward's 16:10 queue item 2, #1667 12-23). The fixture is what 0.8.0-alpha.0's
      // `init --ide claude-code` wrote, without its 511 MB registry: its settings told the agent to
      // call yakcc_resolve, which the default surface no longer serves, and a re-init kept that.
      const dir = join(scratch, "upgrade-0.8.0");
      const fresh = join(scratch, "upgrade-fresh");
      const h = join(scratch, "upgrade-home");
      mkdirSync(h, { recursive: true });
      mkdirSync(fresh, { recursive: true });
      cpSync(join(HERE, "fixtures", "project-0.8.0-alpha.0"), dir, { recursive: true });
      const env = { ...ENV, HOME: h, USERPROFILE: h, XDG_CACHE_HOME: join(h, ".cache") };
      for (const d of [dir, fresh])
        writeFileSync(join(d, "package.json"), '{"name":"app","version":"1.0.0"}');
      const up = run(bin(), ["init", "--ide", "claude-code"], { cwd: dir, env, timeout: 600_000 });
      const fr = run(bin(), ["init", "--ide", "claude-code"], {
        cwd: fresh,
        env,
        timeout: 600_000,
      });
      const files = [
        ".claude/settings.json",
        ".mcp.json",
        "CLAUDE.md",
        ".yakcc/discovery-prompt.md",
        ".yakcc/.gitignore",
      ];
      const read = (d, f) => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8") : "(none)");
      const differ = files.filter((f) => read(dir, f) !== read(fresh, f));
      const said = up.out.split("\n").find((l) => /This project was set up before/.test(l)) ?? "";
      return {
        ok:
          up.code === 0 &&
          fr.code === 0 &&
          differ.length === 0 &&
          said.includes(".claude/settings.json"),
        detail:
          up.code !== 0 || fr.code !== 0
            ? `init: upgrade exit ${up.code}, fresh exit ${fr.code}: ${tail(up.code !== 0 ? up.out : fr.out)}`
            : differ.length > 0
              ? `not as a fresh install: ${differ.join(", ")}`
              : said === ""
                ? "init did not say what it changed"
                : `as a fresh install (${files.length} files); said: ${said.trim()}`,
      };
    },
  },
  {
    id: "stats-hooks-ran",
    part: 2,
    issue: 2346,
    needs: ["install"],
    what: "`yakcc stats` says in how many of the project's last sessions (counted by the MCP server's starts) no hook ran",
    async run() {
      // The steward's ruling 1 of 12-23 17:45 on #1667: a hook that cannot start must not be
      // silent. Two sessions: in the first the prompt hook runs, in the second none does.
      const dir = join(scratch, "stats-hooks");
      mkdirSync(dir, { recursive: true });
      // The gate's YAKCC_TELEMETRY_DISABLED=1 stays set: the count is kept with sending off too
      // (the steward's ruling 3 of 12-23 20:40).
      // The registry server too goes nowhere: with no project registry here, `mcp` would otherwise
      // index the live commons' whole catalog on its first start (7,169 roots, 60 MB on 12-27,
      // about four minutes cold), which the count does not read and which grows with the commons.
      const env = {
        YAKCC_TELEMETRY_DIR: join(scratch, "stats-hooks-telemetry"),
        YAKCC_REGISTRY_URL: "http://127.0.0.1:9",
      };
      const steps = [
        ["mcp", run(bin(), ["mcp"], { cwd: dir, env, input: "" })],
        ["hook-prompt", run(bin(), ["hook-prompt"], { cwd: dir, env, input: '{"prompt":"hi"}' })],
        ["mcp", run(bin(), ["mcp"], { cwd: dir, env, input: "" })],
      ];
      const bad = steps.find(([, r]) => r.code !== 0);
      if (bad) return { ok: false, detail: `${bad[0]} exit ${bad[1].code}: ${tail(bad[1].out)}` };
      const st = run(bin(), ["stats"], { cwd: dir, env });
      const line = st.out.split("\n").find((l) => l.startsWith("Hooks:")) ?? "";
      return {
        ok: st.code === 0 && line.includes("did not run in 1 of your last 2 sessions"),
        detail: line === "" ? `stats said: ${tail(st.out)}` : line,
      };
    },
  },
  {
    id: "stats-funnel-default",
    part: 2,
    issue: 2960,
    needs: ["install"],
    what: "Plain `yakcc stats` in a project prints that project's reuse funnel per session and in total: lookups by decision, fetches, kept, holds and overrides; a benchmark run is listed apart and left out of the total",
    async run() {
      // The steward's ruling on #2960 row 8: `stats` reads the funnel, by project and session,
      // with automated runs apart. The session's end is recorded by the CLI's own SessionEnd hook
      // in the project, which gives the project's key; the session's tool calls are the lines the
      // MCP server writes for them (13 lookups: 5 reuse, 2 ambiguous, 6 none; six fetches; two
      // holds; one fetch of another root than the one decided), as the owner's session had.
      const dir = join(scratch, "stats-default");
      const telemetry = join(scratch, "stats-default-telemetry");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".yakccrc.json"), '{"version":1,"mode":"local"}\n');
      const env = { YAKCC_TELEMETRY_DIR: telemetry };
      const sid = "5a7e0000-0000-4000-8000-000000002960";
      const ended = run(bin(), ["hook-end"], {
        cwd: dir,
        env,
        input: JSON.stringify({ session_id: sid, cwd: dir }),
      });
      if (ended.code !== 0)
        return { ok: false, detail: `hook-end exit ${ended.code}: ${tail(ended.out)}` };
      const file = join(telemetry, "funnel", `${sid}.jsonl`);
      if (!existsSync(file)) return { ok: false, detail: "hook-end recorded no funnel event" };
      const recorded = JSON.parse(readFileSync(file, "utf8").split("\n")[0]);
      const project = recorded.context?.project;
      if (typeof project !== "string")
        return { ok: false, detail: `no project key: ${JSON.stringify(recorded.context)}` };
      let t = Date.now() - 60_000;
      const events = [];
      const search = (decision, root) =>
        events.push({
          t: t++,
          kind: "search",
          tool: "find_modules",
          examples: 2,
          spec: false,
          decision,
          ...(root ? { root } : {}),
          ms: 5,
        });
      const fetch = (root) =>
        events.push({ t: t++, kind: "fetch", tool: "get_module", root, ok: true, ms: 5 });
      for (let i = 0; i < 5; i++) {
        search("reuse", `pkg@1.0.0/f.ts#f${i}`);
        fetch(i < 4 ? `pkg@1.0.0/f.ts#f${i}` : "other@1.0.0/g.ts#g");
      }
      search("ambiguous");
      fetch("amb@1.0.0/a.ts#a");
      search("ambiguous");
      for (let i = 0; i < 6; i++) search("none");
      events.push({ t: t++, kind: "gate.held", why: "not-searched" });
      events.push({ t: t++, kind: "gate.held", why: "decided-not-fetched" });
      const envelope = (sessionId, context, evs) =>
        `${JSON.stringify({ schemaVersion: 3, sessionId, emittedAt: Date.now(), source: recorded.source, context, events: evs })}\n`;
      appendFileSync(file, envelope(sid, { project, client: { name: "claude-code" } }, events));
      // A benchmark runner's session in the same project: apart, in no total.
      writeFileSync(
        join(telemetry, "funnel", "be0c0000-0000-4000-8000-000000002960.jsonl"),
        envelope(
          "be0c0000-0000-4000-8000-000000002960",
          { project, client: { name: "claude-code" }, experiment: "gate-bench" },
          [
            {
              t: t++,
              kind: "search",
              tool: "lookup",
              examples: 2,
              spec: false,
              decision: "reuse",
              root: "ms@2.1.3/index.js#ms",
              ms: 1,
            },
            {
              t: t++,
              kind: "fetch",
              tool: "get_module",
              root: "ms@2.1.3/index.js#ms",
              ok: true,
              ms: 1,
            },
          ],
        ),
      );
      const st = run(bin(), ["stats"], { cwd: dir, env });
      if (st.code !== 0) return { ok: false, detail: `stats exit ${st.code}: ${tail(st.out)}` };
      const lines = st.out.split("\n");
      const lookups = lines.find((l) => l.trim().startsWith("Lookups:"))?.trim() ?? "";
      const overrides =
        lines.find((l) => l.trim().startsWith("Overrides of a recommendation:"))?.trim() ?? "";
      const want = "Lookups: 13 (reuse 5, ambiguous 2, none 6, other 0). Fetched: 6.";
      const apart = st.out.indexOf("AUTOMATED RUNS");
      const benchRow = apart >= 0 && /be0c0000 .*experiment=gate-bench/.test(st.out.slice(apart));
      const total = lines.find((l) => /^\s+total\s+1 sess\./.test(l)) !== undefined;
      const ok =
        lookups.startsWith(want) &&
        lookups.includes("Held by the reuse gate: 2.") &&
        overrides.startsWith("Overrides of a recommendation: 1 ") &&
        st.out.includes(sid.slice(0, 8)) &&
        total &&
        benchRow &&
        !st.out.includes("=== The edit hook");
      return {
        ok,
        detail: `${lookups || `no Lookups line: ${tail(st.out)}`}${overrides ? ` ${overrides}` : ""}; ${total ? "total of 1 session" : "no total of 1 session"}; bench run ${benchRow ? "listed apart" : "not apart"}`,
      };
    },
  },
  {
    id: "upgrade-registry-0.8.0",
    reads: ["packages/cli/", "packages/registry/"],
    part: 2,
    issue: 2346,
    needs: ["install"],
    what: "`init` over a project 0.8.0-alpha.0 seeded moves its registry aside unchanged; when it held only that seed the starter pack takes its place, and when it held atoms of the user's too those are kept in the new registry and the old seed's are not",
    async run() {
      // The steward's ruling 2 of 12-23 17:45 on #1667. 0.8.0-alpha.0's init downloaded its seed
      // into the cache and imported it whole; that seed, as the cache holds it, is the registry here,
      // so the comparison is with the real published file. The second project also shaves a file of
      // its own before the upgrade.
      const seed = {
        url: "https://github.com/cneckar/yakcc/releases/download/bootstrap-registry-2026-12-13-49077857797/yakcc.registry.sqlite.br",
        sha: "3de5af1c53a1f0c023c2afa8bd8e5057de6e63d6588546a006df6d34247cf0dd",
      };
      const h = join(scratch, "upgrade-reg-home");
      const cache = join(h, ".cache", "yakcc", "seed");
      mkdirSync(cache, { recursive: true });
      const cached = join(cache, `${seed.sha}.sqlite`);
      const res = await fetch(seed.url);
      if (!res.ok) return { ok: false, detail: `the 0.8.0 seed: GET answered ${res.status}` };
      await pipeline(
        Readable.fromWeb(res.body),
        createBrotliDecompress(),
        createWriteStream(cached),
      );
      const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
      if (sha(cached) !== seed.sha) return { ok: false, detail: "the 0.8.0 seed's sha256 differs" };
      const env = { ...ENV, HOME: h, USERPROFILE: h, XDG_CACHE_HOME: join(h, ".cache") };
      const results = [];
      for (const own of [false, true]) {
        const dir = join(scratch, own ? "upgrade-reg-own" : "upgrade-reg-seed");
        cpSync(join(HERE, "fixtures", "project-0.8.0-alpha.0"), dir, { recursive: true });
        writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
        const registry = join(dir, ".yakcc", "registry.sqlite");
        copyFileSync(cached, registry);
        if (own) {
          mkdirSync(join(dir, "src"), { recursive: true });
          writeFileSync(
            join(dir, "src", "wrap.ts"),
            "export function wrapIndex(i: number, n: number): number {\n  return ((i % n) + n) % n;\n}\n",
          );
          const sh = run(bin(), ["shave", "src/wrap.ts"], {
            cwd: dir,
            env: { ...env, YAKCC_LOCAL: "1" },
          });
          if (sh.code !== 0) return { ok: false, detail: `shave exit ${sh.code}: ${tail(sh.out)}` };
        }
        const before = sha(registry);
        const up = run(bin(), ["init", "--ide", "claude-code"], {
          cwd: dir,
          env,
          timeout: 600_000,
        });
        const aside = `${registry}.0.8.0-alpha.0`;
        const roots = run(bin(), ["roots"], { cwd: dir, env }).stdout;
        const said =
          up.out.split("\n").find((l) => /0\.8\.0-alpha\.0's seed/.test(l)) ?? "(said nothing)";
        const count = roots.split("\n").filter((l) => /^[0-9a-f]{12} /.test(l)).length;
        const why =
          up.code !== 0
            ? `init exit ${up.code}: ${tail(up.out)}`
            : !existsSync(aside) || sha(aside) !== before
              ? "the old registry is not beside the new one as it was"
              : own !== /wrapIndex/.test(roots)
                ? `the user's root is ${own ? "missing from" : "in"} the new registry`
                : count === 0 || count > 2000
                  ? `the new registry lists ${count} roots, not the pack's`
                  : !said.includes(own ? "kept 1 atoms" : "nothing else")
                    ? `init said: ${said}`
                    : null;
        if (why !== null)
          return { ok: false, detail: `${own ? "with own atoms" : "seed only"}: ${why}` };
        results.push(`${own ? "with own atoms" : "seed only"}: ${count} roots; ${said.trim()}`);
        rmSync(dir, { recursive: true, force: true });
      }
      rmSync(h, { recursive: true, force: true });
      return { ok: true, detail: results.join(" | ") };
    },
  },
  {
    id: "leave-byte-identical",
    part: 2,
    issue: 2346,
    needs: ["install"],
    what: "In a git project that already has its own CLAUDE.md, .claude/settings.json and .mcp.json, `init` then `uninstall --purge` leaves every file byte for byte as it was and `git status` as it was before `init`",
    async run() {
      // Leaving (the steward's 16:10 queue item 1, #1667 12-23). Uninstall removes yakcc's part of
      // a file by meaning; without init's record of the originals it wrote the user's own content
      // back re-indented, with a final newline added. Each file here is in a layout yakcc would not write.
      const dir = join(scratch, "leave");
      const h = join(scratch, "leave-home");
      mkdirSync(join(dir, ".claude"), { recursive: true });
      mkdirSync(h, { recursive: true });
      const env = { ...ENV, HOME: h, USERPROFILE: h, XDG_CACHE_HOME: join(h, ".cache") };
      writeFileSync(join(dir, "package.json"), '{"name":"leaver","version":"1.0.0"}');
      writeFileSync(join(dir, "CLAUDE.md"), "# Project\n\nUse tabs.");
      writeFileSync(
        join(dir, ".claude", "settings.json"),
        '{ "permissions": { "allow": ["Bash(npm test)"] },\n  "hooks": { "PostToolUse": [ { "matcher": "Edit", "hooks": [ { "type": "command", "command": "npx prettier --write" } ] } ] } }\n',
      );
      writeFileSync(join(dir, ".mcp.json"), '{"mcpServers":{"other":{"command":"other-mcp"}}}');
      writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
      const git = (args) => run("git", args, { cwd: dir, env });
      git(["init", "-q"]);
      git(["add", "-A"]);
      git(["-c", "user.email=gate@yakcc", "-c", "user.name=gate", "commit", "-qm", "before"]);
      const state = () => {
        const files = tree(dir);
        const sums = files.map(
          (f) =>
            `${f} ${createHash("sha256")
              .update(readFileSync(join(dir, f)))
              .digest("hex")}`,
        );
        return { sums, status: git(["status", "--porcelain", "--ignored"]).out };
      };
      const before = state();
      const i = run(bin(), ["init", "--ide", "claude-code"], { cwd: dir, env, timeout: 600_000 });
      const changed = git(["status", "--porcelain"]).out.trim().split("\n").length;
      const u = run(bin(), ["uninstall", "--purge"], { cwd: dir, env, timeout: 120_000 });
      const after = state();
      const differ = [
        ...before.sums.filter((x) => !after.sums.includes(x)).map((x) => `was ${x.split(" ")[0]}`),
        ...after.sums.filter((x) => !before.sums.includes(x)).map((x) => `now ${x.split(" ")[0]}`),
      ];
      const sameStatus = before.status === after.status;
      return {
        ok: i.code === 0 && u.code === 0 && changed >= 3 && differ.length === 0 && sameStatus,
        detail:
          i.code !== 0
            ? `init ${failedWith(i)}`
            : u.code !== 0
              ? `uninstall: ${tail(u.out)}`
              : differ.length > 0 || !sameStatus
                ? `not as before: ${differ.join(", ")}${sameStatus ? "" : `; git status: ${after.status.trim()}`}`
                : `${before.sums.length} files byte-identical and git status as before, after init changed ${changed} paths`,
      };
    },
  },
];

// ---------------------------------------------------------------------------

/**
 * A project with a user's own packages shaved into it (a seeded `init --local`, then `yakcc shave`
 * of semver and of validator), so a new server there has roots to embed and readable passes to
 * run: `mcp-exits-on-sigterm` and `lookup-during-index-build`. Made once per run.
 */
let shavedServer;
function shavedServerProject() {
  if (shavedServer !== undefined) return shavedServer;
  const dir = join(scratch, "shaved-server");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"name":"app","version":"1.0.0"}');
  symlinkSync(join(project, "node_modules"), join(dir, "node_modules"), "junction");
  const go = (args) => yakcc(args, { cwd: dir, timeout: 900_000 });
  const made = go(["init", "--local", "--ide", "claude-code"]);
  if (made.code !== 0) return (shavedServer = { error: `init ${failedWith(made, 3)}` });
  const fixture = join(REPO, "packages", "shave", "src", "__fixtures__", "module-graph");
  for (const pkg of ["semver-7.8.0", "validator-13.15.35"]) {
    const sh = go(["shave", join(fixture, pkg), "--offline"]);
    if (sh.code !== 0) return (shavedServer = { error: `shave ${pkg} ${failedWith(sh, 3)}` });
  }
  const entry = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers?.yakcc;
  if (entry === undefined) return (shavedServer = { error: ".mcp.json has no yakcc server" });
  return (shavedServer = { dir, entry });
}

function pack() {
  const given = flag("--tarball");
  if (given) return resolve(given);
  const cli = join(REPO, "packages", "cli");
  // As release.yml does: the committed seed registry counts as fresh, so packing does not re-shave
  // the repository.
  const seed = join(REPO, "bootstrap", "yakcc.registry.sqlite");
  if (existsSync(seed)) utimesSync(seed, new Date(), new Date());
  const built = run("pnpm", ["run", "build:publish"], {
    cwd: cli,
    timeout: 1_800_000,
    env: process.env,
  });
  if (built.code !== 0) throw new Error(`build:publish failed:\n${tail(built.out, 12)}`);
  const packed = run("pnpm", ["pack", "--pack-destination", scratch], {
    cwd: cli,
    env: process.env,
  });
  if (packed.code !== 0) throw new Error(`pnpm pack failed:\n${tail(packed.out, 12)}`);
  const tarball = readdirSync(scratch).find((f) => f.endsWith(".tgz"));
  if (tarball === undefined) throw new Error("pnpm pack produced no tarball");
  return join(scratch, tarball);
}

/** The steps a set of steps needs, transitively, with them. */
function withNeeds(ids) {
  const all = new Set(ids);
  for (let grew = true; grew; ) {
    grew = false;
    for (const step of STEPS) {
      if (!all.has(step.id)) continue;
      for (const need of step.needs ?? []) {
        if (!all.has(need)) {
          all.add(need);
          grew = true;
        }
      }
    }
  }
  return all;
}
/**
 * With --shard i/n: the steps this shard reports, the i-th of n slices of the steps in their
 * order (a slice keeps each step after the steps it follows in a whole run). The slices are those
 * whose longest shard is shortest, a shard's time being its slice's steps and those they need, by
 * each step's seconds in durations.json (one not there counts a minute).
 */
function shardOf(spec) {
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  const [i, n] = m === null ? [0, 0] : [Number(m[1]), Number(m[2])];
  if (!(n >= 1 && i >= 1 && i <= n && n <= STEPS.length))
    throw new Error(`--shard ${spec}: expected <i>/<n>, 1 <= i <= n`);
  const seconds = JSON.parse(readFileSync(join(HERE, "durations.json"), "utf8"));
  // A step not run on this pull request (`unread`) takes no time, so the slices are cut again
  // without it: every shard reads the same list of changed paths and makes the same cut.
  const byId = new Map(STEPS.map((s) => [s.id, s]));
  const weight = (id) => (unread(byId.get(id)) !== undefined ? 0 : (seconds[id] ?? 60));
  const ids = STEPS.map((s) => s.id);
  const cost = (from, to) => {
    let t = 0;
    for (const id of withNeeds(ids.slice(from, to))) t += weight(id);
    return t;
  };
  // best[k][j]: the least longest shard of the first j steps in k slices, and where the last begins.
  const best = [
    ids.map((_, j) => (j === 0 ? { t: 0, from: 0 } : { t: Number.POSITIVE_INFINITY, from: 0 })),
  ];
  best[0].push({ t: Number.POSITIVE_INFINITY, from: 0 });
  for (let k = 1; k <= n; k++) {
    const row = [];
    for (let j = 0; j <= ids.length; j++) {
      let pick = { t: Number.POSITIVE_INFINITY, from: 0 };
      for (let f = k - 1; f < j; f++) {
        const t = Math.max(best[k - 1][f].t, cost(f, j));
        if (t < pick.t) pick = { t, from: f };
      }
      row.push(pick);
    }
    best.push(row);
  }
  const bounds = [ids.length];
  for (let k = n; k >= 1; k--) bounds.unshift(best[k][bounds[0]].from);
  return { i, n, owned: ids.slice(bounds[i - 1], bounds[i]) };
}
if (SHARD !== undefined && ONLY) throw new Error("--shard and --only together");
const shard = SHARD === undefined ? undefined : shardOf(SHARD);
const OWNED = shard && new Set(shard.owned);

/** With --only or --shard: those steps and, transitively, the steps they need. */
const WANTED = ONLY ? withNeeds(ONLY) : OWNED && withNeeds(OWNED);

// --plan: what this run would do (with --shard, which steps it reports and which it runs for
// them), without doing it.
if (argv.includes("--plan")) {
  const runs = STEPS.filter((s) => !WANTED || WANTED.has(s.id)).map((s) => s.id);
  console.log(
    JSON.stringify(
      {
        owned: shard?.owned ?? runs,
        needed: runs.filter((id) => OWNED && !OWNED.has(id)),
        notRun: STEPS.filter((s) => unread(s) !== undefined).map((s) => s.id),
      },
      null,
      2,
    ),
  );
  rmSync(scratch, { recursive: true, force: true });
  process.exit(0);
}

const results = [];
let exit = 0;
try {
  const ctx = { tarball: pack() };
  const passed = new Set();
  for (const step of STEPS) {
    if (WANTED && !WANTED.has(step.id)) continue;
    // A step that computes its own expectation (`computesExpected`) is held to what it computes,
    // never to expected.json, which says "computed" for it: an edit there cannot make it pass
    // (the steward, #1667 12-26 12:30, first-fetch-fast).
    let expected = EXPECTED[step.id];
    if (step.computesExpected && expected !== "computed")
      throw new Error(`expected.json: ${step.id} computes its expectation; it must say "computed"`);
    if (!step.computesExpected && expected === "computed")
      throw new Error(`expected.json: ${step.id} does not compute its expectation`);
    if (step.computesExpected) expected = "pass";
    let outcome;
    let detail;
    const began = Date.now();
    const blockedBy = (step.needs ?? []).filter((n) => !passed.has(n));
    const notRead = unread(step);
    if (notRead !== undefined) {
      outcome = "skipped";
      detail = notRead;
    } else if (blockedBy.length > 0) {
      outcome = "fail";
      detail = `not run: needs ${blockedBy.join(", ")}`;
    } else {
      let r;
      try {
        r = await step.run(ctx);
      } catch (e) {
        r = { ok: false, detail: `threw: ${e.message}` };
      }
      if (r.skipped !== undefined) {
        outcome = "skipped";
        detail = r.skipped;
      } else {
        outcome = r.ok ? "pass" : "fail";
        detail = r.detail ?? "";
      }
      if (
        step.computesExpected &&
        (r.expected === "pass" || r.expected === "fail" || r.expected === "none")
      )
        expected = r.expected;
    }
    if (outcome === "pass") passed.add(step.id);
    // (A step a shard runs only because one of its own needs it: its own shard reports it.)
    if (OWNED && !OWNED.has(step.id)) {
      // A failure says why here, where it stops this shard's steps: the owning shard's table has
      // its own run, which may pass (#1667 12-25 10:40: `init` failed one shard and said nothing).
      const why = outcome === "fail" && detail ? `\n    ${detail.split("\n").join("\n    ")}` : "";
      process.stderr.write(`[ship-gate] ${step.id}: ${outcome} (needed here)${why}\n`);
      continue;
    }
    const verdict = verdictOf(outcome, expected);
    if (fails(verdict)) exit = 1;
    results.push({
      id: step.id,
      part: step.part,
      issue: step.issue,
      what: step.what,
      expected,
      outcome,
      verdict,
      detail,
      seconds: Math.round((Date.now() - began) / 1000),
    });
    process.stderr.write(`[ship-gate] ${step.id}: ${outcome} (${verdict})\n`);
  }
} catch (e) {
  process.stderr.write(`[ship-gate] could not run: ${e.message}\n`);
  exit = 2;
} finally {
  if (!KEEP) await removeScratch();
  else process.stderr.write(`[ship-gate] kept ${scratch}\n`);
}

const { text, passing, counted } = report(results);
console.log(text);
const jsonOut = flag("--json");
if (jsonOut)
  writeFileSync(
    resolve(jsonOut),
    `${JSON.stringify(
      {
        passing,
        counted,
        ...(shard && { shard: { i: shard.i, n: shard.n }, steps: STEPS.map((s) => s.id), exit }),
        results,
      },
      null,
      2,
    )}\n`,
  );
process.exit(exit);
