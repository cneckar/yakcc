#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// fetch-is-emit.mjs: for every root of the pinned pack, what `yakcc_get_module` writes is what
// `yakcc emit <root> --target ts --strict` writes (the steward, #2348 12-25 23:40). The ship gate's
// `fetch-is-emit` step checks two pinned roots on every pull request; the nightly runs this over
// all of `seeded.json`, so a divergence anywhere in the pack is a red nightly.
//
// The two texts are compared byte for byte, apart from emit's provenance header (its leading
// comment lines and the blank line after them) and trailing whitespace. Both write the root
// `export`ed where it is declared (the steward, #2348 12-26 13:20).
// A root emit refuses because it would not lift back must be refused by the fetch too (error
// `refused`), never written raw. A root `tsc --strict` refuses is fetched with its types unchecked
// (`written: types-unchecked`), and one whose readable text is not made within the fetch's budget
// as the emitter's text (`written: emitter`): the fetch's ladder (the steward, #1667 12-26 17:45).
// Those two are counted, not compared, and on the pinned pack both counts are expected to be 0:
// the budget here is an hour (YAKCC_READABLE_BUDGET_MS), so every root's readable text is made.
//
// Usage: node bench/starter-pack/fetch-is-emit.mjs --project <dir> [--cli <bin.js>] [--jobs 4] [--floor-only]
//   --project     a project `yakcc init` seeded with the pinned pack
//   --cli         the CLI to run (default: this checkout's packages/cli/dist/bin.js)
//   --jobs        emits run at once (default: min(4, available parallelism))
//   --floor-only  check every root's floor and stop: no emits, no fetches. pr-ci's `starter-pack-floor`
//                 runs this on a pull request that changes the emitter, the lift or the readable
//                 passes (the steward, #1667 01-01 03:58: cneckar/yakcc#2912 took 17 roots' floor
//                 and only the nightly saw it).
// Every root must also have its floor (the steward, #1667 12-27 06:45): the fetch's rung 3, the
// emitter's own text checked to lift back (emitterFetchText), so a fetch on the pack is never
// `ready: false` whatever its budget. It is checked in this process, against the project's
// registry, with this checkout's packages, as the fetch's emittedRoot makes it.
// The one strict check (strict-fallback.mjs, the steward, #1667 12-28 19:45): a root whose strict
// text is a fallback is counted, and the roots that fall back must be the ones recorded there.
// A machine-shaped text's fetch carries one header line above it (criterion 6b, the steward, #1667 14:26
// UTC 12-31; #2897): the fetch must write exactly emit's text under exactly that line when `textShape` calls
// emit's own text machine-shaped, and emit's text alone when it does not.
// Exits 1 when any root differs, either count is not 0, any root lacks its floor, or the strict
// fallbacks are not the recorded ones.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { EXPECTED_STRICT_FALLBACKS, strictFallback } from "./strict-fallback.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const { values } = parseArgs({
  options: {
    project: { type: "string" },
    cli: { type: "string", default: join(REPO, "packages", "cli", "dist", "bin.js") },
    jobs: { type: "string" },
    "floor-only": { type: "boolean", default: false },
  },
});
if (values.project === undefined) {
  console.error("usage: fetch-is-emit.mjs --project <dir> [--cli <bin.js>] [--jobs n]");
  process.exit(2);
}
const project = resolve(values.project);
const cli = resolve(values.cli);
const jobs = Number(values.jobs ?? Math.min(4, availableParallelism()));
// The fetch's budget is set past the readable passes' time: this compares every root's text, and
// how fast a fetch answers is the ship gate's `fetch-within-budget`. At the default 15 s, a root
// whose text the pinned seed does not hold (a build whose READABLE_VERSION moved since the pin, as
// #2693 did at 21:00 UTC 12-26) answers with the emitter's text, which is counted, not compared.
const env = {
  YAKCC_READABLE_BUDGET_MS: "3600000",
  ...process.env,
  YAKCC_AIRGAP: "1",
  YAKCC_TELEMETRY_DISABLED: "1",
};
const roots = JSON.parse(readFileSync(join(HERE, "seeded.json"), "utf8")).roots;

