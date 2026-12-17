/* ILP32 (#2153): pointers and longs of 4 bytes on 32-bit arm; each tN folds to a constant or is target-free. */
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
static const char *const names[4] = {"zero", "one", "two", "three"};
struct node { struct node *next; long v; };
static struct node c = {0, 3}, b = {&c, 2}, a = {&b, 1};
static long sum(int n, ...) {
  va_list ap; va_start(ap, n);
  long s = 0;
  for (int i = 0; i < n; i++) s = s * 10 + va_arg(ap, long);
  va_end(ap);
  return s;
}
long t1(void) { return (long)sizeof(void *) * 1000 + (long)sizeof(long) * 100 + (long)sizeof(names) + (long)sizeof(struct node) * 10000; }
long t2(void) { long s = 0; for (int i = 0; i < 4; i++) s = s * 7 + names[i][1]; return s; }
long t3(void) { long s = 0; for (struct node *p = &a; p; p = p->next) s = s * 10 + p->v; return s; }
long t4(void) { char buf[40]; char *p = buf + 37; size_t d = (size_t)(p - buf); ptrdiff_t e = buf - p; return (long)d * 1000 + e; }
long t5(void) { return sum(3, 4L, 5L, 6L); }
long t6(void) { unsigned long x = 0xffffffffUL; x += 2; return (long)x; }
long t7(void) { uintptr_t u = (uintptr_t)&b; struct node *q = (struct node *)u; return q->next->v + (long)(sizeof(uintptr_t) * 10); }
