// SPDX-License-Identifier: MIT
//
// bench/B2-bloat/harness/shave-emit.mjs
//
// @decision DEC-BENCH-B2-SHAVE-EMIT-001
// @title Arm A from the real pipeline: ajv shaved, the 2020-12 validator's closure emitted (#1659)
// @status accepted
// @rationale
//   The yakcc arm was a hand-written validator (examples/json-schema-validator), which measures
//   nothing about yakcc (README audit, 2026-11-28). Here arm A is what yakcc makes of ajv itself:
//   ajv's `dist/2020.js` and the files it requires, transitively, within the package, shaved
//   (`yakcc shave`); the root `Ajv2020` (`yakcc roots`); its closure emitted
//   (`yakcc emit <root> --target ts`); bundled with esbuild exactly as arm B is; and run on the
//   same 156 cases. A closure with holes is recorded with them, not measured.
//
// Usage:
//   node bench/B2-bloat/harness/shave-emit.mjs [--out dir]
// Writes <out>/result.json.

import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH = resolve(__dirname, "..");
const REPO = resolve(BENCH, "../..");
const CLI = join(REPO, "packages/cli/dist/bin.js");
const require = createRequire(import.meta.url);

const ENTRY = "dist/2020.js";
const ROOT = "Ajv2020";

function yakcc(args, cwd) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** The files the entry requires, transitively, within the package (JSON included). */
function requireClosure(pkgDir, entries) {
  const seen = new Set();
  const resolveFile = (from, spec) => {
    const base = resolve(dirname(from), spec);
    for (const c of [base, `${base}.js`, `${base}.json`, join(base, "index.js")])
      if (existsSync(c) && statSync(c).isFile()) return c;
    return null;
  };
  const todo = entries.map((e) => resolve(pkgDir, e));
  while (todo.length > 0) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (f.endsWith(".json")) continue;
    for (const m of readFileSync(f, "utf8").matchAll(
      /\brequire\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)/g,
    )) {
      const r = resolveFile(f, m[1]);
      if (r?.startsWith(pkgDir)) todo.push(r);
    }
  }
  return [...seen];
}

const gz = (file) => gzipSync(readFileSync(file)).length;

async function bundle(entry, outFile) {
  const esbuild = require(join(BENCH, "node_modules/esbuild"));
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    platform: "node",
    format: "esm",
    outfile: outFile,
    nodePaths: [join(BENCH, "node_modules")],
  });
  return { bytes: statSync(outFile).size, gzip: gz(outFile) };
}

/** The 156 cases, run with an `Ajv2020` class: `new Ajv()` then `validate(schema, data)`. */
function runCases(Ajv) {
  const groups = JSON.parse(readFileSync(join(BENCH, "fixtures/test-cases.json"), "utf8"));
  let passed = 0;
  let failed = 0;
  for (const g of groups)
    for (const t of g.tests) {
      try {
        const ajv = new Ajv({ strict: false });
        if (ajv.validate(g.schema, t.data) === t.valid) passed++;
        else failed++;
      } catch {
        failed++;
      }
    }
  return { passed, failed, total: passed + failed };
}

