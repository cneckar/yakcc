// SPDX-License-Identifier: Apache-2.0
/**
 * The native runtime's arrays are laid out as V8's JSArray, their elements as V8's FixedArray
 * (#1563, DEC-DUC-V8-VALUES-001 stage A step 3): the array's properties at 8, its elements (a
 * FixedArray, as V8's tagged pointer) at 16, its length a Smi at 24; the FixedArray's map the
 * isolate's fixed_array_map, its capacity a Smi, its items at 16. An array's own map is still 0: it
 * is the native context's, which the runtime does not have yet.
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
yk yk_array_of(uint64_t, const yk *);
yk yk_add(yk, yk);
yk yk_get(yk, yk);
yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);
static double number(yk v) { double d; memcpy(&d, &v, 8); return d; }
#define ADDR(v) ((uint64_t)((v) & 0x0000FFFFFFFFFFFFull))
static uint64_t u64(uint64_t p, int at) { uint64_t x; memcpy(&x, (const uint8_t *)(uintptr_t)p + at, 8); return x; }
static unsigned type(uint64_t p) {
  uint16_t t;
  memcpy(&t, (const uint8_t *)(uintptr_t)(u64(p, ${V8_LAYOUT.HeapObject.map}) - ${V8_TAGGING.heapObjectTag}) + ${V8_LAYOUT.Map.instanceType}, 2);
  return t;
}
static void show(const char *what, yk a) {
  uint64_t p = ADDR(a);
  uint64_t elements = u64(p, ${V8_LAYOUT.JSObject.elements});
  uint64_t f = elements - ${V8_TAGGING.heapObjectTag};
  uint64_t length = u64(p, ${V8_LAYOUT.JSArray.length});
  printf("%s tagged %d length %llu length-low %llu elements-type %u capacity %llu first %g last %g\\n", what,
         (int)(elements & 1), (unsigned long long)(length >> 32), (unsigned long long)(length & 0xFFFFFFFFu),
         type(f), (unsigned long long)(u64(f, ${V8_LAYOUT.FixedArray.length}) >> 32),
         number(u64(f, ${V8_LAYOUT.FixedArray.headerSize})),
         number(u64(f, ${V8_LAYOUT.FixedArray.headerSize} + 8 * (int)((length >> 32) - 1))));
}
int main(void) {
  /* A rope made: the isolate made first. */
  char s[200];
  memset(s, 's', sizeof s);
  yk half = yk_string_utf8(s, sizeof s);
  yk n = yk_string_utf8("length", 6);
  printf("rope %g\\n", number(yk_get(yk_add(half, half), n)));
  yk items[3] = {yk_number(10), yk_number(20), yk_number(30)};
  yk a = yk_array_of(3, items);
  show("made", a);
  for (int i = 0; i < 6; i++) {
    yk v = yk_number(40 + 10 * i);
    yk_call_method(a, "push", 4, 1, &v);
  }
  show("grown", a);
  printf("length %g\\n", number(yk_get(a, n)));
  return 0;
}
`;

describe("the native runtime's arrays are V8's JSArray over a FixedArray (#1563)", () => {
  it("the layout is V8's", () => {
    expect(V8_LAYOUT.JSObject.elements).toBe(16);
    expect(V8_LAYOUT.JSArray.length).toBe(24);
    expect(V8_LAYOUT.FixedArray.length).toBe(8);
    expect(V8_LAYOUT.FixedArray.headerSize).toBe(16);
    // yk.c's root index.
    expect(V8_ROOT_INDEX.fixed_array_map).toBe(12);
  });

  it.skipIf(!canRun("x86_64-linux"))(
    "an array's length is a Smi at 24 and its elements a FixedArray, grown as it is pushed to",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "yakcc-v8-array-"));
      try {
        writeFileSync(join(dir, "yk.o"), compileRuntime());
        writeFileSync(join(dir, "h.c"), HARNESS);
        const cc = spawnSync("cc", ["h.c", "yk.o", "-lm", "-o", "run"], { cwd: dir });
        expect(cc.stderr.toString()).toBe("");
        const run = spawnSync(join(dir, "run"), [], { input: "" });
        expect(run.stderr.toString()).toBe("");
        const fixed = V8_INSTANCE_TYPE.FIXED_ARRAY_TYPE;
        expect(run.stdout.toString()).toBe(
          [
            "rope 400",
            // (A capacity fills its block (#2025): 4 slots and a header are a 64-byte block with room for 5;
            // pushed past them, 10 are a 112-byte one with room for 11.)
            `made tagged 1 length 3 length-low 0 elements-type ${fixed} capacity 5 first 10 last 30`,
            `grown tagged 1 length 9 length-low 0 elements-type ${fixed} capacity 11 first 10 last 90`,
            "length 9",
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
