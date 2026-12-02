// SPDX-License-Identifier: Apache-2.0
/**
 * vitest with rolldown raised from its Rust (#1517): a maintainer check that CI never runs.
 * Preloaded with `--require`, it wraps rolldown's native addon as vite loads it, and answers from the
 * drivers `rolldown-transform-check.ts` links from the raised C instead of the addon's Rust:
 * - the transform vitest makes (vite's `transformWithOxc`) and the parse (`parseAst`/`parseAstAsync`),
 *   by `transform-one`;
 * - vite 8's built-in plugins (`builtin:vite-resolve`, `builtin:oxc-runtime`, `builtin:vite-json`,
 *   `builtin:vite-wasm-fallback`), which resolve, load and transform every module, and a transform
 *   with other options (vitest's config), by `plugins-lines` (rolldown-builtin-plugins.rs).
 * Every other call into the addon still runs natively, and each is logged, so the log is the measure
 * of what of rolldown is left to raise.
 *
 *   YK_ROLLDOWN_ONE=<work>/transform-one YK_ROLLDOWN_PLUGINS=<work>/plugins-lines \
 *   YK_ROLLDOWN_LOG=calls.txt NODE_OPTIONS="--require packages/duc/scripts/rolldown-binding-shim.cjs" \
 *   npx vitest run --configLoader runner <files>
 *
 * - `YK_ROLLDOWN_ONE`: the transform's and parser's driver (required).
 * - `YK_ROLLDOWN_PLUGINS`: the built-in plugins' driver; without it, those run natively.
 * - `YK_ROLLDOWN_LOG`: a file each call is appended to: `shaved-transform`, `shaved-parse`,
 *   `raised-call` (a built-in plugin's hook), a call the drivers do not cover (`native-transform` with
 *   its options, `native-parse`), an error the addon then answers (`error-*`), `skipped` (tracing's
 *   setup), or any other function, class or hook of the addon (`call`, `new`, `method`).
 * - `YK_ROLLDOWN_VERIFY=1`: each raised call is also made natively and compared (`MISMATCH-*`).
 *
 * `--configLoader runner` loads vitest's config through vite's module runner, so through the same
 * transform, rather than bundling it with rolldown's bundler.
 */
