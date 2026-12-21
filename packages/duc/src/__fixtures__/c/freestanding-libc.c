// SPDX-License-Identifier: Apache-2.0
// A unit that defines the C library's memset and memcpy itself, as nolibc.h does: the freestanding
// lowering must not turn their loops into calls to memset and memcpy, which are themselves
// (emit-llvm-c.test.ts, #2153).
#include <stddef.h>

void *memset(void *d, int c, size_t n) {
  unsigned char *p = d;
  while (n-- > 0) *p++ = (unsigned char)c;
  return d;
}
void *memcpy(void *restrict d, const void *restrict s, size_t n) {
  unsigned char *p = d;
  const unsigned char *q = s;
  while (n-- > 0) *p++ = *q++;
  return d;
}
int filled_sum(int c, int n) {
  unsigned char a[64], b[64];
  size_t k = (size_t)(n & 63);
  memset(a, c, k);
  memcpy(b, a, k);
  int sum = 0;
  for (size_t i = 0; i < k; i++) sum += b[i];
  return sum;
}

// The unit's own strlen, of a literal at an inlined call, as yk.c's key_is has it: its loads are of
// constant data at constant offsets, so the length is a constant after inlining, not a loop.
size_t strlen(const char *s) {
  size_t n = 0;
  while (s[n]) n++;
  return n;
}
static inline __attribute__((always_inline)) int key_is(const char *k, size_t kn, const char *name) {
  size_t n = __builtin_strlen(name);
  if (kn != n) return 0;
  for (size_t i = 0; i < n; i++)
    if (k[i] != name[i]) return 0;
  return 1;
}
int key_kind(const char *k, size_t kn) {
  return key_is(k, kn, "valueOf") ? 1 : key_is(k, kn, "toString") ? 2 : 0;
}
int key_of(int n) {
  static const char *const names[3] = {"valueOf", "toString", "constructor"};
  const char *k = names[(unsigned)n % 3u];
  return key_kind(k, strlen(k)) * 10 + (int)strlen(k);
}
