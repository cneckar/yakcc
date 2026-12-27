import { Project, ts } from "ts-morph";
// SPDX-License-Identifier: Apache-2.0
/**
 * Type inference over the graph (#1277, T1). The contract's types seed the parameters; every value's
 * inferred type is checked against what TypeScript infers for the same value in the emitted code,
 * annotated from the same contract. Integer and float are kept apart where TypeScript cannot.
 */
import { describe, expect, it } from "vitest";
import { EMIT_CASES } from "./__fixtures__/emit-cases.js";
import { byMeaning } from "./by-meaning.js";
import { emitTypeScript } from "./emit-ts.js";
import {
  type DucType,
  declaredTypeScript,
  inferTypes,
  parseType,
  typeToText,
  typeToTypeScript,
} from "./infer-types.js";
import { liftAtom } from "./lift.js";

/** The contract a source declares: its parameter and result annotations. */
function signatureOf(source: string): { inputs: string[]; output?: string } {
  const sf = ts.createSourceFile("s.ts", source, ts.ScriptTarget.Latest, true);
  const fn = sf.statements.find(ts.isFunctionDeclaration);
  if (fn === undefined) throw new Error("no function");
  return {
    inputs: fn.parameters.map((p) => p.type?.getText(sf) ?? "unknown"),
    ...(fn.type !== undefined ? { output: fn.type.getText(sf) } : {}),
  };
}

/** TypeScript's widened type of each `const $vN` of the emitted code. */
function typescriptTypes(code: string): Map<string, string> {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      strict: true,
      target: ts.ScriptTarget.ES2022,
      lib: ["lib.es2022.d.ts"],
      noEmit: true,
    },
  });
  const sf = project.createSourceFile("/emitted.ts", code);
  const checker = project.getTypeChecker().compilerObject;
  const out = new Map<string, string>();
  for (const d of sf.getDescendantsOfKind(ts.SyntaxKind.VariableDeclaration)) {
    const name = d.getName();
    if (!/^\$v\d+$/.test(name)) continue;
    const t = checker.getBaseTypeOfLiteralType(
      checker.getTypeAtLocation(d.getNameNode().compilerNode),
    );
    out.set(name.slice(1), checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation));
  }
  return out;
}

/** Both sides as TypeScript writes them, members in order, so `{ a: number; }` and `{ a: number }` agree. */
const normal = (text: string): string => typeToTypeScript(parseType(text));

describe("type inference against TypeScript's (#1277)", () => {
  for (const tc of EMIT_CASES) {
    it(`agrees with TypeScript on every value: ${tc.name}`, () => {
      const g = liftAtom(tc.source);
      const sig = signatureOf(tc.source);
      const report = inferTypes(g, {
        inputs: sig.inputs.map(parseType),
        ...(sig.output !== undefined ? { output: parseType(sig.output) } : {}),
      });
      expect(report.mismatches).toEqual([]);
      const theirs = typescriptTypes(emitTypeScript(g, sig));
      const disagreements: string[] = [];
      for (const [v, t] of theirs) {
        const ours = report.types.get(v as never);
        if (ours === undefined || ours.k === "unknown" || t === "any" || t === "unknown") continue;
        // A closure is typed at each of its calls (their results are compared), not as a value.
        if (ours.k === "fn") continue;
        // A `let` that starts undefined: TypeScript gives it the type of that first value where it
        // is declared, the graph the type of every value it is assigned (a loop's carry).
        if (t === "undefined" && ours.k === "union" && ours.of.some((m) => m.k === "undefined"))
          continue;
        // An array of values the graph does not know: no type to compare.
        if (ours.k === "array" && ours.of?.k === "unknown" && t.endsWith("[]")) continue;
        if (normal(typeToTypeScript(ours)) !== normal(t))
          disagreements.push(`${v}: ours ${typeToTypeScript(ours)}, TypeScript ${t}`);
      }
      expect(disagreements).toEqual([]);
    });
  }

  it("knows most values: few are left unknown", () => {
    let known = 0;
    let total = 0;
    for (const tc of EMIT_CASES) {
      const sig = signatureOf(tc.source);
      const report = inferTypes(liftAtom(tc.source), { inputs: sig.inputs.map(parseType) });
      for (const t of report.types.values()) {
        total++;
        if (t.k !== "unknown") known++;
      }
    }
    expect(known / total).toBeGreaterThan(0.8);
  });
});

