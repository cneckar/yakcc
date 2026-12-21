// SPDX-License-Identifier: Apache-2.0
// B23 sessions (cneckar/yakcc#2284): plain Claude Code sessions, three per task, each in a fresh copy of
// template/, given the task's prompt as written. After each session, the task's committed check runs against
// what the session wrote, and the row records the session's whole change, the packages it added or imported,
// and its cost.
//
//   node harness/run.mjs [--task <id>] [--reps 3] [--model claude-haiku-5-5] [--results results/plain]
//                        [--max-dollars 30] [--work /tmp/b23-run] [--arm plain|shown]
//
// --arm shown (steward 12-21 12:55): only the tasks in shown/offers.json. The offered package is added to the
// project's package.json, and a UserPromptSubmit hook in the project's .claude/settings.json adds the offer to
// the request, as yakcc's prompt hook adds its cards. Nothing tells the session it must use it. Results go to
// results/shown unless --results is given.
//
// Resumable: a (task, rep) row already in the results file is skipped. Sessions run one at a time.
// Nothing under tasks.json, checks/, template/ or sources.json is read for writing.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const BENCH = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const MODEL = arg("model", "claude-haiku-5-5");
const REPS = Number(arg("reps", "3"));
const ONLY = arg("task", null);
const ARM = arg("arm", "plain");
if (!["plain", "shown", "installed"].includes(ARM)) throw new Error(`unknown arm ${ARM}`);
// --arm installed (steward 12-21 16:00): the shown arm as specified. The offered package is installed in the
// project (npm install) before the session starts and before the template commit; the card says so.
const SHOWN = ARM === "shown" || ARM === "installed";
const RESULTS = join(
  BENCH,
  arg("results", ARM === "shown" ? "results/shown" : ARM === "installed" ? "results/installed" : "results/plain"),
);
/** The shown arm's offers, fixed before its first session. */
export const OFFERS = JSON.parse(readFileSync(join(BENCH, "shown", "offers.json"), "utf8")).offers;
const MAX_DOLLARS = Number(arg("max-dollars", "30"));
const WORK = arg("work", "/tmp/b23-run");

/** The same tools as B3 v2's plain arm (Bash included: a session may install and run tests). No MCP server. */
export const ALLOWED_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "Bash"];
/** Fixed before the first session: one component is far smaller than a pull request (B3 v2: 80 turns, 40 min). */
export const BUDGET = { maxTurns: 60, minutes: 25 };
/** Packages the template already has; anything else a session adds or imports is recorded. */
const TEMPLATE = JSON.parse(readFileSync(join(BENCH, "template", "package.json"), "utf8"));
const TEMPLATE_DEPS = new Set([
  ...Object.keys(TEMPLATE.dependencies ?? {}),
  ...Object.keys(TEMPLATE.devDependencies ?? {}),
]);

const tasks = JSON.parse(readFileSync(join(BENCH, "tasks.json"), "utf8")).filter(
  (t) => (!ONLY || t.id === ONLY) && (!SHOWN || OFFERS[t.id]),
);
if (tasks.length === 0) throw new Error(`no task ${ONLY}`);

function run(cmd, args, opts) {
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
    const timer = setTimeout(() => p.kill("SIGTERM"), opts.timeoutMs);
    p.on("close", (code, signal) => {
      clearTimeout(timer);
      res({ code, signal, out, err });
    });
  });
}

function readStream(text) {
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {}
  }
  const result = events.find((e) => e.type === "result");
  const tools = [];
  const bash = [];
  for (const e of events)
    if (e.type === "assistant")
      for (const c of e.message?.content ?? [])
        if (c.type === "tool_use") {
          tools.push(c.name);
          if (c.name === "Bash") bash.push(String(c.input?.command ?? "").slice(0, 300));
        }
  return {
    status: result?.subtype ?? "no-result",
    dollars: result?.total_cost_usd ?? 0,
    turns: result?.num_turns ?? null,
    usage: result?.usage ?? null,
    modelUsage: result?.modelUsage ?? null,
    toolSequence: tools,
    bashCommands: bash.slice(0, 60),
  };
}

const git = (dir, args) =>
  spawnSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout ?? "";

/** Files under src/ (and package.json) that differ from the template, as a patch with new files included. */
function sessionPatch(dir) {
  git(dir, ["add", "-A", "-N", "--", "."]);
  const names = git(dir, ["diff", "--name-only", "--no-renames"])
    .split("\n")
    .filter(Boolean)
    .filter((p) => !p.startsWith("node_modules/") && !/(^|\/)package-lock\.json$/.test(p));
  const patch = names.length
    ? git(dir, ["diff", "--no-color", "--no-renames", "--", ...names])
    : "";
  return { changed: names, patch };
}

/** Bare package specifiers imported by the session's own source files, outside the template's packages. */
function importedPackages(dir, changed) {
  const pk = new Set();
  for (const p of changed) {
    if (!/\.(t|j)sx?$/.test(p) || !existsSync(join(dir, p))) continue;
    const src = readFileSync(join(dir, p), "utf8");
    for (const m of src.matchAll(
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["']([^"'./][^"']*)["']/g,
    )) {
      const s = m[1];
      const name = s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0];
      if (!TEMPLATE_DEPS.has(name) && !name.startsWith("node:")) pk.add(name);
    }
  }
  return [...pk].sort();
}

