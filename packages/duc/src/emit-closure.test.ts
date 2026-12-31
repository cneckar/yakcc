// SPDX-License-Identifier: Apache-2.0
/**
 * A closure emitted to each backend (#1651): atoms that reference each other by name, one of them
 * recursive, written as one library and run, for each target, where its tools are here; the same
 * closure gives the same bytes; a backend that lowers one function refuses a closure of more.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ts } from "ts-morph";
import { afterAll, describe, expect, it } from "vitest";
import { canRun, decode, encode, has } from "./__fixtures__/native-harness.js";
import { graphIdentity } from "./canonical.js";
import { linkReferences } from "./closure.js";
import {
  CLOSURE_BACKENDS,
  ClosureEmitError,
  EMIT_TARGETS,
  type EmittedFile,
  type GraphClosure,
  REQUIRE_TEXT,
  cValueLeavesFor,
  emitClosure,
  functionTypeOf,
  inertModule,
  inlined,
} from "./emit-closure.js";
import { emitJvm, jdkAvailable, runJvm } from "./emit-jvm.js";
import { emitWasmGc, instantiateWasmGc } from "./emit-wasm-gc.js";
import { liftAtom } from "./lift.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-emit-closure-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Each atom's references linked to the contracts of the closure's atoms (named as here). */
const linked = (source: string, names: readonly string[]) =>
  linkReferences(liftAtom(source), (l) =>
    names.includes(l.symbol) ? `spec-${l.symbol}` : undefined,
  );

const NAMES = ["inc", "twice", "fact"];
const CLOSURE: GraphClosure = {
  atoms: [
    { name: "inc", graph: linked("function inc(x) { return x + 1; }", NAMES) },
    {
      name: "twice",
      graph: linked("function twice(x) { return inc(inc(x)); }", NAMES),
      signature: { inputs: ["number"], output: "number" },
    },
    {
      name: "fact",
      graph: linked("function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }", NAMES),
      signature: { inputs: ["number"], output: "number" },
    },
  ],
  exports: ["twice", "fact"],
};
const CALLS: [string, number, number][] = [
  ["twice", 1, 3],
  ["twice", 40, 42],
  ["fact", 5, 120],
  ["fact", 1, 1],
];

/** A backend's files written under a directory of their own. */
function written(target: string, files: readonly EmittedFile[]): string {
  const dir = join(work, target);
  for (const f of files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true });
    writeFileSync(join(dir, f.path), f.contents);
  }
  return dir;
}

