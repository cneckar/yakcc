// SPDX-License-Identifier: Apache-2.0
// B34: what a fetch writes against installing the package it came from, for every pinned root
// (cneckar/yakcc#2876 item 5; the measure and its bars posted there before the first run). No model call.
//
// For each admitted root (bench/starter-pack/admitted.json):
//   - the fetch: the module text `yakcc_get_module` writes, `loadBundle(entry, "ts")` from the registry a fresh
//     install has (B25's make-registry on the pinned seed): files (1), bytes, lines, imports, functions;
//   - the install: `npm install <package@version> --ignore-scripts` in an empty directory: files, bytes and
//     packages under node_modules (the package and its transitive dependencies);
//   - the root alone, tree-shaken: esbuild bundles `export { <name> } from "<the root's file>"` (ESM,
//     unminified, platform node): bytes, lines, functions. A root its file does not export is recorded so.
// Functions are every function-like node (declaration, expression, arrow, method, constructor, accessor),
// counted with TypeScript's parser; lines are newline-separated lines, blank ones included.
//
// Bars (#2876, stated before the first run):
//   1. imports in what a fetch writes: 0, for every root;
//   2. bytes a fetch writes below the bytes `npm install` writes, for every root (a miss is listed by name).
// Reported, not bars: fetch against the root alone tree-shaken (bytes, lines, functions; median and the
// worst five), and the packages `npm install` brings in (median and maximum).
//
//   pnpm --dir bench/B34-fetch-footprint install
//   node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <pinned .br, sums checked> \
//     --out bench/B34-fetch-footprint/.cache
//   node bench/B34-fetch-footprint/run.mjs [--work <dir>] [--out <results.json>] [--only <package>]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i < 0 ? d : process.argv[i + 1];
};
const WORK = resolve(arg("--work", join(here, ".cache", "work")));
const OUT = resolve(arg("--out", join(here, "results.json")));
const ONLY = arg("--only", null);
process.env.YAKCC_REGISTRY_PATH ??= join(here, ".cache", "registry.sqlite");
process.env.YAKCC_AIRGAP = "1";
if (!existsSync(process.env.YAKCC_REGISTRY_PATH)) {
  console.error(`no registry at ${process.env.YAKCC_REGISTRY_PATH}: run make-registry (header)`);
  process.exit(1);
}

const ts = createRequire(join(repo, "package.json"))("typescript");
const esbuild = createRequire(join(here, "package.json"))("esbuild");
const { defaultModuleDeps } = await import(
  pathToFileURL(join(repo, "packages", "mcp-registry", "dist", "tools", "modules.js")).href
);

/** Function-like nodes and module references in `text`. */
export function shape(text, file = "m.ts") {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const FN = new Set([
    ts.SyntaxKind.FunctionDeclaration,
    ts.SyntaxKind.FunctionExpression,
    ts.SyntaxKind.ArrowFunction,
    ts.SyntaxKind.MethodDeclaration,
    ts.SyntaxKind.Constructor,
    ts.SyntaxKind.GetAccessor,
    ts.SyntaxKind.SetAccessor,
  ]);
  let functions = 0;
  let imports = 0;
  const walk = (n) => {
    if (FN.has(n.kind)) functions++;
    if (ts.isImportDeclaration(n) || ts.isImportEqualsDeclaration(n)) imports++;
    else if (ts.isExportDeclaration(n) && n.moduleSpecifier) imports++;
    else if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require"))
    )
      imports++;
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return { functions, imports };
}
const measure = (text, file) => ({
  bytes: Buffer.byteLength(text),
  lines: text.replace(/\n$/, "").split("\n").length,
  ...shape(text, file),
});

