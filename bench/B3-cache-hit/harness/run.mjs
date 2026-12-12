#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B3 (#1666 item 3): the cache-hit sprint on this repository's own work, with agent sessions as
// the engineers. Per task (tasks.json, fixed by select.mjs; categories in tasks.csv, fixed by
// classify.mjs before any session), two arms, same model, same request:
//   b3-on   the repository at the task's parent commit, after `yakcc init` (MCP server,
//           discovery prompt, both hooks), over the 2026-12-04 nightly registry snapshot
//   b3-off  the same checkout, no yakcc
// Every task is bracketed by `yakcc bench b3 task-begin` / `task-end` markers, and each arm has its
// own telemetry directory. Within an arm, sessions run one at a time, so no two task windows overlap
// (the aggregator joins events to tasks by time). The report is `yakcc bench b3 report`.
//
//   node harness/run.mjs --prepare --snapshot <file>   check the snapshot, build the index cache
//   node harness/run.mjs [--arms b3-on,b3-off] [--tasks slug,slug] [--max-dollars 40]
// Rows are appended to results/<model>.jsonl as sessions finish, so a stopped run resumes.
process.env.TZ = "UTC";

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  claudeArgs,
  readStream,
  writeYakccShim,
} from "../../B18-claude-code-session/harness/session.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};

const { snapshot, tasks: allTasks } = JSON.parse(readFileSync(join(bench, "tasks.json"), "utf8"));
const categories = new Map(
  readFileSync(join(bench, "tasks.csv"), "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => l.split(","))
    .map(([slug, category, classifier]) => [slug, { category, classifier }]),
);

const work = resolve(arg("work", join(tmpdir(), "yakcc-b3")));
const cache = join(work, "cache");
const projects = join(work, "projects");
const telemetryRoot = resolve(arg("telemetry", join(work, "telemetry")));
const registry = join(cache, "registry.sqlite");
const moduleIndexCache = join(cache, "module-index.cache.json");
const cliBin = join(repo, "packages", "cli", "dist", "bin.js");
const shim = writeYakccShim(join(cache, "bin"), cliBin);

/** Remove one session's checkout: only a directory directly under `projects`. */
function removeProject(dir) {
  if (dirname(dir) !== projects || !dir.startsWith(projects + sep)) return;
  rmSync(dir, { recursive: true, force: true });
}

function run(cmd, args, opts = {}) {
  return new Promise((res) => {
    const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      err += d;
    });
    const timer = setTimeout(() => p.kill("SIGTERM"), opts.timeoutMs ?? 20 * 60 * 1000);
    p.on("close", (code) => {
      clearTimeout(timer);
      res({ code, out, err });
    });
  });
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

if (argv.includes("--prepare")) {
  const from = arg("snapshot");
  if (!from) throw new Error("--prepare --snapshot <the release's yakcc.registry.sqlite>");
  if (sha256(from) !== snapshot.sha256) throw new Error(`${from} is not ${snapshot.release}`);
  mkdirSync(cache, { recursive: true });
  // A stopped earlier prepare leaves its WAL beside the registry; SQLite would replay it over
  // the fresh copy.
  for (const ext of ["-wal", "-shm"]) rmSync(`${registry}${ext}`, { force: true });
  copyFileSync(from, registry);
  const catalogSource = arg("catalog-source");
  if (catalogSource) {
    // Run 2 (#2000): give the snapshot what a seeded project has today, a root catalog and module
    // records for yakcc's own packages (#1871), made the way the nightly makes them
    // (`catalogPackages`) from the atom occurrences the snapshot already stores, over a checkout of
    // the snapshot's own commit. The source is the snapshot's commit, which every task's parent
    // follows, so no task's answer is in it. Nothing is sent to the commons.
    const head = execFileSync("git", ["-C", catalogSource, "rev-parse", "HEAD"], {
      encoding: "utf8",
    });
    if (!head.startsWith(snapshot.commit))
      throw new Error(
        `${catalogSource} is at ${head.trim()}, not the snapshot's ${snapshot.commit}`,
      );
    const dist = (pkg, f) => join(repo, "packages", pkg, "dist", f);
    const { openRegistry } = await import(dist("registry", "index.js"));
    const { createLocalEmbeddingProvider } = await import(dist("contracts", "index.js"));
    const { catalogPackages } = await import(dist("cli", "commands/bootstrap.js"));
    const reg = await openRegistry(registry, { embeddings: createLocalEmbeddingProvider() });
    const db = (
      await import(
        join(repo, "packages", "registry", "node_modules", "better-sqlite3", "lib", "index.js")
      )
    ).default;
    const files = new db(registry, { readonly: true })
      .prepare("SELECT DISTINCT source_file AS f FROM block_occurrences ORDER BY f")
      .all()
      .map((r) => resolve(catalogSource, r.f))
      .filter((f) => existsSync(f));
    const c = await catalogPackages(reg, resolve(catalogSource), files, console);
    await reg.close();
    console.log(
      `root catalog: ${c.roots} roots (${c.withGraph} with a graph), ${c.modules} modules, ${c.packages} packages${c.failed.length ? `; failed: ${c.failed.join(", ")}` : ""}`,
    );
  }
  const r = await run(shim, ["hook-prompt", "--build"], {
    env: { ...process.env, YAKCC_REGISTRY_PATH: registry },
    timeoutMs: 60 * 60 * 1000,
  });
  console.log(r.out.trim() || r.err.trim());
  process.exit(0);
}

/** The request, the same for both arms. */
function taskPrompt(task) {
  return `${task.text}\n\n---\nMake this change in this repository. You cannot run commands, builds or tests: read the code and edit the files.`;
}