const run = (cmd: string, args: string[], cwd: string): string => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr}${r.error?.message ?? ""}`);
  return r.stdout;
};

describe("a closure emitted to each backend (#1651)", () => {
  it("every backend is a pure function of the closure: the same bytes twice", () => {
    for (const target of EMIT_TARGETS) {
      if (target === "native" && !canRun("x86_64-linux")) continue;
      const closure = CLOSURE;
      const a = emitClosure(closure, target);
      const b = emitClosure(closure, target);
      expect(a.map((f) => f.path)).toEqual(b.map((f) => f.path));
      a.forEach((f, i) =>
        expect(Buffer.from(f.contents).equals(Buffer.from(b[i]?.contents ?? ""))).toBe(true),
      );
    }
  }, 600_000);

  it("ts: one module, the roots exported, the others not", async () => {
    // (Untyped: the module is run by Node as JavaScript.)
    const [file] = CLOSURE_BACKENDS.ts.lower({
      ...CLOSURE,
      atoms: CLOSURE.atoms.map(({ signature: _, ...a }) => a),
    });
    const text = String(file?.contents);
    expect(text).toMatch(/^function inc\(/m);
    expect(text).toMatch(/^export function twice\(/m);
    expect(text).toMatch(/^export function fact\(/m);
    const dir = written("ts", [{ path: "closure.mjs", contents: text }]);
    const m = (await import(pathToFileURL(join(dir, "closure.mjs")).href)) as Record<
      string,
      (x: number) => number
    >;
    expect(Object.keys(m).sort()).toEqual(["fact", "twice"]);
    for (const [f, x, want] of CALLS) expect(m[f]?.(x)).toBe(want);
  });

  it("ts: the runtime primitives a closure uses are written into it, once each, and it runs (#2004)", async () => {
    const [file] = CLOSURE_BACKENDS.ts.lower({
      atoms: [
        { name: "a", graph: liftAtom("function a() { try { return 1; } catch { return 2; } }") },
        {
          name: "b",
          graph: liftAtom(
            "async function b() { try { return 1; } catch { return 2; } finally { try { await 0; } catch { } } }",
          ),
        },
        {
          name: "c",
          graph: liftAtom(
            "function c(o) { const { x, ...rest } = o; try { return Object.keys(rest).join(); } catch { return x; } }",
          ),
        },
        {
          name: "d",
          graph: liftAtom(
            "async function d(o) { const { x, ...rest } = o; try { await 0; return x; } catch { return 0; } }",
          ),
        },
      ],
      exports: ["a", "b", "c", "d"],
    });
    const text = String(file?.contents);
    // `@yakcc/duc` is not published: nothing is imported from it.
    expect(text).not.toMatch(/@yakcc\/duc/);
    expect(text.split("\n").filter((l) => l.startsWith("import "))).toEqual([]);
    for (const f of ["__yakccTryAsync", "__yakccObjectRest"])
      expect(text.match(new RegExp(`function\\*? ${f}\\(`, "g"))).toHaveLength(1);
    // A sync try is a `try` statement (#2124): its primitive is not written.
    expect(text).not.toMatch(/__yakccTry\(/);
    expect(text).not.toMatch(/__yakccTryGen\(/);
    // Its own file name: a module already imported under a URL is not loaded again.
    const dir = written("ts", [{ path: "primitives.mjs", contents: text }]);
    const m = (await import(pathToFileURL(join(dir, "primitives.mjs")).href)) as Record<
      string,
      (...a: unknown[]) => unknown
    >;
    expect(m.a?.()).toBe(1);
    expect(await m.b?.()).toBe(1);
    expect(m.c?.({ x: 1, y: 2, z: 3 })).toBe("y,z");
    expect(await m.d?.({ x: 5, y: 2 })).toBe(5);
  });

  it("ts: a try statement is written as a `try`, not as closures and a call, and computes what its source does (#2124)", async () => {
    const SOURCES: [string, string][] = [
      [
        "caught",
        "function caught(x) { try { if (x > 2) throw new Error('big ' + x); return x * 2; } catch (e) { return e.message; } }",
      ],
      [
        "destructured",
        "function destructured(x) { try { if (x) throw { code: x }; return 'none'; } catch ({ code }) { return 'code ' + code; } }",
      ],
      [
        "finalized",
        "function finalized(x) { const log = []; try { log.push('t'); if (x) throw 1; } finally { log.push('f'); } return log.join(); }",
      ],
      [
        "overridden",
        "function overridden(x) { try { if (x) throw new Error('lost'); return 'body'; } catch (e) { return 'handler'; } finally { if (x > 1) return 'finally'; } }",
      ],
      [
        "rethrown",
        "function rethrown(x) { try { try { throw x; } finally { x = x + 1; } } catch (e) { return [e, x]; } }",
      ],
      [
        "looped",
        "function looped(n) { let s = 0; for (let i = 0; i < n; i++) { try { if (i === 3) continue; if (i === 6) break; if (i === 5) throw i; s += i; } catch (e) { s += 100; } } return s; }",
      ],
      [
        "assigned",
        "function assigned(x) { let v = 'start'; try { v = JSON.parse(x).v; } catch { v = 'bad'; } return v; }",
      ],
    ];
    const [file] = CLOSURE_BACKENDS.ts.lower({
      atoms: SOURCES.map(([name, source]) => ({ name, graph: liftAtom(source) })),
      exports: SOURCES.map(([name]) => name),
    });
    const text = String(file?.contents);
    expect(text).not.toMatch(/__yakccTry/);
    // No function is made for a block: each export is the only function its source writes.
    expect(text.match(/=>|\bfunction\b/g)).toHaveLength(SOURCES.length);
    const dir = written("ts", [{ path: "tries.mjs", contents: text }]);
    const m = (await import(pathToFileURL(join(dir, "tries.mjs")).href)) as Record<
      string,
      (x: unknown) => unknown
    >;
    for (const [name, source] of SOURCES) {
      const want = new Function(`${source}; return ${name};`)() as (x: unknown) => unknown;
      for (const x of [0, 1, 2, 3, 9, '{"v":7}', "{"]) {
        let expected: unknown;
        let got: unknown;
        try {
          expected = want(x);
        } catch (e) {
          expected = ["threw", e];
        }
        try {
          got = m[name]?.(x);
        } catch (e) {
          got = ["threw", e];
        }
        expect(got, `${name}(${JSON.stringify(x)})\n${text}`).toEqual(expected);
      }
    }
  });

  it.skipIf(!has("python3"))("python: each atom a function under its name", () => {
    const dir = written("python", emitClosure(CLOSURE, "python"));
    const out = run(
      "python3",
      ["-c", `import closure\n${CALLS.map(([f, x]) => `print(closure.${f}(${x}))`).join("\n")}`],
      dir,
    );
    expect(out.trim().split("\n").map(Number)).toEqual(CALLS.map(([, , w]) => w));
  });

  it.skipIf(!has("go", "version"))(
    "go: Atom_<name>, its references bound at init",
    () => {
      const dir = written("go", emitClosure(CLOSURE, "go"));
      writeFileSync(
        join(dir, "main.go"),
        `package main\nimport "fmt"\nfunc main() {\n${CALLS.map(([f, x]) => `\tfmt.Println(str(Atom_${f}(any(float64(${x})))))`).join("\n")}\n}\n`,
      );
      const out = run("go", ["run", "closure.go", "main.go"], dir);
      expect(out.trim().split("\n").map(Number)).toEqual(CALLS.map(([, , w]) => w));
    },
    300_000,
  );

  it.skipIf(!has("rustc"))(
    "rust: Atom_<name>, Ref_<name>() its value",
    () => {
      const files = emitClosure(CLOSURE, "rust");
      const main = `\nfn main() {\n${CALLS.map(([f, x]) => `    println!("{}", str_of(&Atom_${f}(vec![n(${x}.0)])));`).join("\n")}\n}\n`;
      const dir = written("rust", [
        { path: "main.rs", contents: `${String(files[0]?.contents)}${main}` },
      ]);
      run("rustc", ["-O", "main.rs", "-o", "main"], dir);
      const out = run(join(dir, "main"), [], dir);
      expect(out.trim().split("\n").map(Number)).toEqual(CALLS.map(([, , w]) => w));
    },
    300_000,
  );

  it.skipIf(!canRun("x86_64-linux"))(
    "native: the closure's object called from C, both as separate objects and linked into one",
    () => {
      const HARNESS = `#include <stdio.h>
#include <stdint.h>
#include <string.h>
typedef uint64_t yk;
yk yk_read(FILE *); void yk_write(FILE *, yk);
yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);
extern yk ENTRY(void);
int main(void) {
  yk exports = ENTRY();
  char member[128]; unsigned argc;
  while (scanf("%127s %u", member, &argc) == 2) {
    yk argv[8];
    for (unsigned i = 0; i < argc; i++) argv[i] = yk_read(stdin);
    yk_write(stdout, yk_call_method(exports, member, strlen(member), argc, argv));
    fputc('\\n', stdout); fflush(stdout);
  }
  return 0;
}
`;
      const input = `${CALLS.map(([f, x]) => `${f} 1 ${encode(x)}`).join("\n")}\n`;
      for (const emit of ["obj", "linked"] as const) {
        const files = emitClosure(CLOSURE, "native", { emit });
        const dir = written(`native-${emit}`, files);
        const symbol = String(files.find((f) => f.path.endsWith(".symbol"))?.contents).trim();
        writeFileSync(join(dir, "h.c"), HARNESS);
        const objects = files.filter((f) => f.path.endsWith(".o")).map((f) => f.path);
        expect(objects).toEqual(emit === "obj" ? ["closure.o", "yk.o"] : ["closure.o"]);
        run("cc", [`-DENTRY=${symbol}`, "h.c", ...objects, "-lm", "-o", "run"], dir);
        const r = spawnSync(join(dir, "run"), [], { input, encoding: "utf8" });
        expect(
          r.stdout
            .split("\n")
            .filter((l) => l !== "")
            .map(decode),
        ).toEqual(CALLS.map(([, , w]) => w));
      }
    },
    600_000,
  );

  it("wasm-gc and jvm: each root a function, the atoms it reaches declared inside it", async () => {
    const wasm = emitClosure(CLOSURE, "wasm-gc");
    expect(wasm.map((f) => f.path)).toEqual(["twice.wasm", "fact.wasm"]);
    const jvm = emitClosure(CLOSURE, "jvm");
    for (const root of CLOSURE.exports) {
      const { graph, signature } = inlined("wasm-gc", CLOSURE, root);
      const m = emitWasmGc(graph, signature);
      expect(
        Buffer.from(wasm.find((f) => f.path === `${root}.wasm`)?.contents ?? "").equals(
          Buffer.from(m.bytes),
        ),
      ).toBe(true);
      const f = (await instantiateWasmGc(m)) as (x: number) => number;
      for (const [name, x, want] of CALLS) if (name === root) expect(f(x)).toBe(want);
      const j = emitJvm(graph, signature);
      expect(jvm.filter((c) => c.path.startsWith(`${root}/`)).map((c) => c.path)).toEqual(
        [...j.classes.keys()].sort().map((c) => `${root}/${c}.class`),
      );
      if (jdkAvailable()) {
        const calls = CALLS.filter(([name]) => name === root);
        expect(
          runJvm(
            j,
            calls.map(([, x]) => [x]),
          ),
        ).toEqual(calls.map(([, , w]) => w));
      }
    }
    // A root with no contract types is refused: they are its boundary.
    const g = liftAtom("function inc(x) { return x + 1; }");
    expect(() =>
      emitClosure({ atoms: [{ name: "inc", graph: g }], exports: ["inc"] }, "wasm-gc"),
    ).toThrow(/contract types are needed/);
  }, 300_000);

  it("refuses a closure whose names are not unique, or whose exports are not its atoms", () => {
    const g = liftAtom("function inc(x) { return x + 1; }");
    expect(() =>
      emitClosure(
        {
          atoms: [
            { name: "a", graph: g },
            { name: "a", graph: g },
          ],
          exports: [],
        },
        "ts",
      ),
    ).toThrow(/two atoms of the closure are named a/);
    expect(() => emitClosure({ atoms: [{ name: "a", graph: g }], exports: ["b"] }, "ts")).toThrow(
      /export b is not in the closure/,
    );
  });

  it("defines the value leaves a served text calls, and nothing it declares or that is not a value leaf (#2130)", () => {
    const text = cValueLeavesFor(
      "function f(a) { return __ykU64(__ykLoad64(a) + __ykNumToBig(1)); }",
    ) as string;
    expect(text.match(/^const (\w+) =/gm)).toEqual(["const __ykNumToBig =", "const __ykU64 ="]);
    expect(cValueLeavesFor("function f(x) { return x; }")).toBeUndefined();
    expect(
      cValueLeavesFor("const __ykU64 = (v) => v; function f(a) { return __ykU64(a); }"),
    ).toBeUndefined();
  });

  it("ts defines the C value leaves a closure calls, and still refuses a system call (#2130 ask 5)", async () => {
    // zlib's compressBound as raised: uLong arithmetic through the fixed-width value leaves.
    const g = liftAtom(
      "function compressBound(sourceLen) { return __ykU64(__ykU64(__ykU64(__ykU64(sourceLen + ((sourceLen >> __ykNumToBig(12)))) + ((sourceLen >> __ykNumToBig(14)))) + ((sourceLen >> __ykNumToBig(25)))) + __ykU64(__ykNumToBig(13))); }",
    );
    const closure: GraphClosure = {
      atoms: [{ name: "compressBound", graph: g }],
      exports: ["compressBound"],
    };
    const [file] = CLOSURE_BACKENDS.ts.lower(closure);
    const text = String(file?.contents);
    // Each once, first in the file, as C_LEAVES_JS defines it.
    expect(text.match(/^const __ykU64 = /gm)).toHaveLength(1);
    expect(text.match(/^const __ykNumToBig = /gm)).toHaveLength(1);
    expect(text).not.toMatch(/__ykLoad|__ykI64 =/);
    expect(text.indexOf("const __ykU64")).toBeLessThan(text.indexOf("function compressBound"));
    const dir = written("ts", [{ path: "bound.mjs", contents: text }]);
    const m = (await import(pathToFileURL(join(dir, "bound.mjs")).href)) as {
      compressBound(n: bigint): bigint;
    };
    // zlib's own: n + n>>12 + n>>14 + n>>25 + 13, as a 64-bit unsigned value.
    expect(m.compressBound(100n)).toBe(113n);
    expect(m.compressBound(1n << 20n)).toBe((1n << 20n) + 256n + 64n + 13n);
    // It wraps as uLong does: (2^64 - 1) + (2^52 - 1) + (2^50 - 1) + (2^39 - 1) + 13 mod 2^64.
    expect(m.compressBound(2n ** 64n - 1n)).toBe(5630049290027017n);
    // The other source backends do not define them yet.
    for (const target of ["python", "go", "rust"] as const)
      expect(() => emitClosure(closure, target)).toThrow(
        /__ykNumToBig, __ykU64, which this backend/,
      );
    // A system call beside a value leaf and memory: refused, naming only what it does not define.
    const mixed = liftAtom(
      "function sys(p) { return __ykU64(__ykLoad64(p)) + __yk_syscall(__ykNumToBig(39)); }",
    );
    expect(() =>
      emitClosure({ atoms: [{ name: "sys", graph: mixed }], exports: ["sys"] }, "ts"),
    ).toThrow(/^ts: sys calls the leaf function __yk_syscall, which this backend does not define/);
  });

  it("ts refuses a closure that reads its source file's __dirname or __filename, naming it (#2128)", () => {
    // The emitted module is not the file the code was shaved from (eslint-plugin-jest lists its
    // rules directory at load): refused at emit, not left to throw where the module loads.
    for (const [name, what] of [
      ["__dirname", "directory"],
      ["__filename", "path"],
    ] as const) {
      const g = liftAtom(`export function where(p: string) { return ${name} + "/" + p; }`);
      const closure: GraphClosure = { atoms: [{ name: "where", graph: g }], exports: ["where"] };
      expect(() => emitClosure(closure, "ts")).toThrow(
        new RegExp(`^ts: where reads ${name}, its source file's ${what}, which an emitted module`),
      );
    }
    // Its own binding of the name is its own: emitted as any other.
    const own = liftAtom(
      'export function where(p: string) { const __dirname = "/srv"; return __dirname + "/" + p; }',
    );
    const files = emitClosure({ atoms: [{ name: "where", graph: own }], exports: ["where"] }, "ts");
    expect(String(files[0]?.contents)).toContain("/srv");
  });

  it("ts runs a C closure's memory and statics; the other source backends refuse them (#1852, #2130)", async () => {
    // A raised C function's memory and statics. TypeScript defines them from the memory model the
    // evidence runs on (#2130 ask 5); Python, Go and Rust do not yet, and llvm defines them.
    const g = liftAtom(
      'function take(k) { const p = __ykStatic("t.c:next"); const t = __ykLoad32(p); __ykStore32(p, t + k); return t; }',
    );
    const closure: GraphClosure = { atoms: [{ name: "take", graph: g }], exports: ["take"] };
    // Without the static's definition, ts refuses, naming it, rather than guess its initial value.
    expect(() => emitClosure(closure, "ts")).toThrow(
      /^ts: the static t\.c:next has no definition in the closure's units/,
    );
    const defined: GraphClosure = {
      ...closure,
      statics: new Map([
        ["t.c:next", { size: 4, align: 4, init: [{ offset: 0, kind: "i32", value: 5 }] }],
      ]),
    };
    const [file] = emitClosure(defined, "ts");
    const dir = written("ts", [{ path: "take.mjs", contents: String(file?.contents) }]);
    const m = (await import(pathToFileURL(join(dir, "take.mjs")).href)) as {
      take(k: number): number;
    };
    // Each call returns the static and adds to it, as the C does.
    expect([m.take(1), m.take(2), m.take(0)]).toEqual([5, 6, 8]);
    // A pointer parameter takes bytes the caller copies in (ykBytes), and what the function
    // writes is read back out (ykRead).
    const bump = liftAtom(
      "function bump(p, n) { let s = 0; for (let i = 0; i < n; i++) { const b = __ykLoad8(p + i); s = s + b; __ykStore8(p + i, b + 1); } return s; }",
    );
    const [bumped] = emitClosure(
      { atoms: [{ name: "bump", graph: bump }], exports: ["bump"] },
      "ts",
    );
    const bdir = written("ts", [{ path: "bump.ts", contents: String(bumped?.contents) }]);
    const b = (await import(pathToFileURL(join(bdir, "bump.ts")).href)) as {
      bump(p: number, n: number): number;
      ykBytes(bytes: readonly number[]): number;
      ykRead(p: number, n: number): Uint8Array;
    };
    const p = b.ykBytes([1, 2, 250]);
    expect(b.bump(p, 3)).toBe(253);
    expect([...b.ykRead(p, 3)]).toEqual([2, 3, 251]);
    for (const target of ["python", "go", "rust"] as const)
      expect(() => emitClosure(closure, target)).toThrow(
        new RegExp(
          `^${target}: take calls the leaf functions __ykLoad32, __ykStatic, __ykStore32, which this backend does not define`,
        ),
      );
    // In a closure inside it too.
    const inner = liftAtom("function outer(p) { const f = () => __ykLoad8(p); return f(); }");
    expect(() =>
      emitClosure({ atoms: [{ name: "outer", graph: inner }], exports: ["outer"] }, "python"),
    ).toThrow(/outer calls the leaf function __ykLoad8,/);
    // What the C library's startup sets is not there without it: refused, not run on zeros.
    const errno = liftAtom('function err() { return __ykLoad32(__ykStatic("__libc")); }');
    expect(() =>
      emitClosure({ atoms: [{ name: "err", graph: errno }], exports: ["err"] }, "ts"),
    ).toThrow(/^ts: the closure reads what the C library's startup sets/);
    // A closure with no leaf call is lowered as before.
    expect(
      emitClosure(
        {
          atoms: [{ name: "inc", graph: liftAtom("function inc(x) { return x + 1; }") }],
          exports: ["inc"],
        },
        "ts",
      ).length,
    ).toBeGreaterThan(0);
  });
});

