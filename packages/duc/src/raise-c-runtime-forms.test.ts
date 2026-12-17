// SPDX-License-Identifier: Apache-2.0
// C forms the native runtime's own source uses (#2151, shaving runtime/yk.c): a GNU statement
// expression, where its macros need statements in an expression; a record with an unnamed
// bit-field; a compound literal's address in a static's initializer; and two statics of one name
// in one function; a static local written by element or member, state between calls. Each equal
// to the same C compiled natively, on generated vectors.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkVectors, differentialVectors, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-runtime-forms-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const raised = (name: string, source: string) => {
  const file = join(work, `${name}.c`);
  writeFileSync(file, source);
  return { file, r: raise({ kind: "c", files: [file] }) };
};

/** Raised with no refusal, and equal to native on its vectors. */
const equalNative = (name: string, source: string): void => {
  const { file, r } = raised(name, source);
  expect(r.refused).toEqual([]);
  const { vectors, skipped } = differentialVectors({ kind: "c", files: [file] }, r, { count: 200 });
  expect(skipped).toEqual([]);
  const fv = vectors.find((v) => v.name === name);
  expect(fv?.vectors.length).toBeGreaterThan(200);
  const c = checkVectors(linkRaised(r), fv as never);
  expect(c.failures).toEqual([]);
  expect(c.passed).toBe(fv?.vectors.length);
};

describe.skipIf(!hasClang)("the C forms of the native runtime's source, raised", () => {
  it("a statement expression: its statements in order, then its value; in a call's argument and a conditional's arm", () => {
    equalNative(
      "yk_se",
      `static int mix(int *slot, int n, const int *v) { int s = *slot; for (int i = 0; i < n; i++) s = s * 31 + v[i]; *slot = s; return s; }
#define M(...) ({ int cell_ = 3; int argv_[] = {__VA_ARGS__}; mix(&cell_, sizeof argv_ / sizeof argv_[0], argv_); })
static int twice(int x) { return x * 2; }
int yk_se(int a, int b) {
  int x = M(a, b);
  int y = twice(M(b));
  int z = a > b ? M(a, a, b) : M(b, x);
  return x ^ y ^ z ^ M(a + 1, M(b - 1));
}`,
    );
  }, 120_000);

  it("a static local written by element or member (yk.c's cached closures): state, kept between calls", () => {
    equalNative(
      "yk_static_written",
      `static int made;
static int make(int i) { return ++made * 10 + i; }
static int member(int i, int reset) {
  static int fns[4];
  static struct { int hits; } st;
  if (reset) { for (int k = 0; k < 4; k++) fns[k] = 0; st.hits = 0; made = 0; return 0; }
  if (fns[i & 3] == 0) fns[i & 3] = make(i & 3); else st.hits++;
  return fns[i & 3] * 100 + st.hits;
}
int yk_static_written(int a, int b) {
  member(0, 1);
  int x = member(a, 0), y = member(b, 0), z = member(a, 0);
  return (x == z) * 1000000 + x * 1000 + y + z;
}`,
    );
  }, 120_000);

  it("a macro's static, expanded twice in one function: two statics, each its own", () => {
    // (Each site keeps the first value it saw. One static shared by both would give the second
    // site the first's.)
    equalNative(
      "yk_two",
      `static int first(int *slot, int v) { if (*slot == 0) *slot = v | 1; return *slot; }
#define KEEP(v) ({ static int kept_; first(&kept_, v); })
int yk_two(int a, int b) { int x = KEEP(a); int y = KEEP(b); return x * 3 + y; }`,
    );
  }, 120_000);

  it("a freestanding memcpy that moves words by __builtin_memcpy: a load and a store, not a call to itself", () => {
    const file = join(work, "own_memcpy.c");
    writeFileSync(
      file,
      `typedef unsigned long size_t;
typedef unsigned long long u64;
void *memcpy(void *restrict d, const void *restrict s, size_t n) {
  unsigned char *p = d;
  const unsigned char *q = s;
  for (; n >= 8; n -= 8, p += 8, q += 8) { u64 w; __builtin_memcpy(&w, q, 8); __builtin_memcpy(p, &w, 8); }
  for (; n >= 2; n -= 2, p += 2, q += 2) { unsigned short h; __builtin_memcpy(&h, q, 2); __builtin_memcpy(p, &h, 2); }
  while (n--) *p++ = *q++;
  return d;
}
u64 yk_own_memcpy(const unsigned char *src, unsigned n) {
  unsigned char buf[40];
  for (int i = 0; i < 40; i++) buf[i] = (unsigned char)(i * 7);
  unsigned char *end = memcpy(buf + 3, src, n % 31);
  u64 h = (u64)(end - buf);
  for (int i = 0; i < 40; i++) h = h * 1099511628211ULL + buf[i];
  return h;
}`,
    );
    const args = ["-ffreestanding", "-fno-builtin"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    // The atom calls nothing: its copy is the memory's own loads and stores.
    expect(r.functions.find((f) => f.name === "memcpy")?.links).toEqual([]);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args }, r, {
      count: 200,
      only: ["yk_own_memcpy"],
    });
    const fv = vectors.find((v) => v.name === "yk_own_memcpy");
    expect(fv?.vectors.length).toBeGreaterThan(200);
    const c = checkVectors(linkRaised(r), fv as never);
    expect(c.failures).toEqual([]);
    expect(c.passed).toBe(fv?.vectors.length);
  }, 120_000);

  it("__builtin_memcpy of a size not constant inside memcpy itself is refused, not made a call to itself", () => {
    const { r } = raised(
      "self_memcpy",
      `typedef unsigned long size_t;
void *memcpy(void *restrict d, const void *restrict s, size_t n) { return __builtin_memcpy(d, s, n); }`,
    );
    expect(r.refused.map((x) => [x.name, x.reason])).toEqual([
      [
        "memcpy",
        "__builtin_memcpy inside memcpy itself, other than a copy of 1, 2, 4 or 8 constant bytes",
      ],
    ]);
  }, 120_000);

  it("a statement expression with control flow in it is refused, not reordered", () => {
    const { r } = raised(
      "yk_flow",
      "int yk_flow(int a) { return ({ int s = 0; for (int i = 0; i < a; i++) s += i; s; }); }",
    );
    expect(r.refused.map((x) => [x.name, x.reason])).toEqual([
      ["yk_flow", "a statement expression whose statements are not all expressions"],
    ]);
  }, 120_000);

  it("a record with an unnamed bit-field and a flexible array: V8's BigInt as the runtime lays it out", () => {
    equalNative(
      "yk_bf",
      `#include <stdint.h>
typedef struct { uint64_t map; uint32_t neg : 1; uint32_t len : 30; uint32_t : 1; uint32_t pad; uint64_t d[]; } big;
_Static_assert(sizeof(big) == 16, "the digits at 16");
static uint64_t buf[4];
int yk_bf(int a, int b) {
  big *p = (big *)buf;
  p->neg = a & 1; p->len = b & 0x3fffffff; p->pad = 9; p->d[0] = 5; p->d[1] = (uint64_t)a;
  return (int)(p->neg + p->len * 2 + p->pad + p->d[0] + p->d[1] + (buf[1] >> 31));
}`,
    );
  }, 120_000);

  it("a compound literal's address in a static's initializer: a table of tables", () => {
    equalNative(
      "yk_cl",
      `#include <stddef.h>
static const struct { const char *name; const char *const *methods; const int *sizes; } table[3] = {
  {"Object", (const char *const[]){"at", "bind", NULL}, (const int[]){2, 4}},
  {"Fn", (const char *const[]){"call", NULL}, (const int[]){4}},
  {"Map", (const char *const[]){NULL}, (const int[]){0}},
};
int yk_cl(int a) {
  unsigned w = (unsigned)a % 3;
  int n = table[w].name[0], i = 0;
  for (const char *const *m = table[w].methods; *m != NULL; m++, i++) n = n * 7 + (*m)[0] + table[w].sizes[i];
  return n;
}`,
    );
  }, 120_000);
});

