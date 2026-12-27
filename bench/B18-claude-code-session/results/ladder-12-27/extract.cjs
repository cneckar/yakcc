// node extract.cjs <rows.jsonl> <build> > yakcc-calls.<build>.jsonl
// Every yakcc tool call of each session, with its answer, from the session's transcript.
const fs = require("node:fs");
const path = require("node:path");
const [rowsFile, build] = process.argv.slice(2);
const P = path.join(process.env.HOME, ".claude", "projects");
const dirs = fs.readdirSync(P).map((d) => path.join(P, d));
const text = (c) =>
  c === undefined
    ? null
    : Array.isArray(c.content)
      ? c.content.map((z) => z.text ?? "").join("\n")
      : String(c.content ?? "");
for (const line of fs.readFileSync(rowsFile, "utf8").split("\n").filter(Boolean)) {
  const r = JSON.parse(line);
  const tr = dirs.map((d) => path.join(d, `${r.sessionId}.jsonl`)).find((f) => fs.existsSync(f));
  const calls = [];
  if (tr) {
    const E = fs
      .readFileSync(tr, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const res = new Map();
    for (const e of E)
      for (const c of e.message?.content ?? [])
        if (e.type === "user" && c.type === "tool_result") res.set(c.tool_use_id, c);
    for (const e of E)
      for (const c of e.message?.content ?? []) {
        if (e.type !== "assistant" || c.type !== "tool_use" || !c.name.startsWith("mcp__yakcc__"))
          continue;
        const a = res.get(c.id);
        calls.push({
          tool: c.name.replace("mcp__yakcc__", ""),
          input: c.input,
          isError: a?.is_error === true,
          answer: text(a),
        });
      }
  }
  console.log(
    JSON.stringify({
      task: r.task,
      seed: r.seed,
      build,
      sessionId: r.sessionId,
      transcript: Boolean(tr),
      yakccCalls: calls,
    }),
  );
}