describe("emitClosure ts: a root its module declares takes its contract's names (#2348)", () => {
  it("writes the function declaration with the root's parameter names, and lifts the same", async () => {
    const fn =
      "function strip(s) { const i = s.indexOf('+'); return i < 0 ? s : s.slice(0, i) + T; }";
    const parts = [
      { kind: "statement" as const, declares: ["T"], graph: liftAtom("const T = '!';") },
      { kind: "function" as const, declares: ["strip"], graph: liftAtom(fn) },
    ];
    const closure: GraphClosure = {
      atoms: [
        {
          name: "module_000000000001",
          graph: parts[1].graph,
          module: { id: "pkg@1.0.0/index.js", requires: {} },
          parts,
        },
        {
          name: "strip",
          graph: liftAtom(fn),
          signature: { inputs: ["unknown"], output: "unknown", names: ["local"] },
          binding: { module: "module_000000000001", name: "strip" },
        },
      ],
      exports: ["strip"],
    };
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).toMatch(/^function strip\(local: unknown\): unknown \{$/m);
    const body = /^function strip\([\s\S]*?^}$/m.exec(text)?.[0] as string;
    expect(graphIdentity(liftAtom(body))).toBe(graphIdentity(liftAtom(fn)));
    const file = join(work, "bound-names.ts");
    writeFileSync(file, text);
    const m = (await import(pathToFileURL(file).href)) as { strip: (s: string) => string };
    expect([m.strip("a+b"), m.strip("ab")]).toEqual(["a!", "ab"]);
  });
});