describe("integer and float (#1277)", () => {
  const infer = (src: string, inputs: string[]): DucType | undefined =>
    inferTypes(liftAtom(src), { inputs: inputs.map(parseType) }).results[0];

  it("the contract's language says integer and float; TypeScript reads both as number", () => {
    expect(typeToText(parseType("integer[]"))).toBe("integer[]");
    expect(typeToTypeScript(parseType("{ n: integer; x: float }"))).toBe(
      "{ n: number; x: number }",
    );
  });

  it("integer arithmetic stays integer, division is float, mixing is number", () => {
    expect(
      infer("export function f(a: number, b: number) { return a * b + 1; }", [
        "integer",
        "integer",
      ]),
    ).toEqual({ k: "num", n: "integer" });
    expect(
      infer("export function f(a: number, b: number) { return a / b; }", ["integer", "integer"]),
    ).toEqual({ k: "num", n: "float" });
    expect(
      infer("export function f(a: number, b: number) { return a + b; }", ["integer", "float"]),
    ).toEqual({ k: "num", n: "float" });
  });

  it("lengths, indexes and Math.floor are integers", () => {
    expect(
      infer("export function f(s: string) { return s.length + s.indexOf('a'); }", ["string"]),
    ).toEqual({ k: "num", n: "integer" });
    expect(infer("export function f(x: number) { return Math.floor(x / 2); }", ["float"])).toEqual({
      k: "num",
      n: "integer",
    });
  });

  it("a plain number, and an array with no element, are reported as ambiguous", () => {
    const r = inferTypes(
      liftAtom("export function f(a: number) { const xs = []; return a + 1; }"),
      { inputs: [parseType("number")] },
    );
    expect(r.ambiguities.some((a) => /integer or float/.test(a.reason))).toBe(true);
    const e = inferTypes(liftAtom("export function f() { return []; }"), { inputs: [] });
    expect(e.ambiguities.some((a) => /no element/.test(a.reason))).toBe(true);
  });

  it("a loop's carried value is the fixpoint of its start and next values", () => {
    expect(
      infer(
        "export function f(n: number) { let s = 0; let i = 0; while (i < n) { s = s + i / 2; i = i + 1; } return s; }",
        ["integer"],
      ),
    ).toEqual({
      k: "num",
      n: "number",
    });
    expect(
      infer(
        "export function f(n: number) { let s = 0; for (let i = 0; i < n; i = i + 1) { s = s + i; } return s; }",
        ["integer"],
      ),
    ).toEqual({
      k: "num",
      n: "integer",
    });
  });

  it("a value carried through a property read of itself is widened, and the fixpoint ends", () => {
    // root-names.ts's factoryBodies: `e` gains a field each round of its loop, and its type doubled
    // each round with no end; the nightly's shave of that file never finished.
    const src = `export function f(sf) {
  const out = [];
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st)) continue;
    let e = st.expression;
    while (ts.isParenthesizedExpression(e) || ts.isPrefixUnaryExpression(e))
      e = ts.isParenthesizedExpression(e) ? e.expression : e.operand;
    if (!ts.isCallExpression(e)) continue;
    let callee = e.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    for (const g of [callee, ...e.arguments])
      if ((ts.isFunctionExpression(g) || ts.isArrowFunction(g)) && g.body && ts.isBlock(g.body))
        out.push(g.body.statements);
  }
  return out;
}`;
    const r = inferTypes(liftAtom(src), {
      inputs: [parseType("unknown")],
      output: parseType("unknown"),
    });
    const longest = Math.max(...[...r.types.values()].map((t) => typeToText(t).length));
    expect(longest).toBeLessThan(200);
  }, 30_000);

  it("a closure's result is inferred at its call", () => {
    expect(
      infer("export function f(k: number) { const add = (y: number) => y + k; return add(1); }", [
        "integer",
      ]),
    ).toEqual({ k: "num", n: "integer" });
  });

  it("a result that does not fit the contract is a mismatch", () => {
    const r = inferTypes(liftAtom("export function f(a: number) { return String(a); }"), {
      inputs: [parseType("integer")],
      output: parseType("integer"),
    });
    expect(r.mismatches.length).toBe(1);
  });
});

