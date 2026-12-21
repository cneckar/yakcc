// SPDX-License-Identifier: Apache-2.0
//
// bench/load-purity-census/check.mjs
//
// Each census package's own check on the sliced emit (the steward, #2128): its exports load, and
// one call returns what the unsliced package returns. So a purity rule that fires wrongly shows.
//
// For each package of list.json: `npm install <name>@<version>` (its dependencies, which the emit
// links); `YAKCC_SPLIT_MODULES=1 yakcc shave` of the files its built entry requires within it (as
// the census reads it), with each runtime dependency the emit names as a hole shaved whole beside it;
// `yakcc emit` of every root its built entry exports, as one closure, every purity rule on; then,
// in Node, the emitted module beside `require(<name>)`. Where they differ, the same with every rule
// of #2250 and #2258 off tells whether the rules make the difference:
// The roots are the entry module's definitions the loaded package exposes: a key of its exports,
// or the function its `module.exports` is (by name).
//   - exports: every name emitted is exported by the package, with the same type, and a value
//     that is not a function is structurally the same (functions compared by name and length);
//   - one call: the first exported function by name (or the first function inside an exported
//     object, by sorted key path), called with no arguments, returns (or
//     resolves to) the same, structurally, or throws (or rejects with) the same constructor and
//     message as the package's.
// A package whose shave or emit refuses is reported as that, with the reason. A package in which no
// rule fires (census.json) is not run: its records, and so its emit, are the same either way.
//
// Usage: node bench/load-purity-census/check.mjs --work <draw.mjs's work dir> [--only a,b]
//        [--out check.json] (after `pnpm --filter "@yakcc/cli..." build`; needs the npm registry)

import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const CLI = join(REPO, "packages", "cli", "dist", "bin.js");
const TS = createRequire(import.meta.url)(join(REPO, "node_modules", "typescript"));
const { dependenciesOf, requireClosure } = await import(
  pathToFileURL(join(REPO, "bench", "B10-import-replacement", "harness", "shave-emit.mjs")).href
);
const { PURITY_RULES } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);
const { values } = parseArgs({
  options: { work: { type: "string" }, only: { type: "string" }, out: { type: "string" } },
});
const work = resolve(values.work ?? join(HERE, "tmp"));
const list = JSON.parse(readFileSync(join(HERE, "list.json"), "utf8"));

const yakcc = (args, cwd, extra = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    // A shave or emit that takes longer is reported as not checked.
    timeout: 20 * 60 * 1000,
    // A census publishes nothing.
    env: { ...process.env, YAKCC_AIRGAP: "1", YAKCC_SPLIT_MODULES: "1", ...extra },
  });
  return {
    status: r.status,
    out: r.error?.code === "ETIMEDOUT" ? "timed out (20 min)" : `${r.stdout}${r.stderr}`,
  };
};

/** A value as it can be compared across two loads: functions by name and length. */
function shape(v, seen = new Set()) {
  if (typeof v === "function") return `function ${v.name}/${v.length}`;
  if (v === null || typeof v !== "object") return v;
  if (seen.has(v)) return "[cycle]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((x) => shape(x, seen));
  const o = {};
  for (const k of Object.keys(v).sort()) o[k] = shape(v[k], seen);
  return o;
}
/** The key path of the first function in a value, keys sorted, depth first ([] for a function). */
function firstFunction(v, seen = new Set()) {
  if (typeof v === "function") return [];
  if (v === null || typeof v !== "object" || seen.has(v)) return undefined;
  seen.add(v);
  for (const k of Object.keys(v).sort()) {
    const p = firstFunction(v[k], seen);
    if (p !== undefined) return [k, ...p];
  }
  return undefined;
}

/** What a call does: its value (a promise's, awaited) or what it throws (or rejects with). */
const outcome = async (f) => {
  const thrown = (err) => ({ throws: `${err?.constructor?.name}: ${err?.message}` });
  try {
    const v = f();
    if (v !== null && typeof v?.then === "function") {
      try {
        return { resolves: shape(await v) };
      } catch (err) {
        return thrown(err);
      }
    }
    return { returns: shape(v) };
  } catch (err) {
    return thrown(err);
  }
};

function installRuntime(dir) {
  const to = join(dir, "node_modules", "@yakcc", "duc");
  mkdirSync(join(to, "dist"), { recursive: true });
  writeFileSync(
    join(to, "package.json"),
    JSON.stringify({
      name: "@yakcc/duc",
      type: "module",
      exports: { "./runtime": "./dist/runtime.js" },
    }),
  );
  cpSync(join(REPO, "packages", "duc", "dist", "runtime.js"), join(to, "dist", "runtime.js"));
}

