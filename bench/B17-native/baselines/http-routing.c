// SPDX-License-Identifier: Apache-2.0
// B17 http-routing (#1660), hand-written: programs/http-routing.cjs in C. A node's static children
// are a list searched in order (the vocabulary is 64 words), as the program's Map is by key.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint32_t x = 0xdeadbeef;
static uint32_t next(void) { return x ^= x << 13, x ^= x >> 17, x ^= x << 5, x; }

typedef struct node node;
typedef struct child {
  const char *word;
  size_t len;
  node *n;
  struct child *next;
} child;
struct node {
  child *children, *last;
  node *param;
  int64_t route;
};
static node *make(void) {
  node *n = calloc(1, sizeof *n);
  n->route = -1;
  return n;
}
static node *find(node *n, const char *w, size_t len) {
  for (child *c = n->children; c != NULL; c = c->next)
    if (c->len == len && memcmp(c->word, w, len) == 0) return c->n;
  return NULL;
}

static char vocabulary[64][9];
#define PARAM (-1)
typedef struct {
  int k;
  int seg[6]; /* a word's index, or PARAM */
} route;

typedef struct {
  const char *p;
  size_t len;
} segment;
static uint64_t captured;
static int64_t match(node *n, const segment *s, int count, int i) {
  if (i == count) return n->route;
  node *c = find(n, s[i].p, s[i].len);
  if (c != NULL) {
    int64_t r = match(c, s, count, i + 1);
    if (r >= 0) return r;
  }
  if (n->param != NULL) {
    int64_t r = match(n->param, s, count, i + 1);
    if (r >= 0) {
      captured += s[i].len;
      return r;
    }
  }
  return -1;
}

int main(int argc, char **argv) {
  for (int i = 0; i < 64; i++) {
    int k = 2 + next() % 7;
    for (int j = 0; j < k; j++) vocabulary[i][j] = (char)('a' + next() % 26);
  }
  size_t nRoutes = argc > 1 ? strtoull(argv[1], NULL, 10) : 5000;
  route *routes = calloc(nRoutes ? nRoutes : 1, sizeof *routes);
  node *root = make();
  for (size_t id = 0; id < nRoutes; id++) {
    route *rt = &routes[id];
    rt->k = 1 + next() % 6;
    for (int j = 0; j < rt->k; j++) rt->seg[j] = next() % 4 == 0 ? PARAM : (int)(next() % 64);
    node *n = root;
    for (int j = 0; j < rt->k; j++) {
      if (rt->seg[j] == PARAM) {
        if (n->param == NULL) n->param = make();
        n = n->param;
      } else {
        const char *w = vocabulary[rt->seg[j]];
        node *c = find(n, w, strlen(w));
        if (c == NULL) {
          child *e = calloc(1, sizeof *e);
          e->word = w, e->len = strlen(w), e->n = c = make();
          if (n->last != NULL) n->last->next = e;
          else n->children = e;
          n->last = e;
        }
        n = c;
      }
    }
    if (n->route < 0) n->route = (int64_t)id;
  }
  uint64_t lookups = argc > 2 ? strtoull(argv[2], NULL, 10) : 1000000, matched = 0, ids = 0;
  char path[128];
  segment s[8];
  for (uint64_t q = 0; q < lookups; q++) {
    route *rt = &routes[next() % nRoutes];
    size_t len = 0;
    for (int j = 0; j < rt->k; j++) {
      if (rt->seg[j] == PARAM) len += (size_t)snprintf(path + len, sizeof path - len, "/v%u", next() % 100000);
      else len += (size_t)snprintf(path + len, sizeof path - len, "/%s", vocabulary[rt->seg[j]]);
    }
    if (next() % 8 == 0) len += (size_t)snprintf(path + len, sizeof path - len, "/zz");
    int count = 0;
    for (size_t i = 1, start = 1; i <= len; i++)
      if (i == len || path[i] == '/') s[count++] = (segment){path + start, i - start}, start = i + 1;
    int64_t r = match(root, s, count, 0);
    if (r >= 0) matched++, ids += (uint64_t)r;
  }
  printf("%llu %llu %llu\n", (unsigned long long)matched, (unsigned long long)ids, (unsigned long long)captured);
  return 0;
}
