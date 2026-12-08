# V8 12.4.254.21 sources (vendored, in part)

Files of V8 12.4.254.21, the V8 in Node v22.23.5 (`deps/v8` of Node's release tarball,
https://nodejs.org/dist/v22.23.5/node-v22.23.5.tar.gz, SHA-256
`5ae198a2ec0513ea8b7ef28f71094c9a7931a44e4db17b1734d76fe958e0ff36`), unmodified, under V8's
license (`LICENSE`), for the C++ front end to shave:

- `src/base/ieee754.cc` and the `src/base` headers it includes, with `include/v8config.h`:
  `Math`'s transcendental functions (#1362, `src/atoms/math.ts`).
- `src/bigint/` (all of it): BigInt's digit arithmetic (add, subtract, multiply up to FFT,
  divide up to Barrett, bitwise, shifts, `AsIntN`/`AsUintN`, `ToString`, `FromString`), shaved
  as one unit, `src/atoms/v8/bigint.cc` (#1516).
- `src/strings/unicode.cc`, `unicode-decoder.cc` and `string-case.cc`, with
  `src/strings/string-case.h` and `src/third_party/utf8-decoder/generalized-utf8-decoder.h`
  (Bjoern Hoehrmann's decoder, MIT: `src/third_party/utf8-decoder/LICENSE`): the UTF-8, strict
  UTF-8 and WTF-8 decoders, UTF-8 values and validation, unpaired surrogates replaced, and the
  ASCII case conversion, compared with Node by `src/raise-cpp-v8-strings.test.ts` (#1564).
- `src/objects/bigint.cc`: the C functions V8's built-ins call on BigInt objects
  (`MutableBigInt_*`, `RightShiftResultLength`), over `src/bigint`, compared with JavaScript's
  BigInt by `src/raise-cpp-v8-bigint-objects.test.ts` (#1564).
- The units `V8_HEAP_SETUP_UNITS` lists (`src/heap/setup-heap-internal.cc`, `heap.cc`,
  `factory.cc`, `read-only-heap.cc`, `src/objects/objects.cc`, `string-table.cc`,
  `scope-info.cc`, `src/execution/isolate.cc`, `src/base/once.cc`, `src/base/platform/time.cc` and the rest), with every V8 header and Torque
  output (`gen/torque-generated`) they include: V8's read-only heap setup
  (`Heap::CreateReadOnlyHeapObjects`), shaved through `src/atoms/v8/heap-setup.cc` as
  `src/atoms/v8-heap-setup.ts` by `scripts/shave-v8-heap-setup.ts`, run raised and natively by
  `src/emit-llvm-v8-heap-setup.test.ts` (#1563).
- `src/snapshot/` (the read-only serializer and deserializer, the byte sink, the serializer and
  deserializer bases, the roots serializer and the snapshot data), `src/codegen/external-reference*.cc` and
  `src/heap/memory-allocator.cc`, with `src/heap/memory-chunk-metadata.cc`,
  `src/logging/counters.cc`, `src/utils/address-map.cc`, `src/utils/identity-map.cc` and the
  headers they include: V8's read-only snapshot, which stage A of #1563 runs at build time (the
  serializer) and in each program (the deserializer). It is shaved with the heap setup (in
  `V8_HEAP_SETUP_UNITS`), and its round trip runs in `src/emit-llvm-v8-heap-setup.test.ts`.
- `src/logging/tracing-flags.cc`, `src/utils/detachable-vector.cc`,
  `src/common/code-memory-access.cc` and `src/init/v8.cc`, with `src/codegen/interface-descriptors.h`,
  `src/codegen/tnode.h` and `gen/torque-generated/interface-descriptors.inc`: the statics the setup's
  and the deserializer's code uses (GC tracing's flag, a detachable vector's least capacity, the
  code space's write scope, V8's OOM details), shaved for those statics only, in
  `V8_HEAP_SETUP_UNITS` (#1563).
- `src/date/date.cc`, `dateparser.cc`, `dateparser.h` and `dateparser-inl.h`: Date's calendar
  (`MakeDay`, `MakeTime`, `MakeDate`, `TimeClip`, the date cache's `BreakDownTime`) and
  `Date.parse`'s reader, shaved through `src/atoms/v8/date.cc` as `src/atoms/v8-date.ts` by
  `scripts/shave-v8-date.ts`; the native runtime calls them (#1516).
- `src/base/strings.cc`, `src/base/platform/platform-posix.cc` and
  `src/strings/string-stream.cc`: what Date's strings are written with (`ToDateString`'s
  `FormatDate` through `StringStream::Add`, `base::VSNPrintF`), shaved into the same library. The
  time zone is `src/atoms/v8/date.cc`'s UTC cache, bound as `Intl::CreateTimeZoneCache`, so the
  POSIX cache's local-time code is never reached (#1516).
- `src/strings/string-hasher.h`, `string-hasher-inl.h` and `src/numbers/hash-seed-inl.h`: V8's
  string hash with the isolate's seed, shaved through `src/atoms/v8/strings.cc` as
  `src/atoms/v8-strings.ts` by `scripts/shave-v8-strings.ts`; the native runtime's strings, in
  V8's SeqTwoByteString layout, take their raw hash field from it (#1563).

Everything here but the heap setup touches no V8 object (but `src/objects/bigint.cc`, on BigInts in V8's layout); V8's built-ins over its object model wait on #1366.
