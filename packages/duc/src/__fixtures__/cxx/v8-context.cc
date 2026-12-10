// SPDX-License-Identifier: Apache-2.0
// What V8's context setup needed of the C++ shaver (DEC-DUC-V8-NATIVE-CONTEXT-001): std::atomic of a
// class (ThreadId), compare-exchange of a double (by its bytes: a NaN equals itself), and a type
// trait of a class's private type (deque<TranslatedState::ObjectPosition>'s value_type).
#include <atomic>
#include <memory>
#include <unordered_map>
#include <unordered_set>
#include <vector>
class Id { public: explicit Id(int v) : id_(v) {} int v() const { return id_; } private: int id_; };
std::atomic<Id> cur{Id(3)};
std::atomic<double> dv{1.5};
class Holder { struct P { int a; ~P() {} }; struct Q { int a; }; public:
  static int traits() { return (__has_trivial_destructor(P) ? 1 : 0) + (__has_trivial_destructor(Q) ? 10 : 0); } };
template <class T> struct Box { using value_type = T; static int t() { return __has_trivial_destructor(value_type) ? 1 : 0; } };
class Owner { struct P { ~P() {} }; struct Q { int a; }; public: static int both() { return Box<P>::t() + 10 * Box<Q>::t(); } };
int atomics(int x) {
  cur.store(Id(x), std::memory_order_relaxed);
  int r = cur.load().v();
  double e = 1.5;
  bool a = dv.compare_exchange_strong(e, 2.5);
  double e2 = 9.0;
  bool b = dv.compare_exchange_strong(e2, 7.0);
  double n = __builtin_nan(""); dv.store(n); double en = __builtin_nan("");
  bool c = dv.compare_exchange_strong(en, 4.0);
  return r * 1000 + a * 100 + b * 10 + c + (int)(e2 * 10000) + (int)dv.load() * 100000 + Owner::both() * 1000000;
}
// V8's base::bits::SignedMulOverflow32 and its checked conversions' CheckOnFailure.
int overflows(int a, int b) {
  int r;
  long lr;
  unsigned u;
  bool o1 = __builtin_smul_overflow(a, b, &r);
  bool o2 = __builtin_saddl_overflow((long)a * 0x40000000L, (long)b * 0x40000000L, &lr);
  bool o3 = __builtin_umul_overflow((unsigned)a, (unsigned)b, &u);
  return o1 + 2 * o2 + 4 * o3 + 8 * ((r ^ (int)lr ^ (int)u) & 0xffff);
}
struct CheckOnFailure {
  template <typename T>
  static T HandleFailure() {
    __builtin_trap();
    return T();
  }
};
int checked(int x) { return x < 0 ? CheckOnFailure::HandleFailure<int>() : x * 2; }
// V8's VMState<v8::OTHER>, in a namespace whose scoped EmbedderStateTag also has an OTHER.
namespace v8 {
enum class EmbedderStateTag : unsigned char { EMPTY = 0, OTHER = 1 };
// (Another enumeration's EXTERNAL, of StateTag's OTHER's value: VMState<5> is VMState<OTHER>.)
enum class ExternalKind { kA, kB, kC, kD, kE, EXTERNAL };
enum StateTag { JS, GC, OTHER = 5, EXTERNAL };
namespace internal {
class Isolate {
 public:
  StateTag current_vm_state() { return t_; }
  void set_current_vm_state(StateTag x) { t_ = x; }
  StateTag t_ = JS;
};
template <StateTag Tag>
class VMState {
 public:
  explicit inline VMState(Isolate* isolate);
  inline ~VMState();

 private:
  Isolate* const isolate_;
  StateTag const previous_tag_;
};
template <StateTag Tag>
VMState<Tag>::VMState(Isolate* isolate)
    : isolate_(isolate), previous_tag_(isolate->current_vm_state()) {
  isolate_->set_current_vm_state(Tag);
}
template <StateTag Tag>
VMState<Tag>::~VMState() {
  isolate_->set_current_vm_state(previous_tag_);
}
}  // namespace internal
namespace i = v8::internal;
int enter(int x) {
  i::Isolate iso;
  i::Isolate* i_isolate = &iso;
  int r = 0;
  {
    i::VMState<v8::EXTERNAL> e((i_isolate));
    r += iso.current_vm_state();
  }
  {
    i::VMState<v8::OTHER> __state__((i_isolate));
    r = r * 10 + iso.current_vm_state();
  }
  return r * 10 + iso.current_vm_state() + x + static_cast<int>(EmbedderStateTag::OTHER) * 1000 +
         static_cast<int>(ExternalKind::EXTERNAL) * 10000;
}
}  // namespace v8
// V8's Heap: an unordered_map of pointers to unique_ptrs of unordered_sets, its hasher one whose
// codes libstdc++ caches (`_Hash_node_value<.., __hash_cached::value>`).
struct LongHash {
  unsigned long operator()(long v) const { return (unsigned long)v * 31; }
};
struct PtrHash {
  unsigned long operator()(int* p) const { return (unsigned long)p >> 3; }
};
int hashed(int n) {
  int keys[4];
  std::unordered_map<int*, std::unique_ptr<std::unordered_set<long, LongHash>>, PtrHash> m;
  for (int i = 0; i < 4; i++) {
    m[&keys[i]] = std::make_unique<std::unordered_set<long, LongHash>>();
    m[&keys[i]]->insert(i * n);
    m[&keys[i]]->insert(i * n + 1);
  }
  int r = 0;
  for (int i = 0; i < 4; i++) {
    auto it = m.find(&keys[i]);
    if (it != m.end()) r += (int)it->second->count(i * n) + (int)it->second->size() * 10;
  }
  return r + (int)m.size() * 1000;
}
// V8's IterateObjectCache: `FullObjectSlot(&cache->at(i))`, the address of a vector's element as a
// pointer to its base, which clang types `value_type *`, a name another class here has too.
struct Bytes {
  using value_type = unsigned char;
  value_type b[4] = {7, 0, 0, 0};
};
class TaggedBase {
 public:
  bool SafeEquals(TaggedBase o) const { return ptr_ == o.ptr_; }
  long ptr_ = 0;
};
template <class T>
class Tagged : public TaggedBase {
 public:
  Tagged() = default;
  explicit Tagged(long v) { ptr_ = v; }
};
class Object {};
struct FullObjectSlot {
  explicit FullObjectSlot(TaggedBase* object) : location_(object) {}
  TaggedBase* location_;
};
int object_cache(int n) {
  std::vector<Tagged<Object>> v;
  std::vector<Tagged<Object>>* cache = &v;
  for (unsigned long i = 0;; ++i) {
    if (cache->size() <= i) cache->push_back(Tagged<Object>((long)i * 3));
    FullObjectSlot slot(&cache->at(i));
    slot.location_->ptr_ += 1;
    if (cache->at(i).SafeEquals(Tagged<Object>((long)n * 3 + 1))) return (int)i + (int)sizeof(Bytes) * 100;
  }
}
