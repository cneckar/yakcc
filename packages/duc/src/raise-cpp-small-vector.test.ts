// SPDX-License-Identifier: Apache-2.0
// An address taken in a template's instance, which clang spells as the template does and does not
// desugar (#1564, for V8's `DateBuffer`, `base::SmallVector<char, 128>`): `&inline_storage_`,
// `typename std::aligned_storage<sizeof(char) * kInlineSize, ..>::type *`, and the address of an
// allocator whose argument is an alias's static member, `Writer<Buffer::kInlineSize> *`, in a
// variadic function template. Each is the address of its operand's type. A record made by a
// conditional, `c ? f() : g()`, is made where it goes, with no copy (C++17). Equal to the same C++
// compiled natively.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-small-vector-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("an address an instance spells as its template does", () => {
  it("V8's SmallVector shape: its inline storage, and an allocator on it", () => {
    const file = join(work, "sv.cpp");
    writeFileSync(
      file,
      `#include <cstddef>
#include <cstring>
#include <memory>
#include <type_traits>
namespace yk {
template <typename T, size_t kSize, typename Allocator = std::allocator<T>>
class SmallVector {
 public:
  static constexpr size_t kInlineSize = kSize;
  T* data() { return begin_; }
  size_t size() const { return end_ - begin_; }
  void resize_no_init(size_t n) { end_ = begin_ + (n < kInlineSize ? n : kInlineSize); }
  bool is_big() const { return begin_ != inline_storage_begin(); }
 private:
  T* inline_storage_begin() { return reinterpret_cast<T*>(&inline_storage_); }
  const T* inline_storage_begin() const { return reinterpret_cast<const T*>(&inline_storage_); }
  [[no_unique_address]] Allocator allocator_;
  T* begin_ = inline_storage_begin();
  T* end_ = begin_;
  typename std::aligned_storage<sizeof(T) * kInlineSize, alignof(T)>::type inline_storage_;
};
class Alloc {
 public:
  virtual ~Alloc() = default;
  virtual char* allocate(unsigned n) = 0;
};
template <std::size_t kInlineSize>
class Writer final : public Alloc {
 public:
  using Vec = SmallVector<char, kInlineSize>;
  explicit Writer(Vec* v) : v_(v) {}
  char* allocate(unsigned n) override { v_->resize_no_init(n); return v_->data(); }
 private:
  Vec* v_;
};
using Buffer = SmallVector<char, 16>;
namespace {
template <class... Args>
Buffer Format(Args... xs) {
  Buffer b;
  Writer<Buffer::kInlineSize> w(&b);
  Alloc* a = &w;
  char* p = a->allocate(3);
  int x = (xs + ...);
  p[0] = (char)('0' + x % 10); p[1] = (char)('0' + x / 10 % 10); p[2] = 0;
  return b;
}
}
Buffer Format1(int x) { return Format(x); }
Buffer Format2(int x, int y) { return Format(x, y); }
}
extern "C" long yk_sv(int x) {
  if (x > 50) {
    yk::Buffer b = yk::Format2(x, 1);
    return (long)b.size() * 1000 + b.data()[0] * 10 + b.data()[1] + (b.is_big() ? 7 : 0);
  }
  yk::Buffer b = yk::Format1(x);
  return (long)b.size() * 1000 + b.data()[0] * 10 + b.data()[1] + (b.is_big() ? 7 : 0);
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r);
    expect(skipped).toEqual([]);
    const sv = vectors.find((v) => v.name === "yk_sv");
    expect(sv?.unreturned).toBe(0);
    expect(checkVectors(linkRaised(r), sv as never).failures).toEqual([]);
  }, 900_000);
  it("a record made by a conditional is made where it goes, as C++17 elides the copy", () => {
    const file = join(work, "cond.cpp");
    writeFileSync(
      file,
      `namespace yk {
int copies = 0;
struct Self {
  Self* self;
  long v;
  explicit Self(long x) : self(this), v(x) {}
  Self(const Self& o) : self(this), v(o.v + 1000) { copies++; }
};
Self make(long x) { return Self(x); }
Self twice(long x) { Self s(x * 2); return s; }
}
extern "C" long yk_cond(long x) {
  yk::copies = 0;
  yk::Self kept(x + 7);
  yk::Self a = x > 0 ? yk::make(x) : yk::twice(x);
  yk::Self b = x % 3 == 0 ? yk::make(1) : x % 3 == 1 ? yk::twice(x) : kept;
  return a.v * 7 + b.v * 3 + (a.self == &a ? 1 : 0) * 100000 + (b.self == &b ? 1 : 0) * 200000 +
         yk::copies * 1000000;
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r);
    expect(skipped).toEqual([]);
    const cond = vectors.find((v) => v.name === "yk_cond");
    expect(cond?.unreturned).toBe(0);
    expect(checkVectors(linkRaised(r), cond as never).failures).toEqual([]);
  }, 900_000);
});
