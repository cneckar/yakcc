// SPDX-License-Identifier: Apache-2.0
// Evidence for raised C, C++ and Rust (#1652, item 4): vectors computed by the natively compiled
// original, and the atoms checked against them. zlib's functions of a scalar signature, a C file of
// every scalar kind (8- to 64-bit integers, bool, float, double; NaN, infinities, signed zero),
// a C++ file, and a Cargo crate each give vectors their atoms reproduce; an atom changed is caught;
// a function the vectors cannot call (a pointer, a static function) is skipped with its reason.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { notInlined } from "./c-evidence.js";
import {
  C_LIBRARY,
  attachVectors,
  checkVectors,
  differentialVectors,
  linkRaised,
  raise,
  raisePath,
} from "./index.js";

const has = (cmd: string): boolean => {
  try {
    execFileSync(cmd, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const hasClang = has("clang") && has("clang++");
const hasCargo = has("cargo");

const ZLIB = fileURLToPath(new URL("../vendor/zlib/", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "yakcc-c-evidence-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("differential vectors against the native original", () => {
  it("zlib: its functions' vectors, reproduced by the atoms; the rest skipped by reason", () => {
    const files = ["adler32.c", "crc32.c", "zutil.c"].map((f) => join(ZLIB, f));
    const args = [`-I${ZLIB}`];
    const r = raise({ kind: "c", files, args });
    const { vectors, skipped } = differentialVectors({ kind: "c", files, args }, r);
    const names = vectors.map((v) => v.name).sort();
    for (const n of ["adler32_combine", "crc32_combine", "crc32_combine_gen", "zlibCompileFlags"])
      expect(names).toContain(n);
    // (crc32 and adler32 take a buffer: theirs, of BUFFER seeded bytes, with a length up to 256.)
    for (const n of ["crc32", "adler32", "crc32_z"]) expect(names).toContain(n);
    // (A file's static function too, called through a global name given to it in its object.)
    const statics = names.filter((n) => /^(multmodp|x2nmodp)/.test(n));
    expect(statics).toHaveLength(2);
    expect(skipped.filter((s) => /internal linkage/.test(s.reason))).toEqual([]);
    // Where each is defined, from the objects' debug information; the vectors on the result.
    const crc = r.functions.find((f) => f.name === "crc32");
    expect(crc?.source?.file.endsWith("crc32.c")).toBe(true);
    expect(crc?.source?.line).toBeGreaterThan(0);
    expect(
      readFileSync(crc?.source?.file as string, "utf8").split("\n")[
        (crc?.source?.line as number) - 1
      ],
    ).toMatch(/crc32/);
    const withVectors = attachVectors(r, vectors);
    const crcVectors = withVectors.functions.find((f) => f.name === "crc32")?.vectors;
    expect(crcVectors?.length).toBe(vectors.find((v) => v.name === "crc32")?.vectors.length);
    expect(crcVectors?.[0]?.inputs).toHaveLength(3);
    const linked = linkRaised(r);
    const by = new Map(vectors.map((v) => [v.name, v]));
    for (const n of ["adler32_combine", "crc32_combine", "crc32", "adler32", "crc32_z"])
      expect(by.get(n)?.vectors.length, n).toBeGreaterThan(8);
    // (zcalloc and zcfree call malloc and free, the C library's: with zlib alone, nothing defines
    // them, and a vector of theirs is outside the model.)
    const alone = new Set(["zcalloc", "zcfree"]);
    expect(by.get("zcalloc")?.vectors.length).toBeGreaterThan(8);
    for (const fv of vectors) {
      const c = checkVectors(linked, fv);
      expect(c.failures, fv.name).toEqual([]);
      expect(c.passed, fv.name).toBe(alone.has(fv.name) ? 0 : fv.vectors.length);
      if (alone.has(fv.name)) expect(c.outside, fv.name).toBe(fv.vectors.length);
    }
  }, 900_000);

  it("a function that writes a file writes it in the run's own directory, not the caller's", () => {
    // SQLite's open, called through its table of system calls with a generated name, made files
    // where the shave was run (#2130).
    const file = join(work, "touch.c");
    writeFileSync(
      file,
      `#include <fcntl.h>
#include <stdint.h>
#include <unistd.h>
static int (*os_open)(const char *, int, ...) = open;
static int (*os_close)(int) = close;
int32_t yk_touch(int32_t n) {
  int fd = os_open("yk-evidence-touched", O_CREAT | O_WRONLY, 0644);
  if (fd >= 0) os_close(fd);
  return n + (fd >= 0);
}
`,
    );
    const r = raisePath(file);
    const before = existsSync(join(process.cwd(), "yk-evidence-touched"));
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      library: C_LIBRARY,
    });
    expect(skipped).toEqual([]);
    expect(vectors.map((v) => v.name)).toContain("yk_touch");
    expect(existsSync(join(process.cwd(), "yk-evidence-touched"))).toBe(before);
  });

  it("every scalar kind, and a changed atom caught", () => {
    const file = join(work, "kinds.c");
    writeFileSync(
      file,
      `#include <stdint.h>
#include <stdbool.h>
int8_t yk_i8(int8_t a, int8_t b) { return (int8_t)(a * 3 - b); }
uint8_t yk_u8(uint8_t a) { return (uint8_t)(a << 3 | a >> 5); }
int16_t yk_i16(int16_t a, uint16_t b) { return (int16_t)(a ^ (int16_t)b); }
uint32_t yk_u32(uint32_t a, int32_t s) { return a >> (s & 31); }
int64_t yk_i64(int64_t a, int64_t b) { return b == 0 || (a == INT64_MIN && b == -1) ? 0 : a / b; }
uint64_t yk_u64(uint64_t a) { return a * 0x9E3779B97F4A7C15ULL; }
bool yk_bool(bool a, int32_t b) { return a != (b > 0); }
double yk_f64(double a, double b) { return a * b + 0.5; }
float yk_f32(float a, int32_t n) { return a / (float)(n | 1); }
int32_t yk_cmp(double a) { return a < 0 ? -1 : a > 0 ? 1 : a == 0 ? 0 : 2; }
void yk_void(int32_t a) { (void)a; }
static int32_t yk_hidden(int32_t a) { return a + 1; }
int32_t yk_calls(int32_t a) { return yk_hidden(a) * 2; }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r);
    expect(vectors.map((v) => v.name).sort()).toEqual(
      [
        "yk_bool",
        "yk_calls",
        "yk_cmp",
        "yk_f32",
        "yk_f64",
        "yk_i16",
        "yk_i64",
        "yk_i8",
        "yk_u32",
        "yk_u64",
        "yk_u8",
        "yk_void",
        "yk_hidden__kinds",
      ].sort(),
    );
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    for (const fv of vectors) expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    // The edge values are in: NaN, infinities and signed zero for a double.
    const f64 = vectors.find((v) => v.name === "yk_f64");
    expect(f64?.vectors.some((v) => v.args[0] === "0x7ff8000000000000")).toBe(true);
    expect(f64?.vectors.some((v) => v.args[0] === "0x8000000000000000")).toBe(true);
    // An atom changed (a constant off by one) fails its vectors.
    const changed = {
      ...r,
      functions: r.functions.map((f) =>
        f.name === "yk_u64"
          ? {
              ...f,
              typescript: f.typescript.replace(
                /0x9e3779b97f4a7c15n|11400714819323198485n/i,
                "11400714819323198486n",
              ),
            }
          : f,
      ),
    };
    expect(changed.functions.find((f) => f.name === "yk_u64")?.typescript).not.toBe(
      r.functions.find((f) => f.name === "yk_u64")?.typescript,
    );
    const u64 = vectors.find((v) => v.name === "yk_u64");
    expect(u64).toBeDefined();
    expect(checkVectors(linkRaised(changed), u64 as never).failures.length).toBeGreaterThan(0);
  }, 900_000);

  it("a C++ method: its object a buffer, as the Itanium ABI passes it", () => {
    const file = join(work, "methods.cc");
    writeFileSync(
      file,
      `struct Acc {
  int sum;
  int n;
  void add(int v) { sum += v; n++; }
  int mean() const { return n == 0 ? 0 : sum / n; }
};
int yk_use(int a) { Acc x{0, 0}; x.add(a); x.add(3); return x.mean(); }
/* Not trivially copied (it has a vtable): clang's implicit operator= copies the members' bytes. */
struct Flags {
  virtual ~Flags() = default;
  bool a{true};
  bool b{false};
  unsigned char k{0};
};
void yk_copy(Flags *to, const Flags *from) { *to = *from; }
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    // (Flags' implicit operator=: a bool member's byte copied as it is, a random one too.)
    const methods = ["_ZN3Acc3addEi", "_ZNK3Acc4meanEv", "_ZN5FlagsaSERKS_"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: methods,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    for (const name of methods) {
      const fv = vectors.find((v) => v.name === name);
      // (The object first: a buffer, then the method's own parameters.)
      expect(fv?.signature.params[0], name).toBe("ptr");
      expect(fv?.vectors.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
  }, 900_000);

  it("a record by value: in registers, on the stack, or by reference, as the ABI passes it", () => {
    const file = join(work, "records.cc");
    writeFileSync(
      file,
      `#include <cstdint>
#include <string_view>
struct P { int x; int y; };
struct D { double a; float b; };
struct Big { long v[3]; bool on; };
struct Span { const unsigned char *at; unsigned n; };
/* Not passed in registers (a copy constructor of its own): by reference to the caller's copy. */
struct Owned { int v; Owned(const Owned &o) : v(o.v + 1) {} };
extern "C" long yk_p(P p, int k) { return (long)p.x * k - p.y; }
extern "C" double yk_d(D d) { return d.a + d.b; }
extern "C" long yk_big(Big b) { return b.on ? b.v[0] + b.v[2] : b.v[1]; }
extern "C" unsigned yk_sum(Span s) { unsigned t = 0; for (unsigned i = 0; i < s.n; i++) t += s.at[i]; return t; }
extern "C" int yk_owned(Owned o) { return o.v; }
std::size_t yk_count(std::string_view s, char c) {
  std::size_t n = 0;
  for (char x : s) n += x == c;
  return n;
}
extern "C" void yk_fill(Span s, unsigned char *out) { for (unsigned i = 0; i < s.n; i++) out[i] = s.at[i] ^ 0x5a; }
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    const only = r.functions.map((f) => f.name).filter((n) => /yk_/.test(n));
    expect(r.refused).toEqual([]);
    expect(only.length).toBe(7);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    for (const fv of vectors) {
      expect(fv.vectors.length, fv.name).toBeGreaterThan(8);
      expect(
        fv.vectors[0]?.args.some((a) => a.startsWith("record 0x")),
        fv.name,
      ).toBe(true);
      const check = checkVectors(linked, fv);
      expect(check.failures, fv.name).toEqual([]);
      expect(check.passed, fv.name).toBeGreaterThan(8);
    }
    // (An atom that reads the record wrong is caught.)
    const wrong = {
      ...r,
      functions: r.functions.map((f) =>
        f.name === "yk_p" ? { ...f, typescript: f.typescript.replace(/\* /, "+ ") } : f,
      ),
    };
    const fv = vectors.find((v) => v.name === "yk_p");
    expect(checkVectors(linkRaised(wrong, C_LIBRARY), fv as never).failures.length).toBeGreaterThan(
      0,
    );
  }, 900_000);

  it("a record whose passing is not known: no vectors, rather than a guess", () => {
    // (libstdc++'s get_temporary_buffer, as ada's stable_sort calls it: its result spelled inside
    // namespace std, `pair<_Tp *, ptrdiff_t>`, names no declaration found. Passed as in memory, it
    // was called with its slot for its length, and differed from its atom.)
    const file = join(work, "tempbuf.cc");
    writeFileSync(
      file,
      `#include <memory>
#include <string>
#include <utility>
void yk_tb(long n) {
  auto p = std::get_temporary_buffer<std::pair<std::string, std::string>>(n);
  std::return_temporary_buffer(p.first);
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    const only = r.functions.map((f) => f.name).filter((n) => /get_temporary_buffer/.test(n));
    expect(only.length).toBe(1);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only,
      library: C_LIBRARY,
    });
    expect(vectors).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["a result of kind rec (C's, or no layout)"]);
  }, 900_000);

  it("a record returned: in registers, on the stack, or made in the caller's slot", () => {
    const file = join(work, "results.cc");
    writeFileSync(
      file,
      `#include <cstdint>
#include <string_view>
struct P { int x; int y; };
struct D { double a; float b; };
struct Big { long v[3]; bool on; };
struct Owned { int v; Owned(int x) : v(x) {} Owned(const Owned &o) : v(o.v + 1) {} };
struct Acc { int sum; P at(int k) const { return P{sum, k}; } Owned own() const { return Owned(sum * 2); } };
extern "C" P yk_p(int a, int b) { return P{a + b, a - b}; }
extern "C" D yk_d(double a) { return D{a * 2, (float)a}; }
extern "C" Big yk_big(long a, bool on) { return Big{{a, a + 1, a * 3}, on}; }
extern "C" Owned yk_owned(int a) { return Owned(a); }
std::string_view yk_tail(std::string_view s, unsigned n) { return n < s.size() ? s.substr(n) : s; }
extern "C" int yk_use(int s) { Acc a{s}; return a.at(1).y + a.own().v; }
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const only = r.functions.map((f) => f.name).filter((n) => /yk_|3Acc/.test(n));
    expect(only.length).toBe(8);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only,
      library: C_LIBRARY,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    for (const fv of vectors) {
      expect(fv.vectors.length, fv.name).toBeGreaterThan(8);
      expect(fv.vectors[0]?.result.startsWith("{"), fv.name).toBe(fv.signature.ret === "rec");
      const check = checkVectors(linked, fv);
      expect(check.failures, fv.name).toEqual([]);
      expect(check.passed, fv.name).toBeGreaterThan(8);
    }
    // (yk_tail's pointer, into the record's buffer; an atom that makes a record wrong is caught.)
    const tail = vectors.find((v) => /yk_tail/.test(v.name));
    expect(tail?.vectors.some((v) => /^\{\d+,b1\+\d+\}/.test(v.result))).toBe(true);
    const wrong = {
      ...r,
      functions: r.functions.map((f) =>
        f.name === "yk_p" ? { ...f, typescript: f.typescript.replace(/ - /, " + ") } : f,
      ),
    };
    const fv = vectors.find((v) => v.name === "yk_p");
    expect(checkVectors(linkRaised(wrong, C_LIBRARY), fv as never).failures.length).toBeGreaterThan(
      0,
    );
  }, 900_000);

  it("a function the object has under another name, or none: C1 as C2, inline, libstdc++'s", () => {
    const file = join(work, "symbols.cc");
    writeFileSync(
      file,
      `#include <string>
/* A constructor and destructor clang emits only as the base-object ones (C2, D2). */
struct S { int v; S(int x) : v(x * 2) {} ~S() { v = 0; } int get() const { return v; } };
extern "C" int yk_s(int x) { S s(x); return s.get(); }
/* std::string's size(), an extern template's member: libstdc++'s, not the object's. */
std::size_t yk_len(const std::string &s) { return s.size() + 1; }
/* A polymorphic class's destructor: of an empty body over fields whose destructors have empty
   bodies, it leaves the vptr as it is, as clang's code does; otherwise it sets it. */
struct E { ~E() {} int z; };
struct B { virtual ~B() = default; int k{3}; virtual int f() const { return k; } };
struct C { virtual ~C(); E e; virtual int f() const { return 1; } };
C::~C() { e.z = 1; }
struct V { virtual ~V() = default; std::string s; virtual int f() const { return 2; } };
struct D : B { ~D() override {} int f() const override { return 4; } };
/* A destructor whose class has a member or base to destroy (C's E, D's and Q's base, V's
   string): its atom is its body, and its caller destroys the rest, where its symbol does too.
   Not compared. */
struct P { virtual ~P() { g(); } virtual void g() { h = 1; } int h{0}; };
struct Q : P { ~Q() override {} void g() override { h = 2; } };
extern "C" int yk_use(int x) { B b; C c; V v; D d; Q q; return b.f() + c.f() + v.f() + d.f() + x; }
/* An implicit copy constructor copies a bool member's byte as it is, as clang's memcpy does. */
enum class T : unsigned char { A, B };
struct U { virtual ~U() = default; bool a{true}; bool b{false}; T t{T::A}; virtual int f() const { return a; } };
extern "C" int yk_u(int x) { U u; U v(u); return v.f() + x; }
/* A vector's end and capacity, one past its allocation: in the heap, natively a range. */
#include <vector>
#include <new>
extern "C" void yk_vec(void *at, unsigned char *n) {
  auto *v = new (at) std::vector<int>();
  for (int i = 0; i < n[0] % 9; i++) v->push_back(i);
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const want = [
      "_ZN1SC1Ei",
      "_ZN1SD1Ev",
      "_ZN1BD1Ev",
      "_ZN1ED1Ev",
      "_ZN1UC1ERKS_",
      "yk_vec",
      "_ZNKSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEE4sizeEv",
    ];
    for (const n of want) expect(r.functions.map((f) => f.name)).toContain(n);
    const bodyOnly = ["_ZN1CD1Ev", "_ZN1DD1Ev", "_ZN1QD1Ev", "_ZN1VD1Ev"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: [...want, ...bodyOnly],
      library: C_LIBRARY,
    });
    expect(skipped.map((x) => x.name).sort()).toEqual([...bodyOnly].sort());
    for (const x of skipped) expect(x.reason).toMatch(/^a destructor's body alone/);
    const linked = linkRaised(r, C_LIBRARY);
    for (const n of want) {
      const fv = vectors.find((v) => v.name === n);
      expect(fv?.vectors.length, n).toBeGreaterThan(8);
      const check = checkVectors(linked, fv as never);
      expect(check.failures, n).toEqual([]);
      expect(check.passed, n).toBeGreaterThan(8);
    }
  }, 900_000);

  it("a function the source forces inline has a body to call; a name of the same spelling is kept", () => {
    // ada's `ada_really_inline`: `inline __attribute__((always_inline))`, emitted by no flag.
    const file = join(work, "forced.cc");
    writeFileSync(
      file,
      `#define really_inline inline __attribute__((always_inline))
namespace yk {
really_inline int twice(int x) { return 2 * x + 1; }
[[gnu::always_inline]] inline unsigned hex(char c) {
  return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : 99;
}
struct Box { int v; really_inline int get() const { return v * 3; } };
}
extern "C" int yk_use(int x) { yk::Box b{x}; return yk::twice(x) + (int)yk::hex('a') + b.get(); }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const forced = ["_ZN2yk5twiceEi", "_ZN2yk3hexEc", "_ZNK2yk3Box3getEv"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      only: forced,
    });
    expect(skipped.filter((s) => forced.includes(s.name))).toEqual([]);
    const linked = linkRaised(r);
    for (const name of forced) {
      const fv = vectors.find((v) => v.name === name);
      expect(fv?.vectors.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
    // (A C file whose own name is `always_inline`: compiled as written, its function vectored.)
    const named = join(work, "named.c");
    writeFileSync(
      named,
      "static int always_inline = 3;\nint yk_add3(int x) { return x + always_inline; }\n",
    );
    const rn = raisePath(named);
    expect(rn.refused).toEqual([]);
    const vn = differentialVectors({ kind: "c", files: [named], args: [] }, rn).vectors.find(
      (v) => v.name === "yk_add3",
    );
    expect(vn?.vectors.length).toBeGreaterThan(8);
    expect(checkVectors(linkRaised(rn), vn as never).failures).toEqual([]);
  }, 900_000);

  it("a class's static member function is called by its symbol, though raised under its unit's name", () => {
    // libstdc++'s `char_traits<char>::length`: `static`, raised as `name__unit`; external linkage.
    const file = join(work, "members.cc");
    writeFileSync(
      file,
      `namespace yk {
struct Traits {
  static unsigned length(const char *s) { unsigned n = 0; while (s[n] != 0) n++; return n; }
  static int twice(int x) { return 2 * x - 1; }
};
}
extern "C" int yk_len(int x) { return (int)yk::Traits::length("abc") + yk::Traits::twice(x); }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const members = r.functions.map((f) => f.name).filter((n) => /^_ZN2yk6Traits/.test(n));
    expect(members).toEqual([
      expect.stringMatching(/^_ZN2yk6Traits\d+\w+__members$/),
      expect.stringMatching(/^_ZN2yk6Traits\d+\w+__members$/),
    ]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      only: members,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    for (const name of members) {
      const fv = vectors.find((v) => v.name === name);
      expect(fv?.vectors.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
  }, 900_000);

  it("a function clang emits no body for is given one by a unit that takes its address", () => {
    // libstdc++'s `std::__is_constant_evaluated`: forced inline, spelled `__always_inline__`.
    const file = join(work, "inlined.cc");
    writeFileSync(
      file,
      `namespace yk {
__attribute__((__always_inline__)) inline int twice(int x) { return 2 * x + 1; }
struct Box { int v; __attribute__((__always_inline__)) int get() const { return v * 3; } };
}
extern "C" int yk_call(int x) { yk::Box b{x}; return yk::twice(x) - b.get(); }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const only = ["_ZN2yk5twiceEi", "_ZNK2yk3Box3getEv", "yk_call"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      only,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    for (const name of only) {
      const fv = vectors.find((v) => v.name === name);
      expect(fv?.vectors.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
  }, 900_000);

  it("two pointers one after the other are also called as a range, the second into the first", () => {
    // (Each its own buffer, a loop from `first` to `last` runs off the first's: no vector.)
    const file = join(work, "ranges.cc");
    writeFileSync(
      file,
      `#include <algorithm>
#include <cstdint>
extern "C" long yk_sum32(const uint32_t *first, const uint32_t *last) {
  long s = 0;
  while (first != last) s += *first++;
  return s;
}
extern "C" const char *yk_first_digit(const char *first, const char *last) {
  return std::find_if(first, last, [](char c) { return c >= '0' && c <= '9'; });
}
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const only = ["yk_sum32", "yk_first_digit"];
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: [] }, r, { only });
    const linked = linkRaised(r);
    for (const name of only) {
      const fv = vectors.find((v) => v.name === name);
      const ranged = (fv?.vectors ?? []).filter((v) => / in 0\+\d+$/.test(v.args[1] ?? ""));
      expect(ranged.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
    // (A range's end is a pointer into its start's buffer, as returned: `b0+<offset>`.)
    const digit = vectors.find((v) => v.name === "yk_first_digit");
    expect(digit?.vectors.some((v) => /^b0\+\d+ /.test(v.result))).toBe(true);
  }, 900_000);

  it("a constructor forced inline is given a body by a call that is not inlined", () => {
    // (A constructor has no address to take: a function that calls it, its definition made
    // `noinline` in the keep unit's IR, keeps its body. C++20's `std::allocator`'s are so.)
    const file = join(work, "ctors.cc");
    writeFileSync(
      file,
      `#include <string>
#include <vector>
namespace yk {
struct Pt {
  int x, y;
  __attribute__((__always_inline__)) Pt(int a, int b) : x(a * 2), y(b - a) {}
  __attribute__((__always_inline__)) Pt(const Pt &o) : x(o.y + 1), y(o.x) {}
};
template <class T> struct Cell { T v; __attribute__((__always_inline__)) explicit Cell(T a) : v(a + 3) {} };
}
extern "C" int yk_pt(int a, int b) { yk::Pt p(a, b); yk::Pt q(p); yk::Cell<long> c(a); return q.x * 7 + q.y + (int)c.v; }
extern "C" unsigned yk_vec(unsigned n) { std::vector<std::string> v(n % 5, "ab"); return (unsigned)v.size(); }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const only = [
      "_ZN2yk2PtC1Eii",
      "_ZN2yk2PtC1ERKS0_",
      "_ZN2yk4CellIlEC1El",
      "_ZNSaINSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEEEC1Ev",
      "_ZNSaINSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEEED1Ev",
    ];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      only,
      library: C_LIBRARY,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    for (const name of only) {
      const fv = vectors.find((v) => v.name === name);
      expect(fv?.vectors.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
  }, 900_000);

  it("IR's forced-inline definitions named are made noinline, the rest left", () => {
    const ir = [
      "define linkonce_odr void @_ZN1AC2Ev(ptr %this) unnamed_addr #1 comdat align 2 {",
      "define linkonce_odr void @_ZN1BC2Ev(ptr %this) unnamed_addr #1 comdat align 2 {",
      "define internal void @f() #0 {",
      "attributes #0 = { noinline optnone }",
      "attributes #1 = { alwaysinline mustprogress nounwind }",
    ].join("\n");
    const out = notInlined(ir, ["_ZN1AC2Ev", "f"]);
    expect(out).toContain("@_ZN1AC2Ev(ptr %this) unnamed_addr #2 comdat");
    expect(out).toContain("@_ZN1BC2Ev(ptr %this) unnamed_addr #1 comdat");
    expect(out).toContain("define internal void @f() #0 {");
    expect(out).toContain("attributes #2 = { noinline mustprogress nounwind }");
  });

  it("a unit of std::string keeps none of the library's extern-template members", () => {
    // `basic_string<char>` is `extern template`: a body of its members kept here would be weak, taken
    // over libstdc++'s at link, and call what the library compiles inline only (`_M_init_local_buf`).
    const file = join(work, "strings.cc");
    writeFileSync(
      file,
      `#include <string>
extern "C" unsigned yk_str(unsigned n) {
  std::string s(n % 40, 'a');
  s += "xyz";
  return (unsigned)s.size() * 3 + (unsigned)s[0];
}
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      only: ["yk_str"],
      library: C_LIBRARY,
    });
    expect(skipped).toEqual([]);
    const fv = vectors.find((v) => v.name === "yk_str");
    expect(fv?.vectors.length).toBeGreaterThan(8);
    expect(checkVectors(linkRaised(r, C_LIBRARY), fv as never).failures).toEqual([]);
  }, 900_000);

  it("a defaulted trivial assignment copies as clang's does: its members' data, or its own", () => {
    // `_Optional_payload<int>& operator=(..) = default` (five bytes of eight, its value and flag),
    // `_Optional_base<int>`'s (member by member: its payload's five), optional<int>'s implicit one
    // (its data size, eight). Each object's flag a bool, 0 or 1, in a buffer of random bytes.
    const file = join(work, "assign.cc");
    writeFileSync(
      file,
      `#include <optional>
#include <utility>
extern "C" int yk_opt(int x) {
  std::optional<int> a, b;
  if (x & 1) a = x;
  b = a;
  std::optional<int> c;
  c = std::move(b);
  return c.value_or(-1);
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const only = r.functions.map((f) => f.name).filter((n) => /aSE/.test(n));
    expect(only.length).toBeGreaterThanOrEqual(6);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only,
      library: C_LIBRARY,
    });
    const linked = linkRaised(r, C_LIBRARY);
    for (const name of only) {
      const fv = vectors.find((v) => v.name === name);
      expect(fv?.vectors.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
  }, 900_000);

  it("a result that depends on where two buffers are is not a vector (std::distance)", () => {
    const file = join(work, "distance.cc");
    writeFileSync(
      file,
      `#include <iterator>
extern "C" long yk_len(const char *s, long n) { return std::distance(s, s + n % 64); }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const only = r.functions.map((f) => f.name);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: [] }, r, { only });
    const linked = linkRaised(r);
    // (Of two pointers into one buffer, as yk_len gives it, or a range: vectors. Of two buffers:
    // none.)
    expect(vectors.find((v) => v.name === "yk_len")?.vectors.length).toBeGreaterThan(8);
    const distance = vectors.find((v) => /^_ZSt8distance/.test(v.name));
    expect(distance?.vectors.length).toBeGreaterThan(8);
    for (const v of distance?.vectors ?? []) expect(v.args[1]).toMatch(/ in 0\+\d+$/);
    for (const fv of vectors) expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
  }, 900_000);

  it("a record with a union of numbers, a reference and a bit-field is given its bytes", () => {
    // std::string's `{ _M_local_buf, _M_allocated_capacity }`; a reference member is a pointer.
    const file = join(work, "unions.cc");
    writeFileSync(
      file,
      `struct Small {
  unsigned len;
  union { char buf[8]; unsigned long cap; } u;
  unsigned flag : 3;
  unsigned kind : 5;
};
struct View { const int &first; int n; };
extern "C" unsigned yk_small(Small s) { return s.len + (unsigned)s.u.buf[1] + s.flag * 7 + s.kind; }
extern "C" int yk_view(View v) { return v.first * 3 + v.n; }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const only = ["yk_small", "yk_view"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      only,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    for (const name of only) {
      const fv = vectors.find((v) => v.name === name);
      expect(fv?.vectors.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
  }, 900_000);

  it("a function taking a lambda's closure by value (std::find_if's predicate)", () => {
    const file = join(work, "closures.cc");
    writeFileSync(
      file,
      `#include <algorithm>
extern "C" int yk_find(const char *s, int n, int k) {
  const char *e = std::find_if(s, s + n, [](char c) { return c == 'x'; });
  const char *f = std::find_if(s, s + n, [k](char c) { return c == k; });
  return (int)(e - s) + (int)(f - s) * 3;
}
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    // (Each closure by value, __pred_iter's, and the caller. find_if itself takes a range of two
    // pointers, which random buffers are not: its results depend on where they are, and are no
    // vectors.)
    const only = [
      ...r.functions.map((f) => f.name).filter((n) => /^_ZN9__gnu_cxx5__ops11__pred_iter/.test(n)),
      "yk_find",
    ];
    expect(only).toHaveLength(3);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      only,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    for (const name of only) {
      const fv = vectors.find((v) => v.name === name);
      expect(fv?.vectors.length, name).toBeGreaterThan(8);
      expect(checkVectors(linked, fv as never).failures, name).toEqual([]);
    }
  }, 900_000);

  it("a method on an object its class's default constructor made, besides on random bytes", () => {
    const file = join(work, "objects.cc");
    writeFileSync(
      file,
      `#include <string>
#include <vector>
/* A string and a vector of random bytes are pointers no call survives: made, they are empty. */
struct Url {
  std::string href;
  std::vector<int> parts;
  bool valid{true};
  std::size_t size() const { return href.size() + parts.size(); }
  void add(int k) { parts.push_back(k); href += 'x'; }
  bool ok() const { return valid && href.empty(); }
};
extern "C" int yk_url(int k) { Url u; u.add(k); return (int)u.size() + u.ok(); }
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const only = ["_ZN3Url3addEi", "_ZNK3Url4sizeEv", "_ZNK3Url2okEv"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only,
      library: C_LIBRARY,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r, C_LIBRARY);
    for (const n of only) {
      const fv = vectors.find((v) => v.name === n);
      expect(fv?.signature.made, n).toBe("_ZN3UrlC1Ev");
      const objects = (fv?.vectors ?? []).filter((v) => v.args[0]?.startsWith("object 0x"));
      expect(objects.length, n).toBeGreaterThan(8);
      const check = checkVectors(linked, fv as never);
      expect(check.failures, n).toEqual([]);
      expect(check.passed, n).toBeGreaterThan(8);
    }
    // (On random bytes, add and ok return on none: the vectors are the made objects'.)
    const add = vectors.find((v) => v.name === "_ZN3Url3addEi");
    expect(add?.vectors.every((v) => v.args[0]?.startsWith("object 0x"))).toBe(true);
  }, 900_000);

  it("a call whose result holds memory nothing wrote (a temporary's padding): not a vector", () => {
    // (std::optional<unsigned short>'s fourth byte is padding: its assignment copies the
    // temporary's, which natively is whatever the stack held. The driver runs twice over stacks
    // filled with two bytes, and the calls whose results differ are not vectors.)
    const file = join(work, "padding.cc");
    writeFileSync(
      file,
      `#include <optional>
struct H { std::optional<unsigned short> port; };
extern "C" void yk_port(H *h, unsigned short v) { h->port = v != 0 ? std::optional<unsigned short>(v) : std::nullopt; }
extern "C" unsigned short yk_get(unsigned short v) { H h; if (v % 3 != 0) h.port = v; return h.port.value_or(7); }
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: ["yk_port", "yk_get"],
      library: C_LIBRARY,
    });
    const port = vectors.find((v) => v.name === "yk_port");
    expect(port?.vectors).toEqual([]);
    expect(port?.unreturned).toBeGreaterThan(8);
    // (One that reads only what it was given is compared as before.)
    const get = vectors.find((v) => v.name === "yk_get");
    expect(get?.vectors.length).toBeGreaterThan(8);
    expect(checkVectors(linkRaised(r, C_LIBRARY), get as never).failures).toEqual([]);
  }, 900_000);

  it("what a call allocates, or a pointer read from random bytes, or undefined C: not compared", () => {
    const file = join(work, "outside.c");
    writeFileSync(
      file,
      `#include <stdlib.h>
/* A heap address stored: natively glibc's, over the atoms the C library's; compared as "heap". */
void yk_keep(void **slot, unsigned char *n) { *slot = malloc(16 + n[0]); }
/* Two pointers read from random bytes, subtracted: past 2^53, a pattern no number holds. */
long yk_span(char **p) { return p[1] - p[0]; }
/* An index past a table of known size: undefined, and the original traps on it. */
static const int table[4] = {10, 20, 30, 40};
int yk_at(unsigned char i) { return table[i]; }
/* __builtin_clz(0): undefined, and the original traps on it. */
int yk_clz(unsigned x) { return __builtin_clz(x); }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      library: C_LIBRARY,
    });
    const linked = linkRaised(r, C_LIBRARY);
    const by = new Map(vectors.map((v) => [v.name, v]));
    const check = (name: string) => checkVectors(linked, by.get(name) as never);
    const keep = check("yk_keep");
    expect(keep.failures).toEqual([]);
    expect(keep.passed).toBeGreaterThan(8);
    const span = check("yk_span");
    expect(span.failures).toEqual([]);
    expect(span.outside).toBeGreaterThan(0);
    for (const name of ["yk_at", "yk_clz"]) {
      expect(by.get(name)?.unreturned, name).toBeGreaterThan(0);
      expect(check(name).failures, name).toEqual([]);
      expect(check(name).passed, name).toBeGreaterThan(0);
    }
  }, 900_000);

  it("a call that writes outside its buffer is not a vector, whatever memory it reached", () => {
    // An index read from the buffer's random bytes, up to 65535: past the buffer's 16384 bytes the
    // write is undefined. Natively it would land in the next buffer, which the atom need not share.
    const file = join(work, "spill.c");
    writeFileSync(
      file,
      `void yk_spill(unsigned char *a, unsigned char *b) {
  unsigned i = a[0] | (unsigned)a[1] << 8;
  a[i] = 7;
  b[0] = 1;
}
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      count: 48,
    });
    const fv = vectors.find((v) => v.name === "yk_spill");
    expect(fv?.unreturned).toBeGreaterThan(0);
    expect(fv?.vectors.length).toBeGreaterThan(0);
    expect(checkVectors(linkRaised(r), fv as never).failures).toEqual([]);
  }, 900_000);

  it("a call that writes past what it allocated is not a vector, though the heap goes on", () => {
    // A length from the buffer's random bytes (to_string's lambda's `__len`, a capture): past the
    // 16 bytes allocated, the write is undefined. Natively glibc's heap goes on past them; the
    // atom traps.
    const file = join(work, "heap.c");
    writeFileSync(
      file,
      `#include <stdlib.h>
#include <string.h>
int yk_heap_spill(const unsigned char *a) {
  unsigned char *p = malloc(16);
  memset(p, 7, a[0] & 1 ? 4096 : 16);
  int r = p[15] + a[0];
  free(p);
  return r;
}
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      count: 48,
      library: C_LIBRARY,
    });
    const fv = vectors.find((v) => v.name === "yk_heap_spill");
    expect(fv?.unreturned).toBeGreaterThan(0);
    expect(fv?.vectors.length).toBeGreaterThan(0);
    expect(checkVectors(linkRaised(r, C_LIBRARY), fv as never).failures).toEqual([]);
  }, 900_000);

  it("a number is not a heap pointer for falling in memory earlier vectors made", () => {
    // 0x200000 stored: no address of the native process (its heap and image are at 0x55..). The
    // atoms' memory, after many vectors' buffers, reaches it; a native call's heap is its startup's
    // and its own, so those buffers are not heap, and the number is compared as it is.
    const file = join(work, "number.c");
    writeFileSync(
      file,
      `#include <stdint.h>
void yk_mark(uint64_t *p) { p[0] = 0x200000; p[1] = (uint64_t)(uintptr_t)p; }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: [] }, r);
    const fv = vectors.find((v) => v.name === "yk_mark");
    expect(fv?.vectors.length).toBeGreaterThan(8);
    const linked = linkRaised(r);
    // (As many earlier vectors' buffers as reach past 0x200000.)
    for (let i = 0; i < 160; i++) linked.memory.put(new Uint8Array(16384));
    expect(linked.memory.mark()).toBeGreaterThan(0x200000);
    const check = checkVectors(linked, fv as never);
    expect(check.failures).toEqual([]);
    expect(check.passed).toBe(fv?.vectors.length);
  }, 900_000);

  it("pointers: buffers read and written, a pointer returned, and a changed write caught", () => {
    const file = join(work, "pointers.c");
    writeFileSync(
      file,
      `#include <stdint.h>
#include <stddef.h>
size_t yk_strlen(const char *s) { size_t n = 0; while (s[n]) n++; return n; }
void yk_rev(uint8_t *p, uint32_t n) { for (uint32_t i = 0; i < n / 2; i++) { uint8_t t = p[i]; p[i] = p[n - 1 - i]; p[n - 1 - i] = t; } }
uint32_t *yk_find(uint32_t *p, uint32_t n, uint32_t v) { for (uint32_t i = 0; i < n; i++) if ((p[i] & 0xff) == (v & 0xff)) return p + i; return NULL; }
int64_t yk_dot(const int16_t *a, const int16_t *b, int32_t n) { int64_t s = 0; for (int32_t i = 0; i < n; i++) s += (int64_t)a[i] * b[i]; return s; }
double yk_mean(const double *p, uint16_t n) { double s = 0; for (uint16_t i = 0; i < n; i++) s += p[i]; return n ? s / n : 0; }
void yk_copy(char *d, const char *s, size_t n) { for (size_t i = 0; i < n; i++) d[i] = s[i]; }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r);
    expect(skipped).toEqual([]);
    expect(vectors.map((v) => v.name).sort()).toEqual(
      ["yk_copy", "yk_dot", "yk_find", "yk_mean", "yk_rev", "yk_strlen"].sort(),
    );
    const linked = linkRaised(r);
    for (const fv of vectors) {
      expect(fv.vectors.length, fv.name).toBeGreaterThan(8);
      expect(fv.unreturned, fv.name).toBe(0);
      expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    }
    // A pointer into the buffer, and none, are both among yk_find's results.
    const find = vectors.find((v) => v.name === "yk_find");
    expect(find?.vectors.some((v) => /^b0\+\d+ /.test(v.result))).toBe(true);
    expect(find?.vectors.some((v) => /^null /.test(v.result))).toBe(true);
    // A write changed (yk_rev swapping a third, not half) is caught by the buffer's hash.
    const changed = {
      ...r,
      functions: r.functions.map((f) =>
        f.name === "yk_rev"
          ? { ...f, typescript: f.typescript.replace("n / (2 >>> 0)", "n / (3 >>> 0)") }
          : f,
      ),
    };
    expect(changed.functions.find((f) => f.name === "yk_rev")?.typescript).not.toBe(
      r.functions.find((f) => f.name === "yk_rev")?.typescript,
    );
    const rev = vectors.find((v) => v.name === "yk_rev");
    expect(checkVectors(linkRaised(changed), rev as never).failures.length).toBeGreaterThan(0);
  }, 900_000);

  it("pointers stored in a buffer, and pointers read from one's bytes", () => {
    const file = join(work, "spans.c");
    writeFileSync(
      file,
      `struct yk_span { const char *start, *mid, *end; };
void yk_span_of(struct yk_span *s, const char *p, int n) { s->start = p; s->mid = p + n / 2; s->end = p + n; }
int yk_count(const struct yk_span *s) { int c = 0; for (const char *q = s->start; q < s->end; q++) c += *q == 'a'; return c; }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r);
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    // The addresses it stores differ natively and over the memory leaves; each is hashed as the
    // buffer and offset it points to. (Natively the buffers are adjacent: the second's start is
    // the first's end, and is hashed as the second's.)
    const span = vectors.find((v) => v.name === "yk_span_of");
    expect(span?.vectors.length).toBeGreaterThan(8);
    const c = checkVectors(linked, span as never);
    expect(c.failures).toEqual([]);
    expect(c.outside).toBe(0);
    const changed = {
      ...r,
      functions: r.functions.map((f) =>
        f.name === "yk_span_of" ? { ...f, typescript: f.typescript.replace("/ 2)", "/ 3)") } : f,
      ),
    };
    expect(changed.functions.find((f) => f.name === "yk_span_of")?.typescript).not.toBe(
      r.functions.find((f) => f.name === "yk_span_of")?.typescript,
    );
    expect(checkVectors(linkRaised(changed), span as never).failures.length).toBeGreaterThan(0);
    // yk_count's span is a buffer's random bytes: pointers no process has. A call that
    // dereferences one is outside the memory model, and neither passes nor fails.
    const count = vectors.find((v) => v.name === "yk_count");
    const k = checkVectors(linked, count as never);
    expect(k.failures).toEqual([]);
    expect(k.outside).toBeGreaterThan(0);
    expect(k.reproduced.length).toBe(k.passed);
  }, 900_000);

  it("a state record past 4 KB, with pointers into the program's image stored in it", () => {
    // (zlib's _tr_init: its deflate_state is 5952 bytes, and it stores `&static_l_desc`.)
    const file = join(work, "state.c");
    writeFileSync(
      file,
      `struct yk_desc { const int *tab; int n; };
static const int yk_tab[4] = {1, 2, 3, 4};
static const struct yk_desc yk_d = { yk_tab, 4 };
static int yk_twice(int x) { return 2 * x; }
struct yk_state { long pad[1000]; const struct yk_desc *desc; int (*f)(int); const char *name; int last; };
void yk_init(struct yk_state *s) { s->desc = &yk_d; s->f = yk_twice; s->name = "yk"; s->last = s->f(s->desc->tab[3]); }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      only: ["yk_init"],
    });
    const init = vectors.find((v) => v.name === "yk_init");
    expect(init?.vectors.length).toBeGreaterThan(8);
    // A static's, a function's and a string constant's addresses differ natively and over the
    // memory leaves; each is hashed as an address in the image. What is stored past 4 KB is
    // compared: a changed one is caught.
    const c = checkVectors(linkRaised(r), init as never);
    expect(c.failures).toEqual([]);
    expect(c.outside).toBe(0);
    const changed = {
      ...r,
      functions: r.functions.map((f) =>
        f.name === "yk_init" ? { ...f, typescript: f.typescript.replace(/\b3\b/, "2") } : f,
      ),
    };
    expect(changed.functions.find((f) => f.name === "yk_init")?.typescript).not.toBe(
      r.functions.find((f) => f.name === "yk_init")?.typescript,
    );
    expect(checkVectors(linkRaised(changed), init as never).failures.length).toBeGreaterThan(0);
  }, 900_000);

  it("a function that prints, ends the process, or calls what nothing defines: its other calls are vectors", () => {
    const file = join(work, "reaches.c");
    writeFileSync(
      file,
      `#include <stdio.h>
#include <stdlib.h>
int yk_host(int);
int yk_say(int a) { if (a & 1) puts("7"); return a + 1; }
int yk_quit(int a) { if ((a & 3) == 0) exit(0); return a * 2; }
int yk_asks(int a) { return a < 0 ? yk_host(a) : a - 1; }
int yk_put(FILE *f, int a) { return fputc(a, f); }
__attribute__((noinline)) unsigned yk_step(unsigned x) { return x * 3u + 1u; }
unsigned yk_long(unsigned a) { unsigned x = a; for (int i = 0; i < 60000000; i++) x = yk_step(x); return x; }
`,
    );
    const r = raisePath(file);
    expect(r.refused).toEqual([]);
    expect([...r.externals].sort()).toEqual(["exit", "fputc", "puts", "yk_host"]);
    const original = { kind: "c", files: [file], args: [] } as const;
    const { vectors, skipped } = differentialVectors(original, r, {
      count: 60,
      only: ["yk_say", "yk_quit", "yk_asks", "yk_put"],
    });
    // A stream is its C library's record: random bytes are none, to either library.
    expect(skipped).toEqual([
      { name: "yk_put", reason: "a stream (FILE *), whose bytes are its C library's own" },
    ]);
    const linked = linkRaised(r);
    const of = (name: string) => {
      const fv = vectors.find((v) => v.name === name);
      return { fv, check: checkVectors(linked, fv as never) };
    };
    // What the original prints is not taken for its result: every call returned one, a number.
    const say = of("yk_say");
    expect(say.fv?.unreturned).toBe(0);
    expect(say.fv?.vectors.every((v) => /^-?\d+$/.test(v.result))).toBe(true);
    expect(say.check.failures).toEqual([]);
    expect(say.check.outside).toBeGreaterThan(5);
    expect(say.check.reproduced.length).toBeGreaterThan(5);
    // A call that ends the process, with status 0 too, is no vector.
    const quit = of("yk_quit");
    expect(quit.fv?.unreturned).toBeGreaterThan(2);
    expect(quit.check.failures).toEqual([]);
    expect(quit.check.outside).toBe(0);
    expect(quit.check.reproduced.length).toBeGreaterThan(20);
    // A function no object here defines traps natively (no vector); the rest are checked.
    const asks = of("yk_asks");
    expect(asks.fv?.unreturned).toBeGreaterThan(5);
    expect(asks.check.failures).toEqual([]);
    expect(asks.check.reproduced.length).toBeGreaterThan(5);
    // A call the original finishes within its second and the model not within its budget (60
    // million calls here) is outside the model: it neither reproduces nor fails, and it ends.
    const long = differentialVectors(original, r, { count: 2, only: ["yk_long"] }).vectors[0];
    expect(long?.vectors.length).toBeGreaterThan(0);
    const spent = checkVectors(linked, long as never);
    expect(spent.failures).toEqual([]);
    expect(spent.reproduced).toEqual([]);
    expect(spent.outside).toBe(long?.vectors.length);
  }, 900_000);

  it("a call reaching a refused function is outside the model; a bool a pointer reaches is 0 or 1", () => {
    const file = join(work, "refusals.c");
    writeFileSync(
      file,
      `int yk_odd(int a) { _BitInt(7) x = a; return (int)x; }
int yk_twice(int a) { return yk_odd(a) * 2; }
struct yk_flags { _Bool on; unsigned char n; };
int yk_count_on(const struct yk_flags *f) { return f->on ? f->n : -1; }
`,
    );
    const r = raisePath(file);
    expect(r.refused.map((x) => x.name)).toEqual(["yk_odd"]);
    // Its links name what it calls of the unit's own, the refused function too.
    expect(r.functions.find((f) => f.name === "yk_twice")?.links).toEqual(["yk_odd"]);
    expect(r.externals).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      count: 60,
    });
    // A function that calls a refused one has vectors, and the model has no such call: each is
    // outside it, none reproduced and none failed.
    expect(skipped).toEqual([]);
    const twice = vectors.find((v) => v.name === "yk_twice");
    expect(twice?.vectors.length).toBeGreaterThan(40);
    const viaRefused = checkVectors(linkRaised(r), twice as never);
    expect(viaRefused.failures).toEqual([]);
    expect(viaRefused.reproduced).toEqual([]);
    expect(viaRefused.outside).toBe(twice?.vectors.length);
    // The struct a pointer reaches has its bool's byte 0 or 1 (254 of 256 random bytes are no
    // bool, and the original traps on them): every call a vector.
    const on = vectors.find((v) => v.name === "yk_count_on");
    expect(on?.vectors.length).toBeGreaterThan(40);
    expect(on?.unreturned).toBe(0);
    expect(checkVectors(linkRaised(r), on as never).failures).toEqual([]);
  }, 900_000);

  it("a word of bools a buffer was filled with is its bytes, not an address", () => {
    const file = join(work, "bits.c");
    writeFileSync(
      file,
      `struct yk_bits { _Bool b[256]; };
int yk_bit(const struct yk_bits *p, unsigned i) { return p->b[i & 255]; }
`,
    );
    const r = raisePath(file);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: [] }, r, {
      count: 30,
    });
    const bit = vectors.find((v) => v.name === "yk_bit");
    expect(bit?.signature.bools?.[0]).toHaveLength(256);
    expect(bit?.vectors.length).toBeGreaterThan(20);
    // (In the model, a word of eight bytes each 0 or 1 is a small number, as its addresses are:
    // left as the call found it, it is hashed as bytes, as the native process hashes it.)
    expect(checkVectors(linkRaised(r), bit as never).failures).toEqual([]);
  }, 900_000);

  it("C++: a function by its symbol", () => {
    const file = join(work, "shapes.cc");
    writeFileSync(
      file,
      `struct Shape { virtual ~Shape() {} virtual long area() const = 0; };
struct Rect : Shape { long w, h; Rect(long a, long b) : w(a), h(b) {} long area() const override { return w * h; } };
long yk_area(long a, long b) { Rect r(a, b); const Shape &s = r; return s.area(); }
`,
    );
    const r = raisePath(file);
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: ["-std=c++20"] }, r, {
      only: ["_Z7yk_areall"],
    });
    expect(vectors.map((v) => v.name)).toEqual(["_Z7yk_areall"]);
    expect(checkVectors(linkRaised(r), vectors[0] as never).failures).toEqual([]);
  }, 900_000);

  it.skipIf(!hasCargo)(
    "a Cargo crate: the original is the crate built natively",
    () => {
      const crate = join(work, "ykcrate");
      mkdirSync(join(crate, "src"), { recursive: true });
      writeFileSync(
        join(crate, "Cargo.toml"),
        `[package]\nname = "ykcrate"\nversion = "0.1.0"\nedition = "2021"\n[lib]\ncrate-type = ["rlib"]\n[profile.release]\npanic = "abort"\n`,
      );
      writeFileSync(
        join(crate, "src/lib.rs"),
        `#[no_mangle]
pub extern "C" fn yk_mix(a: u64, b: u64) -> u64 { a.wrapping_mul(0x9E37_79B9_7F4A_7C15).rotate_left(13) ^ b }
#[no_mangle]
pub extern "C" fn yk_digits(mut n: u64) -> u32 { let mut d = 1; while n >= 10 { n /= 10; d += 1; } d }
#[no_mangle]
pub extern "C" fn yk_clamp(x: f64, lo: f64, hi: f64) -> f64 { if x < lo { lo } else if x > hi { hi } else { x } }
#[no_mangle]
pub extern "C" fn yk_sat(a: i32, b: i32) -> i32 { a.saturating_add(b) }
#[no_mangle]
pub extern "C" fn yk_ssub(a: i64, b: i64) -> i64 { a.saturating_sub(b) }
`,
      );
      const r = raisePath(crate);
      expect(r.refused).toEqual([]);
      const { vectors } = differentialVectors({ kind: "cargo", dir: crate }, r, {
        only: ["yk_mix", "yk_digits", "yk_clamp", "yk_sat", "yk_ssub"],
      });
      expect(vectors.map((v) => v.name).sort()).toEqual([
        "yk_clamp",
        "yk_digits",
        "yk_mix",
        "yk_sat",
        "yk_ssub",
      ]);
      const linked = linkRaised(r);
      for (const fv of vectors) {
        expect(fv.vectors.length).toBeGreaterThan(8);
        expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
      }
    },
    900_000,
  );
});
