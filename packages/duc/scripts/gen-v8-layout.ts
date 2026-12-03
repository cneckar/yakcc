// SPDX-License-Identifier: Apache-2.0
// Write src/v8-layout.ts: V8's object layouts, read from vendor/v8's headers by a probe program
// (#1563). Run from packages/duc: `tsx scripts/gen-v8-layout.ts`, then format with biome.
// Needs clang.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layoutModuleSource, probeV8Layout } from "../src/__fixtures__/v8-layout-probe.js";

writeFileSync(
  fileURLToPath(new URL("../src/v8-layout.ts", import.meta.url)),
  layoutModuleSource(probeV8Layout()),
);