const model = arg("model", "claude-haiku-5-5");
const arms = arg("arms", "b3-on,b3-off").split(",");
const only = arg("tasks", "") ? arg("tasks").split(",") : null;
const tasks = allTasks.filter((t) => !only || only.includes(t.slug));
const maxDollars = Number(arg("max-dollars", "40"));
const out = resolve(arg("out", join(bench, "results", `${model}.jsonl`)));

if (arms.includes("b3-on") && (!existsSync(registry) || !existsSync(moduleIndexCache)))
  throw new Error("no snapshot registry: run `node harness/run.mjs --prepare --snapshot <file>`");

mkdirSync(dirname(out), { recursive: true });
mkdirSync(projects, { recursive: true });
const done = new Map();
if (existsSync(out))
  for (const line of readFileSync(out, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(line);
    done.set(`${r.task}|${r.arm}`, r);
  }
let spent = [...done.values()].reduce((s, r) => s + (r.dollars ?? 0), 0);

/** Hook telemetry events in a directory (its *.jsonl files; the markers are in a subdirectory). */
function events(dir) {
  if (!existsSync(dir)) return [];
  const all = [];
  for (const f of readdirSync(dir).sort())
    if (f.endsWith(".jsonl"))
      for (const line of readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean))
        try {
          all.push(JSON.parse(line));
        } catch {
          // A line being written.
        }
  return all;
}

function setup(dir, arm, task) {
  execFileSync("git", ["worktree", "add", "--detach", "-f", dir, task.parent], {
    cwd: repo,
    stdio: "ignore",
  });
  const mcpConfig = join(dir, ".bench-mcp.json");
  if (arm === "b3-off") {
    writeFileSync(mcpConfig, JSON.stringify({ mcpServers: {} }));
    return mcpConfig;
  }
  execFileSync(
    shim,
    ["init", "--airgapped", "--no-seed", "--skip-polyglot-hints", "--ide", "claude-code"],
    { cwd: dir, stdio: "ignore" },
  );
  copyFileSync(registry, join(dir, ".yakcc", "registry.sqlite"));
  copyFileSync(moduleIndexCache, join(dir, ".yakcc", "module-index.cache.json"));
  const settingsFile = join(dir, ".claude", "settings.json");
  writeFileSync(
    settingsFile,
    readFileSync(settingsFile, "utf8").replace(/"command": "yakcc /g, `"command": "${shim} `),
  );
  const mcp = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8"));
  mcp.mcpServers.yakcc = { command: shim, args: ["mcp"] };
  writeFileSync(mcpConfig, JSON.stringify(mcp));
  return mcpConfig;
}

async function session(task, arm) {
  const { category, classifier } = categories.get(task.slug);
  const telemetry = join(telemetryRoot, arm);
  mkdirSync(telemetry, { recursive: true });
  const env = { ...process.env, YAKCC_TELEMETRY_DIR: telemetry };
  const dir = join(projects, `${arm}-${task.slug}`);
  removeProject(dir);
  execFileSync("git", ["worktree", "prune"], { cwd: repo });
  try {
    const mcpConfig = setup(dir, arm, task);
    const porcelain = () =>
      new Set(
        execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
          cwd: dir,
          encoding: "utf8",
        })
          .split("\n")
          .filter(Boolean),
      );
    const setupState = porcelain();
    const before = events(telemetry).length;
    const begin = await run(
      shim,
      [
        "bench",
        "b3",
        "task-begin",
        task.slug,
        "--category",
        category,
        "--classifier",
        classifier,
        "--sprint",
        arm,
      ],
      { env },
    );
    const t0 = Date.now();
    const r = await run(
      "claude",
      claudeArgs({ prompt: taskPrompt(task), model, mcpConfig, persist: true }),
      { cwd: dir, env },
    );
    const ms = Date.now() - t0;
    const end = await run(shim, ["bench", "b3", "task-end", task.slug, "--sprint", arm], { env });
    const markers = [begin, end]
      .filter((m) => m.code !== 0)
      .map((m) => m.err.trim() || `exit ${m.code}`);
    const mine = events(telemetry).slice(before);
    const s = readStream(r.out);
    const changedFiles = [...porcelain()].filter((l) => !setupState.has(l)).length;
    return {
      task: task.slug,
      source: task.source,
      category,
      arm,
      model,
      ms,
      exit: r.code,
      ...s,
      hookEvents: mine.length,
      registryHits: mine.filter((e) => e.outcome === "registry-hit").length,
      substituted: mine.filter((e) => e.substituted === true).length,
      changedFiles,
      markerErrors: markers,
    };
  } finally {
    removeProject(dir);
    execFileSync("git", ["worktree", "prune"], { cwd: repo });
  }
}

async function armWorker(arm) {
  for (const task of tasks) {
    if (done.has(`${task.slug}|${arm}`)) continue;
    if (spent >= maxDollars) {
      console.log(`${arm} stopped: $${spent.toFixed(2)} spent, cap $${maxDollars}`);
      return;
    }
    const row = await session(task, arm);
    spent += row.dollars ?? 0;
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    done.set(`${row.task}|${arm}`, row);
    console.log(
      `${row.task} ${arm} [${row.category}]: ${row.status} $${(row.dollars ?? 0).toFixed(3)} ${row.turns} turns, ${row.changedFiles} files, hook events ${row.hookEvents}, hits ${row.registryHits}, substituted ${row.substituted}, yakcc calls ${row.yakccCalls}${row.markerErrors.length ? ` MARKER ERRORS ${row.markerErrors.join("; ")}` : ""} [$${spent.toFixed(2)}]`,
    );
  }
}

console.log(
  `${tasks.length} tasks x ${arms.join("+")}, ${model}; $${spent.toFixed(2)} spent so far`,
);
await Promise.all(arms.map(armWorker));
