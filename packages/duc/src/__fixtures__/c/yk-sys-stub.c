// SPDX-License-Identifier: Apache-2.0
// The system call, as the system module's yk_sys makes it, for a test linked with the C library.
#define _GNU_SOURCE
#include <errno.h>
#include <unistd.h>
#include <sys/syscall.h>
long yk_sys(long n, long a, long b, long c, long d, long e, long f) {
  long r = syscall(n, a, b, c, d, e, f);
  return r == -1 ? -errno : r;
}
