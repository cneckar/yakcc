// SPDX-License-Identifier: Apache-2.0
// The commons' packages and C libraries, and where each is shaved (#2306, the steward 12-23 10:40:
// the C libraries go after every TypeScript package and do not set the pace of the push).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { shavePlan } from "./commons-shave.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const npm = [
  { path: "node_modules/a", version: "1.0.0" },
  { path: "node_modules/b", version: "2.0.0" },
];
const c = [{ name: "zlib", version: "1.3.1", licence: "Zlib" }];

test("with a C registry, the C libraries are shaved into it, after every npm package", () => {
  const plan = shavePlan(npm, c, "ts.sqlite", "c.sqlite");
  assert.deepEqual(
    plan.map((p) => [p.kind, p.into]),
    [
      ["npm", "ts.sqlite"],
      ["npm", "ts.sqlite"],
      ["c", "c.sqlite"],
    ],
  );
});

test("without one, everything goes into the one registry, as before", () => {
  assert.deepEqual(
    shavePlan(npm, c, "ts.sqlite").map((p) => p.into),
    ["ts.sqlite", "ts.sqlite", "ts.sqlite"],
  );
});

test("the nightly flushes the C libraries' registry after the commons' packages, in what is left of the budget", () => {
  const wf = readFileSync(join(repo, ".github/workflows/bootstrap-accumulate.yml"), "utf8");
  assert.match(
    wf,
    /commons-shave\.mjs --into commons --registry bootstrap\/commons\.registry\.sqlite \\\n\s+--c-registry bootstrap\/commons-c\.registry\.sqlite/,
  );
  const ts = wf.indexOf("commons flush --registry bootstrap/commons.registry.sqlite");
  const cFlush = wf.indexOf("commons flush --registry bootstrap/commons-c.registry.sqlite");
  assert.ok(ts > 0 && cFlush > ts, "the C flush comes after the TypeScript packages' flush");
  assert.match(
    wf,
    /YAKCC_COMMONS_PUSH_MINUTES=\$left node packages\/cli\/dist\/bin\.js commons flush --registry bootstrap\/commons-c/,
  );
  assert.match(wf, /left=\$\(\( 40 - \(\$\(date \+%s\) - start\) \/ 60 \)\)/);
});
