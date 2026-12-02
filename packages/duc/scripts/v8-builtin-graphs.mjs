// SPDX-License-Identifier: Apache-2.0
// Write vendor/v8/torque/graphs/: the graphs V8's own compiler builds for its Torque and CSA
// built-ins, as Node v22.23.5's mksnapshot builds them (#1366, DEC-DUC-V8-BUILTIN-GRAPHS-001).
//
// A maintainer step, never run in CI. See vendor/v8/torque/README.md for building mksnapshot.
//
//   node scripts/v8-builtin-graphs.mjs <mksnapshot> <builtin>...
//
// It runs mksnapshot with --trace-turbo in a scratch directory and writes, for each named built-in
// and every built-in its graph calls (transitively), the graph after V8.TFCSAEarlyOptimization.
// Built-ins with no TurboFan graph (hand-written assembly or C++) are listed, not written.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const PHASE = "V8.TFCSAEarlyOptimization";

/** Heap addresses in a label vary from run to run; a graph keeps the names, not the addresses. */
export function stableLabel(label) {
  return label.replace(/0x[0-9a-f]{6,}\s?/g, "");
}

/**
 * The compact graph of one built-in from mksnapshot's turbo JSON: nodes in id order, each with its
 * opcode, label, the root it names (heap constants), its exact bits (float constants, as hex) and its inputs in input order, each input
 * as [node id, "v" | "e" | "c"] (value, effect, control), and the parameter count.
 */
export function compactGraph(name, turboJson) {
  const phase = turboJson.phases.find((p) => p.name === PHASE);
  if (phase === undefined) throw new Error(`${name}: no ${PHASE} phase`);
  const { nodes, edges } = phase.data;
  const inputs = new Map();
  for (const e of edges) {
    const list = inputs.get(e.target) ?? [];
    list.push(e);
    inputs.set(e.target, list);
  }
  const kind = { value: "v", effect: "e", control: "c", context: "v", "frame-state": "f" };
  const out = [...nodes]
    .sort((a, b) => a.id - b.id)
    .map((n) => {
      const ins = (inputs.get(n.id) ?? []).sort((a, b) => a.index - b.index);
      const node = { id: n.id, op: n.opcode, label: stableLabel(n.label) };
      if (n.root !== undefined) node.root = n.root;
      if (n.bits !== undefined) node.bits = n.bits;
      // A field store's label is its offset alone; its title says how the base is tagged, the
      // representation and the write barrier.
      if (n.opcode === "StoreField" || n.opcode === "LoadField") node.label = stableLabel(n.title);
      node.in = ins.map((e) => {
        const k = kind[e.type];
        if (k === undefined) throw new Error(`${name}: edge type ${e.type}`);
        return [e.source, k];
      });
      return node;
    });
  // The parameter count: Start's value outputs, Parameter[-1] (a JavaScript built-in's target)
  // through Parameter[params - 2] (the context).
  const start = nodes.find((n) => n.opcode === "Start");
  const params = Number(/(\d+) v \d+ eff \d+ ctrl out/.exec(start?.opinfo ?? "")?.[1]);
  if (!Number.isInteger(params)) throw new Error(`${name}: no Start`);
  return { builtin: name, v8: "12.4.254.21", phase: PHASE, params, nodes: out };
}

/**
 * The built-ins a compact graph calls or names: `<Code BUILTIN Name>` constants, CEntry aside, and
 * the code a new closure gets from its SharedFunctionInfo (Promise's resolving functions):
 * CompileLazy, InstantiateAsmJs and HandleApiCallOrConstruct are values the built-in stores, never
 * calls. The test binds them from Node's isolate; their own graphs run JavaScript code.
 */
const CLOSURE_CODE = new Set(["CompileLazy", "InstantiateAsmJs", "HandleApiCallOrConstruct"]);
export function calledBuiltins(graph) {
  const names = new Set();
  for (const n of graph.nodes) {
    const m = /<Code BUILTIN (\w+)>/.exec(n.label);
    if (m && !/^CEntry_/.test(m[1]) && !CLOSURE_CODE.has(m[1])) names.add(m[1]);
  }
  return [...names].sort();
}

function main() {
  const [mksnapshot, ...roots] = process.argv.slice(2);
  if (mksnapshot === undefined || roots.length === 0) {
    console.error("usage: node scripts/v8-builtin-graphs.mjs <mksnapshot> <builtin>...");
    process.exit(2);
  }
  const scratch = mkdtempSync(join(tmpdir(), "yakcc-turbo-"));
  try {
    execFileSync(
      mksnapshot,
      ["--trace-turbo", "--embedded-src", "embedded.S", "--startup-src", "snapshot.cc"],
      { cwd: scratch, stdio: "ignore" },
    );
    const traced = new Set(
      readdirSync(scratch)
        .map((f) => /^turbo-(\w+)-0\.json$/.exec(f)?.[1])
        .filter((x) => x !== undefined),
    );
    const outDir = fileURLToPath(new URL("../vendor/v8/torque/graphs/", import.meta.url));
    mkdirSync(outDir, { recursive: true });
    const seen = new Set();
    const untraced = new Set();
    const work = [...roots];
    while (work.length > 0) {
      const name = work.pop();
      if (seen.has(name)) continue;
      seen.add(name);
      if (!traced.has(name)) {
        untraced.add(name);
        continue;
      }
      const json = JSON.parse(readFileSync(join(scratch, `turbo-${name}-0.json`), "utf8"));
      const graph = compactGraph(name, json);
      writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(graph)}\n`);
      work.push(...calledBuiltins(graph));
    }
    console.log(`${seen.size - untraced.size} graphs written`);
    if (untraced.size > 0) console.log(`no TurboFan graph: ${[...untraced].sort().join(" ")}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
