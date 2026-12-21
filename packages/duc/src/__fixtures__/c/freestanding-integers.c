// SPDX-License-Identifier: Apache-2.0
// C's integers, which the freestanding lowering holds as integers (emit-llvm-c.test.ts, #2153):
// bitwise operations, shifts, multiplication that wraps, negation, comparisons across signs,
// remainders, mixed with doubles, Infinity and NaN beside them, a constant table, and integers of
// every narrow kind passed to and returned from the unit's own functions, converted to the kind
// as C converts them at the call; and addresses offset by them. Each function's result as clang's.
#include <stddef.h>
#include <stdint.h>

static const unsigned char class_of[16] = {0, 1, 1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5};
static const int sizes[6] = {16 >> 0, 32, 48, 64 * 1, 96, (int)(128u >> 0)};

int hash_mix(int n) {
  uint32_t h = 2166136261u;
  for (int i = 0; i < (n & 31); i++) {
    h ^= (uint32_t)(i * 7 + n);
    h *= 16777619u;
    h = (h << 13) | (h >> 19);
  }
  return (int)(h ^ (h >> 16));
}

int shifts(int n) {
  int a = n << (n & 15);
  unsigned b = (unsigned)n >> (n & 7);
  int c = n >> 3;
  return a ^ (int)b ^ c ^ ~n;
}

int signs(int n) {
  int neg = -n;
  int r = 0;
  if (neg < n) r |= 1;
  if (neg == 0) r |= 2;
  if ((unsigned)n > 100u) r |= 4;
  if (n % 7 < 0) r |= 8;
  return r * 16 + (n % 7) + neg / 3;
}

int wraps(int n) {
  int x = n * 1103515245 + 12345;
  short s = (short)(x >> 3);
  unsigned char c = (unsigned char)x;
  return x + s - c;
}

int table(int n) {
  int k = class_of[n & 15];
  int sum = 0;
  for (int i = 0; i <= k; i++) sum += sizes[i];
  return sum + k;
}

double mixed(int n) {
  int q = (n & 1023) * 3 - 512;
  long long w = (long long)q * 1000003;
  double d = q / 2.0 + (double)w;
  return q > 0 ? d : -d + (q & 7);
}

long long wide(long long n) {
  long long a = n & 0xffffffffffffLL;
  long long b = a + (a >> 4) - 17;
  return b < 0 ? -b : b * 2;
}

// Infinity and NaN are no integers: compared with, negated, beside integer arithmetic.
int finite_class(int n) {
  double d = n == 0 ? __builtin_inf() : n == 1 ? -__builtin_inf() : n == 2 ? __builtin_nan("") : n / 4.0;
  int r = (d != d) * 4 + __builtin_isinf(d) * 2 + (d == -__builtin_inf());
  return r * 100 + (n & 7);
}

// Each narrow kind as a parameter and a result of the unit's own functions; the arguments out of
// the kind's range, converted at the call as C converts them.
static short to_short(int x) { return (short)(x * 3); }
static unsigned char to_byte(unsigned x) { return (unsigned char)(x + 200u); }
static unsigned mix(int a, unsigned b, short c, unsigned char d, signed char e, unsigned short f) {
  return (unsigned)a * 31u + b * 7u + (unsigned)c * 5u + d * 3u + (unsigned)e + f;
}
int narrow_calls(int n) {
  long long big = (long long)n * 100003;
  unsigned r = mix(n, (unsigned)n, to_short(n), to_byte((unsigned)n), (signed char)(n * 7), (unsigned short)(n * 999));
  r ^= mix((int)big, (unsigned)(big >> 3), (short)big, (unsigned char)big, (signed char)big, (unsigned short)big);
  return (int)(r ^ (r >> 15)) + to_short(n << 4) - to_byte(r);
}

// Addresses: a pointer walked by a loop whose first carry is a count, and an address offset by a
// size_t, and by an element's size times one.
static void copy_back(unsigned char *d, const unsigned char *s, size_t n) {
  while (n--) *d++ = *s++;
}
static long long element(const long long *p, size_t i) { return p[i] + *(p + i - 1); }
int walk(int n) {
  unsigned char a[16], b[16];
  long long w[4];
  size_t k = (size_t)(n & 15) + 1;
  for (int i = 0; i < 16; i++) a[i] = (unsigned char)(i * 37 + n);
  for (int i = 0; i < 4; i++) w[i] = (long long)n * (i * 1000003 - 77);
  copy_back(b, a, k);
  long long e = element(w, (size_t)(n & 3) | 1);
  return b[k - 1] + (b[0] << 8) + (int)(e >> 7) + (int)e;
}

// Products by a literal: one past 2^53 by its bits stays a double (each a power of two, so exact,
// and wider than 64 bits); 0 times a negative number is -0, which no integer is.
double wide_product(int n) {
  unsigned x = (unsigned)n * 2654435761u;
  return (double)x * 4294967296.0 * 4096.0;
}
double zero_product(int n) {
  double d = (double)(n | 1);
  return 1.0 / (0.0 * d) + 1.0 / (d * 0.0);
}
static int units(const unsigned short *p, size_t i) { return p[i] + p[i * 2]; }
int scaled(int n) {
  unsigned short t[8];
  for (int i = 0; i < 8; i++) t[i] = (unsigned short)(n * (i + 1));
  return units(t, (size_t)(n & 3));
}

