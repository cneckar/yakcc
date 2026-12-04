// SPDX-License-Identifier: Apache-2.0
/**
 * V8's object layouts, read from V8 itself (#1563, DEC-DUC-V8-VALUES-001 stage 0).
 *
 * A probe program includes V8's headers (vendor/v8, as Node v22 builds V8 for x86-64 Linux:
 * `V8_DEFINES`), prints each instance type, field offset and tagging constant the compiler sees,
 * and is run once. `layoutModuleSource` turns its output into `src/v8-layout.ts`; a test checks
 * that file is what the probe gives now. Nothing here is written by hand but the list of names.
 *
 * Classes V8 declares as plain C++ layouts (`V8_OBJECT`: Name, String and its kinds, HeapNumber,
 * Oddball, BigInt) are read with `offsetof` on their fields, which the probe makes visible by
 * defining `private` and `protected` as `public` after the C++ library's headers. Torque classes
 * are read from their generated `k...Offset` constants. Needs clang.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { v8Args } from "./v8-numbers-library.js";

/** The headers the probe includes, under vendor/v8. */
const HEADERS = [
  "src/roots/roots.h",
  "src/execution/isolate-data.h",
  "src/objects/heap-object.h",
  "src/objects/name.h",
  "src/objects/string.h",
  "src/objects/map.h",
  "src/objects/heap-number.h",
  "src/objects/oddball.h",
  "src/objects/bigint.h",
  "src/objects/fixed-array.h",
  "src/objects/property-array.h",
  "src/objects/js-objects.h",
  "src/objects/js-array.h",
  "src/objects/js-function.h",
  "src/objects/contexts.h",
  "src/objects/shared-function-info.h",
];