describe("the emitter annotates from the contract (#1277)", () => {
  it("parameters and the result carry the contract's types", () => {
    const code = emitTypeScript(liftAtom("export function f(a, b) { return a + b; }"), {
      inputs: ["integer", "float"],
      output: "float",
    });
    expect(code).toContain("export function f($v0: number, $v1: number): number {");
  });
});

describe("a return inside a loop (#1652)", () => {
  // A loop that returns carries a flag that it returned and the value it returned, the value
  // starting as undefined. After the loop the value is read only where the flag is true: its type
  // is what was returned, not that or undefined. zlib's deflate and inflate functions, raised from
  // C, were refused by a receiver's type check for it.
  const mismatches = (body: string): string[] =>
    inferTypes(liftAtom(`export function f(n: number): number {\n${body}\n}`), {
      inputs: [parseType("number")],
      output: parseType("number"),
    }).mismatches;

  it("is what the loop returned where it returned", () => {
    for (const body of [
      "while (n < 10) { if (n === 5) { return 1; } n = n + 1; }\nreturn 2;",
      "for (;;) { if (n > 3) { return 1; } if (n < 0) { break; } n = n + 1; }\nreturn 2;",
      // A loop that runs until it returns: after it, the function has returned.
      "for (;;) { if (n > 3) { return 1; } n = n + 1; }",
      'for (;;) { if (n > 3) { return 1; } n = n + 1; }\nthrow new Error("unreachable");',
      // C's `for (;;)` as the C front end raises it.
      'for (; true; ) { if (n > 3) { return 1; } n = n + 1; }\nthrow new Error("unreachable");',
      // As llvmToC and the C front end write a body: a block, then the unreachable trap.
      '{\nfor (;;) { if (n > 3) { return 1; } if (n < 0) { break; } n = n + 1; }\nreturn 2;\n}\nthrow new Error("unreachable");',
      // A return in an inner loop: the outer loop takes its flag and value together.
      "for (let i = 0; i < n; i = i + 1) { for (let j = 0; j < n; j = j + 1) { if (i * j === 6) { return i; } } }\nreturn -1;",
    ])
      expect(mismatches(body), body).toEqual([]);
  });

  it("does not take a C function's capitalized name for a constructor", () => {
    // `return UNIT__yk(s, i);` as the C front end raises a call of `static inline uint16_t UNIT`.
    for (const body of ["return UNIT__yk(n, 1);", "return UNIT(n);", "return EVP_Size(n);"])
      expect(mismatches(body), body).toEqual([]);
    // A constructor called as a function still makes its object, which is not a number.
    expect(mismatches('return Widget("x");').join()).toMatch(/Widget/);
  });

  it("has no result to check where the function never returns", () => {
    // C's `exit(code);` at the end of a function declared to return a value, as the C front end
    // raises it: no return on any path, and a throw nothing guards.
    for (const body of [
      'throw new Error("unreachable");',
      'if (n > 0) { n = n + 1; }\nthrow new Error("unreachable");',
    ])
      expect(mismatches(body), body).toEqual([]);
    // A throw some path skips leaves an end the function can fall off: undefined.
    for (const body of [
      'if (n > 0) { throw new Error("no"); }',
      'while (n > 0) { throw new Error("no"); }',
      "n = n + 1;",
    ])
      expect(mismatches(body).join(), body).toMatch(/undefined/);
  });

  it("is still undefined where the function can end without returning", () => {
    for (const body of [
      "while (n < 10) { if (n === 5) { return 1; } n = n + 1; }",
      "for (;;) { if (n > 3) { return 1; } if (n < 0) { break; } n = n + 1; }",
      "for (let i = 0; i < n; i = i + 1) { for (let j = 0; j < n; j = j + 1) { if (i * j === 6) { return i; } } }",
      "while (n < 10) { if (n === 5) { return undefined; } n = n + 1; }\nreturn 2;",
    ])
      expect(mismatches(body).join(), body).toMatch(/undefined/);
    // And every value returned counts.
    expect(
      mismatches(
        'while (n < 10) { if (n === 5) { return 1; } if (n === 7) { return "x"; } n = n + 1; }\nreturn 2;',
      ).join(),
    ).toMatch(/string/);
  });
});

