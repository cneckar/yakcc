/* SPDX-License-Identifier: Apache-2.0 */
/* Statics (#1369): a global array, a static local, a table of function pointers, string literals'
   addresses, and a static pointing into another; each call changes and reads them. */
static int counter(void) {
  static int n = 10;
  return ++n;
}
int table[5] = {3, 1, 4, 1, 5};
static const char *names[] = {"zero", "one", "two"};
static int twice(int x) { return 2 * x; }
static int thrice(int x) { return 3 * x; }
static int (*const ops[2])(int) = {twice, thrice};
struct pair {
  int *p;
  long long q;
  double d;
  unsigned char b;
};
static struct pair pr = {&table[2], -5000000000LL, 2.5, 200};
/* Tables long enough to be copied from constant data (#1681): zeros between items, negative
   items, each kind; one written to. */
static const unsigned short u16s[64] = {1, 38, 75, 0, 149, 186, 223, 260, 0, 334, 371, 408, 445, 0, 519, 556, 593, 630, 0, 704, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 111, 148, 185, 0, 259, 296, 333, 370, 0, 444, 481, 518, 555, 0, 629, 666, 703, 740, 0, 814, 851, 888, 925, 0, 999, 36, 73, 110, 0, 184, 221, 258, 295, 0};
static const signed char i8s[40] = {-20, -19, -18, -17, -16, -15, -14, -13, -12, -11, -10, -9, -8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19};
static const long long i64s[20] = {0LL, -123456789012LL, 246913578024LL, -370370367036LL, 493827156048LL, -617283945060LL, 740740734072LL, -864197523084LL, 987654312096LL, -1111111101108LL, 1234567890120LL, -1358024679132LL, 1481481468144LL, -1604938257156LL, 1728395046168LL, -1851851835180LL, 1975308624192LL, -2098765413204LL, 2222222202216LL, -2345678991228LL};
static const double f64s[20] = {0.5, -1.5, 2.5, -3.5, 4.5, -5.5, 6.5, -7.5, 8.5, -9.5, 10.5, -11.5, 12.5, -13.5, 14.5, -15.5, 16.5, -17.5, 18.5, -19.5};
static const float f32s[20] = {0.0f, 0.25f, 0.5f, 0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f, 2.25f, 2.5f, 2.75f, 3.0f, 3.25f, 3.5f, 3.75f, 4.0f, 4.25f, 4.5f, 4.75f};
static int written[24] = {-30, -27, -24, -21, -18, -15, -12, -9, -6, -3, 0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39};
static long long tables(int i, int k) {
  written[i % 24] += k;
  long long s = 0;
  for (int j = 0; j < 64; j++) s += u16s[j] * (j + 1);
  for (int j = 0; j < 40; j++) s += i8s[j] * (j + 3);
  for (int j = 0; j < 20; j++) s += i64s[j] % 1000003 + (long long)(f64s[j] * 4) + (long long)(f32s[j] * 8);
  for (int j = 0; j < 24; j++) s += written[j] * (j + 1);
  return s;
}
long long statics_sum(int i, int k) {
  table[i % 5] += k;
  long long s = 0;
  for (int j = 0; j < 5; j++) s += table[j];
  return s * 1000 + counter() + ops[k & 1](i) + names[i % 3][1] + *pr.p + pr.q % 1000 +
         (long long)(pr.d * 2) + pr.b + tables(i, k);
}
