// SPDX-License-Identifier: Apache-2.0
/**
 * The native runtime's ropes are V8's ConsStrings (#1563, DEC-DUC-V8-VALUES-001 stage A): a long
 * string joined with `+` has the isolate's cons_two_byte_string_map, its whole length, and its two
 * parts as V8's tagged pointers (the address, plus 1). Made flat (here, by being a property key), it
 * is flattened as V8 flattens one in place: its first part the flat string, its second the empty
 * string (ConsString::IsFlat).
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
yk yk_add(yk, yk);
yk yk_object_of(uint64_t, const yk *, const yk *);
yk yk_get(yk, yk);
static double number(yk v) { double d; memcpy(&d, &v, 8); return d; }
#define ADDR(v) ((uint64_t)((v) & 0x0000FFFFFFFFFFFFull))
static uint32_t u32(uint64_t p, int at) { uint32_t x; memcpy(&x, (const uint8_t *)(uintptr_t)p + at, 4); return x; }
static uint64_t u64(uint64_t p, int at) { uint64_t x; memcpy(&x, (const uint8_t *)(uintptr_t)p + at, 8); return x; }
static unsigned type(uint64_t p) {
  uint16_t t;
  memcpy(&t, (const uint8_t *)(uintptr_t)(u64(p, ${V8_LAYOUT.HeapObject.map}) - ${V8_TAGGING.heapObjectTag}) + ${V8_LAYOUT.Map.instanceType}, 2);
  return t;
}
int main(void) {
  char a[200], b[100];
  memset(a, 'a', sizeof a);
  memset(b, 'b', sizeof b);
  yk x = yk_string_utf8(a, sizeof a), y = yk_string_utf8(b, sizeof b);
  yk r = yk_add(x, y);
  uint64_t p = ADDR(r);
  printf("rope type %u length %u first %d second %d\\n", type(p), u32(p, ${V8_LAYOUT.String.length}),
         u64(p, ${V8_LAYOUT.ConsString.first}) == ADDR(x) + ${V8_TAGGING.heapObjectTag},
         u64(p, ${V8_LAYOUT.ConsString.second}) == ADDR(y) + ${V8_TAGGING.heapObjectTag});
  /* A key: made flat, and found. */
  yk v = yk_number(7);
  yk o = yk_object_of(1, &r, &v);
  printf("found %g\\n", number(yk_get(o, yk_add(x, y))));
  uint64_t first = u64(p, ${V8_LAYOUT.ConsString.first}) - ${V8_TAGGING.heapObjectTag};
  uint64_t second = u64(p, ${V8_LAYOUT.ConsString.second}) - ${V8_TAGGING.heapObjectTag};
  /* Its last unit at its encoding's offset: a one-byte string's byte, a two-byte string's unit. */
  int width = type(first) == ${V8_INSTANCE_TYPE.SEQ_ONE_BYTE_STRING_TYPE} ? 1 : 2;
  printf("flat first-type %u first-length %u first-unit %u last-unit %u second-length %u\\n", type(first),
         u32(first, ${V8_LAYOUT.String.length}),
         (unsigned)((const uint8_t *)(uintptr_t)first)[${V8_LAYOUT.SeqTwoByteString.chars}],
         (unsigned)((const uint8_t *)(uintptr_t)first)[${V8_LAYOUT.SeqTwoByteString.chars} + width * 299],
         u32(second, ${V8_LAYOUT.String.length}));
  return 0;
}
`;

describe("the native runtime's ropes are V8's ConsStrings (#1563)", () => {
  it("yk.c's root indexes are v8-layout's", () => {
    expect(V8_ROOT_INDEX.cons_two_byte_string_map).toBe(97);
    expect(V8_ROOT_INDEX.empty_string).toBe(9);
  });

  it.skipIf(!canRun("x86_64-linux"))(
    "a rope has V8's cons map and tagged parts, and is flattened in place as V8 flattens",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "yakcc-v8-cons-"));
      try {
        writeFileSync(join(dir, "yk.o"), compileRuntime());
        writeFileSync(join(dir, "h.c"), HARNESS);
        const cc = spawnSync("cc", ["h.c", "yk.o", "-lm", "-o", "run"], { cwd: dir });
        expect(cc.stderr.toString()).toBe("");
        const run = spawnSync(join(dir, "run"), [], { input: "" });
        expect(run.stderr.toString()).toBe("");
        expect(run.stdout.toString()).toBe(
          [
            `rope type ${V8_INSTANCE_TYPE.CONS_TWO_BYTE_STRING_TYPE} length 300 first 1 second 1`,
            "found 7",
            `flat first-type ${V8_INSTANCE_TYPE.SEQ_ONE_BYTE_STRING_TYPE} first-length 300 first-unit 97 last-unit 98 second-length 0`,
            "",
          ].join("\n"),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    3_600_000,
  );
});