describe("a loop's returns in branches of branches (#1652)", () => {
  // Each block is a join of two sides that may each return, so both read the flag and value before
  // it: n blocks have 2^n paths to the loop's start. Read once per pair, as llhttp's dispatch needs
  // (whose result outgrew an array's length), the result is still what was returned.
  it("is what was returned, read once per pair of selections", () => {
    const blocks = Array.from(
      { length: 40 },
      (_, i) =>
        `    if (p[i] > ${i}) { if (p[i] === ${2 * i}) return ${i}; } else { if (p[i] === ${2 * i + 1}) return ${-i}; }`,
    ).join("\n");
    const src = `export function run(p: number[]): number {
  for (let k = 0; k < p.length; k++) {
${blocks}
  }
  throw new Error("unreachable");
}`;
    const report = inferTypes(liftAtom(src), {
      inputs: [parseType("number[]")],
      output: parseType("number"),
    });
    expect(report.results).toEqual([{ k: "num", n: "integer" }]);
    expect(report.mismatches).toEqual([]);
  });
});

describe("returns in branches, then a throw (#1652)", () => {
  // A raised C function whose end C cannot reach ends in an unreachable trap. Where its returns lie
  // in branches (an `if` that returns, then `abort()`; a switch whose cases return), a path that has
  // not returned reaches the throw: the result is what was returned, not that or undefined.
  const mismatches = (body: string): string[] =>
    inferTypes(liftAtom(`export function f(n: number, m: number): number {\n${body}\n}`), {
      inputs: [parseType("number"), parseType("number")],
      output: parseType("number"),
    }).mismatches;

  it("is what was returned", () => {
    for (const body of [
      'if (n >= 0) { return n * 2; }\nthrow new Error("unreachable");',
      'if (n === 0) { if (m !== 0) { return m; } return 0; }\nthrow new Error("unreachable");',
      'if (n === 0) { return 1; } else { if (m) { return 2; } throw new Error("x"); }',
      // A switch whose cases return or fall through to one that does (llhttp_finish).
      'switch (n) { case 0: if (m !== 0) { return m; } case 1: return 0; }\nthrow new Error("unreachable");',
      // And after an early return, the switch and the throw in its else (llhttp_finish's shape).
      'if (m < 0) { return 0; }\nswitch (n) { case 0: if (m !== 0) { return m; } case 1: return 0; }\nthrow new Error("unreachable");',
    ])
      expect(mismatches(body), body).toEqual([]);
  });

  it("is still undefined where the function can end without returning", () => {
    for (const body of [
      "if (n) { return 7; }",
      'if (n) { if (m) { throw new Error("x"); } } else { return 1; }',
      "switch (n) { case 0: if (m !== 0) { return m; } case 1: return 0; }",
      "if (m < 0) { return 0; }\nswitch (n) { case 0: if (m !== 0) { return m; } case 1: return 0; }",
    ])
      expect(mismatches(body).join(), body).toMatch(/undefined/);
  });
});

