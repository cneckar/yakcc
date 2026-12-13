// SPDX-License-Identifier: Apache-2.0
/**
 * V8's read-only heap setup as the native runtime will link it (#1563, DEC-DUC-V8-VALUES-001
 * stage 0): `Heap::CreateReadOnlyHeapObjects`, which makes every read-only root (the Maps, the
 * Oddballs, the hole, the empty string and arrays, the internalized strings, the symbols, the
 * scope infos and the numbers), shaved with everything it reaches from V8 12.4's units
 * (`vendor/v8`), each function from the file that defines it. Allocation, the write barrier's slow paths and the rest of V8's bound points come
 * from `atoms/v8/heap-setup.cc`, shaved first, so its definitions are the ones taken; it also makes
 * the isolate the setup runs on. The C library it calls is shaved from musl. With it are V8's
 * read-only snapshot's units (stage A): `yk_v8_ro_serialize` writes the heap the setup made with
 * V8's `ReadOnlySerializer`, and `yk_v8_isolate_from` makes an isolate whose read-only heap V8's
 * `ReadOnlyDeserializer` fills from those bytes.
 * `scripts/shave-v8-heap-setup.ts` writes it as `atoms/v8-heap-setup.ts`. Needs clang.
 */
import { fileURLToPath } from "node:url";
import { type ShavedAtomSource, shavedAtom } from "../atoms/shave-math.js";
import { shaveCFiles } from "../c-files.js";
import type { StaticDef } from "../raise-c.js";
import { shaveMusl, withMuslInit } from "./c-musl.js";
import { atomLibrarySource } from "./v8-bigint-library.js";
import { V8_GCC_INSTALL } from "./v8-numbers-library.js";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

/** The setup's entry points: the isolate, its heap and roots table, and V8's setup function. */
export const V8_HEAP_SETUP = {
  isolate: "yk_v8_isolate",
  heap: "yk_v8_heap",
  roots: "yk_v8_roots",
  create: "_ZN2v88internal4Heap25CreateReadOnlyHeapObjectsEv",
  /** The read-only heap's snapshot: its bytes, and their count written through the pointer. */
  serialize: "yk_v8_ro_serialize",
  /** An isolate whose read-only heap is deserialized from a snapshot's bytes. */
  isolateFrom: "yk_v8_isolate_from",
} as const;

/** V8's units the setup reaches, under `vendor/v8/src`. */
export const V8_HEAP_SETUP_UNITS = [
  "heap/setup-heap-internal.cc",
  "heap/heap.cc",
  "heap/factory.cc",
  "heap/factory-base.cc",
  "heap/heap-allocator.cc",
  "heap/local-heap.cc",
  "heap/memory-chunk.cc",
  "heap/memory-chunk-layout.cc",
  "heap/read-only-heap.cc",
  "heap/read-only-spaces.cc",
  "objects/map.cc",
  "objects/swiss-name-dictionary.cc",
  "objects/objects.cc",
  "objects/string.cc",
  "objects/string-table.cc",
  "objects/string-forwarding-table.cc",
  "objects/scope-info.cc",
  "objects/property.cc",
  "objects/field-type.cc",
  "objects/ordered-hash-table.cc",
  "objects/dependent-code.cc",
  "objects/js-objects.cc",
  "objects/js-struct.cc",
  "strings/unicode-decoder.cc",
  "handles/handles.cc",
  "numbers/hash-seed.cc",
  "execution/isolate.cc",
  "utils/allocation.cc",
  "base/utils/random-number-generator.cc",
  "base/once.cc",
  "base/platform/time.cc",
  "flags/flags.cc",
  "heap/memory-chunk-metadata.cc",
  "logging/counters.cc",
  "utils/address-map.cc",
  "utils/identity-map.cc",
  "snapshot/read-only-serializer.cc",
  "snapshot/read-only-deserializer.cc",
  "snapshot/snapshot-source-sink.cc",
  "snapshot/serializer.cc",
  "snapshot/roots-serializer.cc",
  "snapshot/deserializer.cc",
  "snapshot/snapshot-data.cc",
  "codegen/external-reference.cc",
  "codegen/external-reference-encoder.cc",
  "heap/memory-allocator.cc",
  // Statics the setup's and the deserializer's code uses, defined here (#1563): GC tracing's flag,
  // a detachable vector's least capacity, the code space's write scope and V8's OOM details.
  "logging/tracing-flags.cc",
  "utils/detachable-vector.cc",
  "common/code-memory-access.cc",
  "init/v8.cc",
] as const;

