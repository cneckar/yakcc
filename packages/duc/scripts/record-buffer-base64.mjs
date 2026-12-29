// SPDX-License-Identifier: Apache-2.0
// Records how the pinned Node's Buffer decodes base64 and base64url input holding a character above
// U+00FF (#1667, steward 12-29 04:10). Node changed that decoding between 22.23.5 and 22.24.0, so
// there the buffer binding's contract is the pinned Node's, and node-bindings-buffer.test.ts checks
// the binding against these cases on any host. Run it with the Node .github/node-version names,
// whenever that pin moves:
//   node packages/duc/scripts/record-buffer-base64.mjs
import { readFileSync, writeFileSync } from "node:fs";
import fc from "fast-check";

const repo = new URL("../../../", import.meta.url);
const pin = readFileSync(new URL(".github/node-version", repo), "utf8").trim();
if (process.versions.node !== pin) {
  console.error(`record-buffer-base64: this is Node ${process.versions.node}; run it on ${pin}`);
  process.exit(1);
}

const wide = fc.constantFrom("😀", "€", "\ud800", "\udc00", "\u0100", "\uffff", "\u3d3d");
const narrow = fc.constantFrom("a", "Z", "9", "f", "=", " ", "-", "_", "+", "/", "é", "\u00ff");
// A string with at least one character above U+00FF, among both base64 alphabets and padding.
const text = fc
  .tuple(fc.array(fc.oneof(narrow, wide), { maxLength: 8 }), wide, fc.nat())
  .map(([a, w, at]) => {
    a.splice(at % (a.length + 1), 0, w);
    return a.join("");
  });
const bytes = fc
  .array(fc.integer({ min: 0, max: 255 }), { maxLength: 12 })
  .map((a) => Buffer.from(a));
const ENCODINGS = ["base64", "base64url"];

const write = [];
for (const [s, b, length] of fc.sample(fc.tuple(text, bytes, fc.integer({ min: 0, max: 12 })), {
  numRuns: 200,
  seed: 1667,
})) {
  for (const e of ENCODINGS) {
    const input = b.toString(e) + s;
    const out = Buffer.alloc(12);
    const n = out.write(input, 0, length, e);
    write.push({ input, length, encoding: e, written: n, hex: out.toString("hex") });
  }
}
const fill = [];
for (const s of fc.sample(text, { numRuns: 200, seed: 1668 })) {
  for (const e of ENCODINGS) {
    const out = Buffer.alloc(10);
    let threw = false;
    try {
      out.fill(s, 1, 9, e);
    } catch {
      threw = true;
    }
    fill.push({ input: s, encoding: e, threw, hex: threw ? null : out.toString("hex") });
  }
}
const file = new URL("packages/duc/src/__fixtures__/node/buffer-base64-pinned.json", repo);
writeFileSync(file, `${JSON.stringify({ node: pin, write, fill }, null, 1)}\n`);
console.log(`recorded ${write.length} writes and ${fill.length} fills on Node ${pin}`);
