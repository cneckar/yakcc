/* C's memory, for the C front end (#1363): pointers, &, *, [], ->, structs, arrays and unions by
 * clang's layout, string literals. Compiled natively with -fwrapv and shaved; both must agree. */
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>

struct pt {
  char tag;
  double x;
  int v[3];
  union {
    int i;
    unsigned char b[4];
  } u;
  struct pt *next;
  short s;
};

/* qsort's comparators: by int value, and bytewise over a width passed through the argument. */
int yk_cmp_int(const void *a, const void *b) {
  int x = *(const int *)a, y = *(const int *)b;
  return (x > y) - (x < y);
}
int yk_cmp_bytes(const void *a, const void *b, void *w) {
  size_t n = *(size_t *)w;
  const unsigned char *p = a, *q = b;
  for (size_t i = 0; i < n; i++)
    if (p[i] != q[i]) return p[i] < q[i] ? -1 : 1;
  return 0;
}

/* An array of structs in the caller's memory, linked through ->, then walked. */
double yk_struct_walk(struct pt *ps, int n) {
  for (int i = 0; i < n; i++) {
    ps[i].tag = (char)(i * 37);
    ps[i].x = i * 1.5;
    ps[i].v[i % 3] = i;
    ps[i].u.i = i * 0x01020304;
    ps[i].next = i + 1 < n ? &ps[i + 1] : 0;
    ps[i].s = (short)(i * 1000);
  }
  double t = 0;
  for (struct pt *p = ps; p; p = p->next) t += p->x + p->v[0] + p->u.b[1] + p->tag + p->s;
  return t;
}

/* A local struct with a partial initializer (the rest is zero), modified through a pointer. */
int yk_local_struct(int a) {
  struct pt p = {1, 2.5, {a, 2}};
  struct pt *q = &p;
  q->v[2] += a;
  q->u.b[3] = (unsigned char)a;
  return p.v[0] + p.v[2] + (int)p.x + p.tag + p.u.i + (int)sizeof(struct pt);
}

/* String literals are constant memory. */
int yk_string_sum(int i) {
  const char *s = i & 1 ? "hello, world\n" : "\x7f\001abc\377";
  int t = 0;
  while (*s) t = t * 31 + *s++;
  return t;
}

/* A local array used through pointers, walked backward. */
int yk_local_array(int n) {
  int a[10];
  int *p = a;
  for (int i = 0; i < 10; i++) p[i] = i * n;
  int s = 0;
  for (int *q = a + 9; q > a; q--) s = s * 3 + *q;
  return s + *a;
}

/* A static constant table whose address is taken: constant memory, the same every call. */
static int yk_table_sum(const int *t, int n) {
  int s = 0;
  for (int i = 0; i < n; i++) s = s * 31 + t[i];
  return s;
}
int yk_static_table(int n) {
  static const int table[8] = {3, -1, 4, 1, -5, 9, 2};
  return yk_table_sum(table, (n & 7) + 1) + table[n & 7];
}

/* Two addresses' distance, in elements. */
long yk_ptr_diff(int n) {
  int buf[64];
  int *p = buf + (n & 31);
  int *q = &buf[63];
  return q - p;
}

/* Locals whose address is taken. */
int yk_swap(int a, int b) {
  int x = a, y = b;
  int *px = &x, *py = &y;
  int t = *px;
  *px = *py;
  *py = t;
  return x * 1000 + y;
}

/* A char array initialized from a string, written, and summed through unsigned char. */
int yk_char_array(int k) {
  char s[16] = "abc";
  s[3] = (char)k;
  s[4] = (char)(k >> 8);
  const unsigned char *u = (const unsigned char *)s;
  int t = 0;
  for (int i = 0; i < 16; i++) t = t * 7 + u[i];
  return t;
}

/* Forward gotos: out of loops, to a cleanup label, to labels that nest and overlap. */
int yk_goto(int a, int b) {
  int t = 0;
  if (a < 0) goto negative;
  for (int i = 0; i < a % 50; i++) {
    t += i * b;
    if (t > 1000) goto big;
    if ((t & 7) == 3) goto odd;
  }
  t += 1;
odd:
  t = t * 3 + 1;
big:
  if (b == 7) goto done;
  t ^= 0x55;
  goto done;
negative:
  t = -a;
  /* A declaration inside the gotos' block, its variable used past their label (sqlite-vec's
   * vec0Update_Delete_ClearMetadata). */
  int u;
done:
  u = t * 2 + b;
  return u - b - t;
}

/* Forward gotos into a loop: from before it into a case of its switch, and into a label after
 * a declaration in an if of its body (ICU's ISO-2022 decoders, `goto escape` and `goto
 * getTrailByte` to continue a partial sequence). */
