// SPDX-License-Identifier: Apache-2.0
// V8's strings, as the native runtime calls them (#1563, DEC-DUC-V8-VALUES-001 stage A): the
// points where V8's own string code is bound to the runtime, written as V8 writes them, for the C++
// front end to shave with V8's units.
//
// - The isolate is the program's, made from the read-only snapshot (v8-read-only-snapshot.ts):
//   its hash seed is its read-only root, as V8 reads it.
// - A string is given as its code units, as `String::FlatContent` gives a flat string's: a
//   two-byte string's UTF-16 units, a one-byte string's Latin-1 bytes.
#include <cstdint>

#include "src/numbers/hash-seed-inl.h"
#include "src/strings/string-hasher-inl.h"

// The isolate's hash seed, as V8 makes it from the isolate: a view of its read-only roots'
// hash_seed bytes, which never change once the isolate is made. The runtime makes it once, into
// `seed`, and gives it to each hash below, as V8's own callers that hold a seed do.
extern "C" void yk_v8_hash_seed(v8::internal::Address isolate, v8::internal::HashSeed* seed) {
  using namespace v8::internal;
  *seed = HashSeed(reinterpret_cast<Isolate*>(isolate));
}

// V8's hash of a string's code units under the isolate's hash seed: its raw hash field, as V8
// stores it in the string (an array index's value and length, or the hash and its type).
extern "C" uint32_t yk_v8_string_hash(const v8::internal::HashSeed* seed, const uint16_t* units,
                                      uint32_t length) {
  using namespace v8::internal;
  return StringHasher::HashSequentialString<uint16_t>(units, static_cast<int>(length), *seed);
}

// The same for a one-byte string's units: V8's hash of a string does not depend on its encoding.
extern "C" uint32_t yk_v8_one_byte_string_hash(const v8::internal::HashSeed* seed,
                                               const uint8_t* units, uint32_t length) {
  using namespace v8::internal;
  return StringHasher::HashSequentialString<uint8_t>(units, static_cast<int>(length), *seed);
}

// A string's units written flat (#1563): V8's String::WriteToFlat, which walks a ConsString's parts
// (its first and second, V8's tagged pointers) down to their sequential strings and copies their
// units, as String::SlowFlatten does to flatten a cons string in place. `source` is the string's
// tagged pointer; `sink` holds `length` units: a one-byte sink takes only one-byte parts.
#include "src/objects/string-inl.h"

extern "C" void yk_v8_write_to_flat_two_byte(v8::internal::Address source, uint16_t* sink,
                                              uint32_t length) {
  using namespace v8::internal;
  String::WriteToFlat(String::cast(Tagged<Object>(source)), sink, 0, static_cast<int>(length));
}

extern "C" void yk_v8_write_to_flat_one_byte(v8::internal::Address source, uint8_t* sink,
                                              uint32_t length) {
  using namespace v8::internal;
  String::WriteToFlat(String::cast(Tagged<Object>(source)), sink, 0, static_cast<int>(length));
}

// The string access guard WriteToFlat holds unlocks V8's SharedMutex: bound as the heap setup's
// (atoms/v8/heap-setup.cc), the same atoms in one program. One thread: a mutex is never contended.
namespace v8::base {
void SharedMutex::LockShared() {}
void SharedMutex::UnlockShared() {}
void SharedMutex::LockExclusive() {}
void SharedMutex::UnlockExclusive() {}
}  // namespace v8::base
