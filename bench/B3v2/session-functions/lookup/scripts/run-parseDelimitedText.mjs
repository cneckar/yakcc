// Row 4 (excalidraw#12883) parseDelimitedText vs corpus csv-parse@6.2.1 sync and vs parent's parseDelimitedLines
import { parse } from "/home/user/yakcc/packages/shave/src/__fixtures__/module-graph/csv-parse-6.2.1/lib/sync.js";
import assert from "node:assert";
import { createRequire } from "node:module";
// npm candidate: papaparse (installed temporarily in /tmp/b3v2-lookup/A/npm-papa, removed afterwards)
let Papa = null;
try { Papa = createRequire(import.meta.url)("/tmp/b3v2-lookup/A/npm-papa/node_modules/papaparse"); } catch {}
// --- session function, hand-ported from TS (types stripped) ---
const parseDelimitedText = (text, delimiter) => {
  const normalized = text.replace(/\r\n?/g, "\n");
  const length = normalized.length;
  const readQuotedCell = (open) => {
    let value = ""; let i = open + 1;
    while (i < length) {
      if (normalized[i] !== '"') { value += normalized[i]; i++; continue; }
      if (normalized[i + 1] === '"') { value += '"'; i += 2; continue; }
      let end = i + 1;
      while (normalized[end] === " ") end++;
      if (end >= length || normalized[end] === delimiter || normalized[end] === "\n") return { value, end };
      return null;
    }
    return null;
  };
  const readCell = (start) => {
    let open = start;
    while (normalized[open] === " ") open++;
    if (normalized[open] === '"') {
      const quoted = readQuotedCell(open);
      if (quoted) return { value: quoted.value.trim(), end: quoted.end };
    }
    let end = start;
    while (end < length && normalized[end] !== delimiter && normalized[end] !== "\n") end++;
    return { value: normalized.slice(start, end).trim(), end };
  };
  const rows = []; let row = []; let pos = 0;
  while (true) {
    const cell = readCell(pos); row.push(cell.value);
    if (cell.end >= length) { rows.push(row); break; }
    if (normalized[cell.end] === "\n") { rows.push(row); row = []; }
    pos = cell.end + 1;
  }
  return rows.filter((cells) => cells.some((cell) => cell.length > 0));
};
// --- candidate 1: corpus csv-parse (wrapper: 9 lines). Best of the option sets tried:
// {ltrim:true}+manual trim (16/20, fails #4 #9 #12 #19) and {trim:true} below (17/20).
const viaCsvParse = (text, delimiter) => {
  try {
    return parse(text, { delimiter, relax_quotes: true, relax_column_count: true, trim: true,
      skip_empty_lines: true, skip_records_with_empty_values: true });
  } catch (e) {
    return { error: e.code || e.message };
  }
};
// --- candidate 3: npm papaparse (wrapper: 5 lines)
const viaPapa = (text, delimiter) => {
  const r = Papa.parse(text.replace(/\r\n?/g, "\n"), { delimiter, newline: "\n", skipEmptyLines: "greedy", transform: (v) => v.trim() });
  return r.data.filter((row) => row.some((c) => c.length > 0));
};
// --- candidate 2: parent's parseDelimitedLines (project, inner helper of tryParseSpreadsheet) ---
const parentLines = (text, delimiter) => text.replace(/\r\n?/g, "\n").split("\n")
  .filter((line) => line.trim().length > 0).map((line) => line.split(delimiter).map((c) => c.trim()));
const inputs = [
  // task tests
  [`packages/element,"41,941","34,066"`, ","],
  [`"line 1\nline 2"\t5\r\nB\t6`, "\t"],
  [`"say ""hi""",1`, ","],
  [`"Big" Tom,1`, ","],
  [`"abc,1\nd,2`, ","],
  [`"West, retail";1,200`, ";"],
  [`a,1\n,,\nb,2`, ","],
  [`Project,Q1,Q2\npackages/element,"41,941","34,066"\nexcalidraw,"10,000","12,500"`, ","],
  [`Region;Revenue;Units\n"West, retail";1,200;5\nEast;2,300;7`, ";"],
  [`Region;Revenue;Units\n"West, retail";1,200;5\nEast;2,300;7`, ","],
  [`Week Index\tUsers\nWeek 1\t814\nWeek 2\t10,301\nWeek 3\t4,264`, "\t"],
  // synthetic, kinds a paste produces
  [`a\tb\n1\t2\n`, "\t"],
  [`  "x" , 2\n y ,3`, ","],
  [`a,,c\n1,2,3`, ","],
  [`"",1\nq,2`, ","],
  [`a,b\r\n\r\nc,d\r\n`, ","],
  [`"a""b",c`, ","],
  [`x;"y;z";w`, ";"],
  [`one`, ","],
  [`"a" ,"b"`, ","],
];
let agree = 0, agreeParent = 0, agreePapa = 0;
inputs.forEach(([t, d], i) => {
  const s = parseDelimitedText(t, d);
  const c = viaCsvParse(t, d);
  const p = parentLines(t, d);
  let ok = false, okp = false;
  try { assert.deepStrictEqual(c, s); ok = true; } catch {}
  try { assert.deepStrictEqual(p, s); okp = true; } catch {}
  if (Papa) { const pp = viaPapa(t, d); let okk = false; try { assert.deepStrictEqual(pp, s); okk = true; } catch {} if (okk) agreePapa++; else console.log(`#${i} papaparse differs`, JSON.stringify(s), "vs", JSON.stringify(pp)); }
  if (ok) agree++; if (okp) agreeParent++;
  if (!ok) console.log(`#${i} csv-parse differs`, JSON.stringify(s), "vs", JSON.stringify(c));
});
console.log(`csv-parse@6.2.1 (corpus) agree ${agree}/${inputs.length}`);
if (Papa) console.log(`papaparse (npm) agree ${agreePapa}/${inputs.length}`); else console.log('papaparse@5.7.2 (npm) not installed here (removed after the run; reinstall into /tmp/b3v2-lookup/A/npm-papa). Recorded run: agree 16/20');
console.log(`parent parseDelimitedLines (project) agree ${agreeParent}/${inputs.length}`);
