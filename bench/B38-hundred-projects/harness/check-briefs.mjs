// SPDX-License-Identifier: Apache-2.0
// Checks every brief before the commit (#2793), by running, not by the writer's word:
//   - the files are there (brief.md, reference/, hidden/, meta.json) and meta.json parses;
//   - every entry point meta.json names appears in brief.md;
//   - the brief names no tool, library or registry (yakcc, npm packages) and says nothing of hidden tests;
//   - the hidden tests pass on the reference (the brief's own check.sh, run here);
//   - the hidden tests fail when the reference is absent (they test something).
// Writes briefs/MANIFEST.json: each brief's id, type, family, language, title, entry points and the
// sha256 of each of its files, in id order. Exits non-zero if any brief fails, listing why.
//   node check-briefs.mjs <bench dir> [--only id,...]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const bench = process.argv[2];
const dir = join(bench, "briefs");
const types = new Map(JSON.parse(readFileSync(join(bench, "types.json"), "utf8")).map((t) => [t.id, t]));
const onlyArg = process.argv.indexOf("--only");
const only = onlyArg > 0 ? new Set(process.argv[onlyArg + 1].split(",")) : null;
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const walk = (d) =>
  readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));

const briefs = [];
const bad = [];
for (const id of readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory()).sort()) {
  if (only && !only.has(id)) continue;
  const b = join(dir, id);
  const type = id.replace(/-[12]$/, "");
  const t = types.get(type);
  const why = [];
  for (const f of ["brief.md", "meta.json", "check.sh", "reference", "hidden"]) if (!existsSync(join(b, f))) why.push(`no ${f}`);
  let meta = {};
  if (existsSync(join(b, "meta.json")))
    try {
      meta = JSON.parse(readFileSync(join(b, "meta.json"), "utf8"));
    } catch {
      why.push("meta.json does not parse");
    }
  const text = existsSync(join(b, "brief.md")) ? readFileSync(join(b, "brief.md"), "utf8") : "";
  // A method `Type.Name` may be named as Go declares it: `func (q *Type) Name(`.
  const names = (e) => {
    if (text.includes(e)) return true;
    const m = /^(\w+)\.(\w+)$/.exec(e);
    return m !== null && new RegExp(`\\(\\w+ \\*?${m[1]}\\) ${m[2]}\\b`).test(text);
  };
  for (const e of meta.entryPoints ?? []) if (!names(e)) why.push(`brief.md does not name ${e}`);
  if (!(meta.entryPoints ?? []).length) why.push("no entry points");
  // `npm install` counts only in the brief's own words: a project may print or expect it (a scaffolder's
  // "next steps"), which the brief then quotes in code.
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  if (/yakcc|registry of atoms|hidden test/i.test(text) || /\bnpm install\b/i.test(prose))
    why.push("brief names a tool or the hidden tests");
  if (why.length === 0) {
    const r = spawnSync("bash", ["check.sh"], { cwd: b, encoding: "utf8", timeout: 300_000 });
    if (r.status !== 0) why.push(`hidden tests fail on the reference: ${(r.stdout + r.stderr).slice(-300).replace(/\n/g, " ")}`);
    const stub = spawnSync("bash", ["-c", readFileSync(join(b, "check.sh"), "utf8").replace(/cp -r reference\/(src|\.) \$W\/(src)?\s*&&/, "mkdir -p $W/src &&")], { cwd: b, encoding: "utf8", timeout: 300_000 });
    if (stub.status === 0) why.push("hidden tests pass with no solution");
  }
  if (why.length) bad.push({ id, why });
  else
    briefs.push({
      id,
      type,
      family: t?.family,
      language: t?.language,
      title: meta.title,
      entryPoints: meta.entryPoints,
      files: Object.fromEntries(
        walk(b)
          .filter((p) => !/out\.json$|check\.sh$/.test(p))
          .map((p) => [relative(b, p), sha(p)])
          .sort(),
      ),
    });
  console.log(`${id}: ${why.length ? `FAIL ${why.join("; ")}` : "ok"}`);
}
if (!only) writeFileSync(join(dir, "MANIFEST.json"), `${JSON.stringify({ count: briefs.length, briefs }, null, 1)}\n`);
console.log(`${briefs.length} ok, ${bad.length} failing`);
process.exit(bad.length ? 1 : 0);