describe("emitClosure ts: a statement binding a function is written as that binding (#2348)", () => {
  it("writes `const pad = (..) => ..` with the root's names, not a key-named function, and lifts the same", async () => {
    const statement = "void 0;\nconst pad = (s, n) => s.padStart(n, '.');\nexport { pad };";
    const parts = [{ kind: "statement" as const, declares: ["pad"], graph: liftAtom(statement) }];
    const closure: GraphClosure = {
      atoms: [
        {
          name: "module_000000000002",
          graph: parts[0].graph,
          module: { id: "pkg@1.0.0/pad.js", requires: {} },
          parts,
        },
        {
          name: "pad",
          graph: liftAtom("const pad = (s, n) => s.padStart(n, '.');"),
          signature: {
            inputs: ["unknown", "unknown"],
            output: "unknown",
            names: ["text", "width"],
          },
          binding: { module: "module_000000000002", name: "pad" },
        },
      ],
      exports: ["pad"],
    };
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).not.toContain('["pad"]');
    expect(text).toMatch(/^const pad = \(text: unknown, width: unknown\): unknown => \{$/m);
    const own = /^void 0;\nconst pad = [\s\S]*?^};$/m.exec(text)?.[0] as string;
    expect(graphIdentity(liftAtom(`${own}\nexport { pad };`)), text).toBe(
      graphIdentity(parts[0].graph),
    );
    const file = join(work, "bound-statement.ts");
    writeFileSync(file, text);
    const m = (await import(pathToFileURL(file).href)) as {
      pad: (s: string, n: number) => string;
    };
    expect(m.pad("ab", 4)).toBe("..ab");
  });
});

