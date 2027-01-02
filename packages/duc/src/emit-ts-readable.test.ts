// SPDX-License-Identifier: Apache-2.0
// The TypeScript a user receives (#2348, the steward 12-25 19:45 on #1667): one function writes it
// for `yakcc emit` and for `yakcc_get_module`, single-use values where they are used, and it lifts
// back to the stored graph.
import { describe, expect, it } from "vitest";
import { undoNegatedBranches } from "./branch-negation.js";
import { graphIdentity } from "./canonical.js";
import type { StoredFunction } from "./emit-ts-inline.js";
import {
  type StrictReport,
  declarationsIndented,
  exportedInPlace,
  genericsImplemented,
  markersOmitted,
  markersRestored,
  readableText,
} from "./emit-ts-readable.js";
import { StrictTypeScriptError, strictTypeScript } from "./emit-ts-strict.js";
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

  it("writes a definition its module binds with the returns its try was lifted from (semver-ts's parse, #1667)", () => {
    const parse =
      "function parse(ver, throwErrors) { try { return parseThrow(ver); } catch (err) { if (!throwErrors) { return null; } throw err; } }";
    const g = liftAtom(parse);
    const emitted = emitTypeScript(g, undefined, { name: "parse", tryStatements: true });
    expect(emitted).not.toContain("return parseThrow(");
    const text = readableText(emitted, "f.ts", [{ name: "parse", graph: g, bound: true }], false);
    expect(text).toContain("return parseThrow(");
    expect(text).not.toMatch(/\[1, /);
    expect(graphIdentity(liftAtom(text))).toBe(graphIdentity(g));
  });
});

