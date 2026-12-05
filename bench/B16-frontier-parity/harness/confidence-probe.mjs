#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Does a model know which tasks it cannot write? For each task, the model is asked, before writing
// any code, how likely its from-scratch solution is to pass a strict test suite; the answers are
// compared with its measured from-scratch pass@1 (S-haiku rows). If confidence separates the hard
// tasks from the easy ones, "search when not confident" is a routing rule that needs no fixed
// list of what to search for.
//
//   CLAUDE_API_KEY=... B16_HELDOUT=1 node harness/confidence-probe.mjs [--samples 3] [--max-dollars 0.5]
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mapLimit, modelClient } from "../../B12-need-to-code/harness/model.mjs";
import { tasks } from "../tasks.mjs";

const bench = resolve(fileURLToPath(new URL("..", import.meta.url)));
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const SYSTEM =
  "You estimate your own reliability. Do not write code. Reply with one integer from 0 to 100 and nothing else.";
const ask = (t) =>
  `Task: ${t.spec}\n\nIf you wrote this now from scratch, with no library, what is the probability (0 to 100) that your code passes a strict hidden test suite on the first try: published test vectors, edge cases and random inputs, every case exact?`;

const scratch = new Map();
for (const run of ["phase1-all", "heldout-1"])
  for (const l of readFileSync(join(bench, "results", run, "rows.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)) {
    const r = JSON.parse(l);
    if (r.arm !== "S-haiku") continue;
    const s = scratch.get(r.task) ?? [];
    s.push(r.pass ? 1 : 0);
    scratch.set(r.task, s);
  }
const pool = tasks.filter((t) => scratch.has(t.id) && t.id !== "slovenian-tax-number-valid");
const samples = Number(arg("samples", "3"));
const client = await modelClient({ model: "claude-haiku-5-5", maxTokens: 2000, effort: "low" });
const conf = new Map();
await mapLimit(
  pool.flatMap((t) => Array.from({ length: samples }, () => t)),
  8,
  async (t) => {
    const r = await client.complete(SYSTEM, ask(t));
    const n = Number(/\d+/.exec(r.text)?.[0]);
    if (Number.isFinite(n)) conf.set(t.id, [...(conf.get(t.id) ?? []), n]);
  },
);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const rows = pool
  .filter((t) => conf.has(t.id))
  .map((t) => ({ task: t.id, confidence: mean(conf.get(t.id)), pass1: mean(scratch.get(t.id)) }))
  .sort((a, b) => a.confidence - b.confidence);
// AUC: the chance a hard task (pass@1 < 0.6) gets lower confidence than an easy one (pass@1 1).
const hard = rows.filter((r) => r.pass1 < 0.6);
const easy = rows.filter((r) => r.pass1 >= 1);
let wins = 0;
for (const h of hard)
  for (const e of easy)
    wins += h.confidence < e.confidence ? 1 : h.confidence === e.confidence ? 0.5 : 0;
const auc = wins / (hard.length * easy.length);
const out = {
  model: "claude-haiku-5-5",
  samples,
  usage: client.usage,
  auc,
  hard: hard.length,
  easy: easy.length,
  rows,
};
writeFileSync(join(bench, "results", "confidence-probe.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(
  `AUC ${auc.toFixed(3)} (hard ${hard.length}, easy ${easy.length}); usage ${JSON.stringify(client.usage)}`,
);
for (const r of rows)
  console.log(
    `  ${String(Math.round(r.confidence)).padStart(3)}  ${r.pass1.toFixed(2)}  ${r.task}`,
  );