describe("emitClosure ts: a bound function's parameter with a default keeps it, typed (#1667)", () => {
  // The shave lifts the statement with the package's declared types (DEC-SHAVE-DECLARED-TYPES-001):
  // `(s: string, n: number = 4)`, which the emit writes back with the contract's types.
  it("writes `n: number = 4` and lifts to the statement's graph", async () => {
    const typed = "void 0;\nconst pad = (s: string, n: number = 4): string => s.padStart(n, '.');";
    const parts = [
      {
        kind: "statement" as const,
        declares: ["pad"],
        graph: liftAtom(`${typed}\nexport { pad };`),
      },
    ];
    const closure: GraphClosure = {
      atoms: [
        {
          name: "module_000000000003",
          graph: parts[0].graph,
          module: { id: "pkg@1.0.0/pad.js", requires: {} },
          parts,
        },
        {
          name: "pad",
          graph: liftAtom("const pad = (s: string, n: number = 4): string => s.padStart(n, '.');"),
          signature: { inputs: ["string", "number"], output: "string", names: ["text", "width"] },
          binding: { module: "module_000000000003", name: "pad" },
        },
      ],
      exports: ["pad"],
    };
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).not.toContain('["pad"]');
    expect(text).toMatch(/^const pad = \(text: string, width: number = 4\): string => \{$/m);
    const file = join(work, "bound-default.ts");
    writeFileSync(file, text);
    const m = (await import(pathToFileURL(file).href)) as {
      pad: (s: string, n?: number) => string;
    };
    expect([m.pad("ab"), m.pad("ab", 3)]).toEqual(["..ab", ".ab"]);
  });
});

