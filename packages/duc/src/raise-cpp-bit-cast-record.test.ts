// SPDX-License-Identifier: Apache-2.0
// `bit_cast` of a record: its bytes as another record of its size, or as an integer, and an
// integer's as a record. V8's `FreeSpace::unchecked_cast(o)` is `base::bit_cast<FreeSpace>(o)` of a
// `Tagged<Object>`: before, the result's slot was left unwritten (#1563).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkVectors, differentialVectors, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-bit-cast-record-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("bit_cast of a record", () => {
  it("is its bytes, as a record or an integer, natively and as an atom", () => {
    const file = join(work, "bits.cpp");
    writeFileSync(
      file,
      `namespace base {
template <class Dest, class Source>
inline Dest bit_cast(Source const& source) { return __builtin_bit_cast(Dest, source); }
}
struct Tagged { unsigned long ptr; };
struct Space {
  unsigned long ptr;
  long tag() const { return (long)(ptr & 3); }
};
extern "C" long yk_bits(long k) {
  Tagged t{(unsigned long)k * 4 + 1};
  Space s = base::bit_cast<Space>(t);
  unsigned long u = base::bit_cast<unsigned long>(s);
  Tagged back = base::bit_cast<Tagged>(u + 4);
  return s.tag() + base::bit_cast<Space>(back).tag() * 10 + (long)(u >> 2) * 100 +
         (long)(back.ptr >> 2) * 100000;
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: ["yk_bits"],
    });
    expect(skipped).toEqual([]);
    expect(vectors).toHaveLength(1);
    const linked = linkRaised(r);
    for (const fv of vectors) {
      expect(fv.unreturned, fv.name).toBe(0);
      expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    }
    // 1 + 1 * 10 + 3 * 100 + 4 * 100000.
    expect(linked.call("yk_bits", 3n)).toBe(400_311n);
  }, 120_000);
});