describe("an operand that may be a BigInt (#1760, format version 4)", () => {
  const VALUES: Record<string, readonly unknown[]> = {
    number: [3, -2.5, 0],
    bigint: [3n, -2n],
    string: ["7", ""],
    unknown: [3, -2.5, 3n, -2n, "7", true, undefined, null],
  };
  const declared = (t: string) => (t === "unknown" ? "" : `: ${t}`);
  /** Whether the inferred type is true of a value. */
  const fits = (t: DucType, v: unknown): boolean => {
    if (t.k === "unknown") return true;
    if (t.k === "union") return t.of.some((x) => fits(x, v));
    if (t.k === "num") return typeof v === "number" && (t.n !== "integer" || Number.isInteger(v));
    if (t.k === "bigint") return typeof v === "bigint";
    if (t.k === "string") return typeof v === "string";
    if (t.k === "boolean") return typeof v === "boolean";
    return true;
  };
  /** Every way the inferred result of `body` over `a` and `b` is not the value JavaScript gives. */
  const unsound = (ta: string, tb: string, body: string): string[] => {
    const src = `export function f(a${declared(ta)}, b${declared(tb)}) { ${body} }`;
    const type = inferTypes(liftAtom(src), {
      inputs: [ta, tb].map((t) => (t === "unknown" ? { k: "unknown" } : parseType(t))),
    }).results[0] as DucType;
    const run = new Function("a", "b", body) as (a: unknown, b: unknown) => unknown;
    const out: string[] = [];
    for (const a of VALUES[ta] ?? [])
      for (const b of VALUES[tb] ?? []) {
        let v: unknown;
        try {
          v = run(a, b);
        } catch {
          continue;
        }
        if (!fits(type, v)) out.push(`${body} on (${ta}, ${tb}) is ${typeToText(type)}`);
      }
    return out;
  };

  it("no operator's inferred result is a Number when JavaScript gives a BigInt", () => {
    const bodies = [
      ...["&", "|", "^", "<<", ">>", ">>>", "+", "-", "*", "%", "**"].map(
        (op) => `return a ${op} b;`,
      ),
      "return -a;",
      "return ~a;",
      "return +a;",
      "let x = a; x++; return x;",
      "let x = a; --x; return x;",
    ];
    const kinds = Object.keys(VALUES);
    const found = kinds.flatMap((ta) =>
      kinds.flatMap((tb) => bodies.flatMap((body) => unsound(ta, tb, body))),
    );
    expect([...new Set(found)]).toEqual([]);
  });

  it("a BigInt operand gives a BigInt; a Number operand gives an integer; neither known, not known", () => {
    const infer = (body: string, inputs: string[]) =>
      typeToText(
        inferTypes(liftAtom(`export function f(a, b) { ${body} }`), {
          inputs: inputs.map((t) => (t === "unknown" ? { k: "unknown" } : parseType(t))),
        }).results[0] as DucType,
      );
    expect(infer("return a & b;", ["bigint", "bigint"])).toBe("bigint");
    expect(infer("return a & b;", ["bigint", "unknown"])).toBe("bigint");
    // A Number with a BigInt throws, so a Number operand makes the result a Number.
    expect(infer("return a | 0;", ["unknown", "unknown"])).toBe("integer");
    expect(infer("return a | b;", ["unknown", "unknown"])).toBe("unknown");
    expect(infer("return a >>> b;", ["unknown", "unknown"])).toBe("integer");
    expect(infer("return ~a;", ["bigint", "unknown"])).toBe("bigint");
    expect(infer("return -a;", ["integer", "unknown"])).toBe("integer");
    expect(infer("return -a;", ["unknown", "unknown"])).toBe("unknown");
    expect(infer("return +a;", ["unknown", "unknown"])).toBe("number");
  });
});

