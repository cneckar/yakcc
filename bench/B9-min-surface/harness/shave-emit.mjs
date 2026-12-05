// SPDX-License-Identifier: MIT
//
// bench/B9-min-surface/harness/shave-emit.mjs
//
// @decision DEC-BENCH-B9-SHAVE-EMIT-001
// @title Arm A from the real pipeline: the model's code shaved, its entry's closure emitted (#1659)
// @status accepted
// @rationale
//   Arm A was hand-written at three granularities (DEC-V0-MIN-SURFACE-004). Here it is what yakcc
//   gives for a B9 task, by the agent loop of AGENTS.md:
//   1. Search first. In a fresh project (`yakcc init`) `yakcc_find_modules` searches the local
//      registry's shaved roots, of which there are none, then the registry server's catalog
//      (`GET /v1/roots`). That route is not served (404, 2026-12-05), so the search has nothing to
//      offer and the agent writes the code.
//   2. What the agent writes, it stores as atoms: arm B's code (the model's answer to the same
//      prompt) is shaved (`yakcc shave`), and the entry's closure emitted
//      (`yakcc emit <root> --target ts`). That closure, with the one module it imports
//      (`@yakcc/duc/runtime`), is arm A.
//   So arm A and arm B differ by exactly what the shave and emit do to the code. Nothing in arm A
//   is written by hand.
//
//   CAPABILITIES (#1659 item 3). Each arm's platform primitives and their capability labels, from
//   `primitiveReport` on the Node base set over the lifted file.
//
// Usage:
//   node harness/shave-emit.mjs [--tasks a,b] [--out dir]
// Writes <out>/<task>/closure.ts (+ node_modules/@yakcc/duc) and <out>/manifest.json, which
// `run.mjs --arm-a <out>` measures as arm A.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH = resolve(__dirname, "..");
const REPO = resolve(BENCH, "../..");
const CLI = join(REPO, "packages/cli/dist/bin.js");
const require = createRequire(import.meta.url);

export const TASK_ENTRIES = {
  "parse-int-list": "listOfInts",
  "parse-coord-pair": "parseCoordPair",
  "csv-row-narrow": "parseCsvRowNarrow",
  "kebab-to-camel": "kebabToCamel",
  "digits-to-sum": "digitsToSum",
  "even-only-filter": "evenOnlyFilter",
};

function yakcc(args, cwd) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const TS = require(join(REPO, "node_modules/typescript"));
const toJs = (source) =>
  TS.transpileModule(source, {
    compilerOptions: { target: TS.ScriptTarget.ES2022, module: TS.ModuleKind.ESNext },
  }).outputText;

/** The platform primitives a file uses, with their capability labels (Node's base set). */
async function capabilities(file) {
  const duc = await import(pathToFileURL(join(REPO, "packages/duc/dist/index.js")).href);
  const report = duc.primitiveReport(duc.liftAtom(toJs(readFileSync(file, "utf8"))), duc.NODE);
  return {
    primitives: report.uses.map((u) => u.symbol).sort(),
    capabilities: [...new Set(report.uses.flatMap((u) => u.capabilities))].sort(),
    nondeterministic: report.uses.filter((u) => u.nondeterministic).map((u) => u.symbol),
    not_on_target: report.notOnTarget,
  };
}

function installRuntime(taskDir) {
  const to = join(taskDir, "node_modules/@yakcc/duc");
  mkdirSync(join(to, "dist"), { recursive: true });
  writeFileSync(
    join(to, "package.json"),
    JSON.stringify(
      { name: "@yakcc/duc", type: "module", exports: { "./runtime": "./dist/runtime.js" } },
      null,
      2,
    ),
  );
  cpSync(join(REPO, "packages/duc/dist/runtime.js"), join(to, "dist/runtime.js"));
}

async function main() {
  const { values } = parseArgs({
    options: { tasks: { type: "string" }, out: { type: "string" } },
  });
  const out = resolve(values.out ?? join(REPO, "tmp/B9-shave-emit"));
  const ids = values.tasks ? values.tasks.split(",") : Object.keys(TASK_ENTRIES);
  // llm-baseline.mjs reads the command line when it loads: give it none of ours.
  process.argv.splice(2);
  const { getLlmBaseline } = await import(pathToFileURL(join(__dirname, "llm-baseline.mjs")).href);
  const manifest = { tasks: {} };
  for (const id of ids) {
    const entry = TASK_ENTRIES[id];
    const record = { entry };
    console.log(`[${id}]`);
    const armB = (await getLlmBaseline({ taskId: id, dryRun: true })).reps[0]?.emit_path;
    const taskDir = join(out, id);
    const pkg = join(taskDir, "package");
    rmSync(taskDir, { recursive: true, force: true });
    mkdirSync(join(pkg, "src"), { recursive: true });
    cpSync(armB, join(pkg, "src/index.ts"));
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: `b9-${id}`, version: "0.0.0", main: "src/index.ts" }),
    );
    const registry = join(taskDir, "registry.sqlite");
    const shave = yakcc(["shave", pkg, "--offline", "--registry", registry], taskDir);
    record.shave = shave.out
      .split("\n")
      .filter((l) => /^\s*(roots|stored|refused):/.test(l))
      .map((l) => l.trim());
    const roots = yakcc(["roots", "--all", "--full", "--registry", registry], taskDir).out;
    const line = roots
      .split("\n")
      .find((l) => new RegExp(`^[0-9a-f]{12}\\s+\\S+ › ${entry}\\(`).test(l));
    if (line === undefined) {
      record.error = `no root named ${entry}`;
      manifest.tasks[id] = record;
      console.log(`  ${record.error}`);
      continue;
    }
    record.root = line.slice(0, 12);
    const emit = yakcc(
      ["emit", record.root, "--target", "ts", "-o", taskDir, "--registry", registry],
      taskDir,
    );
    if (emit.status !== 0) {
      record.error = `emit failed: ${emit.out.split("\n")[0]}`;
      manifest.tasks[id] = record;
      console.log(`  ${record.error}`);
      continue;
    }
    installRuntime(taskDir);
    const closure = join(taskDir, "closure.ts");
    writeFileSync(join(taskDir, "closure.mjs"), toJs(readFileSync(closure, "utf8")));
    record.emitPath = closure;
    record.mjsPath = join(taskDir, "closure.mjs");
    record.capabilities = { arm_a: await capabilities(closure), arm_b: await capabilities(armB) };
    console.log(`  root ${record.root}; emitted`);
    manifest.tasks[id] = record;
  }
  manifest.generated_at = new Date().toISOString();
  manifest.platform = `${process.platform}-${process.arch}`;
  manifest.node = process.version;
  manifest.yakcc_commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: REPO,
    encoding: "utf8",
  }).trim();
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`manifest: ${join(out, "manifest.json")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
