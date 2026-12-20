// Distributions and AUROCs from b16.jsonl, b3v2-seed.jsonl, cross.jsonl -> table.md (body only;
// the prose is added by hand around the generated part between the markers).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auroc, quantiles, readJsonl } from "./lib.mjs";

const dir = new URL(".", import.meta.url).pathname;
const b16 = readJsonl(join(dir, "b16.jsonl"));
const seed = readJsonl(join(dir, "b3v2-seed.jsonl"));
const cross = readJsonl(join(dir, "cross.jsonl"));
const SCORES = [
  ["top1_rrf", "fused RRF score of the best hit (max 2/61=0.03279)"],
  ["top1_cos", "dense cosine of the best hit"],
  ["max_cos", "best dense cosine over all exported roots"],
  ["top1_bm25", "raw BM25 of the best hit"],
  ["max_bm25", "best raw BM25 over exported roots"],
  ["gap_rrf_1_2", "RRF gap, best minus second"],
  ["namedInShown", "shown cards whose name the prompt says (namedBy)"],
];
const f = (x, d = 4) => (x === null || x === undefined ? "–" : typeof x === "number" ? (Number.isInteger(x) ? String(x) : x.toFixed(d)) : String(x));
const qrow = (label, xs) => {
  const q = quantiles(xs);
  return q ? `| ${label} | ${q.n} | ${f(q.min)} | ${f(q.p10)} | ${f(q.p25)} | ${f(q.p50)} | ${f(q.p75)} | ${f(q.p90)} | ${f(q.max)} |` : `| ${label} | 0 | | | | | | | |`;
};
const QH = "| group | n | min | p10 | p25 | p50 | p75 | p90 | max |\n|---|---|---|---|---|---|---|---|---|";
const out = [];
const fetchedS = b16.filter((r) => r.fetched);
const notS = b16.filter((r) => !r.fetched);
const none65 = seed.filter((r) => r.inRun2Yakcc);
const none118 = seed.filter((r) => r.top1_rrf !== undefined);

out.push("## A. Score distributions: B16 sessions (B18 corpus index, as the sessions searched) and B3 v2 none tasks (seed roots only — PARTIAL)\n");
for (const [k, label] of SCORES) {
  out.push(`### ${k}: ${label}\n`);
  out.push(QH);
  out.push(qrow(`B16 G-haiku sessions that fetched`, fetchedS.map((r) => r[k])));
  out.push(qrow(`B16 G-haiku sessions that did not fetch`, notS.map((r) => r[k])));
  out.push(qrow(`B3 v2 none, run 2 yakcc tasks, seed only`, none65.map((r) => r[k])));
  out.push(qrow(`B3 v2 none, all 118, seed only`, none118.map((r) => r[k])));
  out.push("");
}
out.push("## B. AUROC (P[score of positive > score of negative], ties ½)\n");
out.push("| score | B16 fetched (154) vs B3v2 none run-2 (65), seed-only | B16 fetched vs B3v2 none all (118), seed-only | B16 fetched (154) vs B16 not fetched (11) |");
out.push("|---|---|---|---|");
for (const [k] of SCORES)
  out.push(`| ${k} | ${f(auroc(fetchedS.map((r) => r[k]), none65.map((r) => r[k])), 3)} | ${f(auroc(fetchedS.map((r) => r[k]), none118.map((r) => r[k])), 3)} | ${f(auroc(fetchedS.map((r) => r[k]), notS.map((r) => r[k])), 3)} |`);
out.push("");

out.push("## C. Same library on both sides (cross.jsonl): B16's 11 task prompts vs B3 v2's none requests\n");
out.push("Task-level (one score per prompt). `B16 sessions-weighted` repeats each B16 task once per session that fetched (154).\n");
const fetchedPerTask = {};
for (const r of fetchedS) fetchedPerTask[r.task] = (fetchedPerTask[r.task] ?? 0) + 1;
for (const lib of ["corpus", "seed", "seed+corpus"]) {
  const L = cross.filter((r) => r.lib === lib);
  const B = L.filter((r) => r.side === "B16");
  const Bw = B.flatMap((r) => Array(fetchedPerTask[r.task] ?? 0).fill(r));
  const N65 = L.filter((r) => r.side === "B3v2-none" && r.inRun2Yakcc);
  const N = L.filter((r) => r.side === "B3v2-none");
  out.push(`### library: ${lib} (${L[0]?.entries} entries)\n`);
  out.push("| score | B16 tasks p50 [min–max] | B3v2 none run-2 p50 [p10–p90] (max) | AUROC B16 tasks (11) vs none run-2 (65) | AUROC B16 fetched sessions (154) vs none run-2 (65) | AUROC B16 tasks vs none all (118) |");
  out.push("|---|---|---|---|---|---|");
  for (const [k] of SCORES) {
    const qb = quantiles(B.map((r) => r[k]));
    const qn = quantiles(N65.map((r) => r[k]));
    out.push(`| ${k} | ${f(qb?.p50)} [${f(qb?.min)}–${f(qb?.max)}] | ${f(qn?.p50)} [${f(qn?.p10)}–${f(qn?.p90)}] (${f(qn?.max)}) | ${f(auroc(B.map((r) => r[k]), N65.map((r) => r[k])), 3)} | ${f(auroc(Bw.map((r) => r[k]), N65.map((r) => r[k])), 3)} | ${f(auroc(B.map((r) => r[k]), N.map((r) => r[k])), 3)} |`);
  }
  // A threshold check on the best single score: how many none prompts score at or above the lowest B16 task.
  for (const k of ["top1_rrf", "top1_cos", "max_cos"]) {
    const lo = Math.min(...B.map((r) => r[k]));
    const above = N65.filter((r) => r[k] >= lo).length;
    out.push(`\n${k}: lowest B16 task = ${f(lo)}; B3v2 none run-2 at or above it: ${above} of ${N65.length}`);
  }
  out.push("");
}

