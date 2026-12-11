// C++ exceptions (#1364): throw, try and catch, by class (a base's handler catching a derived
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
