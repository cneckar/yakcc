// SPDX-License-Identifier: MIT
//
// bench/B10-import-replacement/harness/shave-emit.mjs
//
// @decision DEC-BENCH-B10-SHAVE-EMIT-001
// @title Arm A from the real pipeline: the package shaved, the export's closure emitted (#1659)
// @status accepted
// @rationale
//   Arm A was hand-written (DEC-BENCH-B10-SLICE2/3-ARMA-FALLBACK-001). Here it is what a user
//   gets: `yakcc shave` over the package as npm installs it (the bench's own node_modules, the
//   versions arm B imports), the root `yakcc roots` names for the export the task needs, and
//   `yakcc emit <root> --target ts`. Nothing in arm A is written by hand. The emitted closure
//   ships with the one module it imports, `@yakcc/duc/runtime`, so the walker counts it.
//
//   WHAT IS SHAVED. A package with up to a few hundred modules is shaved whole. date-fns (2,655
//   files), lodash (1,048) and zod (176, 5 MB) are shaved over the modules their entry modules
//   require, transitively, within the package (`requireClosure`): a selection made from the
//   package's own requires, not by hand, and a superset of what the emit can reach from that
//   entry. Shaving the whole of them takes hours. Rooted at the task's own call, such a package is
//   shaved over what the task's import reaches: the module `require(pkg)` loads, and what it
//   requires (date-fns's `index.cjs`, lodash's `lodash.js`).
//
//   THE ROOT IS THE TASK'S OWN CALL (DEC-BENCH-B10-V2-001, the owner, 2026-12-16). Arm B is the
//   task file importing the package (`fixtures/<task>/arm-b-response.json`). Arm A is the same
//   file shaved beside the package and its function emitted with what it calls, so what the task
//   never calls is not part of the program. `--root export` measures the package's export
//   instead, as runs before 2026-12-16 did.
//
//   WHAT THE TASK NEEDS (DEC-BENCH-B10-V2-001, amended 2026-12-17). Rooted at the task, each task
//   also emits the package's export it calls, as `--root export` would (the package shaved over its
//   entries, or whole), into `<task>/need/`: the bars' need, which run.mjs counts with the same
//   counter as arm A.
//
//   CHECKED, NOT ASSUMED. Each emitted closure is run against the package's own export on the
//   same inputs (`check`) before it is measured: a closure that does not do what the import does
//   is recorded as failing, not measured as a win.
//
// Usage:
//   node harness/shave-emit.mjs [--tasks a,b] [--out dir] [--reuse] [--root task|export] [--slice-members]
//
// `--slice-members` emits with the member slice (`yakcc emit --slice-members`,
// DEC-EMIT-MEMBER-SLICE-001, opt-in), for a before-and-after measurement.
// Writes <out>/<task>/closure.ts (+ node_modules/@yakcc/duc), rooted at the task also
// <out>/<task>/need/closure.ts (the export the task calls), and <out>/manifest.json, which
// `run.mjs --arm-a <out>` measures as arm A and its need.

import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH = resolve(__dirname, "..");
const REPO = resolve(BENCH, "../..");
const NODE_MODULES = join(BENCH, "node_modules");
const CLI = join(REPO, "packages/cli/dist/bin.js");
const require = createRequire(import.meta.url);

/**
 * The tasks: the package, what of it is shaved (whole, or the closure of entry modules), the root
 * (its name in `yakcc roots`: the export `--root export` measures), the exports the task calls when
 * they are not that one alone (`calls`), and the check against the package.
 */
export const SHAVE_EMIT_TASKS = {
  "validate-rfc5321-email": { pkg: "validator", root: "isEmail" },
  "verify-jwt-hs256": { pkg: "jsonwebtoken", root: "verify" },
  "decode-jwt-header-claims": { pkg: "jsonwebtoken", root: "decode" },
  "rate-limit-sliding-window": { pkg: "p-throttle", root: "pThrottle" },
  "parse-rfc3339-datetime": {
    pkg: "date-fns",
    entries: ["parseISO.cjs", "formatISO.cjs", "addDays.cjs"],
    root: "parseISO",
  },
  "format-iso-date": {
    pkg: "date-fns",
    entries: ["parseISO.cjs", "formatISO.cjs", "addDays.cjs"],
    root: "formatISO",
  },
  "add-business-days": {
    pkg: "date-fns",
    entries: ["parseISO.cjs", "formatISO.cjs", "addDays.cjs"],
    root: "addDays",
  },
  "cycle-safe-deep-clone": {
    pkg: "lodash",
    entries: ["cloneDeep.js", "debounce.js"],
    root: "cloneDeep",
  },
  "debounce-with-flush-cancel": {
    pkg: "lodash",
    entries: ["cloneDeep.js", "debounce.js"],
    root: "debounce",
  },
  "semver-range-satisfies": { pkg: "semver", root: "satisfies" },
  "coerce-semver": { pkg: "semver", root: "coerce" },
  // `calls`: every export of the package the task calls, where that is not `root` alone; the need
  // is rooted at all of them, as one closure (the steward, 2026-12-20, #2238).
  "bcrypt-verify-constant-time": { pkg: "bcryptjs", root: "compareSync", calls: ["compare"] },
  "uuid-v4-generate-validate": { pkg: "uuid", root: "v4", calls: ["v4", "validate"] },
  "nanoid-generate": { pkg: "nanoid", root: "nanoid" },
  "validate-string-min-max": { pkg: "zod", entries: ["index.cjs"], root: "z" },
};