// An address less an address: C's pointer difference, as a size_t (a huge one where the first is
// below the second), and of addresses either side of zero.
static size_t span(const unsigned char *p, const unsigned char *q) { return (size_t)(p - q); }
unsigned long long spans(int n) {
  unsigned char a[32];
  const unsigned char *p = a + (n & 15), *q = a + ((n >> 4) & 15);
  return span(p, q) * 3u + span(q, p) + (unsigned long long)(q - p);
}
unsigned long long straddle(unsigned long long x) {
  const unsigned char *top = (const unsigned char *)(uintptr_t)-1;
  const unsigned char *p = (const unsigned char *)(uintptr_t)(x & 0xffffffffffffull);
  return span(top, p) ^ (span(p, top) << 1);
}

// Tables of integer constants read by an integer: unsigned ones past 2^31, signed ones below 0.
static const uint32_t classes[8] = {16, 32, 48, 4000000000u, 80, 96, 112, 128};
static const short deltas[4] = {-3, 7, -32768, 32767};
unsigned long long tables(int n) {
  unsigned c = (unsigned)n & 7u;
  return classes[c] * 3ull + (unsigned long long)(long long)deltas[(n >> 3) & 3] + classes[7 - c];
}

// 64-bit integers passed to and returned from the unit's own functions, a signed one to an unsigned
// parameter and back, converted as C converts them at the call and the return.
static uint64_t fold64(uint64_t a, int64_t b) { return (a >> 3) ^ (uint64_t)(b >> 5) ^ (uint64_t)(b < 0); }
static int64_t back64(uint64_t a) { return (int64_t)(a * 3u) >> 2; }
uint64_t calls64(int64_t n) {
  return fold64((uint64_t)n, n) + (uint64_t)back64((uint64_t)n + 7u) + fold64(n, (int64_t)((uint64_t)n << 1));
}

