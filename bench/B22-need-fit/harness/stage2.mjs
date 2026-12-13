#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// B22 stage 2, statement (#2008). A model writes the need-spec from the task text alone, in one
// headless Claude Code call with no tools and no session; the spec goes to `yakcc_find_modules`
// over B18's bench registry exactly as stage 1's hand-written spec does, and is scored the same way
// (fit.mjs). The arms, pre-registered on #2008:
//   shipped  what a session is given: the discovery prompt as shipped (docs/system-prompts/
//            yakcc-discovery.md, as a model reads it) and find_modules' own tool and spec
//            descriptions, then the task.
//   least    shipped, plus one instruction: state the least capability that does the job, and
//            what you do not need.
//   writer   a spec writer separate from the coding model: B19's writer v3 prompt (#1854).
// Each arm gets one retry with the tool's refusal, as a session gets its error back.
//   node harness/stage2.mjs --arm shipped|least|writer [--seeds 3] [--model claude-haiku-5-5]
//        [--tasks a,b] [--out results/stage2.<arm>.json] [--rescore results/stage2.<arm>.json]
process.env.TZ = "UTC";

import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writerPromptV3 } from "../../B19-need-specs/harness/writer.mjs";
import { pairs, tasks } from "../tasks.mjs";
import { scoreAnswer } from "./fit.mjs";
import { catalogRoots } from "./stage0.mjs";

const argv = process.argv.slice(2);
const arg = (k, d) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : d);
const arm = arg("arm", null);
const model = arg("model", "claude-haiku-5-5");
const seeds = Number(arg("seeds", "3"));
const only = arg("tasks", null)?.split(",");
const out = arg("out", `results/stage2.${arm}.json`);
const rescore = arg("rescore", null);

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const cache = join(repo, "bench", "B18-claude-code-session", ".cache");
const dir = mkdtempSync(join(tmpdir(), "b22s2-"));
for (const f of ["registry.sqlite", "module-index.cache.json"])
  copyFileSync(join(cache, f), join(dir, f));
process.env.YAKCC_REGISTRY_PATH = join(dir, "registry.sqlite");

const { makeFindModulesTool } = await import(
  join(repo, "packages/mcp-registry/dist/tools/modules.js")
);
const { validateNeedSpec } = await import(join(repo, "packages/contracts/dist/index.js"));
const { promptForModel } = await import(join(repo, "packages/cli/dist/lib/discovery-prompt.js"));
const find = makeFindModulesTool();
const http = { get: async () => ({ roots: [] }) };

/** The shipped instructions: the discovery prompt and the tool's own descriptions, verbatim. */
function shippedPrompt(task) {
  const discovery = promptForModel(
    readFileSync(join(repo, "docs/system-prompts/yakcc-discovery.md"), "utf8"),
  );
  const schema = find.inputSchema.properties;
  return `${discovery}
The tool you will call:

yakcc_find_modules: ${find.description}
- spec: ${schema.spec.description}

The task you are about to implement:

<task>
${task.text}
</task>

You will search with yakcc_find_modules({ spec }). Reply with only the spec, a JSON object (no prose, no code fence).`;
}

const LEAST =
  "State the least capability that does the job, and what you do not need: the spec should admit the smallest module that does this task, not a more general one.";

const prompts = {
  shipped: shippedPrompt,
  least: (task) => `${shippedPrompt(task)}\n\n${LEAST}`,
  writer: (task) => writerPromptV3({ spec: task.text }),
};
if (!prompts[arm]) throw new Error(`--arm ${arm}: shipped, least or writer`);

function claude(prompt) {
  return new Promise((res) => {
    const cwd = mkdtempSync(join(tmpdir(), "b22w-"));
    const p = spawn(
      "claude",
      [
        "-p",
        prompt,
        "--model",
        model,
        "--output-format",
        "json",
        "--setting-sources",
        "project",
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        "--tools",
        "",
        "--max-turns",
        "1",
        "--no-session-persistence",
      ],
      { cwd, stdio: ["ignore", "pipe", "pipe"] },
    );
    let o = "";
    let e = "";
    p.stdout.on("data", (d) => {
      o += d;
    });
    p.stderr.on("data", (d) => {
      e += d;
    });
    const timer = setTimeout(() => p.kill("SIGTERM"), 5 * 60 * 1000);
    p.on("close", (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(o);
        res({ text: String(j.result ?? ""), dollars: j.total_cost_usd ?? 0 });
      } catch {
        res({ text: "", dollars: 0, error: `exit ${code}: ${(e || o).slice(0, 300)}` });
      }
    });
  });
}

