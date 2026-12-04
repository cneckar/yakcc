// SPDX-License-Identifier: Apache-2.0
// A class template's instance named with its arguments spelled through typedefs and an alias
// template (ada's `ada::result<std::vector<std::string>>`, which is `tl::expected<.., ada::errors>`;
// #1364): an enumeration argument stays the enumeration (`box<T, err>` is another instance than
// `box<T, int>`), and an argument that is itself an instance has its own arguments' types. Equal
// to the same C++ compiled natively. A variadic template's instance is its arguments alone:
// `tuple<T&, long&>` is not `tuple<T&, long&, long&>` (V8's Torque output, #1564).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkVectors, differentialVectors, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-template-args-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("template arguments spelled through typedefs and aliases", () => {
  it("an enumeration argument, and an instance's arguments, name the instance", () => {
    const file = join(work, "args.cpp");
    writeFileSync(
      file,
      `#include <string>
#include <utility>
namespace yk {
enum class err { none, bad, worse };
template <class T, class E> struct box { T v; E e; int ok; };
template <class T> using res = box<T, err>;
}
extern "C" int yk_code(void *p) {
  auto *r = (yk::res<std::pair<int, std::string>> *)p;
  return r->ok == 1 ? (int)r->e + r->v.first : -1;
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r);
    expect(skipped).toEqual([]);
    const code = vectors.find((v) => v.name === "yk_code");
    expect(code?.unreturned).toBe(0);
    expect(checkVectors(linkRaised(r), code as never).failures).toEqual([]);
  }, 900_000);

  it("a variadic instance is not one with more arguments", () => {
    const file = join(work, "tuples.cpp");
    writeFileSync(
      file,
      `#include <tuple>
namespace yk { struct obj { long p; }; }
static std::tuple<yk::obj, long, long> yk_triple(yk::obj o, long n) {
  yk::obj a{}; long b = 0, c = 0;
  std::tie(a, b, c) = std::make_tuple(o, n, n + 1);
  return std::make_tuple(a, b, c);
}
static std::tuple<yk::obj, long> yk_pair(yk::obj o, long n) {
  yk::obj a{}; long b = 0;
  std::tie(a, b) = std::make_tuple(o, n);
  return std::make_tuple(a, b);
}
extern "C" long yk_tuples(long x, long n) {
  auto [a, b] = yk_pair(yk::obj{x}, n);
  auto [c, d, e] = yk_triple(yk::obj{x + 1}, n);
  return a.p * 3 + b * 5 + c.p * 7 + d * 11 + e * 13;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    expect(linked.call("yk_tuples", 2n, 4n)).toBe(
      2n * 3n + 4n * 5n + 3n * 7n + 4n * 11n + 5n * 13n,
    );
    const { vectors } = differentialVectors({ kind: "c", files: [file], args: ["-std=c++20"] }, r, {
      only: ["yk_tuples"],
    });
    for (const fv of vectors) expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
  }, 900_000);
});
