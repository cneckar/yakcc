// SPDX-License-Identifier: Apache-2.0
// Persisting a raised unit (#1652, DEC-SHAVE-RAISED-ATOMS-001): each function one atom, whole,
// keyed on its graph, its calls to the unit's other functions linked to their contracts.
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { persistRaisedUnit } from "./raised-persist.js";

const embeddings = createOfflineEmbeddingProvider();

const unit = [
  {
    name: "mix_",
    source:
      "/** mix_, a c function: uLong (uLong, uLong). */\nexport function mix_(a: bigint, b: bigint): bigint {\n  return __ykU64(a + b * __ykNumToBig(3));\n}\n",
  },
  {
    name: "mix",
    source:
      "/** mix, a c function: uLong (uLong, uLong). */\nexport function mix(a: bigint, b: bigint): bigint {\n  return mix_(a, b) + __ykU64(memcpy_count());\n}\n",
  },
];

describe("persistRaisedUnit (#1652)", () => {
  it("stores each function whole, keyed on its graph, a call linked to the callee's contract", async () => {
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      const r = await persistRaisedUnit(unit, registry, "c", [
        "__ykU64",
        "__ykNumToBig",
        "memcpy_count",
      ]);
      expect(r.refused).toEqual([]);
      expect(r.stored.map((s) => s.name)).toEqual(["mix_", "mix"]);
      const blocks = await Promise.all(
        r.stored.map((s) => registry.getBlock(s.merkleRoot as never)),
      );
      for (const b of blocks) {
        expect(b?.graphRoot).toMatch(/^[0-9a-f]{64}$/);
        expect(JSON.parse(b?.derivationJson ?? "{}")).toEqual({
          derivation: "tool",
          raisedFrom: "c",
          mutationGate: "skipped",
        });
      }
      const mix = await registry.getDucImplementation(
        blocks[1]?.specHash as string,
        blocks[1]?.graphRoot as string,
      );
      expect(mix?.links).toEqual([
        { reason: "free-identifier", symbol: "mix_", spec: blocks[0]?.specHash },
      ]);
    } finally {
      await registry.close();
    }
  }, 120_000);

  it("stops on a model that cannot be loaded, refusing nothing (#1667)", async () => {
    // During 12-23's outage at huggingface.co, a shave of the runtime read "0 stored, 958 refused".
    const down = {
      ...embeddings,
      embed: async (): Promise<Float32Array> => {
        throw Object.assign(new Error("the embedding model could not be downloaded: 504"), {
          name: "EmbeddingModelUnavailableError",
        });
      },
    };
    const registry = await openRegistry(":memory:", { embeddings: down });
    try {
      await expect(
        persistRaisedUnit(unit, registry, "c", ["__ykU64", "__ykNumToBig", "memcpy_count"]),
      ).rejects.toThrow("could not be downloaded");
    } finally {
      await registry.close();
    }
  });

  it("refuses an atom using a name nobody declared (the conservation gate)", async () => {
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      const r = await persistRaisedUnit(unit, registry, "c", ["__ykU64", "__ykNumToBig"]);
      expect(r.stored.map((s) => s.name)).toEqual(["mix_"]);
      expect(r.refused).toHaveLength(1);
      expect(r.refused[0]?.name).toBe("mix");
      expect(r.refused[0]?.reason).toMatch(/memcpy_count/);
    } finally {
      await registry.close();
    }
  }, 120_000);

  it("refuses an atom whose result does not fit its contract, as a receiver does", async () => {
    // A receiver's types check refused zlib's crc32_combine_op on `federation mirror` after the
    // local store admitted it (#1760). The shave runs the same check and refuses with the same
    // reason, so its counts are what a receiver will see. (A BigInt bitwise result is a BigInt
    // since format version 4; a comparison's result is still not one.)
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      const r = await persistRaisedUnit(
        [
          {
            name: "low_bits",
            source:
              "/** low_bits, a c function: uLong (uLong). */\nexport function low_bits(a: bigint): bigint {\n  return a > 255n;\n}\n",
          },
          ...unit.slice(0, 1),
        ],
        registry,
        "c",
        ["__ykU64", "__ykNumToBig"],
      );
      expect(r.stored.map((s) => s.name)).toEqual(["mix_"]);
      expect(r.refused).toEqual([
        { name: "low_bits", reason: "types: the result is boolean, and the contract says bigint" },
      ]);
    } finally {
      await registry.close();
    }
  }, 120_000);

  it("links a function's call of itself to its own contract (#1796, musl's frexp)", async () => {
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      const r = await persistRaisedUnit(
        [
          {
            name: "fact",
            source:
              "/** fact, a c function: unsigned (unsigned). */\nexport function fact(n: number): number {\n  if (n <= 1) { return 1; }\n  return __ykU32(n * fact(n - 1));\n}\n",
          },
        ],
        registry,
        "c",
        ["__ykU32"],
      );
      expect(r.refused).toEqual([]);
      const [block] = await registry.exportManifest();
      const stored = await registry.getBlock(block?.blockMerkleRoot as never);
      const impl = await registry.getDucImplementation(
        stored?.specHash as string,
        stored?.graphRoot as string,
      );
      expect(impl?.links.map((l) => [l.symbol, l.spec])).toEqual([["fact", stored?.specHash]]);
    } finally {
      await registry.close();
    }
  }, 120_000);

  it("stores a BigInt bitwise result as the BigInt it is (#1760, format version 4)", async () => {
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      const r = await persistRaisedUnit(
        [
          {
            name: "low_bits",
            source:
              "/** low_bits, a c function: uLong (uLong). */\nexport function low_bits(a: bigint): bigint {\n  return (a & 255n) + (a | 1n);\n}\n",
          },
        ],
        registry,
        "c",
        ["__ykU64", "__ykNumToBig"],
      );
      expect(r.refused).toEqual([]);
      expect(r.stored.map((s) => s.name)).toEqual(["low_bits"]);
    } finally {
      await registry.close();
    }
  }, 120_000);

  it("refuses a function whose callee is refused, rather than store a link to no atom", async () => {
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      // The caller comes first: its callee is persisted, and refused, before it.
      const r = await persistRaisedUnit(
        [
          {
            name: "uses_low",
            source:
              "/** uses_low, a c function: uLong (uLong). */\nexport function uses_low(a: bigint): bigint {\n  return __ykU64(low_bits(a) + __ykNumToBig(1));\n}\n",
          },
          {
            name: "low_bits",
            source:
              "/** low_bits, a c function: uLong (uLong). */\nexport function low_bits(a: bigint): bigint {\n  return a > 255n;\n}\n",
          },
          ...unit.slice(0, 1),
        ],
        registry,
        "c",
        ["__ykU64", "__ykNumToBig"],
      );
      expect(r.stored.map((s) => s.name)).toEqual(["mix_"]);
      expect(r.refused).toEqual([
        { name: "low_bits", reason: "types: the result is boolean, and the contract says bigint" },
        { name: "uses_low", reason: "calls low_bits, which is not stored" },
      ]);
    } finally {
      await registry.close();
    }
  }, 120_000);
  it("stores in order and refuses a refused callee's callers, past the atoms prepared ahead", async () => {
    // More functions than are prepared ahead: f3 and f7 are prepared before f2 is refused.
    const fn = (name: string, body: string): { name: string; source: string } => ({
      name,
      source: `/** ${name}, a c function: uLong (uLong). */\nexport function ${name}(a: bigint): bigint {\n  return ${body};\n}\n`,
    });
    const chain = [
      fn("f0", "__ykU64(a + __ykNumToBig(1))"),
      fn("f1", "__ykU64(f0(a) + __ykNumToBig(2))"),
      {
        ...fn("f2", ""),
        source:
          "/** f2, a c function: uLong (uLong). */\nexport function f2(a: bigint): bigint {\n  return a > 255n;\n}\n",
      },
      fn("f3", "__ykU64(f2(a) + __ykNumToBig(3))"),
      fn("f4", "__ykU64(a * __ykNumToBig(4))"),
      fn("f5", "__ykU64(f4(a) + __ykNumToBig(5))"),
      fn("f6", "__ykU64(f5(a) + f1(a))"),
      fn("f7", "__ykU64(f3(a) + __ykNumToBig(7))"),
    ];
    const registry = await openRegistry(":memory:", { embeddings });
    try {
      const r = await persistRaisedUnit(chain, registry, "c", ["__ykU64", "__ykNumToBig"]);
      expect(r.stored.map((s) => s.name)).toEqual(["f0", "f1", "f4", "f5", "f6"]);
      expect(r.refused).toEqual([
        { name: "f2", reason: "types: the result is boolean, and the contract says bigint" },
        { name: "f3", reason: "calls f2, which is not stored" },
        { name: "f7", reason: "calls f3, which is not stored" },
      ]);
      for (const s of r.stored)
        expect(await registry.getBlock(s.merkleRoot as never)).not.toBeNull();
    } finally {
      await registry.close();
    }
  }, 120_000);
});
