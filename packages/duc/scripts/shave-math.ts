// SPDX-License-Identifier: Apache-2.0
// Write src/atoms/math.ts and its parts: Math's atoms, CORE-MATH's correctly rounded functions,
// QuickJS's js_pow over cr_pow, and musl's (#1362, #1332, DEC-DUC-MATH-APPROXIMATED-001).
// Run from packages/duc: `tsx scripts/shave-math.ts`, then format with biome. Needs clang.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mathLibrarySource, shaveMathAtoms } from "../src/__fixtures__/math-library.js";

const { atoms, refused } = shaveMathAtoms();
if (refused.size > 0) throw new Error(`refused: ${[...refused].join("; ")}`);
for (const [file, text] of mathLibrarySource(atoms))
  writeFileSync(fileURLToPath(new URL(`../src/atoms/${file}`, import.meta.url)), text);
console.log(`${atoms.size} atoms`);