/** V8's build as Node v22 configures it for x64 Linux (no pointer compression, no sandbox). */
export function v8HeapSetupArgs(v8 = here("../../vendor/v8/")): string[] {
  return [
    "-std=c++20",
    // (GCC 13's C++ library, as V8's other shaves: clang's default is the newest installed, and
    // GCC 14's assertions raise differently, so a shared inline function would have two atoms.)
    `--gcc-install-dir=${V8_GCC_INSTALL}`,
    "-DV8_TARGET_ARCH_X64",
    "-DV8_HAVE_TARGET_OS",
    "-DV8_TARGET_OS_LINUX",
    "-DV8_ENABLE_WEBASSEMBLY",
    "-DV8_INTL_SUPPORT",
    "-DV8_ENABLE_JAVASCRIPT_PROMISE_HOOKS",
    "-DV8_ENABLE_CONTINUATION_PRESERVED_EMBEDDER_DATA",
    "-DV8_ENABLE_SEEDED_ARRAY_INDEX_HASH",
    `-I${v8}`,
    `-I${v8}include`,
    `-I${v8}gen`,
    `-I${v8}third_party/abseil-cpp`,
    `-I${here("../../vendor/node/deps/icu-small/source/common")}`,
    "-Wno-everything",
  ];
}

export interface V8HeapSetupLibrary {
  readonly atoms: ReadonlyMap<string, ShavedAtomSource>;
  readonly statics: ReadonlyMap<string, StaticDef>;
  /** The atoms that construct the units' globals, to run once before the setup, in order. */
  readonly initializers: readonly string[];
  readonly refused: readonly string[];
  /** What no unit defines and nothing binds: called on no path the setup takes. */
  readonly externals: readonly string[];
}

export function shaveV8HeapSetupLibrary(
  v8 = here("../../vendor/v8/"),
  onUnit?: Parameters<typeof shaveCFiles>[6],
): V8HeapSetupLibrary {
  const files = [
    here("../atoms/v8/heap-setup.cc"),
    ...V8_HEAP_SETUP_UNITS.map((f) => `${v8}src/${f}`),
  ];
  const shaved = shaveCFiles(
    files,
    Object.values(V8_HEAP_SETUP),
    v8HeapSetupArgs(v8),
    "clang++",
    undefined,
    [],
    onUnit,
    // (V8's own code: its API's inline functions it calls are raised, `Maybe<T>::IsNothing`.)
    false,
    // (V8's code is run on one thread here, the isolate's: a `thread_local` is one static.)
    true,
  );
  const libcNames = shaved.externals.filter((x) => !x.startsWith("_Z"));
  const libc = withMuslInit(shaveMusl(libcNames));
  const sorted = <T>(m: Iterable<[string, T]>): Map<string, T> =>
    new Map([...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const initializers: string[] = [];
  for (const u of shaved.units)
    for (const k of u.initializers ?? []) if (!initializers.includes(k)) initializers.push(k);
  return {
    atoms: sorted([...libc.atoms, ...shaved.atoms].map(([k, a]) => [k, shavedAtom(a)])),
    statics: sorted([
      ...libc.units.flatMap((u) => [...u.statics]),
      ...shaved.units.flatMap((u) => [...u.statics]),
    ]),
    initializers,
    refused: [...libc.refused, ...shaved.refused, ...libc.missing],
    externals: shaved.externals.filter((x) => x.startsWith("_Z")).sort(),
  };
}

/** The library as the TypeScript of `atoms/v8-heap-setup.ts`. */
export function v8HeapSetupLibrarySource(lib: V8HeapSetupLibrary): [string, string][] {
  const files = atomLibrarySource(lib, {
    name: "v8-heap-setup",
    header: `// GENERATED by scripts/shave-v8-heap-setup.ts from vendor/v8 (V8 12.4.254.21: src/heap,
// src/objects and the units Heap::CreateReadOnlyHeapObjects reaches, with
// src/atoms/v8/heap-setup.cc's bound points) and vendor/musl (musl 1.2.5). Do not edit: shave
// again. (#1563)`,
    atoms: "V8_HEAP_SETUP_ATOM_SOURCES",
    atomsDoc:
      "V8's read-only heap setup's atoms, shaved, with its bound points' and the C library's: by name.",
    statics: "V8_HEAP_SETUP_STATICS",
    staticsDoc:
      "Their statics (V8's constants and flags, the bound points' state, musl's), by key.",
  });
  const main = files.length - 1;
  const [name, text] = files[main] as [string, string];
  files[main] = [
    name,
    `${text}
/** The atoms that construct the units' globals, to run once before the setup, in order. */
export const V8_HEAP_SETUP_INITIALIZERS: readonly string[] = ${JSON.stringify(lib.initializers)};

/** What no unit defines and nothing binds: called on no path the setup takes. */
export const V8_HEAP_SETUP_EXTERNALS: readonly string[] = ${JSON.stringify(lib.externals)};
`,
  ];
  return files;
}
