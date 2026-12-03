// SPDX-License-Identifier: Apache-2.0
// Write src/atoms/libc.ts: the C library a raised unit's evidence links, shaved from musl (#1652).
// Run from packages/duc: `tsx scripts/shave-libc.ts`, then format with biome. Needs clang.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { libcLibrarySource, shaveLibcLibrary } from "../src/__fixtures__/libc-library.js";

const lib = shaveLibcLibrary();
if (lib.refused.length > 0) throw new Error(`refused: ${lib.refused.join("; ")}`);
for (const [file, text] of libcLibrarySource(lib))
  writeFileSync(fileURLToPath(new URL(`../src/atoms/${file}`, import.meta.url)), text);
console.log(`${lib.atoms.size} atoms, ${lib.statics.size} statics`);
