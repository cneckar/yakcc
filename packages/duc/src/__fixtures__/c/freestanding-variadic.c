// SPDX-License-Identifier: Apache-2.0
// Variadic definitions called from C (#2225): each reads its variable arguments from the va_list
// a C caller's call made, integers and doubles in the target's registers and then on its stack.
#include <stdarg.h>
#include <stdint.h>

// Reads one argument per letter of `types`: i int, l long long, d double, p a pointer to an int.
static int64_t take(const char *types, va_list ap) {
  int64_t s = 0;
  for (const char *t = types; *t; t++) {
    s *= 3;
    if (*t == 'i') s += va_arg(ap, int);
    else if (*t == 'l') s += va_arg(ap, long long);
    else if (*t == 'd') s += (int64_t)(va_arg(ap, double) * 8);
    else if (*t == 'p') s += *va_arg(ap, int *);
  }
  return s;
}

int64_t vsum(const char *types, ...) {
  va_list ap;
  va_start(ap, types);
  int64_t s = take(types, ap);
  va_end(ap);
  return s;
}

// A C caller's own va_list, read here.
int64_t vtake(const char *types, va_list ap) { return take(types, ap); }

// Read twice: va_copy, and va_start again.
int64_t vtwice(const char *types, ...) {
  va_list ap, c;
  va_start(ap, types);
  va_copy(c, ap);
  int64_t a = take(types, ap);
  int64_t b = take(types, c);
  va_end(c);
  va_end(ap);
  va_start(ap, types);
  int64_t d = take(types, ap);
  va_end(ap);
  return a * 7 + b * 5 + d;
}

double dsum(int n, ...) {
  va_list ap;
  va_start(ap, n);
  double s = 0;
  for (int i = 0; i < n; i++) s = s * 2 + va_arg(ap, double);
  va_end(ap);
  return s;
}

// A variadic call inside the unit: the list the raise builds.
int64_t inside(int a, double b) {
  static int k = 11;
  return vsum("idlpidlpiddd", a, b, (long long)a << 40, &k, a + 1, b * 3, -7ll, &k, 9, 0.5, 1.25, -2.5);
}