/** The module id a fetch takes: the package with its version, then the root's path in it. */
function moduleId(r) {
  const name = r.package.slice(0, r.package.lastIndexOf("@"));
  return `${r.package}/${r.root.slice(name.length + 1)}`;
}

/** Emit's text without what only emit writes: its header, trailing space. */
function emittedBody(text) {
  return text.replace(/^(\/\/.*\n)+\n?/, "").trimEnd();
}

function run(args) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [cli, ...args], { cwd: project, env });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      out += d;
    });
    const timer = setTimeout(() => p.kill("SIGKILL"), 600_000);
    p.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? -1, out });
    });
  });
}

const work = join(project, "fetch-is-emit");
mkdirSync(work, { recursive: true });

// The floor of each root: null where the emitter's text lifts back, else why not.
const floors = await (async () => {
  // This checkout's packages, as built (the CLI the nightly runs is built from them).
  const load = (name) =>
    import(pathToFileURL(join(REPO, "packages", name, "dist", "index.js")).href);
  const { openRegistry } = await load("registry");
  const { collectClosure, resolveGraphRoot } = await load("compile");
  const { emitClosure, emitterFetchText, storedFunctions } = await load("duc");
  const registry = await openRegistry(join(project, ".yakcc", "registry.sqlite"));
  const out = [];
  for (const r of roots) {
    try {
      const closure = await collectClosure(registry, [
        await resolveGraphRoot(registry, moduleId(r)),
      ]);
      const fn = r.root.slice(r.root.lastIndexOf("#") + 1);
      const [lowered] = emitClosure(closure, "ts", { name: fn });
      emitterFetchText(lowered.contents, storedFunctions(lowered.from ?? closure));
      out.push(null);
    } catch (e) {
      out.push(String(e?.message ?? e).split("\n")[0]);
    }
  }
  return out;
})();

if (values["floor-only"]) {
  const missing = roots.flatMap((r, i) =>
    floors[i] === null ? [] : [`  no floor: ${r.root}: ${floors[i]}`],
  );
  console.log(
    `fetch-is-emit --floor-only: ${roots.length - missing.length} of ${roots.length} roots have their floor (the emitter's text lifts back; expected all)`,
  );
  for (const m of missing) console.log(m);
  process.exit(missing.length === 0 ? 0 : 1);
}

// Emits, `jobs` at a time.
const emitted = new Array(roots.length);
let next = 0;
await Promise.all(
  Array.from({ length: jobs }, async () => {
    while (next < roots.length) {
      const i = next++;
      const out = join(work, `emit-${i}`);
      const r = await run(["emit", roots[i].root, "--target", "ts", "--strict", "-o", out]);
      emitted[i] =
        r.code === 0
          ? {
              text: emittedBody(readFileSync(join(out, "closure.ts"), "utf8")),
              fallback: strictFallback(r.out),
            }
          : {
              refused: /\brefused: /.test(r.out),
              strict: /tsc --strict refuses/.test(r.out),
              said: r.out.trim().split("\n").pop() ?? "",
            };
    }
  }),
);