/** Each class's fields, in layout order: the name in `v8-layout.ts`, then V8's C++ expression. */
const CLASSES: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]> = [
  [
    "HeapObject",
    [
      ["map", "HeapObject::kMapOffset"],
      ["headerSize", "HeapObject::kHeaderSize"],
    ],
  ],
  [
    "Map",
    [
      ["instanceSizeInWords", "Map::kInstanceSizeInWordsOffset"],
      [
        "inobjectPropertiesStartOrConstructorFunctionIndex",
        "Map::kInobjectPropertiesStartOrConstructorFunctionIndexOffset",
      ],
      ["usedOrUnusedInstanceSizeInWords", "Map::kUsedOrUnusedInstanceSizeInWordsOffset"],
      ["visitorId", "Map::kVisitorIdOffset"],
      ["instanceType", "Map::kInstanceTypeOffset"],
      ["bitField", "Map::kBitFieldOffset"],
      ["bitField2", "Map::kBitField2Offset"],
      ["bitField3", "Map::kBitField3Offset"],
      ["prototype", "Map::kPrototypeOffset"],
      [
        "constructorOrBackPointerOrNativeContext",
        "Map::kConstructorOrBackPointerOrNativeContextOffset",
      ],
      ["instanceDescriptors", "Map::kInstanceDescriptorsOffset"],
      ["dependentCode", "Map::kDependentCodeOffset"],
      ["prototypeValidityCell", "Map::kPrototypeValidityCellOffset"],
      ["transitionsOrPrototypeInfo", "Map::kTransitionsOrPrototypeInfoOffset"],
      ["size", "Map::kSize"],
    ],
  ],
  [
    "Name",
    [
      ["rawHashField", "offsetof(Name, raw_hash_field_)"],
      ["size", "sizeof(Name)"],
    ],
  ],
  [
    "String",
    [
      ["length", "offsetof(String, length_)"],
      ["size", "sizeof(String)"],
    ],
  ],
  ["SeqOneByteString", [["chars", "OFFSET_OF_DATA_START(SeqOneByteString)"]]],
  ["SeqTwoByteString", [["chars", "OFFSET_OF_DATA_START(SeqTwoByteString)"]]],
  [
    "ConsString",
    [
      ["first", "offsetof(ConsString, first_)"],
      ["second", "offsetof(ConsString, second_)"],
      ["size", "sizeof(ConsString)"],
    ],
  ],
  [
    "SlicedString",
    [
      ["parent", "offsetof(SlicedString, parent_)"],
      ["offset", "offsetof(SlicedString, offset_)"],
      ["size", "sizeof(SlicedString)"],
    ],
  ],
  [
    "ThinString",
    [
      ["actual", "offsetof(ThinString, actual_)"],
      ["size", "sizeof(ThinString)"],
    ],
  ],
  [
    "Symbol",
    [
      ["flags", "offsetof(Symbol, flags_)"],
      ["description", "offsetof(Symbol, description_)"],
      ["size", "sizeof(Symbol)"],
    ],
  ],
  [
    "HeapNumber",
    [
      ["value", "offsetof(HeapNumber, value_)"],
      ["size", "sizeof(HeapNumber)"],
    ],
  ],
  [
    "Oddball",
    [
      ["toNumberRaw", "offsetof(Oddball, to_number_raw_)"],
      ["toString", "offsetof(Oddball, to_string_)"],
      ["toNumber", "offsetof(Oddball, to_number_)"],
      ["typeOf", "offsetof(Oddball, type_of_)"],
      ["kind", "offsetof(Oddball, kind_)"],
      ["size", "sizeof(Oddball)"],
    ],
  ],
  [
    "BigInt",
    [
      ["bitfield", "offsetof(BigIntBase, bitfield_)"],
      ["digits", "OFFSET_OF_DATA_START(BigIntBase)"],
    ],
  ],
  [
    "FixedArray",
    [
      ["length", "FixedArray::kLengthOffset"],
      ["headerSize", "FixedArray::kHeaderSize"],
    ],
  ],
  [
    "PropertyArray",
    [
      ["lengthAndHash", "PropertyArray::kLengthAndHashOffset"],
      ["headerSize", "PropertyArray::kHeaderSize"],
    ],
  ],
  [
    "JSObject",
    [
      ["propertiesOrHash", "JSObject::kPropertiesOrHashOffset"],
      ["elements", "JSObject::kElementsOffset"],
      ["headerSize", "JSObject::kHeaderSize"],
    ],
  ],
  [
    "JSArray",
    [
      ["length", "JSArray::kLengthOffset"],
      ["size", "JSArray::kHeaderSize"],
    ],
  ],
  [
    "JSFunction",
    [
      ["sharedFunctionInfo", "JSFunction::kSharedFunctionInfoOffset"],
      ["context", "JSFunction::kContextOffset"],
      ["feedbackCell", "JSFunction::kFeedbackCellOffset"],
      ["code", "JSFunction::kCodeOffset"],
      ["prototypeOrInitialMap", "JSFunction::kPrototypeOrInitialMapOffset"],
      ["sizeWithoutPrototype", "JSFunction::kSizeWithoutPrototype"],
      ["sizeWithPrototype", "JSFunction::kSizeWithPrototype"],
    ],
  ],
  [
    "Context",
    [
      ["length", "Context::kLengthOffset"],
      ["scopeInfo", "Context::kScopeInfoOffset"],
      ["previous", "Context::kPreviousOffset"],
      ["headerSize", "Context::kTodoHeaderSize"],
    ],
  ],
  [
    "SharedFunctionInfo",
    [
      ["functionData", "SharedFunctionInfo::kFunctionDataOffset"],
      ["nameOrScopeInfo", "SharedFunctionInfo::kNameOrScopeInfoOffset"],
      [
        "outerScopeInfoOrFeedbackMetadata",
        "SharedFunctionInfo::kOuterScopeInfoOrFeedbackMetadataOffset",
      ],
      ["script", "SharedFunctionInfo::kScriptOffset"],
      ["length", "SharedFunctionInfo::kLengthOffset"],
      ["formalParameterCount", "SharedFunctionInfo::kFormalParameterCountOffset"],
      ["flags", "SharedFunctionInfo::kFlagsOffset"],
      ["size", "SharedFunctionInfo::kSize"],
    ],
  ],
];

