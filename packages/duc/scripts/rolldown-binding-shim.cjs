// SPDX-License-Identifier: Apache-2.0
/**
 * vitest with rolldown's transform and parser raised from their Rust (#1517): a maintainer check that
 * CI never runs. Preloaded with `--require`, it wraps rolldown's native addon as vite loads it: the
 * transform vitest makes (vite's `transformWithOxc`) and the parse (`parseAst`/`parseAstAsync`) call
 * `transform-one`, the driver `rolldown-transform-check.ts` links from the raised C, instead of the
 * addon's Rust. Every other call into the addon still runs natively, and each is logged, so the log
 * is the measure of what of rolldown is left to raise.
 *
 *   YK_ROLLDOWN_ONE=<work>/transform-one YK_ROLLDOWN_LOG=calls.txt \
 *   NODE_OPTIONS="--require packages/duc/scripts/rolldown-binding-shim.cjs" \
 *   npx vitest run --configLoader runner <files>
 *
 * - `YK_ROLLDOWN_ONE`: the driver (required).
 * - `YK_ROLLDOWN_LOG`: a file each call is appended to: `shaved-transform`, `shaved-parse`, a call
 *   the entries do not cover (`native-transform` with its options, `native-parse`), an error the
 *   addon then answers (`error-*`), or any other function, class or built-in plugin hook of the addon
 *   (`call`, `new`, `method`).
 * - `YK_ROLLDOWN_VERIFY=1`: each raised call is also made natively and compared (`MISMATCH-*`).
 *
 * `--configLoader runner` loads vitest's config through vite's module runner, so through the same
 * transform, rather than bundling it with rolldown's bundler.
 */
const Module = require("node:module");
const { spawnSync } = require("node:child_process");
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
        const o = Reflect.construct(t, a, nt);
        const plugin = k === "BindingCallableBuiltinPlugin" ? a[0]?.__name : undefined;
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

  w.enhancedTransformSync = (filename, code, options, cache, pnp) => {
    if (
      !vitestOptions(options) ||
      (options.lang !== undefined && options.lang !== langOf(filename))
    ) {
      note(`native-transform ${filename} ${JSON.stringify(options)}`);
      return native.enhancedTransformSync(filename, code, options, cache, pnp);
    }
    const r = one(["vite", filename], code);
    if (r.status !== 0) {
      note(`error-transform ${filename} status ${r.status}`);
      return native.enhancedTransformSync(filename, code, options, cache, pnp);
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
      const n = native.enhancedTransformSync(filename, code, options, cache, pnp);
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
