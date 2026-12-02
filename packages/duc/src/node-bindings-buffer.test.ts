// SPDX-License-Identifier: Apache-2.0
// The buffer binding the native boot is given (__fixtures__/node/bindings.js, node_buffer.cc's
// members, #1361 P2): against Node's own Buffer, over the same bytes and strings, the same
// strings decoded, bytes written, comparisons, searches, fills and base64.
import { isAscii, isUtf8 } from "node:buffer";
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

type Fn = (...args: unknown[]) => unknown;
const bindings = (() => {
  const module = { exports: {} as Record<string, Record<string, unknown>> };
  const source = readFileSync(new URL("./__fixtures__/node/bindings.js", import.meta.url), "utf8");
  // (The system-call leaf and memory leaves, which the native boot gives: inert here, where only
  // the buffer binding is called.)
  const leaves = {
    __yk_syscall: () => 0n,
    __ykAlloc: () => 0,
    __ykFree: () => {},
    __ykLoad64: () => 0n,
  };
  new Function("module", "exports", ...Object.keys(leaves), source)(
    module,
    module.exports,
    ...Object.values(leaves),
  );
  return module.exports;
})();
const binding = bindings.buffer as Record<string, Fn>;
const encodings = (bindings.string_decoder as { encodings: string[] }).encodings;

/** Bytes that make UTF-8 interesting: ASCII, leads, continuations, surrogate and overlong leads. */
const bytes = fc
  .array(
    fc.oneof(
      fc.constantFrom(0x41, 0x80, 0xbf, 0xc3, 0xe2, 0xed, 0xa0, 0xf0, 0x9f, 0xf4, 0xff),
      fc.integer({ min: 0, max: 255 }),
    ),
    {
      maxLength: 24,
    },
  )
  .map((a) => Buffer.from(a));
/** Strings with lone surrogates, astral characters and both base64 alphabets. */
const text = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        "a",
        "é",
        "€",
        "😀",
        "\ud800",
        "\udc00",
        "=",
        " ",
        "-",
        "_",
        "+",
        "/",
        "Z",
        "9",
        "f",
      ),
      fc.string({ maxLength: 2 }),
    ),
    {
      maxLength: 10,
    },
  )
  .map((a) => a.join(""));
const ENCODINGS = ["utf8", "utf16le", "latin1", "ascii", "hex", "base64", "base64url"] as const;

describe("the native boot's buffer binding, as Node's Buffer (#1361 P2)", () => {
  it("its encodings are numbered as Node's", () => {
    expect(encodings).toEqual([
      "ascii",
      "utf8",
      "base64",
      "utf16le",
      "latin1",
      "hex",
      "buffer",
      "base64url",
    ]);
  });

  it("decodes each encoding as Buffer#toString", () => {
    fc.assert(
      fc.property(bytes, (b) => {
        for (const e of ENCODINGS) {
          const slice = binding[`${e === "utf16le" ? "ucs2" : e}Slice`] as Fn;
          expect(slice.call(b, 0, b.length)).toBe(b.toString(e));
        }
      }),
      { numRuns: 2000 },
    );
  });

  it("writes each encoding as Buffer#write, and measures UTF-8 as Buffer.byteLength", () => {
    fc.assert(
      fc.property(text, bytes, fc.integer({ min: 0, max: 12 }), (s, b, length) => {
        expect(binding.byteLengthUtf8(s)).toBe(Buffer.byteLength(s, "utf8"));
        for (const e of ENCODINGS) {
          const input =
            e === "hex" ? b.toString("hex") + s : e.startsWith("base64") ? b.toString(e) + s : s;
          const want = Buffer.alloc(12);
          const got = Buffer.alloc(12);
          const n = want.write(input, 0, length, e);
          const m =
            e === "utf8" || e === "latin1" || e === "ascii"
              ? binding[`${e}WriteStatic`](got, input, 0, length)
              : (binding[`${e === "utf16le" ? "ucs2" : e}Write`] as Fn).call(got, input, 0, length);
          expect([m, got.toString("hex")]).toEqual([n, want.toString("hex")]);
        }
      }),
      { numRuns: 2000 },
    );
  });

  it("compares, searches and fills as Buffer does", () => {
    fc.assert(
      fc.property(bytes, bytes, text, fc.integer({ min: -8, max: 12 }), (a, b, s, offset) => {
        expect(binding.compare(a, b)).toBe(Buffer.compare(a, b));
        const t = a.length > 0 ? Math.min(offset < 0 ? 0 : offset, a.length) : 0;
        expect(binding.compareOffset(a, b, 0, t, b.length, a.length)).toBe(
          a.compare(b, 0, b.length, t, a.length),
        );
        const utf8 = encodings.indexOf("utf8");
        const ucs2 = encodings.indexOf("utf16le");
        const needle = s.slice(0, 2);
        expect(binding.indexOfString(a, needle, offset, utf8, true)).toBe(
          a.indexOf(needle, offset, "utf8"),
        );
        expect(binding.indexOfString(a, needle, offset, utf8, false)).toBe(
          a.lastIndexOf(needle, offset, "utf8"),
        );
        expect(binding.indexOfBuffer(a, b.subarray(0, 2), offset, ucs2, true)).toBe(
          a.indexOf(b.subarray(0, 2), offset, "utf16le"),
        );
        expect(binding.indexOfNumber(a, b[0] ?? 0x41, offset, false)).toBe(
          a.lastIndexOf(b[0] ?? 0x41, offset),
        );
        // (An empty string Buffer#fill fills with zeros itself, not through the binding.)
        for (const e of s === "" ? [] : ENCODINGS) {
          const want = Buffer.alloc(10);
          const got = Buffer.alloc(10);
          let threw = false;
          try {
            want.fill(s, 1, 9, e);
          } catch {
            threw = true;
          }
          const r = binding.fill(got, s, 1, 9, e);
          expect([r === -1, got.toString("hex")]).toEqual([
            threw,
            threw ? "00000000000000000000" : want.toString("hex"),
          ]);
        }
      }),
      { numRuns: 2000 },
    );
  });

  it("swaps, checks UTF-8 and ASCII, and converts base64 as atob and btoa", () => {
    fc.assert(
      fc.property(bytes, text, (b, s) => {
        expect(
          Buffer.from(binding.swap16(Buffer.from(b.subarray(0, b.length & ~1))) as Buffer),
        ).toEqual(Buffer.from(b.subarray(0, b.length & ~1)).swap16());
        expect(binding.isUtf8(b)).toBe(isUtf8(b));
        expect(binding.isAscii(b)).toBe(isAscii(b));
        const encoded = b.toString("base64") + (s.length % 3 === 0 ? "" : s.slice(0, 1));
        let want: unknown;
        try {
          want = atob(encoded);
        } catch {
          want = "error";
        }
        const got = binding.atob(encoded);
        expect(typeof got === "number" ? "error" : got).toBe(want);
        let wantB: unknown;
        try {
          wantB = btoa(s);
        } catch {
          wantB = "error";
        }
        const gotB = binding.btoa(s);
        expect(gotB === -1 ? "error" : gotB).toBe(wantB);
      }),
      { numRuns: 2000 },
    );
  });
});
