// SPDX-License-Identifier: Apache-2.0
// Conversions between C's 64-bit integers and doubles, which the freestanding lowering makes with
// no compiler runtime (emit-llvm-c.test.ts, #2153).
#include <stdint.h>

double u64_to_f64(uint64_t x) { return (double)x; }
double i64_to_f64(int64_t x) { return (double)x; }
double product_to_f64(uint64_t a, uint64_t b) { return (double)(a * b) + (double)(a >> 3); }
uint64_t f64_to_u64(double x) { return x >= 0 && x < 1.8e19 ? (uint64_t)x : 7; }
int64_t f64_to_i64(double x) { return x > -9.2e18 && x < 9.2e18 ? (int64_t)x : 9; }
uint64_t widen_square(uint32_t a) { return (uint64_t)a * a * 3u; }
uint64_t mixed_loop(uint32_t a, int n) {
  uint32_t b = a;
  int c = 0;
  for (int i = 0; i < (n & 15); i++) {
    b = b * 7u + 1u;
    c = c * 3 + i;
  }
  return (uint64_t)b + (uint64_t)(int64_t)c;
}

// Constant data that holds addresses: of other constant data, and of functions.
static int twice(int x) { return 2 * x; }
static int thrice(int x) { return 3 * x; }
int name_char(int i, int j) {
  static const char *const names[] = {"apply", "construct", "get", "has"};
  return names[i & 3][j & 3];
}
int table_has_function(int i) {
  static int (*const ops[])(int) = {twice, thrice};
  return ops[i & 1] == twice ? 1 : 0;
}
static int first_of(const char *const *t, int i) { return t[i][0]; }
static int apply_at(int (*const *t)(int), int i, int x) { return t[i] == thrice ? x * 3 : x * 2; }
int name_first(int i) {
  static const char *const names[] = {"apply", "bind", "call"};
  return first_of(names, (i & 1) + 1);
}
int apply_from_table(int i, int x) {
  static int (*const ops[])(int) = {twice, thrice};
  return apply_at(ops, i & 1, x);
}

// Tables of tables, read by two indices.
int grid_name_char(int s, int i, int j) {
  const char *const names[2][2] = {{"valueOf", "toString"}, {"toString", "valueOf"}};
  return names[s & 1][i & 1][j & 7];
}
int grid_sum(int a, int b) {
  const int g[3][4] = {{1, 2, 3, 4}, {5, 6, 7, 8}, {9, 10, 11, 12}};
  int r = 0;
  for (int i = 0; i < 3; i++) r += g[i][(a + i) & 3] * (b & 7);
  return r;
}
uint64_t grid_u64(int s, int i) {
  static const uint64_t g[2][3] = {{1, 0xFFFFFFFFFFFFFFFFull, 3}, {4, 5, 0x8000000000000000ull}};
  return g[s & 1][(i & 3) % 3];
}

/* floor and trunc keep NaN and the infinities (not a conversion's out-of-range integer). */
double floor_trunc_special(int k) {
  int j = k & 7;
  double x = j == 0 ? __builtin_nan("") : j == 1 ? __builtin_inf() : j == 2 ? -__builtin_inf() : j - 3.5;
  return k & 8 ? __builtin_trunc(x) : __builtin_floor(x);
}
