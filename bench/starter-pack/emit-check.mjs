// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/emit-check.mjs
//
// Whether each pure atom of the starter pack's candidates (yield.mjs's count, by ambient.mjs)
// emits as the pack's output must (cneckar/yakcc#2348): `yakcc emit <root> --target ts` succeeds,
// the text has no import, `tsc --strict` accepts it (strictTypeScript of @yakcc/duc) and `yakcc
// emit --strict` writes it without a fallback (strict-fallback.mjs), and a second
// emit gives the same bytes. A root is a pure statement that declares a function by name
// (`<pkg>/<file>#<name>`); a pure function a statement makes without a name (`exports.f =
// function`) has no root to emit by and is counted apart. A root that emits cleanly then has to
// pass the differential property (differential.mjs) against the package's published function (its export, loaded as a user loads it), and
// give the same calls under other time zones and locales (machine.mjs); the roots
// that pass are the admitted ones (`--admitted admitted.json`), with licence, tarball integrity and
// the emit's lock entry.
//
// Usage: node bench/starter-pack/emit-check.mjs [--work <dir>] [--out emit-check.json]
//        [--admitted admitted.json] [--only a,b] [--pinned <admitted.json>]
//        `--pinned` checks only the roots that list holds, as admission-check.mjs does nightly,
//        each package shaved with the `@types` tarball that list records for it, as the recipe does.
//        (after `pnpm --filter @yakcc/cli... build` and yield.mjs, whose tarballs it reuses)

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { catalogName, catalogOf } from "./catalog-names.mjs";
import { machineCheck } from "./machine.mjs";
import { typesOfPackages, unpackTypes } from "./pinned-tarball.mjs";
import { EXPECTED_STRICT_FALLBACKS, strictFallback } from "./strict-fallback.mjs";
import {
  checkAgainstDeclaration,
  differentialParams,
  importOf,
  surfaceSource,
} from "./surface.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The standard globals an admitted function may read, with its reach on its card. */
const STANDARD = new Set([
  "TextEncoder",
  "TextDecoder",
  "URL",
  "URLSearchParams",
  "atob",
  "btoa",
  "structuredClone",
]);
const REPO = resolve(HERE, "..", "..");
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    out: { type: "string" },
    admitted: { type: "string" },
    only: { type: "string" },
    // Take each package already checked from `<work>/rows/`, where every finished package's row
    // and admitted roots are kept: a run that was stopped carries on where it stopped.
    resume: { type: "boolean" },
    yield: { type: "string" },
    // Check only the roots an admitted list holds (the pinned pack, admission-check.mjs): the
    // others of each package are neither emitted nor counted.
    pinned: { type: "string" },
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
const ts = createRequire(join(REPO, "packages", "cli", "package.json"))("typescript");
const { strictTypeScript } = await import(
  pathToFileURL(join(REPO, "packages", "duc", "dist", "index.js")).href
);
const { ambientOf, functionsOf, entriesOf, entryOf, reachOf } = await import(
  pathToFileURL(join(HERE, "ambient.mjs")).href
);

const yields = JSON.parse(readFileSync(resolve(values.yield ?? join(HERE, "yield.json")), "utf8"));
// Each taken package's licence and tarball integrity, from the candidate list.
const taken = new Map();
for (const t of JSON.parse(readFileSync(join(HERE, "list.json"), "utf8")).topics)
  for (const l of t.looked) if (l.taken) taken.set(`${l.name}@${l.version}`, l);
const admitted = [];
const pinnedRoots =
  values.pinned === undefined
    ? undefined
    : JSON.parse(readFileSync(resolve(values.pinned), "utf8")).roots;
const pinned = pinnedRoots === undefined ? undefined : new Set(pinnedRoots.map((r) => r.root));
// With `--pinned`, each package is shaved with the `@types` its roots' surface stage read, as the
// recipe shaves it (build-seed.mjs step 2), so what is checked is the graph the seed carries (the
// steward, #1667 12-30 09:27). Without it, a package is shaved as it is published, and the surface
// stage reads `@types` after the shave.
const typesOf = pinnedRoots === undefined ? new Map() : typesOfPackages(pinnedRoots);