describe("emitClosure ts: a root only its module's statement binds is written with the closure's signature for it (#1667)", () => {
  // A split module's statement root has no atom of its own: collectClosure gives its contract's
  // signature in `signatures`, by the name it binds (the steward's read of 12-27 07:45).
  it("writes the function declaration with the contract's names and types", async () => {
    const parts = [
      {
        kind: "function" as const,
        declares: ["carryOut"],
        graph: liftAtom("function carryOut(l, r, s) { return ((l & r) | ((l | r) & ~s)) >>> 31; }"),
      },
    ];
    const closure: GraphClosure = {
      atoms: [
        {
          name: "module_000000000009",
          graph: liftAtom(
            "void 0;\nfunction carryOut(l, r, s) { return ((l & r) | ((l | r) & ~s)) >>> 31; }\nexport { carryOut };",
          ),
          module: { id: "pkg@1.0.0/uint64.js", requires: {} },
          parts,
        },
      ],
      exports: ["carryOut"],
      signatures: {
        carryOut: {
          inputs: ["number", "number", "number"],
          output: "number",
          names: ["left", "right", "sum"],
        },
      },
    };
    const text = String(emitClosure(closure, "ts")[0]?.contents);
    expect(text).toContain("function carryOut(left: number, right: number, sum: number): number {");
    const file = join(work, "statement-root-signature.ts");
    writeFileSync(file, text);
    const m = (await import(pathToFileURL(file).href)) as {
      carryOut: (l: number, r: number, s: number) => number;
    };
    expect(m.carryOut(0xffffffff | 0, 1, 0)).toBe(1);
  });
});