// Fetches, through one MCP server, as a session makes them.
const server = spawn(process.execPath, [cli, "mcp"], { cwd: project, env });
let buf = "";
const waits = new Map();
let rid = 0;
server.stdout.on("data", (d) => {
  buf += d;
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    try {
      const m = JSON.parse(line);
      waits.get(m.id)?.(m);
    } catch {}
  }
});
const request = (method, params) =>
  new Promise((done) => {
    const n = ++rid;
    waits.set(n, done);
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`);
  });
await request("initialize", {
  protocolVersion: "2024-11-05",
  capabilities: {},
  clientInfo: { name: "fetch-is-emit", version: "1" },
});
server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

// The header a fetch writes above a text (#2897): one line for a machine-shaped text, else nothing.
const { machineShapedLine, textShape } = await import(
  pathToFileURL(join(REPO, "packages", "mcp-registry", "dist", "tools", "text-shape.js")).href
);
const header = (text, name) => {
  const line = machineShapedLine(textShape(text, name));
  return line !== undefined ? `// ${line}\n` : "";
};

const rows = [];
for (const [i, r] of roots.entries()) {
  const into = `fetch-is-emit/fetch-${i}.ts`;
  writeFileSync(join(project, into), "");
  const m = await request("tools/call", {
    name: "yakcc_get_module",
    arguments: { id: moduleId(r), into },
  });
  let answer = {};
  try {
    answer = JSON.parse(m.result?.content?.map((c) => c.text ?? "").join("") || "{}");
  } catch {}
  const fetched = readFileSync(join(project, into), "utf8").trimEnd();
  const e = emitted[i];
  const same =
    e.text !== undefined
      ? answer.error === undefined &&
        answer.ready !== false &&
        (answer.written !== "readable" ||
          fetched === `${header(e.text, r.root.slice(r.root.lastIndexOf("#") + 1))}${e.text}`)
      : e.strict
        ? answer.written === "types-unchecked"
        : e.refused && answer.error === "refused";
  rows.push({
    root: r.root,
    same,
    ...(floors[i] !== null ? { floor: floors[i] } : {}),
    ...(answer.written !== undefined ? { written: answer.written } : {}),
    ...(e.fallback !== undefined ? { strictFallback: e.fallback } : {}),
    ...(e.text !== undefined
      ? {
          emitLines: e.text.split("\n").length,
          fetchLines: fetched.split("\n").length,
          ...(header(e.text, r.root.slice(r.root.lastIndexOf("#") + 1))
            ? { machineShaped: true }
            : {}),
        }
      : { emit: e.refused ? "refused" : `failed: ${e.said}` }),
    ...(answer.error !== undefined ? { fetch: `${answer.error}: ${answer.message}` } : {}),
    // Not ready is not written: a difference, never a pass (the fetch's ladder, rung 3).
    ...(answer.ready === false ? { fetch: `not ready (${answer.retryAfterSeconds} s)` } : {}),
  });
}
server.kill();

const differ = rows.filter((r) => !r.same);
const wrote = (w) => rows.filter((r) => r.written === w);
const degraded = [...wrote("types-unchecked"), ...wrote("emitter")];
writeFileSync(join(work, "result.json"), `${JSON.stringify({ roots: rows }, null, 2)}\n`);
console.log(`fetch-is-emit: ${rows.length - differ.length} of ${rows.length} roots the same`);
console.log(
  `fetch-is-emit: written types-unchecked ${wrote("types-unchecked").length}, emitter ${wrote("emitter").length} (expected 0 and 0)`,
);
for (const d of differ) console.log(`  differs: ${JSON.stringify(d)}`);
for (const d of degraded) console.log(`  ${d.written}: ${d.root}`);
// The one strict check (strict-fallback.mjs): a fallback is a strict refusal; the roots that fall
// back must be the ones recorded, and the count is said whatever it is.
const fellBack = rows.filter((r) => r.strictFallback !== undefined).map((r) => r.root);
const unexpected = fellBack.filter((r) => !EXPECTED_STRICT_FALLBACKS.includes(r));
const recovered = EXPECTED_STRICT_FALLBACKS.filter((r) => !fellBack.includes(r));
console.log(
  `fetch-is-emit: strict fallbacks ${fellBack.length} of ${rows.length} (recorded ${EXPECTED_STRICT_FALLBACKS.length}; the bar is 0)`,
);
for (const r of rows.filter((x) => x.strictFallback !== undefined))
  console.log(
    `  ${EXPECTED_STRICT_FALLBACKS.includes(r.root) ? "recorded" : "NEW"}: ${r.root}: ${r.strictFallback}`,
  );
for (const r of recovered) console.log(`  no longer falls back (take it off the record): ${r}`);
const floorless = rows.filter((r) => r.floor !== undefined);
console.log(
  `fetch-is-emit: ${rows.length - floorless.length} of ${rows.length} roots have their floor (the emitter's text lifts back; expected all)`,
);
for (const f of floorless) console.log(`  no floor: ${f.root}: ${f.floor}`);
process.exit(
  differ.length === 0 &&
    degraded.length === 0 &&
    floorless.length === 0 &&
    unexpected.length === 0 &&
    recovered.length === 0
    ? 0
    : 1,
);