/** Tagging and word constants (`src/common/globals.h`, `include/v8-internal.h`). */
const TAGGING: ReadonlyArray<readonly [string, string]> = [
  ["systemPointerSize", "kSystemPointerSize"],
  ["taggedSize", "kTaggedSize"],
  ["smiTag", "kSmiTag"],
  ["smiTagSize", "kSmiTagSize"],
  ["smiShiftSize", "kSmiShiftSize"],
  ["smiValueSize", "kSmiValueSize"],
  ["heapObjectTag", "kHeapObjectTag"],
  ["heapObjectTagSize", "kHeapObjectTagSize"],
  ["weakHeapObjectTag", "kWeakHeapObjectTag"],
];

/** String instance-type bits (`src/objects/instance-type.h`). */
const STRING_BITS: ReadonlyArray<readonly [string, string]> = [
  ["isNotStringMask", "kIsNotStringMask"],
  ["stringTag", "kStringTag"],
  ["isNotInternalizedMask", "kIsNotInternalizedMask"],
  ["notInternalizedTag", "kNotInternalizedTag"],
  ["internalizedTag", "kInternalizedTag"],
  ["stringEncodingMask", "kStringEncodingMask"],
  ["twoByteStringTag", "kTwoByteStringTag"],
  ["oneByteStringTag", "kOneByteStringTag"],
  ["stringRepresentationMask", "kStringRepresentationMask"],
  ["seqStringTag", "kSeqStringTag"],
  ["consStringTag", "kConsStringTag"],
  ["externalStringTag", "kExternalStringTag"],
  ["slicedStringTag", "kSlicedStringTag"],
  ["thinStringTag", "kThinStringTag"],
  ["sharedStringMask", "kSharedStringMask"],
  ["uncachedExternalStringMask", "kUncachedExternalStringMask"],
];

/** Oddball kinds (`src/objects/oddball.h`). */
const ODDBALL_KINDS: ReadonlyArray<readonly [string, string]> = [
  ["false", "Oddball::kFalse"],
  ["true", "Oddball::kTrue"],
  ["null", "Oddball::kNull"],
  ["undefined", "Oddball::kUndefined"],
];

function probeSource(): string {
  const groups: Array<readonly [string, ReadonlyArray<readonly [string, string]>]> = [
    ...CLASSES,
    ["tagging", TAGGING],
    ["stringBits", STRING_BITS],
    ["oddballKind", ODDBALL_KINDS],
  ];
  const lines = groups.flatMap(([group, fields]) =>
    fields.map(([name, expr]) => `  P("${group} ${name}", ${expr});`),
  );
  return [
    // The C++ library's headers first, so that defining `private` as `public` below does not
    // change them; then V8's, whose layout fields `offsetof` can then name.
    ...["atomic", "cstddef", "cstdio", "functional", "iostream", "map", "memory", "mutex"].map(
      (h) => `#include <${h}>`,
    ),
    ...["optional", "sstream", "string", "unordered_map", "vector"].map((h) => `#include <${h}>`),
    "#define private public",
    "#define protected public",
    ...HEADERS.map((h) => `#include "${h}"`),
    "using namespace v8::internal;",
    '#define P(n, v) std::printf("%s %lld\\n", n, static_cast<long long>(v));',
    '#define T(t) P("instanceType " #t, t)',
    '#define R(type, name, CamelName) P("rootIndex " #name, static_cast<int>(RootIndex::k##CamelName))',
    "int main() {",
    ...lines,
    "  INSTANCE_TYPE_LIST(T)",
    // (The isolate's IsolateData is its first member, so this is from the isolate's address too.)
    '  P("isolate rootsTable", offsetof(IsolateData, roots_table_))',
    '  P("isolate rootRegisterBias", IsolateData::kIsolateRootBias)',
    '  P("isolate readOnlyRoots", static_cast<int>(RootIndex::kReadOnlyRootsCount))',
    "  ROOT_LIST(R)",
    "  return 0;",
    "}",
    "",
  ].join("\n");
}