/** Files, bytes and packages under `dir`/node_modules. */
function tree(dir) {
  let files = 0;
  let bytes = 0;
  let packages = 0;
  const walk = (d, inModules) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (
          inModules &&
          e.name !== ".bin" &&
          !e.name.startsWith("@") &&
          e.name !== ".package-lock.json"
        )
          if (existsSync(join(p, "package.json"))) packages++;
        walk(p, e.name === "node_modules" || (inModules && e.name.startsWith("@")));
      } else if (e.isFile()) {
        files++;
        bytes += statSync(p).size;
      }
    }
  };
  walk(join(dir, "node_modules"), true);
  return { files, bytes, packages };
}

function install(pkg) {
  const dir = join(WORK, pkg.replace(/[/@]/g, "_"));
  if (!existsSync(join(dir, "node_modules"))) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), '{ "private": true }\n');
    execFileSync(
      "npm",
      [
        "install",
        pkg,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--omit=dev",
        "--no-package-lock",
      ],
      { cwd: dir, stdio: "pipe", env: { ...process.env, npm_config_update_notifier: "false" } },
    );
  }
  return dir;
}

async function alone(dir, pkgName, file, name) {
  let path = join(dir, "node_modules", pkgName, file);
  if (!existsSync(path) && file.endsWith(".ts"))
    path = join(
      dir,
      "node_modules",
      pkgName,
      file.replace(/^src\//, "dist/").replace(/\.ts$/, ".js"),
    );
  if (!existsSync(path)) return { error: `no ${file} in the installed package` };
  // A root its file exports only as the default export (pretty-ms, uuid's dist-node files) is taken as that.
  const build = (spec) =>
    esbuild.build({
      stdin: {
        contents: `export { ${spec} } from ${JSON.stringify(path)};`,
        resolveDir: dir,
        loader: "js",
      },
      bundle: true,
      format: "esm",
      platform: "node",
      write: false,
      minify: false,
      treeShaking: true,
      metafile: true,
      logLevel: "silent",
    });
  try {
    let r;
    let via = "named";
    try {
      r = await build(name);
    } catch (e) {
      if (!/No matching export/.test(String(e.errors?.[0]?.text))) throw e;
      r = await build(`default as ${name}`);
      via = "default";
    }
    // esbuild cannot tree-shake a CommonJS file: there, the root alone is its whole module closure.
    const input = Object.entries(r.metafile.inputs).find(([k]) => resolve(k) === path);
    return {
      format: input?.[1].format ?? null,
      via,
      ...measure(r.outputFiles[0].text, "bundle.js"),
    };
  } catch (e) {
    return { error: String(e.errors?.[0]?.text ?? e.message).slice(0, 200) };
  }
}

const admitted = JSON.parse(
  readFileSync(join(repo, "bench", "starter-pack", "admitted.json"), "utf8"),
).roots;
const index = await defaultModuleDeps.loadIndex(undefined);
const entries = new Map(index.entries.map((e) => [e.id, e]));
const rows = [];
const installs = new Map();
for (const r of admitted) {
  if (ONLY && r.package !== ONLY && !r.package.startsWith(`${ONLY}@`)) continue;
  const pkgName = r.package.slice(0, r.package.lastIndexOf("@"));
  const rest = r.root.slice(pkgName.length + 1);
  const file = rest.split("#")[0];
  const name = rest.slice(rest.lastIndexOf("#") + 1);
  const id = `${r.package}/${rest}`;
  const row = { root: id, package: r.package };
  const entry = entries.get(id);
  const text = entry
    ? await defaultModuleDeps.loadBundle(entry, undefined, "ts").catch(() => null)
    : null;
  row.fetch =
    text === null
      ? { error: entry ? "no bundle" : "not in the registry" }
      : { files: 1, ...measure(text) };
  try {
    if (!installs.has(r.package)) {
      const dir = install(r.package);
      installs.set(r.package, { dir, ...tree(dir) });
    }
    const { dir, ...t } = installs.get(r.package);
    row.install = t;
    row.alone = await alone(dir, pkgName, file, name);
  } catch (e) {
    row.install = { error: String(e.stderr ?? e.message).slice(0, 200) };
  }
  rows.push(row);
  console.log(
    `${id}: fetch ${row.fetch.bytes ?? row.fetch.error} B, install ${row.install.bytes ?? row.install.error} B, alone ${row.alone?.bytes ?? row.alone?.error}`,
  );
}

const fix = (x, d) => (x === null ? null : +x.toFixed(d));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0
    ? null
    : s.length % 2
      ? s[(s.length - 1) / 2]
      : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const ok = rows.filter((r) => r.fetch.bytes !== undefined && r.install.bytes !== undefined);
const withAlone = ok.filter((r) => r.alone?.bytes !== undefined);
const ratio = (r, k) => r.fetch[k] / Math.max(1, r.alone[k]);
const worst = (k) =>
  [...withAlone]
    .sort((a, b) => ratio(b, k) - ratio(a, k))
    .slice(0, 5)
    .map((r) => ({
      root: r.root,
      fetch: r.fetch[k],
      alone: r.alone[k],
      ratio: +ratio(r, k).toFixed(2),
    }));
const imported = ok.filter((r) => r.fetch.imports !== 0).map((r) => r.root);
const bigger = ok.filter((r) => r.fetch.bytes >= r.install.bytes).map((r) => r.root);
const summary = {
  roots: rows.length,
  measured: ok.length,
  notMeasured: rows
    .filter((r) => !ok.includes(r))
    .map((r) => ({ root: r.root, fetch: r.fetch.error, install: r.install.error })),
  bars: {
    importsZero: { met: ok.length === rows.length && imported.length === 0, misses: imported },
    fetchBelowInstall: { met: ok.length === rows.length && bigger.length === 0, misses: bigger },
  },
  fetch: {
    bytes: median(ok.map((r) => r.fetch.bytes)),
    lines: median(ok.map((r) => r.fetch.lines)),
    functions: median(ok.map((r) => r.fetch.functions)),
  },
  install: {
    bytes: median(ok.map((r) => r.install.bytes)),
    files: median(ok.map((r) => r.install.files)),
    packages: {
      median: median(ok.map((r) => r.install.packages)),
      max: ok.length ? Math.max(...ok.map((r) => r.install.packages)) : null,
    },
    fetchOverInstallBytes: fix(median(ok.map((r) => r.fetch.bytes / r.install.bytes)), 4),
  },
  alone: {
    measured: withAlone.length,
    notMeasured: ok
      .filter((r) => !withAlone.includes(r))
      .map((r) => ({ root: r.root, why: r.alone?.error })),
    fetchOverAlone: Object.fromEntries(
      ["bytes", "lines", "functions"].map((k) => [
        k,
        { median: fix(median(withAlone.map((r) => ratio(r, k))), 2), worst: worst(k) },
      ]),
    ),
    fetchBigger: { bytes: withAlone.filter((r) => r.fetch.bytes > r.alone.bytes).length },
    byFormat: Object.fromEntries(
      ["esm", "cjs"].map((f) => {
        const xs = withAlone.filter((r) => r.alone.format === f);
        return [
          f,
          {
            roots: xs.length,
            fetchOverAloneBytes: fix(median(xs.map((r) => ratio(r, "bytes"))), 2),
          },
        ];
      }),
    ),
  },
};
// What the numbers were measured on: the pinned seed and the commit.
const pin =
  /tag: "([^"]+)"/.exec(
    readFileSync(join(repo, "packages", "cli", "src", "seed-asset.ts"), "utf8"),
  )?.[1] ?? null;
let commit = null;
try {
  commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
} catch {}
const meta = { pin, commit, date: new Date().toISOString().slice(0, 10) };
writeFileSync(OUT, `${JSON.stringify({ meta, summary, rows }, null, 1)}\n`);
console.log(
  JSON.stringify(summary.bars),
  `alone: fetch/alone bytes median ${summary.alone.fetchOverAlone.bytes.median}`,
);
process.exit(summary.bars.importsZero.met && summary.bars.fetchBelowInstall.met ? 0 : 1);