/** A task's own file, as arm B has it: the code of its fixture, and the function it exports. */
export function taskFile(taskId) {
  const r = JSON.parse(
    readFileSync(join(BENCH, "fixtures", taskId, "arm-b-response.json"), "utf8"),
  );
  const text = r.content.map((c) => c.text ?? "").join("");
  const m = /```(?:(?:typescript|ts)[^\n]*)?\n([\s\S]*?)```/.exec(text);
  if (m === null) throw new Error(`${taskId}: no code in its arm B fixture`);
  const fn = /export\s*\{\s*([\w$]+)/.exec(m[1]);
  if (fn === null) throw new Error(`${taskId}: its arm B file exports no function by name`);
  return { code: m[1], fn: fn[1] };
}

/**
 * The task's file shaved into its package's registry (#2128): a package of its own, whose
 * `node_modules` holds the package as shaved, so its import links to the package's records.
 */
function shaveTask(taskId, pkg, registry, pkgSource) {
  const dir = join(dirname(registry), "tasks", taskId);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  const { code, fn } = taskFile(taskId);
  writeFileSync(join(dir, "index.ts"), code);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: `b10-${taskId}`, version: "0.0.0", type: "module" }, null, 2),
  );
  symlinkSync(pkgSource, join(dir, "node_modules", pkg), "dir");
  const r = yakcc(["shave", dir, "--offline", "--registry", registry], dir);
  return { fn, log: `${r.out}\nexit ${r.status}\n`, status: r.status };
}

/** The files a package's entry modules require, transitively, within the package. */
export function requireClosure(pkgDir, entries) {
  const seen = new Set();
  const resolveFile = (from, spec) => {
    const base = resolve(dirname(from), spec);
    for (const c of [
      base,
      `${base}.js`,
      `${base}.cjs`,
      `${base}.json`,
      join(base, "index.js"),
      join(base, "index.cjs"),
    ])
      if (existsSync(c) && statSync(c).isFile()) return c;
    return null;
  };
  const todo = entries.map((e) => resolve(pkgDir, e));
  while (todo.length > 0) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (f.endsWith(".json")) continue;
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(
      // `from` and a bare `import` with or without a space (a minified module writes `from"./a.mjs"`).
      /\brequire\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)|\b(?:from|import)\s*["'](\.{1,2}\/[^"']*)["']|\bimport\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)/g,
    )) {
      const r = resolveFile(f, m[1] ?? m[2] ?? m[3]);
      if (r?.startsWith(resolve(pkgDir))) todo.push(r);
    }
  }
  return [...seen];
}

function yakcc(args, cwd) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    // A benchmark publishes nothing: no commons push of what it shaves.
    env: { ...process.env, YAKCC_AIRGAP: "1" },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/**
 * A package's runtime dependencies, transitively, each by name and installed directory (#1832):
 * what its `require`s of other packages reach, as npm installed them for the bench.
 */
export function dependenciesOf(pkgDir) {
  const found = new Map();
  const todo = [pkgDir];
  while (todo.length > 0) {
    const dir = todo.pop();
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const req = createRequire(join(dir, "package.json"));
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      if (found.has(dep)) continue;
      // The dependency's directory: its package.json, or (one whose `exports` hides it) the
      // directory above its entry that holds a package.json named for it.
      let at;
      try {
        at = dirname(req.resolve(`${dep}/package.json`));
      } catch {
        let d = dirname(req.resolve(dep));
        while (d !== dirname(d)) {
          const pj = join(d, "package.json");
          if (existsSync(pj) && JSON.parse(readFileSync(pj, "utf8")).name === dep) break;
          d = dirname(d);
        }
        at = d;
      }
      found.set(dep, realpathSync(at));
      todo.push(realpathSync(at));
    }
  }
  return found;
}

/**
 * The package shaved into a registry of its own (whole, or over its entries' closure), with its
 * dependencies (#1832): each staged under `node_modules` beside it, where Node resolves its
 * `require`s of them, and shaved whole into the same registry, so those requires link.
 */
