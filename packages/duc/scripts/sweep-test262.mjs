// SPDX-License-Identifier: Apache-2.0
// The lifter against test262 (#1361, #1370): each test of `test/language` is run as written, and as its
// lifted graph printed back to TypeScript (`emitTypeScript`, made runnable as the lift-semantics probes
// are), both in a fresh realm with test262's harness. A test that passes as written must pass lifted;
// one that does not is a place where the lift changes meaning. Each test is the body of a strict
// function `f` (the lifter's input is strict TypeScript, and a graph has no sloppy mode), so both sides
// see the same wrapping; a test that fails as written so wrapped is not counted. Negative, module,
// async, raw and sloppy-only (noStrict) tests are skipped. Run after building:
//   node scripts/sweep-test262.mjs <test262 dir> <report.json> [path filter] [workers]
// A regression check (#1361): the tests that are known not to pass are test262-known.json, with the
// test262 commit they were measured at. With TEST262_KNOWN=check, any other test that does not pass
// fails the run (exit 1); with TEST262_KNOWN=write, the list is written from this run.
//   git clone --filter=blob:none --sparse https://github.com/tc39/test262 t262
//   (cd t262 && git checkout <commit> && git sparse-checkout set test/language harness)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import vm from "node:vm";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const ts = createRequire(import.meta.url)("typescript");
const LIFT_TIMEOUT_MS = 120_000;
const RUN_TIMEOUT_MS = 5_000;

