// SPDX-License-Identifier: Apache-2.0
// Write src/atoms/v8-torque.ts and its parts: every vendored TurboFan graph of V8's Torque and CSA
// built-ins, raised and shaved (#1366). Run from packages/duc: `tsx scripts/shave-v8-torque.ts`,
// then format the files with biome from packages/duc. Needs clang.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  shaveV8TorqueLibrary,
  v8TorqueLibrarySource,
} from "../src/__fixtures__/v8-torque-library.js";

const lib = shaveV8TorqueLibrary();
if (lib.refused.length > 0) throw new Error(`refused: ${lib.refused.join("; ")}`);
for (const [file, text] of v8TorqueLibrarySource(lib))
  writeFileSync(fileURLToPath(new URL(`../src/atoms/${file}`, import.meta.url)), text);
console.log(`${lib.atoms.size} atoms, ${lib.statics.size} statics`);
