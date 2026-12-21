// SPDX-License-Identifier: Apache-2.0
//
// bench/load-purity-census/uses.mjs
//
// One call per held-out package, shaped like its use (the steward, #2128, 12:57 UTC 2026-12-21),
// written once before the rerun and not changed to make a package pass. check.mjs --path runs it on
// the package's entry and on the emitted entry: the same value (or the same transformed output) is
// "runs the same"; the same thrown error on both sides is only "same on a thrown error".
//
// `use(entry, ctx)`: `entry` is what the package's entry gives (its default export where it has
// one); `ctx.require` loads the packages `needs` names (installed beside it, pinned), `ctx.dir` is a
// scratch directory. It returns plain data.

import { mkdirSync, writeFileSync } from "node:fs";
import Module from "node:module";
import { join } from "node:path";

/** A Babel 6 transform of `code` with `options`, through babel-core 6: its output code. */
const babel6 = (ctx, code, options) =>
  ctx.require("babel-core").transform(code, { babelrc: false, ...options }).code;

/** A webpack loader context, as webpack gives one, for `resource`; the loader's result. */
const runLoader = (loader, ctx, resource, source, options = {}) =>
  new Promise((resolveResult, reject) => {
    let settled = false;
    const done = (err, out) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolveResult(String(out));
    };
    const context = {
      resourcePath: resource,
      resource,
      rootContext: ctx.dir,
      context: ctx.dir,
      mode: "production",
      sourceMap: false,
      webpack: true,
      getOptions: () => options,
      async: () => done,
      callback: done,
      cacheable() {},
      addDependency() {},
      addContextDependency() {},
      addMissingDependency() {},
      emitWarning() {},
      emitError() {},
      getLogger: () => ({ warn() {}, log() {}, debug() {}, info() {}, error() {} }),
      getResolve: () => async (_context, request) => {
        throw new Error(`no module ${request}`);
      },
      fs: undefined,
    };
    try {
      const r = loader.call(context, source);
      // An async loader's promise settles when it is done; its result is the callback's.
      if (r !== null && typeof r?.then === "function") r.then(undefined, done);
      else if (r !== undefined) done(null, r);
    } catch (err) {
      done(err);
    }
  });

/** A stub webpack compiler: the hooks a plugin taps, recorded. */
const stubCompiler = (outputPath) => {
  const taps = [];
  const hook = (name) => ({
    tap: (who) => taps.push(`${name}.tap(${typeof who === "string" ? who : who?.name})`),
    tapAsync: (who) => taps.push(`${name}.tapAsync(${typeof who === "string" ? who : who?.name})`),
    tapPromise: (who) =>
      taps.push(`${name}.tapPromise(${typeof who === "string" ? who : who?.name})`),
  });
  const hooks = new Proxy({}, { get: (_t, name) => hook(String(name)) });
  return { taps, compiler: { options: { output: { path: outputPath } }, hooks, outputPath } };
};

