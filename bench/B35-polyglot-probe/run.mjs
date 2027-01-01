// SPDX-License-Identifier: Apache-2.0
// Item 1, step 1 (#2876; the steward, 17:12 UTC 01-01): calibrate on tasks others found hard. The plain small
// model on the JavaScript exercises of Aider's polyglot benchmark (Aider-AI/polyglot-benchmark: 225 Exercism
// exercises, chosen because at most 3 of 7 strong models solved them), each graded by its own jest tests.
// A dev probe on a public set: nothing here is held out, and nothing is tuned on it.
//
// A session is B18's plain arm (harness/session.mjs: the same Claude Code arguments, tools and project
// setup), given what Aider gives on its first try: the exercise's instructions and its skeleton file, not
// the tests. The grade is the exercise's spec with every test enabled (`xtest` -> `test`), as Aider runs it.
//
//   node bench/B35-polyglot-probe/run.mjs --bench <polyglot-benchmark checkout> --judge <dir with jest>
//     [--model claude-haiku-5-5] [--seeds 3] [--first-seed 0] [--exercises a,b] [--concurrency 4]
//     [--max-dollars 3] [--out results/polyglot.plain.jsonl] [--tests]
// --tests also puts the exercise's spec (every test enabled) in the project and names it in the prompt: the arm
// "plain+tests", which tells an interface or message the tests pin apart from a task the model can't do.
// A stopped run resumes: (exercise, seed) pairs already in --out are skipped.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { removeProject, run } from "../B18-claude-code-session/harness/proc.mjs";
import {
  claudeArgs,
  harness,
  readStream,
  setupProject,
} from "../B18-claude-code-session/harness/session.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const bench = resolve(arg("bench", ""));
const judge = resolve(arg("judge", ""));
const model = arg("model", "claude-haiku-5-5");
const seeds = Number(arg("seeds", "3"));
const firstSeed = Number(arg("first-seed", "0"));
const concurrency = Number(arg("concurrency", "4"));
const maxDollars = Number(arg("max-dollars", "3"));
const showTests = argv.includes("--tests");
const armName = showTests ? "plain+tests" : "plain";
const out = resolve(
  arg(
    "out",
    join(here, "results", showTests ? "polyglot.plain-tests.jsonl" : "polyglot.plain.jsonl"),
  ),
);
const practice = join(bench, "javascript", "exercises", "practice");
if (!existsSync(practice)) throw new Error(`no exercises at ${practice}`);
if (!existsSync(join(judge, "node_modules", ".bin", "jest")))
  throw new Error(`no jest in ${judge}`);

const only = arg("exercises", "").split(",").filter(Boolean);
const exercises = readdirSync(practice)
  .filter((d) => !only.length || only.includes(d))
  .sort();

/** An exercise's files, from its .meta/config.json. */
export function exerciseFiles(dir) {
  const cfg = JSON.parse(readFileSync(join(dir, ".meta", "config.json"), "utf8"));
  return { solution: cfg.files.solution, test: cfg.files.test, example: cfg.files.example };
}

/** Folders beside the exercise that its spec reads (not dot folders). */
export function fixtureDirs(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
    .map((e) => e.name);
}

/** The first-try request, as Aider words it, with the exercise's own instructions. */
export function exercisePrompt(dir, withTests = false) {
  const docs = join(dir, ".docs");
  let text = readFileSync(join(docs, "instructions.md"), "utf8");
  const append = join(docs, "instructions.append.md");
  if (existsSync(append)) text += `\n\n${readFileSync(append, "utf8")}`;
  const { solution, test } = exerciseFiles(dir);
  const tests = withTests
    ? ` The unit tests are in ${test.join(", ")}: read them, and make them pass. Don't change them.`
    : "";
  return `${text.trim()}\n\nUse the above instructions to modify the supplied files: ${solution.join(", ")}. Don't change the names of existing functions or classes, as they may be referenced from other code like unit tests, etc.${tests} Only use standard libraries, don't suggest installing any packages.`;
}

