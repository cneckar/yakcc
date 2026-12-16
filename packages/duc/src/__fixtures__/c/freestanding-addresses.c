// SPDX-License-Identifier: Apache-2.0
// Pointers the freestanding lowering carries as integers (emit-llvm-c.test.ts, #2153): walked,
// offset back and forth, compared, subtracted, joined with the null pointer, selected and
// returned; each function's result as clang's.
#include <stddef.h>
#include <stdint.h>

struct node {
  struct node *next;
  int value;
};

static int *last_of(int *p, int n) { return n > 0 ? p + (n - 1) : NULL; }

int walk_sum(int n) {
  int a[16];
  for (int i = 0; i < 16; i++) a[i] = i * 3 - 7;
  int k = n & 15;
  int sum = 0;
  for (int *p = a, *end = a + k; p < end; p++) sum += *p;
  // Back from the end, by a negative offset.
  for (int *q = a + 15; q >= a + 15 - (n & 7); q += -1) sum += *q * 2;
  return sum;
}

int list_sum(int n) {
  struct node nodes[8];
  struct node *head = NULL;
  for (int i = 0; i < (n & 7); i++) {
    nodes[i].value = i * i - n;
    nodes[i].next = head;
    head = &nodes[i];
  }
  int sum = 0;
  for (struct node *p = head; p != NULL; p = p->next) sum += p->value;
  return sum;
}

int span(int n) {
  char buf[64];
  char *lo = buf + (n & 7);
  char *hi = (n & 1) ? buf + 40 : buf + 20 - (n & 3);
  return (int)(hi - lo);
}

int pick_last(int n) {
  int a[10];
  for (int i = 0; i < 10; i++) a[i] = 100 + i;
  int *p = last_of(a, n & 15 > 10 ? 10 : n & 15);
  return p == NULL ? -1 : *p;
}

// A record returned by value: made in the caller's slot, one for each call (#2153).
struct pair {
  int64_t a, b;
};
static struct pair make_pair(int64_t a, int64_t b) { return (struct pair){a, b * 3}; }
static int64_t pair_mix(struct pair x, struct pair y) { return x.a - x.b + 2 * y.a + y.b; }
int pair_sum(int n) {
  struct pair x = make_pair(n, n & 7);
  struct pair y = make_pair(-n, 5);
  return (int)(x.a + x.b + y.a * 7 + y.b + pair_mix(make_pair(n, 1), make_pair(2, n & 3)));
}
