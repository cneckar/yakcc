// SPDX-License-Identifier: Apache-2.0
// Node's SHA-256 for canonicalization (#1652): the digest of the TypeScript one on any text, so no
// root changes; one that differs is not taken.
import { createHash } from "node:crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { useSha256Hex } from "./canonical.js";
import "./node-hashes.js";

const ts = (t: string): string => bytesToHex(sha256(new TextEncoder().encode(t)));
const node = (t: string): string => createHash("sha256").update(t, "utf8").digest("hex");

describe("Node's SHA-256 for canonicalization (#1652)", () => {
  it("gives the TypeScript digest on any text, lone surrogates included", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 200 }), (t) => node(t) === ts(t)),
      { numRuns: 2000, seed: 1652 },
    );
  });

  it("a host hash that differs is refused, and the one in use is kept", () => {
    expect(() => useSha256Hex((t) => node(`${t}.`))).toThrow(/differs from the TypeScript one/);
    // Still Node's: taking it again passes its check.
    expect(() => useSha256Hex(node)).not.toThrow();
  });
});
