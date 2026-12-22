// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/emit-check.mjs
//
// Whether each pure atom of the starter pack's candidates (yield.mjs's count, by ambient.mjs)
// emits as the pack's output must (cneckar/yakcc#2348): `yakcc emit <root> --target ts` succeeds,
// the text has no import, `tsc --strict` accepts it (strictTypeScript of @yakcc/duc), and a second
// emit gives the same bytes. A root is a pure statement that declares a function by name
// (`<pkg>/<file>#<name>`); a pure function a statement makes without a name (`exports.f =
// function`) has no root to emit by and is counted apart. A root that emits cleanly then has to
// pass the differential property (differential.mjs) against the package's own function; the roots
// that pass are the admitted ones (`--admitted admitted.json`), with licence, tarball integrity and
// the emit's lock entry.
//
// Usage: node bench/starter-pack/emit-check.mjs [--work <dir>] [--out emit-check.json]
//        [--admitted admitted.json] [--only a,b]
//        (after `pnpm --filter @yakcc/cli... build` and yield.mjs, whose tarballs it reuses)

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    out: { type: "string" },
    admitted: { type: "string" },
    only: { type: "string" },
  },
});
const work = resolve(values.work ?? join(HERE, "tmp"));
const BIN = join(REPO, "packages", "cli", "dist", "bin.js");
const { moduleImplementations } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);
const { requireClosure } = await import(
  pathToFileURL(join(REPO, "bench", "B10-import-replacement", "harness", "shave-emit.mjs")).href
);
const { strictTypeScript } = await import(
  pathToFileURL(join(REPO, "packages", "duc", "dist", "index.js")).href
);
const { ambientOf, functionsOf, entryOf } = await import(
  pathToFileURL(join(HERE, "ambient.mjs")).href
);

const yields = JSON.parse(readFileSync(join(HERE, "yield.json"), "utf8"));
// Each taken package's licence and tarball integrity, from the candidate list.
const taken = new Map();
for (const t of JSON.parse(readFileSync(join(HERE, "list.json"), "utf8")).topics)
  for (const l of t.looked) if (l.taken) taken.set(`${l.name}@${l.version}`, l);
const admitted = [];

/** The differential property, in its own process: a call that never returns fails by time. */
function differential(file, name, closure) {
  const run = spawnSync(process.execPath, [join(HERE, "differential.mjs"), file, name, closure], {
    encoding: "utf8",
    timeout: 120_000,
  });
  if (run.error !== undefined) return { ok: false, why: `did not finish: ${run.error.code}` };
  try {
    return JSON.parse(run.stdout.trim().split("\n").at(-1));
  } catch {
    return { ok: false, why: firstLine(run.stderr) ?? "no result" };
  }
}
const project = join(work, "emit-project");
rmSync(project, { recursive: true, force: true });
mkdirSync(join(project, ".yakcc"), { recursive: true });
// A local registry: nothing shaved here is sent anywhere.
writeFileSync(join(project, ".yakccrc.json"), '{"mode":"local"}\n');
const env = { ...process.env, YAKCC_SPLIT_MODULES: "1" };
const yakcc = (args) =>
  spawnSync(process.execPath, [BIN, ...args], { cwd: project, env, encoding: "utf8" });
const init = yakcc(["registry", "init"]);
if (init.status !== 0) throw new Error(`registry init: ${init.stderr}`);

const firstLine = (s) =>
  String(s ?? "")
    .split("\n")
    .find((l) => l.startsWith("error:"))
    ?.slice(0, 200) ??
  String(s ?? "")
    .trim()
    .split("\n")[0]
    ?.slice(0, 200);

