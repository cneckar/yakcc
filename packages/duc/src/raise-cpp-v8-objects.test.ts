// SPDX-License-Identifier: Apache-2.0
// V8's objects units (`src/objects/keys.cc`, `lookup.cc`, ...) and the isolate's
// (`src/execution/isolate.cc`): what their shave refused, each as the smallest C++ that reaches it, raised and run, and compared with the same C++ compiled natively (#1564).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { C_LIBRARY, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-v8-objects-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The program compiled natively, run on its arguments: what it prints. */
function native(file: string, main: string, args: string[]): string {
  const src = join(work, "main.cpp");
  writeFileSync(src, `#include <cstdio>\n#include <cstdlib>\n#include "${file}"\n${main}`);
  const bin = join(work, "main");
  execFileSync("clang++", ["-std=c++20", "-o", bin, src]);
  return execFileSync(bin, args, { encoding: "utf8" }).trim();
}

describe.skipIf(!hasClang)("V8's objects refusals, raised", () => {
  it("a record returned from a comma (keys.cc's RETURN_VALUE_IF_EXCEPTION_DETECTOR)", () => {
    const file = join(work, "comma.cpp");
    writeFileSync(
      file,
      `template <typename T> struct Maybe { bool has; T value; };
template <typename T> Maybe<T> Nothing() { return Maybe<T>{false, T()}; }
template <typename T> Maybe<T> Just(T v) { return Maybe<T>{true, v}; }
struct Detector { int accepted; void AcceptSideEffects() { accepted++; } };
static Maybe<int> collect(Detector* d, int x) {
  // As V8 writes it: \`return (detector.AcceptSideEffects(), value);\`.
  if (x > 2) return (d->AcceptSideEffects(), Nothing<int>());
  return Just(x * 7);
}
extern "C" int yk_comma(int x) {
  Detector d{0};
  Maybe<int> m = collect(&d, x);
  Maybe<int> n = (d.AcceptSideEffects(), m);
  return d.accepted * 1000 + (n.has ? 100 : 0) + (n.has ? n.value : 0);
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    const ours = [0, 2, 3, 9].map((x) => String(linked.call("yk_comma", x)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_comma(atoi(v[i]))); }`,
        ["0", "2", "3", "9"],
      ).split("\n"),
    );
    expect(ours).toEqual(["1100", "1114", "2000", "2000"]);
  }, 300_000);

  it("an empty tag class's typeid, written in its namespace, and V8_ASSUME (isolate.cc)", () => {
    const file = join(work, "tag.cpp");
    // (As libstdc++'s _Sp_counted_ptr_inplace::_M_get_deleter writes it: \`__ti ==
    // typeid(_Sp_make_shared_tag)\` in std, the tag an empty class never laid out.)
    writeFileSync(
      file,
      `#include <typeinfo>
namespace ns {
struct Tag {};
struct Base { virtual bool is(const std::type_info& t) const = 0; virtual ~Base() {} };
template <typename T> struct Box : Base {
  T v;
  explicit Box(T x) : v(x) {}
  bool is(const std::type_info& t) const override { return t == typeid(Tag); }
};
}
extern "C" int yk_tag(int x) {
  __builtin_assume(x >= 0);
  ns::Box<int> b(x);
  ns::Base* p = &b;
  return (p->is(typeid(ns::Tag)) ? 100 : 0) + (p->is(typeid(ns::Base)) ? 10 : 0) + b.v;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [0, 7, 42].map((x) => String(linked.call("yk_tag", x)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_tag(atoi(v[i]))); }`,
        ["0", "7", "42"],
      ).split("\n"),
    );
    expect(ours).toEqual(["100", "107", "142"]);
  }, 300_000);

  it("a base named by the class's own member alias, `Super::get` (elements.cc's FixedDoubleArray)", () => {
    const file = join(work, "super.cpp");
    writeFileSync(
      file,
      `struct HeapObject { long tag; };
struct P { char pad[24]; };
template <class Derived, class ShapeT, class Super = HeapObject>
class PrimitiveArrayBase : public Super {
 public:
  using ElementT = typename ShapeT::ElementT;
  ElementT get(int i) { return data[i]; }
  void set(int i, ElementT v) { data[i] = v; }
  ElementT data[4];
};
// (Another class's Super, of the same last name, declared first.)
class Other : public P { public: using Super = P; int other() { return 1; } };
struct DoubleShape { using ElementT = double; };
class DoubleArr : public PrimitiveArrayBase<DoubleArr, DoubleShape> {
  using Super = PrimitiveArrayBase<DoubleArr, DoubleShape>;
 public:
  double get_scalar(int i);
  void set(int i, double v);
};
double DoubleArr::get_scalar(int i) { return Super::get(i); }
void DoubleArr::set(int i, double v) { if (v != v) v = 0; Super::set(i, v); }
extern "C" int yk_sup(int x) {
  DoubleArr a;
  a.tag = 1;
  a.set(0, x * 1.5);
  a.set(1, 2.0);
  Other o;
  return (int)(a.get_scalar(0) * 10 + a.get_scalar(1)) + (int)a.tag * 1000 + o.other() * 10000;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    const ours = [0, 7, -4].map((x) => String(linked.call("yk_sup", x)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_sup(atoi(v[i]))); }`,
        ["0", "7", "-4"],
      ).split("\n"),
    );
    expect(ours).toEqual(["11002", "11107", "10942"]);
  }, 300_000);

  it("std::make_shared, its control block's _M_get_deleter included (isolate.cc's counters)", () => {
    const file = join(work, "shared.cpp");
    writeFileSync(
      file,
      `#include <memory>
struct Counters { int x; explicit Counters(int v) : x(v) {} };
extern "C" int yk_shared(int v) {
  std::shared_ptr<Counters> p = std::make_shared<Counters>(v);
  return p->x;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    expect(
      r.functions.some(
        (f) => f.name.includes("_Sp_counted_ptr_inplace") && f.name.includes("_M_get_deleter"),
      ),
    ).toBe(true);
  }, 300_000);
});
