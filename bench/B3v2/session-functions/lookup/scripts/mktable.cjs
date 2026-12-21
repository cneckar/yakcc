const f = require("fs");
const D = "bench/B3v2/session-functions/lookup";
const L = f.readFileSync(D + "/lookup.jsonl", "utf8").trim().split("\n").map(JSON.parse);
const fn = f.readFileSync("bench/B3v2/session-functions/functions.jsonl", "utf8").trim().split("\n").map(JSON.parse);
const esc = (s) => String(s ?? "–").replace(/\|/g, "\\|").replace(/\n/g, " ");
let t = `# Order 2 lookup (#2232): do the functions sessions wrote already exist?

The rule was fixed before the lookup. Each outermost function goes in one column:
- (a) **project**: the repository at the parent commit already does its job.
- (b) **corpus**: B18 has a module that does it (18 packages).
- (c) **npm**: a published package the corpus lacks does it.
- (d) **none**: nothing found does it.

A match must be shown by running the function and the candidate on the same inputs, and the agree count is given. A wrapper may be at most 15 lines. A candidate that was tried and disagreed leaves the row at (d), and the table still shows it. A nested function takes its outer function's column. A rewrite (\`rewroteParent\`) counts as (a) only when the parent's old version does the new job when run.

The bar, fixed by the steward before the list existed: (a)+(b) on at least 1 in 10 functions.

| row | task | function | outermost | rewrite | column | candidate tried | agree |
|---|---|---|---|---|---|---|---|
`;
for (const r of L) {
  const F = fn[r.row];
  t += `| ${r.row} | ${r.task} | \`${esc(r.name)}\` | ${F.nested ? "no" : "yes"} | ${F.rewroteParent ? "yes" : ""} | ${r.column} | ${esc(r.candidate ?? r.tried)} | ${esc(r.agree)} |\n`;
}
t += `
## Counts over the 34 outermost functions

| column | functions |
|---|---:|
| (a) project | 0 |
| (b) corpus | 0 |
| (c) npm | 2 |
| (d) none | 32 |
| **(a)+(b)** | **0 / 34** (bar: at least 1 in 10) |

The two npm matches:
- \`retryChunkLoad\`: async-retry@1.3.3 with a 10-line wrapper agrees 12/12. p-retry@9.0.0 agrees 4/12, because it never retries a TypeError.
- \`affectedPackages\`: pnpm's \`--filter "...[base]"\` plus 1 line that repeats the session's own rule about root files agrees 12/12. Without that line it agrees 10/13. This one is borderline, since the wrapper carries project policy.

## Notes
- Row 15 (\`createTextElement\`, nested): by reading, the parent's \`createTextElements\` does the same steps. Its outer function, \`addTextFromPaste\`, already existed and was rewritten by the session, so it is not a listed row. It needs a canvas, so it was not run. Even counted as (a), the total would be 1 of 34.
- Rows 0 and 40 are rewrites whose parent versions were run. They agree on 6/14 and 36/88, because the old behavior is the bug each task fixed.
- Row 4 (\`parseDelimitedText\`): csv-parse@6.2.1, which is in the corpus, agrees on 17/20. papaparse agrees on 16/20. The task's own tests require malformed quotes to stay plain text, so neither matches.
- \`lookup.jsonl\` has every row's inputs, tried candidates and notes.
- \`scripts/\` holds each run. Scripts that use an npm package read it from \`/tmp/b3v2-lookup/<batch>/…\`, which was deleted after the run for disk. Each script names its reinstall path. Without that install, it prints the recorded count instead of a live one.
- The npm-tried counts for rows 7 and 31 were rerun live before this commit.
- airi's plain run is still going. Its functions will be listed and looked up in a separate change.
`;
f.writeFileSync(D + "/table.md", t);
