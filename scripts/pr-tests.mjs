#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * The tests that prove a PR (#1361): a PR runs its own tests, not the whole suite.
 *
 * Selected, per package:
 * - every test file the PR changes;
 * - for each source file it changes, `X.ts`, the test files named for it: `X.test.ts`,
 *   `X.props.test.ts`, `X-*.test.ts`, in its directory or the package's `test/`;
 * - in the packages every other one builds on (IMPORTERS_SELECTED: duc, registry, contracts,
 *   compile, shave), every test file that imports the changed source file itself: in the same
 *   package by its path (#1667, steward 12-27 04:10: #2664 changed `lift.ts`, and `store.test.ts`,
 *   which imports it, was not selected and went red on the nightly; the fifth such miss in a week),
 *   and in any package through the package's name, `import { x } from "@yakcc/shave"` naming the
 *   file the entry takes `x` from (steward 12-27 22:10: #2727 changed a shave purity rule and no
 *   test outside `shave` was selected; the sixth);
 * - every test file the PR's description names on a line starting `Tests:`
 *   (paths from the repository root, separated by spaces or commas);
 * - the tests in WATCHES for any file they check that the PR changes: a test that compares a
 *   committed document with what the sources produce, or reads a file it is not named for.
 *
 * The heavy suites (shaving C/C++, whole native programs) run only when the PR changes them or names
 * them, never because a shared file they import changed: they take minutes each, and the nightly
 * runs them all. Other changes outside `packages/*` (docs, bench, scripts, workflows) select nothing.
 *
 *   node scripts/pr-tests.mjs              # changes since origin/main, uncommitted ones too
 *   node scripts/pr-tests.mjs --list       # print the selection only
 *   node --test scripts/pr-tests.test.mjs  # the selection's own tests (run when this file changes)
 * Environment: PR_BASE (default origin/main), PR_BODY (the PR's description, in CI).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

/** Test files that take minutes: run only when changed or named. */
const HEAVY = [
  /\/raise-c-[^/]*\.test\.ts$/,
  /\/raise-cpp-[^/]*\.test\.ts$/,
  // V8's built-ins run on Node's heap, and Rust's std (8,000 functions) raised from source: each
  // runs past a CI runner's 30 minutes with the rest of raise.ts's tests (#1849).
  /\/raise-turbofan-node\.test\.ts$/,
  /\/raise-llvm-std\.test\.ts$/,
  /\/emit-llvm-shaved\.test\.ts$/,
  /\/emit-llvm-program\.test\.ts$/,
  /\/emit-llvm-node\.test\.ts$/,
  /\/typescript-native\.test\.ts$/,
  /\/atoms-v8\.test\.ts$/,
];
const isHeavy = (f) => HEAVY.some((r) => r.test(f));

/**
 * A package's selection over this many files runs with two vitest workers, not one per core (the
 * steward, #1667 12-27 13:45): since #2724 a change to `lift.ts` selects 97 duc files, and that many
 * forks at once, each allowed the job's 12 GB heap, took a 16 GB runner down (#2738). Coverage is the
 * same; the job's limit is 45 minutes.
 */
export const LARGE_SELECTION = 40;

/**
 * The heap each fork of a large selection may take, in MB: two forks and vitest's own process on a
 * 16 GB runner (the steward, #1667 12-28 04:40). The two-worker limit alone did not hold: the runner
 * was shut down a third time under a `lift.ts` selection (#2763), every test passing, because each
 * fork was still allowed the job's 12 GB.
 */
export const LARGE_SELECTION_HEAP_MB = 6144;

/**
 * The command that runs a package's selected tests, from the package's directory: the program, its
 * arguments, and the environment it adds (a large selection's heap limit, which its forks inherit).
 */
export function testCommand(pkg, files) {
  if (pkg === "scripts") return ["node", ["--test", ...[...files].sort()], {}];
  const rel = [...files].sort().map((f) => relative(pkg, f));
  if (rel.length <= LARGE_SELECTION) return ["npx", ["vitest", "run", ...rel], {}];
  return [
    "npx",
    ["vitest", "run", "--maxWorkers=2", ...rel],
    { NODE_OPTIONS: `--max-old-space-size=${LARGE_SELECTION_HEAP_MB}` },
  ];
}

/**
 * Part `i` of `n` of a selection, each part on a runner of its own (the steward, #1667 12-27 13:45
 * and 12-28 04:40): every n-th file of the whole selection in path order, as the nightly's duc
 * shards are dealt, so a package's files are spread over the parts. The parts together are the
 * selection, and no file is in two.
 */
export function shardOf(selected, i, n) {
  if (!Number.isInteger(i) || !Number.isInteger(n) || n < 1 || i < 1 || i > n)
    throw new Error(`a part is i/n with 1 <= i <= n, not ${i}/${n}`);
  const all = [...selected]
    .flatMap(([pkg, files]) => [...files].map((f) => [pkg, f]))
    .sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const out = new Map();
  all.forEach(([pkg, f], k) => {
    if (k % n !== i - 1) return;
    let s = out.get(pkg);
    if (s === undefined) {
      s = new Set();
      out.set(pkg, s);
    }
    s.add(f);
  });
  return out;
}

/** `--shard i/n` from the arguments, or undefined. */
export function shardArg(argv) {
  const k = argv.indexOf("--shard");
  if (k === -1) return undefined;
  const m = /^(\d+)\/(\d+)$/.exec(argv[k + 1] ?? "");
  if (m === null) throw new Error(`--shard takes i/n, not ${argv[k + 1]}`);
  return [Number(m[1]), Number(m[2])];
}

/** The packages whose changed sources select every test, in any package, that imports them. */
export const IMPORTERS_SELECTED = [
  "packages/duc",
  "packages/registry",
  "packages/contracts",
  "packages/compile",
  "packages/shave",
];

/**
 * What a package's entry re-exports by name: each exported name and the repository path, without
 * extension, of the file it comes from (`export { a, b as c } from "./f.js"`; types left out, as
 * they run nothing). `export * from` gives the name `*`, every such file under it.
 */
export function reexportsOf(entryPath, source) {
  const out = new Map();
  const re = /\bexport\s+(type\s+)?(\{[^}]*\}|\*)\s*from\s*["'](\.{1,2}\/[^"']+)["']/g;
  for (const m of source.matchAll(re)) {
    if (m[1] !== undefined) continue;
    const [file] = importedPaths(entryPath, `from "${m[3]}"`);
    if (m[2] === "*") {
      out.set("*", [...(out.get("*") ?? []), file]);
      continue;
    }
    for (const part of m[2].slice(1, -1).split(",")) {
      const words = part.trim().split(/\s+/);
      if (words[0] === "" || words[0] === "type") continue;
      out.set(words[words.length - 1], file);
    }
  }
  return out;
}

