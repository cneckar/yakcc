// SPDX-License-Identifier: Apache-2.0
// #2347 step 0: warm find_modules latency through the real MCP server (yakcc mcp), fresh install.
const repoRoot = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const sdk = `${repoRoot}/packages/mcp-registry/node_modules/@modelcontextprotocol/sdk/dist/esm/client/`;
const { Client } = await import(sdk + "index.js");
const { StdioClientTransport } = await import(sdk + "stdio.js");
const cwd = process.argv[2];
const t = new StdioClientTransport({ command: "yakcc", args: ["mcp"], cwd, env: { ...process.env, YAKCC_TELEMETRY: "off", YAKCC_COMMONS_URL: "http://127.0.0.1:9" } });
const c = new Client({ name: "lat", version: "0" });
await c.connect(t);
const tools = (await c.listTools()).tools;
console.log("tools", tools.length, "listed chars", JSON.stringify(tools).length);
const needs = [
  ["parse a duration string like 1h30m into milliseconds", [{ args: ["1h30m"], returns: 5400000 }, { args: ["45s"], returns: 45000 }]],
  ["validate an email address", [{ args: ["a@b.co"], returns: true }, { args: ["nope"], returns: false }]],
  ["parse CSV text with quoted fields into rows", [{ args: ['a,"b,c"\n1,2'], returns: [["a", "b,c"], ["1", "2"]] }, { args: ["x"], returns: [["x"]] }]],
  ["compute the CRC32 checksum of a string", [{ args: ["hello"], returns: 907060870 }, { args: [""], returns: 0 }]],
  ["topologically sort a dependency graph given as adjacency lists", [{ args: [{ a: ["b"], b: [] }], returns: ["b", "a"] }, { args: [{}], returns: [] }]],
  ["compare two semantic version strings", [{ args: ["1.2.3", "1.10.0"], returns: -1 }, { args: ["2.0.0", "2.0.0"], returns: 0 }]],
  ["exponential backoff delay with jitter for retry attempt n", [{ args: [0], returns: 100 }, { args: [3], returns: 800 }]],
  ["deep merge two plain objects", [{ args: [{ a: { b: 1 } }, { a: { c: 2 } }], returns: { a: { b: 1, c: 2 } } }, { args: [{}, { x: 1 }], returns: { x: 1 } }]],
];
const q = (a, p) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };
async function bench(label, mk, reps) {
  const ms = []; let last;
  for (let r = 0; r < reps; r++) for (const [need, ex] of needs) {
    const t0 = performance.now();
    last = await c.callTool({ name: "yakcc_find_modules", arguments: mk(need, ex) }, undefined, { timeout: 900000 });
    ms.push(performance.now() - t0);
  }
  const txt = last.content?.[0]?.text ?? "";
  console.log(label, "n", ms.length, "p50", q(ms, 0.5).toFixed(0), "p95", q(ms, 0.95).toFixed(0), "max", Math.max(...ms).toFixed(0), "| result chars", txt.length);
  return txt;
}
const w0 = performance.now(); await c.callTool({ name: "yakcc_find_modules", arguments: { need: "warm up" } }, undefined, { timeout: 900000 }); console.log("first call (cold) ms", (performance.now() - w0).toFixed(0));
const a = await bench("need only (retrieval)", (need) => ({ need }), 25);
const b = await bench("need + 2 examples (runs candidates)", (need, examples) => ({ need, examples }), 3);
console.log("--- sample, need only:\n" + a.slice(0, 1500));
console.log("--- sample, with examples:\n" + b.slice(0, 1500));
await c.close();