export const USES = {
  "babel-preset-es2015": {
    needs: ["babel-core@6.26.3"],
    use: (preset, ctx) =>
      babel6(ctx, "const f = (a, ...b) => [a, ...b];\nclass A { m() { return `x${f(1)}`; } }", {
        presets: [preset],
      }),
  },
  "babel-preset-react": {
    needs: ["babel-core@6.26.3"],
    use: (preset, ctx) =>
      babel6(ctx, 'const e = <div className="a">{x}</div>;', { presets: [preset] }),
  },
  "babel-preset-stage-0": {
    needs: ["babel-core@6.26.3"],
    use: (preset, ctx) =>
      babel6(ctx, "const o = { ...a, b };\nclass C { x = 1; }\nconst g = obj::fn;", {
        presets: [preset],
      }),
  },
  "babel-preset-stage-2": {
    needs: ["babel-core@6.26.3"],
    use: (preset, ctx) =>
      babel6(ctx, "class C { static y = 2; }\nconst { a, ...r } = o;", { presets: [preset] }),
  },
  "babel-preset-env": {
    needs: ["babel-core@6.26.3"],
    use: (preset, ctx) =>
      babel6(ctx, "const f = (a = 1) => a ** 2;", {
        presets: [[preset, { targets: { node: "4" } }]],
      }),
  },
  "babel-plugin-transform-runtime": {
    needs: ["babel-core@6.26.3"],
    use: (plugin, ctx) =>
      babel6(ctx, 'const p = Promise.resolve(Symbol("x"));', { plugins: [plugin] }),
  },
  "babel-plugin-transform-object-rest-spread": {
    needs: ["babel-core@6.26.3"],
    use: (plugin, ctx) =>
      babel6(ctx, "const { a, ...b } = c;\nconst d = { ...b, e: 1 };", { plugins: [plugin] }),
  },
  "babel-plugin-transform-class-properties": {
    needs: ["babel-core@6.26.3"],
    use: (plugin, ctx) => babel6(ctx, "class C { x = 1; static y = 2; }", { plugins: [plugin] }),
  },
  "babel-register": {
    // Its use is the require hook: register, then require a file it compiles. The hook is undone
    // after, so the package's and the emit's runs do not see each other's.
    needs: [],
    use: (register, ctx) => {
      const saved = { ...Module._extensions };
      const file = join(ctx.dir, `register-input-${Date.now()}-${Math.random()}.js`);
      writeFileSync(file, "const twice = (x) => x * 2;\nmodule.exports = twice(21);\n");
      try {
        register({
          babelrc: false,
          presets: [],
          plugins: [],
          cache: false,
          only: /register-input/,
        });
        return ctx.require(file);
      } finally {
        for (const k of Object.keys(Module._extensions))
          if (!(k in saved)) delete Module._extensions[k];
        Object.assign(Module._extensions, saved);
      }
    },
  },
  "sass-loader": {
    needs: ["sass@1.83.4"],
    use: (loader, ctx) =>
      runLoader(loader, ctx, join(ctx.dir, "a.scss"), "$c: #333;\n.a { .b { color: $c; } }\n"),
  },
  "less-loader": {
    needs: ["less@4.2.2"],
    use: (loader, ctx) =>
      runLoader(loader, ctx, join(ctx.dir, "a.less"), "@c: #333;\n.a { .b { color: @c; } }\n"),
  },
  "clean-webpack-plugin": {
    needs: [],
    use: (entry, ctx) => {
      const Plugin = entry.CleanWebpackPlugin ?? entry;
      const plugin = new Plugin({ dry: true, verbose: false });
      const { taps, compiler } = stubCompiler(join(ctx.dir, "dist"));
      plugin.apply(compiler);
      return {
        taps,
        dry: plugin.dry,
        outputPath: plugin.outputPath,
        before: plugin.cleanOnceBeforeBuildPatterns,
        after: plugin.cleanAfterEveryBuildPatterns,
      };
    },
  },
  "webpack-dev-server": {
    // Its README's first example: a server made from options and a webpack compiler (not started).
    needs: ["webpack@5.113.0"],
    use: (Server, ctx) => {
      const compiler = ctx.require("webpack")({ mode: "development", context: ctx.dir, entry: {} });
      const server = new Server({ port: 8080, static: false }, compiler);
      return { options: server.options, keys: Object.keys(server).sort() };
    },
  },
  "babel-jest": {
    needs: ["@babel/core@7.26.10"],
    use: (entry, ctx) => {
      const createTransformer = entry.createTransformer ?? entry.default?.createTransformer;
      const transformer = createTransformer();
      const file = join(ctx.dir, "a.js");
      writeFileSync(file, "const f = (b) => b;\n");
      const out = transformer.process("const f = (b) => b;\n", file, {
        cacheFS: new Map(),
        config: { cwd: ctx.dir, rootDir: ctx.dir },
        configString: "{}",
        transformerConfig: {},
      });
      return out.code;
    },
  },
  antd: {
    needs: ["react@18.3.1", "react-dom@18.3.1"],
    use: (antd, ctx) => {
      const React = ctx.require("react");
      const { renderToStaticMarkup } = ctx.require("react-dom/server");
      return renderToStaticMarkup(React.createElement(antd.Button, { type: "primary" }, "Go"));
    },
  },
  "eslint-plugin-jest": {
    needs: ["eslint@9.25.1"],
    use: (plugin, ctx) => {
      const { Linter } = ctx.require("eslint");
      const code = "describe('a', () => { it('x', () => {}); it('x', () => {}); });\n";
      return new Linter()
        .verify(code, [
          { plugins: { jest: plugin }, rules: { "jest/no-identical-title": "error" } },
        ])
        .map((m) => [m.ruleId, m.message, m.line, m.column]);
    },
  },
  "eslint-plugin-flowtype": {
    needs: ["eslint@8.57.1"],
    use: (plugin, ctx) => {
      const { Linter } = ctx.require("eslint");
      const linter = new Linter();
      linter.defineRule(
        "flowtype/require-valid-file-annotation",
        plugin.rules["require-valid-file-annotation"],
      );
      return linter
        .verify("// @flow\nconst a = 1;\n", {
          parserOptions: { ecmaVersion: 2020 },
          rules: {
            "flowtype/require-valid-file-annotation": [
              "error",
              "always",
              { annotationStyle: "block" },
            ],
          },
        })
        .map((m) => [m.ruleId, m.message, m.line, m.column]);
    },
  },
  enzyme: {
    needs: [],
    use: (enzyme) => [typeof enzyme.shallow, typeof enzyme.mount, typeof enzyme.configure],
  },
  tsup: {
    needs: [],
    use: (tsup) =>
      tsup.defineConfig({ entry: ["src/index.ts"], format: ["cjs", "esm"], dts: true }),
  },
};

/** A scratch directory for a use, inside the package's work directory. */
export function useDir(dir) {
  const d = join(dir, "use");
  mkdirSync(d, { recursive: true });
  return d;
}