function shavePackage(pkg, entries, outDir, reuse, name = pkg) {
  const dir = join(outDir, "registries", name);
  const registry = join(dir, "registry.sqlite");
  const pkgDir = realpathSync(join(NODE_MODULES, pkg));
  const staged = join(dir, "package", pkg);
  if (reuse && existsSync(registry))
    return {
      registry,
      log: readFileSync(join(dir, "shave.txt"), "utf8"),
      source: existsSync(staged) ? staged : pkgDir,
    };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const deps = dependenciesOf(pkgDir);
  let source = pkgDir;
  if (entries !== undefined || deps.size > 0) {
    source = staged;
    if (entries === undefined) cpSync(pkgDir, source, { recursive: true, dereference: true });
    else {
      cpSync(join(pkgDir, "package.json"), join(source, "package.json"));
      for (const f of requireClosure(pkgDir, entries)) {
        const to = join(source, relative(pkgDir, f));
        mkdirSync(dirname(to), { recursive: true });
        cpSync(f, to);
      }
    }
  }
  const sources = [source];
  for (const [name, at] of deps) {
    const to = join(dir, "package", "node_modules", name);
    cpSync(at, to, {
      recursive: true,
      dereference: true,
      filter: (f) => !relative(at, f).split(/[\\/]/).includes("node_modules"),
    });
    sources.push(to);
  }
  const t0 = Date.now();
  let log = "";
  for (const s of sources) {
    const r = yakcc(["shave", s, "--offline", "--registry", registry], dir);
    log += `${r.out}\nexit ${r.status}\n`;
    if (r.status !== 0) break;
  }
  log += `${Math.round((Date.now() - t0) / 1000)} s\n`;
  writeFileSync(join(dir, "shave.txt"), log);
  return { registry, log, source };
}

