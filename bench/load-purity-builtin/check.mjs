// SPDX-License-Identifier: Apache-2.0
//
// bench/load-purity-builtin/check.mjs
//
// Each package's own check on the sliced emit, for the two units under test (the steward, #1667
// 04:40 UTC 12-23): bench/load-purity-census/check.mjs with both units on in place of every rule on,
// and both off (the shave as it is) in place of every rule off. A failing check removes the unit
// whatever its count. Packages have no use-shaped call here (uses.mjs is the census's), so each gets
// the first exported function by name, called with no arguments.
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
//   - one call: the package's call shaped like its use (uses.mjs: a Babel plugin run through
//     babel-core's transform, a loader on a loader context, …) on the emitted entry and on the
//     package's returns (or resolves to) the same, structurally, or throws (or rejects with) the
//     same constructor and message. A package with no use gets the first exported function by name
//     (or the first function inside an exported object, by sorted key path), called with no
//     arguments. Under --path the same value is "runs the same", the same thrown error only "same
//     only on a thrown error" (the steward, 12:57 UTC 2026-12-21).
// A package whose shave or emit refuses is reported as that, with the reason. A package in which no
// rule fires (census.json) is not run: its records, and so its emit, are the same either way.
//
// With --path (the steward, #2128, 03:55 UTC 2026-12-21): every package, whether a rule fires in it
// or not, through the emit path as it stands: shaved, a root its entry exposes, emitted, loaded, one
// call the same; the first step that fails is its verdict. No comparison with the rules off.
//
// Usage: node bench/load-purity-builtin/check.mjs --work <draw.mjs's work dir> [--only a,b]
//        [--out check.json] [--path] (after `pnpm --filter "@yakcc/cli..." build`; needs the npm registry)

import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const CLI = join(REPO, "packages", "cli", "dist", "bin.js");
const TS = createRequire(import.meta.url)(join(REPO, "node_modules", "typescript"));
const { dependenciesOf: b10DependenciesOf, requireClosure } = await import(
  pathToFileURL(join(REPO, "bench", "B10-import-replacement", "harness", "shave-emit.mjs")).href
);
const { PURITY_TRIAL } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-graphs.js")).href
);
const CENSUS = join(HERE, "..", "load-purity-census");
const { USES } = await import(pathToFileURL(join(CENSUS, "uses.mjs")).href);
const { outcome, shape } = await import(pathToFileURL(join(CENSUS, "outcome.mjs")).href);
/** How long a use-shaped call may take, on either side, before it is a timeout. */
const USE_SECONDS = 120;
const { noRootReason } = await import(
  pathToFileURL(join(REPO, "packages", "shave", "dist", "names", "root-names.js")).href
);
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    only: { type: "string" },
    out: { type: "string" },
    path: { type: "boolean", default: false },
  },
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
  if (r.error?.code === "ETIMEDOUT") {
    // The CLI runs its work in a child of its own, which outlives the timeout's signal: stop it by
    // the registry it writes. The pattern starts with `--`, so it follows `--`: without it pkill reads
    // the pattern as an option, refuses it, and the shave runs on past its timeout.
    const registry = args[args.indexOf("--registry") + 1];
    if (args.includes("--registry")) spawnSync("pkill", ["-f", "--", `--registry ${registry}`]);
    return { status: r.status, out: "timed out (20 min)" };
  }
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

/**
 * B10's `dependenciesOf`, where a dependency whose `exports` has no `.` entry (babel-jest's
 * `@jest/transform` family) makes Node's resolution throw: such a dependency is found by its
 * `package.json` along the lookup paths instead. A harness fix, so the package can be measured.
 */
