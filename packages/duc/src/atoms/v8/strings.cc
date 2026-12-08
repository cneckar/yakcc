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

// V8's hash of a string's code units under the isolate's hash seed: its raw hash field, as V8
// stores it in the string (an array index's value and length, or the hash and its type).
extern "C" uint32_t yk_v8_string_hash(v8::internal::Address isolate, const uint16_t* units,
                                      uint32_t length) {
  using namespace v8::internal;
  return StringHasher::HashSequentialString<uint16_t>(
      units, static_cast<int>(length), HashSeed(reinterpret_cast<Isolate*>(isolate)));
}

// The same for a one-byte string's units: V8's hash of a string does not depend on its encoding.
extern "C" uint32_t yk_v8_one_byte_string_hash(v8::internal::Address isolate,
                                               const uint8_t* units, uint32_t length) {
  using namespace v8::internal;
  return StringHasher::HashSequentialString<uint8_t>(
      units, static_cast<int>(length), HashSeed(reinterpret_cast<Isolate*>(isolate)));
}
