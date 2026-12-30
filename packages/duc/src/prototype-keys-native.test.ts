// SPDX-License-Identifier: Apache-2.0
/**
 * A name from the processed source (an identifier, a Math member, a C function, type or data
 * kind) is looked up in the lowerings' and the C raiser's tables by its own entries only (#1667):
 * `toString`, `valueOf`, `hasOwnProperty`, `constructor` find nothing there, and a `__proto__` is
 * a name, not a prototype. Each such name takes the path an unknown name takes: refusal.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { C_LIBRARY, differentialVectors } from "./c-evidence.js";
import { emitLlvmBoxed } from "./emit-llvm-boxed.js";
import { type RaisedCAtom, emitFreestandingC } from "./emit-llvm-c.js";
import { emitLlvm } from "./emit-llvm.js";
import { emitWasm } from "./emit-wasm.js";
import { liftAtom } from "./lift.js";
import { LoweringError, lowerProgram } from "./lower-stack.js";
import { dataBytes } from "./native-leaves.js";
import { shaveCUnit } from "./raise-c.js";
import { raise } from "./raise.js";

const has = (cmd: string): boolean => {
  try {
    execFileSync(cmd, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const hasClang = has("clang") && has("clang++");

const work = mkdtempSync(join(tmpdir(), "yakcc-prototype-keys-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const file = (name: string, text: string): string => {
  const path = join(work, name);
  writeFileSync(path, text);
  return path;
};

const NUM = { inputs: ["number"], output: "number" } as const;
const fn = (body: string): string => `function f(x: number): number { return ${body}; }`;
/** What a lowering does with a source: the error it throws (class and message), or "lowered". */
const outcome = (lower: () => unknown): string => {
  try {
    lower();
    return "lowered";
  } catch (e) {
    return `${(e as Error).constructor.name}: ${(e as Error).message}`;
  }
};

describe("the stack lowering (lower-stack)", () => {
  it("a free toString or valueOf is not an ambient number, primitive or atom: not in the base set", () => {
    expect(() => lowerProgram(liftAtom(fn("toString + x")), NUM)).toThrow(LoweringError);
    expect(outcome(() => lowerProgram(liftAtom(fn("toString + x")), NUM))).toBe(
      'LoweringError: "toString" is not in the wasm base set',
    );
    expect(outcome(() => lowerProgram(liftAtom(fn("valueOf(x)")), NUM))).toBe(
      'LoweringError: "valueOf" is not in the wasm base set',
    );
  });

  it("Math.toString is no Math constant: refused as Math.foo is", () => {
    const unknown = outcome(() => lowerProgram(liftAtom(fn("Math.foo + x")), NUM));
    expect(unknown).toMatch(/^LoweringError/);
    expect(outcome(() => lowerProgram(liftAtom(fn("Math.toString + x")), NUM))).toBe(unknown);
    expect(outcome(() => lowerProgram(liftAtom(fn("Math.constructor + x")), NUM))).toBe(unknown);
  });
});

describe("the typed lowerings' Math tables (emit-wasm, emit-llvm)", () => {
  it("wasm: Math.hasOwnProperty is no constant, Math.toString no instruction", () => {
    expect(outcome(() => emitWasm(liftAtom(fn("Math.hasOwnProperty + x")), NUM))).toBe(
      "WasmEmitError: Math.hasOwnProperty is not a constant or a called function",
    );
    const unknown = outcome(() => emitWasm(liftAtom(fn("Math.foo(x)")), NUM));
    expect(unknown).toMatch(/^WasmEmitError/);
    expect(outcome(() => emitWasm(liftAtom(fn("Math.toString(x)")), NUM))).toBe(
      unknown.replace("Math.foo", "Math.toString"),
    );
  });

  it("LLVM: Math.valueOf is no constant, Math.toString no intrinsic", () => {
    expect(outcome(() => emitLlvm(liftAtom(fn("Math.valueOf + x")), NUM))).toBe(
      "LlvmEmitError: Math.valueOf is not a constant or a called function",
    );
    expect(outcome(() => emitLlvm(liftAtom(fn("Math.toString(x)")), NUM))).toBe(
      "LlvmEmitError: Math.toString is not in the subset",
    );
  });
});

describe("constant data's kinds (native-leaves, emit-llvm-boxed)", () => {
  it("a kind named toString is no kind", () => {
    expect(dataBytes("toString", [1])).toBeUndefined();
    expect(dataBytes("constructor", [1])).toBeUndefined();
    expect(dataBytes("u8", [1])).toEqual(new Uint8Array([1]));
  });

  it("the boxed lowering refuses __ykData of a kind toString as of a kind not known", () => {
    const of = (kind: string) =>
      outcome(() =>
        emitLlvmBoxed(liftAtom(`function f(): number { return __ykData("${kind}", [1, 2]); }`)),
      );
    expect(of("bogus")).toBe(
      "LlvmEmitError: __ykData of a kind that is not a literal kind is not in the subset",
    );
    expect(of("toString")).toBe(of("bogus"));
  });
});

