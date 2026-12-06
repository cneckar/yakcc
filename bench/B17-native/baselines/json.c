// SPDX-License-Identifier: Apache-2.0
// B17 json (#1660), hand-written: programs/json.cjs in C. The text is generated the same way and
// parsed by a recursive-descent parser of the JSON it holds (no escapes in its strings); numbers
// are read with strtod, as correctly rounded as JSON.parse's, and summed in the text's order.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint32_t x = 0xdeadbeef;
static uint32_t next(void) { return x ^= x << 13, x ^= x >> 17, x ^= x << 5, x; }

static char *buf;
static size_t len, cap;
static void put(const char *s, size_t n) {
  if (len + n > cap) buf = realloc(buf, cap = (len + n) * 2);
  memcpy(buf + len, s, n), len += n;
}
static void puts_(const char *s) { put(s, strlen(s)); }
static void putu(uint64_t v) {
  char t[24];
  put(t, (size_t)snprintf(t, sizeof t, "%llu", (unsigned long long)v));
}
static void word(void) {
  char w[8];
  int k = 3 + next() % 6;
  for (int i = 0; i < k; i++) w[i] = (char)('a' + next() % 26);
  put("\"", 1), put(w, (size_t)k), put("\"", 1);
}
static void decimal(void) {
  uint32_t v = next() % 2000000;
  char t[32];
  int neg = next() % 2 != 0;
  put(t, (size_t)snprintf(t, sizeof t, "%s%u.%03u", neg ? "-" : "", v / 1000, v % 1000));
}
static void record(uint64_t i) {
  puts_("{\"id\":"), putu(i), puts_(",\"name\":"), word(), puts_(",\"score\":"), decimal();
  puts_(",\"tags\":[");
  for (uint32_t k = next() % 5, first = 1; k > 0; k--, first = 0) {
    if (!first) put(",", 1);
    word();
  }
  puts_("],\"nested\":{\"alpha\":"), putu(next() % 1000), puts_(",\"beta\":[");
  for (uint32_t k = 1 + next() % 6, first = 1; k > 0; k--, first = 0) {
    if (!first) put(",", 1);
    putu(next() % 100000);
  }
  static const char *flags[] = {"true", "false", "null"};
  puts_("],\"gamma\":{\"delta\":"), decimal(), puts_(",\"ok\":"), puts_(flags[next() % 3]), puts_("}}}");
}

static const char *p;
static uint64_t leaves;
static double sum;
static void value(void);
static void string(void) {
  p++;
  while (*p != '"') p++;
  p++;
}
static void value(void) {
  if (*p == '{') {
    p++;
    if (*p == '}') { p++; return; }
    for (;;) {
      string(), p++, value();
      if (*p++ == '}') return;
    }
  } else if (*p == '[') {
    p++;
    if (*p == ']') { p++; return; }
    for (;;) {
      value();
      if (*p++ == ']') return;
    }
  } else if (*p == '"') {
    string();
  } else if (*p == 't' || *p == 'n') {
    p += 4;
  } else if (*p == 'f') {
    p += 5;
  } else {
    char *end;
    double d = strtod(p, &end);
    p = end, leaves++, sum += d;
  }
}

int main(int argc, char **argv) {
  uint64_t records = argc > 1 ? strtoull(argv[1], NULL, 10) : 200000;
  puts_("{\"records\":[");
  for (uint64_t i = 0; i < records; i++) {
    if (i > 0) put(",", 1);
    record(i);
  }
  puts_("],\"count\":"), putu(records), puts_("}"), put("", 1);
  p = buf;
  value();
  printf("%zu %llu %.3f\n", len - 1, (unsigned long long)leaves, sum);
  return 0;
}