/** The differential property, in its own process: a call that never returns fails by time. */
function differential(file, name, closure, params, env) {
  const args = [join(HERE, "differential.mjs"), file, name, closure];
  if (params !== undefined) args.push(params);
  const run = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 120_000,
    // A logged run prints every call: more than the default megabyte.
    maxBuffer: 1 << 28,
    // Under one of the machine stage's setups, with each call logged.
    ...(env === undefined ? {} : { env: { ...process.env, ...env, YAKCC_DIFFERENTIAL_LOG: "1" } }),
  });
  if (run.error !== undefined) return { ok: false, why: `did not finish: ${run.error.code}` };
  // Killed from outside, as the kernel does a process that runs out of memory: say so, rather
  // than an empty reason.
  if (run.signal !== null) return { ok: false, why: `did not finish: killed by ${run.signal}` };
  try {
    return JSON.parse(run.stdout.trim().split("\n").at(-1));
  } catch {
    return { ok: false, why: firstLine(run.stderr) ?? "no result" };
  }
}

/**
 * The root's surface as its contract types it: the provenance header's line
 * `name(a: T, …): R; effects …`. A parameter with no type, or typed `unknown` or `any`, and such a
 * return, are untyped.
 */
function untypedSurface(text) {
  const line = text.match(/^\/\/ {3}([\w$]+\(.*\)): (.*?); effects /m);
  if (line === null) return { slots: 0, untyped: 1, signature: "no contract line" };
  const sig = ts.createSourceFile(
    "sig.ts",
    `declare function ${line[1]}: ${line[2]};`,
    ts.ScriptTarget.Latest,
    true,
  );
  const f = sig.statements[0];
  if (f === undefined || !ts.isFunctionDeclaration(f) || sig.parseDiagnostics.length > 0)
    return { slots: 0, untyped: 1, signature: `${line[1]}: ${line[2]}` };
  const untyped = (t) => t === undefined || /\b(unknown|any)\b/.test(t.getText(sig));
  const types = [...f.parameters.map((p) => p.type), f.type];
  return {
    slots: types.length,
    untyped: types.filter(untyped).length,
    signature: `${line[1]}: ${line[2]}`,
  };
}

