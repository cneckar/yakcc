#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Where run 2's extra cost goes on tasks with nothing to reuse (#1667, the steward's order of
// 12-20): from the run's own rows, no new sessions. Paired none-class tasks only (both arms have a
// row), as report.cjs pairs them.
//
//   node harness/cost-split.cjs [results/run2/claude-haiku-5-5.jsonl]
//
// The extra dollars are split exactly into more turns (Δturns at plain's dollars per turn) and
// dearer turns (yakcc's turns at the difference in dollars per turn).
const fs = require("node:fs");
const path = require("node:path");

const dir = path.resolve(__dirname, "..");
const file = process.argv[2] ?? path.join(dir, "results", "run2", "claude-haiku-5-5.jsonl");
const rd = (f) =>
  fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const rows = rd(file).filter((r) => r.dollars != null && r.usage != null);
const classes = new Map(
  rd(path.join(dir, "step3", "classes.jsonl")).map((c) => [`${c.repo}#${c.number}`, c.class]),
);

// Token counts per row: input, cache written, cache read, output. Shown as counts, not dollars:
// on long sessions the result's dollars exceed what its usage block accounts for at any one set
// of prices (about half of run 2's dollars), so a dollar split by token type is not given.
const tok = (r) => [
  r.usage.input_tokens ?? 0,
  r.usage.cache_creation_input_tokens ?? 0,
  r.usage.cache_read_input_tokens ?? 0,
  r.usage.output_tokens ?? 0,
];
const NAMES = ["input", "cache write", "cache read", "output"];
const events = (r) => (r.funnel ?? []).flatMap((e) => e.events ?? []);
const count = (r, kind) => events(r).filter((e) => e.kind === kind).length;
const sum = (rs, f) => rs.reduce((s, r) => s + f(r), 0);