describe.skipIf(!hasClang)("raised C named as Object.prototype's members", () => {
  const freestanding = (path: string) => {
    const r = raise({ kind: "c", files: [path], args: ["-std=c11"] });
    expect(r.refused).toEqual([]);
    const m = emitFreestandingC(
      new Map(
        r.functions.map((f): [string, RaisedCAtom] => [
          f.name,
          { source: f.typescript, signature: f.signature, calls: f.calls },
        ]),
      ),
      r.statics,
      { vaListArgument: "address" },
    );
    return { refused: [...m.refused], ir: m.ir };
  };

  it("an external named constructor or __proto__ is called as any external, not as the machine's", () => {
    for (const name of ["constructor", "__proto__"]) {
      const m = freestanding(
        file(
          `machine-${name}.c`,
          `extern int ${name}(int);\nint f(int x) { return ${name}(x) + 1; }\n`,
        ),
      );
      expect(m.refused).toEqual([]);
      expect(m.ir).toContain(`call i32 @"${name}"(`);
    }
  });

  it("a variadic external named constructor has no va_list form and no count", () => {
    const of = (name: string) =>
      freestanding(
        file(
          `variadic-${name}.c`,
          `extern int ${name}(const char *, ...);\nint f(int x) { return ${name}("a", x); }\n`,
        ),
      ).refused;
    expect(of("other")).toEqual([
      ["f", "a variadic call of other (int (const char *, ...)), which has no va_list form"],
    ]);
    for (const name of ["constructor", "__proto__"])
      expect(of(name)).toEqual([
        ["f", `a variadic call of ${name} (int (const char *, ...)), which has no va_list form`],
      ]);
  });

  it("a 3-argument C function named valueOf is called, not raised as a checked builtin", () => {
    const r = raise({
      kind: "c",
      files: [
        file(
          "builtin.c",
          "int valueOf(int a, int b, int *c) { *c = a; return a + b; }\nint g(int x) { int r; return valueOf(x, 1, &r); }\n",
        ),
      ],
      args: ["-std=c11"],
    });
    expect(r.refused).toEqual([]);
    const g = r.functions.find((f) => f.name === "g");
    expect(g?.typescript).not.toContain("native code");
    expect(g?.typescript).toMatch(/\bvalueOf\(x, 1, /);
  });

  it("a typedef named toString is its type, not void", () => {
    const r = raise({
      kind: "c",
      files: [
        file("typedef.c", "typedef int toString;\ntoString h(toString x) { return x + 1; }\n"),
      ],
      args: ["-std=c11"],
    });
    expect(r.refused).toEqual([]);
    const h = r.functions.find((f) => f.name === "h");
    expect(h?.signature?.params).toEqual(["i32"]);
    expect(h?.signature?.ret).toBe("i32");
    expect(h?.typescript).toContain("export function f(x: number): number");
  });

  it("an external named toString or __proto__ keeps its signature in externalSignatures", () => {
    const r = raise({
      kind: "c",
      files: [
        file(
          "externs.c",
          "extern int toString(int);\nextern long __proto__(long);\nextern int other(int);\nint f(int x) { return toString(x) + other(x) + (int)__proto__(x); }\n",
        ),
      ],
      args: ["-std=c11"],
    });
    const sigs = r.externalSignatures ?? {};
    expect(Object.getPrototypeOf(sigs)).toBe(Object.prototype);
    expect(Object.keys(sigs).sort()).toEqual(["__proto__", "other", "toString"]);
    expect(Object.hasOwn(sigs, "toString") ? sigs.toString : undefined).toEqual(sigs.other);
    expect(Object.getOwnPropertyDescriptor(sigs, "__proto__")?.value).toMatchObject({
      params: ["i64"],
      ret: "i64",
    });
  });

  it("a typeid of a typedef named toString is refused as of any other typedef, not mangled", () => {
    const of = (name: string) => {
      const r = raise({
        kind: "c",
        files: [
          file(
            `typeid-${name}.cpp`,
            `#include <typeinfo>\ntypedef int ${name};\nconst std::type_info &g() { return typeid(${name} *); }\n`,
          ),
        ],
        args: ["-std=c++17"],
      });
      return {
        refused: r.refused.map((x) => x.reason.replace(name, "T")),
        statics: [...r.statics.keys()],
      };
    };
    const plain = of("myint");
    expect(of("toString")).toEqual(plain);
  });

  it("a conversion to a class named constructor is named as one to any other class", () => {
    const of = (name: string) => {
      const path = file(
        `conversion-${name}.cpp`,
        `struct ${name} { int v; };\nstruct S { int v; operator ${name}() const { return {v}; } };\nint use(S s) { return ((${name})s).v; }\n`,
      );
      const unit = shaveCUnit(path, ["use"], ["-std=c++17"], "clang++");
      return {
        keys: [...unit.atoms.keys()].map((k) => k.replace(name, "T")),
        refused: [...unit.refused],
      };
    };
    const plain = of("Plain");
    expect(plain.keys).toContain("operator_T");
    expect(of("constructor")).toEqual(plain);
    expect(of("valueOf")).toEqual(plain);
  });

  it("an external named toString is no atom of the C library: a constructor calling it makes no objects", () => {
    const of = (name: string) => {
      const raised = file(
        `maker-${name}.cc`,
        `extern "C" int ${name}(int);\nstruct P {\n  int v;\n  P() : v(${name}(3)) {}\n  int get() const { return v; }\n};\nextern "C" int yk_p(int k) { P p; return p.get() + k; }\n`,
      );
      const defined = file(
        `maker-${name}-def.cc`,
        `extern "C" int ${name}(int x) { return x * 2; }\n`,
      );
      const args = ["-std=c++20"];
      const r = raise({ kind: "c", files: [raised], args });
      expect(r.refused).toEqual([]);
      const get = r.functions.find((f) => /^_ZNK1P3getEv/.test(f.name))?.name as string;
      const { vectors } = differentialVectors({ kind: "c", files: [raised, defined], args }, r, {
        only: [get],
        count: 8,
        library: C_LIBRARY,
      });
      const fv = vectors.find((v) => v.name === get);
      return (fv?.vectors ?? []).filter((v) => v.args[0]?.startsWith("object 0x")).length;
    };
    expect(of("yk_elsewhere")).toBe(0);
    expect(of("toString")).toBe(0);
  }, 900_000);
});