// 64-bit counters and sums: a size_t walked up to a bound, an int64_t down past zero, each held as
// its 64 bits.
uint64_t count64(uint64_t n) {
  uint64_t s = 0;
  for (uint64_t i = 0; i < (n & 255u); i++) s += i * 0x9E3779B97F4A7C15ull;
  int64_t d = 0;
  for (int64_t j = 5; j > -5; j--) d = d * 3 - j;
  return s ^ (uint64_t)d;
}
// A loop counted by a size_t to a bound it is passed, as a unit's own memcmp is.
static int differs(const unsigned char *a, const unsigned char *b, size_t n) {
  for (size_t i = 0; i < n; i++)
    if (a[i] != b[i]) return (int)i;
  return -1;
}
int first_difference(int n) {
  unsigned char x[16], y[16];
  for (int i = 0; i < 16; i++) x[i] = (unsigned char)i, y[i] = (unsigned char)(i < (n & 7) ? i : 99);
  return differs(x, y, (size_t)((unsigned)n & 15u));
}
// Quotients and remainders of C's 32-bit integers, unsigned and signed, a negative dividend
// included, as integer division.
unsigned halves(unsigned a, unsigned b) { return (a - b) / 2u + a % (b | 1u); }
unsigned quotients(int a, int b) {
  int d = (b & 15) + 1;
  return (unsigned)(a / d) + (unsigned)(a % -(d + 1)) + (unsigned)(a / 7) * 3u;
}
// A decoder whose ASCII bytes take none of its nested conditionals' other arms (a UTF-8 lead
// byte's length and mask), each conditional a branch the optimizer threads, as clang's.
unsigned utf8_units(unsigned n) {
  unsigned char p[8];
  for (int i = 0; i < 8; i++) p[i] = (unsigned char)(n >> (i * 4)) | (i & 1 ? 0 : 0x80);
  unsigned sum = 0;
  for (unsigned i = 0; i < 8;) {
    unsigned c = p[i];
    int extra = c < 0x80 ? 0 : c < 0xE0 ? 1 : c < 0xF0 ? 2 : 3;
    c &= extra == 0 ? 0x7F : extra == 1 ? 0x1F : extra == 2 ? 0x0F : 0x07;
    for (int k = 1; k <= extra && i + k < 8; k++) c = (c << 6) | (p[i + k] & 0x3F);
    i += extra + 1;
    sum = sum * 31u + c;
  }
  return sum;
}
// A free list threaded through a block, each cell's first word the next cell: the block's pointer
// and the list's head are read from memory as pointers, so the head stays in a register while the
// loop writes through the block's (a pointer made of an integer could be the head's own address).
unsigned threaded(int n) {
  uint64_t cells[32];
  char *where[2] = {(char *)cells, 0};
  unsigned size = 16u, count = (unsigned)(n & 15) + 1u;
  char *base = where[0];
  for (unsigned b = count; b-- > 0;) {
    *(char **)(base + (size_t)b * size) = where[1];
    where[1] = base + (size_t)b * size;
  }
  unsigned k = 0;
  for (char *p = where[1]; p != 0; p = *(char **)p) k++;
  return k * 1000u + (unsigned)(where[1] - (char *)cells);
}
// A scan counted by an unsigned int below a 32-bit length, left by a return: the counter's sum
// needs no wrapping to 32 bits, and the loop's trip count is the length.
unsigned first_of(int n) {
  struct { uint32_t len; uint32_t keys[7]; } o = {(uint32_t)(n & 7), {5, 9, 2, 7, 1, 4, 3}};
  for (uint32_t i = 0; i < o.len; i++)
    if (o.keys[i] == (uint32_t)(n >> 3 & 7)) return i;
  return 99u;
}
// Whitespace skipped by a chain of `!=` joined by `&&`: each right operand a select of the
// comparison, as clang makes it, so the chain is one switch.
static const unsigned char spaces_of[8] = {' ', '\t', '\n', '\r', 'a', ' ', '\t', 'b'};
unsigned skip_spaces(int n) {
  unsigned char s[8];
  for (int i = 0; i < 8; i++) s[i] = spaces_of[(n >> (i * 3)) & 7];
  unsigned i = 0;
  while (i < 8) {
    unsigned c = s[i];
    if (c != ' ' && c != '\t' && c != '\n' && c != '\r') break;
    i++;
  }
  return i;
}
// An address and a 64-bit count made numbers: each a uint64_t that fits 64 bits, converted by the
// hardware's unsigned conversion rather than a 128-bit integer's arithmetic.
unsigned addr_number(int n) {
  uint64_t cells[4] = {0};
  double a = (double)(uintptr_t)&cells[n & 3];
  double c = (double)((uint64_t)(unsigned)n * 0x9E3779B97F4A7C15ull);
  return (unsigned)(a - (double)(uintptr_t)cells) + (unsigned)(c / 1e12);
}
// A local array of pointers, written in a loop and read by a 64-bit counter: an array of words,
// each element read an address, indexed by one unsigned compare with its length.
unsigned pointer_table(int n) {
  static const char words[] = "abcdefghij";
  const char *pieces[6];
  for (int i = 0; i < 6; i++) pieces[i] = words + ((i * n) & 7);
  unsigned s = 0;
  for (uint64_t i = 0; i < (uint64_t)(n & 3) + 3u; i++) s = s * 31u + (unsigned char)pieces[i][1];
  return s;
}
// A local array of uint64_t: one of words, each element its i64.
uint64_t word_table(int n) {
  uint64_t parts[5];
  for (int i = 0; i < 5; i++) parts[i] = (uint64_t)(unsigned)n * (uint64_t)(i + 1) * 0x9E3779B97F4A7C15ull;
  uint64_t s = 0;
  for (uint64_t i = 0; i < (uint64_t)(n & 3) + 2u; i++) s ^= parts[i] >> (i * 3);
  return s;
}
// A uint64_t made of masks, carried by a loop and shifted right by a constant, as fmod's
// mantissas: held as its i64, its comparison and its difference 64-bit ones.
uint64_t mantissa_steps(uint64_t x, uint64_t y) {
  uint64_t mx = (x & 0xfffffffffffffull) | 0x10000000000000ull;
  uint64_t my = (y & 0xfffffffffffffull) | 0x10000000000000ull;
  for (int e = (int)(x >> 52 & 7); e > 0; e--) {
    if (mx >= my) {
      mx -= my;
      if (mx == 0) return 0;
    }
    mx <<= 1;
  }
  return mx >> 3;
}
// Leading zeros of a 64-bit and a 32-bit integer: each an integer's count, as clang's.
unsigned leading_zeros(uint64_t m) {
  return (unsigned)(__builtin_clzll(m | 1) - 11) ^ (unsigned)__builtin_clz((unsigned)m | 1u);
}
// A free list threaded through a block by a counter counted down from a 32-bit load, the counter
// read after the loop (2^32 - 1, where it wrapped): its difference a select of `b - 1` and the
// wrapped value, the same number as the mask's, so the block's offset steps by the cell's size.
unsigned counted_down(int n) {
  uint64_t cells[32];
  uint32_t count[2] = {(uint32_t)(n & 15) + 1u, 0};
  const uint32_t *in_memory = count;
  char *head = 0, *base = (char *)cells;
  uint32_t b = in_memory[0];
  while (b-- > 0) {
    *(char **)(base + (size_t)b * 16u) = head;
    head = base + (size_t)b * 16u;
  }
  unsigned k = 0;
  for (char *p = head; p != 0; p = *(char **)p) k++;
  return k * 1000u + b;
}
// Signed counters stepped by one under a bound of the same kind (fmod's exponent counted down to
// the divisor's, a loop's `int` index counted up): each step an `add nsw` of the counter, as
// clang's, not a sign extension of the truncated sum.
int stepped_counters(int ex, int ey) {
  unsigned acc = 0;
  ex &= 63;
  ey = (ey & 31) - 8;
  for (; ex > ey; ex--) acc = acc * 3u + (unsigned)ex;
  for (int i = ey; i < ex + 4; i++) acc ^= (unsigned)i << (i & 7);
  return (int)acc + ex;
}