describe("emitClosure ts: a root read off its module's object states its type (#1667)", () => {
  // `const filetypename: (bytes: …) => string[] = M.b.filetypename`: the contract's function type.
  it("the contract's names, optional marks and types; none without a return", () => {
    expect(
      functionTypeOf({
        inputs: ["string", "false | true"],
        optional: [false, true],
        output: "string",
        names: ["text", "long"],
      }),
    ).toBe(": (text: string, long?: boolean) => string");
    expect(functionTypeOf({ inputs: ["number"], output: "V7State" })).toBe(
      ": (a0: number) => unknown",
    );
    expect(functionTypeOf({ inputs: ["number"] })).toBe("");
    expect(functionTypeOf(undefined)).toBe("");
  });
});

describe("a module that only makes its own values runs as the file loads (#2348)", () => {
  // pretty-bytes's constants, read only by its function: run where the file starts instead of at
  // the function's first read, nothing can tell, so the file is written flat.
  const mod = (...statements: [string, string][]) => ({
    name: "m",
    graph: liftAtom(""),
    module: { id: "m", requires: {} },
    parts: statements.map(([name, source]) => ({
      kind: "statement" as const,
      declares: [name],
      graph: liftAtom(source),
    })),
  });
  it("literals, arrays, objects, a negated literal, its own names and a regular expression", () => {
    expect(
      inertModule(
        mod(
          ["A", 'const A = ["B", "kB"];'],
          ["B", 'const B = ["b", "kbit"];'],
          ["S", "const S = [A, B];"],
          ["O", "const O = { a: 1, s: S };"],
          ["N", "const N = -1;"],
          ["R", 'const R = new RegExp("^\\\\d+$", "i");'],
        ),
      ),
    ).toBe(true);
  });
  it("not one that reads the clock, calls, writes a member, or makes a pattern that throws", () => {
    expect(inertModule(mod(["T", "const T = Date.now();"]))).toBe(false);
    expect(inertModule(mod(["L", "const L = [].concat([1]);"]))).toBe(false);
    expect(inertModule(mod(["O", "const O = {};"], ["k", "O.k = 2;"]))).toBe(false);
    expect(inertModule(mod(["R", 'const R = new RegExp("(");']))).toBe(false);
    expect(inertModule(mod(["X", "const X = Y;"]))).toBe(false);
    expect(inertModule(mod(["N", "const N = -x;"]))).toBe(false);
  });
  it("arithmetic of numbers, the names an earlier statement made a number (ms's units, #1667)", () => {
    expect(
      inertModule(
        mod(
          ["SEC", "const SEC = 1000;"],
          ["MIN", "const MIN = SEC * 60;"],
          ["HOUR", "const HOUR = MIN * 60;"],
          ["YEAR", "const YEAR = HOUR * 24 * 365.25;"],
          ["NEG", "const NEG = -YEAR / 2 + (SEC % 7) - 1;"],
        ),
      ),
    ).toBe(true);
  });
  it("a statement its record marks inert (the shave computed its value), whatever it calls", () => {
    const marked = mod(
      ["P", 'const P = [{ d: ["a.com"] }];'],
      ["B", "const B = new Map(P.flatMap((p) => p.d.map((d) => [d, p])));"],
    );
    expect(inertModule(marked)).toBe(false);
    const parts = marked.parts.map((p) => ({ ...p, inert: true }));
    expect(inertModule({ ...marked, parts })).toBe(true);
    // An inert value need not be a number: arithmetic of it is not taken by that.
    const object = mod(["O", "const O = { valueOf: 1 };"], ["N", "const N = O * 2;"]);
    const first = { ...(object.parts[0] as (typeof object.parts)[number]), inert: true };
    expect(inertModule({ ...object, parts: [first, object.parts[1]] })).toBe(false);
  });
  it("not arithmetic of an object, a name from outside, a name made later, or a string", () => {
    // An object's `valueOf` runs where the arithmetic does.
    expect(inertModule(mod(["O", "const O = { valueOf: 1 };"], ["N", "const N = O * 2;"]))).toBe(
      false,
    );
    expect(inertModule(mod(["N", "const N = x * 2;"]))).toBe(false);
    expect(inertModule(mod(["N", "const N = L * 2;"], ["L", "const L = 3;"]))).toBe(false);
    expect(inertModule(mod(["S", 'const S = "a";'], ["N", "const N = S + 1;"]))).toBe(false);
  });
});

