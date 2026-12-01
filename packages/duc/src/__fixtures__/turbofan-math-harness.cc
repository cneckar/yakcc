// SPDX-License-Identifier: Apache-2.0
// Test scaffolding for raise-turbofan.test.ts (#1366): runs V8's MathAbs, MathFloor and MathMax as
// raise-turbofan.ts writes them, natively, over stand-in leaves. Not an atom: the heap here is only
// what those built-ins read on Smis and HeapNumbers (a HeapNumber is its map word and its double, as
// V8 lays it out without pointer compression), and every other leaf aborts.
//
// It reads lines "<abs|floor|max> <n> <arg>..." (an argument is "s:<int>", a Smi, or "d:<hex bits>",
// a HeapNumber) and prints each result as "s:<int>" or "d:<hex bits>".
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t fake_objects[16];
#define ROOT(n, i) extern "C" uint64_t yk_v8_root_##n = (uint64_t)&fake_objects[i] + 1;
ROOT(heap_number_map, 1)
ROOT(exception, 2)
ROOT(undefined_value, 3)
static uint64_t js_limit = 0;
extern "C" uint64_t yk_v8_ext_StackGuard_address_of_jslimit = (uint64_t)&js_limit;
extern "C" void* yk_v8_isolate = 0;
extern "C" uint64_t yk_v8_allocate(uint64_t size, uint32_t) { return (uint64_t)calloc(1, size) + 1; }
extern "C" void yk_v8_write_barrier(uint64_t, uint64_t, uint64_t) {}
extern "C" uint32_t yk_v8_stack_pointer_greater_than(uint64_t) { return 1; }

static uint64_t heap_number(double d) {
  uint64_t* o = (uint64_t*)calloc(2, 8);
  o[0] = yk_v8_root_heap_number_map;
  memcpy(&o[1], &d, 8);
  return (uint64_t)o + 1;
}
extern "C" uint64_t yk_v8_root_smi_max_value_plus_one = heap_number(2147483648.0);

#include "turbofan-math.cc"

extern "C" uint64_t V8B_NonNumberToNumber(uint64_t, uint64_t, uint64_t) { abort(); }
namespace v8 {
namespace internal {
uint64_t Runtime_StackGuard(int, uint64_t*, void*) { abort(); }
int32_t DoubleToInt32_NoInline(double) { abort(); }
}  // namespace internal
namespace base {
namespace ieee754 {
double pow(double, double) { abort(); }
double atan2(double, double) { abort(); }
#define F(n) \
  double n(double) { abort(); }
F(acos) F(acosh) F(asin) F(asinh) F(atan) F(atanh) F(cbrt) F(cos) F(cosh) F(exp) F(expm1) F(log)
F(log10) F(log1p) F(log2) F(sin) F(sinh) F(tan) F(tanh)
}  // namespace ieee754
}  // namespace base
}  // namespace v8

static uint64_t parse(const char* s) {
  if (s[0] == 's') return (uint64_t)(int64_t)atoll(s + 2) << 32;
  uint64_t bits = strtoull(s + 2, 0, 16);
  double d;
  memcpy(&d, &bits, 8);
  return heap_number(d);
}

static void print(uint64_t x) {
  if ((x & 1) == 0) {
    printf("s:%lld\n", (long long)((int64_t)x >> 32));
    return;
  }
  uint64_t* o = (uint64_t*)(x - 1);
  if (o[0] == yk_v8_root_heap_number_map) {
    printf("d:%016llx\n", (unsigned long long)o[1]);
    return;
  }
  printf("?:%llx\n", (unsigned long long)x);
}

int main() {
  char fn[16];
  int n;
  while (scanf("%15s %d", fn, &n) == 2) {
    uint64_t a[8] = {0};
    char buf[64];
    for (int i = 0; i < n && i < 8; i++) {
      if (scanf("%63s", buf) != 1) return 1;
      a[i] = parse(buf);
    }
    uint64_t undef = yk_v8_root_undefined_value;
    // A JavaScript built-in's frame: [fp] the caller's frame pointer, [fp + 8] the return address,
    // [fp + 16] the receiver, then the arguments.
    uint64_t frame[16] = {0};
    uint64_t r;
    // Fixed arity: target, receiver, x, new target, argument count (with the receiver), context.
    if (!strcmp(fn, "abs")) r = V8B_MathAbs((uint64_t)frame, 0, undef, a[0], undef, 2, 0);
    else if (!strcmp(fn, "floor")) r = V8B_MathFloor((uint64_t)frame, 0, undef, a[0], undef, 2, 0);
    else {
      // Variadic: target, new target, argument count (with the receiver), context; the arguments
      // in the frame.
      frame[2] = undef;
      for (int i = 0; i < n; i++) frame[3 + i] = a[i];
      r = V8B_MathMax((uint64_t)frame, 0, undef, (uint64_t)(n + 1), 0);
    }
    print(r);
  }
  return 0;
}