/** A test's frontmatter: its flags, includes, and whether it is negative. */
function meta(text) {
  const m = text.match(/\/\*---([\s\S]*?)---\*\//);
  const y = m ? m[1] : "";
  const list = (key) => {
    const inline = y.match(new RegExp(`^${key}:\\s*\\[([^\\]]*)\\]`, "m"));
    if (inline) return inline[1].split(",").map((s) => s.trim()).filter(Boolean);
    const block = y.match(new RegExp(`^${key}:\\s*\\n((?:\\s+-\\s*.*\\n?)+)`, "m"));
    return block ? [...block[1].matchAll(/-\s*(\S+)/g)].map((x) => x[1]) : [];
  };
  return { flags: list("flags"), includes: list("includes"), negative: /^negative:/m.test(y) };
}

if (isMainThread) {
  const [dir, out, filter = "", workersArg] = process.argv.slice(2);
  const WORKERS = Number(workersArg ?? 6);
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js") && !e.name.includes("_FIXTURE") && p.includes(filter)) files.push(p);
    }
  };
  walk(join(dir, "test/language"));
  files.sort();
  const results = {};
  let next = 0;
  let done = 0;
  const started = Date.now();
  const spawn = () =>
    new Promise((resolveAll) => {
      let worker;
      let current;
      let timer;
      const start = () => {
        worker = new Worker(new URL(import.meta.url), { workerData: { dir } });
        worker.on("message", (r) => {
          clearTimeout(timer);
          results[relative(dir, current)] = r;
          step();
        });
        worker.on("error", (e) => {
          clearTimeout(timer);
          // A message the worker sent before it died is not the next test's.
          worker.removeAllListeners();
          results[relative(dir, current)] = { status: "crash", msg: String(e?.message ?? e).slice(0, 300) };
          start();
          step();
        });
      };
      const step = () => {
        if (++done > 0 && done % 500 === 0)
          process.stderr.write(`${done}/${files.length} ${Math.round((Date.now() - started) / 1000)}s\n`);
        dispatch();
      };
      const dispatch = () => {
        if (next >= files.length) {
          worker.terminate();
          resolveAll();
          return;
        }
        current = files[next++];
        timer = setTimeout(() => {
          results[relative(dir, current)] = { status: "timeout" };
          worker.removeAllListeners();
          worker.terminate();
          start();
          step();
        }, LIFT_TIMEOUT_MS);
        worker.postMessage(current);
      };
      start();
      done--; // the first dispatch is not a completion
      step();
    });
  await Promise.all(Array.from({ length: WORKERS }, spawn));
  // Grouped by status, and failures by their message without particulars.
  const norm = (s) =>
    String(s ?? "")
      .replace(/"[^"]*"/g, '"…"')
      .replace(/'[^']*'/g, "'…'")
      .replace(/\b\d+\b/g, "N")
      .slice(0, 160);
  const counts = {};
  const groups = {};
  for (const [file, r] of Object.entries(results)) {
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    if (r.status === "pass" || r.status === "skip" || r.status === "orig-fail") continue;
    const key = `${r.status}: ${norm(r.msg)}`;
    (groups[key] ??= []).push(file);
  }
  const byCount = Object.entries(groups)
    .sort((a, b) => b[1].length - a[1].length)
    .map(([key, fs]) => ({ key, count: fs.length, examples: fs.slice(0, 5) }));
  writeFileSync(out, JSON.stringify({ counts, groups: byCount, results }, null, 1));
  console.log(JSON.stringify(counts));
  for (const g of byCount.slice(0, 40)) console.log(String(g.count).padStart(5), g.key, "|", g.examples[0]);
  console.log(`elapsed ${Math.round((Date.now() - started) / 1000)}s`);
  // The known failures: a test that was lifted but does not pass (skipped and failing-as-written
  // tests are not the lifter's). Only a full run (no filter) writes or checks them.
  const knownFile = new URL("./test262-known.json", import.meta.url);
  const failing = Object.entries(results)
    .filter(([, r]) => !["pass", "pass-opaque", "skip", "orig-fail"].includes(r.status))
    .map(([f]) => f)
    .sort();
  const mode = process.env.TEST262_KNOWN;
  if (mode !== undefined && filter !== "") throw new Error("TEST262_KNOWN needs a full run (no filter)");
  if (mode === "write") {
    const { execFileSync } = await import("node:child_process");
    const commit = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    writeFileSync(knownFile, `${JSON.stringify({ test262: commit, counts, failing }, null, 1)}\n`);
    console.log(`wrote ${failing.length} known failures at test262 ${commit}`);
  } else if (mode === "check") {
    const known = JSON.parse(readFileSync(knownFile, "utf8"));
    const allowed = new Set(known.failing);
    const regressed = failing.filter((f) => !allowed.has(f));
    const fixed = known.failing.filter((f) => results[f]?.status === "pass");
    console.log(`known failures ${allowed.size}; now passing ${fixed.length}; regressed ${regressed.length}`);
    for (const f of regressed.slice(0, 50)) console.log(`  REGRESSED ${f}: ${results[f].status} ${results[f].msg ?? ""}`);
    if (regressed.length > 0) process.exit(1);
  }
} else {
  const { dir } = workerData;
  // A realm's promise rejected after its test ended (a dynamic import, which a realm cannot do here)
  // is that test's, not the worker's: it must not end the worker under a later test.
  process.on("unhandledRejection", () => {});
  const { liftAtom, emitTypeScript } = await import("@yakcc/duc");
  // The probes' runnable form, from its source, so the runtime it inlines is the one the tests use.
  const runnableSrc = readFileSync(new URL("../src/__fixtures__/runnable.ts", import.meta.url), "utf8");
  const { runnable } = await import(
    `data:text/javascript,${encodeURIComponent(
      ts.transpileModule(runnableSrc, { compilerOptions: { target: 99, module: 99 } }).outputText,
    )}`
  );
  const harnessCache = new Map();
  const harness = (name) => {
    let t = harnessCache.get(name);
    if (t === undefined) harnessCache.set(name, (t = readFileSync(join(dir, "harness", name), "utf8")));
    return t;
  };
  const opaque = (g) =>
    g.nodes.flatMap((n) => [
      ...(/#[0-9a-f]{16}$/.test(n.label ?? "") ? [n.label] : []),
      ...(n.closure !== undefined ? opaque(n.closure) : []),
    ]);
  /** The script's outcome in a fresh realm: "pass", or what it threw. */
  const run = (prelude, code) => {
    const ctx = vm.createContext({}, { microtaskMode: "afterEvaluate" });
    try {
      vm.runInContext(`${prelude}\n${code}\nf();`, ctx, { timeout: RUN_TIMEOUT_MS });
      return { ok: true };
    } catch (e) {
      const name = e?.constructor?.name ?? typeof e;
      return { ok: false, msg: `${name}: ${String(e?.message ?? e).split("\n")[0].slice(0, 200)}` };
    }
  };
  parentPort.on("message", (file) => {
    const text = readFileSync(file, "utf8");
    const m = meta(text);
    if (
      m.negative ||
      m.flags.some((f) =>
        ["module", "async", "raw", "noStrict", "CanBlockIsTrue"].includes(f),
      )
    ) {
      parentPort.postMessage({ status: "skip" });
      return;
    }
    const prelude = ["assert.js", "sta.js", ...m.includes].map(harness).join("\n");
    const source = `export function f() {\n"use strict";\n${text}\n}`;
    const orig = run(prelude, source.replace(/^export /, ""));
    if (!orig.ok) {
      parentPort.postMessage({ status: "orig-fail", msg: orig.msg });
      return;
    }
    let g;
    try {
      g = liftAtom(source);
    } catch (e) {
      parentPort.postMessage({ status: "lift-error", msg: String(e?.message ?? e).split("\n")[0].slice(0, 200) });
      return;
    }
    const op = opaque(g);
    let emitted;
    try {
      emitted = runnable(emitTypeScript(g));
    } catch (e) {
      parentPort.postMessage({ status: "emit-error", msg: String(e?.message ?? e).split("\n")[0].slice(0, 200) });
      return;
    }
    let js;
    try {
      // As a module, so nothing is added (CommonJS output would make the script strict).
      js = ts.transpileModule(emitted, { compilerOptions: { target: 99, module: 99 } }).outputText;
      if (/^\s*(import|export)\b/m.test(js)) throw new Error("emitted code imports or exports");
    } catch (e) {
      parentPort.postMessage({ status: "emit-error", msg: `transpile: ${String(e?.message ?? e).slice(0, 200)}` });
      return;
    }
    // The graph's meaning is strict mode's: the directive opens f's body, after the harness.
    if (!/^function f\(\) \{$/m.test(js)) {
      parentPort.postMessage({ status: "emit-error", msg: "no function f() { in the emitted code" });
      return;
    }
    const lifted = run(prelude, js.replace(/^function f\(\) \{$/m, 'function f() {\n"use strict";'));
    if (lifted.ok) parentPort.postMessage({ status: op.length === 0 ? "pass" : "pass-opaque" });
    else parentPort.postMessage({ status: "mismatch", msg: lifted.msg, opaque: op.length });
  });
}
