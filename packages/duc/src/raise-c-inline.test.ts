// SPDX-License-Identifier: Apache-2.0
/**
 * A raised C function's inline request (#2153): `inline` is `"never"` for `noinline`, `"always"`
 * for `always_inline`, and `"hint"` for the `inline` keyword on any of its declarations, the order
 * clang's code generation reads them in. A lowering that drops them calls functions clang's code
 * inlines (`key_is` in the runtime). The atom's text, and so its identity, is as it was.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { raise } from "./index.js";
import { RUNTIME_SOURCE } from "./native.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-c-inline-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `
static inline __attribute__((always_inline)) int always(int x) { return x + 1; }
static __attribute__((always_inline)) int declared_always(int x);
static int declared_always(int x) { return x * 2; }
static inline int hint(int x) { return x - 1; }
inline int declared_hint(int x);
int declared_hint(int x) { return x; }
__attribute__((noinline)) int never(int x) { return x; }
static inline __attribute__((noinline)) int never_over_hint(int x) { return x + 2; }
int plain(int x) {
  return always(x) + declared_always(x) + hint(x) + declared_hint(x) + never(x) + never_over_hint(x);
}
`;

describe.skipIf(!hasClang)("raise: a C function's inline request", () => {
  const file = join(work, "inline.c");
  writeFileSync(file, SOURCE);
  const r = raise({ kind: "c", files: [file] });
  const inline = (name: string) => {
    // (A static function's name carries its unit's: `hint__inline`.)
    const f = r.functions.find((x) => x.name === name || x.name.startsWith(`${name}__`));
    if (f === undefined) throw new Error(`${name} not raised: ${JSON.stringify(r.refused)}`);
    return f.inline;
  };

  it("is always for always_inline, on the definition or an earlier declaration", () => {
    expect(inline("always")).toBe("always");
    expect(inline("declared_always")).toBe("always");
  });

  it("is a hint for the inline keyword, on the definition or an earlier declaration", () => {
    expect(inline("hint")).toBe("hint");
    expect(inline("declared_hint")).toBe("hint");
  });

  it("is never for noinline, over the inline keyword", () => {
    expect(inline("never")).toBe("never");
    expect(inline("never_over_hint")).toBe("never");
  });

  it("is absent for neither", () => {
    expect(inline("plain")).toBeUndefined();
  });

  it("reads a C++ unit whose declarations hold a node with no kind (a static_assert's absent message)", () => {
    const cc = join(work, "assert.cc");
    writeFileSync(
      cc,
      "template <class T> struct box { static_assert(sizeof(T) > 0); box() : v() {} T v; };\n" +
        "int use() { box<int> b; return b.v; }\n",
    );
    const c = raise({ kind: "c", files: [cc] });
    expect(c.refused).toEqual([]);
    expect(c.functions.map((f) => f.name)).toContain("_ZN3boxIiEC1Ev");
  });

  it("on yk.c, gives the runtime's always_inline and noinline functions theirs", () => {
    const y = raise({
      kind: "c",
      files: [RUNTIME_SOURCE],
      args: [
        "-DYK_NOLIBC",
        "-ffreestanding",
        "-fno-builtin",
        "-fno-math-errno",
        "-fno-stack-protector",
        "-DYK_V8_BIGINT_ENTRY=yk_entry",
        "-std=c11",
      ],
      interface: true,
    });
    expect(y.refused).toEqual([]);
    const of = (name: string) =>
      y.functions.find((x) => x.name === name || x.name.startsWith(`${name}__`))?.inline;
    for (const n of ["gc_consider_in", "copy_short", "key_is", "typed_fast_get"])
      expect([n, of(n)]).toEqual([n, "always"]);
    for (const n of [
      "alloc_slow",
      "gc_mark_roots",
      "yk_get_slow",
      "proto_slot_find",
      "not_callable",
      "call_special",
      "stack_overflow",
    ])
      expect([n, of(n)]).toEqual([n, "never"]);
  }, 600_000);
});
