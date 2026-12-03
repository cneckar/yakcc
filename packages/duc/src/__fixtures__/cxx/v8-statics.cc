// What V8's heap setup needs of C++ statics and offsetof (DEC-DUC-V8-OBJECT-MODEL-001):
// - a constexpr std::initializer_list of records (setup-heap-internal.cc's string tables), read
//   by a range-for;
// - offsetof through a macro, of a nested member and an array element, in functions of the same
//   name in different namespaces (Isolate::FromHeap's OFFSET_OF(Isolate, heap_)).
#include <cstddef>
#include <cstring>
#include <initializer_list>

enum class Root : unsigned short { kA = 3, kB = 7, kC = 11 };
struct Init {
  const char* contents;
  Root index;
};
constexpr std::initializer_list<Init> kTable{{"alpha", Root::kA}, {"be", Root::kB}, {"", Root::kC}};
constexpr std::initializer_list<int> kEmpty{};

int table_sum() {
  int n = 0;
  for (const Init& e : kTable) n += static_cast<int>(e.index) * 100 + static_cast<int>(strlen(e.contents));
  return n + static_cast<int>(kTable.size()) * 1000 + static_cast<int>(kEmpty.size());
}

namespace a {
struct S {
  int x;
  struct {
    char c;
    double d;
  } in;
  int arr[4];
};
}  // namespace a
#define OFF(t, f) offsetof(t, f)
namespace b {
int g(int i) { return static_cast<int>(OFF(a::S, in.d) + offsetof(a::S, arr[2])) + i; }
}  // namespace b
int g(long i) { return static_cast<int>(offsetof(a::S, x) + offsetof(a::S, in)) + static_cast<int>(i); }
int offsets(int i) { return b::g(i) * 1000 + g(static_cast<long>(i)); }

// V8's flags (src/flags/flag-definitions.h): a read-only flag is a static constexpr member of
// FlagValues, read through the object as the others are (`v8_flags.single_generation`).
template <typename T>
struct FlagValue {
  constexpr FlagValue(T v) : value_(v) {}
  constexpr operator T() const { return value_; }
  T value_;
};
struct FlagValues {
  FlagValue<int> full{5};
  static constexpr FlagValue<bool> single_generation{true};
  static constexpr FlagValue<int> limit{40};
};
FlagValues v8_flags;
int flags_read(int i) {
  if (v8_flags.single_generation) return v8_flags.full + v8_flags.limit + i;
  return -1;
}

// V8's MemsetPointer (src/utils/memcopy.h), as it is on x64: `cld; rep ; stosq`.
using Address = unsigned long;
#define STOS "stosq"
inline void MemsetPointer(Address* dest, Address value, size_t counter) {
  asm volatile(
      "cld;"
      "rep ; " STOS
      : "+&c"(counter), "+&D"(dest)
      : "a"(value)
      : "memory", "cc");
}
long memset_words(int n) {
  Address words[16] = {};
  MemsetPointer(words + 2, 0x0102030405060708UL + static_cast<Address>(n), static_cast<size_t>(n));
  long sum = 0;
  for (int i = 0; i < 16; i++) sum = sum * 3 + static_cast<long>(words[i] & 0xffff);
  return sum;
}

// Return types a template's instance spells through a dependent member (V8's
// CastToUnderlyingTypeIfEnum in src/base/logging.h; a BitField's FieldType in Map::Bits1).
#include <type_traits>
template <typename T>
struct UnderlyingTypeHelper : public std::underlying_type<T> {};
template <typename T>
struct Identity {
  using type = T;
};
template <typename T>
static typename std::conditional_t<std::is_enum<T>::value, UnderlyingTypeHelper<T>, Identity<T>>::type
CastToUnderlyingTypeIfEnum(T value) {
  return static_cast<typename std::conditional_t<std::is_enum<T>::value, UnderlyingTypeHelper<T>, Identity<T>>::type>(value);
}
template <class T, int shift, int size>
struct BitField {
  using FieldType = T;
  static constexpr T decode(unsigned v) { return static_cast<T>((v >> shift) & ((1u << size) - 1)); }
};
struct Bits1 {
  using HasPrototypeSlotBit = BitField<bool, 7, 1>;
  using KindBits = BitField<Root, 1, 4>;
};
struct MapLike {
  unsigned bits;
  typename Bits1::HasPrototypeSlotBit::FieldType has_prototype_slot() const {
    return Bits1::HasPrototypeSlotBit::decode(bits);
  }
};
int dependent_returns(int i) {
  MapLike m{static_cast<unsigned>(i)};
  return CastToUnderlyingTypeIfEnum(Root::kB) * 1000 + CastToUnderlyingTypeIfEnum(i) * 10 +
         (m.has_prototype_slot() ? 1 : 0);
}

