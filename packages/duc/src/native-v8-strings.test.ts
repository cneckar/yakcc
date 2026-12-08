// SPDX-License-Identifier: Apache-2.0
/**
 * The native runtime's strings are V8's (#1563, DEC-DUC-V8-VALUES-001 stage A): laid out as V8's
 * SeqTwoByteString, with the map the program's isolate's read-only roots give and the raw hash
 * field V8's own StringHasher computes with the isolate's seed. What is checked does not depend on
 * the seed: the map is a Map whose instance type is SEQ_TWO_BYTE_STRING_TYPE; an array index's
 * hash field is V8's integer-index form (its length, and no string hash); another string's is of
 * V8's hash type; a key is found by it; and a V8 function called before any string is hashed
 * works (the isolate is made first).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canRun } from "./__fixtures__/native-harness.js";
import { compileRuntime } from "./native.js";
import { V8_INSTANCE_TYPE, V8_LAYOUT, V8_ROOT_INDEX, V8_TAGGING } from "./v8-layout.js";

const HARNESS = `#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef uint64_t yk;
yk yk_string_utf8(const char *, uint64_t);
yk yk_number(double);
yk yk_object_of(uint64_t, const yk *, const yk *);
yk yk_get(yk, yk);
yk yk_add(yk, yk);
static double number(yk v) { double d; memcpy(&d, &v, 8); return d; }
#define PTR(v) ((const uint8_t *)(uintptr_t)((v) & 0x0000FFFFFFFFFFFFull))
static uint32_t u32(yk s, int at) { uint32_t x; memcpy(&x, PTR(s) + at, 4); return x; }
static uint64_t u64(yk s, int at) { uint64_t x; memcpy(&x, PTR(s) + at, 8); return x; }
int main(void) {
  /* A V8 function called before any string is hashed, as a program's first number formatted is
     (number_to_string): the isolate is made before the atoms' names are found. */
  yk first = yk_add(yk_string_utf8("x", 1), yk_number(1.5));
  printf("first length %u\\n", u32(first, ${V8_LAYOUT.String.length}));
  const char *names[] = {"a", "b", "c", "d", "e", "f", "g", "12", "abc"};
  yk keys[9], values[9];
  for (int i = 0; i < 9; i++) {
    keys[i] = yk_string_utf8(names[i], strlen(names[i]));
    values[i] = yk_number(i);
  }
  yk o = yk_object_of(9, keys, values);
  /* Each looked up by a string of its own, equal to the key: found by its hash. */
  for (int i = 0; i < 9; i++)
    printf("found %s %g\\n", names[i], number(yk_get(o, yk_string_utf8(names[i], strlen(names[i])))));
  for (int i = 7; i < 9; i++) {
    yk s = keys[i];
    uint64_t map = u64(s, ${V8_LAYOUT.HeapObject.map});
    uint16_t type;
    memcpy(&type, (const uint8_t *)(uintptr_t)(map - ${V8_TAGGING.heapObjectTag}) + ${V8_LAYOUT.Map.instanceType}, 2);
    printf("%s map-tag %llu type %u hash %u length %u unit0 %u\\n", names[i],
           (unsigned long long)(map & 3), type, u32(s, ${V8_LAYOUT.Name.rawHashField}),
           u32(s, ${V8_LAYOUT.String.length}), (unsigned)PTR(s)[${V8_LAYOUT.SeqTwoByteString.chars}]);
  }
  return 0;
}
`;

describe("the native runtime's strings are V8's (#1563)", () => {
  it("yk.c's root index is v8-layout's seq_two_byte_string_map", () => {
    expect(V8_ROOT_INDEX.seq_two_byte_string_map).toBe(96);
  });

  it.skipIf(!canRun("x86_64-linux"))(
    "a string has V8's map and V8's raw hash field, and is found by it",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "yakcc-v8-strings-"));
      try {
        writeFileSync(join(dir, "yk.o"), compileRuntime());
        writeFileSync(join(dir, "h.c"), HARNESS);
        const cc = spawnSync("cc", ["h.c", "yk.o", "-lm", "-o", "run"], { cwd: dir });
        expect(cc.stderr.toString()).toBe("");
        const run = spawnSync(join(dir, "run"), [], { input: "" });
        expect(run.stderr.toString()).toBe("");
        const out = run.stdout.toString();
        expect(out).toContain("first length 4\n");
        for (const [i, n] of ["a", "b", "c", "d", "e", "f", "g", "12", "abc"].entries())
          expect(out).toContain(`found ${n} ${i}\n`);
        const fields = (name: string): Record<string, number> => {
          const line = out.split("\n").find((l) => l.startsWith(`${name} map-tag`)) ?? "";
          const words = line.split(" ").slice(1);
          const r: Record<string, number> = {};
          for (let k = 0; k < words.length; k += 2) r[words[k] as string] = Number(words[k + 1]);
          return r;
        };
        for (const [name, unit0] of [
          ["12", 49],
          ["abc", 97],
        ] as const) {
          const f = fields(name);
          expect(f["map-tag"]).toBe(V8_TAGGING.heapObjectTag);
          expect(f.type).toBe(V8_INSTANCE_TYPE.SEQ_TWO_BYTE_STRING_TYPE);
          expect(f.length).toBe(name.length);
          expect(f.unit0).toBe(unit0);
        }
        // An array index: V8's integer-index hash field (Name::HashFieldType::kIntegerIndex, 0) with
        // its length in the top six bits (ArrayIndexLengthBits); its value bits are the index mixed
        // with the seed (V8_ENABLE_SEEDED_ARRAY_INDEX_HASH, as this V8 is built), not a string hash.
        expect((fields("12").hash ?? 0) & 3).toBe(0);
        expect((fields("12").hash ?? 0) >>> 26).toBe(2);
        // Another string: of V8's hash type (Name::HashFieldType::kHash, 2).
        expect((fields("abc").hash ?? 0) & 3).toBe(2);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    3_600_000,
  );
});
