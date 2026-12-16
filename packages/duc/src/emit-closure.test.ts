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
import { afterAll, describe, expect, it } from "vitest";
import { canRun, decode, encode, has } from "./__fixtures__/native-harness.js";
import { linkReferences } from "./closure.js";
import {
  CLOSURE_BACKENDS,
  ClosureEmitError,
  EMIT_TARGETS,
  type EmittedFile,
  type GraphClosure,
  cValueLeavesFor,
  emitClosure,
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

  it("ts defines the C value leaves a closure calls, and still refuses memory (#2130 ask 5)", async () => {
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
    // Memory beside a value leaf: refused, naming only what it does not define.
    const mixed = liftAtom("function peek(p) { return __ykU64(__ykLoad64(p)); }");
    expect(() =>
      emitClosure({ atoms: [{ name: "peek", graph: mixed }], exports: ["peek"] }, "ts"),
    ).toThrow(/^ts: peek calls the leaf function __ykLoad64, which this backend does not define/);
  });

  it("a source backend refuses a closure that calls a leaf function, naming it (#1852)", () => {
    // A raised C function's memory and statics: the leaves are the host's, and a source file has
    // none, so it would call names it never defines. llvm defines them.
    const g = liftAtom(
      'function take(k) { const p = __ykStatic("t.c:next"); const t = __ykLoad32(p); __ykStore32(p, t + k); return t; }',
    );
    const closure: GraphClosure = { atoms: [{ name: "take", graph: g }], exports: ["take"] };
    for (const target of ["ts", "python", "go", "rust"] as const)
      expect(() => emitClosure(closure, target)).toThrow(
        new RegExp(
          `^${target}: take calls the leaf functions __ykLoad32, __ykStatic, __ykStore32, which this backend does not define`,
        ),
      );
    // In a closure inside it too.
    const inner = liftAtom("function outer(p) { const f = () => __ykLoad8(p); return f(); }");
    expect(() =>
      emitClosure({ atoms: [{ name: "outer", graph: inner }], exports: ["outer"] }, "ts"),
    ).toThrow(/outer calls the leaf function __ykLoad8,/);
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
