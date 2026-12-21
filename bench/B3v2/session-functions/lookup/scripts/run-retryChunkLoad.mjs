// Row 7 (excalidraw#12868) retryChunkLoad vs npm p-retry@9.0.0 and npm async-retry@1.3.3
// (installed temporarily in /tmp/b3v2-lookup/A/npm-pretry and npm-aretry; removed after the run; script reports if absent)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let pRetry = null, asyncRetry = null;
try { pRetry = (await import("/tmp/b3v2-lookup/A/npm-pretry/node_modules/p-retry/index.js")).default; } catch {}
try { asyncRetry = require("/tmp/b3v2-lookup/A/npm-aretry/node_modules/async-retry"); } catch {}
// timers: record requested delays, fire immediately
let delays = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { delays.push(ms); return realSetTimeout(fn, 0, ...a); };
let online = true;
Object.defineProperty(globalThis, "navigator", { value: { get onLine() { return online; } }, configurable: true });
// from packages/excalidraw/components/TTDDialog/utils/mermaidError.ts @ parent
const MODULE_LOAD_ERROR = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i;
const isModuleLoadError = (error) => error instanceof Error && MODULE_LOAD_ERROR.test(error.message);
// session function
const CHUNK_LOAD_RETRY_DELAYS = [500, 1500];
const retryChunkLoad = async (load) => {
  for (let attempt = 0; ; attempt++) {
    try { return await load(); } catch (error) {
      const delay = CHUNK_LOAD_RETRY_DELAYS[attempt];
      if (delay === undefined || !isModuleLoadError(error) || !navigator.onLine) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
};
// candidate wrappers
const viaPRetry = (load) => pRetry(() => load(), { retries: 2, minTimeout: 500, factor: 3, randomize: false, // 3 lines
  shouldRetry: ({ error }) => isModuleLoadError(error) && navigator.onLine });
// async-retry rejects with retry's mainError() (the most frequent message), so the wrapper keeps the last error
const viaAsyncRetry = (load) => { // 10 lines
  let last;
  return asyncRetry(async (bail) => {
    try { return await load(); } catch (e) {
      last = e;
      if (!isModuleLoadError(e) || !navigator.onLine) { bail(e); return; }
      throw e;
    }
  }, { retries: 2, minTimeout: 500, factor: 3, randomize: false }).catch(() => { throw last; });
};
// scenarios: per-attempt outcomes; "chunk" = TypeError like the task test, "other" = mermaid parse error
const chunk = () => new TypeError("Failed to fetch dynamically imported module: http://localhost/assets/classDiagram.js");
const ff = () => new TypeError("error loading dynamically imported module: http://x/a.js");
const other = () => new Error("Parse error on line 2:");
const scenarios = [
  { name: "ok first", seq: ["ok"] },
  { name: "chunk once then ok (task test)", seq: [chunk, "ok"] },
  { name: "chunk always (task test: load error shown)", seq: [chunk, chunk, chunk, chunk] },
  { name: "chunk twice then ok", seq: [chunk, chunk, "ok"] },
  { name: "parse error", seq: [other] },
  { name: "chunk then parse error", seq: [chunk, other] },
  { name: "chunk offline", seq: [chunk, "ok"], online: false },
  { name: "firefox chunk once", seq: [ff, "ok"] },
  { name: "non-Error rejection", seq: ["str"] },
  { name: "mixed chunk messages, last differs", seq: [chunk, chunk, ff] },
  { name: "mixed chunk messages, last repeats", seq: [ff, chunk, chunk] },
  { name: "plain Error chunk msg", seq: [() => new Error("Importing a module script failed."), "ok"] },
];
const run = async (impl, sc) => {
  online = sc.online ?? true; delays = []; let calls = 0; const thrown = [];
  const load = async () => { const o = sc.seq[Math.min(calls, sc.seq.length - 1)]; calls++;
    if (o === "ok") return "lib"; if (o === "str") throw "boom"; const e = o(); thrown.push(e); throw e; };
  let out;
  try { out = { v: await impl(load) }; } catch (e) { out = { e: typeof e === "string" ? e : `${e.constructor.name}:${e.message}`, last: e === thrown[thrown.length - 1] || typeof e === "string" }; }
  return JSON.stringify({ out, calls, delays: delays.filter((d) => d > 0) });
};
const results = {};
for (const [label, impl] of [["p-retry@9.0.0", pRetry && viaPRetry], ["async-retry@1.3.3", asyncRetry && viaAsyncRetry]]) {
  if (!impl) { console.log(`${label}: not installed here (deps removed after the run; reinstall with npm i --no-save --ignore-scripts into /tmp/b3v2-lookup/A/npm-pretry or npm-aretry). Recorded run: ${label.startsWith('p-retry') ? '4/12' : '12/12'}`); continue; }
  let agree = 0;
  for (const sc of scenarios) {
    const s = await run(retryChunkLoad, sc), c = await run(impl, sc);
    if (s === c) agree++; else console.log(`${label} differs [${sc.name}]\n  session ${s}\n  cand    ${c}`);
  }
  console.log(`${label} agree ${agree}/${scenarios.length}`);
}
