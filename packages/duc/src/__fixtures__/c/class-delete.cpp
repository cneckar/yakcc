// A class's own operator new and operator delete (#1897): ICU's UMemory gives every class its own,
// over uprv_malloc, and ucol_close deletes a RuleBasedCollator through its base, by its virtual
// destructor. The deleting destructor must free the object by the class's operator delete, as its
// operator new made it: here from a pool of their own, which a plain free would not know. And an
// object of such a class made by a call (ICU's `new MeasureUnitImpl(other.fImpl->copy(status))`):
// in place, C++17's elision, by no constructor (its move constructor is defaulted). And members
// value-initialized (ICU's `std::atomic<NumberParserImpl *> atomicParser = {};`): zeroed, though
// the pool's memory, as malloc's, is not.
#include <stddef.h>
#include <atomic>
static char pool[4096];
static size_t used;
static int frees;
static long freedSizes;
struct Mem {
  static void *operator new(size_t n) {
    void *p = pool + used;
    used += (n + 15) / 16 * 16;
    return p;
  }
  static void operator delete(void *p) {
    frees++;
    (void)p;
  }
};
struct Sized {
  static void *operator new(size_t n) {
    void *p = pool + used;
    used += (n + 15) / 16 * 16;
    return p;
  }
  static void operator delete(void *p, size_t n) {
    frees++;
    freedSizes += (long)n;
    (void)p;
  }
};
struct Base : Mem {
  long v;
  explicit Base(long x) : v(x) {}
  virtual ~Base() { frees += 10; }
  virtual long get() const { return v; }
};
struct Derived : Base {
  long w;
  Derived(long x, long y) : Base(x), w(y) {}
  ~Derived() override { frees += 100; }
  long get() const override { return v + w; }
};
struct Shape : Sized {
  long a;
  explicit Shape(long x) : a(x) {}
  virtual ~Shape() {}
};
struct Square : Shape {
  long b[3];
  explicit Square(long x) : Shape(x), b{x, x, x} {}
};
struct Unit : Mem {
  long k;
  Unit() : k(0) {}
  Unit(Unit &&) = default;
  Unit(const Unit &, int &) = delete;
  Unit copy(int &status) const {
    Unit r;
    r.k = k * 7 + 1;
    status = 0;
    return r;
  }
};
struct Fields : Mem {
  Fields() {}
  long k = 3;
  std::atomic<long *> parser = {};
  struct {
    int a;
    int b;
  } pair = {};
};
extern "C" int yk_class_delete(int a, int b) {
  used = 0;
  frees = 0;
  freedSizes = 0;
  Base *p = new Derived(a, b);
  long t = p->get();
  delete p;
  Base *q = new Base(b);
  t = t * 3 + q->get();
  delete q;
  Shape *s = new Square(a);
  t += s->a;
  delete s;
  Unit u;
  u.k = a;
  int status = 1;
  Unit *c = new Unit(u.copy(status));
  t += c->k + status;
  delete c;
  Fields *f = new Fields();
  t += f->k + (f->parser.load() == nullptr ? 1 : 100) + f->pair.a + f->pair.b;
  f->parser.store(&f->k);
  f->pair.a = a;
  delete f;
  return (int)((t % 1000) * 100000 + frees * 100 + freedSizes);
}