async function checkOne(p) {
  const dir = join(work, "check", `${p.name.replace("/", "__")}@${p.version}`);
  const row = { package: `${p.name}@${p.version}` };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "census-check", private: true }));
  try {
    execFileSync(
      "npm",
      [
        "install",
        `${p.name}@${p.version}`,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--silent",
      ],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (err) {
    return { ...row, verdict: "not installed", reason: String(err.message).split("\n")[0] };
  }
  const pkgDir = join(dir, "node_modules", p.name);
  let pkg;
  try {
    pkg = createRequire(join(dir, "x.js"))(p.name);
  } catch (err) {
    return {
      ...row,
      verdict: "package does not load",
      reason: String(err?.message ?? err).slice(0, 300),
    };
  }
  // What the package exposes under a root's name: a key of its exports, its exports itself (a
  // function by its name), or Babel's default export (`var _default = exports.default = …;
  // module.exports = exports.default`).
  const exposed = (name) =>
    pkg !== null && (typeof pkg === "object" || typeof pkg === "function") && name in pkg
      ? pkg[name]
      : typeof pkg === "function" && pkg.name === name
        ? pkg
        : name === "_default"
          ? (pkg?.default ?? pkg)
          : undefined;
  installRuntime(dir);
  // The package as the census reads it: its package.json and the files its built entry requires
  // within it (as B10's shave-emit stages entries), its dependencies beside it.
  const staged = join(dir, "staged", p.name);
  mkdirSync(staged, { recursive: true });
  cpSync(join(pkgDir, "package.json"), join(staged, "package.json"));
  for (const f of requireClosure(pkgDir, [p.entry])) {
    const to = join(staged, relative(pkgDir, f));
    mkdirSync(dirname(to), { recursive: true });
    cpSync(f, to);
  }
  // Its runtime dependencies, transitively, staged beside it and shaved whole into the same
  // registry so its requires of them link (as B10's shave-emit does, #1832).
  const deps = dependenciesOf(pkgDir);
  for (const [name, at] of deps)
    cpSync(at, join(staged, "node_modules", name), {
      recursive: true,
      dereference: true,
      filter: (f) => !relative(at, f).split(/[\\/]/).includes("node_modules"),
    });
  row.dependencies = deps.size;
  const on = await sliced(p, dir, staged, "rules-on", "", exposed, [...deps.keys()]);
  if (on.verdict !== undefined) return { ...row, ...on };
  // The same with every rule of #2250 and #2258 off: a difference the rules do not make is not
  // theirs.
  const off = await sliced(p, dir, staged, "rules-off", PURITY_RULES.join(","), exposed, [
    ...deps.keys(),
  ]);
  const same = (a, b) => isDeepStrictEqual(a, b);
  row.roots = on.names.length;
  row.exports = on.mismatches.length === 0 ? "load, same" : on.mismatches;
  if (on.call !== undefined) row.call = on.call;
  const passes = (x) => x.mismatches?.length === 0 && (x.call === undefined || x.call.same);
  if (passes(on)) row.verdict = "pass";
  else if (
    off.verdict === undefined &&
    same(on.mismatches, off.mismatches) &&
    same(on.call, off.call)
  )
    row.verdict = "differs from the package with the rules off too: not the rules";
  else {
    row.verdict = "FAIL";
    row.withoutRules = off.verdict ?? { exports: off.mismatches, call: off.call };
  }
  return row;
}

/** Shave the installed package with the rules `off` names off, emit its exposed roots, compare. */
async function sliced(p, dir, pkgDir, tag, off, exposed, deps) {
  const env = { YAKCC_PURITY_OFF: off };
  const registry = join(dir, `registry-${tag}.sqlite`);
  const shaveAt = (at) => {
    const shave = yakcc(["shave", at, "--offline", "--registry", registry], dir, env);
    return shave.status === 0
      ? undefined
      : {
          verdict: "shave refused",
          reason: `${relative(dir, at)}: ${shave.out.trim().split("\n").slice(-2).join(" | ")}`,
        };
  };
  const refused = shaveAt(pkgDir);
  if (refused !== undefined) return refused;
  // Written to a file: a large listing through a pipe can be cut short when the CLI exits.
  const listing = join(dir, `roots-${tag}.json`);
  const fd = openSync(listing, "w");
  spawnSync(process.execPath, [CLI, "roots", "--all", "--json", "--registry", registry], {
    cwd: dir,
    stdio: ["ignore", fd, "ignore"],
    env: { ...process.env, YAKCC_AIRGAP: "1", YAKCC_SPLIT_MODULES: "1", ...env },
  });
  closeSync(fd);
  let all;
  try {
    all = JSON.parse(readFileSync(listing, "utf8"));
  } catch {
    return { verdict: "no roots", reason: readFileSync(listing, "utf8").slice(0, 200) };
  }
  const rows = (Array.isArray(all) ? all : (all.roots ?? [])).filter(
    (x) =>
      x.pkg?.startsWith(`${p.name}@`) &&
      x.id.replace(/#.*$/, "") === p.entry &&
      exposed(x.name) !== undefined,
  );
  if (rows.length === 0) return { verdict: "no root the package exposes in its entry" };
  const names = [...new Set(rows.map((x) => x.name))].sort();
  const out = join(dir, `emit-${tag}`);
  mkdirSync(out, { recursive: true });
  // A dependency is shaved (whole, into the same registry) when the emit names a `require` of it
  // as a hole: only what the closure reaches.
  const shaved = new Set();
  let e;
  for (;;) {
    e = yakcc(
      [
        "emit",
        ...rows.map((x) => `${x.pkg}/${x.id}`),
        "--target",
        "ts",
        "-o",
        out,
        "--registry",
        registry,
      ],
      dir,
      env,
    );
    const holes = [...e.out.matchAll(/hole: require\("([^"]+)"\)/g)]
      .map((m) => m[1])
      .map((spec) => deps.find((d) => spec === d || spec.startsWith(`${d}/`)))
      .filter((d) => d !== undefined && !shaved.has(d));
    if (e.status === 0 || holes.length === 0) break;
    for (const d of new Set(holes)) {
      shaved.add(d);
      const r = shaveAt(join(pkgDir, "node_modules", d));
      if (r !== undefined) return r;
    }
  }
  const closure = join(out, "closure.ts");
  if (e.status !== 0 || !existsSync(closure))
    return { verdict: "emit refused", reason: e.out.trim().split("\n").slice(-2).join(" | ") };
  const js = TS.transpileModule(readFileSync(closure, "utf8"), {
    compilerOptions: { module: TS.ModuleKind.ESNext, target: TS.ScriptTarget.ES2022 },
  }).outputText;
  const runPath = join(out, "closure.run.mjs");
  writeFileSync(runPath, js);
  let emitted;
  try {
    emitted = await import(pathToFileURL(runPath).href);
  } catch (err) {
    return { verdict: "emit does not load", reason: String(err?.message ?? err).slice(0, 300) };
  }
  const mismatches = [];
  for (const name of names) {
    const a = emitted[name];
    const b = exposed(name);
    if (typeof a !== typeof b) mismatches.push(`${name}: ${typeof a} against ${typeof b}`);
    else if (typeof a !== "function" && !isDeepStrictEqual(shape(a), shape(b)))
      mismatches.push(`${name}: a different value`);
  }
  // The call: the first function by name, or, where an export is an object, the first function in
  // it by sorted key path, called with no arguments on both.
  let call;
  for (const name of names) {
    const path = firstFunction(emitted[name]);
    if (path === undefined) continue;
    const at = (v) => path.reduce((o, k) => o?.[k], v);
    const a = await outcome(() => at(emitted[name])());
    const b = await outcome(() => at(exposed(name))());
    call = {
      name: [name, ...path].join("."),
      same: isDeepStrictEqual(a, b),
      emitted: a,
      package: b,
    };
    break;
  }
  return { names, mismatches, call, dependenciesShaved: [...shaved].sort() };
}

// Only where a rule fires can one fire wrongly. A package in which no unit discharges a statement
// (census.json) has the same records with the rules on and off, so the same emit: not run here.
const census = JSON.parse(readFileSync(join(HERE, "census.json"), "utf8"));
const fires = new Set(
  census.packages.filter((x) => Object.values(x.perRule).some((n) => n > 0)).map((x) => x.package),
);
const results = [];
for (const p of list.packages) {
  if (values.only && !values.only.split(",").includes(p.name)) continue;
  if (!fires.has(`${p.name}@${p.version}`)) {
    results.push({
      package: `${p.name}@${p.version}`,
      verdict: "no rule fires: the same records, and emit, with the rules on and off",
    });
    continue;
  }
  const r = await checkOne(p).catch((err) => ({
    package: `${p.name}@${p.version}`,
    verdict: "error",
    reason: String(err?.stack ?? err)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  }));
  results.push(r);
  console.log(JSON.stringify(r).slice(0, 600));
}
writeFileSync(
  resolve(values.out ?? join(HERE, "check.json")),
  `${JSON.stringify(results, null, 2)}\n`,
);
