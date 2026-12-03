// C++ classes for the C++ front end (#1364): methods with `this`, constructors with member
// initializers, destructors run at scope exit, references, virtual calls, operators, a lambda,
// and new/delete. Each yk_* function is a C entry the test calls, natively and shaved.
#include <stddef.h>

namespace yk {

struct Point {
  int x, y;
  Point(int x0, int y0) : x(x0), y(y0) {}
  int dot(const Point &o) const { return x * o.x + y * o.y; }
  Point operator+(const Point &o) const { return Point(x + o.x, y + o.y); }
  void scale(int k) { x *= k; y *= k; }
};

// A counter whose destructor writes back: destruction at scope exit, in reverse order.
struct Guard {
  int *log;
  int id;
  Guard(int *l, int i) : log(l), id(i) { *log = *log * 10 + id; }
  ~Guard() { *log = *log * 10 + id + 5; }
};

struct Shape {
  virtual ~Shape() {}
  virtual int area() const = 0;
  virtual int sides() const { return 0; }
};
struct Rect : Shape {
  int w, h;
  Rect(int w0, int h0) : w(w0), h(h0) {}
  int area() const override { return w * h; }
  int sides() const override { return 4; }
};
struct Square : Rect {
  explicit Square(int s) : Rect(s, s) {}
  int sides() const override { return 4 + 1000; }
};
struct Tri : Shape {
  int b, h;
  Tri(int b0, int h0) : b(b0), h(h0) {}
  int area() const override { return b * h / 2; }
};

static void bump(int &r, int by) { r += by; }

}  // namespace yk

namespace yk {
// A class template with a nested class, a constant static member, an anonymous union and
// default member initializers (the shapes of libstdc++'s std::string).
template <class T> struct Box {
  static constexpr bool is_signed = T(-1) < T(0);
  struct Hider {
    T *p;
    Hider(T *q) : p(q) {}
  };
  Hider hider;
  int used = 0;
  bool local = true;
  union {
    T buf[4];
    long cap;
  };
  Box(T *q) : hider(q) { buf[0] = T(); }
  T *data() { return local ? buf : hider.p; }
  int sign() const { return is_signed ? -1 : 1; }
};
using Word = int;

// C++17 and later forms: an inheriting and a delegating constructor, a static member function
// called through this, a trailing return type, a constexpr table built by a function.
struct Base {
  int v;
  Base(int a, int b) : v(a * 3 - b) {}
};
struct Derived : Base {
  using Base::Base;
  static int twice(int x) { return 2 * x; }
  int get() { return this->twice(v); }
};
struct Pair {
  int first;
  long second;
  Pair(int a) : Pair(a, -a) {}
  Pair(int a, long b) : first(a), second(b * 2) {}
};
auto add3(int x) -> int { return x + 3; }
struct Table {
  unsigned char v[64];
};
constexpr Table build() {
  Table t{};
  for (int i = 0; i < 64; i++) t.v[i] = (unsigned char)(i * 37 + 11);
  return t;
}
static constexpr Table table = build();
} // namespace yk

// Multiple inheritance: a second polymorphic base, its own vtable pointer in the object, its
// entries thunks back to the whole object (ICU's MutablePatternModifier is a Modifier so).
namespace yk {
struct Two {
  int x, y;
};
struct Left {
  virtual ~Left() {}
  virtual int left() const { return 1; }
  int l = 3;
};
struct Right {
  virtual ~Right() {}
  virtual int right(int v) const = 0;
  virtual Two pair(int v) const { return {v, -v}; }
  int r = 5;
};
int destroyed = 0;
struct Both : Left, Right {
  int own;
  explicit Both(int o) : own(o) {}
  ~Both() override { destroyed += own; }
  int left() const override { return own + l; }
  int right(int v) const override { return v * own + r; }
  Two pair(int v) const override { return {v + own, r}; }
};
struct More : Both {
  explicit More(int o) : Both(o + 1) {}
  int right(int v) const override { return Both::right(v) - 1; }
};
} // namespace yk

