// SPDX-License-Identifier: Apache-2.0
// Computes set 6's cases from draw.mjs and writes them as JSON (tasks.mjs holds this output, as written at
// the freeze). A fit case's answer is the served module's own, the module called as `solve` with the task's
// arguments, run in the module's realm with B12's tagged-value codec; a none case's answer is the reference
// solution's. Each spec ends with its first four cases as examples (the steward, #1667 12-28 21:50: "specs
// with four cases each and hidden tests"); every case is a hidden test. A none task's `near` module is run
// on the input it names and must answer differently from the need.
//   node bench/B31-held-out-6/harness/gen.mjs <registry.sqlite> <out.json>
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");
const [REGISTRY, OUT] = process.argv.slice(2);
process.env.YAKCC_REGISTRY_PATH = REGISTRY;
process.env.YAKCC_AIRGAP = "1";
const { defaultModuleDeps } = await import(
  pathToFileURL(join(repo, "packages/mcp-registry/dist/tools/modules.js")).href
);
const { transpile } = await import(
  pathToFileURL(join(repo, "bench/B11-reuse-economics/harness/lib.mjs")).href
);
const { bareContext, taggedEqual } = await import(
  pathToFileURL(join(repo, "bench/B12-need-to-code/harness/sandbox.mjs")).href
);
const { fit, none } = await import(pathToFileURL(join(here, "draw.mjs")).href);
const index = await defaultModuleDeps.loadIndex(undefined);
const GLOBALS = ["URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"];

/** A context running `source` (TypeScript) with `solve` exported; null for a module the index lacks. */
async function moduleSolver(id) {
  const entry = index.entries.find((e) => e.id === id);
  if (!entry) throw new Error(`no ${id} in the index`);
  const bundle = await defaultModuleDeps.loadBundle(entry, undefined, "ts");
  return solver(
    `${bundle}\nexport function solve(...a: any[]) { return (${entry.name} as any)(...a); }\n`,
  );
}
function solver(source) {
  const ctx = bareContext();
  for (const g of GLOBALS) ctx[g] = globalThis[g];
  vm.runInContext(
    `(function(){ var module = { exports: {} }; var exports = module.exports; ${transpile(source)}\n; globalThis.__solve = module.exports.solve; })()`,
    ctx,
  );
  return (args) => {
    ctx.__a = JSON.stringify(args);
    return JSON.parse(
      vm.runInContext(
        "JSON.stringify((function(){ try { return { ok: true, v: __enc(__solve.apply(undefined, __dec(JSON.parse(__a)))) }; } catch (e) { return { ok: false, e: String(e && e.message) }; } })())",
        ctx,
        { timeout: 5000 },
      ),
    );
  };
}

/** A tagged value written as a JavaScript literal, for the spec's examples. */
function literal(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(literal).join(", ")}]`;
  if (v.$type === "undefined") return "undefined";
  if ("$bytes" in v) return `new Uint8Array([${v.$bytes.join(", ")}])`;
  if ("$bigint" in v) return `${v.$bigint}n`;
  const keys = Object.keys(v);
  if (keys.length === 0) return "{}";
  return `{ ${keys.map((k) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${literal(v[k])}`).join(", ")} }`;
}
function withExamples(spec, cases) {
  const lines = cases.slice(0, 4).map((c) => {
    const call = `solve(${c.args.map(literal).join(", ")})`;
    return c.throws ? `- \`${call}\` throws` : `- \`${call}\` returns \`${literal(c.returns)}\``;
  });
  return `${spec}\n\nExamples:\n${lines.join("\n")}`;
}

const out = [];
for (const t of fit) {
  const run = await moduleSolver(t.lib.id);
  const cases = t.inputs.map((args, i) => {
    const r = run(args);
    const wantThrow = (t.throws ?? []).includes(i);
    if (wantThrow) {
      if (r.ok) throw new Error(`${t.id}: expected a throw for ${JSON.stringify(args)}`);
      return { args, throws: true };
    }
    if (!r.ok) throw new Error(`${t.id}: threw ${r.e} for ${JSON.stringify(args)}`);
    return { args, returns: r.v };
  });
  for (const id of t.equivalent ?? []) {
    const e = await moduleSolver(id);
    for (const c of cases) {
      const r = e(c.args);
      if (c.throws ? r.ok : !r.ok || !taggedEqual(r.v, c.returns))
        throw new Error(`${t.id}: equivalent ${id} disagrees on ${JSON.stringify(c.args)}`);
    }
  }
  out.push({
    id: t.id,
    class: "fit",
    shape: t.shape,
    size: t.size,
    hand: t.hand,
    ...(t.equivalent ? { equivalent: t.equivalent } : {}),
    lib: t.lib,
    spec: withExamples(t.spec, cases),
    referenceGlue: `export function solve(...a: any[]) { return (lib.${t.lib.name} as any)(...a); }`,
    cases,
  });
}
for (const t of none) {
  const run = solver(t.referenceScratch);
  const cases = t.inputs.map((args) => {
    const r = run(args);
    if (!r.ok) throw new Error(`${t.id}: the reference threw ${r.e} for ${JSON.stringify(args)}`);
    return { args, returns: r.v };
  });
  if (t.near) {
    const shown = cases.slice(0, 4).find((c) => taggedEqual(c.args, t.near.differs));
    if (!shown) throw new Error(`${t.id}: the near input is not among the spec's four examples`);
    for (const id of [t.near.id, ...(t.near.also ?? [])]) {
      const r = (await moduleSolver(id))(t.near.differs);
      if (r.ok && taggedEqual(r.v, shown.returns))
        throw new Error(
          `${t.id}: near module ${id} answers the need on ${JSON.stringify(t.near.differs)}`,
        );
    }
  }
  out.push({
    id: t.id,
    class: "none",
    size: t.size,
    ...(t.near ? { near: t.near } : {}),
    spec: withExamples(t.spec, cases),
    referenceScratch: t.referenceScratch,
    cases,
  });
}
writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);
console.log(out.map((t) => `${t.class} ${t.id} ${t.cases.length} cases`).join("\n"));
