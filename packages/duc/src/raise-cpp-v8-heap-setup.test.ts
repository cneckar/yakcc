// SPDX-License-Identifier: Apache-2.0
// Five of V8's heap-setup refusals (#1564, for #1563 stage 0), each reduced to the C++ that makes it:
// - `HeapObject::kMapOffset`, a `static constexpr int` initialized by
//   `offsetof(HeapObjectLayout, map_)`, read in a function (`Heap::CreateReadOnlyObjects`): the
//   offsetof is in the constant's declaration, not the function's.
// - `Representation::Smi()`, `return Representation(kSmi);`: `v8::internal::Representation` is the
//   class, not the enumeration `wasm::ValueTypeBase::Representation` deeper in the namespace.
// - `PrimitiveArrayBase<ByteArray, ByteArrayShape, HeapObject>`'s constructor: the template's first
//   declaration is a friend in `FactoryBase`, and `FactoryBase<Factory>` is explicitly instantiated
//   before the template is defined, so clang dumps the specialization inside that friend; it was
//   taken for a member of `FactoryBase<Factory>` and found no layout.
// - `Dictionary<Derived, Shape>::Dictionary(Address)`'s base, `HashTable<Derived, Shape>(ptr)`:
//   V8's `extern template class HashTable<class NameDictionary, ..>` spells the argument's tag,
//   and clang's type of the instance keeps it.
// - `StringTable::Data::Resize`'s `new (capacity) Data(capacity)`: a class's own `operator new`
//   (and its `operator delete`, `unique_ptr`'s), static members, called; and `StringTable::Data`
//   found as the class nested in `StringTable`, among V8's other classes named `Data`.
// - `new ReadOnlySpace(heap)`, of a `Malloced` class whose `operator new` another unit defines:
//   that one, by its symbol, not a class's of the unit alike in name and type
//   (`DISALLOW_NEW_AND_DELETE()`'s, which aborts).
// - `String::kMaxIntegerIndexSize`, `std::min(..)` of a constant: a constant read in a function
//   whose initializer makes temporaries, which are declared before it.
// - `CallOnce<void *>(once, init, arg)` (V8's own `base/once.h`, `RandomNumberGenerator`'s): its
//   `std::function<void()>`, which clang lays out as `function<void (void)>`, and its lambda's
//   capture of a type ending in a word (`FunctionWithArgs<void *>::type`), not a named member.
// - `TaggedArrayBase::kDefaultMode`, `std::is_same_v<T, int> ? 0 : 3` in a class template: the
//   variable template's instance is a variable, its type trait of its own arguments.
// - `table->kElementsStartOffset` (`Deserializer::ReadObject`): a static member read through a
//   smart pointer's `operator->`, a call, which is made, then the class's constant read.
// Each equal to the same C++ compiled natively.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { v8HeapSetupArgs } from "./__fixtures__/v8-heap-setup-library.js";
import { C_LIBRARY, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-v8-heap-setup-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The program compiled natively, run on its arguments: what it prints. */
function native(file: string, main: string, args: string[]): string {
  const src = join(work, "main.cpp");
  writeFileSync(src, `#include <cstdio>\n#include <cstdlib>\n#include "${file}"\n${main}`);
  const bin = join(work, "main");
  execFileSync("clang++", ["-std=c++20", "-o", bin, src]);
  return execFileSync(bin, args, { encoding: "utf8" }).trim();
}

describe.skipIf(!hasClang)("V8's heap-setup refusals, raised", () => {
  it("an offsetof in a static constexpr member read by a function", () => {
    const file = join(work, "offset.cpp");
    writeFileSync(
      file,
      `#include <cstddef>
#include <cstdint>
#pragma pack(push)
#pragma pack(4)
template <typename T> class TaggedMember { public: constexpr TaggedMember() = default; uint32_t ptr_; };
class Map;
class HeapObjectLayout {
 public:
  int size() const { return 4; }
 private:
  uint32_t hash_;
  TaggedMember<Map> map_;
  friend class HeapObject;
};
#pragma pack(pop)
class HeapObject {
 public:
  static constexpr int kMapOffset = offsetof(HeapObjectLayout, map_);
  static constexpr int kHeaderSize = sizeof(HeapObjectLayout);
  static constexpr int kAfterMap = kMapOffset + 4;
};
extern "C" int yk_off(int x) {
  return x * 100 + HeapObject::kMapOffset * 10 + HeapObject::kHeaderSize + HeapObject::kAfterMap;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    const ours = [0, 1, 7].map((x) => String(linked.call("yk_off", x)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_off(atoi(v[i]))); }`,
        ["0", "1", "7"],
      ).split("\n"),
    );
    expect(ours).toEqual(["56", "156", "756"]);
  }, 300_000);

  it("a class's own name where an enumeration elsewhere has it", () => {
    const file = join(work, "rep.cpp");
    writeFileSync(
      file,
      `#include <cstdint>
namespace v8 { namespace internal {
namespace wasm {
class ValueTypeBase {
 public:
  enum Representation : uint32_t { kRef, kI32 };
  Representation r_;
  Representation get() const { return r_; }
};
}
class Representation {
 public:
  enum Kind { kNone, kSmi, kDouble, kHeapObject, kTagged, kWasmValue, kNumRepresentations };
  constexpr Representation() : kind_(kNone) {}
  static constexpr Representation Smi() { return Representation(kSmi); }
  static constexpr Representation FromKind(Kind kind) { return Representation(kind); }
  Kind kind() const { return static_cast<Kind>(kind_); }
 private:
  explicit constexpr Representation(Kind k) : kind_(k) {}
  int8_t kind_;
};
} }
extern "C" int yk_rep(int k) {
  using v8::internal::Representation;
  v8::internal::wasm::ValueTypeBase b{v8::internal::wasm::ValueTypeBase::kI32};
  return b.get() * 100 + Representation::Smi().kind() * 10 +
         Representation::FromKind(static_cast<Representation::Kind>(k)).kind();
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    const ours = [0, 3, 5].map((k) => String(linked.call("yk_rep", k)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_rep(atoi(v[i]))); }`,
        ["0", "3", "5"],
      ).split("\n"),
    );
    expect(ours).toEqual(["110", "113", "115"]);
  }, 300_000);
  it("a class template whose first declaration is a friend in a class explicitly instantiated", () => {
    const file = join(work, "friend.cpp");
    writeFileSync(
      file,
      `#include <cstdint>
#include <cstddef>
namespace v8 { namespace internal {
class HeapObject { public: uint32_t map_; };
template <typename Impl>
class FactoryBase {
 public:
  int Make(int n);
 private:
  template <class Derived, class Shape, class Super>
  friend class PrimitiveArrayBase;
};
class Factory : public FactoryBase<Factory> {};
extern template class FactoryBase<Factory>;
struct ByteArrayShape { static constexpr int kElementSize = 1; };
template <class Derived, class Shape, class Super = HeapObject>
class PrimitiveArrayBase : public Super {
 public:
  explicit PrimitiveArrayBase(size_t n) : length_(static_cast<uint32_t>(n) * Shape::kElementSize) {}
  uint32_t length() const { return length_; }
 private:
  uint32_t length_;
};
class ByteArray : public PrimitiveArrayBase<ByteArray, ByteArrayShape> {
 public:
  explicit ByteArray(size_t n) : PrimitiveArrayBase(n) {}
};
template <typename Impl>
int FactoryBase<Impl>::Make(int n) {
  PrimitiveArrayBase<ByteArray, ByteArrayShape, HeapObject> a(n);
  return (int)a.length() + 1;
}
template class FactoryBase<Factory>;
}}
extern "C" int yk_make(int n) { v8::internal::Factory f; return f.Make(n); }
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    const ours = [0, 7, 300].map((n) => String(linked.call("yk_make", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_make(atoi(v[i]))); }`,
        ["0", "7", "300"],
      ).split("\n"),
    );
    expect(ours).toEqual(["1", "8", "301"]);
  }, 300_000);
  it("a base's constructor where an extern template spelled its argument's tag (`HashTable<class NameDictionary, ..>`)", () => {
    const file = join(work, "dict.cpp");
    writeFileSync(
      file,
      `#include <cstdint>
namespace v8 { namespace internal {
using Address = uintptr_t;
class HeapObject { public: explicit HeapObject(Address p) : ptr_(p) {} Address ptr_; };
class HashTableBase : public HeapObject { public: explicit inline HashTableBase(Address p) : HeapObject(p) {} };
template <typename Derived, typename Shape>
class HashTable : public HashTableBase {
 public:
  explicit inline HashTable(Address ptr);
  int cap() const { return (int)(ptr_ & 0xff); }
};
template <typename Derived, typename Shape>
class Dictionary : public HashTable<Derived, Shape> {
  using DerivedHashTable = HashTable<Derived, Shape>;
 public:
  using TodoShape = Shape;
  explicit inline Dictionary(Address ptr);
};
template <typename Derived, typename Shape>
class BaseNameDictionary : public Dictionary<Derived, Shape> {
 public:
  explicit inline BaseNameDictionary(Address ptr);
};
class NameDictionaryShape {};
extern template class HashTable<class NameDictionary, NameDictionaryShape>;
extern template class Dictionary<class NameDictionary, NameDictionaryShape>;
class NameDictionary : public BaseNameDictionary<NameDictionary, NameDictionaryShape> {
 public:
  explicit inline NameDictionary(Address ptr);
};
template <typename Derived, typename Shape>
Dictionary<Derived, Shape>::Dictionary(Address ptr) : HashTable<Derived, Shape>(ptr) {}
template <typename Derived, typename Shape>
BaseNameDictionary<Derived, Shape>::BaseNameDictionary(Address ptr) : Dictionary<Derived, Shape>(ptr) {}
NameDictionary::NameDictionary(Address ptr) : BaseNameDictionary<NameDictionary, NameDictionaryShape>(ptr) {}
#if 1
template <typename Derived, typename Shape>
HashTable<Derived, Shape>::HashTable(Address ptr) : HashTableBase(ptr) {}
#endif
template class HashTable<NameDictionary, NameDictionaryShape>;
template class Dictionary<NameDictionary, NameDictionaryShape>;
int Cap(Address p) { NameDictionary d(p); return d.cap(); }
}}
extern "C" int yk_dict(int p) { return v8::internal::Cap(p) + 1; }
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    const ours = [0, 7, 300].map((n) => String(linked.call("yk_dict", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_dict(atoi(v[i]))); }`,
        ["0", "7", "300"],
      ).split("\n"),
    );
    expect(ours).toEqual(["1", "8", "45"]);
  }, 300_000);

  it("a class's own operator new and delete (`new (capacity) Data(capacity)`), in a nested class one of many of its name", () => {
    const file = join(work, "pnew.cpp");
    writeFileSync(
      file,
      `#include <cstdlib>
#include <cstddef>
#include <memory>
namespace v8 { class Data { public: Data() : x_(1) {} int x_; }; }
namespace v8 { namespace internal { class Data; }
namespace internal {

class StringTable {
 public:
  class Data;
  int Grow(int n);
 private:
  Data* data_ = nullptr;
};
class StringTable::Data {
 public:
  void* operator new(size_t size, int capacity);
  void operator delete(void* p);
  static std::unique_ptr<Data> New(int capacity);
  static std::unique_ptr<Data> Resize(std::unique_ptr<Data> data, int capacity);
  int sum() const { int s = capacity_ + (previous_ ? previous_->sum() : 0); for (int i = 0; i < capacity_; i++) s += slots_[i]; return s; }
 private:
  explicit Data(int capacity) : capacity_(capacity) { for (int i = 0; i < capacity; i++) slots_[i] = i * 3; }
  std::unique_ptr<Data> previous_;
  int capacity_;
  int slots_[1];
};
void* StringTable::Data::operator new(size_t size, int capacity) {
  return std::malloc(size + sizeof(int) * (capacity > 0 ? capacity - 1 : 0));
}
void StringTable::Data::operator delete(void* p) { std::free(p); }
std::unique_ptr<StringTable::Data> StringTable::Data::New(int capacity) {
  return std::unique_ptr<Data>(new (capacity) Data(capacity));
}
std::unique_ptr<StringTable::Data> StringTable::Data::Resize(std::unique_ptr<Data> data, int capacity) {
  std::unique_ptr<Data> new_data(new (capacity) Data(capacity));
  new_data->previous_ = std::move(data);
  return new_data;
}
int StringTable::Grow(int n) { auto d = Data::Resize(Data::New(n), n + 2); return d->sum(); }
}}
extern "C" int yk_grow(int n) { v8::internal::StringTable t; return t.Grow(n); }
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [0, 1, 5].map((n) => String(linked.call("yk_grow", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_grow(atoi(v[i]))); }`,
        ["0", "1", "5"],
      ).split("\n"),
    );
    expect(ours).toEqual(["5", "13", "105"]);
  }, 300_000);

  it("a class's operator new another unit defines, not one of its unit alike in name and type", () => {
    writeFileSync(
      join(work, "malloced.h"),
      `#include <cstddef>
#include <cstdlib>
struct Malloced { static void* operator new(size_t n); static void operator delete(void* p); };
struct NoHeap { void* operator new(size_t) { std::abort(); } void operator delete(void*) { std::abort(); } int z; };
`,
    );
    const alloc = join(work, "malloced.cpp");
    writeFileSync(
      alloc,
      `#include "malloced.h"
void* Malloced::operator new(size_t n) { return std::malloc(n); }
void Malloced::operator delete(void* p) { std::free(p); }
`,
    );
    const use = join(work, "space.cpp");
    writeFileSync(
      use,
      `#include "malloced.h"
struct Space : Malloced { int x; };
extern "C" int yk_space(int x) { Space* s = new Space(); s->x = x; int r = s->x + 1; delete s; return r; }
extern "C" int yk_no_heap(NoHeap* n) { return n->z; }
`,
    );
    const r = raise({ kind: "c", files: [use, alloc], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    expect(linked.call("yk_space", 41)).toBe(42);
  }, 300_000);

  it("a constant whose initializer makes temporaries (`std::min(16, a * 2)`), read in a function", () => {
    const file = join(work, "min.cpp");
    writeFileSync(
      file,
      `#include <algorithm>
struct S { static constexpr int a = 10; static constexpr int b = std::min(16, a * int(8 / sizeof(int))); };
extern "C" int yk_fits(int n) { return n <= S::b ? 1 : 0; }
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [15, 16, 17].map((n) => String(linked.call("yk_fits", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_fits(atoi(v[i]))); }`,
        ["15", "16", "17"],
      ).split("\n"),
    );
    expect(ours).toEqual(["1", "1", "0"]);
  }, 300_000);

  it("V8's CallOnce, its std::function<void()> and its lambda's capture of a member type", () => {
    const file = join(work, "once.cpp");
    writeFileSync(
      file,
      `#include "src/base/once.h"
namespace v8::base {
void CallOnceImpl(OnceType* once, std::function<void()> init_func) {
  uint8_t expected = ONCE_STATE_UNINITIALIZED;
  if (once->compare_exchange_strong(expected, ONCE_STATE_EXECUTING_FUNCTION)) {
    init_func();
    once->store(ONCE_STATE_DONE);
  }
}
}
static int seeded = 0;
static void seed(void* p) { seeded += *static_cast<int*>(p); }
extern "C" int yk_seed(int x) {
  static v8::base::OnceType once{v8::base::ONCE_STATE_UNINITIALIZED};
  v8::base::CallOnce<void*>(&once, &seed, static_cast<void*>(&x));
  v8::base::CallOnce<void*>(&once, &seed, static_cast<void*>(&x));
  return seeded;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: v8HeapSetupArgs() });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [5, 7].map((n) => String(linked.call("yk_seed", n)));
    const main = join(work, "once-main.cpp");
    writeFileSync(
      main,
      `#include <cstdio>\n#include "${file}"\nint main() { printf("%d\\n", yk_seed(5)); printf("%d\\n", yk_seed(7)); }\n`,
    );
    const bin = join(work, "once-main");
    execFileSync("clang++", [...v8HeapSetupArgs(), "-o", bin, main]);
    expect(ours).toEqual(execFileSync(bin, { encoding: "utf8" }).trim().split("\n"));
    expect(ours).toEqual(["5", "5"]);
  }, 300_000);

  it("a class template's constant of a variable template's instance (`std::is_same_v<T, int>`)", () => {
    const file = join(work, "mode.cpp");
    writeFileSync(
      file,
      `#include <type_traits>
template <class T> struct W { static constexpr int kDefaultMode = std::is_same_v<T, int> ? 0 : 3; };
extern "C" int yk_modes(int x) { return x * 100 + W<int>::kDefaultMode * 10 + W<long>::kDefaultMode; }
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [0, 4].map((n) => String(linked.call("yk_modes", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_modes(atoi(v[i]))); }`,
        ["0", "4"],
      ).split("\n"),
    );
    expect(ours).toEqual(["3", "403"]);
  }, 300_000);

  it("a static member read through an overloaded operator-> (`table->kElementsStartOffset`)", () => {
    const file = join(work, "arrow.cpp");
    writeFileSync(
      file,
      `static int calls = 0;
template <class T> struct Tagged { T* p; T* operator->() const { calls++; return p; } };
struct Table { static constexpr int kElementsStartOffset = 16; int x; };
extern "C" int yk_g7(int n) { Table t{n}; Tagged<Table> h{&t}; return n - h->kElementsStartOffset + h->x + 100 * calls; }
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [20, -3].map((n) => String(linked.call("yk_g7", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_g7(atoi(v[i]))); }`,
        ["20", "-3"],
      ).split("\n"),
    );
  }, 300_000);
  it("a constant whose initializer is a chain hundreds deep (`ExternalReferenceTable::kSize`)", () => {
    const file = join(work, "deep.cpp");
    const chain = Array.from({ length: 600 }, () => "1").join(" + ");
    writeFileSync(
      file,
      `struct Table { static constexpr int kDeep = ${chain}; static constexpr int kSize = kDeep + 2 * (1 + 1 + 1); };
extern "C" int yk_g6(int n) { return n < Table::kSize ? 1 : 0; }
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [605, 606, 607].map((n) => String(linked.call("yk_g6", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_g6(atoi(v[i]))); }`,
        ["605", "606", "607"],
      ).split("\n"),
    );
    expect(ours).toEqual(["1", "0", "0"]);
  }, 300_000);
  it("a member that calls the namespace's function of its name, which another unit defines", () => {
    const file = join(work, "mmap.cpp");
    const other = join(work, "allocation.cpp");
    writeFileSync(
      file,
      `namespace v8 { namespace internal {
void* GetRandomMmapAddr();
struct Heap { static void* GetRandomMmapAddr() { return v8::internal::GetRandomMmapAddr(); } };
struct Other { void* GetRandomMmapAddr() { return nullptr; } };
}}
extern "C" long yk_g9(long n) {
  v8::internal::Other o;
  return n + (long)v8::internal::Heap::GetRandomMmapAddr() + (long)o.GetRandomMmapAddr();
}
`,
    );
    writeFileSync(
      other,
      "namespace v8 { namespace internal { void* GetRandomMmapAddr() { return (void*)4096; } }}\n",
    );
    const r = raise({ kind: "c", files: [file, other], args: ["-std=c++20"], roots: ["yk_g9"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [5n, -4096n].map((n) => String(linked.call("yk_g9", n)));
    expect(ours).toEqual(
      native(
        file,
        `#include "${other}"
int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%ld\\n", yk_g9(atol(v[i]))); }`,
        ["5", "-4096"],
      ).split("\n"),
    );
  }, 300_000);
  it("an explicit specialization whose argument is a typedef (`StrongRootAllocator<Address>`)", () => {
    const file = join(work, "strong.cpp");
    writeFileSync(
      file,
      `#include <cstdint>
namespace v8 { namespace internal {
using Address = uintptr_t;
struct Heap { int roots; };
class StrongRootAllocatorBase {
 public:
  explicit StrongRootAllocatorBase(Heap* h) : heap_(h) {}
  Heap* heap() const { return heap_; }
 private:
  Heap* heap_;
};
template <typename T> class StrongRootAllocator;
template <> class StrongRootAllocator<Address> : public StrongRootAllocatorBase {
 public:
  explicit StrongRootAllocator(Heap* heap) : StrongRootAllocatorBase(heap) { heap->roots++; }
};
}}
extern "C" int yk_g8(int n) {
  v8::internal::Heap h{n};
  v8::internal::StrongRootAllocator<v8::internal::Address> a(&h);
  v8::internal::StrongRootAllocator<unsigned long> b(&h);
  return a.heap()->roots * 2 + b.heap()->roots;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"], roots: ["yk_g8"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [5, -2].map((n) => String(linked.call("yk_g8", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_g8(atoi(v[i]))); }`,
        ["5", "-2"],
      ).split("\n"),
    );
  }, 300_000);
  it("a class named alone where another's specialization is spelled by a typedef (`atomic<long>`)", () => {
    // (V8's read-only-deserializer.cc: libstdc++'s `atomic_load_explicit` reads through
    // `atomic<long>`, named in its namespace, and a typedef's specialization's layout of another
    // `box` must not stand for it.)
    const file = join(work, "alone.cpp");
    writeFileSync(
      file,
      `namespace s {
template <class T> struct base { T v; T get() const volatile { return v; } };
template <class T> struct box;
template <> struct box<long> : base<long> {};
template <class T> T load(const volatile box<T>* p) { return p->get(); }
}
namespace o {
using L = long;
template <class T> struct box;
template <> struct box<L> { char c; char d; };
}
extern "C" long yk_g10(long n) {
  o::box<long> other{1, 2};
  s::box<long> b;
  b.v = n * 3;
  return s::load(&b) + other.d;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"], roots: ["yk_g10"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [5n, -3n].map((n) => String(linked.call("yk_g10", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%ld\\n", yk_g10(atol(v[i]))); }`,
        ["5", "-3"],
      ).split("\n"),
    );
  }, 300_000);
  it("a template's argument qualified from the global scope (`unique_ptr< ::v8::PageAllocator::SharedMemoryMapping>`)", () => {
    const file = join(work, "global-scope.cpp");
    writeFileSync(
      file,
      `#include <memory>
#include <vector>
namespace v8 { struct PageAllocator { struct SharedMemoryMapping { int size; }; }; }
namespace v8 { namespace internal {
struct Space {
  explicit Space(std::vector<std::unique_ptr< ::v8::PageAllocator::SharedMemoryMapping>>&& m) : mappings(std::move(m)) {}
  std::vector<std::unique_ptr< ::v8::PageAllocator::SharedMemoryMapping>> mappings;
};
}}
extern "C" int yk_g11(int n) {
  std::vector<std::unique_ptr< ::v8::PageAllocator::SharedMemoryMapping>> v;
  v.push_back(std::make_unique< ::v8::PageAllocator::SharedMemoryMapping>(v8::PageAllocator::SharedMemoryMapping{n}));
  v8::internal::Space s(std::move(v));
  return s.mappings[0]->size * 2 + (int)s.mappings.size();
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"], roots: ["yk_g11"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [5, -3].map((n) => String(linked.call("yk_g11", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_g11(atoi(v[i]))); }`,
        ["5", "-3"],
      ).split("\n"),
    );
  }, 300_000);
  it("a class template's instance by an enumeration's value, its default argument left out (`SharedMutexGuard<kShared>`)", () => {
    const file = join(work, "guard.cpp");
    writeFileSync(
      file,
      `namespace v8 { namespace base {
enum class NullBehavior { kRequireNotNull, kIgnoreIfNull };
enum MutexSharedType : bool { kShared = true, kExclusive = false };
struct SharedMutex { int readers; int writers; };
template <MutexSharedType kIsShared, NullBehavior Behavior = NullBehavior::kRequireNotNull>
class SharedMutexGuard final {
 public:
  explicit SharedMutexGuard(SharedMutex* m) : m_(m) { if (kIsShared) m_->readers++; else m_->writers++; }
  ~SharedMutexGuard() { if (kIsShared) m_->readers--; else m_->writers--; }
  int seen() const { return m_->readers * 10 + m_->writers; }
 private:
  SharedMutex* m_;
};
}}
extern "C" int yk_g12(int n) {
  v8::base::SharedMutex m{n, 0};
  int r;
  { v8::base::SharedMutexGuard<v8::base::kShared> g(&m); r = g.seen(); }
  return r * 100 + m.readers;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"], roots: ["yk_g12"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [5, -3].map((n) => String(linked.call("yk_g12", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_g12(atoi(v[i]))); }`,
        ["5", "-3"],
      ).split("\n"),
    );
  }, 300_000);
  // V8's `Builtins` is over 512 MiB of clang's JSON (one member function per builtin), so its
  // member typedefs are read one declaration at a time, not from the class read whole. The
  // nested class's alias template `W` is not one of its own typedefs; the outer `W` is. (A type
  // trait's names are resolved through them: `__is_same(Wide, long long)` in the nested class.)
  it("a method's types through its classes' member typedefs, read one by one", () => {
    const file = join(work, "members.cpp");
    writeFileSync(
      file,
      `namespace v8 { namespace internal {
struct Builtins {
  typedef short W;
  using Wide = long long;
  template <class T> using Ptr = T*;
  static constexpr W Narrow(int v) { return static_cast<W>(v * 3 + (__is_same(W, short) ? 1 : 0)); }
  struct Table {
    template <class T> using W = T;
    Wide sum(W<int> a, Ptr<int> b) const {
      return static_cast<Wide>(a) * 1000000007LL + *b + (__is_same(Wide, long long) ? 500 : 0);
    }
  };
};
}}
extern "C" int yk_g13(int n) {
  int k = n + 1;
  v8::internal::Builtins::Table t;
  long long s = t.sum(n, &k);
  return v8::internal::Builtins::Narrow(n * 10000) + (int)(s % 1000);
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"], roots: ["yk_g13"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [5, -3].map((n) => String(linked.call("yk_g13", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_g13(atoi(v[i]))); }`,
        ["5", "-3"],
      ).split("\n"),
    );
  }, 300_000);

  // V8's objects.cc: `VMState<v8::EXTERNAL>` and `SharedMutexGuard<v8::base::kShared>` beside
  // other instances of their templates, `EXTERNAL` also another enumeration's (of another value);
  // `std::hex` bound to a reference to a function; libstdc++'s `operator&=`, a reference to an
  // assignment.
  it("instances by scoped enumerators, a reference to a function and to an assignment", () => {
    const file = join(work, "objects.cpp");
    writeFileSync(
      file,
      `namespace v8 {
enum StateTag : unsigned short { JS, GC, PARSER, BYTECODE_COMPILER, COMPILER, OTHER, EXTERNAL };
namespace internal {
enum class Kind { NONE, A, B, C, D, EXTERNAL };
template <StateTag Tag> class VMState {
 public:
  explicit VMState(int* where) : where_(where), saved_(*where) { *where_ = Tag * 10 + saved_; }
  ~VMState() { *where_ = saved_; }
  int now() const { return *where_; }
 private:
  int* where_;
  int saved_;
};
int Twice(int x) { return 2 * x; }
int Apply(int (&f)(int), int x) { return f(x) + 1; }
int& AndWith(int& a, int b) { return a &= b; }
int& Shifted(int& a, int b) { return a <<= b; }
}}
extern "C" int yk_g16(int n) {
  int state = n;
  int seen;
  { v8::internal::VMState<v8::EXTERNAL> s(&state); seen = s.now(); }
  { v8::internal::VMState<v8::GC> g(&state); seen = seen * 100 + g.now(); }
  int bits = n | 0x5c;
  int& r = v8::internal::AndWith(bits, 0x3a);
  r += 1;
  int sh = n;
  v8::internal::Shifted(sh, 3) += 1;
  return seen * 1000 + bits * 10 + v8::internal::Apply(v8::internal::Twice, sh) + (int)v8::internal::Kind::EXTERNAL;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"], roots: ["yk_g16"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    const ours = [5, -3].map((n) => String(linked.call("yk_g16", n)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_g16(atoi(v[i]))); }`,
        ["5", "-3"],
      ).split("\n"),
    );
  }, 300_000);
});