// A union member of a class whose assignment is not trivial (ICU's Precision): the class's
// implicit assignment assigns the union, whose own trivial assignment is its bytes.
namespace yk {
struct Counted {
  Counted &operator=(const Counted &) { return *this; }
};
struct Settings : Counted {
  int kind = 0;
  union Value {
    struct {
      short lo, hi;
    } pair;
    double real;
    long whole;
  } value{};
  // (And an unnamed one: its assignment's class has no name, only its type's location.)
  union {
    int count;
    float ratio;
  } extra{};
  int tail = 0;
};
} // namespace yk

// A class of an anonymous namespace, in a class template's argument as a function type's
// parameter (libstdc++'s std::sort keeps its comparison in `_Iter_comp_iter<bool (*)(const KS &,
// const KS &)>`).
namespace {
struct Rank {
  int len;
};
bool rankLess(const Rank &a, const Rank &b) { return a.len < b.len; }
}  // namespace
namespace yk {
template <class Cmp>
struct Comparer {
  Cmp cmp;
  bool operator()(const Rank &a, const Rank &b) const { return cmp(a, b); }
};
}  // namespace yk

// An enumeration and a class of one name in two namespaces (simdjson's `error_code` and
// libstdc++'s `std::error_code`): a member function names its namespace's enumeration, unqualified.
namespace other {
struct status {
  long a, b;
};
}  // namespace other
namespace yk {
enum status { OK = 0, LOW = 3, HIGH = 7 };
struct Checked {
  int v;
  status check() const { return v < 0 ? LOW : v > 100 ? HIGH : OK; }
  status worst(const Checked &o) const { return check() > o.check() ? check() : o.check(); }
};
}  // namespace yk

