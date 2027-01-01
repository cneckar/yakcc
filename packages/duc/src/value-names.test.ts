// SPDX-License-Identifier: Apache-2.0
// A value read twice is one value used twice, so it is named from what it is, not written at each
// use (#2348, the steward's order of 12-26, item 2).
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { readableText } from "./emit-ts-readable.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { namedValues } from "./value-names.js";

describe("namedValues (#2348, item 2)", () => {
  const named = (body: string): string => namedValues(`function f(o, g) {\n${body}\n}\n`);

  it("names a value read twice from what it is", () => {
    expect(named("const $v1 = o.kind; return $v1 === 1 ? $v1 : 0;")).toContain(
      "const kind = o.kind; return kind === 1 ? kind : 0;",
    );
    expect(named("const $v1 = this; return [$v1, $v1];")).toContain("const self = this;");
    expect(named("const $v1 = o.readSeparator(); return [$v1, $v1];")).toContain(
      "const separator = o.readSeparator();",
    );
    expect(named("const $v1 = g(o); return [$v1, $v1];")).toContain("const gResult = g(o);");
    expect(named("const $v1 = o.list != null; return [$v1, $v1];")).toContain("const hasList =");
    expect(named("const $v1 = undefined === o.x; return [$v1, $v1];")).toContain("const noX =");
    expect(named("const $v1 = !o.done; return [$v1, $v1];")).toContain("const notDone =");
    expect(named("const $v1 = /^a+$/; return [$v1, $v1];")).toContain("const pattern =");
    expect(named("const $v1 = o.list[0]; return [$v1, $v1];")).toContain("const first =");
    expect(named("const $v1 = o.trim(); return [$v1, $v1];")).toContain("const trimmed =");
    expect(named("const $v1 = parseFloat(o); return [$v1, $v1];")).toContain("const parsed =");
    expect(named("const $v1 = new Map(); return [$v1, $v1];")).toContain("const map =");
    expect(named("const $v1 = typeof o; return [$v1, $v1];")).toContain("const oType =");
    expect(named("const $v1 = o.h >>> 15; return [$v1, $v1];")).toContain("const hShifted =");
  });

  it("names a let given a value and then only updated as it names a const (xxh32's imulResult)", () => {
    const out = named(
      "  let $v48 = Math.imul(o, 3);\n  $v48 ^= $v48 >>> 13;\n  return $v48 >>> 0;",
    );
    expect(out).toContain("let imulResult = Math.imul(o, 3);");
    expect(out).toContain("imulResult ^= imulResult >>> 13;");
    expect(named("  let $v48 = Math.imul(o, 3);\n  $v48 = g($v48);\n  return $v48;")).toContain(
      "$v48",
    );
  });

  it("names a value assigned where it is first read as it names a const (uuid's parse)", () => {
    const out = named("  let $v52;\n  return [($v52 = parseInt(o, 16)) >>> 8, $v52 & 255];");
    expect(out).toContain("let parsed;");
    expect(out).toContain("(parsed = parseInt(o, 16)) >>> 8, parsed & 255");
  });

  it("leaves a value read once, a join, and a value nothing names", () => {
    expect(named("const $v1 = o.kind; return $v1;")).toContain("const $v1 = o.kind;");
    expect(named("let $v1$ = o.kind; return [$v1$, $v1$];")).toContain("let $v1$ = o.kind;");
    expect(named("const $v1 = o.a + 1; return [$v1, $v1];")).toContain("const $v1 = o.a + 1;");
    // A cell for a captured `let` takes the source's name from the contract, not a made-up word.
    expect(named("const $v1 = { value: 0 }; return [$v1, $v1];")).toContain("const $v1 =");
  });

  // After every pass that writes values in, a value read once that is left is the inliner's no
  // more, and is named as a value read twice is (#1667).
  const once = (body: string): string => namedValues(`function f(o, g) {\n${body}\n}\n`, true);

  it("names a value read once, after the passes, and leaves a value nothing names (#1667)", () => {
    expect(once("const $v1 = o.kind; return $v1;")).toContain("const kind = o.kind; return kind;");
    expect(once("const $v1 = o.a + 1; return $v1;")).toContain("const $v1 = o.a + 1;");
    expect(once("const $v1 = o.kind; return 0;")).toContain("const $v1 = o.kind;");
    expect(once("let $v1$ = o.kind; return $v1$;")).toContain("let $v1$ = o.kind;");
  });

  it("names an element read by a key by its collection, and `void 0` as `undefined` (#1667)", () => {
    expect(once("const $v1 = version1Tuples[i]; return $v1;")).toContain(
      "const version1Tuple = version1Tuples[i];",
    );
    expect(once("const $v1 = walk.lowLink[node]; return $v1;")).toContain(
      "const lowLink = walk.lowLink[node];",
    );
    // A word that only ends in `s` is not a plural, and a name's own word is its entry; a key read
    // from nothing named gives no word.
    expect(once("const $v1 = status[k]; return $v1;")).toContain("const statusEntry = status[k];");
    expect(once("const $v1 = axis[k]; return $v1;")).toContain("const axisEntry = axis[k];");
    expect(once("const $v1 = $v0[k]; return $v1;")).toContain("const $v1 = $v0[k];");
    expect(once("const $v1 = wIdx === (void 0); return $v1;")).toContain("const noWIdx =");
  });

  it("takes a name no binding of the file has, and no reserved word", () => {
    expect(named("const kind = 1; const $v1 = o.kind; return [$v1, $v1, kind];")).toContain(
      "const kind2 = o.kind; return [kind2, kind2, kind];",
    );
    expect(named("const $v1 = o.kind; const $v2 = g.kind; return [$v1, $v1, $v2, $v2];")).toContain(
      "const kind = o.kind; const kind2 = g.kind;",
    );
    expect(named("const $v1 = o.default; return [$v1, $v1];")).toContain(
      "const defaultValue = o.default;",
    );
    // A member's property is not a binding: `o.kind` leaves `kind` free.
    expect(named("const $v1 = o.kind; return [$v1, $v1, o.kind];")).toContain("const kind =");
  });

  it("names values in functions side by side alike, and one within another apart", () => {
    const text = namedValues(
      "function a(o) { const $v1 = o.kind; return [$v1, $v1]; }\nfunction b(o) { const $v1 = o.kind; const h = () => { const $n1_v2 = o.p.kind; return [$n1_v2, $n1_v2, $v1]; }; return [$v1, $v1, h]; }\n",
    );
    expect(text).toContain("function a(o) { const kind = o.kind; return [kind, kind]; }");
    expect(text).toContain("const kind = o.kind; const h = () => { const kind2 = o.p.kind;");
  });

  it("renames only the value's own reads: a function within that declares the name keeps it", () => {
    const text = named("const $v1 = o.kind; const h = ($v1) => $v1; return [$v1, $v1, h];");
    expect(text).toContain("const kind = o.kind; const h = ($v1) => $v1; return [kind, kind, h];");
  });

  it("names each block's own value: module statements side by side each with a $v0", () => {
    // magic-bytes's module statements, each a block of the emitter's with its own `$v0`: one
    // block's name must not reach the other's reads.
    const code = [
      "function load(exports) {",
      "  {",
      "    const $v0 = void 0;",
      "    exports.add = $v0;",
      "    exports.createTree = $v0;",
      "  }",
      "  {",
      "    const $v0 = exports.info;",
      "    exports.a = $v0;",
      "    exports.b = $v0;",
      "  }",
      "}",
      "",
    ].join("\n");
    const out = namedValues(code);
    expect(out).toContain(
      "const $v0 = void 0;\n    exports.add = $v0;\n    exports.createTree = $v0;",
    );
    expect(out).toContain(
      "const info = exports.info;\n    exports.a = info;\n    exports.b = info;",
    );
  });

  it("takes no word from the iterator protocol's names, and names a .call by its callee", () => {
    const code = [
      "function f(it, g, o) {",
      "  const $v1 = __yk0_next.call(it);",
      "  const $v2 = g.parse.call(o, 1);",
      "  return [$v1, $v1, $v2, $v2];",
      "}",
      "",
    ].join("\n");
    const out = namedValues(code);
    expect(out).toContain("const $v1 = __yk0_next.call(it);");
    expect(out).toContain("const parsed = g.parse.call(o, 1);");
  });

  it("names a value whose word is a name it gives another", () => {
    const code = [
      "function f(self) {",
      "  const $v82 = self.readSeparator();",
      "  const $v65 = undefined === $v82;",
      "  return [$v82, $v82, $v65, $v65];",
      "}",
      "",
    ].join("\n");
    const out = namedValues(code);
    expect(out).toContain("const separator = self.readSeparator();");
    expect(out).toContain("const noSeparator = undefined === separator;");
  });

  it("leaves a cell and a copy of a name: neither has a word of its own", () => {
    const code = [
      "function f(attempt, onAbort, on) {",
      "  const $v21_c4 = attempt;",
      "  const $v99 = onAbort;",
      "  return [$v21_c4, $v21_c4, on($v99), on($v99)];",
      "}",
      "",
    ].join("\n");
    expect(namedValues(code)).toBe(code);
  });

  it("changes no graph: the readable text lifts back", () => {
    const source =
      "function f(a: any): any { const k = a.kind; if (a.kind === 1) return a.kind; return 0; }";
    const graph = liftAtom(source);
    const text = readableText(emitTypeScript(graph), "f.ts", [{ name: "f", graph }], false);
    expect(graphIdentity(liftAtom(text))).toBe(graphIdentity(graph));
  });
});