/** A package's runtime dependencies, transitively, each by name and installed directory. */
function dependenciesOf(pkgDir) {
  const found = new Map();
  const todo = [pkgDir];
  while (todo.length > 0) {
    const dir = todo.pop();
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const req = createRequire(join(dir, "package.json"));
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      if (found.has(dep)) continue;
      let at;
      try {
        at = dirname(req.resolve(`${dep}/package.json`));
      } catch {
        // One whose `exports` hides its package.json: the directory above its entry named for it.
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

async function main() {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  const out = resolve(values.out ?? join(REPO, "tmp/B2-shave-emit"));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const ajvDir = realpathSync(join(BENCH, "node_modules/ajv"));
  const ajvVersion = JSON.parse(readFileSync(join(ajvDir, "package.json"), "utf8")).version;
  const result = {
    measured_at: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
    yakcc_commit: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPO,
      encoding: "utf8",
    }).trim(),
    ajv: ajvVersion,
    entry: ENTRY,
  };

  // Arm B: ajv's own 2020 class, bundled.
  const bEntry = join(out, "ajv-entry.mjs");
  writeFileSync(bEntry, `export { default } from "ajv/dist/2020.js";\n`);
  result.arm_b = {
    ...(await bundle(bEntry, join(out, "ajv-bundle.mjs"))),
    cases: runCases(require(join(ajvDir, ENTRY)).default),
  };

  // Arm A: shave, root, emit.
  const pkg = join(out, "package/ajv");
  const files = requireClosure(ajvDir, [ENTRY]);
  cpSync(join(ajvDir, "package.json"), join(pkg, "package.json"));
  for (const f of files) {
    const to = join(pkg, relative(ajvDir, f));
    mkdirSync(dirname(to), { recursive: true });
    cpSync(f, to);
  }
  // ajv's own dependencies (fast-deep-equal, fast-uri, json-schema-traverse), transitively: each
  // staged under `node_modules` beside it, where Node resolves its requires of them, and shaved
  // whole into the same registry, so those requires link (#1832, #2002).
  const deps = dependenciesOf(ajvDir);
  const sources = [pkg];
  for (const [name, at] of deps) {
    const to = join(out, "package/node_modules", name);
    cpSync(at, to, {
      recursive: true,
      dereference: true,
      filter: (f) => !relative(at, f).split(/[\\/]/).includes("node_modules"),
    });
    sources.push(to);
  }
  const registry = join(out, "registry.sqlite");
  result.shave = { files: files.length, dependencies: [...deps.keys()], summary: [] };
  for (const s of sources) {
    const shave = yakcc(["shave", s, "--offline", "--registry", registry], out);
    result.shave.summary.push(
      `${relative(join(out, "package"), s)}: ${shave.out
        .split("\n")
        .filter((l) => /^\s*(roots|stored|refused):/.test(l))
        .map((l) => l.trim())
        .join("; ")}${shave.status === 0 ? "" : ` (exit ${shave.status})`}`,
    );
  }
  const line = yakcc(["roots", "--all", "--full", "--registry", registry], out)
    .out.split("\n")
    .find((l) => new RegExp(`^[0-9a-f]{12}\\s+\\S+ › ${ROOT}\\(`).test(l));
  if (line === undefined) {
    result.arm_a = { error: `no root named ${ROOT}` };
  } else {
    result.root = { id: line.slice(0, 12), line: line.trim() };
    const emit = yakcc(
      ["emit", result.root.id, "--target", "ts", "-o", join(out, "emit"), "--registry", registry],
      out,
    );
    if (emit.status !== 0) {
      result.arm_a = {
        error: emit.out.split("\n")[0],
        holes: emit.out
          .split("\n")
          .filter((l) => l.trim().startsWith("hole:"))
          .map((l) => l.trim()),
      };
    } else {
      // The closure imports only `@yakcc/duc/runtime`, which the bundle includes.
      const TS = require(join(REPO, "node_modules/typescript"));
      const closure = join(out, "emit/closure.ts");
      const js = join(out, "emit/closure.mjs");
      writeFileSync(
        js,
        TS.transpileModule(readFileSync(closure, "utf8"), {
          compilerOptions: { target: TS.ScriptTarget.ES2022, module: TS.ModuleKind.ESNext },
        }).outputText.replace(
          /from "@yakcc\/duc\/runtime"/g,
          // A path, not a file: URL: Node imports either, and esbuild resolves only a path.
          `from ${JSON.stringify(join(REPO, "packages/duc/dist/runtime.js"))}`,
        ),
      );
      const aEntry = join(out, "emit/entry.mjs");
      writeFileSync(aEntry, `export { ${ROOT} as default } from "./closure.mjs";\n`);
      const mod = await import(pathToFileURL(aEntry).href);
      result.arm_a = {
        ...(await bundle(aEntry, join(out, "emit-bundle.mjs"))),
        cases: runCases(mod.default),
      };
      result.reduction = {
        bytes: 1 - result.arm_a.bytes / result.arm_b.bytes,
        gzip: 1 - result.arm_a.gzip / result.arm_b.gzip,
      };
    }
  }
  writeFileSync(join(out, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