int yk_goto_loop(int a, int b) {
  int t = 0, i = 0;
  int n = (a & 0x7fffffff) % 20;
  int c = 0;
  if ((b & 3) == 1) {
    t = 5;
    goto mid;
  } else if ((b & 3) == 2) {
    c = 3;
    goto tail;
  } else if ((b & 7) == 3) {
    t = 40;
    goto inner;
  }
  while (i < n) {
    t += 1;
    if (t < 1000) {
      c = (a >> (i % 8)) & 7;
      i++;
      switch (c) {
      case 0:
        t += 2;
        continue;
      case 1:
        t -= 1;
      mid: {
        int q = t * 3;
        t = q % 97;
      }
        if (t > 50) break;
        continue;
      case 2:
        t ^= 9;
        break;
      default:
      tail:
        t += c * 7;
        break;
      }
      t += 1;
    } else {
      int z = t / 2;
      i++;
      if (z > 600) {
      inner:
        t -= t / 7 + 1;
      }
      if (t > 5000) break;
    }
  }
  return t * 31 + i;
}

/* Module state: a file-scope static, a global table, pointers into them and a function pointer in
 * static initializers, and a static local; each call changes them, so a sequence of calls checks
 * that the state persists. */
static int counter = 5;
int yk_global_table[4] = {1, 2, 3, 4};
static int *ptrs[2] = {&yk_global_table[1], &counter};
static int (*cmp)(const void *, const void *) = yk_cmp_int;
static const char *greeting = "hi";
int yk_state(int a) {
  static int calls;
  calls++;
  counter += a;
  yk_global_table[a & 3] += counter;
  return counter * 100 + *ptrs[0] + *ptrs[1] + calls * 7 + cmp(&a, &counter) + greeting[1];
}

/* Variable arguments: int, long and double through va_arg, a va_list passed on, and va_copy. */
static long yk_sum_va(int n, ...) {
  va_list ap;
  va_start(ap, n);
  long t = 0;
  for (int i = 0; i < n; i++) {
    if (i % 3 == 2) t += (long)(va_arg(ap, double) * 10);
    else if (i % 3 == 1) t += va_arg(ap, long);
    else t += va_arg(ap, int);
  }
  va_end(ap);
  return t;
}
static int yk_vcount(const char *fmt, va_list ap) {
  int t = 0;
  for (; *fmt; fmt++) {
    if (*fmt == 'd') t += va_arg(ap, int);
    else if (*fmt == 's') {
      const char *s = va_arg(ap, const char *);
      while (*s) t += *s++;
    }
  }
  return t;
}
static int yk_count(const char *fmt, ...) {
  va_list ap, aq;
  va_start(ap, fmt);
  va_copy(aq, ap);
  int a = yk_vcount(fmt, ap);
  int b = yk_vcount(fmt, aq);
  va_end(aq);
  va_end(ap);
  return a * 1000 + b;
}
int yk_varargs(int a, int b) {
  return (int)yk_sum_va(5, a, (long)b * 1000000000L, 2.5, b, (long)a) + yk_count("dsd", a, "hey", b);
}

/* Bit-fields: unsigned, signed (sign-extended), 40 bits wide, one bit; set, compound-assigned,
 * incremented, read back, and an assignment's value. */
struct flags {
  unsigned a : 3;
  int b : 5;
  unsigned long long c : 40;
  unsigned char d : 1;
  short e : 7;
};
int yk_bits(int x, int y) {
  struct flags f = {1};
  f.b = y;
  f.c = (unsigned long long)x * 1000003u;
  f.d = y;
  f.e = x - y;
  f.a += x;
  f.b++;
  f.e -= 3;
  int last = (f.b = x);
  return f.a + f.b * 10 + (int)(f.c % 100000) + f.d * 7 + f.e * 1000 + last * 3;
}

/* A switch whose case labels are inside its statements (musl's vfprintf), a goto back to a label
 * of its body, a continue of the loop outside it, a default, and a goto out. */
int yk_switch(int a, int b) {
  static const char ops[] = "npxodu cmsC!z";
  int n = 0, r = 0;
  for (int k = 0; k < 6; k++) {
    char c = ops[(unsigned)(a + k * b) % 13];
    if (c == '!' && b > 5) goto overflow;
    switch (c) {
    case 'n': n++; continue;
    case 'p': r = 2;
    case 'x': r += 3;
      if (0) {
    case 'o': r = 5;
      } if (0) {
    case 'd': r = 7;
    case 'u': r += 1;
      }
      if (r > 40 + b) goto overflow;
      break;
    narrow_c:
    case 'c': r = r * 2 + 9; break;
    case 'm': if (1) r = 4; else
    case 's': r = 6;
      break;
    case 'C': if (!(b & 1)) goto narrow_c; r = 11; continue;
    default: r -= 1;
    }
    n += r;
  }
  return n;
overflow:
  return -n - 1;
}
