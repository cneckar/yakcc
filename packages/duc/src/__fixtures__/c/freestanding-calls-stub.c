/* SPDX-License-Identifier: Apache-2.0 */
/* The externals freestanding-calls.c declares, as the program link supplies them (test only). */
long long ext_scale(long long a, int k) { return a * k - 1; }
unsigned char ext_low(unsigned x) { return (unsigned char)(x * 37u); }
int ext_apply(int (*f)(int), int x) { return f(x) - 2; }
#include <stdarg.h>
int ext_sum(int n, ...) {
  va_list ap;
  va_start(ap, n);
  int s = 0;
  for (int i = 0; i < n; i++) s += va_arg(ap, int);
  va_end(ap);
  return s;
}
double ext_avg(int n, ...) {
  va_list ap;
  va_start(ap, n);
  double s = 0;
  for (int i = 0; i < n; i++) s += va_arg(ap, double);
  va_end(ap);
  return n == 0 ? 0 : s / n;
}
#include <stdlib.h>
void ext_stop(void) { abort(); }
