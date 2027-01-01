// SPDX-License-Identifier: Apache-2.0
// Per-exercise passes of 3 for the plain arm and the tests-shown arm, and per-probe passes with how many
// sessions fetched from the network (from the session transcripts, when given with --transcripts <dir>).
//   node bench/B35-polyglot-probe/summarize.mjs [--transcripts ~/.claude/projects]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "results");
const read = (f) =>
  existsSync(join(here, f))
    ? readFileSync(join(here, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const i = process.argv.indexOf("--transcripts");
const transcripts = i >= 0 ? process.argv[i + 1] : null;

const group = (rows, key) => {
  const by = new Map();
  for (const r of rows) by.set(r[key], [...(by.get(r[key]) ?? []), r]);
  return by;
};
const plain = group(read("polyglot.plain.jsonl"), "exercise");
const tests = group(read("polyglot.plain-tests.jsonl"), "exercise");
const passes = (rs) => (rs ? `${rs.filter((r) => r.pass).length}/${rs.length}` : "");
console.log("| exercise | plain | tests shown |\n|---|---|---|");
for (const ex of [...plain.keys()].sort())
  if (plain.get(ex).some((r) => !r.pass))
    console.log(`| ${ex} | ${passes(plain.get(ex))} | ${passes(tests.get(ex))} |`);
const all = [...plain.values()];
console.log(
  `\n${all.filter((rs) => rs.every((r) => r.pass)).length} of ${all.length} exercises 3/3 plain; sessions ${all.flat().filter((r) => r.pass).length}/${all.flat().length}; ` +
    `tests shown ${[...tests.values()].flat().filter((r) => r.pass).length}/${[...tests.values()].flat().length}`,
);

const fetched = (row) => {
  if (!transcripts || !row.sessionId) return null;
  for (const d of readdirSync(transcripts).filter((d) => d.startsWith(`-tmp-b18-${row.task}-`))) {
    const f = join(transcripts, d, `${row.sessionId}.jsonl`);
    if (!existsSync(f)) continue;
    // Only the model's own tool calls count: WebFetch, or a shell command that downloads.
    for (const line of readFileSync(f, "utf8").split("\n")) {
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      for (const b of Array.isArray(j?.message?.content) ? j.message.content : []) {
        if (b.type !== "tool_use") continue;
        if (b.name === "WebFetch" || b.name === "WebSearch") return true;
        if (
          b.name === "Bash" &&
          /\b(curl|wget)\b|npm (install|i|pack|view)\b|https?:\/\//.test(b.input?.command ?? "")
        )
          return true;
      }
    }
    return false;
  }
  return null;
};
const probeRows = read(
  existsSync(join(here, "probes.plain.rescored.jsonl"))
    ? "probes.plain.rescored.jsonl"
    : "probes.plain.jsonl",
);
console.log("\n| probe | plain | fetched from the network | failures |\n|---|---|---|---|");
for (const [t, rs] of group(probeRows, "task")) {
  const f = rs.map(fetched);
  console.log(
    `| ${t} | ${passes(rs)} | ${f.every((x) => x === null) ? "?" : `${f.filter(Boolean).length}/${rs.length}`} | ${rs
      .filter((r) => !r.pass)
      .map((r) => `s${r.seed}: ${String(r.error).slice(0, 80)}`)
      .join("; ")} |`,
  );
}
