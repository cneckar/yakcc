// SPDX-License-Identifier: Apache-2.0
// Write src/atoms/v8-strings.ts: V8's string hasher shaved, with musl
// (#1563). Run from packages/duc: `tsx scripts/shave-v8-strings.ts`, then format with biome.
// Needs clang.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  shaveV8StringsLibrary,
  v8StringsLibrarySource,
} from "../src/__fixtures__/v8-strings-library.js";

const lib = shaveV8StringsLibrary();
if (lib.refused.length > 0) throw new Error(`refused: ${lib.refused.join("; ")}`);
for (const [file, text] of v8StringsLibrarySource(lib))
  writeFileSync(fileURLToPath(new URL(`../src/atoms/${file}`, import.meta.url)), text);
console.log(
  `${lib.atoms.size} atoms, ${lib.statics.size} statics; left: ${lib.externals.join(" ")}`,
);
