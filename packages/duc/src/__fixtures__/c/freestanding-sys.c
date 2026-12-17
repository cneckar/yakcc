// SPDX-License-Identifier: Apache-2.0
// Calls of the machine's externals, which no raised function defines: the system call (the system
// module's yk_sys) and C's copysign (emit-llvm-c.test.ts, #2153).
#include <stdint.h>
long yk_sys(long n, long a, long b, long c, long d, long e, long f);
double copysign(double x, double y);

// (The parent: both runs of the test are the same process's children.)
long parent_id(void) { return yk_sys(110, 0, 0, 0, 0, 0, 0); }
long write_nothing(int fd) { return yk_sys(1, fd, 0, 0, 0, 0, 0); }
long bad_call(int n) { return yk_sys(100000 + (n & 7), -1, 0, 0, 0, 0, 0); }
double signed_zero(double x) { return copysign(0, x); }

/* x86-64's SSE control and status register (nolibc.h's makecontext reads it). */
unsigned sse_control(void) { return __builtin_ia32_stmxcsr(); }
