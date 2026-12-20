// Recomputes callSites in step3/helpers.jsonl with a stricter, still mechanical rule:
// a line (outside the helper's own declaration) in an application file at the merge commit
// where the name is called — `name(`, `name<...>(`, `name?.(` — or used as a JSX element `<name`;
// comment lines (starting with //, /*, *) are skipped. Files: pick-tasks' isSource, plus
// .vue/.svelte/.astro files passing the same test/docs/config/generated/vendored filters.
// Ordered by path (git ls-tree order), then line; at most 5.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isSource } from "../../harness/pick-tasks.mjs";

const WORK = process.env.SUPPLY_WORK ?? "/tmp/b3v2-supply";
const FILE = new URL("../helpers.jsonl", import.meta.url).pathname;
const BRANCH = { "excalidraw/excalidraw": "master" };
const rows = readFileSync(FILE, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const appFile = (p) =>
  isSource(p) ||
  (/\.(vue|svelte|astro)$/.test(p) && isSource(p.replace(/\.(vue|svelte|astro)$/, ".ts")));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

for (const repo of [...new Set(rows.map((r) => r.repo))]) {
  const dir = join(WORK, `${repo.replace("/", "__")}.cs.git`);
  const git = (a, input) =>
    execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", maxBuffer: 1 << 30, input });
  if (!existsSync(join(dir, "HEAD")))
    execFileSync(
      "git",
      [
        "clone",
        "--quiet",
        "--bare",
        "--filter=blob:none",
        "--single-branch",
        "--branch",
        BRANCH[repo] ?? "main",
        "--shallow-since=2025-06-01",
        `https://github.com/${repo}.git`,
        dir,
      ],
      { stdio: "ignore" },
    );
  try {
    for (const sha of [...new Set(rows.filter((r) => r.repo === repo).map((r) => r.mergeSha))]) {
      const entries = git(["ls-tree", "-r", sha])
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          const [meta, path] = l.split("\t");
          const [, type, id] = meta.split(" ");
          return { type, id, path };
        })
        .filter((e) => e.type === "blob" && appFile(e.path));
      const missing = new Set(
        git(["rev-list", "--objects", "--missing=print", "--no-walk", sha])
          .split("\n")
          .filter((l) => l.startsWith("?"))
          .map((l) => l.slice(1).trim()),
      );
      const need = entries.map((e) => e.id).filter((i) => missing.has(i));
      for (let k = 0; k < need.length; k += 2000)
        execFileSync(
          "git",
          [
            "-C",
            dir,
            "-c",
            "fetch.negotiationAlgorithm=noop",
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-write-fetch-head",
            "--recurse-submodules=no",
            "--filter=blob:none",
            "--stdin",
            "origin",
          ],
          {
            input: `${need.slice(k, k + 2000).join("\n")}\n`,
            stdio: ["pipe", "ignore", "inherit"],
          },
        );
      const raw = execFileSync("git", ["-C", dir, "cat-file", "--batch"], {
        input: `${entries.map((e) => e.id).join("\n")}\n`,
        maxBuffer: 1 << 30,
      });
      const texts = [];
      let at = 0;
      for (const e of entries) {
        const nl = raw.indexOf(10, at);
        const size = Number(raw.subarray(at, nl).toString().split(" ")[2]);
        texts.push([e.path, raw.subarray(nl + 1, nl + 1 + size).toString("utf8")]);
        at = nl + 1 + size + 1;
      }
      for (const h of rows.filter((r) => r.mergeSha === sha)) {
        h.callSites = [];
        if (h.name === "(anonymous)") continue;
        const n = esc(h.name);
        const re = new RegExp(
          `(^|[^A-Za-z0-9_$.])${n}\\s*(<[^()]*>)?\\s*(\\?\\.)?\\(|<${n}[\\s/>]|(^|[^A-Za-z0-9_$])\\.${n}\\s*\\(`,
        );
        for (const [p, t] of texts) {
          if (h.callSites.length >= 5) break;
          const ls = t.split("\n");
          for (let i = 0; i < ls.length && h.callSites.length < 5; i++) {
            const ln = i + 1;
            if (p === h.file && ln >= h.startLine && ln <= h.endLine) continue;
            if (/^\s*(\/\/|\/\*|\*)/.test(ls[i])) continue;
            if (re.test(ls[i])) h.callSites.push({ at: `${p}:${ln}`, text: ls[i] });
          }
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
writeFileSync(FILE, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
for (const r of rows)
  console.log(
    r.name,
    "|",
    r.callSites.map((c) => `${c.at} ${c.text.trim().slice(0, 80)}`).join(" || "),
  );