extern "C" {

int yk_point(int a, int b) {
  yk::Point p(a, b), q(b, -a);
  yk::Point s = p + q;
  s.scale(3);
  return s.dot(p) + q.x;
}

int yk_guards(int n) {
  int log = 0;
  {
    yk::Guard a(&log, 1);
    if (n > 0) {
      yk::Guard b(&log, 2);
      if (n > 5) return log;
    }
    yk::Guard c(&log, 3);
  }
  return log;
}

int yk_shapes(int a, int b) {
  yk::Shape *shapes[3] = {new yk::Rect(a, b), new yk::Square(a), new yk::Tri(a, b)};
  int total = 0;
  for (int i = 0; i < 3; i++) total += shapes[i]->area() * 7 + shapes[i]->sides();
  for (int i = 0; i < 3; i++) delete shapes[i];
  return total;
}

int yk_refs(int a, int b) {
  int x = a;
  int &r = x;
  yk::bump(r, b);
  auto add = [&x, b](int k) { x += k * b; return x; };
  add(2);
  return add(a) + r;
}

int yk_box(int a, int b) {
  int out = b;
  yk::Box<int> bi(&out);
  yk::Box<unsigned> bu(nullptr);
  bi.buf[1] = a;
  yk::Word w = bi.data()[1] + bi.data()[0] + bi.used;
  bi.local = a > b;
  w += *bi.data();
  bi.cap = 0;
  return w * bi.sign() + bu.sign() * 1000 + bu.used + int(bu.buf[0]);
}

int yk_modern(int a, int b) {
  int arr[5] = {a, b, a - b, 7, -1};
  int sum = 0;
  for (int x : arr) {
    if (x < 0) continue;
    sum += x;
  }
  if (int r = a % 7; r > 2) sum += r;
  yk::Pair p(b);
  auto [f, s] = p;
  sum += f + int(s);
  int out = 0;
  if (__builtin_mul_overflow(a, b * 100000, &out)) sum += 1;
  else sum += out & 0xff;
  unsigned char small = 0;
  sum += __builtin_add_overflow(a & 0xff, 200, &small) ? 1000 : small;
  yk::Derived d(a, b);
  return sum + d.get() + yk::add3(a) + yk::table.v[(a & 63)];
}


int yk_multi(int a, int b) {
  yk::destroyed = 0;
  yk::Right *r = new yk::Both(a);
  yk::Right *m = new yk::More(b);
  yk::Left *l = new yk::More(a - b);
  yk::Two p = r->pair(b), q = m->pair(a);
  int out = r->right(b) * 7 + m->right(a) + l->left() + p.x * 3 + p.y + q.x - q.y;
  delete r;
  delete m;
  delete l;
  return out + yk::destroyed * 11;
}


int yk_unions(int a, int b) {
  yk::Settings s, t;
  s.kind = a;
  s.value.pair.lo = static_cast<short>(b);
  s.value.pair.hi = static_cast<short>(a - b);
  s.tail = b;
  s.extra.count = a * b;
  t = s;
  yk::Settings u;
  u.value.real = a * 0.5;
  t.tail += static_cast<int>(u.value.real);
  u = t;
  return u.kind * 3 + u.value.pair.lo * 5 + u.value.pair.hi * 7 + u.tail + u.extra.count;
}

// A class local to its function (libstdc++ 14's basic_string::_M_construct guards with one).
int yk_local(int a, int b) {
  int total = 0;
  {
    struct Guard {
      explicit Guard(int *t, int by) : at(t), step(by) {}
      ~Guard() {
        if (at != nullptr) *at += step;
      }
      int *at;
      int step;
    } guard(&total, b);
    total = a * 3;
    if (a > b) guard.at = nullptr;
  }
  return total;
}

int yk_anon(int a, int b) {
  Rank list[4];
  for (int i = 0; i < 4; i++) list[i].len = (a * (i + 3) + b) % 7;
  yk::Comparer<bool (*)(const Rank &, const Rank &)> less{rankLess};
  for (int i = 1; i < 4; i++)
    for (int j = i; j > 0 && less(list[j], list[j - 1]); j--) {
      Rank t = list[j];
      list[j] = list[j - 1];
      list[j - 1] = t;
    }
  return list[0].len * 1000 + list[1].len * 100 + list[2].len * 10 + list[3].len;
}

int yk_status(int a, int b) {
  other::status unused{a, b};
  yk::Checked x{a}, y{b};
  return static_cast<int>(x.worst(y)) * 10 + static_cast<int>(unused.a > unused.b);
}

// A move-only class whose pointer is into its own inline buffer (ICU's CharString), assigned
// from a function's result: its move assignment, which points it at its own buffer again.
struct Inline {
  char *ptr;
  char buf[16];
  int len;
  Inline() : ptr(buf), len(0) { buf[0] = 0; }
  Inline(const Inline &) = delete;
  Inline &operator=(const Inline &) = delete;
  Inline(Inline &&o) noexcept : ptr(buf), len(o.len) {
    for (int i = 0; i <= len; i++) buf[i] = o.buf[i];
  }
  Inline &operator=(Inline &&o) noexcept {
    ptr = buf;
    len = o.len;
    for (int i = 0; i <= len; i++) buf[i] = o.buf[i];
    return *this;
  }
  void append(char c) {
    if (len < 15) {
      ptr[len++] = c;
      ptr[len] = 0;
    }
  }
};

static Inline inlineOf(int n) {
  Inline r;
  for (int i = 0; i < n; i++) r.append(static_cast<char>('a' + i));
  return r;
}

// (Assigned in a function that returns it: the temporary it came from is gone by its caller's read.)
static Inline regrown(int a, int b) {
  Inline x = inlineOf(a);
  if (x.len < 3) x = inlineOf(b);
  return x;
}

int yk_inline(int a, int b) {
  Inline x = regrown((a & 0x7fffffff) % 6, (b & 0x7fffffff) % 9);
  int h = x.len;
  for (const char *p = x.ptr; *p != 0; p++) h = h * 31 + *p;
  return h;
}

// Wide string literals (ICU's `u"ԵՒ"`): UTF-16 units, code points, wchar_t's (32 bits on Linux).
int yk_wide(int a, int b) {
  const char16_t *s = u"ԵՒ\u00e9x😀\x41";
  static const char16_t table[] = u"Եվ\U0001F600";
  const char32_t *t = U"😀a\u0587";
  const wchar_t *w = L"ßé";
  const char *n = u8"ԵՒ";
  const int i = (a & 0x7fffffff) % 8;
  const int j = (b & 0x7fffffff) % 4;
  return static_cast<int>(s[i]) * 7 + static_cast<int>(table[j % 5]) * 3 + static_cast<int>(t[j]) +
         static_cast<int>(w[j % 3]) * 5 + static_cast<unsigned char>(n[i % 5]);
}


// C++'s NULL (GCC's `__null`), in a static table's initializer and in code (ICU's converters'
// `UConverterSharedData`, whose impl and table fields are NULL).
struct NullRow {
  const char *name;
  int (*step)(int);
  const int *table;
  int k;
};
static int nullStep(int x) { return x * 3 + 1; }
static const int nullTable[] = {5, 7, 11};
static const NullRow nullRows[] = {
    {"a", NULL, NULL, 2},
    {NULL, nullStep, nullTable, 3},
    {"c", nullStep, NULL, 4},
};

int yk_nulls(int a, int b) {
  const NullRow &r = nullRows[(a & 0x7fffffff) % 3];
  const int *p = NULL;
  if (b > 0) p = r.table;
  int h = r.k;
  if (r.name != NULL) h += r.name[0];
  if (r.step != NULL) h = r.step(h + b);
  if (p != NULL) h += p[(b & 0x7fffffff) % 3];
  return h;
}


// A record returned through a function pointer (Node's transcode: `tfn(env, ..)` of
// `MaybeLocal<Object> (*)(..)`): its slot passed as a direct call's is.
struct FnRec {
  int lo;
  long hi;
  int tag;
};
static FnRec fnRecA(int a, long b) { return FnRec{a, b * 3, 1}; }
static FnRec fnRecB(int a, long b) { return FnRec{a - 7, b + a, 2}; }
typedef FnRec (*FnRecFn)(int, long);

int yk_fnrec(int a, int b) {
  FnRecFn f = (a & 1) != 0 ? &fnRecA : &fnRecB;
  FnRec r;
  r = f(a, b);
  FnRec q = (*f)(b, a);
  return r.lo + static_cast<int>(r.hi) * 5 + r.tag * 11 + q.lo * 13 + static_cast<int>(q.hi) + q.tag;
}


// Instances of a class template through their base (ICU's and libstdc++'s templates of virtual
// classes): each instance's own vtable and overriders, `Held<int>`'s get not `Held<char>`'s.
extern "C++" {
struct HeldBase {
  virtual ~HeldBase() {}
  virtual int get(int x) const = 0;
  virtual int twice(int x) const { return get(x) * 2; }
};
template <typename T>
struct Held : HeldBase {
  T v;
  explicit Held(T v) : v(v) {}
  int get(int x) const override { return static_cast<int>(v * 2) + x + static_cast<int>(sizeof(T)); }
};
template <typename T>
struct Twice : Held<T> {
  explicit Twice(T v) : Held<T>(v) {}
  int twice(int x) const override { return this->get(x) * 3 + static_cast<int>(sizeof(T)); }
};
static int heldOf(const HeldBase &b, int x) { return b.get(x) * 5 + b.twice(x); }
}

int yk_held(int a, int b) {
  Held<int> hi(a % 1000);
  Held<double> hd(b * 0.5);
  Held<char> hc(static_cast<char>(a & 63));
  Twice<short> ts(static_cast<short>(b % 100));
  Twice<long> tl(a % 77);
  return heldOf(hi, 1) * 7 + heldOf(hd, 2) * 3 + heldOf(hc, 3) + heldOf(ts, 4) * 11 +
         heldOf(tl, 5);
}

}
