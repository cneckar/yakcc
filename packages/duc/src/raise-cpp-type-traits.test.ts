// SPDX-License-Identifier: Apache-2.0
// C++'s type traits (#1364): `__is_pod(_ValueType)` in libstdc++'s std::rotate, which
// std::stable_sort and std::inplace_merge use. Clang's JSON gives no trait, type or value, so the
// trait's text is read from the source, each type it names resolved through the function's local
// typedefs, and its value is clang's (a probe compiled with the unit). A name that is not a local
// typedef (a template parameter, a class) is refused. Equal to the same C++ compiled natively.
// A trait's file as clang's dump leaves it can be another header's (V8's `setup-heap-internal.cc`
// gives `char_traits.h` for `type_traits`' `__is_same(_Tp, _Up)`, #1564): its text is then the
// one at its offsets in the unit's headers.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkVectors, differentialVectors, linkRaised, raise } from "./index.js";
import { typeTraitText } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-traits-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("C++'s type traits, raised", () => {
  it("each trait clang's value; std::rotate equal to native", () => {
    const file = join(work, "traits.cpp");
    writeFileSync(
      file,
      `#include <algorithm>
#include <cstring>
// (The C library's, raised with the unit: std::rotate's POD path moves with it.)
extern "C" void *memmove(void *d, const void *s, size_t n) {
  unsigned char *o = (unsigned char *)d;
  const unsigned char *i = (const unsigned char *)s;
  if (o < i) for (size_t k = 0; k < n; k++) o[k] = i[k];
  else for (size_t k = n; k > 0; k--) o[k - 1] = i[k - 1];
  return d;
}
struct yk_plain { int a; };
struct yk_owner { int a; yk_owner() : a(1) {} ~yk_owner() {} };
template <class T> int yk_kind() {
  typedef T V;
  return (__is_pod(V) ? 1 : 0) + (__is_trivial(V) ? 2 : 0) + (__is_class(V) ? 4 : 0) +
         (__is_same(V, int) ? 8 : 0);
}
extern "C" int yk_kinds() { return yk_kind<int>() * 100 + yk_kind<yk_plain>() * 10 + yk_kind<yk_owner>(); }
template <class T> int yk_param() { return __is_pod(T); }
extern "C" int yk_unresolved() { return yk_param<int>(); }
extern "C" int yk_rot(int a, int b, int c, int k) {
  int v[5] = {a, b, c, a - b, c ^ k};
  std::rotate(v, v + ((unsigned)k % 5), v + 5);
  return ((v[0] * 31 + v[1]) * 31 + v[2]) * 31 + v[4];
}
`,
    );
    const main = join(work, "main.cpp");
    writeFileSync(
      main,
      `#include <cstdio>\nextern "C" int yk_kinds();\nint main() { std::printf("%d\\n", yk_kinds()); }\n`,
    );
    execFileSync("clang++", ["-std=c++17", file, main, "-o", join(work, "native")]);
    const r = raise({ kind: "c", files: [file], args: ["-std=c++17"] });
    expect(r.refused.map((x) => `${x.name}: ${x.reason}`)).toEqual([
      '_Z8yk_paramIiEiv: the type trait "__is_pod(T)": T not resolved',
    ]);
    const native = execFileSync(join(work, "native"), { encoding: "utf8" }).trim();
    const linked = linkRaised(r);
    expect(String(linked.call("yk_kinds"))).toBe(native);
    const only = ["yk_rot"];
    const { vectors, skipped } = differentialVectors(
      { kind: "c", files: [file], args: ["-std=c++17"] },
      r,
      { only },
    );
    expect(skipped).toEqual([]);
    expect(vectors.map((v) => v.name)).toEqual(only);
    for (const fv of vectors) expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
  }, 900_000);

  it("a trait's text in the unit's headers when the file the dump left is another's", () => {
    const traits = join(work, "traits_h");
    const chars = join(work, "chars_h");
    const other = join(work, "other_h");
    const source = "template <class _Tp, class _Up> constexpr bool v = __is_same(_Tp, _Up);\n";
    writeFileSync(traits, source);
    writeFileSync(chars, "/* char traits: no trait at that offset, only these words here */\n");
    writeFileSync(other, "short\n");
    const begin = source.indexOf("__is_same");
    const end = begin + "__is_same(_Tp, _Up)".length;
    // (Its own file: its text.)
    expect(typeTraitText(traits, begin, end, () => [])).toBe("__is_same(_Tp, _Up)");
    // (Another header's: the one header with a trait there.)
    expect(typeTraitText(chars, begin, end, () => [other, traits, chars])).toBe(
      "__is_same(_Tp, _Up)",
    );
    // (None, or two that differ: the file's own text, which is no trait and is refused.)
    const own = readFileSync(chars, "utf8").slice(begin, end);
    expect(typeTraitText(chars, begin, end, () => [other])).toBe(own);
    const another = join(work, "another_h");
    writeFileSync(another, `${" ".repeat(begin)}__is_enum(_Tp, _Up)\n`);
    expect(typeTraitText(chars, begin, end, () => [traits, another])).toBe(own);
  });
});
