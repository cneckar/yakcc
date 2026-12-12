#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// bench/B9-min-surface/harness/session-arm-a.mjs
//
// @decision DEC-BENCH-B9-SESSION-ARM-A-001
// @title Arm A found through module search in a freshly initialized project (#1998)
// @status accepted
// @rationale
//   The 2026-12-05 run made arm A from the model's own code, shaved and emitted, because a fresh
//   project's search had nothing to search. A fresh `yakcc init` is now seeded with a root catalog
//   (#1871). Here arm A is what yakcc gives for the task in such a project: Claude Code itself
//   (headless, B18's session settings) after `yakcc init --airgapped` seeded from the pinned seed
//   asset (the commons is not fed yet, cneckar/yakcc#1886, so the session searches the seed's
//   catalog alone). The request is arm B's locked prompt with B18's file rule. Whatever the session
//   writes to solution.ts, a fetched module or its own code, is arm A. What it searched and
//   fetched is recorded beside it. The corpus is not built from the answers: it is the seed.
//
// Usage:
//   node harness/session-arm-a.mjs --seed-file <yakcc.registry.sqlite[.br]> [--tasks a,b]
//     [--out dir] [--model claude-haiku-5-5]
// Writes <out>/<task>/solution.ts, solution.mjs and <out>/manifest.json, which
// `run.mjs --arm-a <out>` measures as arm A.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  SOLUTION_FILE,
  claudeArgs,
  readStream,
  writeYakccShim,
} from "../../B18-claude-code-session/harness/session.mjs";
import { TASK_ENTRIES } from "./shave-emit.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(__dirname, "../../..");
const CLI = join(REPO, "packages/cli/dist/bin.js");
const require = createRequire(import.meta.url);
const TS = require(join(REPO, "node_modules/typescript"));

function run(cmd, args, opts = {}) {
  return new Promise((res) => {
    const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", () => {});
    const timer = setTimeout(() => p.kill("SIGTERM"), 15 * 60 * 1000);
    p.on("close", (code) => {
      clearTimeout(timer);
      res({ code, out });
    });
  });
}

/** A fresh project after a seeded, air-gapped `yakcc init`, with `yakcc` resolved to the shim. */
function setupSeeded(dir, shim, seedFile) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync(
    shim,
    [
      "init",
      "--airgapped",
      "--seed-file",
      seedFile,
      "--skip-polyglot-hints",
      "--ide",
      "claude-code",
    ],
    { cwd: dir, stdio: "ignore" },
  );
  const settingsFile = join(dir, ".claude", "settings.json");
  writeFileSync(
    settingsFile,
    readFileSync(settingsFile, "utf8").replace(/"command": "yakcc /g, `"command": "${shim} `),
  );
  const mcp = JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8"));
  mcp.mcpServers.yakcc = { command: shim, args: ["mcp"] };
  const mcpConfig = join(dir, ".bench-mcp.json");
  writeFileSync(mcpConfig, JSON.stringify(mcp));
  return mcpConfig;
}

async function main() {
  const { values } = parseArgs({
    options: {
      tasks: { type: "string" },
      out: { type: "string" },
      "seed-file": { type: "string" },
      model: { type: "string" },
    },
  });
  const seedFile = values["seed-file"];
  if (!seedFile || !existsSync(seedFile)) throw new Error("--seed-file <the pinned seed asset>");
  const out = resolve(values.out ?? join(REPO, "tmp/B9-session-arm-a"));
  const model = values.model ?? "claude-haiku-5-5";
  const ids = values.tasks ? values.tasks.split(",") : Object.keys(TASK_ENTRIES);
  // llm-baseline.mjs reads the command line when it loads: give it none of ours.
  process.argv.splice(2);
  const { buildUserPrompt } = await import(join(__dirname, "llm-baseline.mjs"));
  const shim = writeYakccShim(join(out, "bin"), CLI);
  const manifest = { tasks: {}, model, seed_file: seedFile };
  for (const id of ids) {
    const entry = TASK_ENTRIES[id];
    const taskDir = join(out, id);
    const project = join(taskDir, "project");
    rmSync(taskDir, { recursive: true, force: true });
    const mcpConfig = setupSeeded(project, shim, seedFile);
    const prompt = `${buildUserPrompt(id)}\n\nWrite it to \`${SOLUTION_FILE}\` in this directory, exporting \`${entry}\`. The file must be self-contained: it may not import anything, so any code it uses must be in the file.`;
    const r = await run("claude", claudeArgs({ prompt, model, mcpConfig, persist: true }), {
      cwd: project,
    });
    const s = readStream(r.out);
    const record = {
      entry,
      dollars: s.dollars,
      turns: s.turns,
      mcp: s.mcp,
      shown: s.shown,
      searched: s.searched,
      fetched: s.fetched,
      toolNames: s.toolNames,
    };
    const file = join(project, SOLUTION_FILE);
    if (!existsSync(file)) {
      record.error = "no solution.ts";
    } else {
      const ts = join(taskDir, "solution.ts");
      writeFileSync(ts, readFileSync(file, "utf8"));
      const mjs = join(taskDir, "solution.mjs");
      writeFileSync(
        mjs,
        TS.transpileModule(readFileSync(ts, "utf8"), {
          compilerOptions: { target: TS.ScriptTarget.ES2022, module: TS.ModuleKind.ESNext },
        }).outputText,
      );
      record.emitPath = ts;
      record.mjsPath = mjs;
    }
    rmSync(project, { recursive: true, force: true });
    manifest.tasks[id] = record;
    console.log(
      `[${id}] searched ${record.searched}, fetched ${record.fetched.join(" ") || "nothing"}, $${(record.dollars ?? 0).toFixed(4)}${record.error ? `, ${record.error}` : ""}`,
    );
  }
  manifest.generated_at = new Date().toISOString();
  manifest.yakcc_commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: REPO,
    encoding: "utf8",
  }).trim();
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`manifest: ${join(out, "manifest.json")}`);
}

await main();