describe("the contract's result type, checked only where a mismatch is proved", () => {
  const mismatches = (src: string, inputs: string[], output: string) =>
    inferTypes(liftAtom(src), { inputs: inputs.map(parseType), output: parseType(output) })
      .mismatches;

  it("a type predicate is a boolean result; an assertion returns nothing", () => {
    expect(parseType("x is string")).toEqual({ k: "boolean" });
    expect(parseType("this is Foo<T>")).toEqual({ k: "boolean" });
    expect(parseType("asserts x is string")).toEqual({ k: "void" });
    expect(
      mismatches(
        "export function f(x: unknown): x is string { return typeof x === 'string'; }",
        ["unknown"],
        "x is string",
      ),
    ).toEqual([]);
  });

  it("a type the inference does not model (an alias, interface or type parameter) proves nothing", () => {
    expect(
      mismatches(
        "export function ok(value) { return { status: 'valid', value }; }",
        ["unknown"],
        "OK<T>",
      ),
    ).toEqual([]);
    expect(
      mismatches("export function f(x) { return new Proxy(x, {}); }", ["unknown"], "T"),
    ).toEqual([]);
  });

  it("a value known only by a name, or an unknown method's result, proves nothing", () => {
    expect(
      mismatches("export function f(e) { return e.message || e.name; }", ["unknown"], "string"),
    ).toEqual([]);
  });

  it("an array literal it only returns has its length against a tuple (#2306; the steward, 12-24 11:45)", () => {
    // diff's `leadingAndTrailingWs`, declared `[string, string]`, which the commons refused.
    expect(
      mismatches(
        "export function f(s, seg) { if (!seg) return [lead(s), trail(s)]; return [s.trim(), s.trim()]; }",
        ["string", "unknown"],
        "[string, string]",
      ),
    ).toEqual([]);
    // An optional element may be left out; a missing required one may not.
    expect(
      mismatches("export function f(s) { return [s.trim()]; }", ["string"], "[string, string?]"),
    ).toEqual([]);
    // split-on-first's `[]` is not `[string, string?]`, which TypeScript also refuses.
    const splitOnFirst =
      "export function f(s, sep) { const i = s.indexOf(sep); if (i === -1) return []; return [s.slice(0, i), s.slice(i + 1)]; }";
    expect(mismatches(splitOnFirst, ["string", "string"], "[string, string?]")).toHaveLength(1);
    // An element of the wrong type, and an array whose length a `push` or a spread changes.
    expect(
      mismatches(
        "export function f(s) { return [s.length, s.length]; }",
        ["string"],
        "[string, string]",
      ),
    ).toEqual(["the result is integer[], and the contract says [string, string]"]);
    expect(
      mismatches(
        "export function f(s) { const r = [s]; r.push(s); return r; }",
        ["string"],
        "[string, string]",
      ),
    ).toHaveLength(1);
    expect(
      mismatches(
        "export function f(s, xs) { return [s, ...xs]; }",
        ["string", "string[]"],
        "[string, string]",
      ),
    ).toHaveLength(1);
  });

  it("a typeof test narrows what its branch returns (#2306: bytes' parse)", () => {
    // bytes' `parse(val: number | string): number | null`, cut to its branches.
    const parse =
      "export function f(val) { if (typeof val === 'number' && !isNaN(val)) { return val; } if (typeof val !== 'string') { return null; } return parseInt(val, 10); }";
    expect(mismatches(parse, ["number | string"], "number | null")).toEqual([]);
    // Through `!` and `||`: neither test holds, so `val` is neither a string nor a boolean.
    expect(
      mismatches(
        "export function f(val) { if (!(typeof val === 'string' || typeof val === 'boolean')) { return val; } return 0; }",
        ["number | string | boolean"],
        "number",
      ),
    ).toEqual([]);
    // A test of another value narrows nothing.
    expect(
      mismatches(
        "export function f(val, other) { if (typeof other === 'number') { return val; } return 0; }",
        ["number | string", "unknown"],
        "number",
      ),
    ).toEqual(["the result is number | string, and the contract says number"]);
    // The branch that the test rules out still returns a string, which the contract does not say.
    expect(
      mismatches(
        "export function f(val) { if (typeof val === 'number') { return 0; } return val; }",
        ["number | string"],
        "number",
      ),
    ).toEqual(["the result is number | string, and the contract says number"]);
    // `a && b` failing says nothing of either.
    expect(
      mismatches(
        "export function f(val, ok) { if (typeof val === 'number' && ok) { return 0; } return val; }",
        ["number | string", "boolean"],
        "number",
      ),
    ).toEqual(["the result is number | string, and the contract says number"]);
    // An object's structure may be a function: a `typeof` test does not rule it out.
    expect(
      mismatches(
        "export function f(val) { if (typeof val === 'function') { return 0; } return val; }",
        ["{ length: number } | number"],
        "number",
      ),
    ).toEqual(["the result is number | { length: number }, and the contract says number"]);
  });

  it("an instance of a class it does not model proves nothing against an object (#2306: fs.scandir)", () => {
    // @nodelib/fs.scandir's `createDirentFromStats`, declared to return its `Dirent` interface.
    const make = "export function f(name, stats) { return new DirentFromStats(name, stats); }";
    expect(
      mismatches(make, ["string", "unknown"], "{ name: string; isFile: () => boolean }"),
    ).toEqual([]);
    expect(mismatches(make, ["string", "unknown"], "string")).toEqual([
      "the result is DirentFromStats, and the contract says string",
    ]);
  });

  it("a variable its closures share is not known from where it is made (#2306: diff's parsePatch)", () => {
    const shared =
      "export function f(s) { const list = []; function add(x) { list.push({ text: x }); } add(s); return list; }";
    const lifted = liftAtom(shared);
    // The lifter gives the shared variable a cell, written with `.value=` and read at the result.
    expect(lifted.nodes.some((n) => n.kind === "op" && n.label === ".value=")).toBe(true);
    expect(mismatches(shared, ["string"], "{ text: string }[]")).toEqual([]);
    // A result computed from it is still held to the contract.
    expect(
      mismatches(
        "export function f(s) { let n = 0; const inc = () => { n++; }; inc(); return n > 0; }",
        ["string"],
        "string",
      ),
    ).toEqual(["the result is boolean, and the contract says string"]);
  });

  it("a mismatch the inference proves is still one", () => {
    expect(
      mismatches("export function f(a: number) { return a > 1; }", ["number"], "string"),
    ).toEqual(["the result is boolean, and the contract says string"]);
    expect(
      mismatches(
        "export function f(a: number) { return String(a); }",
        ["number"],
        "Map<string, number>",
      ),
    ).toHaveLength(1);
  });
});

