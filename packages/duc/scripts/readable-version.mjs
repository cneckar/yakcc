#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The sha256 of the readable passes' sources (src/readable-version.ts, READABLE_SOURCES), printed;
// with --write, written into READABLE_VERSION.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const file = join(src, "readable-version.ts");
const text = readFileSync(file, "utf8");
const list = /READABLE_SOURCES = \[([^\]]*)\]/.exec(text)?.[1] ?? "";
const names = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
const h = createHash("sha256");
for (const n of names)
  h.update(n)
    .update("\0")
    .update(readFileSync(join(src, n)))
    .update("\0");
const sha = h.digest("hex");
if (process.argv.includes("--write"))
  writeFileSync(
    file,
    text.replace(/READABLE_VERSION = "[0-9a-f]*"/, `READABLE_VERSION = "${sha}"`),
  );
console.log(sha);
