// SPDX-License-Identifier: Apache-2.0
// duc-wire (#1291): an implementation's evidence keeps its encoding over the wire
// (DEC-DUC-RECEIVE-EVIDENCE-ENCODING-001, #1652).
import { describe, expect, it } from "vitest";
import type { SharedImplementation } from "./duc-submission.js";
import { deserializeDucImplementation, serializeDucImplementation } from "./duc-wire.js";

const H = "a".repeat(64);
const base = {
  spec: { name: "f" },
  specHash: H,
  formatVersion: 3,
  structure: new Uint8Array([1, 2, 3]),
  identity: H,
  root: H,
  links: [],
  baseSet: { target: "ecmascript", version: 2 },
} as unknown as Omit<SharedImplementation, "evidence">;

const SIG = {
  params: ["u32", "u32"],
  ret: "u32",
  method: false,
  spelled: "unsigned (unsigned, unsigned)",
};

const roundTrip = (impl: SharedImplementation) =>
  deserializeDucImplementation(JSON.parse(JSON.stringify(serializeDucImplementation(impl))));

describe("duc-wire: evidence encodings", () => {
  it("keeps a vector's `c` encoding and its C signature, and gives none to a vector without one", () => {
    const got = roundTrip({
      ...base,
      evidence: [
        { inputs: ["0", "0"], output: "0", encoding: "c", signature: SIG },
        { inputs: [1], output: 2 },
      ],
    } as unknown as SharedImplementation);
    expect(got.evidence).toEqual([
      { inputs: ["0", "0"], output: "0", encoding: "c", signature: SIG },
      { inputs: [1], output: 2 },
    ]);
  });

  it("refuses an encoding it does not know rather than read it as the graph's values", () => {
    expect(() =>
      roundTrip({
        ...base,
        evidence: [{ inputs: [], output: 0, encoding: "rust-abi" }],
      } as unknown as SharedImplementation),
    ).toThrow(/encoding is not one this reader knows/);
  });
});

describe("duc-wire: the sloppy-mode mark (#2348)", () => {
  it("carries a sloppy-mode reason, and none where there is none", () => {
    const marked = roundTrip({
      ...base,
      evidence: [],
      sloppy: "it reads this in a function",
    } as SharedImplementation);
    expect(marked.sloppy).toBe("it reads this in a function");
    expect(roundTrip({ ...base, evidence: [] } as SharedImplementation).sloppy).toBeUndefined();
  });

  it("refuses a mark that is not a short string", () => {
    const wire = {
      ...serializeDucImplementation({ ...base, evidence: [] } as SharedImplementation),
    };
    expect(() => deserializeDucImplementation({ ...wire, sloppy: 1 })).toThrow(/sloppy/);
    expect(() => deserializeDucImplementation({ ...wire, sloppy: "x".repeat(1001) })).toThrow(
      /sloppy/,
    );
  });
});

describe("duc-wire: the module a definition names (#2306)", () => {
  it("carries the module's id, and none where there is none; refuses one that is not a short string", () => {
    const named = roundTrip({
      ...base,
      evidence: [],
      module: "diff@9.0.0/libcjs/diff/character.js",
    } as SharedImplementation);
    expect(named.module).toBe("diff@9.0.0/libcjs/diff/character.js");
    expect(roundTrip({ ...base, evidence: [] } as SharedImplementation).module).toBeUndefined();
    const wire = serializeDucImplementation({ ...base, evidence: [] } as SharedImplementation);
    expect(() => deserializeDucImplementation({ ...wire, module: 1 })).toThrow(/module/);
    expect(() => deserializeDucImplementation({ ...wire, module: "x".repeat(1001) })).toThrow(
      /module/,
    );
  });
});
