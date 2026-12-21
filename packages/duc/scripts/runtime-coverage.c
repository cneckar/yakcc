/* SPDX-License-Identifier: Apache-2.0
   Function coverage for scripts/runtime-coverage.ts: clang's -fsanitize-coverage=func,trace-pc-guard
   calls this at each instrumented function's entry; the first call of each appends the caller's
   address to yk-cov.bin in the working directory, by raw x86-64 system calls (the program links no
   C library). */
#include <stdint.h>
static long sys3(long n, long a, long b, long c) {
  long r;
  __asm__ volatile("syscall" : "=a"(r) : "a"(n), "D"(a), "S"(b), "d"(c) : "rcx", "r11", "memory");
  return r;
}
static long fd = -1;
void __sanitizer_cov_trace_pc_guard_init(uint32_t *a, uint32_t *b) { (void)a; (void)b; }
void __sanitizer_cov_trace_pc_guard(uint32_t *g) {
  if (*g) return;
  *g = 1;
  /* open(path, O_APPEND | O_CREAT | O_WRONLY, 0644), then write(fd, &pc, 8) */
  if (fd < 0) fd = sys3(2, (long)"yk-cov.bin", 02000 | 0100 | 01, 0644);
  uint64_t pc = (uint64_t)__builtin_return_address(0);
  if (fd >= 0) sys3(1, fd, (long)&pc, 8);
}
