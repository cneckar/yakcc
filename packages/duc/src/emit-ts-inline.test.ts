// SPDX-License-Identifier: Apache-2.0
// Single-use values written where they are used (#2348): the text lifts to the same graph and
// computes the same, and a value is not moved where moving it would change what runs.
import { Project, ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { EMIT_CASES } from "./__fixtures__/emit-cases.js";
import { runnable } from "./__fixtures__/runnable.js";
import { undoNegatedBranches } from "./branch-negation.js";
import { byMeaning } from "./by-meaning.js";
import { graphIdentity } from "./canonical.js";
import {
  constAtLoad,
  emptyThenArms,
  guarded,
  inlineSingleUse,
  liftBack,
  parameterPatterns,
  statementsLiftBack,
  valuesWrittenIn,
} from "./emit-ts-inline.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

function run(code: string, args: readonly unknown[]): unknown {
  const fn = new Function(`${runnable(code)}; return f;`)() as (...a: unknown[]) => unknown;
  return fn(...args);
}

function runSource(source: string, args: readonly unknown[]): unknown {
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  return run(js, args);
}

/**
 * The emitted text of `source`, inlined; checked to lift to the same graph as the source once
 * rewrite N (a branch with an empty arm written on `!c`) is undone in both.
 */
function inlined(source: string): string {
  const g = liftAtom(source);
  const code = inlineSingleUse(emitTypeScript(g));
  const back = (x: string) => graphIdentity(undoNegatedBranches(liftAtom(x)).graph);
  expect(back(code), code).toBe(graphIdentity(undoNegatedBranches(g).graph));
  return code;
}

describe("single-use values written where they are used (#2348)", () => {
  for (const tc of EMIT_CASES) {
    it(`round-trips and computes the same: ${tc.name}`, () => {
      const code = inlined(tc.source);
      for (const args of tc.args)
        expect(run(code, structuredClone(args)), `${JSON.stringify(args)}\n${code}`).toEqual(
          runSource(tc.source, structuredClone(args)),
        );
    });
  }

  it("writes a regular expression of literal strings as its literal, and a chain of ifs as else if", () => {
    const source = [
      "export function f(s, n) {",
      "  const a = /\\B(?=(\\d{3})+(?!\\d))/g; const b = /a\\/b/i; const c = new RegExp('');",
      "  const out = [];",
      "  if (n === 1) { out.push(s.replace(a, ',')); } else if (n === 2) { out.push(b.test(s)); } else if (n === 3) { out.push(c.source); } else { out.push(/[/]/.test(s)); }",
      "  return out;",
      "}",
    ].join("\n");
    const g = liftAtom(source);
    const code = inlined(source);
    expect(code).toContain("/\\B(?=(\\d{3})+(?!\\d))/g");
    expect(code).toContain("/a\\/b/i");
    expect(code).toContain('new RegExp("")');
    expect(code).not.toMatch(/else \{\s*if/);
    expect(code.match(/\} else if \(/g)).toHaveLength(2);
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
    for (const args of [
      ["1234567", 1],
      ["xA/By", 2],
      ["z", 3],
      ["/", 4],
    ])
      expect(run(code, args), code).toEqual(runSource(source, args));
  });

  it("writes a conditional the source wrote with a call in an arm as one, the call still lazy", () => {
    // email-addresses' `stripPlusTag`: `i < 0 ? s : s.slice(0, i)`, once an if with an empty branch.
    const source =
      "export function f(s, o) { const i = s.indexOf('+'); const t = i < 0 ? s : s.slice(0, i); return [t, o.n > 0 ? o.g(o.n) : o.h()]; }";
    const g = liftAtom(source);
    for (const code of [emitTypeScript(g), inlined(source)]) {
      expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
      expect(code).not.toMatch(/\{\s*\}/);
      expect(code).toMatch(/ \? \$v0 : \(?\$v0\.slice\(0, /);
      const calls: string[] = [];
      const o = (n: number) => ({
        n,
        g: (x: number) => {
          calls.push(`g${x}`);
          return x;
        },
        h: () => {
          calls.push("h");
          return 0;
        },
      });
      expect(run(code, ["a+b", o(2)])).toEqual(["a", 2]);
      expect(run(code, ["ab", o(0)])).toEqual(["ab", 0]);
      expect(calls).toEqual(["g2", "h"]);
    }
  });

  it("writes a function used once where it is used, without `(0, ..)` where nothing names it", () => {
    const source = [
      "export function f(xs, o) {",
      "  o.n = 1;",
      "  const ys = xs.map(function (x) { return x + o.n; });",
      "  o.cb = (y) => y * 2;",
      "  return { ys, kept: (0, () => 3), list: [(z) => z] };",
      "}",
    ].join("\n");
    const g = liftAtom(source);
    const code = inlined(source);
    // The argument, the member's value and the array's element are written bare; the object's
    // entry would name it, so it keeps `(0, ..)`.
    expect(code).toMatch(/\.map\(function \(/);
    expect(code).toMatch(/\.cb = \(/);
    expect(code).toMatch(/\[\([$\w]+\) => \{/);
    expect(code.match(/\(0, /g)).toHaveLength(1);
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
    const outcome = (call: (args: readonly unknown[]) => unknown): unknown => {
      const o: { n?: number; cb?: (y: number) => number } = {};
      const r = call([[1, 2], o]) as {
        ys: number[];
        kept: () => number;
        list: ((z: number) => number)[];
      };
      return [r.ys, r.kept(), r.kept.name, r.list[0]?.(5), r.list[0]?.name, o.cb?.(4), o.cb?.name];
    };
    expect(
      outcome((a) => run(code, a)),
      code,
    ).toEqual(outcome((a) => runSource(source, a)));
  });

  it("writes a conditional with an object or array literal in an arm as one, with no empty branch", () => {
    // email-addresses' split: `i < 0 ? null : { local: s.slice(0, i), domain: s.slice(i + 1) }`.
    const source =
      "export function f(s) { const i = s.indexOf('@'); return i < 0 ? null : { local: s.slice(0, i), domain: s.slice(i + 1), at: [i] }; }";
    const g = liftAtom(source);
    const code = inlined(source);
    expect(code).not.toMatch(/\{\s*\}/);
    expect(code).toMatch(/ \? null : \(?\{ local: /);
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
    for (const s of ["a@b.c", "ab"]) expect(run(code, [s]), code).toEqual(runSource(source, [s]));
  });

  it("writes a literal bare, but where a member of a number is read or a sign meets a sign", () => {
    const source =
      "export function f(x) { const a = 3; const b = (2).toFixed(1); const c = 1.5.toFixed(2); return [a, b, c, - -x, x - -1, -(-1), 'k', null, true]; }";
    const g = liftAtom(source);
    for (const code of [emitTypeScript(g), inlined(source)]) {
      expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
      expect(code).not.toMatch(/= \((?:\d[\d.]*|"[^"]*"|null|true|false|undefined)\);/);
      expect(code).not.toMatch(/(?<![-+])--|\+\+/);
      expect(run(code, [4]), code).toEqual(runSource(source, [4]));
    }
    expect(inlined(source)).toContain("(2).toFixed(1)");
  });

  it("writes a chain of values as the one expression the source wrote", () => {
    const code = inlined("export function f(s) { return String(s).trim().length * 2; }");
    expect(code).not.toMatch(/const \$v/);
    expect(code).toContain("return String($v0).trim().length * 2;");
  });

  it("does not move a value past a call that runs before its use", () => {
    // `g()` runs between the two reads of `o.x`; moved, the first read would see g's write.
    const code = inlined("export function f(o, g) { const a = o.x; g(); return a + o.x; }");
    expect(run(code, [{ x: 1 }, () => {}])).toBe(2);
    const o = { x: 1 };
    expect(
      run(code, [
        o,
        () => {
          o.x = 5;
        },
      ]),
    ).toBe(6);
  });

  it("does not write a member read as a callee, which would pass its object as `this`", () => {
    const source = "export function f(o) { const m = o.m; return m(); }";
    const code = inlined(source);
    expect(code).not.toMatch(/o\.m\(\)/);
    const o = {
      m() {
        return this === undefined;
      },
    };
    expect(run(code, [o])).toBe(runSource(source, [o]));
  });

  it("does not write a value into the right of a short circuit, which may not run it", () => {
    const source = "export function f(a, g) { const v = g(); return a && v; }";
    const code = inlined(source);
    let calls = 0;
    run(code, [false, () => calls++]);
    expect(calls).toBe(1);
  });

  it("writes a fresh `[]` or `{}` in the right of a short circuit, where the source has it (@orcish/dag, #1667)", () => {
    for (const [source, args] of [
      [
        "export function f(m, k) { let n = 0; for (const w of (m.get(k) ?? [])) { n += w; } return n; }",
        [new Map([["a", [1, 2]]]), "b"],
      ],
      ["export function f(m, k) { return m.get(k) ?? {}; }", [new Map(), "a"]],
    ] as const) {
      const code = inlined(source);
      expect(code).not.toMatch(/const \$v\d+ = (\[\]|\{\});/);
      expect(run(code, args)).toEqual(runSource(source, args));
    }
  });

  it("runs the stages again on what they wrote: a copied update the joins leave is written as `i++` (remix's canonicalizeSimpleSegmentText, #1667)", () => {
    const source =
      "export function f(text, slash) { let result = ''; let start = 0; for (let i = 0; i <= text.length; i++) { if (i < text.length && text.charCodeAt(i) !== 46) continue; if (i > start) { const d = text.slice(start, i); if (d.indexOf('/') !== -1 || (slash && d.indexOf('%') !== -1)) { return null; } result += d; } if (i < text.length) result += '.'; start = i + 1; } return result; }";
    const code = inlined(source);
    expect(code).toMatch(/charCodeAt\((\$v\d+)\) !== 46\)\) \{\n\s*\1\+\+;/);
    for (const args of [
      ["a.b.c", false],
      ["a%2f.b", true],
      ["a/b.c", false],
      ["", false],
      ["..x", true],
    ])
      expect(run(code, args)).toEqual(runSource(source, args));
  });

  it("keeps a literal a short circuit reads as a name: written in, the lifter folds it", () => {
    inlined("function g() { let h = false; if (h && x) {} }");
  });

  it("writes a function only as an argument, where it takes no name", () => {
    const code = inlined("export function f(xs) { return xs.map((x) => x + 1); }");
    expect(code).toContain(".map(");
    expect(run(code, [[1, 2]])).toEqual([2, 3]);
  });

  it("writes a function called where it is made as the callee, `(() => ..)()` (#2348)", () => {
    for (const [source, args] of [
      ["export function f(b) { return (() => { return b + 1; })(); }", [2]],
      ["export function f(b) { return (function () { return typeof this; })(); }", [2]],
    ] as const) {
      const code = inlined(source);
      expect(code).not.toContain("(0, ");
      expect(run(code, args)).toEqual(runSource(source, args));
    }
  });

  it("writes a table, an object or array of literals, where it is used, past other statements", () => {
    const source =
      'export function f(b) { var m = [{ base: "A", letters: "xy" }, { base: "B", letters: "z" }]; b.push(1); var d = {}; for (var i = 0; i < m.length; i++) { d[m[i].letters] = m[i].base; } return d; }';
    const code = inlined(source);
    expect(code).toContain('[{ base: "A", letters: "xy" }, { base: "B", letters: "z" }]');
    expect(run(code, [[]])).toEqual(runSource(source, [[]]));
  });

  it("writes a table whose keys are written bare where it is used, inside another table too", () => {
    const code = [
      "let P;",
      "{",
      '  const $v1 = { k: "x", n: 1 };',
      '  const $v3 = { k: "z" };',
      '  const $v2 = [$v3, $v1, { k: "y" }];',
      "  P = $v2;",
      "}",
      "export function f() {",
      "  return P;",
      "}",
      "",
    ].join("\n");
    expect(inlineSingleUse(code)).toContain('P = [{ k: "z" }, { k: "x", n: 1 }, { k: "y" }];');
  });

  it("writes a store in a loop on the name, and leaves another block's value of the same emitter name (format 8, react-native-uuid's utils.js)", () => {
    const code = [
      "const a = [];",
      "const b = {};",
      "{",
      "  let i = 0;",
      "  for (; i < 3; i++) {",
      "    let $v15$ = a;",
      "    $v15$[i] = i;",
      "    const $v15 = $v15$;",
      "  }",
      "}",
      "{",
      "  let i = 0;",
      "  while (i < 3) {",
      "    const $v15 = a[i];",
      "    b[$v15] = i;",
      "    i++;",
      "  }",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out).toContain("    a[i] = i;");
    expect(out).not.toContain("const a = a[i]");
    expect(graphIdentity(liftAtom(out))).toBe(graphIdentity(liftAtom(code)));
  });

  it("writes an element's key and the left of its own level's operator without parentheses (item 8)", () => {
    const source =
      'function f(arr, offset, t) { return arr[offset + 0] + arr[offset + 1] + "-" + (t - 1 - 2) * 2 * 3; }';
    const g = liftAtom(source);
    const out = inlineSingleUse(emitTypeScript(g));
    expect(out).toContain("$v0[$v1 + 0]");
    expect(out).toContain('$v0[$v1 + 0] + $v0[$v1 + 1] + "-"');
    expect(out).toContain("($v2 - 1 - 2) * 2 * 3");
    expect(graphIdentity(liftAtom(out))).toBe(graphIdentity(g));
    const args = [[5, 6, 7], 1, 10];
    expect(run(out, args)).toBe(runSource(source, args));
  });

  it("writes a function named by its key only to bind that name as the function bound (item 8)", () => {
    const code = [
      'const validate = ({ "validate": (uuid) => {',
      '    return "string" === typeof uuid;',
      '  }})["validate"];',
      "let parse;",
      'parse = ({ "parse": function (s) {',
      "    return validate(s) ? s : null;",
      '  }})["parse"];',
      'const other = ({ named: (x) => x })["named"];',
      "export function f(s) {",
      "  return [parse(s), other(s)];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out).toContain("const validate = (uuid) => {");
    expect(out).toContain("parse = function (s) {");
    // Bound to another name, the key is what names it: kept.
    expect(out).toContain('({ named: (x) => x })["named"]');
    expect(run(out, ["a"])).toEqual(run(code, ["a"]));
  });

  it("does not write a table into a loop, which would make it each pass, nor where it is read twice", () => {
    expect(inlined("function f(b) { const x = { a: 1 }; for (const y of b) y.push(x); }")).toMatch(
      /const \$v\d+ = \{ a: 1 \};/,
    );
    expect(inlined("function f(b) { const x = { a: 1 }; b.push(x); return x; }")).toMatch(
      /const \$v\d+ = \{ a: 1 \};/,
    );
  });

  it("keeps `(0, ..)` for a function called and read, or assigned to a name", () => {
    expect(inlined("function f(b) { const a = (0, () => 1); return [a(), a]; }")).toContain("(0, ");
    expect(
      inlined(
        "function f(b) { let g; if (b) { g = (0, () => 1); } else { g = (0, () => 2); } return [g(), g]; }",
      ),
    ).toContain("(0, ");
  });
});

describe("joins written as returns and as updates to a name (#2348, the steward's 03:45 order, item 1)", () => {
  it("writes each block's copy of a name on the name, not the other block's copy (cidr-regex, format 8)", () => {
    // Version 8 writes each member store of a module's binding as a block of its own, each with
    // its own `let $v1$`. A copy's reads are those its declaration binds: renaming the first block's
    // must not rename the second block's declaration, which made `let cidrRegex = cidrRegex;`.
    const code = [
      "const regexFor = (a, o) => [a, o];",
      "const V46 = 1;",
      "const v4 = 2;",
      "const v6 = 3;",
      "const cidrRegex = (opts = {}) => {",
      "  return regexFor(V46, opts);",
      "};",
      "{",
      "  let $v1$ = cidrRegex;",
      "  $v1$.v4 = v4;",
      "}",
      "{",
      "  let $v1$ = cidrRegex;",
      "  $v1$.v6 = v6;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/let cidrRegex = cidrRegex/);
    expect(out, out).toContain("cidrRegex.v4 = v4;");
    expect(out, out).toContain("cidrRegex.v6 = v6;");
    // Nothing assigns the name: it stays `const`.
    expect(out, out).toContain("const cidrRegex = ");
    const tail = "\nreturn [cidrRegex.v4, cidrRegex.v6, cidrRegex()];";
    expect(new Function(`${out}${tail}`)()).toEqual(new Function(`${code}${tail}`)());
  });

  it("writes a returned join, and a copy into one, as the returns it joins", () => {
    const code = [
      "function f(result) {",
      "  let $v14$;",
      "  if (result.ok) {",
      "    $v14$ = 1;",
      "  } else {",
      "    let $v12$;",
      "    let $v13$;",
      "    if (result.issues?.length) {",
      "      $v13$ = { valid: false };",
      "    } else {",
      "      $v13$ = { valid: true, value: result.value };",
      "    }",
      "    $v12$ = $v13$;",
      "    $v14$ = $v12$;",
      "  }",
      "  return $v14$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out).not.toMatch(/\$v\d+/);
    expect(out).toContain("return { valid: false };");
    for (const r of [{ ok: true }, { issues: [1] }, { issues: [], value: 3 }])
      expect(run(out, [r])).toEqual(run(code, [r]));
  });

  it("writes the returns as a run of early returns, with no else after an arm that returns", () => {
    // lukeed/ms's `format`, in the emitter's form: the joins written as returns, and the source's
    // `if (abs < SEC) return …; if (abs < MIN) return …;` with no `else { if … }` left (the bar 0).
    const code = [
      "function f(abs) {",
      "  let $v1$;",
      "  if (abs < 1000) {",
      '    $v1$ = "ms";',
      "  } else {",
      "    let $v2$;",
      "    if (abs < 60000) {",
      '      $v2$ = "s";',
      "    } else {",
      '      $v2$ = "m";',
      "    }",
      "    $v1$ = $v2$;",
      "  }",
      "  return $v1$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out).not.toMatch(/else \{\s*if/);
    expect(out).not.toMatch(/\$v\d+/);
    expect(out).toContain('  if (abs < 60000) {\n    return "s";');
    for (const a of [5, 5000, 500000]) expect(run(out, [a])).toEqual(run(code, [a]));
  });

  it("keeps the else after an arm that leaves within a try, whose blocks' shape the try pass reads", () => {
    // The gate's emit-super-in-try: `if (x > 5) { throw …; } else { return 0; }` in a `try` lifts
    // apart from `if (x > 5) { throw …; } return 0;` there.
    const code = [
      "export function f(x) {",
      "  try {",
      "    if (x > 5) {",
      '      throw new Error("big");',
      "    } else {",
      "      return 0;",
      "    }",
      "  } catch (e) {",
      "    return x + 1;",
      "  }",
      "}",
      "",
    ].join("\n");
    expect(inlineSingleUse(code)).toContain("} else {\n      return 0;");
  });

  it("keeps a join the source named, and one read before its return", () => {
    const named = inlineSingleUse(
      'export function f(m) {\n  let unit;\n  if (m > 1) {\n    unit = "K";\n  } else {\n    unit = "B";\n  }\n  return unit;\n}\n',
    );
    expect(named).toContain('unit = "K";');
    const read = inlineSingleUse(
      "export function f(m) {\n  let $v1$;\n  if (m > 1) {\n    $v1$ = 2;\n  } else {\n    $v1$ = 3;\n  }\n  m.push($v1$);\n  return $v1$;\n}\n",
    );
    expect(read).toContain("$v1$ = 2;");
  });

  it("writes a chain of joins of literals as the else if chain the source had (bytes' format)", () => {
    const source = [
      "export function f(mag, wanted) {",
      "  const map = { kb: 1 << 10, mb: 1 << 20, gb: 1 << 30 };",
      "  var unit = wanted || '';",
      "  if (!unit || !map[unit.toLowerCase()]) {",
      "    if (mag >= map.gb) { unit = 'GB'; }",
      "    else if (mag >= map.mb) { unit = 'MB'; }",
      "    else if (mag >= map.kb) { unit = 'KB'; }",
      "    else { unit = 'B'; }",
      "  }",
      "  return unit + ':' + mag;",
      "}",
    ].join("\n");
    // Names come from the shave; here the joins keep theirs, and the ladder of literal defaults
    // under negated branches is gone.
    const code = inlined(source);
    expect(code, code).not.toMatch(/let \$v\d+\$ = "/);
    expect(code, code).not.toContain("!(");
    expect(code, code).toMatch(/\} else if \(\$v\d+ >= \$v\d+\.mb\) \{\n\s+\$v\d+\$ = "MB";/);
    for (const a of [
      [5, ""],
      [2048, ""],
      [3 << 20, "x"],
      [1 << 31, ""],
      [9, "kb"],
    ])
      expect(run(code, a)).toEqual(runSource(source, a));
  });

  it("writes a join that starts as a parameter as updates to the parameter", () => {
    const code = [
      "function f(what) {",
      "  let $v3$ = what;",
      "  if (what < 0) {",
      "    $v3$ = 4294967295 + what + 1;",
      "  }",
      '  return ("0000000" + $v3$.toString(16)).slice(-8);',
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out).not.toMatch(/\$v\d+/);
    expect(out).toContain("what = 4294967295 + what + 1;");
    for (const w of [-1, 0, 255]) expect(run(out, [w])).toEqual(run(code, [w]));
  });

  it("writes a join that starts as a const, read only before, as updates to it, now a let", () => {
    const code = [
      "function f(o, m) {",
      '  const unit = o || "";',
      "  let $v3$ = unit;",
      "  if (!unit) {",
      "    if (m > 1) {",
      '      $v3$ = "K";',
      "    } else {",
      '      $v3$ = "B";',
      "    }",
      "  }",
      '  return $v3$ + ":";',
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v\d+/);
    expect(out, out).toContain('let unit = o || "";');
    expect(out, out).toContain('unit = "K";');
    for (const a of [
      ["x", 0],
      ["", 2],
      ["", 0],
    ])
      expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a counter copied through a temporary as its update (diff's trailingWs)", () => {
    const code = [
      "function f(string) {",
      "  let $v16 = string.length - 1;",
      "  while (($v16 >= 0)) {",
      "    if (!string[$v16].match(/\\s/)) break;",
      "    let $v5$ = $v16;",
      "    $v5$--;",
      "    $v16 = $v5$;",
      "  }",
      "  return string.substring($v16 + 1);",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toContain("$v5$");
    // Format 8: the update, written back, is the loop's step (as the source's `for (…; i--)`).
    expect(out, out).toContain("for (; $v16 >= 0; $v16--) {");
    expect(graphIdentity(liftAtom(out)), out).toBe(graphIdentity(liftAtom(code)));
    for (const a of [["ab  "], ["  "], ["x"], [""]]) expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes an array copied each turn, stored to in one arm, as the array, and its element's update as one (diff's segment)", () => {
    const code = [
      "function f(items) {",
      // As the emitter writes it under format 8: a store rebinds no name, so the loop carries no
      // copy of the array (#2348).
      "  const parts = [];",
      "  for (const s of items) {",
      "    if (parts.length && /\\s/.test(parts[(parts.length - 1)]) && /\\s/.test(s)) {",
      "      const $v38 = parts.length - 1;",
      "      let $v8$ = parts[$v38];",
      "      $v8$ += s;",
      "      let $v14$ = parts;",
      "      $v14$[$v38] = $v8$;",
      "      const $v14 = $v14$;",
      "    } else {",
      "      parts.push(s);",
      "    }",
      "  }",
      "  return parts;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v(34|8|14)\$/);
    expect(out, out).toMatch(/parts\[[^\]]+\] \+= s;/);
    expect(graphIdentity(liftAtom(out)), out).toBe(graphIdentity(liftAtom(code)));
    const a = [["a", " ", " ", "b", " "]];
    expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a cell as its variable and a postfix update as one (@orcish/dag's tarjanSCC)", () => {
    const code = [
      "function f(xs) {",
      "  const $v10 = { value: 0 };",
      "  const out = [];",
      "  const enter = (v) => {",
      "    const i = -(-$v10.value);",
      "    let $n55_v9$ = i;",
      "    $n55_v9$++;",
      "    $v10.value = $n55_v9$;",
      "    out.push([v, i]);",
      "  };",
      "  for (const x of xs) {",
      "    enter(x);",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toContain("let $v10 = 0;");
    expect(out, out).toContain("const i = $v10++;");
    expect(out, out).not.toContain(".value");
    expect(run(out, [["a", "b"]])).toEqual(run(code, [["a", "b"]]));
  });

  it("writes a postfix update written back to its name first as one (crc32's `k--`)", () => {
    const code = [
      "function f(c) {",
      "  let $n2_v44$ = 8;",
      "  for (;;) {",
      "    const $n2_v43 = -(-$n2_v44$);",
      "    $n2_v44$ = $n2_v43;",
      "    $n2_v44$--;",
      "    if (!$n2_v43) break;",
      "    c = (c & 1) ? (3988292384 ^ (c >>> 1)) : (c >>> 1);",
      "  }",
      "  return [c, $n2_v44$];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toContain("if (!($n2_v44$--)) break;");
    expect(out, out).not.toContain("-(-");
    expect(run(out, [5])).toEqual(run(code, [5]));
  });

  it("writes a do-while the lift carried with a flag as one (@orcish/dag's recordSCC)", () => {
    const source =
      "function f(stack, root) { const scc = []; let w; do { w = stack.pop(); scc.push(w); } while (w !== root); return scc; }";
    const code = inlined(source);
    expect(code, code).toMatch(/do \{[\s\S]*\} while \(/);
    expect(code, code).not.toContain("= true;");
    const a = [[1, 2, 3, 4], 3];
    expect(run(code, structuredClone(a))).toEqual(runSource(source, structuredClone(a)));
  });

  it("writes a module's table of arithmetic on literals and calls in place (bytes' map)", () => {
    const code = [
      "let map;",
      "{",
      "  const $v1 = Math.pow(1024, 5);",
      "  const $v6 = 1 << 10;",
      "  const $v7 = Math.pow(1024, 4);",
      "  const $v13 = 1 << 20;",
      "  map = { b: 1, kb: $v6, mb: $v13, tb: $v7, pb: $v1 };",
      "}",
      "export function f(n) {",
      "  return n / map.kb;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v\d+/);
    expect(out, out).toContain(
      "kb: 1 << 10, mb: 1 << 20, tb: Math.pow(1024, 4), pb: Math.pow(1024, 5) }",
    );
  });

  it("moves a value's one use up to it where the use reads nothing else (bytes' thousandsSeparator)", () => {
    const code = [
      "function f(options) {",
      "  const $v68 = options && options.thousandsSeparator;",
      '  const unitSeparator = (options && options.unitSeparator) || "";',
      '  const thousandsSeparator = $v68 || "";',
      "  return [thousandsSeparator, unitSeparator];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v\d+/);
    expect(out, out).toContain(
      'const thousandsSeparator = (options && options.thousandsSeparator) || "";\n  const unitSeparator',
    );
    const a = [{ thousandsSeparator: ",", unitSeparator: " " }];
    expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a store through a copy nothing else reads to the name, in a loop too (react-native-uuid's byteToHex)", () => {
    const code = [
      "const _byteToHex = [];",
      "const _hexToByte = {};",
      "{",
      "  for (let i = 0; i < 256; i++) {",
      "    const $v7 = (256 + i).toString(16).slice(1);",
      "    let $v23$ = _byteToHex;",
      "    $v23$[i] = $v7;",
      "    const $v18 = _byteToHex[i];",
      "    let $v20$ = _hexToByte;",
      "    $v20$[$v18] = i;",
      "  }",
      "}",
      "export function f(b) {",
      "  return _byteToHex[b] + _hexToByte.ff;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v(23|20)\$/);
    expect(out, out).toMatch(/_byteToHex\[i\] = [^;]+;\n\s+_hexToByte\[_byteToHex\[i\]\] = i;/);
  });

  it("writes a short circuit the emitter wrote as a join as one (ini-simple-parser's inferNumber)", () => {
    const code = [
      "function f(value) {",
      "  const firstChar = value.charCodeAt(0);",
      "  const $n0_v29 = (firstChar !== 43) && (firstChar !== 45) && (46 !== firstChar);",
      "  let $n0_v5$ = $n0_v29;",
      "  if ($n0_v29) {",
      "    $n0_v5$ = (firstChar < 48) || (firstChar > 57);",
      "  }",
      "  if ($n0_v5$) {",
      "    return value;",
      "  }",
      "  return Number(value);",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$n0_v29|let \$n0_v5\$/);
    expect(out, out).toContain("&& ((firstChar < 48) || (firstChar > 57))");
    for (const a of [["+1"], ["x"], ["7"], [".5"]]) expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a nullish select as the operator, and the values before it follow (email-validator's kickbox record)", () => {
    const code = [
      "function domainPart(a) {",
      "  return a ? a.slice(1) : null;",
      "}",
      "export function f(answer) {",
      "  const $v7 = answer.result;",
      "  const $v15 = answer.reason;",
      "  const $v6 = answer.role;",
      "  const domain = answer.domain;",
      "  return ({ result: $v7 ?? null, reason: $v15 ?? null, role: true === $v6, domain: (domain == null) ? domainPart(answer.email) : domain });",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v\d/);
    expect(out, out).toContain("domain ?? domainPart(answer.email)");
    for (const a of [
      { result: 1, domain: "xy", email: "ab" },
      { reason: 2, role: true, email: "cd" },
    ])
      expect(run(out, [a])).toEqual(run(code, [a]));
  });

  it("writes a read guarded by a nullish select as an optional chain", () => {
    const code = [
      "export function f(o) {",
      "  const d = o.d;",
      "  return [(d == null) ? undefined : d.length, (d == null) ? undefined : d.slice(1)];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    // `.length` the lift reads apart from a member read: that select stays.
    expect(out, out).toContain("d?.slice(1)");
    for (const a of [{ d: "xy" }, {}]) expect(run(out, [a])).toEqual(run(code, [a]));
  });

  it("writes a value read again where it is first read, so the values before it go in with it (uuid's parse)", () => {
    const code = [
      "export function f(uuid) {",
      "  const v = parseInt(uuid.slice(0, 8), 16);",
      "  const $v25 = v >>> 24;",
      "  const $v65 = (v >>> 16) & 255;",
      "  const parsed = parseInt(uuid.slice(9, 13), 16);",
      "  const $v58 = parsed >>> 8;",
      "  return [$v25, $v65, $v58, parsed & 255];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v\d/);
    expect(out, out).toContain("(parsed = parseInt(uuid.slice(9, 13), 16)) >>> 8, parsed & 255");
    for (const a of [["12345678-9abc"], ["ffffffff-0000"]])
      expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a copy's update on the name in the file's own statements too (uuid's byteToHex loop)", () => {
    const code = [
      "const byteToHex = [];",
      "{",
      "  let i = 0;",
      "  while (i < 256) {",
      "    const $v2 = (256 + i).toString(16).slice(1);",
      "    byteToHex.push($v2);",
      "    let $v19$ = i;",
      "    ++$v19$;",
      "    i = $v19$;",
      "  }",
      "}",
      "export function f(b) {",
      "  return byteToHex[b];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v19\$/);
    expect(out, out).toMatch(/\+\+i;|i\+\+;/);
    for (const a of [[0], [255]]) expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes cidr-regex's cache read as the source's `let re`: a value tested where a join starts, a join named by its copy, one that takes one name's value", () => {
    const code = [
      "const cache = new Array(4);",
      "export function f(index, exact) {",
      "  const $v46 = cache[index];",
      "  let $v26$ = $v46;",
      "  if (!$v46) {",
      '    const re = new RegExp(exact ? "^a$" : "a", "g");',
      "    cache[index] = re;",
      "    $v26$ = re;",
      "  }",
      "  let $v21$ = $v26$;",
      "  if (!exact) {",
      "    $v26$.lastIndex = 0;",
      "    $v21$ = $v26$;",
      "  }",
      "  return $v21$.source;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v\d/);
    expect(out, out).toContain("let re = cache[index];");
    expect(out, out).toContain("if (!re) {");
    for (const a of [
      [0, true],
      [1, false],
    ])
      expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a select the function first makes of a `= undefined` parameter as its default (fnv1a's h = hash.BASE)", () => {
    const code = [
      "function f(s, h = undefined) {",
      "  const $v35 = (undefined === h) ? f.BASE : h;",
      "  const l = s.length;",
      "  let $v24 = $v35;",
      "  for (let i = 0; i < l; i++) {",
      "    const $v9 = s.charCodeAt(i);",
      "    $v24 ^= $v9;",
      "  }",
      "  return $v24 >>> 0;",
      "}",
      "f.BASE = 7;",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toMatch(/function f\(s, h = f\.BASE\)/);
    // A compound assignment evaluates its value each time: the value is written in.
    expect(out, out).toMatch(/\bh \^= s\.charCodeAt\(i\);/);
    expect(out, out).not.toMatch(/\$v(35|24|9)\b/);
    const runF = (t: string, a: unknown[]) => new Function(`${t}; return f;`)()(...a) as unknown;
    for (const a of [["abc"], ["abc", 3], [""]]) expect(runF(out, a)).toEqual(runF(code, a));
  });

  it("keeps a select of a parameter that something else reads, and a select that is not first", () => {
    const reread = [
      "function f(s, h = undefined) {",
      "  const $v35 = (undefined === h) ? f.BASE : h;",
      "  return [$v35, h];",
      "}",
      "",
    ].join("\n");
    expect(inlineSingleUse(reread)).toMatch(/h = undefined/);
    const later = [
      "function f(s, h = undefined) {",
      "  g(s);",
      "  const $v35 = (undefined === h) ? f.BASE : h;",
      "  return $v35;",
      "}",
      "",
    ].join("\n");
    expect(inlineSingleUse(later)).toMatch(/h = undefined/);
  });

  it("writes an arm that declares `length` as early returns though `.length` is read outside it (xxh32Update)", () => {
    const code = [
      "function f(state, bytes) {",
      "  const count = bytes.length;",
      "  let $v68$ = state;",
      "  if (count === 0) {",
      "  } else {",
      "    const length = state.length + count;",
      "    $v68$ = { length: length };",
      "  }",
      "  return $v68$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toMatch(/if \(count === 0\) \{\n\s+return state;\n\s+\}/);
    expect(out, out).not.toMatch(/\$v68\$/);
    for (const a of [
      [{ length: 2 }, [1, 2]],
      [{ length: 2 }, []],
    ])
      expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes copies of one object as the object, under the source's name (@tinyhttp/cookie's parse)", () => {
    const code = [
      "function f(pairs) {",
      // As the emitter writes it under format 8: a store rebinds no name, so the loop carries no
      // copy of the object, and the object is the source's `obj` (#2348).
      "  const obj = ({});",
      "  for (const pair of pairs) {",
      "    const key = pair[0];",
      "    if (obj[key] == null) {",
      "      let $v48$ = obj;",
      "      $v48$[key] = pair[1];",
      "      const $v48 = $v48$;",
      "    }",
      "  }",
      "  return obj;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toMatch(/const obj = \(\{\}\);/);
    expect(out, out).toMatch(/obj\[key\] = pair\[1\];/);
    expect(out, out).not.toMatch(/\$v(14|48)|obj\$/);
    expect(graphIdentity(liftAtom(out)), out).toBe(graphIdentity(liftAtom(code)));
    const pairs = [
      ["a", 1],
      ["b", 2],
      ["a", 3],
    ];
    expect(run(out, [pairs])).toEqual(run(code, [pairs]));
  });

  it("keeps copies one of which is assigned another value", () => {
    const code = [
      "function f(pairs) {",
      "  let $v14 = ({});",
      "  let obj$ = $v14;",
      "  if (pairs.length > 1) {",
      "    obj$ = [];",
      "  }",
      "  obj$[0] = 1;",
      "  return [$v14, obj$];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toMatch(/obj\$/);
    for (const a of [[[1]], [[1, 2]]]) expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a default the body binds to a const and selects later as the parameter's (parse's options)", () => {
    const code = [
      "function f(str, options = undefined) {",
      '  const pairs = str.split(",");',
      "  const $v15 = { decode: decodeURIComponent };",
      "  const $v39 = (undefined === options) ? $v15 : options;",
      "  return [$v39.decode(pairs[0]), $v39.decode(pairs[1])];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toMatch(/options = \{ decode: decodeURIComponent \}/);
    expect(out, out).not.toMatch(/\$v(15|39)/);
    for (const a of [["a%20,b"], ["a,b", { decode: (x: string) => x.toUpperCase() }]])
      expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a join only written back to a name as that name (@tinyhttp/cookie's sameSite)", () => {
    const code = [
      "function f(s, sameSite) {",
      "  let str = s;",
      "  if (sameSite) {",
      "    let $v81$;",
      '    if ((true === sameSite) || ("strict" === sameSite)) {',
      "      let $v36$ = str;",
      '      $v36$ += "; SameSite=Strict";',
      "      $v81$ = $v36$;",
      '    } else if ("lax" === sameSite) {',
      "      let $v5$ = str;",
      '      $v5$ += "; SameSite=Lax";',
      "      $v81$ = $v5$;",
      "    } else {",
      "      let $v8$ = undefined;",
      '      if ("none" === sameSite) {',
      "        let $v26$ = str;",
      '        $v26$ += "; SameSite=None";',
      "        $v8$ = $v26$;",
      "      } else {",
      '        throw new TypeError("option sameSite is invalid");',
      "      }",
      "      $v81$ = $v8$;",
      "    }",
      "    str = $v81$;",
      "  }",
      "  return str;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v(81|36|5|8|26)\$/);
    expect(out, out).toContain('str += "; SameSite=Lax";');
    for (const a of [
      ["a=b", "lax"],
      ["a=b", true],
      ["a=b", "none"],
      ["a=b", undefined],
    ])
      expect(run(out, a)).toEqual(run(code, a));
    expect(() => run(out, ["a", "x"])).toThrow("option sameSite is invalid");
  });

  it("writes a carry its next value where it is made (fnv1a-64's lanes)", () => {
    const code = [
      "function f(str) {",
      "  const len = str.length;",
      "  let i = 0;",
      "  let $v55 = 0;",
      "  let $v40 = 8997;",
      "  let $v42 = 0;",
      "  let v1 = 33826;",
      "  while (i < len) {",
      "    const $v17 = -(-i);",
      "    let v0$ = $v40;",
      "    v0$ ^= str.charCodeAt($v17);",
      "    const v0 = v0$;",
      "    let $v13$ = $v17;",
      "    $v13$++;",
      "    let t1 = 435 * v1;",
      "    const t0 = v0 * 435;",
      "    t1 += t0 >>> 16;",
      "    const $v56 = t0 & 65535;",
      "    const $v51 = t1 & 65535;",
      "    i = $v13$;",
      "    $v55 = t0;",
      "    $v40 = $v56;",
      "    $v42 = t1;",
      "    v1 = $v51;",
      "  }",
      "  return [v1, $v40];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v(55|42|51|13)\b/);
    expect(out, out).toContain("t0 = v0 * 435;");
    expect(out, out).toContain("v1 = t1 & 65535;");
    expect(graphIdentity(liftAtom(out))).toBe(graphIdentity(liftAtom(code)));
    for (const a of [["abc"], [""], ["héllo wörld"]]) expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a carry its next value through a named copy (fnv1a-64's t1)", () => {
    const code = [
      "function f(str) {",
      "  let i = 0;",
      "  let $v42 = 0;",
      "  let v1 = 33826;",
      "  while (i < str.length) {",
      "    const t0 = str.charCodeAt(i) * 435;",
      "    const t1 = 435 * v1;",
      "    let $v61$ = t1;",
      "    $v61$ += t0 >>> 16;",
      "    v1 = $v61$ & 65535;",
      "    i = i + 1;",
      "    $v42 = $v61$;",
      "  }",
      "  return [v1, $v42];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v(42|61)/);
    expect(out, out).toContain("t1 += t0 >>> 16;");
    expect(graphIdentity(liftAtom(out))).toBe(graphIdentity(liftAtom(code)));
    for (const a of [["abc"], [""]]) expect(run(out, a)).toEqual(run(code, a));
  });

  it("keeps a carry's write-back where the carry is read after its next value is made", () => {
    const code = [
      "function f(xs) {",
      "  let s = 0;",
      "  let $v3 = 1;",
      "  for (const x of xs) {",
      "    const c = x + $v3;",
      "    s = s + $v3;",
      "    $v3 = c;",
      "  }",
      "  return [s, $v3];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toMatch(/s = s \+ \$v3;|s \+= \$v3;/);
    expect(run(out, [[1, 2, 3]])).toEqual(run(code, [[1, 2, 3]]));
  });

  it("leaves out a let nothing reads (@orcish/dag's kahn)", () => {
    const code = [
      "function f(m) {",
      "  let $v69;",
      "  const r = [];",
      "  for (const [id, deg] of m) {",
      "    if (deg > 0) {",
      "      r.push(id);",
      "    }",
      "  }",
      "  return r;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toContain("$v69");
    expect(graphIdentity(liftAtom(out))).toBe(graphIdentity(liftAtom(code)));
    const m = new Map([
      ["a", 0],
      ["b", 2],
    ]);
    expect(run(out, [m])).toEqual(run(code, [m]));
  });

  it("writes a loop that tests its condition first thing as a while on it (@statewalker's commonPrefix)", () => {
    const code = [
      "function f(strings, prefix) {",
      "  for (let i = 1; i < strings.length; i++) {",
      "    while (true) {",
      "      const $v19$ = prefix && !(strings[i]?.startsWith(prefix));",
      "      if (!$v19$) break;",
      "      const trimmed = prefix.slice(0, -1);",
      "      prefix = trimmed.slice(0, 1 + trimmed.lastIndexOf('/'));",
      "    }",
      "  }",
      "  return prefix;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v19\$|while \(true\)/);
    expect(out, out).toContain("while (prefix && !(strings[i]?.startsWith(prefix))) {");
    for (const a of [
      [["a/b/c", "a/b/d"], "a/b/"],
      [["x/y", "z"], "x/"],
    ])
      expect(run(out, a)).toEqual(run(code, a));
  });

  it("takes a for-of value apart in the loop's head (@statewalker's formatModulesMap)", () => {
    const code = [
      "function f(m) {",
      "  const out = [];",
      "  for (const $v127 of Object.entries(m)) {",
      "    const [$v61$, uri] = $v127;",
      "    out.push({ name: $v61$, uri: uri });",
      "  }",
      "  const group = {};",
      "  for (const $v76 of out) {",
      "    const name = $v76.name;",
      "    const uri2 = $v76.uri;",
      "    group[name] = uri2.slice(1);",
      "  }",
      "  return group;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v(127|61|76)/);
    expect(out, out).toContain("for (const [name, uri] of Object.entries(m)) {");
    expect(out, out).toContain("out.push({ name, uri: uri });");
    expect(out, out).toContain("for (const { name, uri: uri2 } of out) {");
    for (const a of [[{ a: "xy", b: "zw" }], [{}]]) expect(run(out, a)).toEqual(run(code, a));
  });

  it("keeps a for-of value read after it is taken apart", () => {
    const code = [
      "function f(m) {",
      "  const out = [];",
      "  for (const $v76 of m) {",
      "    const name = $v76.name;",
      "    out.push(name, $v76);",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toContain("for (const $v76 of m) {");
  });

  it("writes a function used in one arm of a choice in that arm (tslib's __createBinding)", () => {
    const code = [
      "let __setModuleDefault;",
      "{",
      "  const $v0 = (0, function (o, v) {",
      '    o["default"] = v;',
      "  });",
      "  const $v3 = (0, function (o, v) {",
      '    Object.defineProperty(o, "default", { enumerable: true, value: v });',
      "  });",
      "  __setModuleDefault = Object.create ? $v3 : $v0;",
      "}",
      "export { __setModuleDefault };",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v[03]/);
    expect(out, out).toMatch(/__setModuleDefault = Object\.create \? function \(o, v\) \{/);
    expect(graphIdentity(liftAtom(out))).toBe(graphIdentity(liftAtom(code)));
  });

  it("writes a named value written back to a `$` let as the let's own name (@sindresorhus/fnv1a's hash = BigInt.asUintN(…))", () => {
    const code = [
      "function f(a, size, prime) {",
      "  let $v17 = 7n;",
      "  for (let index = 0; index < a.length; index++) {",
      "    let $v18$ = $v17;",
      "    $v18$ ^= BigInt(a[index]);",
      "    const hash = BigInt.asUintN(size, $v18$ * prime);",
      "    $v17 = hash;",
      "  }",
      "  return $v17;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v1[78]/);
    expect(out, out).toMatch(/\bhash \^= BigInt\(a\[index\]\);/);
    expect(out, out).toMatch(/\bhash = BigInt\.asUintN\(size, hash \* prime\);/);
    for (const a of [
      [[1, 2, 3], 32, 16777619n],
      [[], 64, 3n],
    ])
      expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a const copied to be updated at once as the update of a let (xxh32's h ^= h >>> 13)", () => {
    const code = [
      "function f(h) {",
      "  const $v8 = Math.imul(h, 3);",
      "  let $v71$ = $v8;",
      "  $v71$ ^= $v8 >>> 13;",
      "  return $v71$ >>> 0;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v71\$/);
    expect(out, out).toMatch(/let \$v8 = Math\.imul\(h, 3\);\n\s+\$v8 \^= \$v8 >>> 13;/);
    for (const a of [[7], [-123456789]]) expect(run(out, a)).toEqual(run(code, a));
  });

  it("keeps a named value written back where its name is read again", () => {
    const code = [
      "function f(a) {",
      "  let $v17 = 1;",
      "  for (let i = 0; i < a.length; i++) {",
      "    const hash = $v17 * a[i];",
      "    $v17 = hash;",
      "    a[i] = hash;",
      "  }",
      "  return $v17;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).toMatch(/\$v17/);
    expect(run(out, [[2, 3]])).toEqual(run(code, [[2, 3]]));
  });

  it("writes a loop's updates through a chain of copies on the carried name (fnv1a's h ^= …; h += …)", () => {
    const code = [
      "function f(s, h) {",
      "  let $v24 = h;",
      "  for (let i = 0; i < s.length; i++) {",
      "    const $v9 = s.charCodeAt(i);",
      "    let $v31$ = $v24;",
      "    $v31$ ^= $v9;",
      "    const $v16 = ($v31$ << 24) + ($v31$ << 8);",
      "    let $v27$ = $v31$;",
      "    $v27$ += $v16;",
      "    $v24 = $v27$;",
      "  }",
      "  return $v24 >>> 0;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out, out).not.toMatch(/\$v(31|27)\$/);
    expect(out, out).toMatch(/\bh \^= /);
    expect(out, out).toMatch(/\bh \+= /);
    for (const a of [
      ["abc", 7],
      ["", 1],
    ])
      expect(run(out, a)).toEqual(run(code, a));
  });

  it("writes a copy written back, and one written through, on the name; a shadowed name is another", () => {
    const code = [
      "function f(data) {",
      "  let c = 0;",
      "  let table = [0, 0, 0];",
      "  let i = 3;",
      "  while (i > 0) {",
      "    let $v52$ = i;",
      "    $v52$--;",
      "    let $v13$ = c;",
      "    if ($v52$ % 2) {",
      // (Format 8: a store rebinds no name, so the emitter writes the copy stored through as a
      // const, not back to the name.)
      "      let $v20$ = table;",
      "      $v20$[$v52$] = $v52$ * 3;",
      "      const $v20 = $v20$;",
      "      $v13$ = $v52$ * 3;",
      "    }",
      "    c = $v13$;",
      "    i = $v52$;",
      "  }",
      "  let $v18$ = data;",
      '  if ("string" === typeof data) {',
      "    $v18$ = (function (d) {",
      "      let data = [d.length];",
      "      return data;",
      "    })(data);",
      "  }",
      "  return [$v18$[0], table, c];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(code);
    expect(out).toContain("table[i] = i * 3;");
    expect(out).toContain("c = i * 3;");
    expect(out).not.toMatch(/\$v\d+/);
    expect(out).toContain("data = (function (d) {");
    for (const a of ["abc", [7]]) expect(run(out, [a])).toEqual(run(code, [a]));
  });

  it("does not write over a parameter read after the join is written", () => {
    const out = inlineSingleUse(
      "export function f(a) {\n  let $v1$ = a;\n  if (a > 1) {\n    $v1$ = a * 2;\n  }\n  return [$v1$, a];\n}\n",
    );
    expect(out).toContain("$v1$");
  });
});

describe("a result chosen by an if with an empty arm, written as an early return (#2348)", () => {
  it("writes `if (c) { return A; }` and the arm after it, and lifts to the same graph", () => {
    const source =
      "function f(s) { const v = s.trim(); const at = v.lastIndexOf('@'); if (at < 0) return null; const local = v.slice(0, at); return { local, domain: v.slice(at + 1) }; }";
    const code = inlined(source);
    expect(code).not.toMatch(/\{\s*\} else \{/);
    expect(code).toMatch(/if \([^)]*\) \{\n\s*return null;\n\s*\}/);
    for (const arg of ["a@b", "nope", " x@y.z "])
      expect(run(code, [arg])).toEqual(runSource(source, [arg]));
  });

  it("writes a join inside the arm so too", () => {
    const source = "function f(a, b) { if (a < 0) return -1; if (b < 0) return -2; return a + b; }";
    const code = inlined(source);
    expect(code).not.toMatch(/\{\s*\} else \{/);
    for (const args of [
      [-1, 1],
      [1, -1],
      [1, 2],
    ])
      expect(run(code, args)).toBe(runSource(source, args));
  });

  it("writes an arm that throws first, then the other arm after it (#2348: @hiseven/demo's truncate)", () => {
    const source =
      "function f(input, max) { if (max < 0) { throw new RangeError('negative'); } const chars = [...input]; if (chars.length <= max) { return input; } return chars.slice(0, max - 1).join('') + '~'; }";
    const code = inlined(source);
    expect(code).not.toMatch(/\{\s*\} else \{|\} else \{/);
    expect(code).toMatch(/if \([^)]*\) \{\n\s*throw /);
    for (const args of [
      ["abcdef", 4],
      ["abc", 4],
    ])
      expect(run(code, args)).toBe(runSource(source, args));
    expect(() => run(code, ["x", -1])).toThrow(RangeError);
  });

  it("keeps the empty arm where the result is read again, or the default is a call", () => {
    const again = inlined(
      "function f(a) { let r = 0; if (a < 0) { } else { r = a * 2; } return r + r; }",
    );
    // No early return; the literal default goes in the empty arm (literalJoins), with no negation.
    expect(again.match(/return /g)).toHaveLength(1);
    expect(again).toMatch(/if \(\$v0 < 0\) \{\n\s+\$v3\$ = 0;\n\s+\} else \{/);
    const call = "function f(a, g) { let r = g(); if (a < 0) { } else { r = a; } return r; }";
    expect(inlined(call)).not.toContain("return g()");
  });
});

describe("a loop body whose rest is an if's other arm, written with `continue` (#2348)", () => {
  it("writes `if (c) continue;` and the arm after it, and lifts to the same graph", () => {
    // @tinyhttp/cookie's parse.
    const source =
      "function f(str) { const obj = {}; for (const pair of str.split(/; */)) { let eqIdx = pair.indexOf('='); if (eqIdx < 0) continue; const key = pair.slice(0, eqIdx).trim(); let val = pair.slice(++eqIdx, pair.length).trim(); if (obj[key] == null) obj[key] = val; } return obj; }";
    const code = inlined(source);
    expect(code).not.toMatch(/\{\s*\} else \{/);
    expect(code).toMatch(/if \([^)]*\) continue;/);
    for (const arg of ["a=1; b=2", "nope; c=3; a=4", ""])
      expect(run(code, [arg])).toEqual(runSource(source, [arg]));
  });

  it("writes it in a while loop whose carried names the arm sets", () => {
    const source =
      "function f(xs) { let i = 0; let s = 0; while (i < xs.length) { const x = xs[i]; i++; if (x < 0) continue; s = s + x; } return s; }";
    const code = inlined(source);
    expect(code).toMatch(/if \([^)]*\) continue;/);
    for (const arg of [[1, -2, 3], [], [-1, -1]])
      expect(run(code, [arg])).toBe(runSource(source, [arg]));
  });

  it("writes a loop whose break the lifter carried as a flag with `break` (@allex/crc32)", () => {
    const source =
      "function f(table) { for (var i = 256; i--;) { var c = i; for (var k = 8; k--;) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[i] = c; } return table; }";
    const code = inlined(source);
    expect(code).not.toMatch(/\{\s*\} else \{/);
    expect(code).toMatch(/for \(;;\) \{/);
    expect(code).toMatch(/if \(.*\) break;/);
    expect(run(code, [[]])).toEqual(runSource(source, [[]]));
  });

  it("writes `while (c)` for a loop whose header is the flag and c", () => {
    const source =
      "function f(s, len) { let i = 0; while (i < len) { const c = s.charCodeAt(i); if (c === 59) break; i++; } return i; }";
    const code = inlined(source);
    expect(code).toMatch(/if \(.*\) break;/);
    for (const args of [
      ["ab;c", 4],
      ["abc", 3],
      ["", 0],
    ])
      expect(run(code, args)).toBe(runSource(source, args));
  });

  it("writes a carried name given a value from before the if ahead of the `continue`", () => {
    const source =
      "function f(xs) { let n = 0; let s = 0; for (const x of xs) { if (x < 0) { } else { s = s + x; } n = n + 1; } return [n, s]; }";
    const code = inlined(source);
    expect(code).toMatch(/if \([^)]*\) continue;/);
    for (const arg of [[1, -2, 3], [], [-1]])
      expect(run(code, [arg])).toEqual(runSource(source, [arg]));
  });

  it("keeps the empty arm where the arm reads a carried name given a value before it", () => {
    const code = inlined(
      "function f(xs) { let n = 0; let s = 0; for (const x of xs) { const m = n + 1; if (x < 0) { } else { s = s + n; } n = m; } return [n, s]; }",
    );
    expect(code).not.toMatch(/continue;/);
  });
});

describe("a function that ends with an if whose arm is empty, written with `return;` (#2348)", () => {
  it("writes `if (c) { return; }` and the arm after it, and lifts to the same graph", () => {
    const source =
      "function f(box, out) { const write = () => { if (box.v === '') return; out.push(box.v); box.v = ''; }; write(); box.v = 'x'; write(); return out; }";
    const code = inlined(source);
    expect(code).not.toMatch(/\{\s*\} else \{/);
    expect(code).toContain("return;");
    expect(run(code, [{ v: "a" }, []])).toEqual(runSource(source, [{ v: "a" }, []]));
  });

  it("on a negated test, has no empty arm to write so: the branch is on what it negates (format 9, #2896)", () => {
    const source =
      "function f(box, out) { const write = () => { if (!box.v) return; out.push(box.v); box.v = ''; }; write(); box.v = 'x'; write(); return out; }";
    const code = inlined(source);
    expect(code).not.toMatch(/\{\s*\} else \{/);
    expect(code).toMatch(/if \(\$v0\.v\) \{\n\s*\$v1\.push/);
    expect(run(code, [{ v: "a" }, []])).toEqual(runSource(source, [{ v: "a" }, []]));
  });

  it("keeps the empty arm where statements follow it", () => {
    const code = inlined("function f(a, o) { if (a) { } else { o.x = 1; } o.y = 2; return o; }");
    expect(code).not.toMatch(/return;/);
    expect(code).toMatch(/if \(!\$v0\) \{\n\s*\$v1\.x = 1;/);
  });
});

describe("a write through a copy of a name, written to the name (#2348)", () => {
  it("writes `o.p = v;` where nothing reads `o` after the write", () => {
    const code = inlined("function f(o, v) { o.p = v; o.q += 1; return 0; }");
    expect(code).not.toMatch(/\$\s*=\s*\$v0;/);
    expect(code).toContain("$v0.p = $v1;");
    // The update the emitter wrote through a copy (`let $v5$ = $v7; $v5$ += 1;`) is the source's
    // `o.q += 1` once written on the member (copiedUpdates, #1667).
    expect(code).toContain("$v0.q += 1;");
  });
  it("reads the name for the copy after it", () => {
    const code = inlined("function f(o, v) { o.p = v; return o; }");
    expect(code).toContain("$v0.p = $v1;");
    expect(code).not.toMatch(/\$\s*=\s*\$v0;/);
  });
  it("writes `this.p = v;` in a method, and drops the copy of `this` nothing reads", () => {
    const code = inlined("class C { m(v) { this.p = v; this.q = 2; return 1; } }");
    expect(code).toContain("this.p = $n1_v0;");
    expect(code).toContain("this.q = 2;");
    expect(code).not.toContain("= this;");
  });
  it("writes a write in a loop to the name the loop carries", () => {
    const code = inlined("function f(o, xs) { for (const x of xs) { o.n = x; } return o.n; }");
    expect(code).not.toMatch(/let \$v\d+\$ = \$v8;/);
    expect(code).toMatch(/\$v0\.n = \$v\d+;/);
    expect(code).not.toMatch(/let \$v\d+ = \$v0;/);
  });
  it("writes a counted loop as a for", () => {
    const code = inlined(
      "function f(W, n) { for (let k = 0; k < n; k++) { W[k] = k; } return W; }",
    );
    expect(code).toContain("for (let $v12 = 0; $v12 < $v1; $v12++) {");
    expect(code).toContain("$v0[$v12] = $v12;");
  });
  it("writes a loop that steps by a compound assignment, the step anywhere in it, as a for", () => {
    const code = inlined(
      "function f(p, g) { for (let off = 0; off < p.length; off += 64) { g(off); g(off + 1); } return 0; }",
    );
    expect(code).toContain("for (let $v");
    expect(code).toMatch(/\$v\d+ \+= 64\) \{/);
  });
  it("writes counted loops nested in each other each as a for, the text whole", () => {
    const code = inlined(
      "function f(p, W, g) { for (let off = 0; off < p.length; off += 64) { g(off); for (let i = 0; i < 16; i++) { W[i] = p[off + i]; } g(W); } return 0; }",
    );
    expect(code.match(/for \(let /g)?.length).toBe(2);
    expect(code).toMatch(/\$v\d+ \+= 64\) \{/);
    expect(code).toMatch(/\$v\d+\+\+\) \{/);
  });
  it("keeps a counted loop with a continue a while", () => {
    const code = inlined(
      "function f(W, n) { for (let k = 0; k < n; k++) { if (W[k]) continue; W[k] = 1; } return W; }",
    );
    expect(code).not.toContain("for (let");
  });
  it("drops a value nothing reads, and writes an unread call as a statement", () => {
    const code = inlined(
      "function f(p, b) { p.set(b); for (let k = 0; k < b; k++) { p[k] = k; } return p; }",
    );
    expect(code).not.toMatch(/const \$v\d+ = \$v0\.set/);
    expect(code).toContain("$v0.set($v1);");
  });
  it("keeps `super(..)`'s value a name, which TypeScript types `void`", () => {
    const code = inlined("class E extends Error { constructor(m, p) { super(m); this.p = p; } }");
    expect(code).not.toMatch(/super\([^)]*\)\./);
  });
  it("keeps the copy where a function made earlier reads the name", () => {
    inlined("function f(o, v) { const g = () => o.p; o.p = v; return g(); }");
  });
  it("writes a join given its last value where its copy is read", () => {
    const source =
      "function f(s, n) { let c = 0; for (const x of s) { let k = n; while (k--) c = c * 31 + x; } return c; }";
    const code = inlined(source);
    expect(code).not.toMatch(/const \$[a-z0-9_]+ = \$[a-z0-9_]+\$;/);
    expect(run(code, [[1, 2, 3], 2])).toEqual(runSource(source, [[1, 2, 3], 2]));
  });
  it("writes a value no statement of its block reads where another block binds its name", () => {
    const code = inlineSingleUse(
      "{\n  const $v8 = add(1);\n}\n{\n  const $v8 = add(2);\n  use($v8);\n}\n{\n  const $v3 = x;\n}\n",
    );
    expect(code).toBe("{\n  add(1);\n}\n{\n  use(add(2));\n}\n{\n}\n");
  });
  it("writes a value read once where it is read, past statements its lift is not ordered against", () => {
    const source =
      "function f(arr, offset /*: primitive */) { return hex[arr[offset + 0]] + hex[arr[offset + 1]] + '-' + hex[arr[offset + 2]]; }";
    const code = inlined(source);
    expect(code).not.toMatch(/const \$v\d+ = offset \+/);
  });
  it("keeps a value a name, where its lift alone is the same but where it stands it is not", () => {
    // `p` is assigned after `g` is made, so `g` reads it as a cell, a read ordered against the call.
    const source =
      "let p = null;\nconst g = (s) => { const a = p !== null; const n = s.map((e) => e); if (a) { p.push(n); } return n; };\np = [];\nvoid 0;";
    const code = inlined(source);
    expect(code).toMatch(
      /const \$[a-z0-9_]+ = \$v\d+\.value !== null;\n\s*const \$[a-z0-9_]+ = \$[a-z0-9_]+\.map\(/,
    );
  });
  it("writes a literal read once where it is read, where the lift says it may (@allex/crc32, slugify)", () => {
    const source =
      "function f(t, a) { const s = t.replace(/\\r\\n/g, 'n'); if (a < 0) return 0; return [s, (a ^ -1) >>> 0]; }";
    const code = inlined(source);
    expect(code).not.toMatch(/const \$v\d+ = (\/|-1;)/);
    expect(code).toContain(".replace(/\\r\\n/g, ");
    for (const args of [
      ["a\r\nb", 5],
      ["x", -1],
      ["", Number.NaN],
    ] as const)
      expect(run(code, args)).toEqual(runSource(source, args));
  });
  it("writes an array destructuring the lifter read as the iteration protocol as itself (@suchipi/femver)", () => {
    const source = 'function f(s) { const [a, b, c] = s.split("."); return a + c + b; }';
    const code = inlined(source);
    expect(code).toMatch(/const \[\$v\d+\$?, \$v\d+\$?, \$v\d+\$?\] = \$v0\.split\("\."\);/);
    expect(code).not.toContain("Symbol.iterator");
    for (const args of [["1.2.3"], ["1.2"], [""]] as const)
      expect(run(code, args)).toEqual(runSource(source, args));
  });
  it("writes a destructuring with holes as itself (glob-to-regex.js)", () => {
    for (const source of [
      "function f(m) { const [, a, b] = m; return [a, b]; }",
      "function f(m) { const [a, ,] = m; return a; }",
    ]) {
      const code = inlined(source);
      expect(code).not.toContain("Symbol.iterator");
      for (const args of [[["x", "y", "z"]], [[1]], ["ab"]] as const)
        expect(run(code, args)).toEqual(runSource(source, args));
    }
  });
  it("writes destructured parameters as destructurings, sharing the lifter's undefined (@justrelate/slugify)", () => {
    const source = "function f(xs) { return xs.sort(([a], [b]) => a - b); }";
    const code = inlined(source);
    expect(code).not.toContain("Symbol.iterator");
    expect(run(code, [[[3], [1], [2]]])).toEqual(runSource(source, [[[3], [1], [2]]]));
  });
  it("writes a module's binding with its value, without the lifter's block (pretty-ms)", () => {
    const text = [
      "let SEC;",
      "{",
      "  const $v1 = 1000;",
      "  SEC = $v1;",
      "}",
      "let MIN;",
      "{",
      "  MIN = SEC * 60;",
      "}",
      "function f(x) {",
      "  return x * MIN;",
      "}",
    ].join("\n");
    const code = inlineSingleUse(text);
    expect(code).not.toMatch(/^\{$/m);
    expect(code).not.toContain("$v1");
    const id = (x: string) => graphIdentity(liftAtom(`${x}\nvoid 0;`));
    expect(id(code), code).toBe(id(text));
    expect(run(code, [2])).toBe(run(text, [2]));
  });
  it("writes a destructuring with a rest element as itself (magic-bytes.js)", () => {
    const source = "function f(xs) { const [a, ...r] = xs; return [a, r.length, r]; }";
    const code = inlined(source);
    expect(code).toMatch(/const \[\$v\d+\$?, \.\.\.\$v\d+\] = \$v0;/);
    expect(code).not.toContain("Symbol.iterator");
    for (const args of [[[1, 2, 3]], [[]], ["ab"]] as const)
      expect(run(code, args)).toEqual(runSource(source, args));
  });
  it("keeps the iteration protocol where the destructuring has a default the lift reads apart", () => {
    const source = 'function f(s) { const [a, b = "0"] = s.split("e", 2); return a + b; }';
    const code = inlined(source);
    for (const args of [["1e5"], ["1"]] as const)
      expect(run(code, args)).toEqual(runSource(source, args));
  });
  it("keeps a join's copy where a function made after reads it", () => {
    const source =
      "function f(a) { let r = 0; if (a > 1) { r = a; } const g = () => r; r = 5; return g(); }";
    const code = inlined(source);
    expect(run(code, [3])).toEqual(runSource(source, [3]));
  });
});

describe("YAKCC_READABLE_CACHE (#2348)", () => {
  it("keeps each check's lift in the directory and writes the same text when it reads them back", async () => {
    const { mkdtempSync, readdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { vi } = await import("vitest");
    const dir = mkdtempSync(join(tmpdir(), "yakcc-lift-cache-"));
    const code =
      "export function f(a, b) {\n  const $v1 = a + 1;\n  const $v2 = b * 2;\n  return $v1 + $v2;\n}\n";
    const plain = (await import("./emit-ts-inline.js")).inlineSingleUse(code);
    vi.resetModules();
    const was = process.env.YAKCC_READABLE_CACHE;
    process.env.YAKCC_READABLE_CACHE = dir;
    try {
      const cached = await import("./emit-ts-inline.js");
      const first = cached.inlineSingleUse(code);
      const kept = readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".json"));
      expect(kept.length).toBeGreaterThan(0);
      expect(first).toBe(plain);
      expect(cached.inlineSingleUse(code)).toBe(plain);
    } finally {
      if (was === undefined) Reflect.deleteProperty(process.env, "YAKCC_READABLE_CACHE");
      else process.env.YAKCC_READABLE_CACHE = was;
      vi.resetModules();
    }
  });
});

describe("a binding of the file given its value once, written `const` (#2348, item 6)", () => {
  const flat = (t: string): string => graphIdentity(liftAtom(`${t}\nvoid 0;`));
  it("writes `let X = E` that nothing assigns again as `const`; one assigned stays `let`", () => {
    const text = [
      'let chars = "ABC";',
      "let n = 0;",
      "let f = function (i) { n = n + i; return chars.charAt(i); };",
      "export { f };",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).toContain('const chars = "ABC";');
    expect(out).toContain("let n = 0;");
    expect(flat(out.replace(/^export \{[^}]*\};?$/gm, ""))).toBe(
      flat(text.replace(/^export \{[^}]*\};?$/gm, "")),
    );
  });
});

describe("a value moved past a binding only the file's start assigns (#2348)", () => {
  it("is checked as liftBack reads the binding, a constant", () => {
    // uuid's `byteToHex[arr[offset + k]]`: the emitter writes the module's table as `let t; t = [];`.
    const text =
      "let table;\ntable = [];\nexport function f(arr, i, p) {\n  const $v1 = arr[i];\n  const $v2 = p + table[$v1];\n  return $v2.toLowerCase();\n}\n";
    const out = inlineSingleUse(text);
    expect(out).toContain("table[arr[i]]");
    // liftBack, which decides what is written, takes it for the stored function: the function
    // lifted with `table` read as a constant.
    const stored = {
      name: "f",
      graph: liftAtom(
        "function f(arr, i, p) {\n  const $v1 = arr[i];\n  const $v2 = p + table[$v1];\n  return $v2.toLowerCase();\n}\n",
      ),
    };
    expect(() => liftBack(text, [stored])).not.toThrow();
    expect(() => liftBack(out, [stored])).not.toThrow();
  });
});

describe("a pass that makes a function drift costs that pass's rewrite of it, not every rewrite (#2348 item 4)", () => {
  const stored = (name: string, source: string) => ({ name, graph: liftAtom(source) });
  const f = "function f(a, b) {\n  const $v1 = a + b;\n  return $v1 * 2;\n}";
  const g = "function g(x) {\n  const $v1 = x.trim();\n  return $v1.length;\n}";
  const watched = [stored("f", f), stored("g", g)];

  it("writes a drifted function as it was before the pass and keeps the pass's other rewrites", () => {
    const before = `${f}\n${g}\n`;
    // The pass: g's value written where it is read (the same graph), f's operator changed (another).
    const after = `${f.replace("a + b", "a - b")}\n${g.replace("const $v1 = x.trim();\n  return $v1.length;", "return x.trim().length;")}\n`;
    const out = guarded(before, after, watched);
    expect(out).toContain("a + b");
    expect(out).toContain("return x.trim().length;");
    expect(() => liftBack(out, watched)).not.toThrow();
  });

  it("takes a pass that keeps every function as it is", () => {
    const before = `${f}\n${g}\n`;
    const after = before.replace("const $v1 = a + b;\n  return $v1 * 2;", "return (a + b) * 2;");
    expect(guarded(before, after, watched)).toBe(after);
  });

  it("runs the passes once where nothing drifts", () => {
    const text = `${f}\n${g}\n`;
    expect(inlineSingleUse(text, { stored: watched })).toBe(inlineSingleUse(text));
  });
});

describe("a module binding given its value once at load is written `const` (#1667, the steward's second item)", () => {
  it("`let X;` then `X = value;` is `const X = value;`, and its statements lift back", () => {
    const text = "let X: any;\nX = [1, 2];\nconsole.log(X[0]);\n";
    const out = constAtLoad(text, text, []);
    expect(out).toBe("const X: any = [1, 2];\nconsole.log(X[0]);\n");
    expect(() => statementsLiftBack(out, text, [])).not.toThrow();
  });

  it("a block that ends by giving it its value, through its one temporary", () => {
    const text =
      "let D;\n{\n  const $v2 = /^a+$/i;\n  D = $v2;\n}\nconst R = D;\nconsole.log(R.test('a'));\n";
    const out = constAtLoad(text, text, []);
    expect(out).toBe("const D = /^a+$/i;\nconst R = D;\nconsole.log(R.test('a'));\n");
  });

  it("a function carried out of its block because it reads itself is written as its binding", () => {
    // magic-bytes' createComplexNode (#1667 12-29): the emitter's block and carrier for a function
    // that calls itself by name, written as the source writes it, its call a read of the `const`.
    const text =
      "let __yakccDeclared0;\n{\n  const count = (n: number): number => (n > 0 ? count(n - 1) + 1 : 0);\n  const $v1 = count;\n  __yakccDeclared0 = $v1;\n}\nlet count = __yakccDeclared0;\nconsole.log(count(3));\n";
    const out = constAtLoad(text, text, []);
    expect(out).toBe(
      "const count = (n: number): number => (n > 0 ? count(n - 1) + 1 : 0);\nconsole.log(count(3));\n",
    );
    expect(() => statementsLiftBack(out, text, [])).not.toThrow();
  });

  it("not a carrier whose block holds more than the function, or whose name is written again", () => {
    for (const text of [
      "let __yakccDeclared0;\n{\n  const count = (n) => (n > 0 ? count(n - 1) : 0);\n  console.log(1);\n  __yakccDeclared0 = count;\n}\nlet count = __yakccDeclared0;\nconsole.log(count(3));\n",
      "let __yakccDeclared0;\n{\n  const count = (n) => (n > 0 ? count(n - 1) : 0);\n  __yakccDeclared0 = count;\n}\nlet count = __yakccDeclared0;\ncount = null;\n",
    ])
      expect(constAtLoad(text, text, [])).not.toMatch(/^const count = \(n\)/m);
  });

  it("not a binding assigned again, or counted up", () => {
    for (const text of [
      "let X;\nX = 1;\nX = 2;\nconsole.log(X);\n",
      "let X;\nX = 1;\nX++;\nconsole.log(X);\n",
      "let X;\nX = 1;\nfunction f() { X = 3; }\nconsole.log(X, f);\n",
      "let X;\nconsole.log(1);\nX = 1;\nconsole.log(X);\n",
    ])
      expect(constAtLoad(text, text, [])).toBe(text);
  });
});

describe("a result carried with a flag is written as the returns it was lifted from (#1667, the steward's third item)", () => {
  const sameGraph = (a: string, b: string): void => {
    const u = (t: string) => undoNegatedBranches(liftAtom(t));
    expect(graphIdentity(u(b).graph)).toBe(graphIdentity(u(a).graph));
  };

  it("`if (!F) throw …; return R;` (parse-ms's `switch`) is the returns in each arm, then the throw", () => {
    const text = [
      "function parse(m) {",
      "  const t = typeof m;",
      "  let $v4$;",
      "  let $v26$;",
      '  if ("number" === t) {',
      "    const ok = Number.isFinite(m);",
      "    let $v23$ = undefined;",
      "    if (ok) {",
      "      $v23$ = num(m);",
      "    }",
      "    $v4$ = $v23$;",
      "    $v26$ = ok ? true : false;",
      "  } else {",
      '    const $v15 = t === "bigint";',
      "    let $v14$ = undefined;",
      "    if ($v15) {",
      "      $v14$ = big(m);",
      "    }",
      "    $v4$ = $v14$;",
      "    $v26$ = $v15 ? true : false;",
      "  }",
      "  if (!$v26$) {",
      '    throw new TypeError("no");',
      "  }",
      "  return $v4$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).not.toMatch(/\$v26\$|\$v4\$/);
    expect(out).toContain("if (ok) {\n      return num(m);\n    }");
    expect(out).toContain('  throw new TypeError("no");\n}');
    sameGraph(text, out);
  });

  it("an arm that returns partway (fnv1a's `if (utf8Buffer) return …;`) keeps the rest of the arm after it", () => {
    const text = [
      "function hash(value, buf, size) {",
      "  let $v34$ = false;",
      "  let $v37$ = undefined;",
      '  if ("string" === typeof value) {',
      "    let $v6$ = undefined;",
      "    if (buf) {",
      "      $v6$ = into(value, size, buf);",
      "    }",
      "    const $v9 = buf ? true : false;",
      "    if (!$v9) {",
      "      value = encode(value);",
      "    }",
      "    $v34$ = $v9;",
      "    $v37$ = $v6$;",
      "  }",
      "  if ($v34$) {",
      "    return $v37$;",
      "  }",
      "  return bytes(value, size);",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).toBe(
      [
        "function hash(value, buf, size) {",
        '  if ("string" === typeof value) {',
        "    if (buf) {",
        "      return into(value, size, buf);",
        "    }",
        "    value = encode(value);",
        "  }",
        "  return bytes(value, size);",
        "}",
        "",
      ].join("\n"),
    );
    sameGraph(text, out);
  });

  it("a run of checks threaded through one flag (email-validator's) is the returns in order, then the last", () => {
    const text = [
      "function check(email, options) {",
      "  let $v21$ = undefined;",
      "  let $v29$ = false;",
      "  if (!options.confirm) {",
      "    const hit = suggest(email);",
      "    const has = hit !== null;",
      "    let $v32$ = undefined;",
      "    if (has) {",
      '      $v32$ = { reason: "typo", hit: hit };',
      "    }",
      "    $v21$ = $v32$;",
      "    $v29$ = has ? true : false;",
      "  }",
      "  let $v67$ = $v21$;",
      "  if (!$v29$) {",
      "    const rules = rulesOf(email);",
      '    const $v57 = rules.verdict === "reject";',
      "    let $v74$ = $v21$;",
      "    if ($v57) {",
      '      const $v83 = { reason: "rules" };',
      "      $v74$ = $v29$ ? $v21$ : $v83;",
      "    }",
      "    const $v76 = $v57 ? true : $v29$;",
      "    let $v46$ = $v74$;",
      "    if (!$v76) {",
      "      const $v68 = options.disposable(email);",
      "      let $v59$ = $v74$;",
      "      if ($v68) {",
      '        const $v56 = { reason: "disposable" };',
      "        $v59$ = $v76 ? $v74$ : $v56;",
      "      }",
      "      $v46$ = ($v68 ? true : $v76) ? $v59$ : null;",
      "    }",
      "    $v67$ = $v46$;",
      "  }",
      "  return $v67$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).not.toMatch(/\$v(21|29|67|74|76|46|59)\$?\b/);
    expect(out).toContain('if (has) {\n      return { reason: "typo", hit: hit };\n    }');
    expect(out).toMatch(/return null;\n\}\n$/);
    sameGraph(text, out);
  });

  it("the same run in the else arm of a result written once per arm is the returns too", () => {
    // The lifter writes the function's first returns as one result per arm (resultReturns' form)
    // and the rest through the flag; the arms are written as returns first, then the flag.
    const text = [
      "function check(email, options, shape) {",
      "  let $v37$;",
      '  if (shape === "syntax") {',
      '    $v37$ = { reason: "syntax" };',
      "  } else {",
      "    let $v21$ = undefined;",
      "    let $v29$ = false;",
      "    if (!options.confirm) {",
      "      const hit = suggest(email);",
      "      const has = hit !== null;",
      "      let $v32$ = undefined;",
      "      if (has) {",
      '        $v32$ = { reason: "typo", hit: hit };',
      "      }",
      "      $v21$ = $v32$;",
      "      $v29$ = has ? true : false;",
      "    }",
      "    let $v67$ = $v21$;",
      "    if (!$v29$) {",
      "      const rules = rulesOf(email);",
      '      const $v57 = rules.verdict === "reject";',
      "      let $v74$ = $v21$;",
      "      if ($v57) {",
      '        const $v83 = { reason: "rules" };',
      "        $v74$ = $v29$ ? $v21$ : $v83;",
      "      }",
      "      const $v76 = $v57 ? true : $v29$;",
      "      let $v46$ = $v74$;",
      "      if (!$v76) {",
      "        const $v68 = options.disposable(email);",
      "        let $v59$ = $v74$;",
      "        if ($v68) {",
      '          const $v56 = { reason: "disposable" };',
      "          $v59$ = $v76 ? $v74$ : $v56;",
      "        }",
      "        $v46$ = ($v68 ? true : $v76) ? $v59$ : null;",
      "      }",
      "      $v67$ = $v46$;",
      "    }",
      "    $v37$ = $v67$;",
      "  }",
      "  return $v37$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).not.toMatch(/\$v(21|29|32|37|46|59|67|74|76)\$/);
    expect(out).toContain('if (has) {\n      return { reason: "typo", hit: hit };\n    }');
    expect(out).toMatch(/return null;\n\}\n$/);
    sameGraph(text, out);
  });

  it("a return alone in its arm, which the lifter writes as selects (pure-xxhash's checkSeed64), is the return", () => {
    const text = [
      "function checkSeed(seed) {",
      "  let $v18$;",
      '  if ("number" === typeof seed) {',
      "    $v18$ = (Number.isSafeInteger(seed) && (seed >= 0)) ? true : false;",
      "  } else {",
      "    let $v4$ = false;",
      '    if (typeof seed === "bigint") {',
      "      $v4$ = ((seed >= 0n) && (seed <= 10n)) ? true : false;",
      "    }",
      "    $v18$ = $v4$;",
      "  }",
      "  if ($v18$) {",
      "    return;",
      "  }",
      '  throw new RangeError("seed");',
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).not.toMatch(/\$v(4|18)\$/);
    // The arm left one `if` is written `else if`: no `else { if … }` (the bar 0).
    expect(out).toContain(
      '} else if (typeof seed === "bigint") {\n    if ((seed >= 0n) && (seed <= 10n)) {\n      return;\n    }\n  }',
    );
    sameGraph(text, out);
  });

  it("an else arm left one `if` only once its condition is written in place is written `else if` (parse-ms)", () => {
    const text = [
      "function whole(ms) {",
      "  return Math.trunc(ms);",
      "}",
      "function big(ms) {",
      "  return ms / 1000n;",
      "}",
      "function parse(ms) {",
      "  const kind = typeof ms;",
      "  let $v4$;",
      "  let $v26$;",
      '  if ("number" === kind) {',
      "    const ok = Number.isFinite(ms);",
      "    let $v23$ = undefined;",
      "    if (ok) {",
      "      $v23$ = whole(ms);",
      "    }",
      "    $v4$ = $v23$;",
      "    $v26$ = ok ? true : false;",
      "  } else {",
      '    const $v15 = kind === "bigint";',
      "    let $v14$ = undefined;",
      "    if ($v15) {",
      "      $v14$ = big(ms);",
      "    }",
      "    $v4$ = $v14$;",
      "    $v26$ = $v15 ? true : false;",
      "  }",
      "  if (!$v26$) {",
      '    throw new TypeError("no");',
      "  }",
      "  return $v4$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).not.toMatch(/\$v(4|14|15|23|26)/);
    expect(out).toContain('} else if (kind === "bigint") {\n    return big(ms);\n  }');
    sameGraph(text, out);
  });

  it("not a flag read anywhere else, or an arm whose code after the return is not under the flag", () => {
    for (const text of [
      // The flag is read again.
      "function f(c, x) {\n  let $r$;\n  let $f$;\n  if (c) {\n    $r$ = x;\n    $f$ = true;\n  } else {\n    $r$ = 0;\n    $f$ = false;\n  }\n  g($f$);\n  if (!$f$) {\n    throw new Error();\n  }\n  return $r$;\n}\n",
      // A statement after the return point that is not under `if (!G)`.
      "function h(v, b) {\n  let $f$ = false;\n  let $r$ = undefined;\n  if (v) {\n    let $j$ = undefined;\n    if (b) {\n      $j$ = one(v);\n    }\n    const $g = b ? true : false;\n    two(v);\n    $f$ = $g;\n    $r$ = $j$;\n  }\n  if ($f$) {\n    return $r$;\n  }\n  return three(v);\n}\n",
    ]) {
      const out = inlineSingleUse(text);
      expect(out).toMatch(/\$f\$/);
    }
  });
});

describe("a name assigned its own value (#2348, uuid's updateV7State)", () => {
  it("`x = x;`, which a join leaves once its value and the name's are one, is not written", () => {
    // The emitter's text of uuid's updateV7State, its types left out.
    const text = [
      "export function updateV7State(state, now, rnds) {",
      "  let $v4$ = state;",
      "  if (state.msecs == null) {",
      "    state.msecs = -Infinity;",
      "    $v4$ = state;",
      "  }",
      "  let $v20$ = $v4$;",
      "  if ($v4$.seq == null) {",
      "    $v4$.seq = 0;",
      "    $v20$ = $v4$;",
      "  }",
      "  let $v15$;",
      "  if (now > $v20$.msecs) {",
      "    let $v5$ = $v20$;",
      "    $v5$.seq = rnds[6];",
      "    $v5$.msecs = now;",
      "    $v15$ = $v5$;",
      "  } else {",
      "    $v20$.seq = ($v20$.seq + 1) | 0;",
      "    $v15$ = $v20$;",
      "  }",
      "  return $v15$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).not.toMatch(/\b(\w+) = \1;/);
    expect(out).toContain("if (state.msecs == null) {\n    state.msecs = -Infinity;\n  }");
    expect(out).toContain("if (state.seq == null) {\n    state.seq = 0;\n  }");
    const back = (x: string) => graphIdentity(undoNegatedBranches(liftAtom(x)).graph);
    expect(back(out)).toBe(back(text));
  });
});

describe("valuesWrittenIn (#2348, format-duration's parseMs)", () => {
  const emitted = [
    "function parseMs(ms) {",
    "  const $v5 = Math.trunc(ms / 86400000);",
    "  const $v11 = Math.trunc(ms / 3600000);",
    "  const $v14 = Math.trunc(ms / 60000);",
    "  const $v15 = Math.trunc(ms / 1000);",
    "  const $v12 = Math.trunc(ms) % 1000;",
    "  const $v20 = $v15 % 60;",
    "  const $v22 = $v14 % 60;",
    "  return ({ days: $v5, hours: $v11 % 24, minutes: $v22, seconds: $v20, ms: $v12 });",
    "}",
    "",
  ].join("\n");
  const meaning = { inputs: [{ k: "unknown" } as const] };
  const stored = [{ name: "parseMs", graph: byMeaning(liftAtom(emitted), meaning), meaning }];

  it("writes the values its contract leaves unordered into their uses together, where it lifts back", () => {
    const out = valuesWrittenIn(emitted, stored);
    expect(out, out).not.toMatch(/\$v/);
    expect(out).toContain("hours: Math.trunc(ms / 3600000) % 24");
    expect(out).toContain("seconds: Math.trunc(ms / 1000) % 60");
    expect(() => liftBack(out, stored)).not.toThrow();
    // The raw lift orders `%` on what it does not know against the calls: the passes' check refuses it.
    expect(graphIdentity(liftAtom(out))).not.toBe(graphIdentity(liftAtom(emitted)));
  });

  it("where all at once is refused, writes in each value that lifts back alone", () => {
    const looped = emitted
      .replace(
        "function parseMs(ms) {",
        "function parseMs(ms, xs) {\n  const $v30 = xs.length;\n  let t = 0;\n  for (const x of xs) {\n    t = t + $v30;\n  }",
      )
      .replace("ms: $v12 });", "ms: $v12, t });");
    const m = { inputs: [{ k: "unknown" } as const, { k: "unknown" } as const] };
    const s = [{ name: "parseMs", graph: byMeaning(liftAtom(looped), m), meaning: m }];
    const out = valuesWrittenIn(looped, s);
    expect(() => liftBack(out, s)).not.toThrow();
    // Into the loop it would be read once a turn: it stays.
    expect(out).toContain("const $v30 = xs.length;");
    expect(out).toContain("hours: Math.trunc(ms / 3600000) % 24");
  });

  it("where one value's move is refused, writes the others in one at a time (react-native-uuid's md5)", () => {
    // `$v40` read before the store to the same element: written into its use after the store it
    // would read the stored value, so the function taken whole does not lift back.
    const stored40 = emitted
      .replace(
        "function parseMs(ms) {",
        "function parseMs(ms, xs) {\n  const $v40 = xs[0];\n  xs[0] = 1;",
      )
      .replace("ms: $v12 });", "ms: $v12, first: $v40 });");
    const m = { inputs: [{ k: "unknown" } as const, { k: "unknown" } as const] };
    const s = [{ name: "parseMs", graph: byMeaning(liftAtom(stored40), m), meaning: m }];
    const out = valuesWrittenIn(stored40, s);
    expect(() => liftBack(out, s)).not.toThrow();
    expect(out).toContain("const $v40 = xs[0];");
    expect(out).toContain("hours: Math.trunc(ms / 3600000) % 24");
    expect(out).toContain("seconds: Math.trunc(ms / 1000) % 60");
  });

  it("writes nothing for a function with no contract, or where the result does not lift back", () => {
    expect(valuesWrittenIn(emitted, [{ name: "parseMs", graph: liftAtom(emitted) }])).toBe(emitted);
    const called = emitted.replace(
      "const $v12 = Math.trunc(ms) % 1000;",
      "const $v12 = Math.trunc(ms) % 1000;\n  g();",
    );
    const calledStored = [
      { name: "parseMs", graph: byMeaning(liftAtom(called), meaning), meaning },
    ];
    const out = valuesWrittenIn(called, calledStored);
    expect(() => liftBack(out, calledStored)).not.toThrow();
  });
});

describe("a postfix update whose copy carries on, written on its name (#1309)", () => {
  const source =
    "export function f(s, v) { let o = 0; for (const c of v) { s[o++] = c; s[o++] = c >> 8; s[o++] = c >> 16; } return o; }";

  it("a chain of them is written `s[o++] = …` with no copy, and computes the same", () => {
    const code = inlined(source);
    expect(code).not.toContain("-(-");
    expect(code.match(/\[\$v\d+\$?\+\+\] = /g)).toHaveLength(3);
    const a: number[] = [];
    const b: number[] = [];
    expect(run(code, [a, [0x10203, 0x40506]])).toBe(runSource(source, [b, [0x10203, 0x40506]]));
    expect(a).toEqual(b);
  });

  it("the update written back after the value's reads is written `xs[i++]` (fnv1a, dag)", () => {
    const src =
      "export function f(q) { let head = 0; let s = 0; while (head < q.length) { const cur = q[head++]; s = s + cur; } return s; }";
    const code = inlined(src);
    expect(code).not.toContain("-(-");
    expect(code).toMatch(/\[head\+\+\]|\[\$v\d+\$?\+\+\]/);
    expect(run(code, [[1, 2, 3]])).toBe(6);
  });

  it("a later read of the name that wants its old value keeps the copy", () => {
    const text = [
      "export function f(s) {",
      "  let o = 0;",
      "  const i = -(-o);",
      "  let t$ = i;",
      "  t$++;",
      "  s[i] = o;",
      "  return t$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(text);
    expect(out).not.toMatch(/= o\+\+/);
    const a: number[] = [];
    const b: number[] = [];
    expect(run(out, [a])).toBe(run(text, [b]));
    expect(a).toEqual(b);
  });
});

describe("an update written through a copy, onto a name that holds what was copied (semver-ts's format, #1667)", () => {
  const text = (between: string) =>
    [
      "export function f(major, build) {",
      "  let version = `${major}.0`;",
      "  let fullVersion = version;",
      between,
      "  if (build.length) {",
      "    let $v14$ = version;",
      '    $v14$ += `+${build.join(".")}`;',
      "    fullVersion = $v14$;",
      "  }",
      "  return [version, fullVersion];",
      "}",
      "",
    ].join("\n");
  const stored = (t: string) => [{ name: "f", graph: liftAtom(t.replace("export ", "")) }];

  it("writes it as the update of that name, the source's `fullVersion += …`, and computes the same", () => {
    const t = text("");
    const out = inlineSingleUse(t, { stored: stored(t) });
    expect(out).toContain('fullVersion += `+${build.join(".")}`;');
    expect(out).not.toContain("$v14$");
    for (const args of [
      [1, ["b"]],
      [2, []],
    ])
      expect(run(out, args)).toEqual(run(t, args));
    expect(() => liftBack(out, stored(t))).not.toThrow();
  });

  it("leaves it where the copied name is written after the copy into the other", () => {
    const t = text('  version += "-x";');
    const out = inlineSingleUse(t, { stored: stored(t) });
    expect(out).not.toContain("fullVersion += ");
    expect(run(out, [1, ["b"]])).toEqual(run(t, [1, ["b"]]));
  });
});

describe("a name the source gives several values of one function, written as one let assigned in turn (#1309)", () => {
  const stored = (source: string, names: Record<string, string>) => [
    { name: "f", graph: liftAtom(source), names },
  ];
  const text = (second: string) =>
    [
      "export function f(a, out) {",
      "  const $v1 = a & 65535;",
      "  out.push($v1 * $v1);",
      "  const $v3 = a >>> 16;",
      `  out.push(${second});`,
      "  return out;",
      "}",
      "",
    ].join("\n");

  it("each value is the source's name, its first the `let` and the rest assigned it, and computes the same", () => {
    const t = text("$v3 * $v3");
    const s = stored(t.replace("export ", ""), { $v1: "limb", $v3: "limb" });
    const out = inlineSingleUse(t, { stored: s });
    expect(out).toContain("let limb = a & 65535;");
    expect(out).toContain("limb = a >>> 16;");
    expect(out).not.toMatch(/\$v[13]\b/);
    expect(run(out, [0x12345678, []])).toEqual(run(t, [0x12345678, []]));
    expect(() => liftBack(out, s)).not.toThrow();
  });

  it("a value read after the name is assigned again keeps the emitter's names", () => {
    const t = text("$v3 * $v1");
    const s = stored(t.replace("export ", ""), { $v1: "limb", $v3: "limb" });
    const out = inlineSingleUse(t, { stored: s });
    expect(out).not.toContain("limb");
    expect(run(out, [0x12345678, []])).toEqual(run(t, [0x12345678, []]));
  });

  it("a value that copies another of the name's goes, not written as the name assigned itself", () => {
    const t = [
      "export function f(a, out) {",
      "  let $v1 = a & 65535;",
      "  out.push($v1 * $v1);",
      "  let $v2 = $v1;",
      "  out.push($v2 + 1);",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const s = stored(t.replace("export ", ""), { $v1: "limb", $v2: "limb" });
    const out = inlineSingleUse(t, { stored: s });
    expect(out).not.toMatch(/limb = limb/);
    expect(run(out, [0x12345678, []])).toEqual(run(t, [0x12345678, []]));
  });

  it("without the source's names (no stored function), nothing is renamed", () => {
    const t = text("$v3 * $v3");
    expect(inlineSingleUse(t)).not.toContain("limb");
  });

  it("values in an arm and before it are one `let` in the block that holds them all (#1667)", () => {
    const t = [
      "export function f(a, c, out) {",
      "  const $v1 = a & 65535;",
      "  out.push($v1 * $v1);",
      "  if (c) {",
      "    const $v3 = a >>> 16;",
      "    out.push($v3 * $v3);",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const s = stored(t.replace("export ", ""), { $v1: "limb", $v3: "limb" });
    const out = inlineSingleUse(t, { stored: s });
    expect(out).toContain("let limb = a & 65535;");
    expect(out).toContain("limb = a >>> 16;");
    expect(out).not.toMatch(/\$v[13]\b/);
    for (const c of [true, false])
      expect(run(out, [0x12345678, c, []])).toEqual(run(t, [0x12345678, c, []]));
    expect(() => liftBack(out, s)).not.toThrow();
  });

  it("a function made inside one is written so too, by its own values' names (#1667)", () => {
    const t = [
      "export function f(a, out) {",
      "  const g = (b) => {",
      "    const $n1_v1 = b & 65535;",
      "    out.push($n1_v1 * $n1_v1);",
      "    const $n1_v3 = b >>> 16;",
      "    out.push($n1_v3 * $n1_v3);",
      "  };",
      "  g(a);",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const s = stored(t.replace("export ", ""), { $n1_v1: "limb", $n1_v3: "limb" });
    const out = inlineSingleUse(t, { stored: s });
    expect(out).toContain("let limb = b & 65535;");
    expect(out).toContain("limb = b >>> 16;");
    expect(run(out, [0x12345678, []])).toEqual(run(t, [0x12345678, []]));
    expect(() => liftBack(out, s)).not.toThrow();
  });
});

describe("an update written through a copy, written on what it updates (#1667)", () => {
  it("the update moves to the write-back past a read of the old value, and computes the same", () => {
    const t = [
      "export function f(a, b, n) {",
      "  const same = [];",
      "  let i = 0;",
      "  while (i < n) {",
      "    if (a[i] !== b[i]) break;",
      "    let $v66$ = i;",
      "    $v66$++;",
      "    same.push(a[i]);",
      "    i = $v66$;",
      "  }",
      "  return same;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).not.toContain("$v66$");
    expect(out).toMatch(/i\+\+/);
    const args = () => [[1, 2, 3, 4], [1, 2, 9, 4], 4];
    expect(run(out, args())).toEqual(run(t, args()));
  });

  it("a member updated through a copy is updated in place", () => {
    const t = [
      "export function f(walk) {",
      "  let $v17$ = walk.next;",
      "  $v17$ += 2;",
      "  walk.next = $v17$;",
      "  return walk;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).toContain("walk.next += 2;");
    expect(out).not.toContain("$v17$");
    expect(run(out, [{ next: 1 }])).toEqual(run(t, [{ next: 1 }]));
  });

  it("a copy read after its update stays", () => {
    const t = [
      "export function f(walk) {",
      "  let $v17$ = walk.next;",
      "  $v17$++;",
      "  walk.next = $v17$;",
      "  return $v17$;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(run(out, [{ next: 1 }])).toEqual(run(t, [{ next: 1 }]));
    expect(out).toMatch(/\$v17\$|walk\.next/);
  });
});

describe("a let with no value that only starts others, written as theirs (#1667)", () => {
  it("`let u; let x = u;` is `let x;`, and computes the same", () => {
    const t = [
      "export function f(c, out) {",
      "  let $v9;",
      "  let x = $v9;",
      "  let y = $v9;",
      "  if (c) {",
      "    x = out.length;",
      "  } else {",
      "    y = out.length + 1;",
      "  }",
      "  out.push(x, y);",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).not.toContain("$v9");
    expect(out).toMatch(/let x;/);
    expect(out).not.toMatch(/= undefined/);
    for (const c of [true, false]) expect(run(out, [c, []])).toEqual(run(t, [c, []]));
  });

  it("a start read as anything else stays", () => {
    const t = [
      "export function f(c, out) {",
      "  let $v9;",
      "  let x = $v9;",
      "  if (c) {",
      "    x = out.length;",
      "  }",
      "  out.push(x, $v9);",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).toContain("$v9");
  });
});

describe("a test that negates a negation, written as what it negates (#2348, double negations)", () => {
  it("`if (!!c)` on a branch with an effect is `if (c)`, and computes the same", () => {
    const t = [
      "export function f(a, s, y) {",
      "  for (const x of a) {",
      "    if (!!s.has(x)) {",
      "      y.push(x);",
      "    }",
      "  }",
      "  return y;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).toContain("if (s.has(x)) {");
    expect(out).not.toMatch(/!!|!\(!/);
    expect(run(out, [[1, 2, 3], new Set([2, 3]), []])).toEqual(
      run(t, [[1, 2, 3], new Set([2, 3]), []]),
    );
  });

  it("a double negation read as a value is not a test and stays", () => {
    const t = ["export function f(m) {", "  const ok = !!m;", "  return ok;", "}", ""].join("\n");
    const out = inlineSingleUse(t);
    expect(out).toMatch(/!!m|!\(!m\)/);
  });
});

describe("a return inside a loop, written back from its loop's flags (#2348, loop returns)", () => {
  it("a return in a loop's else arm, where the flag is set when the test is false, is a return (semverDiff, #1667)", () => {
    const source = [
      "export function f(a, b, unstable) {",
      "  const same = [];",
      "  let change = 'unknown';",
      "  const max = Math.max(a.length, b.length);",
      "  for (let i = 0; i < max; i++) {",
      "    if (a[i] === b[i]) {",
      "      same.push(a[i]);",
      "      continue;",
      "    }",
      "    if (!unstable) {",
      "      change = ['breaking', 'feature', 'fix'][i] ?? 'unknown';",
      "    }",
      "    return { change, diff: [same, b.slice(i)] };",
      "  }",
      "  return { change, diff: [same, []] };",
      "}",
    ].join("\n");
    const code = inlined(source);
    expect(code, code).not.toMatch(/\$v\d+ = false/);
    for (const args of [
      [["1", "2", "3"], ["1", "2", "4"], false],
      [["1", "2"], ["1", "2"], false],
      [["0", "2"], ["0", "3"], true],
    ])
      expect(run(code, args)).toEqual(runSource(source, args));
  });

  it("a return of `true` from a for-of is a return in the loop, and computes the same", () => {
    const t = [
      "export function f(domain, list) {",
      "  let $v30 = false;",
      "  let $v15 = undefined;",
      "  for (const reserved of list) {",
      "    if (!(!$v30)) break;",
      "    const $v8 = domain === reserved || domain.endsWith(`.${reserved}`);",
      "    $v30 = $v8 ? true : $v30;",
      "    $v15 = $v8 ? true : $v15;",
      "    if (!(!$v30)) break;",
      "  }",
      "  if ($v30) {",
      "    return $v15;",
      "  }",
      "  return false;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).toContain("return true;");
    expect(out).not.toMatch(/\$v30|\$v15|break;/);
    for (const d of ["a.com", "x.a.com", "b.org", "c"])
      expect(run(out, [d, ["a.com", "c"]])).toEqual(run(t, [d, ["a.com", "c"]]));
  });

  it("a return from a while, lifted from source, is written back as the return", () => {
    const src = [
      "export function f(q: number[], k: number) {",
      "  let i = 0;",
      "  while (i < q.length) {",
      "    if (q[i] === k) {",
      "      return i;",
      "    }",
      "    i++;",
      "  }",
      "  return -1;",
      "}",
      "",
    ].join("\n");
    const out = inlined(src);
    expect(out).toMatch(/return \$v\d+;\n\s*\}/);
    expect(out).not.toMatch(/break;|!\(!/);
    for (const k of [1, 5, 9])
      expect(run(out, [[1, 3, 5], k])).toEqual(runSource(src, [[1, 3, 5], k]));
  });

  it("a select on a name not the loop's carry outside any loop is not a return", () => {
    const t = [
      "export function f(c, a) {",
      "  let $v1 = 0;",
      "  $v1 = c ? true : $v1;",
      "  return [$v1, a];",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).not.toContain("return true");
    for (const c of [true, false]) expect(run(out, [c, 1])).toEqual(run(t, [c, 1]));
  });
});

describe("an if with an empty then-arm, written on its negated test (#2348, empty blocks)", () => {
  it("`if (c) {} else { B }` is `if (!c) { B }`, and computes the same", () => {
    const t = [
      "export function f(a, n, out) {",
      "  for (const x of a) {",
      "    if (x >= n) {",
      "    } else {",
      "      out.push(x);",
      "    }",
      "    out.push(-x);",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).not.toMatch(/\{\s*\}/);
    expect(out).toContain("if (!(x >= n)) {");
    expect(run(out, [[1, 5, 2, 9], 3, []])).toEqual(run(t, [[1, 5, 2, 9], 3, []]));
  });

  it("`if (!x) {} else { B }` is `if (x) { B }`", () => {
    const t = [
      "export function f(a, s, out) {",
      "  for (const x of a) {",
      "    if (!s.has(x)) {",
      "    } else {",
      "      out.push(x);",
      "    }",
      "    out.push(-x);",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(out).toContain("if (s.has(x)) {");
    expect(out).not.toMatch(/\{\s*\}/);
    expect(run(out, [[1, 2, 3], new Set([2]), []])).toEqual(run(t, [[1, 2, 3], new Set([2]), []]));
  });

  it("an empty arm in front of an `else if` stays, and computes the same", () => {
    const t = [
      "export function f(a, out) {",
      "  for (const x of a) {",
      "    if (x === 0) {",
      "    } else if (x > 0) {",
      "      out.push(x);",
      "    }",
      "    out.push(-x);",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const out = inlineSingleUse(t);
    expect(run(out, [[0, 1, -1, 2], []])).toEqual(run(t, [[0, 1, -1, 2], []]));
  });

  it("the pass on its own writes both, each held to its negations undone", () => {
    const t = [
      "export function f(a, s, n, out) {",
      "  for (const x of a) {",
      "    if (x >= n) {",
      "    } else {",
      "      out.push(x);",
      "    }",
      "    if (!s.has(x)) {",
      "    } else {",
      "      out.push(-x);",
      "    }",
      "    out.push(0);",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n");
    const out = emptyThenArms(new Project({ useInMemoryFileSystem: true }), t);
    expect(out).toContain("if (!(x >= n)) {");
    expect(out).toContain("if (s.has(x)) {");
    expect(out).not.toMatch(/\{\s*\}/);
    const args = [[1, 5, 2, 9], new Set([2, 9]), 3, []];
    expect(run(out, args)).toEqual(run(t, [[1, 5, 2, 9], new Set([2, 9]), 3, []]));
  });

  it("the pass on its own leaves an empty arm with a comment in it", () => {
    const t = [
      "export function f(c, out) {",
      "  if (c) {",
      "    // nothing to do",
      "  } else {",
      "    out.push(1);",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n");
    expect(emptyThenArms(new Project({ useInMemoryFileSystem: true }), t)).toBe(t);
  });
});

describe("a parameter the source wrote as a pattern, written as the pattern (#2348, $ parameters)", () => {
  it("an array pattern and an object pattern, on the pass alone, and computes the same", () => {
    const t = [
      "export function f(pairs, edges, out) {",
      "  pairs.forEach(($n1_v1) => {",
      "    const [k, v] = $n1_v1;",
      "    out.push(k + v);",
      "  });",
      "  return edges.filter(($n2_v1) => {",
      "    const from = $n2_v1.from;",
      "    const there = $n2_v1.to;",
      "    return from < there;",
      "  });",
      "}",
      "",
    ].join("\n");
    const out = parameterPatterns(new Project({ useInMemoryFileSystem: true }), t);
    expect(out).toContain("pairs.forEach(([k, v]) => {");
    expect(out).toContain("edges.filter(({ from, to: there }) => {");
    expect(out).not.toMatch(/\$n\d_v1/);
    const args = () => [
      [
        [1, 2],
        [3, 4],
      ],
      [
        { from: 1, to: 2 },
        { from: 3, to: 1 },
      ],
      [],
    ];
    expect(run(out, args())).toEqual(run(t, args()));
  });

  it("a parameter read again after it is taken apart stays", () => {
    const t = [
      "export function f(pairs) {",
      "  return pairs.map(($n1_v1) => {",
      "    const [k] = $n1_v1;",
      "    return k + $n1_v1.length;",
      "  });",
      "}",
      "",
    ].join("\n");
    expect(parameterPatterns(new Project({ useInMemoryFileSystem: true }), t)).toBe(t);
  });
});