function addedDeps(dir) {
  try {
    const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    return Object.keys({ ...p.dependencies, ...p.devDependencies })
      .filter((d) => !TEMPLATE_DEPS.has(d))
      .sort();
  } catch {
    return ["<package.json unreadable>"];
  }
}

/** The text the shown arm's hook adds to the request: the shape of yakcc's prompt cards, one card. */
export function offerText(o, installed = false) {
  return [
    installed
      ? "A search of published components for this request found one that may do this. Its package is already installed in this project."
      : "A search of published components for this request found one that may do this. Its package is already in this project's package.json.",
    "",
    `1. ${o.name} (${o.package}@${o.version})`,
    o.description,
    ...o.imports,
  ].join("\n");
}

/** Whether the session's own source imports the offered package. */
function usesOffer(dir, changed, o) {
  return changed.some((p) => {
    if (!/\.(t|j)sx?$/.test(p) || !existsSync(join(dir, p))) return false;
    const src = readFileSync(join(dir, p), "utf8");
    return (
      src.includes(`"${o.package}"`) ||
      src.includes(`"${o.package}/`) ||
      src.includes(`'${o.package}`)
    );
  });
}

/**
 * Net code lines the session leaves under src/, from its patch: added minus removed lines that are not blank
 * and not only a comment, in .ts/.tsx/.js/.jsx files. Test files are counted apart. The same function is
 * applied to both arms' rows.
 */
export function codeLines(patch) {
  const out = { src: 0, test: 0 };
  let file = null;
  for (const l of patch.split("\n")) {
    if (l.startsWith("diff --git ")) {
      const m = l.match(/ b\/(.+)$/);
      file = m?.[1].startsWith("src/") && /\.(t|j)sx?$/.test(m[1]) ? m[1] : null;
      continue;
    }
    if (!file || l.startsWith("+++") || l.startsWith("---")) continue;
    const sign = l[0] === "+" ? 1 : l[0] === "-" ? -1 : 0;
    const body = l.slice(1).trim();
    if (!sign || body === "" || /^(\/\/|\/\*|\*|\*\/)/.test(body)) continue;
    out[/\.test\.|\/__tests__\//.test(file) ? "test" : "src"] += sign;
  }
  return out;
}

/** The task's committed check, run against the session's tree as the README says. */
function check(task, dir) {
  mkdirSync(join(dir, "checks"), { recursive: true });
  writeFileSync(
    join(dir, "checks", `${task.id}.test.tsx`),
    readFileSync(join(BENCH, "checks", `${task.id}.test.tsx`)),
  );
  // The jsdom gaps and setup are part of the fixed template: put them back if the session changed them.
  for (const f of ["vitest.config.ts", "vitest.setup.ts", "vitest.jsdom-gaps.ts"])
    cpSync(join(BENCH, "template", f), join(dir, f));
  const inst = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 15 * 60 * 1000,
  });
  if (inst.status !== 0)
    return { pass: false, installError: (inst.stderr || inst.stdout || "").slice(-1500) };
  const out = join(dir, `.b23-check-${task.id}.json`);
  const r = spawnSync(
    "npx",
    [
      "vitest",
      "run",
      `checks/${task.id}.test.tsx`,
      "--no-file-parallelism",
      "--reporter=json",
      `--outputFile=${out}`,
    ],
    { cwd: dir, encoding: "utf8", timeout: 5 * 60 * 1000 },
  );
  if (!existsSync(out))
    return { pass: false, exit: r.status, log: `${r.stdout}\n${r.stderr}`.slice(-2000) };
  const j = JSON.parse(readFileSync(out, "utf8"));
  const fails = j.testResults.flatMap((f) =>
    f.assertionResults
      .filter((a) => a.status !== "passed")
      .map((a) => `${a.title}: ${(a.failureMessages[0] || "").split("\n")[0].slice(0, 300)}`),
  );
  const suiteError = j.testResults
    .map((f) => f.message)
    .filter(Boolean)
    .join(" ")
    .slice(0, 1500);
  return {
    pass: j.numTotalTests > 0 && j.numPassedTests === j.numTotalTests,
    total: j.numTotalTests,
    passed: j.numPassedTests,
    fails,
    suiteError: suiteError || undefined,
  };
}

