// SPDX-License-Identifier: MIT
//
// bench/B9-min-surface/harness/shave-emit.mjs
//
// @decision DEC-BENCH-B9-SHAVE-EMIT-001
// @title Arm A from the real pipeline: search catalog first, else shave and emit Arm B (#1659, #1998)
// @status accepted (amended by DEC-BENCH-B9-B2-DESIGN-001)
// @rationale
//   Arm A is never hand-written. For each B9 task:
//   1. When `--registry <path>` is passed (e.g., a freshly initialized project's seeded registry),
//      search the root catalog (`yakcc query <need> --roots`) for a candidate whose exported entry
//      matches the task. If found and emittable with no closure holes, emit that catalog root
//      (`source: "catalog"`).
//   2. Otherwise, follow the fallback of the agent loop: shave Arm B's code (`yakcc shave`) and
//      emit its entry's closure (`yakcc emit <root> --target ts`), recording `source: "shave-arm-b"`.
//   Per DEC-BENCH-B9-B2-DESIGN-001, B9 evaluates shape escapes (0), REFUSED-EARLY (>=95%),
//   in-shape equivalence (100%), and host capabilities (`primitiveReport` on Node's base set);
//   the >=90% reachable-function reduction bar is retired (carried by B10).
//
// Usage:
//   node harness/shave-emit.mjs [--tasks a,b] [--out dir] [--registry path]
// Writes <out>/<task>/closure.ts (+ node_modules/@yakcc/duc) and <out>/manifest.json, which
// `run.mjs --arm-a <out>` measures as arm A.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

export const TASK_QUERIES = {
  "parse-int-list": "parse bracketed list of non-negative ASCII decimal integers",
  "parse-coord-pair": "parse coordinate pair (x,y) of non-negative decimal integers",
  "csv-row-narrow": "parse unquoted 3-field ASCII CSV row",
  "kebab-to-camel": "convert kebab-case string to camelCase",
  "digits-to-sum": "sum decimal digits of an ASCII digit string",
  "even-only-filter": "filter readonly array of safe integers to even numbers",
};

function yakcc(args, cwd) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    // A benchmark publishes nothing and fetches nothing during shave/query/emit.
    env: { ...process.env, YAKCC_AIRGAP: "1" },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/**
 * Parse `yakcc query <need> --roots` output lines into `{ root, name, raw }` candidates.
 * Matches lines carrying a 12–64 hex root id and a rendered `pkg › name(...)` label.
 */
export function parseRootQueryOutput(output) {
  const candidates = [];
  for (const raw of String(output ?? "").split("\n")) {
    const line = raw.trim();
    const m = /^([0-9a-f]{12,64})\s+(.+?)\s+›\s+([A-Za-z_$][\w$]*)\(/.exec(line);
    if (m) {
      candidates.push({ root: m[1], pkg: m[2].trim(), name: m[3], raw: line });
    }
  }
  return candidates;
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

/**
 * Attempt to find and emit a root from an existing catalog registry.
 * Returns `{ root, closure, candidates }` on success, or `{ reason, candidates }` on miss.
 */
function tryCatalogRoot(taskId, entry, catalogRegistry, taskDir) {
  const query = TASK_QUERIES[taskId] ?? entry;
  const res = yakcc(["query", query, "--roots", "--top", "5", "--registry", catalogRegistry], taskDir);
  if (res.status !== 0) {
    return { candidates: [], reason: `query failed: ${res.out.split("\n")[0]}` };
  }
  const candidates = parseRootQueryOutput(res.out);
  const exact = candidates.find((c) => c.name === entry);
  if (!exact) {
    return {
      candidates: candidates.map((c) => `${c.root}:${c.name}`),
      reason: candidates.length === 0 ? "catalog returned 0 roots" : `no catalog root matched entry ${entry}`,
    };
  }
  const emit = yakcc(
    ["emit", exact.root, "--target", "ts", "-o", taskDir, "--registry", catalogRegistry],
    taskDir,
  );
  if (emit.status !== 0) {
    return {
      candidates: candidates.map((c) => `${c.root}:${c.name}`),
      reason: `catalog root ${exact.root} emit failed: ${emit.out.split("\n")[0]}`,
    };
  }
  return { root: exact.root, candidates: candidates.map((c) => `${c.root}:${c.name}`) };
}

async function main() {
  const { values } = parseArgs({
    options: {
      tasks: { type: "string" },
      out: { type: "string" },
      registry: { type: "string" },
    },
  });
  const out = resolve(values.out ?? join(REPO, "tmp/B9-shave-emit"));
  const catalogRegistry = values.registry ? resolve(values.registry) : null;
  if (catalogRegistry !== null && !existsSync(catalogRegistry)) {
    throw new Error(`--registry does not exist: ${catalogRegistry}`);
  }
  const ids = values.tasks ? values.tasks.split(",") : Object.keys(TASK_ENTRIES);
  // llm-baseline.mjs reads the command line when it loads: give it none of ours.
  process.argv.splice(2);
  const { getLlmBaseline } = await import(pathToFileURL(join(__dirname, "llm-baseline.mjs")).href);
  const manifest = {
    decision: "DEC-BENCH-B9-B2-DESIGN-001",
    catalog_registry: catalogRegistry,
    tasks: {},
  };
  for (const id of ids) {
    const entry = TASK_ENTRIES[id];
    const record = { entry, source: "shave-arm-b" };
    console.log(`[${id}]`);
    const armB = (await getLlmBaseline({ taskId: id, dryRun: true })).reps[0]?.emit_path;
    const taskDir = join(out, id);
    rmSync(taskDir, { recursive: true, force: true });
    mkdirSync(taskDir, { recursive: true });

    let emittedFromCatalog = false;
    if (catalogRegistry !== null) {
      const cat = tryCatalogRoot(id, entry, catalogRegistry, taskDir);
      record.catalog_search = {
        candidates: cat.candidates,
        selected: cat.root ?? null,
        fallback_reason: cat.reason ?? null,
      };
      if (cat.root) {
        record.source = "catalog";
        record.root = cat.root;
        emittedFromCatalog = true;
      }
    }

    if (!emittedFromCatalog) {
      const pkg = join(taskDir, "package");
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
    }

    installRuntime(taskDir);
    const closure = join(taskDir, "closure.ts");
    writeFileSync(join(taskDir, "closure.mjs"), toJs(readFileSync(closure, "utf8")));
    record.emitPath = closure;
    record.mjsPath = join(taskDir, "closure.mjs");
    record.capabilities = { arm_a: await capabilities(closure), arm_b: await capabilities(armB) };
    console.log(`  root ${record.root} (${record.source}); emitted`);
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
