/* SPDX-License-Identifier: Apache-2.0 */
/* The driver of scripts/rollup-parse-check.ts (#1517): rollup's parse_ast, raised as C, on each file named on
   stdin; prints each AST buffer's length and FNV-1a hash. psm's stack switching is assembly, so it is
   here as C: the callback runs on this stack (the check runs with an unlimited stack). */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
size_t yk_parse_ast(const uint8_t* p, size_t n, uint32_t flags, uint8_t* out, size_t cap);
void* rust_psm_stack_pointer(void) { return __builtin_frame_address(0); }
uint8_t rust_psm_stack_direction(void) { return 2; }
void rust_psm_on_stack(uint64_t data, uint64_t ret, void (*cb)(uint64_t, uint64_t), void* sp) { (void)sp; cb(data, ret); }
int main(void) {
  char path[4096];
  while (fgets(path, sizeof path, stdin)) {
    path[strcspn(path, "\n")] = 0;
    FILE* f = fopen(path, "rb"); if (!f) { printf("? %s\n", path); continue; }
    fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
    uint8_t* code = malloc(n + 1); fread(code, 1, n, f); fclose(f);
    size_t len = yk_parse_ast(code, n, 0, 0, 0);
    uint8_t* out = malloc(len + 1);
    yk_parse_ast(code, n, 0, out, len);
    uint64_t h = 1469598103934665603ull;
    for (size_t i = 0; i < len; i++) { h ^= out[i]; h *= 1099511628211ull; }
    printf("%zu %016llx %s\n", len, (unsigned long long)h, path);
    free(code); free(out);
  }
  return 0;
}