/** Compile and run the probe: one `group name value` line each. */
export function probeV8Layout(): string {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-v8-layout-"));
  try {
    writeFileSync(join(dir, "probe.cc"), probeSource());
    const exe = join(dir, "probe");
    execFileSync("clang++", [...v8Args(), join(dir, "probe.cc"), "-o", exe], { stdio: "pipe" });
    return execFileSync(exe, { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const GROUP_DOCS: Record<string, string> = {
  tagging:
    "Word and tagging constants: no pointer compression, so a tagged word is 8 bytes and a Smi is 32 bits in the upper half.",
  stringBits: "The bits of a string's instance type.",
  oddballKind: "The `kind` of each Oddball root.",
  instanceType: "Every instance type, as `Map.instanceType` holds it.",
  isolate:
    "Where the isolate keeps its roots table (the offset from the isolate's address), and V8's root register's offset from it (`kIsolateRootBias`).",
  rootIndex:
    "Each root's slot in the roots table (`RootIndex`), by the name V8's root list gives it: the root `raise-turbofan`'s `yk_v8_root_<name>` names.",
};

/** `src/v8-layout.ts` from the probe's output. */
export function layoutModuleSource(probeOutput: string): string {
  const groups = new Map<string, Array<readonly [string, number]>>();
  for (const line of probeOutput.trim().split("\n")) {
    const [group, name, value] = line.split(" ");
    if (group === undefined || name === undefined || value === undefined)
      throw new Error(`v8-layout probe: bad line ${JSON.stringify(line)}`);
    const fields = groups.get(group) ?? [];
    fields.push([name, Number(value)]);
    groups.set(group, fields);
  }
  const object = (fields: ReadonlyArray<readonly [string, number]>, indent: string): string[] =>
    fields.map(
      ([name, value]) =>
        `${indent}${/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)}: ${value},`,
    );
  const out: string[] = [
    "// SPDX-License-Identifier: Apache-2.0",
    "// GENERATED by scripts/gen-v8-layout.ts from vendor/v8 (V8 12.4.254.21, as Node v22 builds it",
    "// for x86-64 Linux: no pointer compression, no sandbox). Do not edit: generate again. (#1563)",
    "/**",
    " * V8's object layouts, as V8's own headers give them (DEC-DUC-V8-VALUES-001, stage 0). Offsets",
    " * are in bytes from an object's start, its Map word; a tagged pointer is that address plus",
    " * `V8_TAGGING.heapObjectTag`.",
    " */",
    "",
    "/** Field offsets and sizes, by class. */",
    "export const V8_LAYOUT = {",
  ];
  for (const [cls] of CLASSES) {
    out.push(`  ${cls}: {`, ...object(groups.get(cls) ?? [], "    "), "  },");
  }
  out.push("} as const;");
  const consts: Array<readonly [string, string]> = [
    ["tagging", "V8_TAGGING"],
    ["stringBits", "V8_STRING_BITS"],
    ["oddballKind", "V8_ODDBALL_KIND"],
    ["instanceType", "V8_INSTANCE_TYPE"],
    ["isolate", "V8_ISOLATE"],
    ["rootIndex", "V8_ROOT_INDEX"],
  ];
  for (const [group, name] of consts) {
    out.push(
      "",
      `/** ${GROUP_DOCS[group]} */`,
      `export const ${name} = {`,
      ...object(groups.get(group) ?? [], "  "),
      "} as const;",
    );
  }
  out.push("");
  return out.join("\n");
}
