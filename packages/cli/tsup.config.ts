import { fileURLToPath } from "node:url";
import { defineConfig } from "tsup";

/**
 * Bundle configuration for the published @yakcc/cli npm package.
 *
 * Strategy:
 *  - Inline every workspace @yakcc/* package into the cli bundle (noExternal)
 *    so consumers get a single self-contained tarball without having to install
 *    the rest of the monorepo.
 *  - Keep all third-party runtime deps external (declared in package.json
 *    "dependencies"). Native modules (better-sqlite3, sqlite-vec) and large
 *    WASM-bearing libs (@xenova/transformers) must not be bundled.
 *  - Preserve the #!/usr/bin/env node shebang on bin.js so it remains directly
 *    executable after install.
 *  - Emit ESM only (the source is ESM; consumers running Node 18+ are fine).
 *
 * Companion build steps (run via package.json "build:publish"):
 *  - scripts/copy-seed-blocks.mjs — copies the seed-block triplet sources into
 *    dist/blocks/ so seed.ts's import.meta.url-relative resolution lands on
 *    real files at runtime.
 *  - scripts/bundle-types.mjs — writes dist/index.d.ts, the library entry's declarations with
 *    the workspace packages' types written in.
 *  - scripts/sync-publish-assets.mjs — copies README.md, LICENSE, LICENSE-ATOMS
 *    from the repo root into the package directory so npm pack picks them up.
 */
const main = defineConfig({
  entry: {
    bin: "src/bin.ts",
    index: "src/index.ts",
    // The fetch's readable passes run on a worker thread (the steward, #1667 12-26 17:45): its
    // file beside bin.js, where the MCP server's code, bundled in, looks for it.
    "readable-worker": "../mcp-registry/src/tools/readable-worker.ts",
    // The server's warm-up emits run on one too, under a capped heap (#1667 12-27 12:45).
    "warm-worker": "../mcp-registry/src/tools/warm-worker.ts",
  },
  format: ["esm"],
  target: "node18",
  platform: "node",
  outDir: "dist",
  splitting: false,
  sourcemap: true,
  // Declarations are rolled up by scripts/bundle-types.mjs (#1128).
  dts: false,
  clean: false,
  shims: false,
  // transformers' JavaScript is bundled too, with `sharp` replaced (src/lib/sharp-stub.ts): as a
  // dependency it brought sharp, whose install downloads from GitHub and failed `npm install` of
  // the CLI where that is blocked (the steward, #1667 12-28 06:45). Its ONNX runtimes stay
  // external, as the CLI's own dependencies: onnxruntime-node ships its binaries in its package.
  noExternal: [/^@yakcc\//, "@noble/hashes", "@xenova/transformers", "@huggingface/jinja"],
  // bin.js loads the CLI from index.js, built beside it, only once it runs a command itself: a
  // `yakcc mcp` that runs itself again (src/lib/mcp-relaunch.ts) then compiles a small file, not
  // the whole CLI twice (the steward, #1667 12-27 20:45: its start measured before and after).
  external: ["./index.js", "onnxruntime-node", "onnxruntime-web"],
  banner: {
    js: "",
  },
  esbuildOptions(options) {
    options.banner = {
      js: "",
    };
    options.alias = {
      ...options.alias,
      sharp: fileURLToPath(new URL("./src/lib/sharp-stub.ts", import.meta.url)),
    };
  },
  onSuccess: async () => {
    // Restore the shebang on bin.js so it remains directly executable.
    // tsup strips it by default for non-entry chunks; we add it back on the
    // emitted bin.js.
    const fs = await import("node:fs/promises");
    const path = "dist/bin.js";
    const original = await fs.readFile(path, "utf-8");
    if (!original.startsWith("#!")) {
      await fs.writeFile(path, `#!/usr/bin/env node\n${original}`, "utf-8");
      await fs.chmod(path, 0o755);
    } else {
      await fs.chmod(path, 0o755);
    }
  },
});

/**
 * The hooks' own entry, dist/hook.js, which .yakcc/hook.mjs runs (#1667 12-23 22:05, ruling 2):
 * every Claude Code edit and prompt starts one, and the full CLI is 24 MB to compile. Split, so
 * what a hook does not run (the native tables, the emitter, the federation server) stays in chunks
 * it never loads. The chunks sit in dist/ itself, beside bin.js, so code that finds its files from
 * import.meta.url finds the same ones; each build first removes the last one's.
 */
const hook = defineConfig({
  entry: { hook: "src/hook-bin.ts" },
  format: ["esm"],
  target: "node18",
  platform: "node",
  outDir: "dist",
  splitting: true,
  sourcemap: true,
  dts: false,
  clean: false,
  shims: false,
  // ts-morph is not bundled: the lazy-ts-morph plugin below resolves it to its stand-in, which
  // requires the installed package.
  // transformers bundled, with `sharp` replaced, as in the main entry.
  noExternal: [
    /^@yakcc\//,
    "@noble/hashes",
    "ts-morph",
    "@xenova/transformers",
    "@huggingface/jinja",
  ],
  external: ["onnxruntime-node", "onnxruntime-web"],
  esbuildOptions(options) {
    options.chunkNames = "hook-chunk-[hash]";
    options.alias = {
      ...options.alias,
      sharp: fileURLToPath(new URL("./src/lib/sharp-stub.ts", import.meta.url)),
    };
  },
  esbuildPlugins: [
    {
      // ts-morph, loaded when first used (src/lazy-ts-morph.ts), not at every hook's start.
      name: "lazy-ts-morph",
      setup(build) {
        build.onResolve({ filter: /^ts-morph$/ }, (args) =>
          args.importer.endsWith("lazy-ts-morph.ts")
            ? undefined
            : { path: fileURLToPath(new URL("./src/lazy-ts-morph.ts", import.meta.url)) },
        );
      },
    },
    {
      name: "remove-old-hook-chunks",
      setup(build) {
        build.onStart(async () => {
          const fs = await import("node:fs/promises");
          for (const f of await fs.readdir("dist").catch(() => [] as string[]))
            if (f.startsWith("hook-chunk-")) await fs.rm(`dist/${f}`);
        });
      },
    },
  ],
});

export default [main, hook];
