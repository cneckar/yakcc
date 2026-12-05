// SPDX-License-Identifier: Apache-2.0
// V8's objects units (`src/objects/keys.cc`, `lookup.cc`, ...): what their shave refused, each as the
// smallest C++ that reaches it, raised and run, and compared with the same C++ compiled natively (#1564).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-v8-objects-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The program compiled natively, run on its arguments: what it prints. */
function native(file: string, main: string, args: string[]): string {
  const src = join(work, "main.cpp");
  writeFileSync(src, `#include <cstdio>\n#include <cstdlib>\n#include "${file}"\n${main}`);
  const bin = join(work, "main");
  execFileSync("clang++", ["-std=c++20", "-o", bin, src]);
  return execFileSync(bin, args, { encoding: "utf8" }).trim();
}

describe.skipIf(!hasClang)("V8's objects refusals, raised", () => {
  it("a record returned from a comma (keys.cc's RETURN_VALUE_IF_EXCEPTION_DETECTOR)", () => {
    const file = join(work, "comma.cpp");
    writeFileSync(
      file,
      `template <typename T> struct Maybe { bool has; T value; };
template <typename T> Maybe<T> Nothing() { return Maybe<T>{false, T()}; }
template <typename T> Maybe<T> Just(T v) { return Maybe<T>{true, v}; }
struct Detector { int accepted; void AcceptSideEffects() { accepted++; } };
static Maybe<int> collect(Detector* d, int x) {
  // As V8 writes it: \`return (detector.AcceptSideEffects(), value);\`.
  if (x > 2) return (d->AcceptSideEffects(), Nothing<int>());
  return Just(x * 7);
}
extern "C" int yk_comma(int x) {
  Detector d{0};
  Maybe<int> m = collect(&d, x);
  Maybe<int> n = (d.AcceptSideEffects(), m);
  return d.accepted * 1000 + (n.has ? 100 : 0) + (n.has ? n.value : 0);
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    const ours = [0, 2, 3, 9].map((x) => String(linked.call("yk_comma", x)));
    expect(ours).toEqual(
      native(
        file,
        `int main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_comma(atoi(v[i]))); }`,
        ["0", "2", "3", "9"],
      ).split("\n"),
    );
    expect(ours).toEqual(["1100", "1114", "2000", "2000"]);
  }, 300_000);
});
