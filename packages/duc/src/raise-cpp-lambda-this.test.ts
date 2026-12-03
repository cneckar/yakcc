// SPDX-License-Identifier: Apache-2.0
// A lambda that uses `this` (#1652; ada's url_search_params::initialize, whose `[&]` lambda calls
// `params.emplace_back`): `this` in its body is the enclosing object, read from the closure's
// field (`[this]`, `[&]`), or the closure's copy of it (`[*this]`); never the closure itself.
// Equal to the same C++ compiled natively.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-lambda-this-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("`this` in a lambda, raised", () => {
  it("[this], [&], [*this] and a lambda in a lambda, equal to native", () => {
    const file = join(work, "lambda.cpp");
    writeFileSync(
      file,
      `struct Acc {
  long pad;
  int total;
  int scale;
  void add_ref(int n) { auto f = [&](int k) { total += k * scale + n; }; f(1); f(2); }
  void add_this(int n) { auto f = [this, n](int k) { this->total += k + n; }; f(3); }
  int copy_of(int n) { auto f = [*this](int k) { return total + k; }; total += 100; return f(n); }
  void nested(int n) { auto f = [&] { auto g = [&] { total += n * scale; }; g(); g(); }; f(); }
};
extern "C" int yk_ref(int a, int b) { Acc x{0, a, 3}; x.add_ref(b); return x.total; }
extern "C" int yk_this(int a, int b) { Acc x{0, a, 1}; x.add_this(b); return x.total; }
extern "C" int yk_copy(int a, int b) { Acc x{0, a, 1}; return x.copy_of(b) * 1000 + (x.total & 511); }
extern "C" int yk_nested(int a, int b) { Acc x{0, a, 2}; x.nested(b); return x.total; }
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const only = ["yk_ref", "yk_this", "yk_copy", "yk_nested"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only,
    });
    expect(skipped).toEqual([]);
    expect(vectors).toHaveLength(4);
    const linked = linkRaised(r);
    for (const fv of vectors) expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    expect(linked.call("yk_ref", 10, 1)).toBe(10 + 3 + 1 + 6 + 1);
    expect(linked.call("yk_this", 10, 1)).toBe(14);
    expect(linked.call("yk_copy", 10, 5)).toBe(15 * 1000 + 110);
    expect(linked.call("yk_nested", 1, 3)).toBe(13);
  }, 900_000);
});
