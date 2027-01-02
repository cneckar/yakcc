// Writes briefs: one fresh `claude -p` session per brief, in an empty folder of its own.
//   node write-briefs.mjs <types.json> <out dir> [--only id:n,...] [--jobs 6] [--model sonnet] [--budget 1.5]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const here = new URL(".", import.meta.url).pathname;
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i < 0 ? d : process.argv[i + 1];
};
const [typesFile, outDir] = process.argv.slice(2);
const types = JSON.parse(readFileSync(typesFile, "utf8"));
const tpl = readFileSync(join(here, "brief-prompt.txt"), "utf8");
const layouts = JSON.parse(readFileSync(join(here, "layouts.json"), "utf8"));
const only = arg("--only") ? new Set(arg("--only").split(",")) : null;
const jobs = Number(arg("--jobs", 6));
const model = arg("--model", "sonnet");
const budget = arg("--budget", "1.5");
const variant = {
  1: "Choose the pieces of logic a typical project of this type needs most.",
  2: "Brief 1 for this type is written separately by someone else and you cannot see it. Choose a different part of this type's core logic than the most obvious one: five to eight pieces that projects of this type also end up writing.",
};
const queue = [];
for (const t of types)
  for (const n of [1, 2]) {
    const key = `${t.id}:${n}`;
    if (only && !only.has(key)) continue;
    const dir = join(outDir, `${t.id}-${n}`);
    if (existsSync(join(dir, "out.json"))) continue;
    queue.push({ t, n, dir });
  }
console.log(`${queue.length} briefs to write`);
const run = ({ t, n, dir }) =>
  new Promise((done) => {
    mkdirSync(dir, { recursive: true });
    const L = layouts[t.language];
    writeFileSync(join(dir, "check.sh"), `#!/usr/bin/env bash\nset -e\nW=$(mktemp -d)\n${L.run}\n`);
    const prompt = tpl
      .replaceAll("{{name}}", t.name)
      .replaceAll("{{description}}", t.description)
      .replaceAll("{{language}}", t.language)
      .replaceAll("{{n}}", String(n))
      .replaceAll("{{variant}}", variant[n])
      .replaceAll("{{layout}}", L.layout)
      .replaceAll("{{check}}", "bash check.sh");
    writeFileSync(join(dir, "prompt.txt"), prompt);
    const p = spawn(
      "claude",
      [
        "-p",
        "--model",
        model,
        "--permission-mode",
        "acceptEdits",
        "--allowedTools",
        "Write,Read,Edit,Bash(bash check.sh)",
        "--max-budget-usd",
        budget,
        "--output-format",
        "json",
        prompt,
      ],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => p.kill("SIGTERM"), 25 * 60 * 1000);
    p.on("close", (code) => {
      clearTimeout(timer);
      writeFileSync(join(dir, "out.json"), out || JSON.stringify({ error: err.slice(0, 2000), code }));
      let r = {};
      try {
        r = JSON.parse(out);
      } catch {}
      console.log(
        `${t.id}-${n} code=${code} $${(r.total_cost_usd ?? 0).toFixed(3)} ${String(r.result ?? err)
          .slice(0, 100)
          .replace(/\n/g, " ")}`,
      );
      done();
    });
  });
const workers = Array.from({ length: jobs }, async () => {
  while (queue.length) await run(queue.shift());
});
await Promise.all(workers);