describe("array destructuring agrees with the index read (the steward, #1667 12-23 12:45, item 3)", () => {
  const check = (body: string, input: string, output: string) =>
    inferTypes(liftAtom(`export function f(s) { ${body} }`), {
      inputs: [parseType(input)],
      output: parseType(output),
    }).mismatches;

  it("an element taken by destructuring is held to the contract as `xs[i]` is", () => {
    const cases: [string, string, string, string][] = [
      ["const [a] = s; return a;", "return s[0];", "string[]", "string"],
      ["const [a] = s; return a;", "return s[0];", "number[]", "string"],
      ["const [, b] = s; return b;", "return s[1];", "string[]", "boolean"],
      ["const [a] = s; return a;", "return s[0];", "[number, string]", "number | string"],
      ['const [a] = s.split("."); return a;', 'return s.split(".")[0];', "string", "string"],
      ["const [a] = s; return a;", "return s[0];", "unknown", "string"],
      ["const [a, ...rest] = s; return a;", "return s[0];", "string[]", "string"],
    ];
    for (const [destructured, indexed, input, output] of cases)
      expect(check(destructured, input, output), destructured).toEqual(
        check(indexed, input, output),
      );
    // Where it fits, both pass; where it does not, the element's own type is named.
    expect(check("const [a] = s; return a;", "number[]", "string")).toEqual([
      "the result is number, and the contract says string",
    ]);
  });

  it("@suchipi/femver's `parse`, which the commons refused at `types`, fits its contract", () => {
    const parse =
      'const [major, minor, patch] = s.split(".").map((part) => parseInt(part, 10)); return { major, minor, patch };';
    expect(check(parse, "string", "{ major: number; minor: number; patch: number }")).toEqual([]);
  });

  it("nothing else loses its `undefined`", () => {
    expect(check("return s.find((x) => x > 1);", "number[]", "number")).toEqual([
      "the result is number | undefined, and the contract says number",
    ]);
    expect(check("let v; if (s.length > 0) v = s[0]; return v;", "number[]", "number")).toEqual([
      "the result is number | undefined, and the contract says number",
    ]);
  });

  it("chooses no operation anew: a destructured element is still ECMAScript's, as in format 7", () => {
    const chosen = (body: string) =>
      byMeaning(liftAtom(`export function f(s) { ${body} }`), {
        inputs: [parseType("number[]")],
        output: parseType("number"),
      }).nodes.map((n) => n.label);
    expect(chosen("const [a, b] = s; return a + b;")).not.toContain("f64.add");
    expect(chosen("return s[0] + s[1];")).toContain("f64.add");
  });
});

describe("a loop the lifter only summarizes (#2128: rimraf)", () => {
  it("gives what it does not know as unknown, and inference does not throw", () => {
    // `do { try … finally … } while (true)` was an opaque `DoStatement#…`, a loop node with no body,
    // until the lifter took the continue after the try (#2354); a loop it summarizes is that node
    // without its body, which is what inference meets.
    const lifted = liftAtom(
      "function retry(f) { var r; do { var threw = true; try { r = f(); threw = false; } finally { if (threw) continue; } } while (true); return r; }",
    );
    const g = {
      ...lifted,
      nodes: lifted.nodes.map((n) => (n.kind === "loop" ? { ...n, loop: undefined } : n)),
    };
    const walk = (x: typeof g): boolean =>
      x.nodes.some(
        (n) =>
          (n.kind === "loop" && n.loop === undefined) ||
          (n.closure !== undefined && walk(n.closure)),
      );
    expect(walk(g)).toBe(true);
    expect(() => inferTypes(g, { inputs: [parseType("unknown")] })).not.toThrow();
  });
});

describe("declaredTypeScript writes `boolean` where the contract spells its two members (#1667)", () => {
  it("`false | true` as `boolean`, the rest of a union kept", () => {
    expect(declaredTypeScript("false | true")).toBe("boolean");
    expect(declaredTypeScript("false | true", true)).toBe("boolean | undefined");
    expect(declaredTypeScript("string | false | true | undefined")).toBe(
      "string | boolean | undefined",
    );
    expect(declaredTypeScript("{ a: false | true; }")).toBe("{ a: boolean; }");
    expect(declaredTypeScript("false | undefined")).toBe("false | undefined");
  });
});
