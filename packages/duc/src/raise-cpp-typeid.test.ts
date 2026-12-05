// SPDX-License-Identifier: Apache-2.0
// C++'s typeid, raised (#1364): a type_info for a type not a class (a fundamental type, a pointer),
// and std::type_info's name as libstdc++ reads it, a pointer to a string, so that two classes whose
// names begin alike are not equal. Each result is compared with the same C++ compiled natively.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-typeid-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `#include <cstring>
#include <typeinfo>
namespace ns {
struct LongNameAlpha { virtual ~LongNameAlpha() {} };
struct LongNameBeta { virtual ~LongNameBeta() {} };
}
// Bits: each comparison C++ makes of two type_infos.
extern "C" int yk_equal(int x) {
  long l = x;
  const char* s = "s";
  int bits = 0;
  bits |= (typeid(int) == typeid(x)) << 0;
  bits |= (typeid(long) == typeid(x)) << 1;
  bits |= (typeid(l) == typeid(long)) << 2;
  bits |= (typeid(const char*) == typeid(s)) << 3;
  bits |= (typeid(char*) == typeid(s)) << 4;
  bits |= (typeid(unsigned) == typeid(int)) << 5;
  bits |= (typeid(const int) == typeid(int)) << 6;
  bits |= (typeid(ns::LongNameAlpha) == typeid(ns::LongNameBeta)) << 7;
  bits |= (typeid(ns::LongNameAlpha) == typeid(ns::LongNameAlpha)) << 8;
  bits |= (typeid(ns::LongNameAlpha*) == typeid(ns::LongNameBeta*)) << 9;
  bits |= (typeid(double) != typeid(float)) << 10;
  return bits + (x << 11);
}
// The names: each one's length, and whether it is the one C++ writes.
extern "C" int yk_names(int which) {
  const char* n = which == 0 ? typeid(int).name()
                : which == 1 ? typeid(unsigned long).name()
                : which == 2 ? typeid(const char*).name()
                : which == 3 ? typeid(ns::LongNameBeta).name()
                : typeid(ns::LongNameAlpha*).name();
  const char* want = which == 0 ? "i" : which == 1 ? "m" : which == 2 ? "PKc"
                   : which == 3 ? "N2ns12LongNameBetaE" : "PN2ns13LongNameAlphaE";
  return (int)strlen(n) * 10 + (strcmp(n, want) == 0 ? 1 : 0);
}
`;

/** The program compiled natively, run on its arguments: what it prints. */
function native(file: string, fn: string, args: string[]): string[] {
  const src = join(work, `main-${fn}.cpp`);
  writeFileSync(
    src,
    `#include <cstdio>\n#include <cstdlib>\n#include "${file}"\nint main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", ${fn}(atoi(v[i]))); }\n`,
  );
  const bin = join(work, `main-${fn}`);
  execFileSync("clang++", ["-std=c++20", "-o", bin, src]);
  return execFileSync(bin, args, { encoding: "utf8" }).trim().split("\n");
}

describe.skipIf(!hasClang)("C++'s typeid, raised", () => {
  const file = join(work, "typeid.cpp");
  writeFileSync(file, SOURCE);
  const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });

  it("raises a typeid of a type not a class with no refusal", () => {
    expect(r.refused).toEqual([]);
  });

  it("compares type_infos as C++ does, names that begin alike included", () => {
    const linked = linkRaised(r, C_LIBRARY);
    const args = ["0", "3", "-9"];
    const ours = args.map((x) => String(linked.call("yk_equal", Number(x))));
    expect(ours).toEqual(native(file, "yk_equal", args));
    // (int, long == l, const char * == s, const int == int, Alpha == Alpha, double != float.)
    expect(Number(ours[0]) & 0x7ff).toBe(0b10101001101);
  }, 300_000);

  it("names each type as C++ does", () => {
    const linked = linkRaised(r, C_LIBRARY);
    const args = ["0", "1", "2", "3", "4"];
    const ours = args.map((x) => String(linked.call("yk_names", Number(x))));
    expect(ours).toEqual(native(file, "yk_names", args));
    expect(ours).toEqual(["11", "11", "31", "191", "211"]);
  }, 300_000);

  it("compares each unit's class of an anonymous namespace as clang's C++ does, by its name", () => {
    const a = join(work, "local-a.cpp");
    const b = join(work, "local-b.cpp");
    writeFileSync(
      a,
      `#include <typeinfo>
namespace { struct Impl { virtual ~Impl() {} }; }
const std::type_info& ti_a() { return typeid(Impl); }
`,
    );
    writeFileSync(
      b,
      `#include <cstring>
#include <typeinfo>
namespace { struct Impl { virtual ~Impl() {} }; }
const std::type_info& ti_a();
extern "C" int yk_local(int x) {
  const std::type_info& mine = typeid(Impl);
  return (ti_a() == mine ? 1 : 0) + (ti_a() == ti_a() ? 10 : 0) + (mine == typeid(Impl) ? 100 : 0) +
         (std::strcmp(mine.name(), ti_a().name()) == 0 ? 1000 : 0) + x * 10000;
}
`,
    );
    const r2 = raise({ kind: "c", files: [a, b], args: ["-std=c++20"] });
    expect(r2.refused).toEqual([]);
    const linked = linkRaised(r2, C_LIBRARY);
    const ours = String(linked.call("yk_local", 2));
    const main = join(work, "local-main.cpp");
    writeFileSync(
      main,
      `#include <cstdio>\nextern "C" int yk_local(int);\nint main() { printf("%d\\n", yk_local(2)); }\n`,
    );
    const bin = join(work, "local-main");
    execFileSync("clang++", ["-std=c++20", "-o", bin, main, a, b]);
    expect(ours).toBe(execFileSync(bin, { encoding: "utf8" }).trim());
  }, 300_000);
});
