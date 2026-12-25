// SPDX-License-Identifier: Apache-2.0
// The TypeScript a user receives (#2348, the steward 12-25 19:45 on #1667): one function writes it
// for `yakcc emit` and for `yakcc_get_module`, single-use values where they are used, and it lifts
// back to the stored graph.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { readableText } from "./emit-ts-readable.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

describe("readableText (#2348)", () => {
  const source =
    'function f(token: string): string { return token.replace(/~/g, "~0").replace(/\\//g, "~1"); }';
  const graph = liftAtom(source);
  const raw = emitTypeScript(graph);

  it("writes each single-use value where it is used", () => {
    expect(raw).toMatch(/const \$v\d/);
    const text = readableText(raw, "f.ts", [{ name: "f", graph }], false);
    expect(text).not.toMatch(/const \$v\d/);
    expect(text).toContain('.replace(/~/g, "~0").replace(/\\//g, "~1");');
  });

  it("lifts back to the stored graph", () => {
    const text = readableText(raw, "f.ts", [{ name: "f", graph }], false);
    expect(graphIdentity(liftAtom(text))).toBe(graphIdentity(graph));
  });

  it("is a function of its input: the same text twice", () => {
    expect(readableText(raw, "f.ts", [{ name: "f", graph }], false)).toBe(
      readableText(raw, "f.ts", [{ name: "f", graph }], false),
    );
  });
});