/** Parse, validate and search a reply: find_modules' answer, or why the spec was refused. */
async function trySpec(text) {
  let spec;
  try {
    spec = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? "");
  } catch {
    return { why: "the reply was not a JSON object" };
  }
  // A reply that wraps the spec as the tool's arguments ({ spec: {...} }) is unwrapped.
  if (spec && typeof spec.spec === "object" && spec.need === undefined) spec = spec.spec;
  const v = validateNeedSpec(spec);
  if (!v.ok) return { why: v.errors.join("; "), spec };
  const r = JSON.parse((await find.handler({ spec }, http))[0].text);
  if (r.error) return { why: r.message ?? r.error, spec };
  return { spec, r };
}

const stage0 = JSON.parse(readFileSync(join(bench, "results", "stage0.json"), "utf8"));
const roots = new Map(catalogRoots().map((r) => [r.id, r]));
const stored = rescore ? JSON.parse(readFileSync(resolve(bench, rescore), "utf8")).rows : null;

const rows = [];
for (const t of tasks.filter((x) => !only || only.includes(x.id))) {
  const floor = stage0.tasks[t.id].least;
  for (let seed = 0; seed < seeds; seed++) {
    const old = stored?.find((r) => r.task === t.id && r.seed === seed);
    if (stored && !old) continue;
    let w = old
      ? { text: old.spec ? JSON.stringify(old.spec) : (old.raw ?? ""), dollars: old.dollars }
      : await claude(prompts[arm](t));
    let dollars = w.dollars ?? 0;
    let got = await trySpec(w.text);
    let retried = old?.retried ?? false;
    if (!old && got.r === undefined) {
      w = await claude(
        `${prompts[arm](t)}\n\nYour previous reply:\n${w.text}\n\nIt was refused: ${got.why}\nReply with the corrected JSON object only.`,
      );
      dollars += w.dollars ?? 0;
      got = await trySpec(w.text);
      retried = true;
    }
    const row = {
      task: t.id,
      family: t.family,
      side: t.side,
      seed,
      floor: floor?.closureSize ?? null,
      dollars,
      retried,
      raw: w.text.slice(0, 4000),
    };
    if (got.spec) row.spec = got.spec;
    if (w.error) row.error = w.error;
    if (got.r === undefined) row.refused = got.why;
    else Object.assign(row, scoreAnswer(t, got.r, roots, floor));
    rows.push(row);
    console.log(
      `${t.side.padEnd(6)} ${t.id.padEnd(24)} #${seed} ${row.decision ?? `refused: ${String(row.refused).slice(0, 60)}`}${row.id ? ` ${row.id} (${row.closureSize})` : ""}${row.job ? ` fit ${row.fit?.toFixed(2) ?? "—"}` : row.falseReuse ? " FALSE REUSE" : ""} | floor ${row.floor ?? "none"}`,
    );
  }
}

// The bar (pre-registered on #2008): a pair counts when its narrow task's decided module has
// fit ≤ 2 in a majority of seeds; the count must be ≥ 80% of stage 1's, with no false reuse.
const stage1 = JSON.parse(readFileSync(join(bench, "results", "stage1.json"), "utf8")).summary;
const withFloor = pairs.filter((p) => stage0.tasks[p.narrow.id].least !== null);
const fitsPair = (id) => {
  const rs = rows.filter((r) => r.task === id);
  return rs.length > 0 && rs.filter((r) => r.fit !== null && r.fit <= 2).length * 2 > rs.length;
};
const count = withFloor.filter((p) => fitsPair(p.narrow.id)).length;
const summary = {
  arm,
  model,
  seeds,
  runs: rows.length,
  pairsWithFloor: withFloor.length,
  narrowFitWithin2: count,
  stage1Count: stage1.narrowFitWithin2,
  bar: 0.8 * stage1.narrowFitWithin2,
  holds: count >= 0.8 * stage1.narrowFitWithin2 && !rows.some((r) => r.falseReuse),
  falseReuse: rows.filter((r) => r.falseReuse).map((r) => `${r.task}#${r.seed}`),
  refused: rows.filter((r) => r.refused).length,
  decided: rows.filter((r) => r.decision === "reuse").length,
  dollars: rows.reduce((s, r) => s + (r.dollars ?? 0), 0),
};
console.log(JSON.stringify(summary));
writeFileSync(resolve(bench, out), `${JSON.stringify({ summary, rows }, null, 2)}\n`);
