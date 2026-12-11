#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// One declaration file for the published package's library entry: dist/index.d.ts, with the
// workspace packages' types written into it, as tsup writes their code into dist/index.js. A
// consumer installs @yakcc/cli alone, so no declaration may import from another @yakcc package
// (#1128). Third-party and node: imports stay imports; they are the package's dependencies.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(pkg, "dist", "index.d.ts");

const warnings = [];
const bundle = await rollup({
  input: join(pkg, "src", "index.ts"),
  // Relative paths and the workspace's packages are read; everything else is left an import.
  external: (id) => !(id.startsWith(".") || id.startsWith("/") || id.startsWith("@yakcc/")),
  plugins: [
    dts({
      respectExternal: true,
      tsconfig: join(pkg, "tsconfig.json"),
      compilerOptions: { composite: false, incremental: false, declarationMap: false },
    }),
  ],
  // Any warning fails the build. A name two packages both export is dropped by rollup with
  // only a warning: export it by name in src/index.ts.
  onwarn(warning) {
    warnings.push(warning.message);
  },
});
await bundle.write({ file: out, format: "es" });
await bundle.close();
if (warnings.length > 0) throw new Error(`bundle-types:\n${warnings.join("\n")}`);

const text = readFileSync(out, "utf-8");
const left = [
  ...text.matchAll(/^(?:import|export)\b[^;]*?from\s+['"]((?:@yakcc\/|\.)[^'"]*)['"]/gm),
].map((m) => m[1]);
if (left.length > 0) {
  throw new Error(`bundle-types: dist/index.d.ts still imports ${[...new Set(left)].join(", ")}`);
}
console.log(`[bundle-types] dist/index.d.ts, ${(text.length / 1024).toFixed(0)} KiB`);
