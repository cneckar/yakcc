// SPDX-License-Identifier: Apache-2.0
// A class template's member alias template, whose type names the class's own parameters as well
// as the alias's: libstdc++'s `_Rb_tree::_Compatible_tree<_Cmp2> = _Rb_tree<_Key, _Val,
// _KeyOfValue, _Cmp2, _Alloc>`, the parameter of `std::map::merge` (V8's `ThreadIsolation`, #1563).
// clang spells the instance's parameter as the alias, so the front end substitutes the class's
// parameters from the instance the function is a member of, not by their names elsewhere.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-member-alias-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("a class template's member alias template", () => {
  it("is the class's instance with the alias's arguments, natively and as an atom", () => {
    const file = join(work, "alias.cpp");
    writeFileSync(
      file,
      `// (Another template's member of the same name as the class's parameter: not this one.)
template <typename _Ret> struct Other { typedef _Ret (*_Val)(int); };
template <typename _Key, typename _Val, typename _Cmp>
struct Tree {
  _Key key;
  _Val val;
  template <typename _Cmp2> using Compatible = Tree<_Key, _Val, _Cmp2>;
  template <typename _Cmp2>
  void take(Compatible<_Cmp2>& src) { key += src.key; val += src.val; src.key = 0; }
};
struct Less {};
struct Greater {};
extern "C" int yk_take(int k) {
  Tree<int, long, Less> a{k, 10};
  Tree<int, long, Greater> b{3, 4};
  a.take(b);
  return a.key * 100 + static_cast<int>(a.val) + b.key;
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: ["yk_take"],
    });
    expect(skipped).toEqual([]);
    expect(vectors).toHaveLength(1);
    const linked = linkRaised(r);
    for (const fv of vectors) {
      expect(fv.unreturned, fv.name).toBe(0);
      expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    }
    expect(linked.call("yk_take", 2)).toBe(514);
  }, 120_000);
});