/** The root `yakcc roots` names `name` in the package (an exported one first). */
function findRoot(registry, pkg, name, entries, owner) {
  const r = yakcc(["roots", "--all", "--full", "--registry", registry], dirname(registry));
  const rows = [];
  for (const line of r.out.split("\n")) {
    // A function root (`name(…)`), or an exported value (`name (a value)`, #1832: zod's `z`).
    const m = /^([0-9a-f]{12})\s+(\S+) › (?:.*[/›] )?([\w$]+)(?:\(| \(a value\))/.exec(line);
    if (m && m[3] === name && (owner === undefined || m[2].startsWith(`${owner}@`)))
      rows.push({ root: m[1], line: line.trim(), entry: line.includes("[entry]") });
  }
  rows.sort((a, b) => Number(b.entry) - Number(a.entry));
  const found = rows[0];
  if (found !== undefined)
    found.emitAs =
      owner === undefined ? catalogIdOf(registry, pkg, found.root, entries) : found.root;
  return { found, candidates: rows.length, listing: r.out };
}

/**
 * The root as the module Node loads names it (#2124). One definition can be the same atom in several
 * of a package's files (uuid's `v4` in `dist/cjs` and `dist/cjs-browser`), and then its hash does
 * not say which module's names it reads, and emit refuses it. Its catalog id
 * `<pkg>/<file>#<name>` names the module: the one of its files that `require(pkg)` reaches. The
 * hash when there is one such file or none.
 */
function catalogIdOf(registry, pkg, root, entries) {
  const r = yakcc(["roots", "--all", "--json", "--registry", registry], dirname(registry));
  let all;
  try {
    all = JSON.parse(r.out);
  } catch {
    return root;
  }
  const rows = (Array.isArray(all) ? all : (all.roots ?? [])).filter((x) =>
    x.graphRoot?.startsWith(root),
  );
  if (new Set(rows.map((x) => x.id.replace(/#.*$/, ""))).size < 2) return root;
  const pkgDir = realpathSync(join(NODE_MODULES, pkg));
  const main = createRequire(join(NODE_MODULES, "x.js")).resolve(pkg);
  const reached = new Set(
    requireClosure(pkgDir, entries ?? [relative(pkgDir, realpathSync(main))]).map((f) =>
      relative(pkgDir, f),
    ),
  );
  const loaded = rows.filter((x) => reached.has(x.id.replace(/#.*$/, "")));
  return loaded.length === 1 ? `${loaded[0].pkg}/${loaded[0].id}` : root;
}

const TS = require(join(REPO, "node_modules/typescript"));

/** The emitted closure, compiled to JavaScript to run (the measured file stays the .ts). */
function runnable(closureTs) {
  const js = TS.transpileModule(readFileSync(closureTs, "utf8"), {
    compilerOptions: { module: TS.ModuleKind.ESNext, target: TS.ScriptTarget.ES2022 },
  }).outputText;
  const to = closureTs.replace(/\.ts$/, ".run.mjs");
  writeFileSync(to, js);
  return to;
}

/** The runtime module the emitted code imports, beside it as npm would install it. */
function installRuntime(taskDir) {
  const duc = join(REPO, "packages/duc");
  const to = join(taskDir, "node_modules/@yakcc/duc");
  mkdirSync(join(to, "dist"), { recursive: true });
  writeFileSync(
    join(to, "package.json"),
    JSON.stringify(
      { name: "@yakcc/duc", type: "module", exports: { "./runtime": "./dist/runtime.js" } },
      null,
      2,
    ),
  );
  cpSync(join(duc, "dist/runtime.js"), join(to, "dist/runtime.js"));
}

/** Each task's check: the emitted root against the package's own export, on the same inputs. */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const outcome = (f) => {
  try {
    const v = f();
    return { v: v instanceof Date ? `Date(${v.getTime()})` : v };
  } catch (e) {
    return { threw: e?.name ?? String(e) };
  }
};
async function check(taskId, emitted, pkgOf) {
  const cases = [];
  const compare = (label, a, b) =>
    cases.push({ label, ok: same(outcome(a), outcome(b)), emitted: outcome(a), pkg: outcome(b) });
  switch (taskId) {
    case "validate-rfc5321-email": {
      const lib = pkgOf("validator");
      for (const s of [
        "a@b.co",
        "foo.bar@example.com",
        "no-at-sign",
        "x@y",
        '"q"@example.com',
        "a@[127.0.0.1]",
        `${"a".repeat(65)}@x.com`,
      ])
        compare(
          s,
          () => emitted.isEmail(s),
          () => lib.isEmail(s),
        );
      break;
    }
    case "verify-jwt-hs256":
    case "decode-jwt-header-claims": {
      const jwt = pkgOf("jsonwebtoken");
      const token = jwt.sign({ sub: "u1", n: 2 }, "s3cret", {
        algorithm: "HS256",
        noTimestamp: true,
      });
      if (taskId === "verify-jwt-hs256") {
        compare(
          "good",
          () => emitted.verify(token, "s3cret"),
          () => jwt.verify(token, "s3cret"),
        );
        compare(
          "bad secret",
          () => emitted.verify(token, "nope"),
          () => jwt.verify(token, "nope"),
        );
        compare(
          "garbage",
          () => emitted.verify("a.b.c", "s3cret"),
          () => jwt.verify("a.b.c", "s3cret"),
        );
      } else {
        compare(
          "complete",
          () => emitted.decode(token, { complete: true }),
          () => jwt.decode(token, { complete: true }),
        );
        compare(
          "payload",
          () => emitted.decode(token),
          () => jwt.decode(token),
        );
        compare(
          "garbage",
          () => emitted.decode("nope"),
          () => jwt.decode("nope"),
        );
      }
      break;
    }
    case "rate-limit-sliding-window": {
      const pThrottle = (
        await import(pathToFileURL(join(NODE_MODULES, "p-throttle/index.js")).href)
      ).default;
      const run = async (make) => {
        const t = make({ limit: 2, interval: 50 })((x) => x * 2);
        const t0 = Date.now();
        const r = await Promise.all([1, 2, 3, 4].map(t));
        // Waited for the window: a timer of 50 ms can fire when Date.now() has moved 49 (its
        // milliseconds are rounded); unthrottled, the four calls take about 1.
        return { r, slow: Date.now() - t0 >= 40 };
      };
      const [a, b] = [await run(emitted.pThrottle), await run(pThrottle)];
      cases.push({ label: "4 calls, 2 per 50 ms", ok: same(a, b), emitted: a, pkg: b });
      break;
    }
    case "parse-rfc3339-datetime":
    case "format-iso-date":
    case "add-business-days": {
      const df = pkgOf("date-fns");
      const d = new Date(Date.UTC(2024, 1, 28, 12, 30));
      if (taskId === "parse-rfc3339-datetime")
        for (const s of [
          "2024-02-28T12:30:00Z",
          "2024-02-28",
          "2024-02-28T12:30:00+05:30",
          "nope",
          "2024-13-01",
        ])
          compare(
            s,
            () => String(emitted.parseISO(s)),
            () => String(df.parseISO(s)),
          );
      else if (taskId === "format-iso-date")
        compare(
          "date",
          () => emitted.formatISO(d, { representation: "date" }),
          () => df.formatISO(d, { representation: "date" }),
        );
      else
        for (const n of [0, 1, 2, -3, 365])
          compare(
            String(n),
            () => emitted.addDays(d, n),
            () => df.addDays(d, n),
          );
      break;
    }
    case "cycle-safe-deep-clone": {
      const _ = pkgOf("lodash");
      const o = { a: [1, { b: new Date(5) }], m: new Map([[1, { z: 1 }]]) };
      o.self = o;
      const c = emitted.cloneDeep(o);
      const ok =
        c !== o &&
        c.self === c &&
        c.a[1] !== o.a[1] &&
        c.a[1].b.getTime() === 5 &&
        c.m.get(1).z === 1 &&
        c.m !== o.m;
      const r = _.cloneDeep(o);
      const okPkg =
        r !== o &&
        r.self === r &&
        r.a[1] !== o.a[1] &&
        r.a[1].b.getTime() === 5 &&
        r.m.get(1).z === 1 &&
        r.m !== o.m;
      cases.push({ label: "cycles, Date, Map", ok: ok === okPkg && ok, emitted: ok, pkg: okPkg });
      break;
    }
    case "debounce-with-flush-cancel": {
      const _ = pkgOf("lodash");
      const run = async (debounce) => {
        const seen = [];
        const f = debounce((x) => seen.push(x), 20);
        f(1);
        f(2);
        f.flush();
        f(3);
        f.cancel();
        f(4);
        await new Promise((r) => setTimeout(r, 60));
        return seen;
      };
      const [a, b] = [await run(emitted.debounce), await run(_.debounce)];
      cases.push({ label: "flush, cancel, trailing", ok: same(a, b), emitted: a, pkg: b });
      break;
    }
    case "semver-range-satisfies":
    case "coerce-semver": {
      const semver = pkgOf("semver");
      if (taskId === "semver-range-satisfies")
        for (const [v, r] of [
          ["1.2.3", ">=1.0.0 <2.0.0"],
          ["2.0.0", ">=1.0.0 <2.0.0"],
          ["3.0.0", "<2.0.0 || >=3.0.0"],
          ["1.2.3-beta.1", "^1.2.3-alpha"],
          ["1.2.3", "~1.2"],
          ["1.0.0", "*"],
          ["v1.2.3", "1.x"],
          ["1.2.3", "^0.1"],
          ["x", "1"],
        ])
          compare(
            `${v} ${r}`,
            () => emitted.satisfies(v, r),
            () => semver.satisfies(v, r),
          );
      else
        for (const v of ["v2", "1.2.3.4", "x 3.4 y", "42.6.7.9.3-alpha", "nope", ""])
          compare(
            v,
            () => String(emitted.coerce(v)),
            () => String(semver.coerce(v)),
          );
      break;
    }
    case "bcrypt-verify-constant-time": {
      const bcrypt = pkgOf("bcryptjs");
      const hash = bcrypt.hashSync("pw", 4);
      // What the task calls (its need): `compare`, which settles a promise.
      if (typeof emitted.compare === "function")
        for (const [label, pw] of [
          ["compare right", "pw"],
          ["compare wrong", "px"],
        ]) {
          const [a, b] = [await emitted.compare(pw, hash), await bcrypt.compare(pw, hash)];
          cases.push({ label, ok: same(a, b), emitted: a, pkg: b });
        }
      if (typeof emitted.compareSync !== "function") break;
      compare(
        "right",
        () => emitted.compareSync("pw", hash),
        () => bcrypt.compareSync("pw", hash),
      );
      compare(
        "wrong",
        () => emitted.compareSync("px", hash),
        () => bcrypt.compareSync("px", hash),
      );
      break;
    }
    case "uuid-v4-generate-validate": {
      const u = emitted.v4();
      const ok =
        typeof u === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(u);
      cases.push({ label: "a v4 uuid", ok, emitted: u, pkg: "(the form RFC 9562 gives a v4)" });
      // The task's other call (its need): `validate`.
      if (typeof emitted.validate === "function") {
        const uuid = pkgOf("uuid");
        for (const s of [u, "6ba7b810-9dad-41d1-80b4-00c04fd430c8", "nope", ""])
          compare(
            `validate ${s}`,
            () => emitted.validate(s),
            () => uuid.validate(s),
          );
      }
      break;
    }
    case "nanoid-generate": {
      const id = emitted.nanoid();
      const ok = typeof id === "string" && /^[A-Za-z0-9_-]{21}$/.test(id);
      cases.push({
        label: "21 url-safe characters",
        ok,
        emitted: id,
        pkg: "(nanoid's default form)",
      });
      break;
    }
    case "validate-string-min-max": {
      const { z } = pkgOf("zod");
      for (const s of ["", "ab", "abcde", "abcdef", 5])
        compare(
          String(s),
          () => emitted.z.string().min(2).max(5).safeParse(s).success,
          () => z.string().min(2).max(5).safeParse(s).success,
        );
      break;
    }
    default:
      cases.push({ label: "no check", ok: false });
  }
  return { ok: cases.length > 0 && cases.every((c) => c.ok), cases };
}

/**
 * Arm B's own function: the task file compiled to JavaScript under the bench, where its import
 * is the package npm installed.
 */
async function armBFunction(taskId) {
  const { code, fn } = taskFile(taskId);
  const js = TS.transpileModule(code, {
    compilerOptions: { module: TS.ModuleKind.ESNext, target: TS.ScriptTarget.ES2022 },
  }).outputText;
  const to = join(BENCH, "tmp", "arm-b-run", `${taskId}.mjs`);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, js);
  try {
    return (await import(`${pathToFileURL(to).href}?${Date.now()}`))[fn];
  } catch (e) {
    // Node's ES loader names a CommonJS module's exports only where it can find them in its text
    // (lodash's UMD file it cannot). The task then means what TypeScript compiles it to: CommonJS
    // with esModuleInterop, where `import { k } from "p"` reads `require("p").k`.
    if (!(e instanceof SyntaxError) || !/Named export .* not found/.test(e.message)) throw e;
    const cjs = TS.transpileModule(code, {
      compilerOptions: {
        module: TS.ModuleKind.CommonJS,
        target: TS.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText;
    const toCjs = to.replace(/\.mjs$/, ".cjs");
    writeFileSync(toCjs, cjs);
    return createRequire(toCjs)(toCjs)[fn];
  }
}

/**
 * A task rooted at its own call (#2128): the emitted function against arm B's, the same task file
 * over the package, on the same inputs. Where the result is random (uuid, nanoid) its form is
 * checked; where it is timed (p-throttle, debounce) what is called and when.
 */
async function checkTask(taskId, a, b, pkgOf) {
  const cases = [];
  const compare = async (label, f) => {
    const run = async (g) => {
      try {
        const v = await f(g);
        return { v: v instanceof Date ? `Date(${v.getTime()})` : v };
      } catch (e) {
        return { threw: e?.name ?? String(e) };
      }
    };
    const [x, y] = [await run(a), await run(b)];
    cases.push({ label, ok: same(x, y), emitted: x, pkg: y });
  };
  const jwt = () =>
    pkgOf("jsonwebtoken").sign({ sub: "u1", n: 2 }, "s3cret", { noTimestamp: true });
  const d = new Date(Date.UTC(2024, 1, 28, 12, 30));
  switch (taskId) {
    case "validate-rfc5321-email":
      for (const s of [
        "a@b.co",
        "foo.bar@example.com",
        "no-at-sign",
        "x@y",
        '"q"@example.com',
        "a@[127.0.0.1]",
        `${"a".repeat(65)}@x.com`,
      ])
        await compare(s, (f) => f(s));
      break;
    case "verify-jwt-hs256": {
      const t = jwt();
      await compare("good", (f) => f(t, "s3cret"));
      await compare("bad secret", (f) => f(t, "nope"));
      await compare("garbage", (f) => f("a.b.c", "s3cret"));
      break;
    }
    case "decode-jwt-header-claims": {
      const t = jwt();
      await compare("complete", (f) => f(t));
      await compare("garbage", (f) => f("nope"));
      break;
    }
    case "rate-limit-sliding-window":
      await compare("4 calls, 2 per 50 ms", async (f) => {
        const t = f((x) => x * 2, 2, 50);
        const t0 = Date.now();
        const r = await Promise.all([1, 2, 3, 4].map(t));
        // Waited for the window: a timer of 50 ms can fire when Date.now() has moved 49 (its
        // milliseconds are rounded); unthrottled, the four calls take about 1.
        return { r, slow: Date.now() - t0 >= 40 };
      });
      break;
    case "parse-rfc3339-datetime":
      for (const s of [
        "2024-02-28T12:30:00Z",
        "2024-02-28",
        "2024-02-28T12:30:00+05:30",
        "nope",
        "2024-13-01",
      ])
        await compare(s, (f) => String(f(s)));
      break;
    case "format-iso-date":
      await compare("date", (f) => f(d));
      break;
    case "add-business-days":
      for (const n of [0, 1, 2, -3, 365]) await compare(String(n), (f) => f(d, n));
      break;
    case "cycle-safe-deep-clone":
      await compare("cycles, Date, Map", (f) => {
        const o = { a: [1, { b: new Date(5) }], m: new Map([[1, { z: 1 }]]) };
        o.self = o;
        const c = f(o);
        return (
          c !== o &&
          c.self === c &&
          c.a[1] !== o.a[1] &&
          c.a[1].b.getTime() === 5 &&
          c.m.get(1).z === 1 &&
          c.m !== o.m
        );
      });
      break;
    case "debounce-with-flush-cancel":
      await compare("flush, cancel, trailing", async (f) => {
        const seen = [];
        const g = f((x) => seen.push(x), 20);
        g(1);
        g(2);
        g.flush();
        g(3);
        g.cancel();
        g(4);
        await new Promise((r) => setTimeout(r, 60));
        return seen;
      });
      break;
    case "semver-range-satisfies":
      for (const [v, r] of [
        ["1.2.3", ">=1.0.0 <2.0.0"],
        ["2.0.0", ">=1.0.0 <2.0.0"],
        ["3.0.0", "<2.0.0 || >=3.0.0"],
        ["1.2.3-beta.1", "^1.2.3-alpha"],
        ["1.2.3", "~1.2"],
        ["1.0.0", "*"],
        ["v1.2.3", "1.x"],
        ["1.2.3", "^0.1"],
        ["x", "1"],
      ])
        await compare(`${v} ${r}`, (f) => f(v, r));
      break;
    case "coerce-semver":
      for (const v of ["v2", "1.2.3.4", "x 3.4 y", "42.6.7.9.3-alpha", "nope", ""])
        await compare(v, (f) => f(v));
      break;
    case "bcrypt-verify-constant-time": {
      const hash = pkgOf("bcryptjs").hashSync("pw", 4);
      await compare("right", (f) => f("pw", hash));
      await compare("wrong", (f) => f("px", hash));
      break;
    }
    case "uuid-v4-generate-validate":
      await compare("a v4 uuid", (f) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(f()),
      );
      for (const s of ["6ba7b810-9dad-41d1-80b4-00c04fd430c8", "nope", ""])
        await compare(s, (f) => f(s));
      break;
    case "nanoid-generate":
      await compare("21 url-safe characters", (f) => /^[A-Za-z0-9_-]{21}$/.test(f()));
      await compare("10 of them", (f) => /^[A-Za-z0-9_-]{10}$/.test(f(10)));
      break;
    case "validate-string-min-max":
      for (const s of ["", "ab", "abcde", "abcdef", 5]) await compare(String(s), (f) => f(s, 2, 5));
      break;
    default:
      cases.push({ label: "no check", ok: false });
  }
  return { ok: cases.length > 0 && cases.every((c) => c.ok), cases };
}

/**
 * What the task needs (DEC-BENCH-B10-V2-001, amended 2026-12-17): arm A rooted at the package's
 * export the task calls, as `--root export` emits it: from the package shaved over its own entries
 * where the task names some, else whole. Written to `<task>/need/closure.ts` and checked against the
 * package's export as `--root export` checks it; run.mjs counts it as the bars' need.
 */
async function emitNeed(id, t, registry, taskDir, sliceMembers, pkgOf) {
  const names = t.calls ?? [t.root];
  const need = { root_names: names, shaved: t.entries ? { entries: t.entries } : "whole" };
  const found = [];
  for (const name of names) {
    const f = findRoot(registry, t.pkg, name, t.entries, undefined).found;
    if (f === undefined) return { ...need, error: `no root named ${name} in the registry` };
    found.push(f);
  }
  need.roots = found.map((f) => f.root);
  need.root_lines = found.map((f) => f.line);
  const dir = join(taskDir, "need");
  mkdirSync(dir, { recursive: true });
  const e = yakcc(
    [
      "emit",
      ...found.map((f) => f.emitAs),
      "--target",
      "ts",
      "-o",
      dir,
      "--registry",
      registry,
      ...(sliceMembers ? ["--slice-members"] : []),
    ],
    dir,
  );
  need.emit = e.out.trim().split("\n").slice(-3).join("\n");
  const closure = join(dir, "closure.ts");
  if (e.status !== 0 || !existsSync(closure))
    return { ...need, error: `emit failed (${e.status})` };
  installRuntime(dir);
  need.emitPath = relative(BENCH, closure);
  need.entryFunction = names[0];
  try {
    const mod = await import(`${pathToFileURL(runnable(closure)).href}?${Date.now()}`);
    need.check = await check(id, mod, pkgOf);
  } catch (err) {
    need.check = {
      ok: false,
      error: String(err?.stack ?? err)
        .split("\n")
        .slice(0, 4)
        .join(" | "),
    };
  }
  return need;
}

async function main() {
  const { values } = parseArgs({
    options: {
      tasks: { type: "string" },
      out: { type: "string" },
      reuse: { type: "boolean", default: false },
      "slice-members": { type: "boolean", default: false },
      root: { type: "string", default: "task" },
    },
  });
  const outDir = resolve(values.out ?? join(BENCH, "tmp/shave-emit"));
  const byTask = values.root === "task";
  if (!byTask && values.root !== "export") throw new Error("--root is task or export");
  const ids = values.tasks ? values.tasks.split(",") : Object.keys(SHAVE_EMIT_TASKS);
  mkdirSync(outDir, { recursive: true });
  const manifestPath = join(outDir, "manifest.json");
  const manifest = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, "utf8"))
    : { tasks: {} };
  const shaved = new Map();
  const pkgOf = (p) => require(join(NODE_MODULES, p));
  for (const id of ids) {
    const t = SHAVE_EMIT_TASKS[id];
    if (t === undefined) throw new Error(`unknown task ${id}`);
    const own = byTask ? taskFile(id) : undefined;
    const rootName = own?.fn ?? t.root;
    console.log(
      `\n[${id}] ${byTask ? `the task's ${rootName} over ${t.pkg}` : `${t.pkg} › ${t.root}`}`,
    );
    // Rooted at the task, a package shaved in part is shaved over what the task's import loads:
    // the build Node's ES `import` gives (the shave links an ES import to it, #2159).
    const entries =
      byTask && t.entries !== undefined
        ? [
            relative(
              realpathSync(join(NODE_MODULES, t.pkg)),
              realpathSync(fileURLToPath(import.meta.resolve(t.pkg))),
            ),
          ]
        : t.entries;
    const key = `${t.pkg}\0${(entries ?? []).join(",")}`;
    if (!shaved.has(key)) shaved.set(key, shavePackage(t.pkg, entries, outDir, values.reuse));
    const { registry, log, source } = shaved.get(key);
    const version = JSON.parse(
      readFileSync(join(NODE_MODULES, t.pkg, "package.json"), "utf8"),
    ).version;
    const shaveSummary = log
      .split("\n")
      .filter((l) => /roots:|stored:|refused:|^exit/.test(l.trim()))
      .map((l) => l.trim());
    const record = {
      pkg: `${t.pkg}@${version}`,
      shaved: entries ? { entries } : "whole",
      shave: shaveSummary,
      root_name: rootName,
      rooted_at: byTask ? "task" : "export",
    };
    if (byTask) {
      const s = shaveTask(id, t.pkg, registry, source);
      record.task_shave = s.log
        .split("\n")
        .filter((l) => /roots:|stored:|refused:|^exit/.test(l.trim()))
        .map((l) => l.trim());
      if (s.status !== 0) {
        record.error = "the task's file did not shave";
        console.log(`  ${record.error}`);
        manifest.tasks[id] = record;
        continue;
      }
    }
    const { found, candidates } = findRoot(
      registry,
      t.pkg,
      rootName,
      entries,
      byTask ? `b10-${id}` : undefined,
    );
    if (found === undefined) {
      record.error = `no root named ${rootName} in the registry`;
      console.log(`  ${record.error}`);
      manifest.tasks[id] = record;
      continue;
    }
    record.root = found.root;
    if (found.emitAs !== found.root) record.root_id = found.emitAs;
    record.root_line = found.line;
    record.root_candidates = candidates;
    const taskDir = join(outDir, id);
    rmSync(taskDir, { recursive: true, force: true });
    mkdirSync(taskDir, { recursive: true });
    const e = yakcc(
      [
        "emit",
        found.emitAs,
        "--target",
        "ts",
        "-o",
        taskDir,
        "--registry",
        registry,
        ...(values["slice-members"] ? ["--slice-members"] : []),
      ],
      taskDir,
    );
    record.emit = e.out.trim().split("\n").slice(-3).join("\n");
    const closure = join(taskDir, "closure.ts");
    if (e.status !== 0 || !existsSync(closure)) {
      record.error = `emit failed (${e.status})`;
      console.log(`  ${record.error}: ${record.emit}`);
      manifest.tasks[id] = record;
      continue;
    }
    installRuntime(taskDir);
    record.emitPath = relative(BENCH, closure);
    record.entryFunction = rootName;
    try {
      const mod = await import(`${pathToFileURL(runnable(closure)).href}?${Date.now()}`);
      record.check = byTask
        ? await checkTask(id, mod[rootName], await armBFunction(id), pkgOf)
        : await check(id, mod, pkgOf);
    } catch (err) {
      record.check = {
        ok: false,
        error: String(err?.stack ?? err)
          .split("\n")
          .slice(0, 4)
          .join(" | "),
      };
    }
    console.log(
      `  root ${found.root} (${candidates} named ${rootName}); ${record.emit.split("\n")[0]}; check ${record.check.ok ? "PASS" : "FAIL"}`,
    );
    if (byTask) {
      // The need is rooted at the export as `--root export` roots it: in the package shaved over
      // its own entries (date-fns, lodash, zod), or whole, where the task's import names a build
      // the export is not a root of (lodash's UMD file, zod's ES build).
      const needKey = `${t.pkg}\0${(t.entries ?? []).join(",")}`;
      if (!shaved.has(needKey))
        shaved.set(
          needKey,
          shavePackage(t.pkg, t.entries, outDir, values.reuse, `${t.pkg}.export`),
        );
      record.need = await emitNeed(
        id,
        t,
        shaved.get(needKey).registry,
        taskDir,
        values["slice-members"],
        pkgOf,
      );
      console.log(
        `  need: ${(t.calls ?? [t.root]).join(", ")}${record.need.error !== undefined ? ` ${record.need.error}` : ` roots ${record.need.roots.join(", ")}; check ${record.need.check.ok ? "PASS" : "FAIL"}`}`,
      );
    }
    manifest.tasks[id] = record;
  }
  manifest.generated_at = new Date().toISOString();
  manifest.platform = `${process.platform}-${process.arch}`;
  manifest.node = process.version;
  manifest.yakcc_commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: REPO,
    encoding: "utf8",
  }).trim();
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`\nmanifest: ${manifestPath}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