describe.skipIf(!hasClang)("evidence for a unit its program completes (#2152)", () => {
  /** The unit's vectors against its raised functions: per function, what passed and what failed. */
  const evidence = (name: string, source: string) => {
    const { file, r } = raised(name, source);
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file] }, r, {
      count: 60,
    });
    const linked = linkRaised(r);
    const by = new Map(
      vectors.map((fv) => {
        const c = checkVectors(linked, fv as never);
        return [fv.name, { vectors: fv.vectors.length, passed: c.passed, failures: c.failures }];
      }),
    );
    return { by, skipped };
  };

  it("a function its program provides: the native original builds, and a call that reaches it is not a vector", () => {
    // (`provided` is defined nowhere here: the unit links with a body that traps in its place.)
    const { by } = evidence(
      "yk_alone",
      `int provided(int);
int yk_alone(int a, int b) { return a * 31 + b; }
int yk_calls(int a) { return provided(a) + 1; }`,
    );
    expect(by.get("yk_alone")?.failures).toEqual([]);
    expect(by.get("yk_alone")?.passed).toBeGreaterThan(60);
    expect(by.get("yk_calls")?.passed ?? 0).toBe(0);
    expect(by.get("yk_calls")?.failures ?? []).toEqual([]);
  }, 120_000);

  it("a double out of an int's range converted to one is undefined, and not a vector", () => {
    const { by } = evidence("yk_cast", "int yk_cast(double d) { return (int)d; }");
    expect(by.get("yk_cast")?.failures).toEqual([]);
    expect(by.get("yk_cast")?.passed).toBeGreaterThan(0);
  }, 120_000);

  it("a number the function stores that is an address of the model by value compares as the number it is", () => {
    // (65536 is 0x10000, where the model's memory starts; the static puts something there.)
    const { by } = evidence(
      "yk_store",
      `#include <stdint.h>
static int64_t cell = 7;
void yk_store(uint64_t a, uint64_t *out) { cell += (int64_t)(a & 1); *out = ((a & 3) + 1) * 65536; }`,
    );
    expect(by.get("yk_store")?.failures.map((f) => f.slice(0, 220))).toEqual([]);
    expect(by.get("yk_store")?.passed).toBeGreaterThan(60);
  }, 120_000);
});