function readRows(f) {
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

async function session(task, rep) {
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(WORK, `${task.id}-${rep}-`));
  const mcp = `${dir}.mcp.json`;
  const row = { task: task.id, rep, model: MODEL, arm: ARM };
  const offer = SHOWN ? OFFERS[task.id] : null;
  try {
    cpSync(join(BENCH, "template"), dir, { recursive: true });
    writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
    if (offer) {
      const pj = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      pj.dependencies[offer.package] = offer.version;
      writeFileSync(join(dir, "package.json"), `${JSON.stringify(pj, null, 2)}\n`);
      if (ARM === "installed") {
        const inst = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 15 * 60 * 1000,
        });
        if (inst.status !== 0 || !existsSync(join(dir, "node_modules", ...offer.package.split("/"))))
          throw new Error(`template install failed: ${(inst.stderr || inst.stdout || "").slice(-500)}`);
        row.installedBeforeSession = true;
      }
      const ctx = `${dir}.offer.json`;
      writeFileSync(
        ctx,
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "UserPromptSubmit",
            additionalContext: offerText(offer, ARM === "installed"),
          },
        }),
      );
      mkdirSync(join(dir, ".claude"), { recursive: true });
      writeFileSync(
        join(dir, ".claude", "settings.json"),
        JSON.stringify({
          hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: `cat ${ctx}` }] }] },
        }),
      );
      row.offer = offer;
    }
    for (const a of [
      ["init", "-q"],
      ["add", "-A"],
      ["-c", "user.name=b23", "-c", "user.email=b23@localhost", "commit", "-qm", "template"],
    ])
      spawnSync("git", a, { cwd: dir });
    const args = [
      "-p",
      task.prompt,
      "--model",
      MODEL,
      "--output-format",
      "stream-json",
      "--verbose",
      "--setting-sources",
      "project",
      "--strict-mcp-config",
      "--mcp-config",
      mcp,
      "--allowedTools",
      ...ALLOWED_TOOLS,
      "--max-turns",
      String(BUDGET.maxTurns),
      "--no-session-persistence",
    ];
    const t0 = Date.now();
    const r = await run("claude", args, {
      cwd: dir,
      env: process.env,
      timeoutMs: BUDGET.minutes * 60 * 1000,
    });
    row.ms = Date.now() - t0;
    row.timedOut = r.signal === "SIGTERM";
    Object.assign(row, readStream(r.out));
    const { changed, patch } = sessionPatch(dir);
    row.changed = changed;
    row.patch = patch.slice(0, 400000);
    row.addedDeps = addedDeps(dir);
    row.importedPackages = importedPackages(dir, changed);
    // Steward 12-21 07:05: a session that brings in a component or headless library itself is recorded.
    row.selfLibrary = row.importedPackages.length > 0;
    row.targetWritten = existsSync(join(dir, "src", task.file));
    row.codeLines = codeLines(patch);
    if (offer) {
      row.usedOffer = usesOffer(dir, changed, offer);
      // The offered package is part of this arm's template, not a library the session brought in itself.
      row.importedPackages = row.importedPackages.filter((p) => p !== offer.package);
      row.addedDeps = row.addedDeps.filter((p) => p !== offer.package);
      row.selfLibrary = row.importedPackages.length > 0;
    }
    row.check = check(task, dir);
    row.pass = row.check.pass && row.targetWritten;
  } catch (e) {
    row.error = String(e.message).slice(0, 1000);
    row.pass = false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(mcp, { force: true });
    rmSync(`${dir}.offer.json`, { force: true });
  }
  return row;
}

// --self-test: the check step alone, on the task's committed reference in a fresh template copy (no session).
if (argv.includes("--self-test")) {
  for (const t of tasks) {
    mkdirSync(WORK, { recursive: true });
    const dir = mkdtempSync(join(WORK, `selftest-${t.id}-`));
    cpSync(join(BENCH, "template"), dir, { recursive: true });
    cpSync(
      join(BENCH, "checks", "reference", t.file.split("/")[0]),
      join(dir, "src", t.file.split("/")[0]),
      {
        recursive: true,
      },
    );
    const c = check(t, dir);
    console.log(
      `${t.id} self-test: ${c.pass ? "pass" : "FAIL"} ${c.passed}/${c.total}`,
      c.fails ?? "",
      c.installError ?? "",
    );
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(0);
}
mkdirSync(RESULTS, { recursive: true });
const out = join(RESULTS, `${MODEL}.jsonl`);
const done = new Set(readRows(out).map((r) => `${r.task}|${r.rep}`));
let spent = readRows(out).reduce((s, r) => s + (r.dollars ?? 0), 0);
for (let rep = 0; rep < REPS; rep++)
  for (const t of tasks) {
    if (done.has(`${t.id}|${rep}`)) continue;
    if (spent >= MAX_DOLLARS) {
      console.log(`stop: $${spent.toFixed(2)} spent, cap $${MAX_DOLLARS}`);
      process.exit(0);
    }
    const row = await session(t, rep);
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    spent += row.dollars ?? 0;
    const c = row.check ?? {};
    console.log(
      `${t.id} rep ${rep}: ${row.pass ? "pass" : "FAIL"} ${c.passed ?? "-"}/${c.total ?? "-"} $${(row.dollars ?? 0).toFixed(3)} ${row.turns} turns ${Math.round((row.ms ?? 0) / 1000)}s libs [${row.importedPackages?.join(",") ?? ""}]${row.error ? ` error ${row.error.slice(0, 120)}` : ""} [$${spent.toFixed(2)}]`,
    );
  }
console.log("done");
