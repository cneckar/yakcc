// SPDX-License-Identifier: Apache-2.0
// B3 pre-sprint classification (PROTOCOL.md §1.5, DEC-WI187-008 clauses 1 and 2): a classifier
// that is not the sprinter reads each task's text and nothing else, and names its category by
// PROTOCOL.md §6. It runs once, before any session, and writes tasks.csv. The classifier is a
// separate headless Claude Code call per task, with no tools and no repository.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const CLASSIFIER = "claude-haiku-classifier";
const MODEL = "claude-haiku-5-5";
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const protocol = readFileSync(join(root, "PROTOCOL.md"), "utf8");
const taxonomy = protocol.slice(
  protocol.indexOf("## 6. Task category taxonomy"),
  protocol.indexOf("## 7. Harness quick reference"),
);
const { tasks } = JSON.parse(readFileSync(join(root, "tasks.json"), "utf8"));

function classify(task) {
  const prompt = `You classify an engineering task into one of three categories, before anyone works on it. The categories:\n\n${taxonomy}\nThe task, as written in the project's tracker:\n\n<task>\n${task.text}\n</task>\n\nAnswer with exactly one word: boilerplate, glue, or novel-logic.`;
  const cwd = mkdtempSync(join(tmpdir(), "b3-classify-"));
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = execFileSync(
      "claude",
      ["-p", prompt, "--model", MODEL, "--output-format", "json", "--max-turns", "1",
        "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence"],
      { cwd, encoding: "utf8", maxBuffer: 16 << 20 },
    );
    const word = String(JSON.parse(out).result ?? "").trim().toLowerCase();
    const category = ["boilerplate", "glue", "novel-logic"].find((c) => word.includes(c));
    if (category) return category;
  }
  throw new Error(`no category for ${task.slug}`);
}

const lines = ["slug,category,classifier"];
for (const t of tasks) {
  const category = classify(t);
  lines.push(`${t.slug},${category},${CLASSIFIER}`);
  console.log(t.slug, category);
}
writeFileSync(join(root, "tasks.csv"), `${lines.join("\n")}\n`);
