// SPDX-License-Identifier: Apache-2.0
// #2347 change 1: yakcc_lookup through the real server, compact surface, run and fast arms.
const repoRoot = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const sdk = `${repoRoot}/packages/mcp-registry/node_modules/@modelcontextprotocol/sdk/dist/esm/client/`;
const { Client } = await import(sdk + "index.js");
const { StdioClientTransport } = await import(sdk + "stdio.js");
const [cwd, mode, reps = "3"] = process.argv.slice(2);
const t = new StdioClientTransport({ command: "yakcc", args: ["mcp", "--tools", "compact"], cwd,
  env: { ...process.env, YAKCC_TELEMETRY: "off", YAKCC_COMMONS_URL: "http://127.0.0.1:9", YAKCC_LOOKUP_MODE: mode } });
const c = new Client({ name: "lk", version: "0" });
await c.connect(t);
const tools = (await c.listTools()).tools;
console.log("mode", mode, "tools", tools.map((x) => x.name).join(","), "listed chars", JSON.stringify(tools).length);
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
await c.callTool({ name: "yakcc_lookup", arguments: { need: "warm up" } }, undefined, { timeout: 900000 });
const ms = []; const sizes = []; let sample = "";
for (let r = 0; r < Number(reps); r++) for (const [need, examples] of needs) {
  const t0 = performance.now();
  const res = await c.callTool({ name: "yakcc_lookup", arguments: { need, examples } }, undefined, { timeout: 900000 });
  ms.push(performance.now() - t0);
  const txt = res.content?.[0]?.text ?? ""; sizes.push(txt.length); if (!sample) sample = txt;
}
console.log("n", ms.length, "p50", q(ms, 0.5).toFixed(0), "p95", q(ms, 0.95).toFixed(0), "max", Math.max(...ms).toFixed(0), "chars p50", q(sizes, 0.5), "max", Math.max(...sizes));
console.log("--- sample:\n" + sample);
await c.close();