/** The `any` the strict pass wrote or the text has, outside comments. */
function anyInBody(text) {
  let n = 0;
  for (const l of text.split("\n"))
    if (!/^\s*\/\//.test(l)) n += (l.match(/\bany\b/g) ?? []).length;
  return n;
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
  const version = y.package.slice(at + 1);
  if (values.only && !values.only.split(",").includes(name)) continue;
  const kept = join(work, "rows", `${y.package.replace("/", "__")}.json`);
  if (values.resume && existsSync(kept)) {
    const done = JSON.parse(readFileSync(kept, "utf8"));
    rows.push(done.row);
    admitted.push(...done.admitted);
    continue;
  }
  const admittedBefore = admitted.length;
  const x = join(work, "pkgs", `${name.replace("/", "__")}@${y.package.slice(at + 1)}`, "x");
  const top = readdirSync(x);
  // Its real path: the module files are found by their real paths, and named relative to this.
  const root = realpathSync(join(x, top.length === 1 ? top[0] : "package"));
  const row = {
    package: y.package,
    roots: 0,
    unnamed: 0,
    emitted: 0,
    strict: 0,
    admitted: 0,
    failures: [],
    measured: [],
  };
  rows.push(row);
  const types = typesOf.get(y.package);
  if (types !== undefined)
    await unpackTypes(
      y.package,
      types,
      dirname(root),
      join(work, "types-unpack", y.package.replace("/", "__")),
    );
  const shave = yakcc(["shave", root]);
  if (shave.status !== 0) {
    row.error = `shave: ${firstLine(shave.stderr || shave.stdout)}`;
    console.log(JSON.stringify(row));
    continue;
  }
  const files = requireClosure(root, entriesOf(root)).filter((f) => !f.endsWith(".json"));
  const sources = files.map((path) => ({
    file: relative(root, path),
    path,
    source: readFileSync(path, "utf8"),
  }));
  const { byId, why } = ambientOf(moduleImplementations(name, sources, root, { split: true }));
  // The shave's root catalog for the package: where it read the package's own TypeScript, a root
  // the build defines is named by its source file there (catalog-names.mjs).
  const listed = yakcc(["roots", y.package, "--json", "--all"]);
  let catalog = catalogOf([]);
  try {
    catalog = catalogOf(JSON.parse(listed.stdout));
  } catch {
    // No catalog for the package: every root keeps the build's name.
  }
  // Roots given the catalog's name, once each: the same source built into several files (an ESM
  // and a CommonJS build, a bundle) is one root. Its build files, in order, are where the surface
  // and the differential read it: the first one the package exports it from.
  const renamed = new Set();
  const buildFiles = new Map();
  for (const [id, mod] of byId)
    for (const st of mod.statements ?? []) {
      if (functionsOf(st, st.graph) === 0 || why.has(st)) continue;
      for (const declared of st.declares) {
        if (catalog.ids.has(`${id.slice(name.length + 1)}#${declared}`)) continue;
        const named = catalogName({
          ts,
          catalog,
          pkgRoot: root,
          file: id.slice(name.length + 1),
          name: declared,
        });
        if (named === undefined) continue;
        const files = buildFiles.get(`${name}/${named}`) ?? [];
        files.push(join(root, id.slice(name.length + 1)));
        buildFiles.set(`${name}/${named}`, files);
      }
    }
  // What each statement reaches, for the card of one admitted with its reach.
  const reach = reachOf(byId);
  for (const [id, mod] of byId) {
    for (const st of mod.statements ?? []) {
      const count = functionsOf(st, st.graph);
      if (count === 0 || why.has(st)) continue;
      if (st.declares.length === 0) {
        row.unnamed += count;
        continue;
      }
      for (const declared of st.declares) {
        let rootId = `${id}#${declared}`;
        if (!catalog.ids.has(rootId.slice(name.length + 1))) {
          const named = catalogName({
            ts,
            catalog,
            pkgRoot: root,
            file: id.slice(name.length + 1),
            name: declared,
          });
          if (named !== undefined) {
            rootId = `${name}/${named}`;
            if (renamed.has(rootId)) continue;
            renamed.add(rootId);
          }
        }
        if (pinned !== undefined && !pinned.has(rootId)) continue;
        row.roots++;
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
        const imported = importOf(text);
        if (imported !== undefined) {
          row.failures.push({ root: rootId, stage: "imports", why: firstLine(imported) });
          continue;
        }
        row.emitted++;
        // The one strict check (strict-fallback.mjs, the steward, #1667 12-28 19:45): what
        // `yakcc emit --strict` writes, which the seed holds and a fetch writes, must be the
        // readable text; a fallback is a strict refusal, unless it is one recorded there. The
        // text the surface is measured on is the emitted text typed by the strict pass, or, where
        // it is the strict emit that types it (a generic export written as an overload), that.
        const strictOut = join(out, "s");
        const strictEmit = yakcc(["emit", rootId, "--target", "ts", "--strict", "-o", strictOut]);
        const fellBack = strictFallback(`${strictEmit.stdout}${strictEmit.stderr}`);
        if (
          strictEmit.status !== 0 ||
          (fellBack !== undefined && !EXPECTED_STRICT_FALLBACKS.includes(rootId))
        ) {
          row.failures.push({
            root: rootId,
            stage: "strict",
            why: (fellBack !== undefined
              ? `a fallback: ${fellBack}`
              : firstLine(strictEmit.stderr || strictEmit.stdout)
            ).slice(0, 200),
          });
          continue;
        }
        let typed;
        try {
          typed = strictTypeScript(text);
        } catch {
          typed = readFileSync(join(strictOut, "closure.ts"), "utf8");
        }
        row.strict++;
        // The surface (the steward's rulings of 21:55 UTC 12-21 and 01:35 UTC 12-22 on #2348): its
        // types are read from the package's own declarations, then `@types/<package>`, then the
        // contract; the body must type-check against a declared signature; a root none of the
        // three types is refused. `any` in the body is counted.
        const contract = untypedSurface(text);
        // The module's file in the package: the record's id less the package's name; for a root
        // given the catalog's name, each build file it is in, until one exports it.
        const measureAt = (file) => {
          const surface = surfaceSource({
            pkgRoot: root,
            pkgName: name,
            version,
            file,
            name: declared,
            contractTyped: contract.untyped === 0,
            work,
          });
          let widened = 0;
          let against;
          if (surface.signature !== undefined) {
            const checked = checkAgainstDeclaration(
              typed,
              declared,
              surface.signature,
              join(out, "declared.ts"),
            );
            against = checked.error;
            widened = checked.widened ?? 0;
          }
          const bodyAny = anyInBody(typed) + widened;
          const params = differentialParams(surface.signature);
          const agrees = differential(file, declared, join(out, "a", "closure.ts"), params);
          return { file, surface, against, bodyAny, params, agrees };
        };
        let at;
        for (const f of buildFiles.get(rootId) ?? [join(root, id.slice(name.length + 1))]) {
          at = measureAt(f);
          if (at.agrees.loadable !== false) break;
        }
        const { file, surface, against, bodyAny, params, agrees } = at;
        const measured = {
          root: rootId,
          source: surface.source,
          signature:
            surface.signature === undefined
              ? contract.signature
              : (surface.signature.overloads ?? [surface.signature])
                  .map(
                    (o) =>
                      `(${o.params.map((q) => `${q.name}: ${q.type}`).join(", ")}) => ${o.returns}`,
                  )
                  .join(" & "),
          contractUntyped: contract.untyped,
          against,
          bodyAny,
          exercised: agrees.exercised,
          ...(agrees.overloads === undefined ? {} : { overloads: agrees.overloads }),
          typedExercised: agrees.typed,
          examples: agrees.examples ?? 0,
          sourceCheck: agrees.sourceCheck,
        };
        row.measured.push(measured);
        if (surface.source === "none") {
          row.failures.push({
            root: rootId,
            stage: "untyped surface",
            why: `no bundled declaration, no @types, and ${contract.untyped} of ${contract.slots} contract types are unknown or any: ${contract.signature}`,
          });
          continue;
        }
        if (against !== undefined) {
          row.failures.push({
            root: rootId,
            stage: "untyped surface",
            why: `the body does not check against its ${surface.source} declaration: ${against}`,
          });
          continue;
        }
        if (agrees.loadable === false) {
          // Not reachable as the package's export (the steward's ruling of 01:05 UTC 12-23): not
          // in the unit and not in the pack.
          row.failures.push({ root: rootId, stage: "not loadable", why: agrees.why });
          continue;
        }
        if (!agrees.ok) {
          const exercise = agrees.exercised !== undefined && /^exercised by/.test(agrees.why ?? "");
          row.failures.push({
            root: rootId,
            stage: exercise ? "exercise" : "differential",
            why: [agrees.why, agrees.counterexample].filter(Boolean).join(": ").slice(0, 300),
          });
          continue;
        }
        // The same calls under other time zones and locales (`machine.mjs`): one difference
        // refuses the root.
        const machine = machineCheck((env) =>
          differential(file, declared, join(out, "a", "closure.ts"), params, env),
        );
        if (!machine.ok) {
          row.failures.push({ root: rootId, stage: "machine", why: machine.why.slice(0, 300) });
          continue;
        }
        row.admitted++;
        const lock = JSON.parse(readFileSync(join(out, "a", "yakcc.lock.json"), "utf8"));
        // Not pure but admitted with its reach (the steward's ruling of 07:35 UTC 12-22): the
        // standard globals it reads and `Date` on its argument, written on its card.
        const uses = [...(reach.get(st) ?? [])]
          .map((r) => (r === "Date" ? "Date on its argument" : r.replace(/\..*$/, "")))
          .filter(
            (r, i, all) =>
              all.indexOf(r) === i && (r === "Date on its argument" || STANDARD.has(r)),
          )
          .sort();
        const source = taken.get(y.package);
        admitted.push({
          root: rootId,
          package: y.package,
          licence: source?.licence,
          integrity: source?.integrity,
          lock: lock.files["closure.ts"],
          differential: {
            // The package file it was compared against (a root the catalog names by its source
            // file is compared against a build file), for the machine stage's reruns.
            file: relative(root, file),
            runs: agrees.runs,
            seed: agrees.seed,
            exercised: agrees.exercised,
            // An overloaded root: each overload's exercising calls, in order, each at least 50
            // (the steward's ruling of 20:40 UTC 12-23 on #1667).
            ...(agrees.overloads === undefined
              ? {}
              : { overloads: agrees.overloads.map((o) => o.exercised) }),
            seededFromExamples: agrees.seeded === true ? agrees.examples : 0,
            reference: agrees.reference,
            sourceCheck: agrees.sourceCheck,
          },
          surface: {
            source: surface.source,
            ...(surface.types === undefined ? {} : { types: surface.types }),
            signature: measured.signature,
          },
          bodyAny,
          ...(uses.length > 0 ? { uses } : {}),
        });
      }
    }
  }
  mkdirSync(dirname(kept), { recursive: true });
  writeFileSync(kept, JSON.stringify({ row, admitted: admitted.slice(admittedBefore) }));
  console.log(
    JSON.stringify({ ...row, failures: row.failures.length, measured: row.measured.length }),
  );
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
    // Of the roots that pass the strict stage: the two numbers of the 21:30 and 21:55 rulings.
    measured: (() => {
      const m = rows.flatMap((r) => r.measured);
      return {
        roots: m.length,
        contractUntyped: m.filter((x) => x.contractUntyped > 0).length,
        bySource: Object.fromEntries(
          ["bundled", "@types", "contract", "none"].map((k) => [
            k,
            m.filter((x) => x.source.startsWith(k)).length,
          ]),
        ),
        failsDeclaration: m.filter((x) => x.against !== undefined).length,
        exercisedUnder50Typed: m.filter((x) => (x.typedExercised ?? 0) < 50).length,
        exercisedUnder50: m.filter((x) => (x.exercised ?? 0) < 50).length,
        bodyAny: m.reduce((a, x) => a + x.bodyAny, 0),
      };
    })(),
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
