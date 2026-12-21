/* SPDX-License-Identifier: Apache-2.0 */
/* Calls at the C calling convention (#2153): through a function pointer of each kind of C value,
   both spellings, and of an external only its declaration gives (freestanding-calls-stub.c). */
#include <stdint.h>

static int twice(int x) { return 2 * x; }
static int thrice(int x) { return 3 * x; }
int call_int(int i, int x) {
  static int (*const ops[])(int) = {twice, thrice};
  return ops[i & 1](x);
}
int call_int_star(int i, int x) {
  int (*f)(int) = (i & 1) ? thrice : twice;
  return (*f)(x) + 1;
}

static unsigned long long mix(unsigned long long a, int s) { return (a << (s & 63)) ^ (a >> 7); }
static unsigned long long rot(unsigned long long a, int s) {
  return (a >> (s & 63)) | (a << ((64 - s) & 63));
}
unsigned long long call_u64(int i, unsigned long long a, int s) {
  unsigned long long (*const ops[])(unsigned long long, int) = {mix, rot};
  return ops[i & 1](a, s);
}

static long long neg64(long long a) { return -a; }
long long call_i64(long long a) {
  long long (*f)(long long) = neg64;
  return f(a) / 3;
}

static double halve(double x) { return x / 2; }
static double square(double x) { return x * x; }
double call_f64(int i, double x) {
  double (*const ops[])(double) = {halve, square};
  return ops[i & 1](x) + 0.25;
}

static unsigned char low_byte(int x) { return (unsigned char)x; }
static short neg16(short x) { return (short)-x; }
int call_narrow(int x) {
  unsigned char (*b)(int) = low_byte;
  short (*n)(short) = neg16;
  return b(x) * 100000 + n((short)x);
}

static int first_char(const char *s) { return s[0]; }
static int name_len(const char *s) {
  int n = 0;
  while (s[n] != 0) n++;
  return n;
}
int call_ptr(int i) {
  static int (*const ops[])(const char *) = {first_char, name_len};
  static const char *const names[] = {"alpha", "be", "gamma-delta"};
  return ops[i & 1](names[((unsigned)i >> 1) % 3]);
}

static void bump(int *p, int k) { *p += k; }
static void scale(int *p, int k) { *p *= k; }
int call_void(int i, int k) {
  void (*const ops[])(int *, int) = {bump, scale};
  int v = 7;
  ops[i & 1](&v, k);
  ops[(i >> 1) & 1](&v, 3);
  return v;
}

/* An external the program link supplies: its declaration gives its signature. */
extern long long ext_scale(long long a, int k);
extern unsigned char ext_low(unsigned x);
long long call_external(long long a, int k) { return ext_scale(a, k) + ext_low((unsigned)k); }

/* A function's address given to an external (atexit's, dl_iterate_phdr's callback): an address. */
static int add_one(int x) { return x + 1; }
extern int ext_apply(int (*f)(int), int x);
int call_with_fn(int x) { return ext_apply(add_one, x) * 10 + ext_apply(thrice, x); }

/* A variadic external: its arguments past its parameters passed as C promotes them (#2153). */
extern int ext_sum(int n, ...);
int call_variadic(int a) { return ext_sum(2, a, a + 1); }
extern double ext_avg(int n, ...);
double call_variadic_f64(double x) { return ext_avg(3, x, (float)x * 2, 1.5) + ext_sum(0); }
long long call_variadic_mixed(long long a, int b) {
  return ext_sum(3, b, (int)(a & 0xffff), (unsigned char)b) + (long long)ext_avg(1, (double)a);
}

/* An external that does not return: its attribute is not a parameter. */
extern void ext_stop(void) __attribute__((noreturn));
int call_noreturn(int x) {
  if (x == 123457) ext_stop();
  return x + 1;
}
