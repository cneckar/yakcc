/* SPDX-License-Identifier: Apache-2.0 */
/* The driver of raise-llvm.test.ts (#1517): calls the crate's four functions, from rustc's build or the C
   raise-llvm.ts writes of its IR, on the same inputs. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int64_t yk_count_words(const uint8_t* p, size_t n);
uint64_t yk_sort_desc(uint32_t* p, size_t n);
uint64_t yk_mulmod(uint64_t a, uint64_t b, uint64_t m);
int64_t yk_format(int64_t a, uint32_t b, double c, uint8_t* out, size_t cap);
/* Each line a case: W <hex bytes> | S <n> <u32>... | M <a> <b> <m> | F <a> <b> <c bits hex> <cap>.
   Each result a line. */
int main(void) {
  char line[8192];
  while (fgets(line, sizeof line, stdin)) {
    char* p = line;
    char k = *p++;
    if (k == 'W') {
      uint8_t buf[4096]; size_t n = 0; unsigned v; int c;
      while (sscanf(p, " %2x%n", &v, &c) == 1) { buf[n++] = (uint8_t)v; p += c; }
      printf("%lld\n", (long long)yk_count_words(buf, n));
    } else if (k == 'S') {
      uint32_t xs[1024]; size_t n = strtoull(p, &p, 10);
      for (size_t i = 0; i < n; i++) xs[i] = (uint32_t)strtoull(p, &p, 10);
      uint64_t s = yk_sort_desc(xs, n);
      printf("%llu", (unsigned long long)s);
      for (size_t i = 0; i < n; i++) printf(" %u", xs[i]);
      printf("\n");
    } else if (k == 'M') {
      uint64_t a = strtoull(p, &p, 10), b = strtoull(p, &p, 10), m = strtoull(p, &p, 10);
      printf("%llu\n", (unsigned long long)yk_mulmod(a, b, m));
    } else if (k == 'F') {
      int64_t a = strtoll(p, &p, 10); uint32_t b = (uint32_t)strtoull(p, &p, 10);
      uint64_t bits = strtoull(p, &p, 16); size_t cap = strtoull(p, &p, 10);
      double c; memcpy(&c, &bits, 8);
      uint8_t out[256]; memset(out, 0, sizeof out);
      int64_t r = yk_format(a, b, c, out, cap);
      printf("%lld %.*s\n", (long long)r, r < 0 ? 0 : (int)r, (char*)out);
    }
  }
  return 0;
}