const rows = [];
for (const y of yields.packages) {
  if (!y.pure) continue;
  const at = y.package.lastIndexOf("@");
  const name = y.package.slice(0, at);
  if (values.only && !values.only.split(",").includes(name)) continue;
  const x = join(work, "pkgs", `${name.replace("/", "__")}@${y.package.slice(at + 1)}`, "x");
  const top = readdirSync(x);
  const root = join(x, top.length === 1 ? top[0] : "package");
  const row = {
    package: y.package,
    roots: 0,
    unnamed: 0,
    emitted: 0,
    strict: 0,
    admitted: 0,
    failures: [],
  };
  rows.push(row);
  const shave = yakcc(["shave", root]);
  if (shave.status !== 0) {
    row.error = `shave: ${firstLine(shave.stderr || shave.stdout)}`;
    console.log(JSON.stringify(row));
    continue;
  }
  const entry = entryOf(root);
  const files = requireClosure(root, [entry]).filter((f) => !f.endsWith(".json"));
  const sources = files.map((path) => ({
    file: relative(root, path),
    path,
    source: readFileSync(path, "utf8"),
  }));
  const { byId, why } = ambientOf(moduleImplementations(name, sources, root, { split: true }));
  for (const [id, mod] of byId) {
    for (const st of mod.statements ?? []) {
      const count = functionsOf(st, st.graph);
      if (count === 0 || why.has(st)) continue;
      if (st.declares.length === 0) {
        row.unnamed += count;
        continue;
      }
      for (const declared of st.declares) {
        row.roots++;
        const rootId = `${id}#${declared}`;
        const out = join(work, "emit", rootId.replace(/[^\w.-]+/g, "_"));
        const emit = (dir) => yakcc(["emit", rootId, "--target", "ts", "-o", dir]);
        rmSync(out, { recursive: true, force: true });
        const first = emit(join(out, "a"));
        if (first.status !== 0) {
          const why = firstLine(first.stderr);
          // Not a root the CLI's catalog names (a function inside a UMD factory): a gap of its own.
          const stage = /in the root catalog/.test(why) ? "catalog" : "emit";
          row.failures.push({ root: rootId, stage, why });
          continue;
        }
        const text = readFileSync(join(out, "a", "closure.ts"), "utf8");
        const again = emit(join(out, "b"));
        const same =
          again.status === 0 && readFileSync(join(out, "b", "closure.ts"), "utf8") === text;
        if (!same) {
          row.failures.push({ root: rootId, stage: "deterministic", why: "a second emit differs" });
          continue;
        }
        if (/^\s*import\b/m.test(text)) {
          row.failures.push({
            root: rootId,
            stage: "imports",
            why: firstLine(text.match(/^\s*import\b.*$/m)?.[0]),
          });
          continue;
        }
        row.emitted++;
        try {
          strictTypeScript(text);
          row.strict++;
        } catch (e) {
          row.failures.push({
            root: rootId,
            stage: "strict",
            why: String(e.message).slice(0, 200),
          });
          continue;
        }
        // The module's file in the package: the record's id less the package's name.
        const file = join(root, id.slice(name.length + 1));
        const agrees = differential(file, declared, join(out, "a", "closure.ts"));
        if (!agrees.ok) {
          row.failures.push({
            root: rootId,
            stage: "differential",
            why: [agrees.why, agrees.counterexample].filter(Boolean).join(": ").slice(0, 300),
          });
          continue;
        }
        row.admitted++;
        const lock = JSON.parse(readFileSync(join(out, "a", "yakcc.lock.json"), "utf8"));
        const source = taken.get(y.package);
        admitted.push({
          root: rootId,
          package: y.package,
          licence: source?.licence,
          integrity: source?.integrity,
          lock: lock.files["closure.ts"],
          differential: { runs: agrees.runs, seed: agrees.seed },
        });
      }
    }
  }
  console.log(JSON.stringify({ ...row, failures: row.failures.length }));
}

const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
const stages = {};
for (const r of rows) for (const f of r.failures) stages[f.stage] = (stages[f.stage] ?? 0) + 1;
const result = {
  overall: {
    packages: rows.length,
    roots: sum("roots"),
    unnamed: sum("unnamed"),
    emitted: sum("emitted"),
    strict: sum("strict"),
    admitted: sum("admitted"),
    failedAt: stages,
  },
  packages: rows,
};
writeFileSync(
  resolve(values.out ?? join(HERE, "emit-check.json")),
  `${JSON.stringify(result, null, 2)}\n`,
);
writeFileSync(
  resolve(values.admitted ?? join(HERE, "admitted.json")),
  `${JSON.stringify({ admitted: admitted.length, roots: admitted }, null, 2)}\n`,
);
console.log(JSON.stringify(result.overall));
