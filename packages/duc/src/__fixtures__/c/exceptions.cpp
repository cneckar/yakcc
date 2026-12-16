// C++ exceptions (#1364): throw (a statement, or inside an expression), try and catch, by class (a base's handler catching a derived
// class), by scalar and by `...`; `throw;` from a handler; destructors run as an exception leaves
// each block; a handler left by return, break and continue; nested trys. Each entry is compared
// with this file compiled natively.
struct Err {
  int code;
  explicit Err(int c) : code(c) {}
  virtual ~Err() {}
  virtual int kind() const { return 1; }
};
struct Big : Err {
  explicit Big(int c) : Err(c) {}
  int kind() const override { return 2; }
};
struct Plain {
  int a, b;
};
static int trail;
struct Guard {
  int v;
  explicit Guard(int x) : v(x) {}
  ~Guard() { trail = (trail * 3 + v) % 100003; }
};
static int f(int a) {
  Guard g(a & 7);
  if (a < 0) throw Big(a);
  if (a % 5 == 0) throw Err(a);
  if (a % 7 == 0) throw 42;
  if (a % 11 == 0) throw Plain{a, 3};
  return a * 2;
}
extern "C" int yk_catch(int a, int b) {
  trail = 0;
  int r = 0;
  try {
    Guard h(b & 3);
    r = f(a) + f(b);
  } catch (const Big& e) {
    r = 1000 + e.code * e.kind();
  } catch (Err& e) {
    r = 2000 + e.code + e.kind();
  } catch (int x) {
    r = 3000 + x;
  } catch (const Plain& p) {
    r = 4000 + p.a * p.b;
  }
  return r * 31 + trail;
}
static int g(int a, int b) {
  Guard g1(1);
  try {
    Guard g2(2);
    return f(a);
  } catch (Err&) {
    trail += 100;
    throw;
  } catch (...) {
    if (b > 0) return -b;
    throw Big(b);
  }
}
extern "C" int yk_rethrow(int a, int b) {
  trail = 0;
  try {
    return g(a, b) * 7 + trail;
  } catch (const Err& e) {
    return e.code * 13 + e.kind() + trail * 5;
  }
}
extern "C" int yk_loop(int a, int b) {
  trail = 0;
  int sum = 0;
  for (int i = 0; i < 12; i++) {
    Guard each(i);
    try {
      sum += f(a + i * b);
    } catch (const Err& e) {
      if (e.kind() == 2) break;
      sum += 5;
      continue;
    } catch (...) {
      sum -= 3;
    }
    sum += 1;
  }
  return sum + trail;
}
static const char* name(int a) {
  if (a % 3 == 0) throw "three";
  return "other";
}
extern "C" int yk_nested(int a, int b) {
  trail = 0;
  int r = 0;
  try {
    try {
      r = f(a);
    } catch (Err& e) {
      Guard inner(e.code & 5);
      try {
        r = f(b) + e.code;
      } catch (int x) {
        r = x * 2;
      }
    }
    name(r);
  } catch (const char* s) {
    r += s[0] * 100;
  } catch (...) {
    r = -1;
  }
  return r + trail;
}

// A class caught by value: the handler's own copy (its copy constructor), sliced from a derived
// class's object, destroyed when its handler is left, by a rethrow too, before the exception's.
static int copies, drops;
struct V {
  int v;
  explicit V(int x) : v(x) {}
  V(const V& o) : v(o.v + 100) { copies++; }
  virtual ~V() { drops++; }
};
struct W : V {
  int w;
  W(int x, int y) : V(x), w(y) {}
};

extern "C" int yk_byvalue(int a, int b) {
  copies = 0;
  drops = 0;
  int r = 0;
  try {
    try {
      if (a > b) throw W(a, b);
      if (a < -b) throw V(b);
      r = 1;
    } catch (V e) {
      r = e.v;
      if (a % 3 == 0) throw;
      e.v = 7;
    }
  } catch (V& f) {
    r = r * 100 + f.v;
  }
  return r * 100 + copies * 10 + drops;
}

// A pointer to a class caught: a base's handler given the pointer adjusted to its base (a second
// base, at an offset), a null pointer still null; a handler adding `const`, never removing it.
struct P1 {
  int p;
  explicit P1(int x) : p(x) {}
};
struct P2 {
  int q;
  explicit P2(int x) : q(x) {}
};
struct PD : P1, P2 {
  int d;
  explicit PD(int x) : P1(x), P2(x * 2), d(x * 3) {}
};
static int pointed(int a, int b, PD* d, const P2* c) {
  try {
    if (a > b) throw d;
    if (a < -b) throw static_cast<PD*>(nullptr);
    if ((a + b) % 4 == 0) throw static_cast<const PD*>(d);
    if (a % 3 == 0) throw c;
    return 1;
  } catch (P2* q) {
    return q == nullptr ? -5 : q->q * 10 + (q == static_cast<P2*>(d));
  } catch (const P1* p) {
    return p->p * 100 + (p == static_cast<const P1*>(d));
  }
}
extern "C" int yk_pointer(int a, int b) {
  PD d(a);
  P2 c(b);
  try {
    return pointed(a, b, &d, &c);
  } catch (const P2* x) {
    return x->q * 1000 + (x == &c);
  }
}

// A throw inside an expression: an arm of a conditional, as a function's result and as an
// operand, and a rethrow as one, the objects made before it destroyed as it leaves.
static int checked(int a) {
  Guard g(a & 7);
  return a > 0 ? a * 2 : throw Err(a);
}
extern "C" int yk_throwexpr(int a, int b) {
  trail = 0;
  int r = 0;
  try {
    try {
      r = checked(a) + (b % 4 == 0 ? throw b : b);
    } catch (Err& e) {
      r = e.code < -30 ? throw : e.code - 7;
    }
  } catch (const Err& e) {
    r = 500 + e.code;
  } catch (int x) {
    r = 900 + x;
  }
  return r * 31 + trail;
}

// A thrown class whose destructor is not virtual (its own, or only its member's): destroyed, its
// members after it, when its handler is left, by a rethrow's handler too; one caught by value
// destroyed twice, its copy and itself.
struct Note {
  int n;
  explicit Note(int x) : n(x) {}
  ~Note() { trail = (trail * 7 + n) % 100003; }
};
struct Fault {
  int code;
  Note note;
  explicit Fault(int c) : code(c), note(c + 1) {}
  ~Fault() { trail = (trail * 5 + code) % 100003; }
};
struct Holder {
  Note n;
};
extern "C" int yk_dropped(int a, int b) {
  trail = 0;
  int r = 0;
  try {
    try {
      if (a > b) throw Fault(a);
      if (a < -b) throw Holder{Note(b)};
      r = 1;
    } catch (Fault& f) {
      r = f.code + f.note.n;
      if (a % 3 == 0) throw;
    }
  } catch (const Fault& f) {
    r = r * 1000 + f.code;
  } catch (Holder h) {
    r = h.n.n * 3;
  }
  return r * 31 + trail;
}

// A function that throws nothing (noexcept, a destructor) that an exception leaves ends the
// program; one caught inside it does not. (Run on its own: the program ends.)
static int quiet(int a) noexcept {
  try {
    if (a % 2 == 0) throw a;
  } catch (int x) {
    return x * 3;
  }
  if (a < 0) throw Err(a);
  return a + 1;
}
struct Loud {
  int v;
  ~Loud() {
    if (v < 0) throw 7;
  }
};
extern "C" int yk_noexcept(int a) {
  try {
    if (a > 100) {
      Loud l{a - 200};
    }
    return quiet(a);
  } catch (...) {
    return -1;
  }
}