const Module = require("node:module");
const { spawn, spawnSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");

const ONE = process.env.YK_ROLLDOWN_ONE;
const VERIFY = process.env.YK_ROLLDOWN_VERIFY === "1";
const LOG = process.env.YK_ROLLDOWN_LOG;
if (ONE === undefined) throw new Error("rolldown-binding-shim: YK_ROLLDOWN_ONE names no driver");

const note = (s) => {
  if (LOG) appendFileSync(LOG, `${process.pid} ${s}\n`);
};
/** The options vite's `transformWithOxc` passes for vitest, which `yk_transform_vite` fixes. */
const vitestOptions = (o) =>
  o !== undefined &&
  o !== null &&
  o.sourcemap === true &&
  o.target === "node18" &&
  o.jsx !== undefined &&
  o.jsx.development === true &&
  Object.keys(o.jsx).length === 1 &&
  Object.keys(o).every(
    (k) => ["lang", "sourcemap", "target", "jsx"].includes(k) || o[k] === undefined,
  );
const langOf = (f) => {
  const ext = (f.match(/\.([^./]+)$/) || [])[1] || "";
  return ext === "cjs" || ext === "mjs" ? "js" : ext === "cts" || ext === "mts" ? "ts" : ext;
};
const one = (args, input) => spawnSync(ONE, args, { input, maxBuffer: 1 << 30 });

// vite 8's built-in plugins (`BindingCallableBuiltinPlugin`), answered by `plugins-lines`, the driver
// rolldown-transform-check.ts links from the raised C of the `yk_builtin_plugin` entry: one JSON line
// per construction or hook call, one answer per line. One driver process serves the run's async
// hooks in order; `getOrder`, which vite calls synchronously, is a short run of its own.
const PLUGINS = process.env.YK_ROLLDOWN_PLUGINS;
const RAISED_PLUGINS = new Set([
  "builtin:vite-resolve",
  "builtin:vite-json",
  "builtin:vite-wasm-fallback",
  "builtin:oxc-runtime",
]);
const asJson = (x) =>
  JSON.stringify(x, (_k, v) =>
    v instanceof RegExp
      ? { regex: v.source, flags: v.flags }
      : typeof v === "function"
        ? undefined
        : v,
  );
let driver;
const pending = [];
const ask = (line) =>
  new Promise((resolve, reject) => {
    if (driver === undefined) {
      driver = spawn(PLUGINS, [], { stdio: ["pipe", "pipe", "inherit"] });
      driver.unref();
      driver.stdin.unref?.();
      driver.stdout.unref?.();
      let buf = "";
      driver.stdout.on("data", (d) => {
        buf += d.toString("utf8");
        for (let i = buf.indexOf("\n"); i !== -1; i = buf.indexOf("\n")) {
          const answer = buf.slice(0, i);
          buf = buf.slice(i + 1);
          const next = pending.shift();
          if (answer === "ERR") next?.reject(new Error("plugins-lines: error"));
          else next?.resolve(answer);
        }
        // The driver keeps the process alive only while an answer is awaited: the run ends when
        // it would without it.
        if (pending.length === 0) idle(true);
      });
    }
    if (pending.length === 0) idle(false);
    pending.push({ resolve, reject });
    driver.stdin.write(`${line}\n`);
  });
const idle = (yes) => {
  for (const h of [driver, driver.stdin, driver.stdout]) {
    if (yes) h.unref?.();
    else h.ref?.();
  }
};
/** A transform with options other than vitest's, by the driver's `transform` line; or undefined. */
function generalTransform(filename, code, options) {
  const r = spawnSync(PLUGINS, [], {
    input: `${JSON.stringify({ kind: "transform", filename, code, options })}\n`,
    maxBuffer: 1 << 30,
  });
  const answer = r.stdout.toString("utf8").split("\n")[0];
  if (r.status !== 0 || answer === undefined || answer === "ERR") return undefined;
  const { code: out, map } = JSON.parse(answer);
  note(`shaved-transform ${filename}`);
  const m = map && {
    mappings: map.mappings,
    names: map.names,
    sources: map.sources,
    version: 3,
    sourcesContent: [code],
  };
  if (m && map.file) m.file = map.file;
  return { code: out, helpersUsed: {}, errors: [], warnings: [], tsconfigFilePaths: [], map: m };
}
let pids = 0;
function raisedPlugin(plugin, options, native) {
  const pid = `p${pids++}`;
  const made = asJson({ kind: "plugin", pid, plugin, options: options ?? null });
  void ask(made);
  const orders = new Map();
  const hook =
    (name) =>
    async (...args) => {
      note(`raised-call ${plugin}.${name}`);
      const out = JSON.parse(await ask(asJson({ kind: "call", pid, hook: name, args })));
      const result = out ?? undefined;
      if (native !== undefined) {
        const want = await native[name](...args);
        if (asJson(want ?? null) !== asJson(out))
          note(`MISMATCH-plugin ${plugin}.${name} ${asJson(args).slice(0, 200)}`);
      }
      return result;
    };
  return {
    getOrder(name) {
      if (!orders.has(name)) {
        const r = spawnSync(PLUGINS, [], {
          input: `${made}\n${asJson({ kind: "call", pid, hook: "getOrder", args: [name] })}\n`,
        });
        const answer = r.stdout.toString("utf8").split("\n")[1];
        if (r.status !== 0 || answer === undefined || answer === "ERR")
          throw new Error(`plugins-lines: getOrder ${plugin}.${name}`);
        orders.set(name, JSON.parse(answer) ?? undefined);
        note(`raised-call ${plugin}.getOrder`);
        if (native !== undefined && (native.getOrder(name) ?? undefined) !== orders.get(name))
          note(`MISMATCH-plugin ${plugin}.getOrder ${name}`);
      }
      return orders.get(name);
    },
    resolveId: hook("resolveId"),
    load: hook("load"),
    transform: hook("transform"),
    // Not forwarded: vite-resolve clears its package.json cache on a watched file's change, which a
    // `vitest run` never reports.
    async watchChange() {
      note(`unforwarded ${plugin}.watchChange`);
    },
  };
}

function wrap(native) {
  const w = Object.assign({}, native);
  // Every other function and class of the addon, logged: what the run still calls natively.
  for (const [k, v] of Object.entries(native)) {
    if (typeof v !== "function") continue;
    if (!/^[A-Z]/.test(k)) {
      w[k] = function (...a) {
        note(`call ${k}`);
        return v.apply(this, a);
      };
      continue;
    }
    w[k] = new Proxy(v, {
      construct(t, a, nt) {
        const plugin = k === "BindingCallableBuiltinPlugin" ? a[0]?.__name : undefined;
        // vite's built-in plugins the driver answers: no instance of the addon's is made (but one to
        // compare with, verifying).
        if (PLUGINS !== undefined && RAISED_PLUGINS.has(plugin)) {
          note(`raised ${plugin}`);
          return raisedPlugin(
            plugin,
            a[0]?.options,
            VERIFY ? Reflect.construct(t, a, nt) : undefined,
          );
        }
        const o = Reflect.construct(t, a, nt);
        note(`new ${k}${plugin !== undefined ? ` ${plugin}` : ""}`);
        // A built-in plugin's hooks are the addon's code: each call is logged. Other instances go
        // back to the addon as they are, which must recognize them.
        if (plugin === undefined) return o;
        return new Proxy(o, {
          get(target, p) {
            const f = Reflect.get(target, p, target);
            if (typeof f !== "function") return f;
            return (...b) => {
              note(`method ${plugin}.${String(p)}`);
              return f.apply(target, b);
            };
          },
        });
      },
    });
  }

  // vite's TsconfigCache is passed to the transform, which the raised one keeps its own of: a
  // stand-in, an addon's made only if a call falls back to the addon or uses it.
  const NativeCache = native.TsconfigCache;
  class StandInCache {
    constructor(...args) {
      this.args = args;
      // biome-ignore lint/correctness/noConstructorReturn: a method of the addon's cache is forwarded.
      return new Proxy(this, {
        get(target, p) {
          if (p in target || typeof p === "symbol") return target[p];
          const n = nativeCache(target);
          const f = n[p];
          if (typeof f !== "function") return f;
          return (...b) => {
            note(`method TsconfigCache.${String(p)}`);
            return f.apply(n, b);
          };
        },
      });
    }
  }
  const nativeCache = (c) => {
    if (!(c instanceof StandInCache)) return c;
    if (c.native === undefined) {
      note("new TsconfigCache");
      c.native = new NativeCache(...c.args);
    }
    return c.native;
  };
  if (typeof NativeCache === "function") w.TsconfigCache = StandInCache;
  // Tracing's setup: it writes nothing a run reads.
  if (typeof native.initTraceSubscriber === "function")
    w.initTraceSubscriber = () => {
      note("skipped initTraceSubscriber");
    };

  w.enhancedTransformSync = (filename, code, options, cache, pnp) => {
    if (
      !vitestOptions(options) ||
      (options.lang !== undefined && options.lang !== langOf(filename))
    ) {
      // Other options (vitest's config, loaded through the module runner, has no target): the
      // driver's general transform, when there is one.
      const general = PLUGINS !== undefined ? generalTransform(filename, code, options) : undefined;
      if (general !== undefined) {
        if (VERIFY) {
          const n = native.enhancedTransformSync(filename, code, options, nativeCache(cache), pnp);
          if (n.code !== general.code || n.map?.mappings !== general.map?.mappings)
            note(`MISMATCH-transform ${filename}`);
        }
        return general;
      }
      note(`native-transform ${filename} ${JSON.stringify(options)}`);
      return native.enhancedTransformSync(filename, code, options, nativeCache(cache), pnp);
    }
    const r = one(["vite", filename], code);
    if (r.status !== 0) {
      note(`error-transform ${filename} status ${r.status}`);
      return native.enhancedTransformSync(filename, code, options, nativeCache(cache), pnp);
    }
    // The code, then the map's mappings, names, sources and file, each after a NUL.
    const [out, mappings, names, sources, file] = r.stdout.toString("utf8").split("\0");
    const map = {
      mappings,
      names: names ? names.split(",") : [],
      sources: sources ? sources.split(",") : [],
      version: 3,
      sourcesContent: [code],
    };
    if (file) map.file = file;
    const result = {
      code: out,
      helpersUsed: {},
      errors: [],
      warnings: [],
      tsconfigFilePaths: [],
      map,
    };
    note(`shaved-transform ${filename}`);
    if (VERIFY) {
      const n = native.enhancedTransformSync(filename, code, options, nativeCache(cache), pnp);
      const shape = (x) =>
        JSON.stringify({
          code: x.code,
          map: x.map && {
            mappings: x.map.mappings,
            names: x.map.names,
            sources: x.map.sources,
            version: x.map.version,
            sourcesContent: x.map.sourcesContent,
            file: x.map.file,
          },
          helpersUsed: x.helpersUsed,
          errors: x.errors.length,
          warnings: x.warnings.length,
        });
      if (shape(n) !== shape(result)) note(`MISMATCH-transform ${filename}`);
      if (JSON.stringify(n.tsconfigFilePaths) !== "[]")
        note(`MISMATCH-tsconfig-paths ${filename} ${JSON.stringify(n.tsconfigFilePaths)}`);
    }
    return result;
  };

  const parse = (filename, code, options, fallback) => {
    if (
      filename !== "file.js" ||
      options === undefined ||
      options === null ||
      options.lang !== "js" ||
      options.preserveParens !== false
    ) {
      note(`native-parse ${filename} ${JSON.stringify(options)}`);
      return fallback();
    }
    const r = one(["parse"], code);
    if (r.status !== 0) {
      note(`error-parse status ${r.status}`);
      return fallback();
    }
    // The program as the addon gives it: JSON, which rolldown's JavaScript reads.
    const program = r.stdout.toString("utf8");
    note("shaved-parse");
    if (VERIFY && native.parseSync(filename, code, options).program !== program)
      note("MISMATCH-parse");
    return { program, errors: [], comments: [], module: undefined };
  };
  w.parseSync = (filename, code, options) =>
    parse(filename, code, options, () => native.parseSync(filename, code, options));
  // parseAstAsync's call: the same parse, its result a promise.
  w.parse = (filename, code, options) =>
    Promise.resolve(parse(filename, code, options, () => native.parse(filename, code, options)));
  return w;
}

const load = Module._load;
Module._load = function (request, ...rest) {
  const m = load.call(this, request, ...rest);
  if (m && typeof m.enhancedTransformSync === "function" && typeof m.parseSync === "function") {
    note(`binding ${request}`);
    return wrap(m);
  }
  return m;
};
