// SPDX-License-Identifier: Apache-2.0
// Write src/atoms/v8-date.ts: V8's Date shaved (date.cc, dateparser.cc), with ICU's uchar.cpp and musl
// (#1516). Run from packages/duc: `tsx scripts/shave-v8-date.ts`, then format with biome.
// Needs clang.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { shaveV8DateLibrary, v8DateLibrarySource } from "../src/__fixtures__/v8-date-library.js";

const lib = shaveV8DateLibrary();
if (lib.refused.length > 0) throw new Error(`refused: ${lib.refused.join("; ")}`);
for (const [file, text] of v8DateLibrarySource(lib))
  writeFileSync(fileURLToPath(new URL(`../src/atoms/${file}`, import.meta.url)), text);
console.log(
  `${lib.atoms.size} atoms, ${lib.statics.size} statics; left: ${lib.externals.join(" ")}`,
);
