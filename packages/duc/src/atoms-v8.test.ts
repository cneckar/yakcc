// SPDX-License-Identifier: Apache-2.0
/**
 * V8's code as the runtime links it (#1516): `atoms/v8-bigint.ts` and `atoms/v8-numbers.ts` are what
 * shaving V8's src/bigint and its number conversions (with ICU's uchar.cpp and the C library's
 * calls, musl's) gives now. Needs clang.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { shaveV8BigIntLibrary } from "./__fixtures__/v8-bigint-library.js";
import { shaveV8DateLibrary } from "./__fixtures__/v8-date-library.js";
import { shaveV8NumbersLibrary } from "./__fixtures__/v8-numbers-library.js";
import { shaveV8StringsLibrary } from "./__fixtures__/v8-strings-library.js";
import { V8_BIGINT_ATOM_SOURCES, V8_BIGINT_STATICS } from "./atoms/v8-bigint.js";
import { V8_DATE_ATOM_SOURCES, V8_DATE_INITIALIZERS, V8_DATE_STATICS } from "./atoms/v8-date.js";
import { V8_NUMBERS_ATOM_SOURCES, V8_NUMBERS_STATICS } from "./atoms/v8-numbers.js";
import { V8_STRINGS_ATOM_SOURCES, V8_STRINGS_STATICS } from "./atoms/v8-strings.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasClang)("V8's code the runtime links, shaved (#1516)", () => {
  it("atoms/v8-bigint.ts equals shaving V8's src/bigint and musl's C library calls now", () => {
    const lib = shaveV8BigIntLibrary();
    expect(lib.refused).toEqual([]);
    expect(Object.fromEntries(lib.atoms)).toEqual(V8_BIGINT_ATOM_SOURCES);
    expect(Object.fromEntries(lib.statics)).toEqual(V8_BIGINT_STATICS);
  }, 900_000);

  it("atoms/v8-numbers.ts equals shaving V8's number conversions now; only V8's fatal paths left", () => {
    const lib = shaveV8NumbersLibrary();
    expect(lib.refused).toEqual([]);
    expect(lib.externals.every((x) => /Fatal|Platform/.test(x))).toBe(true);
    expect(Object.fromEntries(lib.atoms)).toEqual(V8_NUMBERS_ATOM_SOURCES);
    expect(Object.fromEntries(lib.statics)).toEqual(V8_NUMBERS_STATICS);
  }, 1_800_000);

  it("atoms/v8-date.ts equals shaving V8's src/date with its bound points now; only paths never reached left", () => {
    const lib = shaveV8DateLibrary();
    expect(lib.refused).toEqual([]);
    // V8's fatal paths, and StringStream::Add's %o (a heap object printed), which no format
    // ToDateString writes with has: ShortPrint and the HandleScope it opens.
    expect([...lib.externals].sort()).toEqual(
      [
        "_Z8V8_FatalPKcz",
        "_ZN2v84base8FatalOOMENS0_7OOMTypeEPKc",
        "_ZN2v88internal10ShortPrintENS0_6TaggedINS0_6ObjectEEEPNS0_12StringStreamE",
        "_ZN2v88internal11HandleScope6ExtendEPNS0_7IsolateE",
      ].sort(),
    );
    expect(Object.fromEntries(lib.atoms)).toEqual(V8_DATE_ATOM_SOURCES);
    expect(Object.fromEntries(lib.statics)).toEqual(V8_DATE_STATICS);
    expect(lib.initializers).toEqual(V8_DATE_INITIALIZERS);
  }, 1_800_000);

  it("atoms/v8-strings.ts equals shaving V8's string hasher and WriteToFlat with their bound points now; only paths never reached left", () => {
    const lib = shaveV8StringsLibrary();
    expect(lib.refused).toEqual([]);
    // V8's fatal path, and an external string's resource (V8's API, whose cached data
    // WriteToFlat reads): the runtime makes no external string.
    expect([...lib.externals].sort()).toEqual(
      [
        "_Z8V8_FatalPKcz",
        "_ZNK2v86String22ExternalStringResource11cached_dataEv",
        "_ZNK2v86String29ExternalOneByteStringResource11cached_dataEv",
      ].sort(),
    );
    expect(Object.fromEntries(lib.atoms)).toEqual(V8_STRINGS_ATOM_SOURCES);
    expect(Object.fromEntries(lib.statics)).toEqual(V8_STRINGS_STATICS);
  }, 1_800_000);
});