describe("readableText, a module statement's try checked against its stored statement (semver-ts's clean, #1667)", () => {
  // semver-ts's `parse`, a statement of its module stored as its statements, as the emitter writes
  // it in `clean`'s file: each block's completion written to the try's result.
  const emitted = `const parse = (ver, optionsOrLoose, throwErrors) => {
  let $n0_v13$;
  try {
    const $n0_n9_v3 = parseThrow(ver, optionsOrLoose);
    const $n0_n9_v4 = [1, $n0_n9_v3];
    $n0_v13$ = $n0_n9_v4;
  } catch (err) {
    let $n0_n5_v7$ = undefined;
    if (throwErrors) {
      throw err;
    } else {
      const $n0_n5_v6 = [1, null];
      $n0_n5_v7$ = $n0_n5_v6;
    }
    const $n0_n5_v7 = $n0_n5_v7$;
    $n0_v13$ = $n0_n5_v7;
  }
  const $n0_v13 = $n0_v13$;
  const $n0_v8 = $n0_v13[0];
  const $n0_v7 = 1 === $n0_v8;
  let $n0_v11$ = undefined;
  if ($n0_v7) {
    const $n0_v10 = $n0_v13[1];
    $n0_v11$ = $n0_v10;
  }
  const $n0_v11 = $n0_v11$;
  return $n0_v11;
};
`;
  // The statement as the shave stores it: read alone, as a statement is (unitGraph).
  const statement = (source: string) => undoNegatedBranches(liftAtom(`${source}\nvoid 0;`)).graph;
  const withStatements = (graph: ReturnType<typeof statement>) =>
    Object.assign([] as StoredFunction[], { statements: [{ name: "parse", graph }] });
  const source =
    "const parse = (ver, optionsOrLoose, throwErrors) => { try { return parseThrow(ver, optionsOrLoose); } catch (err) { if (throwErrors) { throw err; } else { return null; } } };";

  it("writes it with its returns where that lifts to the stored statement", () => {
    const text = readableText(emitted, "f.ts", withStatements(statement(source)), false);
    expect(text).toContain("return parseThrow(ver, optionsOrLoose);");
    expect(text).not.toMatch(/\[1, /);
  });

  it("refuses it where the stored statement is another graph (its catch returns undefined)", () => {
    const other = source.replace("return null;", "return undefined;");
    const text = readableText(emitted, "f.ts", withStatements(statement(other)), false);
    expect(text).not.toContain("return parseThrow(");
  });

  it("leaves it as before where no statement is stored", () => {
    expect(readableText(emitted, "f.ts", [], false)).not.toContain("return parseThrow(");
  });
});

describe("readableText with strict, a join the checker cannot type (#2348, item 1)", () => {
  // A join's value given back to a typed parameter (updatesOnName) may not be of its type: here
  // `$v5$` is `number | undefined`, which `d: number` refuses, where the copy `let $v4$ = d` was a
  // `let` the checker declares `any` (@nodii/retry's `applyJitter`, in the emitter's form).
  const text = `function f(d: number, s: string, max: number): number {
  let $v4$ = d;
  if (s !== "none") {
    let $v5$ = undefined;
    if (s === "late") {
      const $v7 = d * 3;
      $v5$ = Math.min(max, $v7);
    }
    $v4$ = $v5$;
  }
  return $v4$;
}
`;
  const stored = [{ name: "f", graph: liftAtom(text) }];

  it("writes the update on the parameter where nothing is checked", () => {
    expect(readableText(text, "f.ts", stored, false)).toMatch(/^\s*d = \$v5\$;$/m);
  });

  it("with strict, writes the text without the joins rewritten, the rest readable, and it lifts back", () => {
    const typed = readableText(text, "f.ts", stored, true);
    expect(typed).not.toMatch(/^\s*d = /m);
    expect(typed).toContain("$v4$");
    expect(typed).toContain("Math.min(max, d * 3)");
  });
});

describe("exportedInPlace (#2348, the steward 12-26 13:20)", () => {
  it("writes each exported root export where it is declared, and leaves the rest", () => {
    const text = [
      "function helper(x) {",
      "  return x + 1;",
      "}",
      "function parse(s) {",
      "  return helper(Number(s));",
      "}",
      "const $format = (n) => String(n);",
      "async function* walk() {}",
      "export { parse, $format, walk, missing };",
      "",
    ].join("\n");
    const out = exportedInPlace(text);
    expect(out).toContain("function helper(x) {");
    expect(out).not.toContain("export function helper");
    expect(out).toContain("export function parse(s) {");
    expect(out).toContain("export const $format = (n) => String(n);");
    expect(out).toContain("export async function* walk() {}");
    expect(out).toContain("export { missing };");
    expect(exportedInPlace(out)).toBe(out);
  });

  it("exports each overload signature with the implementation (TS2383)", () => {
    const text = [
      "function v6ToV1(uuid: string): string;",
      "function v6ToV1(uuid: Uint8Array): Uint8Array;",
      "function v6ToV1(uuid: string | Uint8Array): string | Uint8Array {",
      "  return uuid;",
      "}",
      "export { v6ToV1 };",
      "",
    ].join("\n");
    expect(exportedInPlace(text)).toBe(
      [
        "export function v6ToV1(uuid: string): string;",
        "export function v6ToV1(uuid: Uint8Array): Uint8Array;",
        "export function v6ToV1(uuid: string | Uint8Array): string | Uint8Array {",
        "  return uuid;",
        "}",
        "",
      ].join("\n"),
    );
  });
});

describe("markersOmitted: the shave's statement marker leaves the text (the steward, #1667 12-27 08:45)", () => {
  // As the emitter writes magic-bytes.js' toHex.js: each function-bound const after its marker.
  const raw = [
    "void 0;",
    "const hex = (num: any) => {",
    "  return new Number(num).toString(16).toLowerCase();",
    "};",
    "void 0;",
    "const toHex = (num: number): string => {",
    "  return `0x${hex(num)}`;",
    "};",
    "export { toHex };",
    "",
  ].join("\n");

  it("omits each marker before a binding the emitter's text marks, and the undo puts every one back", () => {
    const out = markersOmitted(raw, raw);
    expect(out).not.toMatch(/void 0;/);
    expect(out).toContain("const hex = (num: any) => {");
    expect(
      markersRestored(
        out,
        new Map([
          ["before:hex", 1],
          ["before:toHex", 1],
        ]),
      ),
    ).toBe(raw);
  });

  it("keeps a marker the emitter's text does not have before that binding", () => {
    const unmarked = raw.replace("void 0;\nconst toHex", "const toHex");
    const out = markersOmitted(raw, unmarked);
    expect(out).toContain("void 0;\nconst toHex");
    expect(out).not.toContain("void 0;\nconst hex");
  });

  it("keeps the text whole where the undo would not give it back", () => {
    // `hex` bound again later without a marker: the undo would put one before it too.
    const twice = `${raw}const hex = () => "";\n`;
    expect(markersOmitted(twice, raw)).toBe(twice);
    // `hex3` is marked in the text but not in the emitter's: its marker stays.
    const extra = raw.replace(
      "export { toHex };",
      "void 0;\nconst hex3 = () => 1;\nexport { toHex };",
    );
    const out = markersOmitted(extra, raw);
    expect(out).toContain("void 0;\nconst hex3");
    expect(out).not.toContain("void 0;\nconst hex =");
  });

  it("omits a marker left after a root written where its statement was, and the undo puts it back (#1667, cidr-regex's v4)", () => {
    // The root `v4` is its function with no marker before it; its statement's marker follows it,
    // then `v6`'s own marker.
    const root = [
      "function regexFor(f: number, o: object) {",
      "  return new RegExp(String(f), String(o));",
      "}",
      "const v4 = (opts = {}): RegExp => {",
      "  return regexFor(0, opts);",
      "};",
      "void 0;",
      "void 0;",
      "const v6 = (opts = {}) => {",
      "  return regexFor(1, opts);",
      "};",
      "export { v4 };",
      "",
    ].join("\n");
    const out = markersOmitted(root, root);
    expect(out).not.toMatch(/void 0;/);
    expect(out).toContain("};\nconst v6 = (opts = {}) => {");
    expect(markersRestored(out, new Map([["before:v6", 2]]))).toBe(root);
    // At the end of the file (typescript-slugify's `slugify`).
    const last = "const slugify = (s: string): string => {\n  return s.trim();\n};\nvoid 0;\n";
    expect(markersOmitted(last, last)).toBe(
      "const slugify = (s: string): string => {\n  return s.trim();\n};\n",
    );
  });

  it("keeps a marker after a binding where the emitter's text has it before, or has none", () => {
    const after = "const f = () => 1;\nvoid 0;\n";
    expect(markersOmitted(after, "void 0;\nconst f = () => 1;\n")).toBe(after);
    expect(markersOmitted(after, "const f = () => 1;\n")).toBe(after);
  });

  it("omits a marker before any binding the emitter's text marks (#1667, react-native-uuid's REGEX)", () => {
    const other = "void 0;\nconst n = 1;\nvoid 0;\nconst f = () => n;\n";
    expect(markersOmitted(other, other)).toBe("const n = 1;\nconst f = () => n;\n");
    // The emitter's `let REGEX; { … }`, written `const REGEX = …`.
    const raw = "const w = () => 1;\nvoid 0;\nlet R;\n{\n  R = /a/;\n}\n";
    const text = "const w = () => 1;\nvoid 0;\nconst R = /a/;\n";
    expect(markersOmitted(text, raw)).toBe("const w = () => 1;\nconst R = /a/;\n");
  });

  it("leaves `void 0;` that marks no binding", () => {
    const other = "void 0;\nf();\n";
    expect(markersOmitted(other, other)).toBe(other);
  });
});

describe("genericsImplemented: a generic export the checker cannot prove (#2348, the miss on #2763)", () => {
  // parse-ms's shape: the body builds the result from a value of the bound, not of `T`.
  const text = [
    "type Parts<T extends number | bigint = number> = { whole: T; };",
    "function wholeNumber(n: number) {",
    "  return { whole: Math.trunc(n) };",
    "}",
    "function parse<T extends number | bigint>(value: T, label?: string): Parts<T> {",
    '  if ("number" === typeof value) {',
    "    return wholeNumber(value);",
    "  }",
    '  throw new TypeError("not a number");',
    "}",
    "export { parse };",
    "",
  ].join("\n");

  it("writes the declared signature as an overload over an implementation typed as the contract is", () => {
    const out = genericsImplemented(text);
    expect(out).toContain(
      "function parse<T extends number | bigint>(value: T, label?: string): Parts<T>;\n" +
        "function parse(value: unknown, label?: unknown): unknown {\n",
    );
    expect(() => strictTypeScript(text)).toThrow(StrictTypeScriptError);
    expect(() => strictTypeScript(out)).not.toThrow();
  });

  it("leaves a function with no type parameters, one not exported, one with a default, one already overloaded", () => {
    for (const other of [
      "function f(x: number): number {\n  return x;\n}\nexport { f };\n",
      "function g<T>(x: T): T {\n  return x;\n}\n",
      "function h<T>(x: T, n = 1): T {\n  return x;\n}\nexport { h };\n",
      "function k<T>(x: T): T;\nfunction k(x: unknown): unknown {\n  return x;\n}\nexport { k };\n",
    ])
      expect(genericsImplemented(other)).toBe(other);
  });
});

// @nodii/retry's applyJitter as the emitter writes it: a `switch` over a union, each case
// returning, the last test a join of `undefined` for the value no case takes.
const applyJitterText = `type JitterStrategy = "none" | "full" | "equal" | "decorrelated" | {
    kind: "proportional";
    pct: number;
};
type RandomFn = () => number;

function applyJitter(d: number, strategy: JitterStrategy, random: RandomFn, ctx: { baseDelayMs: number; maxDelayMs: number; previousDelayMs: number; }): number {
  const $v26 = typeof strategy;
  const $v17 = "object" === $v26;
  let $v7$;
  if ($v17) {
    const $v12 = strategy.pct;
    const $v47 = random();
    const $v32 = $v47 * 2;
    const $v8 = $v32 - 1;
    const $v6 = $v12 * $v8;
    const $v25 = 1 + $v6;
    const $v28 = d * $v25;
    $v7$ = $v28;
  } else {
    const $v13 = strategy === "none";
    let $v4$ = d;
    if ($v13) {
    } else {
      const $v18 = strategy === "full";
      let $v15$;
      if ($v18) {
        const $v45 = random();
        const $v41 = $v45 * d;
        $v15$ = $v41;
      } else {
        const $v19 = strategy === "equal";
        let $v27$;
        if ($v19) {
          const $v5 = d / 2;
          const $v29 = random();
          const $v21 = d / 2;
          const $v43 = $v29 * $v21;
          const $v33 = $v5 + $v43;
          $v27$ = $v33;
        } else {
          const $v49 = strategy === "decorrelated";
          let $v30$ = undefined;
          if ($v49) {
            const lo = ctx.baseDelayMs;
            const $v52 = ctx.previousDelayMs;
            const hi = $v52 * 3;
            const span = hi - lo;
            const $v10 = span > 0;
            const v = $v10 ? (lo + (random() * span)) : lo;
            const $v20 = ctx.maxDelayMs;
            const $v24 = Math.min($v20, v);
            $v30$ = $v24;
          }
          const $v30 = $v30$;
          $v27$ = $v30;
        }
        const $v27 = $v27$;
        $v15$ = $v27;
      }
      const $v15 = $v15$;
      $v4$ = $v15;
    }
    const $v4 = $v4$;
    $v7$ = $v4;
  }
  const $v7 = $v7$;
  return $v7;
}
export { applyJitter };
`;

describe("a strict fallback is said (the steward, #1667 12-28 19:45)", () => {
  // A function declared to return a number whose tests on a string do not take every string, as
  // a JavaScript source's declaration can say (`f("c")` returns undefined): its readable text,
  // `switch (s) { case "a": return d; case "b": return d * 2; }`, falls off the end, which
  // `tsc --strict` refuses (TS2366), so the text without its joins, `any` on the join, is the one
  // written: a fallback.
  const text = `export function f(d: number, s: string): number {
  let $v4$ = d;
  if (s === "a") {
  } else {
    let $v30$ = undefined;
    if (s === "b") {
      $v30$ = d * 2;
    }
    $v4$ = $v30$;
  }
  return $v4$;
}
`;
  const code = text;

  it("where the readable text is refused, the report says why", () => {
    const report: StrictReport = {};
    readableText(text, "f.ts", [{ name: "f", graph: liftAtom(code) }], true, report);
    expect(report.fallback).toMatch(
      /^tsc --strict refuses the emitted text: TS2366 at \d+: Function lacks ending return statement/,
    );
  });

  it("where it is typed, the report says nothing", () => {
    const ok =
      "export function g(s: string): string { const $v1 = s.trim(); return $v1.toUpperCase(); }";
    const report: StrictReport = {};
    readableText(ok, "g.ts", [{ name: "g", graph: liftAtom(ok) }], true, report);
    expect(report).toEqual({});
  });
});

describe("an exhaustive switch is written as one (#2348, @nodii/retry's applyJitter)", () => {
  const code = applyJitterText.slice(applyJitterText.indexOf("function applyJitter"));
  const stored = [{ name: "applyJitter", graph: liftAtom(code) }];

  it("the run of tests on the strategy is its switch, with nothing after it", () => {
    const out = readableText(applyJitterText, "j.ts", stored, false);
    expect(out).toContain(
      '  switch (strategy) {\n    case "none":\n      return d;\n    case "full":\n      return random() * d;',
    );
    expect(out).toContain("      return Math.min(ctx.maxDelayMs, v);\n    }\n  }\n}");
    expect(out).not.toMatch(/\$v\d+\$/);
  });

  it("which tsc --strict types, so the strict text is the readable one", () => {
    const report: StrictReport = {};
    const out = readableText(applyJitterText, "j.ts", stored, true, report);
    expect(report).toEqual({});
    expect(out).toContain("switch (strategy)");
    expect(out.slice(out.indexOf("function applyJitter"))).not.toContain("any");
  });
});

describe("a value read in another's statement moves after its reader (#2348, parse-ms's parseNumber)", () => {
  // The object's calls run in the order written. `$v4`'s `Math.trunc` is the last of them and
  // reads `$v1`, so it can move into the object only before `$v1` moves into it, and `$v2` and
  // `$v3` only beside it: each was refused alone, and a refused move used to stay refused.
  const text = `export function parts(ms: number, t: number): { minutes: number; seconds: number; micro: number } {
  const $v1 = t / 1000;
  const $v2 = Math.trunc(ms / 60000);
  const $v3 = Math.trunc(ms % 60000 / 1000);
  const $v4 = Math.trunc($v1);
  return ({ minutes: $v2, seconds: $v3, micro: $v4 });
}
`;
  it("every value is written where the object reads it", () => {
    expect(readableText(text, "p.ts", [{ name: "parts", graph: liftAtom(text) }], false)).toContain(
      "return ({ minutes: Math.trunc(ms / 60000), seconds: Math.trunc(ms % 60000 / 1000), micro: Math.trunc(t / 1000) });",
    );
  });
});

describe("a value a short circuit narrows is read where the test narrows it (#2348, B29's isDigit)", () => {
  // `ch !== undefined && ch >= "0" && ch <= "9"`: the lift evaluates the two comparisons before
  // the test, as values, so the emitter writes them first, where `ch` is not narrowed and
  // `tsc --strict` refuses `ch >= "0"` (TS18048). Each is moved back to the side of the `&&`
  // that reads it, which lifts to the same graph.
  const text = `export function isDigit(ch: string | undefined): boolean {
  const $v2 = ch >= "0";
  const $v5 = ch <= "9";
  return (undefined !== ch) && $v2 && $v5;
}
`;
  const stored = [{ name: "isDigit", graph: liftAtom(text) }];

  it("the comparisons are written in the test", () => {
    expect(readableText(text, "d.ts", stored, false)).toContain(
      'return (undefined !== ch) && (ch >= "0") && (ch <= "9");',
    );
  });

  it("which tsc --strict types", () => {
    const report: StrictReport = {};
    readableText(text, "d.ts", stored, true, report);
    expect(report).toEqual({});
  });

  it("`void 0` is moved under it too (diff's `tokenize`)", () => {
    const v = `export function f(a: number | null | undefined): number {
  const $v1 = void 0;
  const $v2 = a !== $v1;
  return ((a !== null) && $v2) ? a : Infinity;
}
`;
    expect(readableText(v, "v.ts", [{ name: "f", graph: liftAtom(v) }], false)).toContain(
      "return ((a !== null) && (a !== (void 0))) ? a : Infinity;",
    );
  });

  it("a value that calls is not moved under the short circuit", () => {
    const calls = `export function f(s: string | undefined, g: (x: string | undefined) => boolean): boolean {
  const $v2 = g(s);
  return (undefined !== s) && $v2;
}
`;
    // Named once the passes leave it (#1667), and still made before the test.
    const out = readableText(calls, "f.ts", [{ name: "f", graph: liftAtom(calls) }], false);
    expect(out).toContain("const gResult = g(s);");
    expect(out).toContain("return (undefined !== s) && gResult;");
  });
});

describe("declarationsIndented (#2348, lane:c's edge 8 of 12-29)", () => {
  it("writes a namespace's members two spaces in under a declaration at column 0 (bytes' BytesOptions)", () => {
    const given = [
      'type Unit = `${"k" | "m"}b`;',
      "interface BytesOptions {",
      "        /**",
      "         * Number of decimal places to include.",
      "         */",
      "        decimalPlaces?: number | undefined;",
      "        unit?: Unit | undefined;",
      "    }",
    ].join("\n");
    expect(declarationsIndented(given)).toBe(
      [
        'type Unit = `${"k" | "m"}b`;',
        "interface BytesOptions {",
        "  /**",
        "   * Number of decimal places to include.",
        "   */",
        "  decimalPlaces?: number | undefined;",
        "  unit?: Unit | undefined;",
        "}",
      ].join("\n"),
    );
  });

  it("writes tabs and nested members a level each, and leaves two-space text and a multi-line template alone", () => {
    const tabs = "interface O {\n\tsize?: 32 | 64;\n\tinner: {\n\t\tk: string;\n\t};\n}";
    expect(declarationsIndented(tabs)).toBe(
      "interface O {\n  size?: 32 | 64;\n  inner: {\n    k: string;\n  };\n}",
    );
    const two = "interface O {\n  a: number;\n}";
    expect(declarationsIndented(two)).toBe(two);
    const template = "type T = `a\n        b`;\ninterface O {\n    a: T;\n}";
    expect(declarationsIndented(template)).toBe(
      "type T = `a\n        b`;\ninterface O {\n  a: T;\n}",
    );
  });
});

describe("readableText in a constructor (#2348: route-pattern's MatcherResourceError)", () => {
  const source = `function f(details: { limit: string; actual: number; maximum: number }) {
  class E extends Error {
    details: unknown;
    constructor(d: { limit: string; actual: number; maximum: number }) {
      super(\`\${d.limit} exceeded: \${d.actual} > \${d.maximum}\`);
      this.name = "E";
      this.details = d;
    }
  }
  return new E(details);
}`;
  const graph = liftAtom(source);
  const raw = emitTypeScript(graph);

  it("writes the reads before super(..) into it, and `this` for super(..)'s value", () => {
    // The emitter's text holds each read, and `this` as super(..)'s value, in a name.
    expect(raw).toMatch(/const \$n\d+_v\d+ = super\(/);
    const text = readableText(raw, "f.ts", [{ name: "f", graph }], false);
    // (The parameter keeps the emitter's name: no source names are given here.)
    expect(text).not.toMatch(/const \$n\d+_v\d+|let \$n\d+_v\d+/);
    expect(text).toMatch(
      /super\(`\$\{(\$n\d+_v\d+)\.limit\} exceeded: \$\{\1\.actual\} > \$\{\1\.maximum\}`\);/,
    );
    expect(text).toContain('this.name = "E";');
    expect(graphIdentity(liftAtom(text))).toBe(graphIdentity(graph));
  });

  it("keeps the name where `this` would not be the constructor's", () => {
    const inner = `function f(d: { n: string }) {
  class E extends Error {
    g: () => unknown;
    constructor(e: { n: string }) {
      super(e.n);
      const self = this;
      this.g = function () { return self; };
    }
  }
  return new E(d).g();
}`;
    const g = liftAtom(inner);
    const text = readableText(emitTypeScript(g), "f.ts", [{ name: "f", graph: g }], false);
    expect(graphIdentity(liftAtom(text))).toBe(graphIdentity(g));
    // The function's `this` is not the constructor's: the value it reads is never written `this`.
    expect(text).not.toMatch(/function \(\) \{\s*return this;/);
  });
});