/** Every test enabled, as Aider runs the spec. */
export function enableAll(spec) {
  return spec
    .replace(/\bxtest\(/g, "test(")
    .replace(/\bxit\(/g, "it(")
    .replace(/\bxdescribe\(/g, "describe(");
}

/** Grade solution files with the exercise's spec; returns tests passed of total. */
export function grade(exDir, files, tag) {
  const { test } = exerciseFiles(exDir);
  const work = mkdtempSync(join(judge, "work", `${tag}-`));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(work, name), text);
  for (const t of test)
    writeFileSync(join(work, t), enableAll(readFileSync(join(exDir, t), "utf8")));
  // Fixture folders the spec reads (grep's data/), copied beside it.
  for (const d of fixtureDirs(exDir)) cpSync(join(exDir, d), join(work, d), { recursive: true });
  const report = join(work, "report.json");
  try {
    execFileSync(
      join(judge, "node_modules", ".bin", "jest"),
      [
        "--rootDir",
        judge,
        "--roots",
        work,
        "--json",
        "--outputFile",
        report,
        "--testTimeout",
        "20000",
      ],
      { cwd: judge, stdio: "ignore", timeout: 180_000 },
    );
  } catch {
    // jest exits 1 when a test fails; the report says which.
  }
  try {
    const r = JSON.parse(readFileSync(report, "utf8"));
    // A test the exercise itself skips (`test.skip`, palindrome-products') is not counted.
    const results = r.testResults
      .flatMap((f) => f.assertionResults)
      .filter((a) => a.status !== "pending");
    const failed = results.filter((a) => a.status !== "passed").map((a) => a.fullName);
    const total = results.length;
    const passed = total - failed.length;
    return {
      pass: total > 0 && failed.length === 0 && r.numFailedTestSuites === 0,
      passed,
      total,
      failed: failed.slice(0, 20),
      suiteError: total === 0 ? (r.testResults[0]?.message ?? "").slice(0, 600) : undefined,
    };
  } catch {
    return { pass: false, passed: 0, total: 0, failed: [], suiteError: "no jest report" };
  } finally {
    removeProject(work);
  }
}

async function session({ exercise, seed }) {
  const exDir = join(practice, exercise);
  const { solution, test } = exerciseFiles(exDir);
  const dir = mkdtempSync(join(tmpdir(), `b35-${exercise}-`));
  try {
    const { mcpConfig } = setupProject({ dir, arm: "plain" });
    for (const f of solution) copyFileSync(join(exDir, f), join(dir, f));
    for (const d of fixtureDirs(exDir)) cpSync(join(exDir, d), join(dir, d), { recursive: true });
    if (showTests)
      for (const f of test)
        writeFileSync(join(dir, f), enableAll(readFileSync(join(exDir, f), "utf8")));
    const t0 = Date.now();
    const r = await run(
      "claude",
      claudeArgs({ prompt: exercisePrompt(exDir, showTests), model, mcpConfig }),
      {
        cwd: dir,
        env: process.env,
      },
    );
    const s = readStream(r.out);
    const files = {};
    for (const f of solution)
      files[f] = existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "";
    const g = grade(exDir, files, `${exercise}-${seed}`);
    return {
      exercise,
      seed,
      arm: armName,
      model,
      harness: harness(),
      ...g,
      ms: Date.now() - t0,
      exit: r.code,
      dollars: s.dollars,
      turns: s.turns,
      code: files,
    };
  } finally {
    removeProject(dir);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(join(judge, "work"), { recursive: true });
  const done = new Set();
  let spent = 0;
  if (existsSync(out))
    for (const l of readFileSync(out, "utf8").split("\n").filter(Boolean)) {
      const r = JSON.parse(l);
      done.add(`${r.exercise}#${r.seed}`);
      spent += r.dollars ?? 0;
    }
  const todo = [];
  for (let s = firstSeed; s < firstSeed + seeds; s++)
    for (const exercise of exercises)
      if (!done.has(`${exercise}#${s}`)) todo.push({ exercise, seed: s });
  console.log(
    `${exercises.length} exercises, ${todo.length} sessions to run, $${spent.toFixed(2)} spent`,
  );
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      if (spent >= maxDollars) {
        console.log(`stopped: $${spent.toFixed(2)} spent, cap $${maxDollars}`);
        return;
      }
      const row = await session(todo[next++]);
      spent += row.dollars ?? 0;
      appendFileSync(out, `${JSON.stringify(row)}\n`);
      console.log(
        `${row.exercise} s${row.seed}: ${row.pass ? "pass" : "FAIL"} ${row.passed}/${row.total} $${(row.dollars ?? 0).toFixed(4)} ${row.turns} turns [$${spent.toFixed(2)}]`,
      );
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
}
