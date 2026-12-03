// SPDX-License-Identifier: Apache-2.0
// Write src/atoms/v8-turbofan.ts: every vendored TurboFan graph of V8's built-ins, raised and shaved
// (#1366). Run from packages/duc: `tsx scripts/shave-v8-turbofan.ts`, then format with biome.
// Needs clang.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  shaveV8TurbofanLibrary,
  v8TurbofanLibrarySource,
} from "../src/__fixtures__/v8-turbofan-library.js";

const lib = shaveV8TurbofanLibrary();
if (lib.refused.length > 0) throw new Error(`refused: ${lib.refused.join("; ")}`);
for (const [file, text] of v8TurbofanLibrarySource(lib))
  writeFileSync(fileURLToPath(new URL(`../src/atoms/${file}`, import.meta.url)), text);
console.log(`${lib.atoms.size} atoms, ${lib.statics.size} statics`);