describe("a root's declarations record (DEC-CONTRACT-DECLARATIONS-001)", () => {
  it("writes the record's declarations once above the file, and the root's surface from its signature", () => {
    const g = liftAtom("function parse(ms) { return { days: Math.trunc(ms / 86400000) }; }");
    const [file] = emitClosure(
      {
        atoms: [
          {
            name: "parse",
            graph: g,
            signature: { inputs: ["unknown"], output: "unknown", names: ["ms"] },
          },
        ],
        exports: ["parse"],
        declarations: {
          parse: {
            signature: ["<T extends number | bigint>(milliseconds: T) => TimeComponents<T>"],
            declarations: "type TimeComponents<T> = { days: T };",
          },
        },
      },
      "ts",
    );
    const text = String(file?.contents);
    expect(text.match(/type TimeComponents<T> = \{ days: T \};/g)).toHaveLength(1);
    expect(text).toContain(
      "function parse<T extends number | bigint>(milliseconds: T): TimeComponents<T>",
    );
  });

  it("renames a declared name the file already takes", () => {
    const g = liftAtom("function Options(x) { return x.a; }");
    const [file] = emitClosure(
      {
        atoms: [
          { name: "Options", graph: g, signature: { inputs: ["{ a: string }"], output: "string" } },
        ],
        exports: ["Options"],
        declarations: {
          Options: {
            signature: ["(x: Options) => string"],
            declarations: "type Options = { a: string };",
          },
        },
      },
      "ts",
    );
    const text = String(file?.contents);
    expect(text).toContain("type Options2 = { a: string };");
    expect(text).toMatch(/function Options\(x: Options2\): string/);
  });
});

describe("a root named as an `Object.prototype` member (deep-object-diff, #1667)", () => {
  it("is written, its record looked up by its own key, not the prototype's", () => {
    // deep-object-diff's utils.js exports `hasOwnProperty`: `{}["hasOwnProperty"]` is a function,
    // so the backend took it for a record and called itself until the stack ran out.
    for (const name of ["hasOwnProperty", "toString", "constructor"]) {
      const g = liftAtom(
        `function ${name}(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }`,
      );
      for (const declarations of [undefined, {}]) {
        const [file] = emitClosure(
          {
            atoms: [{ name, graph: g }],
            exports: [name],
            ...(declarations !== undefined ? { declarations } : {}),
          },
          "ts",
        );
        expect(String(file?.contents)).toMatch(new RegExp(`export (function|const) ${name}\\b`));
      }
    }
  });
});

describe("a record naming a type the lifter reads (#1667)", () => {
  it("is written by its names: types feed no graph", () => {
    const g = liftAtom("function twice(x) { return x * 2; }");
    const [file] = emitClosure(
      {
        atoms: [
          {
            name: "twice",
            graph: g,
            signature: { inputs: ["number"], output: "number", names: ["x"] },
          },
        ],
        exports: ["twice"],
        declarations: {
          twice: { signature: ["(x: Num) => Num"], declarations: "type Num = number;" },
        },
      },
      "ts",
    );
    const text = String(file?.contents);
    expect(text).toContain("type Num = number;");
    expect(text).toMatch(/function twice\(x: Num\): Num/);
  });
});

describe("a record's overloads and defaults (#1667)", () => {
  it("writes each overload with its own names and the implementation's union once", () => {
    const g = liftAtom("function one(p) { return p; }");
    const [file] = emitClosure(
      {
        atoms: [
          {
            name: "one",
            graph: g,
            signature: {
              inputs: ["string | string[]"],
              output: "string | string[]",
              names: ["p"],
              overloads: [
                { inputs: ["string"], output: "string" },
                { inputs: ["string[]"], output: "string[]" },
              ],
            },
          },
        ],
        exports: ["one"],
        declarations: {
          one: {
            signature: ["(patch: P) => P", "(patches: P[]) => P[]"],
            declarations: "type P = string;",
          },
        },
      },
      "ts",
    );
    const text = String(file?.contents);
    expect(text).toContain("export function one(patch: P): P;");
    expect(text).toContain("export function one(patches: P[]): P[];");
    expect(text).toMatch(/export function one\(patch: P \| P\[\]\): P \| P\[\] \{/);
  });

  it("writes an optional parameter with a default as admitting undefined", () => {
    const g = liftAtom("function pick(o = {}) { return o; }");
    const [file] = emitClosure(
      {
        atoms: [
          {
            name: "pick",
            graph: g,
            signature: {
              inputs: ["{ a?: string }"],
              output: "{ a?: string }",
              names: ["o"],
              optional: [true],
            },
          },
        ],
        exports: ["pick"],
        declarations: {
          pick: { signature: ["(o?: O) => O"], declarations: "interface O { a?: string }" },
        },
      },
      "ts",
    );
    expect(String(file?.contents)).toMatch(/function pick\(o: O \| undefined = \{\}\): O/);
  });
});

describe("the emitted require (lane:c's plain-object audit, #1667 12-30)", () => {
  it("finds only the table's own modules: require('toString') is not found", () => {
    const js = ts.transpile(REQUIRE_TEXT, { target: ts.ScriptTarget.ES2022 });
    const make = new Function(`${js}\nreturn __yk_require;`)();
    const req = make({ a: () => ({ exports: 7 }) });
    expect(req("a")).toBe(7);
    for (const s of ["toString", "constructor", "hasOwnProperty", "__proto__"])
      expect(() => req(s)).toThrow(`Cannot find module '${s}'`);
  });
});