/**
 * The imports of a test through a package's name: each `@yakcc/…` specifier and the names it
 * imports, or `null` where it takes the whole module (a namespace, a default, a bare or dynamic
 * import). Type-only imports are left out.
 */
export function packageImports(source) {
  const out = [];
  const named = /\bimport\s+(type\s+)?([^;"']*?)\s*from\s*["'](@yakcc\/[^"']+)["']/g;
  for (const m of source.matchAll(named)) {
    if (m[1] !== undefined) continue;
    const clause = m[2].trim();
    const braces = clause.match(/^\{([^}]*)\}$/);
    if (braces === null) {
      out.push({ spec: m[3], names: null });
      continue;
    }
    const names = [];
    for (const part of braces[1].split(",")) {
      const words = part.trim().split(/\s+/);
      if (words[0] === "" || words[0] === "type") continue;
      names.push(words[0]);
    }
    if (names.length > 0) out.push({ spec: m[3], names });
  }
  const bare = /(?:\bimport\s*\(\s*|\bimport\s+)["'](@yakcc\/[^"']+)["']/g;
  for (const m of source.matchAll(bare)) out.push({ spec: m[1], names: null });
  return out;
}

/**
 * The repository files, without extension, that a test's imports through the names of the
 * packages in IMPORTERS_SELECTED reach: the file each imported name comes from, the entry itself
 * for a name it defines, every file it re-exports for a whole-module import. `readFile` reads
 * from the repository root.
 */
export function packageImportedPaths(source, readFile) {
  const out = new Set();
  for (const { spec, names } of packageImports(source)) {
    const [, pkgName, sub] = spec.match(/^@yakcc\/([^/]+)(?:\/(.+))?$/) ?? [];
    const pkg = `packages/${pkgName}`;
    if (!IMPORTERS_SELECTED.includes(pkg)) continue;
    let exportsMap;
    try {
      exportsMap = JSON.parse(readFile(`${pkg}/package.json`)).exports ?? {};
    } catch {
      continue;
    }
    const target = exportsMap[sub === undefined ? "." : `./${sub}`];
    const dist = typeof target === "string" ? target : (target?.import ?? target?.default);
    if (typeof dist !== "string") continue;
    const entry = `${pkg}/${dist.replace(/^\.\/dist\//, "src/").replace(/\.js$/, "")}`;
    let entrySource = "";
    try {
      entrySource = readFile(`${entry}.ts`);
    } catch {
      // Not read: the entry is still the file named.
    }
    const re = reexportsOf(`${entry}.ts`, entrySource);
    if (names === null) {
      out.add(entry);
      for (const [name, file] of re) for (const f of name === "*" ? file : [file]) out.add(f);
      continue;
    }
    for (const name of names) {
      const from = re.get(name);
      if (from !== undefined) out.add(from);
      else {
        // Defined in the entry, or under an `export *`.
        out.add(entry);
        for (const f of re.get("*") ?? []) out.add(f);
      }
    }
  }
  return out;
}

/**
 * The repository paths a test file's relative imports name, without extension: `import … from
 * "./lift.js"` in `packages/duc/src/x.test.ts` is `packages/duc/src/lift`.
 */
export function importedPaths(testPath, source) {
  const out = new Set();
  const re =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g;
  for (const m of source.matchAll(re)) {
    const parts = `${dirname(testPath)}/${m[1]}`.split("/");
    const path = [];
    for (const p of parts) {
      if (p === "." || p === "") continue;
      if (p === "..") path.pop();
      else path.push(p);
    }
    out.add(path.join("/").replace(/\.(ts|mts|js|mjs)$/, ""));
  }
  return out;
}

/**
 * Tests that check files they are not named for, and the files: a change to one selects the test.
 * Each was missed by every PR that changed its files and failed the nightly instead.
 */
export const WATCHES = [
  // The machine-dependence check's fixture (#2346, steward 12-24 19:40): a lookup never answers
  // "reuse" for a module whose output depends on the machine's time zone or locale.
  {
    files: /^packages\/mcp-registry\/src\/(behavior|tools\/(modules|lookup))\.ts$/,
    tests: ["packages/mcp-registry/src/tools/machine-dependence.test.ts"],
  },
  // The committed inventory of the native runtime is regenerated from runtime/* (#1924).
  { files: /^packages\/duc\/runtime\//, tests: ["packages/duc/src/runtime-inventory.test.ts"] },
  // The committed table of the math atoms' roots is keyed by the lifter and graph format versions
  // (`LIFTER_VERSION` in store.ts, `GRAPH_FORMAT_VERSION` in root.ts): a bump makes it stale (#1953).
  {
    files: /^packages\/duc\/src\/(root|store|operations|atoms\/math[^/]*)\.ts$/,
    tests: ["packages/duc/src/operations.test.ts"],
  },
  // The discovery prompt carries the decision record's latest revision (#1898).
  {
    files: /^docs\/(system-prompts\/|decisions\/DEC-V3-DISCOVERY-D4-001\.md$)/,
    tests: ["packages/hooks-claude-code/test/system-prompt.test.ts"],
  },
  // The lift, the canonical form and the emitters: the tests that assert the shape they produce
  // in files named for something else (#2131: graph format 7 merged green and turned
  // `branch-line-form` and `exits` red; #2125's one-scope modules, compile's `emit-root`). The fast
  // ones only, about 15 s together (budget: 30 s); `line-form-wide`'s corpus (100 s) is the
  // nightly's.
  {
    files: /^packages\/duc\/src\/(lift|canonical|emit-)[^/]*(?<!\.test|\.props\.test)\.ts$/,
    tests: [
      "packages/duc/src/branch-line-form.test.ts",
      "packages/duc/src/exits.test.ts",
      "packages/duc/src/line-form.test.ts",
      "packages/duc/src/line-form-leniency.test.ts",
      "packages/compile/src/emit-root.test.ts",
    ],
  },
  // The lift is every backend's input: what it lifts differently, each backend must still lower.
  // These compare a corpus of functions across the backends, pin which forms lift, and run a
  // shaved package through every target (the 2026-12-22 nightly was red in nine jobs after the
  // lift made regex literals where they are evaluated and lifted more `finally` forms; no pull
  // request had run any of the three). About a minute and a half together, on a lift change only.
  // The lift and the TypeScript emitter decide the order in which what a source wrote runs:
  // lift-semantics runs sources and their emitted text against each other (#2401's short circuit
  // moved a read ahead of code that could run; the test failed on main and no pull request ran it).
  {
    files: /^packages\/duc\/src\/(lift|emit-ts)\.ts$/,
    tests: ["packages/duc/src/lift-semantics.test.ts"],
  },
  {
    files: /^packages\/duc\/src\/lift\.ts$/,
    tests: [
      "packages/duc/src/function-forms.test.ts",
      "packages/duc/src/corpus-lowering.test.ts",
      "packages/compile/src/emit-roundtrip.test.ts",
    ],
  },
  // The C front end writes the text of the shaved libraries under atoms/, which these compare
  // with a fresh shave of musl, of CORE-MATH (operations: "atoms/math.ts equals shaving CORE-MATH
  // and musl now"), of ICU and of the native runtime's yk.c for each target (#2181 dropped an empty
  // line from every function and turned four files red on 2026-12-17; #2290 renamed CORE-MATH's
  // statics and left math.ts stale, unseen until another PR ran operations). About four minutes
  // together, the runtime's four raises most of it; V8's two run in pr-ci's own job, shaved-v8,
  // with clang's outputs restored from the nightly (#1664).
  {
    files: /^packages\/duc\/src\/raise-c\.ts$/,
    tests: [
      "packages/duc/src/atoms-libc.test.ts",
      "packages/duc/src/atoms-icu-case.test.ts",
      "packages/duc/src/atoms-runtime.test.ts",
      "packages/duc/src/operations.test.ts",
    ],
  },
  // The runtime's stored atoms (#2153 Step A): what raising its sources gives, with the flags the
  // build raises them with.
  {
    files:
      /^packages\/duc\/(runtime\/[^/]+\.[ch]|src\/native\.ts|src\/__fixtures__\/runtime-library\.ts)$/,
    tests: ["packages/duc/src/atoms-runtime.test.ts"],
  },
  // The collector over modules stored as their statements, and the shave's records it reads: the
  // CLI's tests that shave a package and check what emit keeps (#2226 turned emit-keys red, and
  // only emit-entry ran).
  {
    files: /^packages\/(compile\/src\/emit-root|shave\/src\/names\/root-graphs)\.ts$/,
    tests: [
      "packages/cli/src/commands/emit-keys.test.ts",
      "packages/cli/src/commands/emit-split.test.ts",
      "packages/cli/src/commands/emit-entry.test.ts",
      // A package catalogued with its modules split: each statement's effect as its record lists
      // it (the 2026-12-21 nightly was red on it after the load-time purity rules; no PR ran it).
      "packages/cli/src/commands/package-catalog.test.ts",
    ],
  },
  // The shave's purity rules, slicer and root graphs: every CLI emit test that shaves a fixture
  // (it imports `./shave.js`) and asserts on what emit keeps, and compile's emit tests over shaved
  // modules (#1667, steward 12-27 22:10: #2727 changed a purity rule and `emit-babel-entry` went
  // red on main; none of these was selected). Found by scanning, so a new emit test is included.
  {
    files: /^packages\/shave\/src\/names\//,
    tests: [
      "packages/compile/src/emit-root.test.ts",
      "packages/compile/src/emit-roundtrip.test.ts",
    ],
    scan: {
      pkg: "packages/cli",
      test: (t, source) =>
        /^packages\/cli\/src\/commands\/emit-[^/]*\.test\.ts$/.test(t) &&
        /from\s*["']\.\/shave\.js["']/.test(source),
    },
  },
  // The lifter, the canonical form and the emitters, read by the CLI's emit first: the same CLI emit
  // tests, found by the same scan (#1667, steward 12-31 10:40: version 8, #2877, changed `lift.ts`
  // and `emit-ts-readable.ts` and merged green with `emit-strict` failing; that test imports no
  // file the change touched, and reaches them through the CLI's `emit.ts`). Every source directly
  // under `packages/duc/src`, not its subdirectories (the stored atoms, fixtures). Compile's emit
  // tests stay with the rules above, which choose them by file.
  {
    files: /^packages\/duc\/src\/[^/]+(?<!\.test|\.props\.test|\.d)\.ts$/,
    tests: [],
    scan: {
      pkg: "packages/cli",
      test: (t, source) =>
        /^packages\/cli\/src\/commands\/emit-[^/]*\.test\.ts$/.test(t) &&
        /from\s*["']\.\/shave\.js["']/.test(source),
    },
  },
  // Every test of the shave, on any change to duc's sources (#1667, steward 01-01 02:02): the shave
  // lifts every function it finds through duc, so a change to what the lift accepts changes what the
  // shave stores. Twice in two days a duc change merged green with another package's tests red:
  // `emit-strict` on 12-31 (#2877), and six of shave's on 01-01 (#2904 made the lift refuse a read
  // in a temporal dead zone; `literal-operators`, `new-regexp`, `fresh-iife` and `export-default`
  // had one in a shared fixture). Those tests import no duc file: they reach it through the shave's
  // own sources. Every source under `packages/duc/src`, its stored atoms too; not its tests or
  // fixtures. The heavy suites stay out, as everywhere.
  {
    files:
      /^packages\/duc\/src\/(?!(?:.*\/)?__fixtures__\/).+(?<!\.test|\.props\.test|\.d)\.(ts|mts|js|mjs|json)$/,
    tests: [],
    scan: { pkg: "packages/shave", test: () => true },
  },
  // The benchmarks' shared bootstrap generator (#2347, 12-23): its uniformity test.
  { files: /^scripts\/rng(\.test\.mjs|\.cjs)$/, tests: ["scripts/rng.test.mjs"] },
  // The starter pack's differential stage and its test of the test (#2348, 12-23).
  {
    files: /^bench\/starter-pack\/(differential(\.test)?\.mjs|fixtures\/differential\/)/,
    tests: ["bench/starter-pack/differential.test.mjs"],
  },
  // Its ambient stage, which follows what a statement requires through its graph (#2348, 12-23).
  {
    files: /^bench\/starter-pack\/(ambient(\.test)?\.mjs|fixtures\/ambient\/)/,
    tests: ["bench/starter-pack/ambient.test.mjs"],
  },
  // Its surface stage on an overloaded declaration (#2348, #1667 ruling of 12-23 20:40).
  {
    files: /^bench\/starter-pack\/(surface(\.test)?\.mjs|fixtures\/surface\/)/,
    tests: ["bench/starter-pack/surface.test.mjs"],
  },
  // Criterion 6b and 6d (#1667, 12-31 14:26, 17:29 and 17:42): each pinned root's readable mark is
  // the instrument's, and at least 60% are readable.
  {
    files: /^bench\/starter-pack\/(readable(-mark\.test)?\.mjs|readable\.json|admitted\.json)$/,
    tests: ["bench/starter-pack/readable-mark.test.mjs"],
  },
  // Its catalog names: a build's root named by the source file the shave cataloged (#2348, 12-24).
  {
    files: /^bench\/starter-pack\/catalog-names(\.test)?\.mjs$/,
    tests: ["bench/starter-pack/catalog-names.test.mjs"],
  },
  // The embedding loader and where it keeps the model (`YAKCC_MODEL_CACHE`, transformers.js'
  // `cacheDir`, the copy on our release): the tests that load the model itself, offline, from the
  // cache it is kept in (#1667, steward 12-25 04:10: #2555 moved the cache and turned the nightly
  // red in mcp-registry's offline proof; no pull request ran it). About 20 s together.
  {
    files: /^packages\/contracts\/src\/(embeddings|embedding-model-copy)\.ts$/,
    tests: [
      "packages/mcp-registry/src/tools/resolve.retrieval-quality.test.ts",
      "packages/discovery-search/src/embedder.parity.test.ts",
      "packages/cli/src/commands/bootstrap.bge-roundtrip.test.ts",
      "packages/cli/src/commands/bootstrap.verify-memory.test.ts",
    ],
  },
  // This selection itself (#2131).
  { files: /^scripts\/pr-tests(\.test)?\.mjs$/, tests: ["scripts/pr-tests.test.mjs"] },
  // The CI Node pin and the vendored Node it must equal (#1667, 12-22).
  {
    files:
      /^(\.github\/node-version|\.github\/workflows\/(nightly|pr-ci)\.yml|packages\/duc\/vendor\/node\/src\/node_version\.h|scripts\/node-pin\.test\.mjs)$/,
    tests: ["scripts/node-pin.test.mjs"],
  },
  // The verified-marker is written only when bootstrap --verify passed (#1667, 12-23).
  {
    files: /^(\.github\/workflows\/(nightly|bootstrap)\.yml|scripts\/verified-marker\.test\.mjs)$/,
    tests: ["scripts/verified-marker.test.mjs"],
  },
  // Where the commons' packages and C libraries are shaved, and the order they are fed (#2306).
  {
    files:
      /^(\.github\/workflows\/bootstrap-accumulate\.yml|scripts\/commons-shave(\.test)?\.mjs)$/,
    tests: ["scripts/commons-shave.test.mjs"],
  },
  // The local embedding model's hash, written in three places (#1667, 12-23).
  {
    files:
      /^(\.github\/(embedding-model\/.*|actions\/embedding-model\/action\.yml)|scripts\/(warm-embedding-model|embedding-model\.test)\.mjs|packages\/contracts\/src\/embedding-model-copy\.ts)$/,
    tests: ["scripts/embedding-model.test.mjs"],
  },
  // The admission job's split by time (#1667, steward 01-01 04:25).
  {
    files: /^bench\/starter-pack\/admission-(shards(\.test)?\.mjs|times\.json)$/,
    tests: ["bench/starter-pack/admission-shards.test.mjs"],
  },
  // The nightly's two shaves compared (#1667 ruling b, 12-23).
  {
    files: /^scripts\/bootstrap-twins(\.test)?\.mjs$/,
    tests: ["scripts/bootstrap-twins.test.mjs"],
  },
];
const isTest = (f) => /\.test\.(ts|mts|mjs|js)$/.test(f);
/**
 * The package a file is in (`packages/<name>`); `scripts` for the repository's own scripts and the
 * starter pack's, which are tested with node:test from the root.
 */
export const pkgOf = (f) =>
  f.match(/^packages\/[^/]+/)?.[0] ??
  (/^(scripts|bench\/starter-pack)\//.test(f) ? "scripts" : undefined);

/**
 * The tests that prove a change: by package, each test file with why it was selected. `changed`
 * and the PR's description in; `testsOf(pkg)` lists a package's test files and `exists(path)` says
 * whether a file is there (both from the repository root), so the selection can be tested.
 */
export function selectTests(changed, { prBody = "", testsOf, exists, readFile, packages = [] }) {
  const selected = new Map(); // package -> Set of test files (from the root)
  const why = new Map();
  const add = (pkg, file, reason) => {
    if (!selected.has(pkg)) selected.set(pkg, new Set());
    if (!selected.get(pkg).has(file)) why.set(file, reason);
    selected.get(pkg).add(file);
  };
  /** The files a test reaches through package names, read once a run. */
  const reached = new Map();
  const reachedBy = (t) => {
    if (!reached.has(t)) reached.set(t, packageImportedPaths(readFile(t), readFile));
    return reached.get(t);
  };
  for (const f of changed) {
    for (const w of WATCHES) {
      if (!w.files.test(f)) continue;
      for (const t of w.tests) if (exists(t)) add(pkgOf(t), t, `checks ${f}`);
      if (w.scan !== undefined && readFile !== undefined)
        for (const t of testsOf(w.scan.pkg))
          if (!isHeavy(t) && w.scan.test(t, readFile(t))) add(w.scan.pkg, t, `checks ${f}`);
    }
    const pkg = pkgOf(f);
    if (pkg === undefined || pkg === "scripts") continue;
    if (isTest(f)) {
      add(pkg, f, "changed");
      continue;
    }
    if (!/\.(ts|mts|mjs|js|c|h|cc|cpp)$/.test(f) || f.endsWith(".d.ts")) continue;
    const stem = basename(f).replace(/\.(ts|mts|mjs|js|c|h|cc|cpp)$/, "");
    for (const t of testsOf(pkg)) {
      const name = basename(t).replace(/\.(props\.)?test\.(ts|mts|mjs|js)$/, "");
      const near = dirname(t) === dirname(f) || /\/tests?\//.test(t);
      if (!near) continue;
      if (name !== stem && !name.startsWith(`${stem}-`) && !name.startsWith(`${stem}.`)) continue;
      if (isHeavy(t)) continue;
      add(pkg, t, `tests ${relative(pkg, f)}`);
    }
    // A shared package: every test of it that imports this file (not the heavy suites).
    if (readFile !== undefined && IMPORTERS_SELECTED.includes(pkg) && !f.endsWith(".d.ts")) {
      const target = f.replace(/\.(ts|mts|js|mjs)$/, "");
      for (const t of testsOf(pkg)) {
        if (isHeavy(t)) continue;
        if (importedPaths(t, readFile(t)).has(target)) add(pkg, t, `imports ${relative(pkg, f)}`);
      }
      // Every other package's tests that import it through the package's name.
      for (const other of packages) {
        if (other === pkg) continue;
        for (const t of testsOf(other)) {
          if (isHeavy(t)) continue;
          if (reachedBy(t).has(target)) add(other, t, `imports ${f} through its package`);
        }
      }
    }
  }
  // Named in the PR's description: `Tests: packages/duc/src/raise-cpp-ada.test.ts, ...`.
  for (const line of prBody.split("\n")) {
    const m = line.match(/^\s*Tests:\s*(.+)$/i);
    if (m === null) continue;
    for (const t of m[1].split(/[\s,`]+/).filter(Boolean)) {
      const pkg = pkgOf(t);
      if (pkg !== undefined && isTest(t) && exists(t)) add(pkg, t, "named in the PR");
    }
  }
  return { selected, why };
}

function main() {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const base = process.env.PR_BASE ?? "origin/main";
  const listOnly = process.argv.includes("--list");
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
  const mergeBase = git("merge-base", "HEAD", base);
  const changed = new Set(
    [
      ...git("diff", "--name-only", mergeBase, "HEAD").split("\n"),
      ...git("diff", "--name-only", "HEAD").split("\n"),
      ...git("ls-files", "--others", "--exclude-standard").split("\n"),
    ].filter((f) => f !== "" && existsSync(join(root, f))),
  );
  /** The test files of a package, from the repository root. */
  const testsCache = new Map();
  const testsOf = (pkg) => {
    let out = testsCache.get(pkg);
    if (out !== undefined) return out;
    out = [];
    const walk = (dir) => {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (isTest(p)) out.push(p);
      }
    };
    for (const d of ["src", "test", "tests"])
      if (existsSync(join(root, pkg, d))) walk(`${pkg}/${d}`);
    testsCache.set(pkg, out);
    return out;
  };
  const { selected, why } = selectTests(changed, {
    prBody: process.env.PR_BODY ?? "",
    testsOf,
    exists: (f) => existsSync(join(root, f)),
    readFile: (f) => readFileSync(join(root, f), "utf8"),
    packages: readdirSync(join(root, "packages"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `packages/${e.name}`),
  });
  if (selected.size === 0) {
    console.log(`No tests selected: the changes since ${base} touch no package source or test.`);
    process.exit(0);
  }
  const part = shardArg(process.argv);
  if (part !== undefined) {
    const total = [...selected.values()].reduce((a, s) => a + s.size, 0);
    const mine = shardOf(selected, part[0], part[1]);
    const count = [...mine.values()].reduce((a, s) => a + s.size, 0);
    console.log(`Part ${part[0]} of ${part[1]}: ${count} of the ${total} selected test files.`);
    if (mine.size === 0) process.exit(0);
    selected.clear();
    for (const [pkg, files] of mine) selected.set(pkg, files);
  }
  for (const [pkg, files] of selected) {
    console.log(`${pkg}:`);
    for (const f of [...files].sort()) console.log(`  ${relative(pkg, f)}  (${why.get(f)})`);
  }
  if (listOnly) process.exit(0);
  let failed = false;
  for (const [pkg, files] of selected) {
    // The repository's own scripts are tested with node:test; a package's with vitest.
    const [cmd, args, env] = testCommand(pkg, files);
    const cwd = pkg === "scripts" ? root : join(root, pkg);
    const shown = Object.entries(env)
      .map(([k, v]) => `${k}=${v} `)
      .join("");
    console.log(`\n$ (cd ${pkg === "scripts" ? "." : pkg} && ${shown}${cmd} ${args.join(" ")})`);
    const r = spawnSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
    if (r.status !== 0) failed = true;
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href)
  main();
