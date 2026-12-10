// SPDX-License-Identifier: Apache-2.0
// A function returning a reference through a template's alias (an iterator's `reference`, `T &`)
// to an element that is itself a pointer (`P *&`): it returns the element's address, not the
// pointer stored there. clang spells the instantiation's return type as the alias, so the front end
// knows it from the body: a value returned is an rvalue (clang loads an lvalue first), so an lvalue
// returned is a reference. `std::vector<P *>::back()` reads this way (V8's read-only space's
// `pages_.back()`, #1563).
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

const work = mkdtempSync(join(tmpdir(), "yakcc-reference-alias-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("a reference returned through an alias, to a pointer", () => {
  it("is the element's address, natively and as an atom", () => {
    const file = join(work, "alias.cpp");
    writeFileSync(
      file,
      `struct P { int x; };
template <typename T> struct It {
  T* cur;
  using reference = T&;
  reference operator*() const { return *cur; }
};
static P a{3}, b{5};
// Through the iterator: the element read, then written through the reference.
extern "C" int yk_deref(int k) {
  P* slots[2] = {&a, &b};
  It<P*> it{&slots[k & 1]};
  int before = (*it)->x;
  *it = &a;
  return before * 10 + slots[k & 1]->x;
}
// A pointer returned by value from an lvalue: loaded, not its address.
static P* held = &b;
static P* value() { return held; }
extern "C" int yk_value(int k) { return value()->x + k; }
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: ["yk_deref", "yk_value"],
    });
    expect(skipped).toEqual([]);
    expect(vectors).toHaveLength(2);
    const linked = linkRaised(r);
    for (const fv of vectors) {
      expect(fv.unreturned, fv.name).toBe(0);
      expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    }
    expect(linked.call("yk_deref", 0)).toBe(33);
    expect(linked.call("yk_deref", 1)).toBe(53);
    expect(linked.call("yk_value", 1)).toBe(6);
  }, 120_000);
});
