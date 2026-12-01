/* SPDX-License-Identifier: Apache-2.0 */
/* The driver of raise-llvm-std.test.ts (#1517): the std crate's two functions, from rustc's build or
   the C raise-llvm.ts writes of its IR, on each line's bytes (W <hex bytes>). */
#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
int64_t yk_std_words(const uint8_t* p, size_t n, uint8_t* out, size_t cap);
int64_t yk_std_counts(const uint8_t* p, size_t n, uint8_t* out, size_t cap);
int main(void) {
  char line[8192];
  while (fgets(line, sizeof line, stdin)) {
    if (line[0] != 'W') continue;
    char* p = line + 1;
    uint8_t buf[4096], out[4096];
    size_t n = 0;
    unsigned v;
    int c;
    while (sscanf(p, " %2x%n", &v, &c) == 1) { buf[n++] = (uint8_t)v; p += c; }
    int64_t r = yk_std_words(buf, n, out, sizeof out);
    printf("%lld %.*s\n", (long long)r, r < 0 ? 0 : (int)r, (char*)out);
    r = yk_std_counts(buf, n, out, n % 3 == 0 ? 8 : sizeof out);
    printf("%lld %.*s\n", (long long)r, r < 0 ? 0 : (int)r, (char*)out);
  }
  return 0;
}
