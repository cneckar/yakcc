// Temporaries of a class with a destructor (#1564): each destroyed at the end of its full
// expression, as clang marks it (`ExprWithCleanups`, `CXXBindTemporaryExpr`). A class passed by
// value is the caller's temporary, destroyed by the caller after the call; one passed on by value
// is copied into another temporary. Each entry folds the order and values of the destructions
// into its result, compared with this file compiled natively.
#include <initializer_list>
static int dtors;
struct Res {
  long v;
  explicit Res(long x) : v(x) {}
  Res(const Res& o) : v(o.v + 100) {}
  ~Res() { dtors = (dtors * 7 + (int)(v % 13) + 1) % 1000003; }
  long twice() const { return v * 2; }
};
struct Base {
  long k;
  long r;
  Base(long a, Res x) : k(a), r(x.v) {}
};
struct Derived : Base {
  Derived(long a, Res x) : Base(a, x) {}
};
static long use(Res x) { return x.v * 2; }
static long peek(const Res& x) { return x.v + 1; }
static Res make(long a) { return Res(a * 3); }
extern "C" int yk_res(int a, int b) {
  dtors = 0;
  long t;
  {
    Derived d(a, Res(a + 1));
    t = d.k + d.r;
  }
  t += use(Res(b));
  return (int)(t % 1000) * 1000 + dtors % 1000;
}
extern "C" int yk_args(int a, int b) {
  dtors = 0;
  long t = peek(Res(a)) + use(Res(b)) * peek(Res(a + b));
  return (int)(t % 1000) * 1000 + dtors % 1000;
}
extern "C" int yk_returned(int a, int b) {
  dtors = 0;
  long t = make(a).v + make(b).twice();
  if (make(a + b).v > 10) t += 1;
  return (int)(t % 1000) * 1000 + dtors % 1000;
}
// A temporary a local reference extends: destroyed when the reference's block is left, by its end
// or by a break, last made first.
extern "C" int yk_extended(int a, int b) {
  dtors = 0;
  long t = 0;
  {
    const Res& r = Res(a);
    Res&& s = make(b);
    t = r.v + s.twice();
    t = t * 31 + dtors;
  }
  t = t * 31 + dtors;
  for (int i = 0; i < 3; i++) {
    const Res& q = make(a + i);
    if (q.v > b) break;
    t += q.v;
  }
  return (int)(t % 1000) * 1000 + dtors % 1000;
}
// A temporary only one arm of a ?:, && or || makes: destroyed at the end of the full expression
// only if that arm ran, each time the expression runs (a loop's).
extern "C" int yk_arms(int a, int b) {
  dtors = 0;
  long t = 0;
  for (int i = 0; i < 4; i++) {
    t += (a + i) % 2 == 0 ? make(a + i).v : peek(Res(b - i));
    if (b > i && use(Res(a * i)) > 4) t += 3;
    if (a < i || make(b + i).twice() > 10) t += 5;
    t += a > b ? (b > i ? use(make(i)) : 0) : peek(Res(i));
    t = t * 7 % 100003 + dtors;
  }
  return (int)(t % 1000) * 1000 + dtors % 1000;
}
// A temporary a local reference extends through one arm of a ?: (a cast to a reference of a
// temporary extends it): destroyed when the reference's block is left only if that arm ran.
extern "C" int yk_extended_arms(int a, int b) {
  dtors = 0;
  long t = 0;
  const Res kept(b);
  for (int i = 0; i < 4; i++) {
    const Res& r = (a + i) % 2 == 0 ? static_cast<const Res&>(Res(a + i))
                                    : static_cast<const Res&>(make(b - i));
    const Res& q = a > i ? static_cast<const Res&>(Res(i)) : kept;
    t = (t * 7 + r.v + q.v) % 100003 + dtors;
  }
  return (int)(t % 1000) * 1000 + dtors % 1000;
}
// An initializer list's array of a class with a destructor, extended by a declaration (a range
// for's range, a std::initializer_list variable): each element destroyed when the block is left,
// the last first.
extern "C" int yk_lists(int a, int b) {
  dtors = 0;
  long t = 0;
  {
    std::initializer_list<Res> l = {Res(a), Res(b), Res(a - b)};
    for (const Res& r : l) t = t * 3 + r.v;
    t = t * 31 + dtors;
  }
  t = t * 31 + dtors;
  for (const Res& r : {Res(a + 1), Res(b + 2)}) t = (t + r.v) * 7 % 100003 + dtors;
  t = t * 31 + dtors;
  return (int)(t % 1000) * 1000 + dtors % 1000;
}
