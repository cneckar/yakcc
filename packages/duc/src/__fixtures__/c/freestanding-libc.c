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