function split(label, keep) {
  const rs = rows.filter((r) => classes.get(r.task) === "none" && keep(r));
  const tasks = [...new Set(rs.map((r) => r.task))].filter(
    (t) =>
      rs.some((r) => r.task === t && r.arm === "plain") &&
      rs.some((r) => r.task === t && r.arm === "yakcc"),
  );
  const arm = (a) => rs.filter((r) => r.arm === a && tasks.includes(r.task));
  const P = arm("plain");
  const Y = arm("yakcc");
  const n = tasks.length;
  const dP = sum(P, (r) => r.dollars);
  const dY = sum(Y, (r) => r.dollars);
  const tP = sum(P, (r) => r.turns ?? 0);
  const tY = sum(Y, (r) => r.turns ?? 0);
  const cP = dP / tP;
  const cY = dY / tY;
  const extra = dY - dP;
  const fromTurns = (tY - tP) * cP;
  const fromPerTurn = tY * (cY - cP);
  const out = [];
  out.push(`\n## ${label}: ${n} paired none-class tasks`);
  out.push(
    `plain $${dP.toFixed(2)}, yakcc $${dY.toFixed(2)}: ratio ${(dY / dP).toFixed(3)}, extra $${extra.toFixed(2)} (${((100 * extra) / dP).toFixed(1)}% of plain)`,
  );
  out.push("");
  out.push("| | plain | yakcc | yakcc − plain | share of the extra |");
  out.push("|---|---:|---:|---:|---:|");
  out.push(`| turns | ${tP} | ${tY} | ${tY - tP} | |`);
  out.push(
    `| dollars per turn | ${cP.toFixed(4)} | ${cY.toFixed(4)} | ${(cY - cP).toFixed(4)} | |`,
  );
  out.push(
    `| **more turns** (Δturns × plain's $/turn) | | | $${fromTurns.toFixed(2)} | ${((100 * fromTurns) / extra).toFixed(0)}% |`,
  );
  out.push(
    `| **dearer turns** (yakcc's turns × Δ$/turn) | | | $${fromPerTurn.toFixed(2)} | ${((100 * fromPerTurn) / extra).toFixed(0)}% |`,
  );
  for (let i = 0; i < 4; i++) {
    const a = sum(P, (r) => tok(r)[i]);
    const b = sum(Y, (r) => tok(r)[i]);
    out.push(
      `| ${NAMES[i]} tokens | ${a} | ${b} | ${b - a} (${((100 * (b - a)) / a).toFixed(0)}%) | |`,
    );
  }
  out.push(
    `| context read per turn (cache read ÷ turns) | ${Math.round(sum(P, (r) => tok(r)[2]) / tP)} | ${Math.round(sum(Y, (r) => tok(r)[2]) / tY)} | ${Math.round(sum(Y, (r) => tok(r)[2]) / tY - sum(P, (r) => tok(r)[2]) / tP)} | |`,
  );
  out.push(
    `| tool calls | ${sum(P, (r) => r.toolCalls ?? 0)} | ${sum(Y, (r) => r.toolCalls ?? 0)} | ${sum(Y, (r) => r.toolCalls ?? 0) - sum(P, (r) => r.toolCalls ?? 0)} | |`,
  );
  out.push(`| of them yakcc's (search, fetch, …) | 0 | ${sum(Y, (r) => r.yakccCalls ?? 0)} | | |`);
  out.push(
    `| Bash calls | ${sum(P, (r) => r.bashCalls ?? 0)} | ${sum(Y, (r) => r.bashCalls ?? 0)} | ${sum(Y, (r) => r.bashCalls ?? 0) - sum(P, (r) => r.bashCalls ?? 0)} | |`,
  );
  out.push(`| writes held by the gate | | ${sum(Y, (r) => count(r, "gate.held"))} | | |`);
  out.push(`| searches (find_modules) | | ${sum(Y, (r) => count(r, "search"))} | | |`);
  out.push(
    `| search seconds | | ${Math.round(
      sum(Y, (r) =>
        events(r)
          .filter((e) => e.kind === "search")
          .reduce((s, e) => s + (e.ms ?? 0), 0),
      ) / 1000,
    )} | | |`,
  );
  out.push(
    `| prompt cards shown | | ${sum(Y, (r) =>
      events(r)
        .filter((e) => e.kind === "prompt.cards")
        .reduce((s, e) => s + (e.shown ?? 0), 0),
    )} | | |`,
  );
  out.push(
    `| minutes | ${Math.round(sum(P, (r) => r.ms ?? 0) / 60000)} | ${Math.round(sum(Y, (r) => r.ms ?? 0) / 60000)} | | |`,
  );
  const deltas = tasks
    .map((t) => Y.find((r) => r.task === t).dollars - P.find((r) => r.task === t).dollars)
    .sort((a, b) => b - a);
  const top = (k) => deltas.slice(0, k).reduce((s, d) => s + d, 0);
  out.push("");
  // A paired bootstrap of the ratio of sums (seeded, 10 000 draws), and the per-task ratio's median.
  let seed = 2089;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pairs = tasks.map((t) => [
    P.find((r) => r.task === t).dollars,
    Y.find((r) => r.task === t).dollars,
  ]);
  const boots = [];
  for (let b = 0; b < 10000; b++) {
    let sp = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      const [p, y] = pairs[Math.floor(rand() * n)];
      sp += p;
      sy += y;
    }
    boots.push(sy / sp);
  }
  boots.sort((x, y) => x - y);
  const ratios = pairs.map(([p, y]) => y / p).sort((x, y) => x - y);
  const dTurns = tasks
    .map((t) => Y.find((r) => r.task === t).turns - P.find((r) => r.task === t).turns)
    .sort((x, y) => x - y);
  const holdsAndCalls = sum(Y, (r) => count(r, "gate.held") + (r.yakccCalls ?? 0));
  out.push("");
  out.push(
    `Ratio of sums ${(dY / dP).toFixed(3)}, 95% paired bootstrap [${boots[250].toFixed(3)}, ${boots[9749].toFixed(3)}]. Per-task ratio: median ${ratios[Math.floor(n / 2)].toFixed(3)}, quartiles ${ratios[Math.floor(n / 4)].toFixed(3)}–${ratios[Math.floor((3 * n) / 4)].toFixed(3)}. Extra turns per task: median ${dTurns[Math.floor(n / 2)]}.`,
  );
  out.push(
    `Held writes plus yakcc tool calls: ${holdsAndCalls}, against ${tY - tP} extra turns (each held write is re-issued, each yakcc call is a turn).`,
  );
  out.push(
    `Tasks where yakcc cost more: ${deltas.filter((d) => d > 0).length} of ${n}. The 5 largest differences sum to $${top(5).toFixed(2)} (${((100 * top(5)) / extra).toFixed(0)}% of the extra); the median difference is $${deltas[Math.floor(n / 2)].toFixed(4)}.`,
  );
  // Per task, so a few sessions carrying the whole extra are visible.
  out.push("");
  out.push(
    "| task | plain $ | yakcc $ | Δ$ | plain turns | yakcc turns | held | searches | yakcc calls |",
  );
  out.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const t of tasks.sort()) {
    const p = P.find((r) => r.task === t);
    const y = Y.find((r) => r.task === t);
    out.push(
      `| ${t} | ${p.dollars.toFixed(3)} | ${y.dollars.toFixed(3)} | ${(y.dollars - p.dollars).toFixed(3)} | ${p.turns} | ${y.turns} | ${count(y, "gate.held")} | ${count(y, "search")} | ${y.yakccCalls} |`,
    );
  }
  console.log(out.join("\n"));
}

split("All repositories", () => true);
split("excalidraw + next-ai-draw-io (pooled, as the report)", (r) =>
  /excalidraw|next-ai/.test(r.repo),
);
split("reactive-resume", (r) => r.repo.startsWith("reactive-resume/"));
split("cal.diy", (r) => r.repo.startsWith("calcom/"));
