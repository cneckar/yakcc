// SPDX-License-Identifier: Apache-2.0
// A base constructed with a class given by value, whose temporaries are destroyed after it (clang's
// ExprWithCleanups around the base's initializer): the base is made in the object, not in a
// temporary copied there, so a constructor that keeps its object's address keeps the object's.
// V8's `ReadOnlyPageMetadata(..) : MemoryChunkMetadata(.., std::move(reservation))` writes `this`
// into its page's header so (#1563). (Whether the temporaries are destroyed is not checked here: a
// class argument's temporary is not destroyed yet, reported on #1564.)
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

const work = mkdtempSync(join(tmpdir(), "yakcc-base-in-place-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("a base made with a temporary destroyed after it", () => {
  it("is made in the object, which keeps its address, natively and as an atom", () => {
    const file = join(work, "base.cpp");
    writeFileSync(
      file,
      `struct Res {
  long v;
  explicit Res(long x) : v(x) {}
  Res(Res&& o) : v(o.v) { o.v = 0; }
  ~Res() { v = -1; }
};
struct Base;
static Base* registered = nullptr;
struct Base {
  long a;
  Res r;
  Base(long x, Res r0) : a(x), r(static_cast<Res&&>(r0)) { registered = this; }
};
struct Derived : Base {
  long b;
  Derived(long x, Res r) : Base(x, static_cast<Res&&>(r)), b(x * 2) {}
};
// The object's address is the one its base kept; its members are the base's and its own.
extern "C" long yk_base(long k) {
  long same, value;
  {
    Derived d(k, Res(k + 1));
    same = registered == &d ? 1 : 0;
    value = d.a + d.b * 10 + d.r.v * 100;
  }
  return same * 100000 + value;
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: ["yk_base"],
    });
    expect(skipped).toEqual([]);
    expect(vectors).toHaveLength(1);
    const linked = linkRaised(r);
    for (const fv of vectors) {
      expect(fv.unreturned, fv.name).toBe(0);
      expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    }
    expect(linked.call("yk_base", 3n)).toBe(100_463n);
  }, 120_000);
});
