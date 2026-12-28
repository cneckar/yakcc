// SPDX-License-Identifier: Apache-2.0
// The guide's thirty: every yakcc tool call with its answer, and every Edit or Write the session made
// after its first fetch, from the session transcripts (stream-json), one row per session.
//   node calls.cjs <rows dir> > calls.jsonl
const fs = require("node:fs");
const path = require("node:path");
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter((f) => /^new-q\d+-\d+\.jsonl$/.test(f));
files.sort((a, b) => {
  const [, qa, ia] = /q(\d+)-(\d+)/.exec(a).map(Number);
  const [, qb, ib] = /q(\d+)-(\d+)/.exec(b).map(Number);
  return ia - ib || qa - qb;
});
for (const f of files) {
  const [, q, i] = /q(\d+)-(\d+)/.exec(f).map(Number);
  const uses = new Map();
  const calls = [];
  let fetched = false;
  for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
    if (!line.trim()) continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    for (const b of m.message?.content ?? []) {
      if (b.type === "tool_use") {
        const name = b.name.replace(/^mcp__yakcc__/, "");
        const yak = b.name.startsWith("mcp__yakcc__");
        if (yak || (fetched && (b.name === "Edit" || b.name === "Write"))) {
          const c = { tool: name, input: b.input };
          uses.set(b.id, c);
          calls.push(c);
          if (name === "yakcc_get_module") fetched = true;
        }
      } else if (b.type === "tool_result" && uses.has(b.tool_use_id)) {
        const c = uses.get(b.tool_use_id);
        const t = Array.isArray(b.content)
          ? b.content.map((x) => x.text ?? "").join("")
          : String(b.content ?? "");
        if (c.tool.startsWith("yakcc")) c.answer = t;
        else if (b.is_error) c.error = t.slice(0, 300);
      }
    }
  }
  console.log(JSON.stringify({ q, i, calls }));
}
