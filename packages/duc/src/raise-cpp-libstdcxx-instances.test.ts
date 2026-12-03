// SPDX-License-Identifier: Apache-2.0
// A libstdc++ member the headers declare extern (`_GLIBCXX_EXTERN_TEMPLATE`), so no unit that
// calls it defines it: `std::string::replace` reaches `_M_replace_cold`, which only libstdc++.so
// has compiled (#1652, ada's 36 functions blocked on it). Raised from an explicit instantiation of
// its class (`template class std::basic_string<char>;`) the shave generates and never commits,
// equal to the same C++ compiled natively.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { C_LIBRARY, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-libstdcxx-instances-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `#include <string>
extern "C" int yk_rep(int n) {
  std::string s(20, 'a');
  s.replace(2, 5, std::string(n % 30, 'b'));
  return (int)s.size() * 100 + (s[3] == 'b' ? 1 : 0);
}
`;

describe.skipIf(!hasClang)("libstdc++'s extern template members, raised", () => {
  it("std::string::replace, through _M_replace_cold, equals native", () => {
    const file = join(work, "use.cpp");
    writeFileSync(file, SOURCE);
    const main = join(work, "main.cpp");
    writeFileSync(
      main,
      `#include <cstdio>\n#include <cstdlib>\n#include "use.cpp"\nint main(int c, char** v) { for (int i = 1; i < c; i++) std::printf("%d\\n", yk_rep(std::atoi(v[i]))); }\n`,
    );
    const bin = join(work, "main");
    execFileSync("clang++", ["-std=c++20", "-o", bin, main]);
    const ns = [0, 3, 29];
    const expected = execFileSync(bin, ns.map(String), { encoding: "utf8" })
      .trim()
      .split("\n")
      .map(Number);

    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"], roots: ["yk_rep"] } as never);
    expect(r.refused).toEqual([]);
    expect(r.externals.some((n) => n.includes("_M_replace_cold"))).toBe(false);
    expect(r.functions.some((f) => f.name.includes("_M_replace_cold"))).toBe(true);
    const linked = linkRaised(r, C_LIBRARY);
    expect(ns.map((n) => linked.call("yk_rep", n))).toEqual(expected);
  }, 180_000);
});
