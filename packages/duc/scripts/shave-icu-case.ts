// SPDX-License-Identifier: Apache-2.0
// Write src/atoms/icu-case.ts: ICU's root-locale case mapping (String.prototype.toUpperCase and
// toLowerCase as V8 calls ICU), shaved with musl (#1564). Run from packages/duc:
// `tsx scripts/shave-icu-case.ts`, then format with biome. Needs clang.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { icuCaseLibrarySource, shaveIcuCaseLibrary } from "../src/__fixtures__/icu-case-library.js";

const lib = shaveIcuCaseLibrary();
if (lib.refused.length > 0) throw new Error(`refused: ${lib.refused.join("; ")}`);
for (const [file, text] of icuCaseLibrarySource(lib))
  writeFileSync(fileURLToPath(new URL(`../src/atoms/${file}`, import.meta.url)), text);
console.log(
  `${lib.atoms.size} atoms, ${lib.statics.size} statics; left: ${lib.externals.join(" ")}`,
);