// V8's USE() (src/base/macros.h): an array of a class whose constructor takes anything, made of
// the arguments, so they count as used; its initializer has temporaries (ExprWithCleanups).
struct Use {
  template <typename T>
  constexpr Use(T&&) {}  // NOLINT
};
#define USE(...)                                                   \
  do {                                                             \
    ::Use unused_tmp_array_for_use_macro[]{__VA_ARGS__};           \
    (void)unused_tmp_array_for_use_macro;                          \
  } while (false)
int uses(int a, long b) {
  USE(a, b, static_cast<long>(a) + b);
  return a + static_cast<int>(b);
}

// Through an alias template, as V8 spells it (src/base/logging.h: UnderlyingTypeIfEnum).
template <typename T>
using UnderlyingTypeIfEnum =
    typename std::conditional_t<std::is_enum<T>::value, UnderlyingTypeHelper<T>, Identity<T>>::type;
template <typename T>
UnderlyingTypeIfEnum<T> CastThroughAlias(T value) {
  return static_cast<UnderlyingTypeIfEnum<T>>(value);
}
enum class Scope : unsigned char { kA = 200, kB = 250 };
int alias_returns(int i) { return CastThroughAlias(Scope::kB) + CastThroughAlias(i) * 1000; }

// A static constexpr member initialized by offsetof, read in a function: V8's
// `HeapObject::kMapOffset = offsetof(HeapObjectLayout, map_)` (src/objects/heap-object.h), which
// every object access reads. The offsetof is in the member's declaration, not the function.
template <typename T>
struct TaggedMemberOf {
  unsigned long ptr_;
};
class ObjectLayout {
 public:
  ObjectLayout() = delete;

 private:
  int padding_;
  TaggedMemberOf<ObjectLayout> map_;
  friend class ObjectOffsets;
};
class ObjectOffsets {
 public:
  static constexpr int kMapOffset = offsetof(ObjectLayout, map_);
  static constexpr int kHeaderSize = kMapOffset + 8;
};
int member_offset(int x) {
  return ObjectOffsets::kMapOffset * 100 + ObjectOffsets::kHeaderSize + x;
}

// A class named as an enumeration nested deeper in its namespace is (V8's
// `v8::internal::Representation`, src/objects/property-details.h, and
// `v8::internal::wasm::ValueTypeBase::Representation : uint32_t`, src/wasm/value-type.h): the
// class, made by its explicit constructor from its own enumeration.
namespace v8i {
namespace wasm {
class ValueTypeBase {
 public:
  enum Representation : unsigned { kRef = 7, kRefNull };
  constexpr Representation repr() const { return r_; }
  Representation r_;
};
}  // namespace wasm
class Representation {
 public:
  enum Kind { kNone, kSmi, kDouble };
  constexpr Representation() : kind_(kNone) {}
  static constexpr Representation Smi() { return Representation(kSmi); }
  static constexpr Representation Double() { return Representation(kDouble); }
  constexpr Kind kind() const { return static_cast<Kind>(kind_); }

 private:
  explicit constexpr Representation(Kind k) : kind_(k) {}
  signed char kind_;
};
}  // namespace v8i
int representations(int x) {
  v8i::wasm::ValueTypeBase b{v8i::wasm::ValueTypeBase::kRefNull};
  return v8i::Representation::Smi().kind() * 10 + v8i::Representation::Double().kind() + x +
         static_cast<int>(b.repr()) * 100;
}
