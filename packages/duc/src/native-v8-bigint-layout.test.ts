// SPDX-License-Identifier: Apache-2.0
/**
 * The native runtime's BigInts are V8's (#1563, DEC-DUC-V8-VALUES-001 stage A): laid out as V8's
 * BigInt (src/objects/bigint.h), with the map the program's isolate's read-only roots give
 * (`bigint_map`, a Map whose instance type is BIG_INT_BASE_TYPE), V8's bit field (the sign in bit
 * 0, the length in bits 1 to 30) and the digits, 64 bits each, least significant first.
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
yk yk_bigint_literal(const char *, uint64_t);
yk yk_bigint_from_i128(uint64_t, uint64_t);
#define PTR(v) ((const uint8_t *)(uintptr_t)((v) & 0x0000FFFFFFFFFFFFull))
static uint32_t u32(yk s, int at) { uint32_t x; memcpy(&x, PTR(s) + at, 4); return x; }
static uint64_t u64(yk s, int at) { uint64_t x; memcpy(&x, PTR(s) + at, 8); return x; }
static void show(const char *name, yk b) {
  uint64_t map = u64(b, ${V8_LAYOUT.HeapObject.map});
  uint16_t type;
  memcpy(&type, (const uint8_t *)(uintptr_t)(map - ${V8_TAGGING.heapObjectTag}) + ${V8_LAYOUT.Map.instanceType}, 2);
  uint32_t bits = u32(b, ${V8_LAYOUT.BigInt.bitfield});
  printf("%s map-tag %llu type %u sign %u length %u", name, (unsigned long long)(map & 3), type,
         bits & 1, bits >> 1);
  for (uint32_t i = 0; i < bits >> 1; i++)
    printf(" d%u %llu", i, (unsigned long long)u64(b, ${V8_LAYOUT.BigInt.digits} + 8 * (int)i));
  printf("\\n");
}
int main(void) {
  /* The isolate, made by the first V8 function called (a number formatted). */
  yk_add(yk_string_utf8("x", 1), yk_number(1.5));
  show("five", yk_bigint_literal("5", 1));
  show("minus-five", yk_bigint_from_i128((uint64_t)-5, (uint64_t)-1));
  /* 2^128 + 3: three digits. */
  const char *big = "340282366920938463463374607431768211459";
  show("big", yk_bigint_literal(big, strlen(big)));
  show("zero", yk_bigint_from_i128(0, 0));
  return 0;
}
`;

describe("the native runtime's BigInts are V8's (#1563)", () => {
  it("yk.c's root index is v8-layout's bigint_map", () => {
    expect(V8_ROOT_INDEX.bigint_map).toBe(43);
  });

  it.skipIf(!canRun("x86_64-linux"))(
    "a BigInt has V8's map, bit field and digits",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "yakcc-v8-bigint-"));
      try {
        writeFileSync(join(dir, "yk.o"), compileRuntime());
        writeFileSync(join(dir, "h.c"), HARNESS);
        const cc = spawnSync("cc", ["h.c", "yk.o", "-lm", "-o", "run"], { cwd: dir });
        expect(cc.stderr.toString()).toBe("");
        const run = spawnSync(join(dir, "run"), [], { input: "" });
        expect(run.stderr.toString()).toBe("");
        const out = run.stdout.toString();
        const fields = (name: string): Record<string, number> => {
          const line = out.split("\n").find((l) => l.startsWith(`${name} map-tag`)) ?? "";
          const words = line.split(" ").slice(1);
          const r: Record<string, number> = {};
          for (let k = 0; k < words.length; k += 2) r[words[k] as string] = Number(words[k + 1]);
          return r;
        };
        for (const name of ["five", "minus-five", "big", "zero"]) {
          const f = fields(name);
          expect(f["map-tag"], name).toBe(V8_TAGGING.heapObjectTag);
          expect(f.type, name).toBe(V8_INSTANCE_TYPE.BIG_INT_BASE_TYPE);
        }
        expect(fields("five")).toMatchObject({ sign: 0, length: 1, d0: 5 });
        expect(fields("minus-five")).toMatchObject({ sign: 1, length: 1, d0: 5 });
        expect(fields("big")).toMatchObject({ sign: 0, length: 3, d0: 3, d1: 0, d2: 1 });
        expect(fields("zero")).toMatchObject({ sign: 0, length: 0 });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    3_600_000,
  );
});