function dependenciesOf(pkgDir) {
  try {
    return b10DependenciesOf(pkgDir);
  } catch {
    const found = new Map();
    const todo = [pkgDir];
    while (todo.length > 0) {
      const at = todo.pop();
      const manifest = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
      const req = createRequire(join(at, "package.json"));
      for (const dep of Object.keys(manifest.dependencies ?? {})) {
        if (found.has(dep)) continue;
        const dir = (req.resolve.paths(dep) ?? [])
          .map((p) => join(p, dep))
          .find((d) => existsSync(join(d, "package.json")));
        if (dir === undefined) continue;
        found.set(dep, realpathSync(dir));
        todo.push(realpathSync(dir));
      }
    }
    return found;
  }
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
        // What its use-shaped call needs beside it (uses.mjs), pinned.
        ...(USES[p.name]?.needs ?? []),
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
  // function by its name), the binding the entry gives as Babel's default export (`exports.default
  // = name`, with or without `module.exports = exports.default`; the catalog names an anonymous one
  // `default`), or the binding `module.exports = name` makes the package.
  const entrySource = readFileSync(join(pkgDir, p.entry), "utf8");
  // An entry that exports nothing is used for what it does as it loads (a polyfill): there is no
  // export to emit and call, so it is out of the emit path's scope, not a failure (the steward,
  // 06:15 UTC 2026-12-21).
  if (noRootReason(entrySource).startsWith("it exports nothing"))
    return { ...row, verdict: "out of scope: the entry exports nothing; its use is its load" };
  const defaultName = /\bexports(?:\.default|\[["']default["']\])\s*=\s*([\w$]+)\s*;/.exec(
    entrySource,
  )?.[1];
  // `module.exports = name`: the binding the package is.
  const moduleName = /\bmodule\.exports\s*=\s*([\w$]+)\s*;/.exec(entrySource)?.[1];
  // A default export with no name of its own is named after its file (an `index` file after its
  // directory), as the shave names it (NAMES_VERSION 6).
  const base =
    p.entry
      .split("/")
      .pop()
      ?.replace(/\.[^.]+$/, "") ?? "";
  const stemName = base !== "index" ? base : (p.entry.split("/").slice(-2, -1)[0] ?? base);
  const exposed = (name) =>
    pkg !== null && (typeof pkg === "object" || typeof pkg === "function") && name in pkg
      ? pkg[name]
      : typeof pkg === "function" && pkg.name === name
        ? pkg
        : name === defaultName || name === "default" || name === stemName
          ? pkg?.__esModule && "default" in pkg
            ? pkg.default
            : pkg
          : name === moduleName && moduleName !== "exports"
            ? pkg
            : undefined;
  // The call shaped like the package's use (uses.mjs, the steward 12:57 UTC 2026-12-21): on the
  // package's entry (its default export where it has one) and on the emitted root the package
  // exposes as that entry, or, for an entry that is an object, the emitted roots it holds by key.
  const main = pkg?.__esModule && "default" in pkg ? pkg.default : pkg;
  // Each side's call runs in a worker of its own, which loads that side fresh (a use that changes
  // global state, babel-register's hook, does not reach the other), and is ended at USE_SECONDS:
  // a call that never returns is a timeout, not a hung census.
  const runUse = (data) =>
    new Promise((resolveUse) => {
      const worker = new Worker(join(CENSUS, "use-worker.mjs"), { workerData: data });
      let done = false;
      const settle = (o) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        worker.terminate();
        resolveUse(o);
      };
      const timer = setTimeout(
        () => settle({ throws: `timeout: the call did not return in ${USE_SECONDS} s` }),
        USE_SECONDS * 1000,
      );
      worker.once("message", settle);
      worker.once("error", (err) =>
        settle({ throws: `${err?.constructor?.name}: ${err?.message}` }),
      );
      worker.once("exit", (code) =>
        settle({ throws: `exit: the call ended its thread (${code})` }),
      );
    });
  const useCall =
    USES[p.name] === undefined
      ? undefined
      : async (runPath, names) => {
          const direct = names.find((n) => exposed(n) === main) ?? null;
          const keys =
            direct === null && main !== null && typeof main === "object"
              ? names.filter((n) => main[n] === exposed(n))
              : null;
          const a = await runUse({ pkg: p.name, dir, side: "emitted", runPath, direct, keys });
          const b = await runUse({ pkg: p.name, dir, side: "package" });
          return {
            name: `its use${direct !== null ? ` (root ${direct})` : ""}`,
            same: isDeepStrictEqual(a, b),
            emitted: a,
            package: b,
          };
        };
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
  const on = await sliced(
    p,
    dir,
    staged,
    "rules-on",
    PURITY_TRIAL.join(","),
    exposed,
    [...deps.keys()],
    useCall,
  );
  if (on.verdict !== undefined) return { ...row, ...on };
  if (values.path) {
    // The emit path alone (--path): the rules as they stand, no comparison with them off.
    row.roots = on.names.length;
    row.dependenciesShaved = on.dependenciesShaved;
    row.exports = on.mismatches.length === 0 ? "load, same" : on.mismatches;
    if (on.call !== undefined) row.call = on.call;
    // Three columns (the steward, 12:57 UTC 2026-12-21): only "runs the same" counts; the same
    // thrown error on both sides has not shown the same work.
    const same = on.mismatches.length === 0 && on.call !== undefined && on.call.same;
    row.verdict = !same
      ? "differs from the package"
      : "throws" in on.call.package
        ? "same only on a thrown error"
        : "runs the same";
    return row;
  }
  // The same with every rule of #2250 and #2258 off: a difference the rules do not make is not
  // theirs.
  const off = await sliced(
    p,
    dir,
    staged,
    "rules-off",
    "",
    exposed,
    [...deps.keys()],
    useCall,
  );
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

/** Shave the installed package with the units `trial` names on, emit its exposed roots, compare. */
async function sliced(p, dir, pkgDir, tag, trial, exposed, deps, useCall) {
  const env = { YAKCC_PURITY_TRIAL: trial, YAKCC_PURITY_OFF: "" };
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
  // The call: the package's use-shaped call (uses.mjs); for a package with none, the first function
  // by name, or, where an export is an object, the first function in it by sorted key path, called
  // with no arguments on both.
  let call = useCall !== undefined ? await useCall(runPath, names) : undefined;
  for (const name of call === undefined ? names : []) {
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
  if (!values.path && !fires.has(`${p.name}@${p.version}`)) {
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
