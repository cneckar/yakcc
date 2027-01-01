// SPDX-License-Identifier: Apache-2.0
// One canonical loop exit (#2896, graph format 9): a loop written with an exit flag, a `break`, a
// head test or `while (true)` is one graph. The bar of #2896's first step (R1–R3): lane:native's
// six small forms and crc32's five table-loop forms each lift to one identity.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { liftAtom } from "./lift.js";

const ids = (
  wrap: (loop: string) => string,
  forms: Record<string, string>,
): Record<string, string> =>
  Object.fromEntries(Object.entries(forms).map(([k, f]) => [k, graphIdentity(liftAtom(wrap(f)))]));

describe("one canonical loop exit (#2896)", () => {
  it("lane:native's smallest loop, six ways, is one graph", () => {
    const wrap = (loop: string) =>
      `function g() { const table = new Uint32Array(256); let i = 256; ${loop} return table; }`;
    const got = ids(wrap, {
      flag: "let d = false; while (!d) { const t = i--; if (t) { table[i] = i; } d = !t ? true : d; }",
      flagNeg:
        "let d = false; while (!d) { const t = i--; if (!t) { } else { table[i] = i; } d = !t ? true : d; }",
      forBreak: "for (;;) { if (!(i--)) break; table[i] = i; }",
      forTest: "for (; i--;) { table[i] = i; }",
      whileTest: "while (i--) { table[i] = i; }",
      whileTrueBreak: "while (true) { if (!(i--)) break; table[i] = i; }",
    });
    expect(new Set(Object.values(got)).size, JSON.stringify(got, null, 1)).toBe(1);
  });

  it("crc32's table loop, five ways, outer variables declared in the source's order, is one graph", () => {
    const wrap = (loop: string) =>
      `function g() { const table = new Uint32Array(256); let i = 256; let c = 0; let k = 0; ${loop} return table; }`;
    const inner =
      "c = i; k = 8; for (;;) { if (!(k--)) break; c = (c & 1) ? (3988292384 ^ (c >>> 1)) : (c >>> 1); } table[i] = c;";
    const got = ids(wrap, {
      emitted: `let d = false; while (!d) { const t = !(i--); if (!t) { ${inner} } d = t ? true : d; }`,
      forBreak: `for (;;) { if (!(i--)) break; ${inner} }`,
      forTest: `for (; i--;) { ${inner} }`,
      whileTest: `while (i--) { ${inner} }`,
      innerWhile:
        "while (i--) { c = i; k = 8; while (k--) { c = (c & 1) ? (3988292384 ^ (c >>> 1)) : (c >>> 1); } table[i] = c; }",
    });
    expect(new Set(Object.values(got)).size, JSON.stringify(got, null, 1)).toBe(1);
  });

  it("R4: a do loop with no continue is the loop with its exit at the end", () => {
    const wrap = (loop: string) =>
      `function g(n) { const out = []; let i = 0; ${loop} return out; }`;
    const got = ids(wrap, {
      doWhile: "do { out.push(i); i++; } while (i < n);",
      forBreak: "for (;;) { out.push(i); i++; if (!(i < n)) break; }",
      whileTrueBreak: "while (true) { out.push(i); i++; if (!(i < n)) break; }",
    });
    expect(new Set(Object.values(got)).size, JSON.stringify(got, null, 1)).toBe(1);
    // A condition that assigns, as before (testedInBody), is one graph with them too.
    const assigns = ids(wrap, {
      doWhile: "do { out.push(i); } while (++i < n);",
      forBreak: "for (;;) { out.push(i); if (!(++i < n)) break; }",
    });
    expect(new Set(Object.values(assigns)).size, JSON.stringify(assigns, null, 1)).toBe(1);
  });
});