out.push("## D. B16 per task (B18 corpus index)\n");
out.push("| task | sessions | fetched | top1_rrf | top1_cos | max_cos | top1_bm25 | both channels | hook card 1 | fetched id among the 3 cards (sessions) |");
out.push("|---|---|---|---|---|---|---|---|---|---|");
for (const t of [...new Set(b16.map((r) => r.task))]) {
  const R = b16.filter((r) => r.task === t);
  const r = R[0];
  const inCards = R.filter((x) => x.fetched && x.fetchedShownRank.some((n) => n > 0)).length;
  out.push(`| ${t} | ${R.length} | ${R.filter((x) => x.fetched).length} | ${f(r.top1_rrf, 5)} | ${f(r.top1_cos)} | ${f(r.max_cos)} | ${f(r.top1_bm25, 2)} | ${r.top1_both} | ${r.shownIds[0]} | ${inCards} |`);
}
out.push("");
out.push("## E. B3 v2 none, run 2 yakcc tasks, seed only: per repository\n");
out.push("| repo | n | top1_rrf p50 | top1_cos p50 | max_cos p50 [max] | run 2 sessions with prompt.cards shown>0 | run 2 sessions that fetched |");
out.push("|---|---|---|---|---|---|---|");
for (const repo of [...new Set(none65.map((r) => r.repo))]) {
  const R = none65.filter((r) => r.repo === repo);
  out.push(`| ${repo} | ${R.length} | ${f(quantiles(R.map((r) => r.top1_rrf)).p50, 5)} | ${f(quantiles(R.map((r) => r.top1_cos)).p50)} | ${f(quantiles(R.map((r) => r.max_cos)).p50)} [${f(quantiles(R.map((r) => r.max_cos)).max)}] | ${R.filter((r) => (r.run2PromptCardsShown ?? []).some((n) => n > 0)).length} | ${R.filter((r) => r.run2Fetched).length} |`);
}
out.push("\n## F. Control: the same 11 B16 prompts over the library that holds their package (corpus) vs one that does not (seed)\n");
out.push("| score | B16 on corpus p50 [min–max] | B16 on seed p50 [min–max] | AUROC corpus vs seed |");
out.push("|---|---|---|---|");
for (const [k] of SCORES) {
  const P = cross.filter((r) => r.lib === "corpus" && r.side === "B16").map((r) => r[k]);
  const Q = cross.filter((r) => r.lib === "seed" && r.side === "B16").map((r) => r[k]);
  const a = quantiles(P), b = quantiles(Q);
  out.push(`| ${k} | ${f(a.p50)} [${f(a.min)}–${f(a.max)}] | ${f(b.p50)} [${f(b.min)}–${f(b.max)}] | ${f(auroc(P, Q), 3)} |`);
}
const wq = (side) => quantiles(cross.filter((r) => r.lib === "corpus" && r.side === side).map((r) => r.words));
out.push(`\nPrompt words: B16 ${wq("B16").min}–${wq("B16").max} (median ${wq("B16").p50}); B3v2 none ${wq("B3v2-none").min}–${wq("B3v2-none").max} (median ${wq("B3v2-none").p50}).`);
const gen = out.join("\n");
const file = join(dir, "table.md");
let prev = "";
try {
  prev = readFileSync(file, "utf8");
} catch {}
const START = "<!-- generated by table.mjs -->";
const END = "<!-- end generated -->";
const body = `${START}\n${gen}\n${END}`;
writeFileSync(file, prev.includes(START) ? prev.replace(new RegExp(`${START}[\\s\\S]*${END}`), body) : `${body}\n`);
console.log(gen);
