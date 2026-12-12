// SPDX-License-Identifier: Apache-2.0
/**
 * A pointer to a class a class template's instance declares, which the unit does not lay out, is
 * an address only, as one to a class only declared is (#1983): V8's `Deserializer<Isolate>` is
 * instantiated in deserializer.cc, and read-only-heap.cc, which destroys a deserializer, does not
 * lay out its `UnresolvedForwardRef`, only `std::vector`'s pointers to it.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { shaveCUnit } from "./raise-c.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-opaque-instance-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `#include <vector>
namespace v8 { namespace internal {
class Isolate { public: int k = 3; };
template <typename IsolateT>
class Deserializer {
 public:
  explicit Deserializer(IsolateT* i);
  ~Deserializer();
  int Run(int n);
 private:
  struct UnresolvedForwardRef {
    UnresolvedForwardRef(int o, int r) : offset(o), ref(r) {}
    int offset;
    int ref;
  };
  IsolateT* isolate_;
  std::vector<UnresolvedForwardRef> refs_;
};
extern template class Deserializer<Isolate>;
int deserialize(int n) {
  Isolate isolate;
  Deserializer<Isolate> d(&isolate);
  return d.Run(n);
}
}}
`;

describe("raise-c: a pointer to a template instance's class the unit does not lay out", () => {
  it("is an address, and the function that destroys its owner is raised", () => {
    const file = join(work, "deserializer.cc");
    writeFileSync(file, SOURCE);
    const unit = shaveCUnit(
      file,
      ["_ZN2v88internal11deserializeEi"],
      ["-std=c++20"],
      "clang++",
      "deserializer.cc",
      [],
      true,
    );
    expect([...unit.refused]).toEqual([]);
    const atom = unit.atoms.get("_ZN2v88internal11deserializeEi");
    // (Its owner's constructor and destructor, defined with the explicit instance, called.)
    expect(atom?.externals).toEqual(
      expect.arrayContaining([
        "_ZN2v88internal12DeserializerINS0_7IsolateEEC1EPS2_",
        "_ZN2v88internal12DeserializerINS0_7IsolateEED1Ev",
      ]),
    );
  }, 120_000);
});
