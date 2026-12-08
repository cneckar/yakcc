// SPDX-License-Identifier: Apache-2.0
// Write src/atoms/v8-heap-setup.ts: V8's read-only heap setup and snapshot shaved from vendor/v8, with
// src/atoms/v8/heap-setup.cc's bound points and musl (#1563). Run from packages/duc:
// `tsx scripts/shave-v8-heap-setup.ts`, then format with biome. Needs clang; takes six to nine hours.
// With `YAKCC_UNIT_CACHE=<dir>`, a run that was stopped resumes from the units it had shaved.
// Then make the snapshot again from the new atoms: `tsx scripts/make-v8-read-only-snapshot.ts`.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  shaveV8HeapSetupLibrary,
  v8HeapSetupLibrarySource,
} from "../src/__fixtures__/v8-heap-setup-library.js";

const lib = shaveV8HeapSetupLibrary(undefined, (file, names, unit, ms) =>
  console.log(
    `${file.split("/").slice(-2).join("/")}: ${names.length} names, ${unit instanceof Error ? unit.message : `${unit.atoms.size} atoms`}, ${Math.round(ms / 1000)} s`,
  ),
);
if (lib.refused.length > 0) throw new Error(`refused: ${lib.refused.join("; ")}`);
for (const [file, text] of v8HeapSetupLibrarySource(lib))
  writeFileSync(fileURLToPath(new URL(`../src/atoms/${file}`, import.meta.url)), text);
console.log(
  `${lib.atoms.size} atoms, ${lib.statics.size} statics, ${lib.initializers.length} initializers; left: ${lib.externals.join(" ")}`,
);
