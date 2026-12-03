// SPDX-License-Identifier: Apache-2.0
// A class template's instance named with its arguments spelled through typedefs and an alias
// template (ada's `ada::result<std::vector<std::string>>`, which is `tl::expected<.., ada::errors>`;
// #1364): an enumeration argument stays the enumeration (`box<T, err>` is another instance than
// `box<T, int>`), and an argument that is itself an instance has its own arguments' types. Equal
// to the same C++ compiled natively.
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
});
