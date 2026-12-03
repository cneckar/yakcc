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
  emitClosure,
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
    { name: "twice", graph: linked("function twice(x) { return inc(inc(x)); }", NAMES) },
    {
      name: "fact",
      graph: linked("function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }", NAMES),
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
      const single: GraphClosure = {
        atoms: [
          {
            name: "inc",
            graph: liftAtom("function inc(x) { return x + 1; }"),
            signature: { inputs: ["number"], output: "number" },
          },
        ],
        exports: ["inc"],
      };
      const closure = target === "wasm-gc" || target === "jvm" ? single : CLOSURE;
      const a = emitClosure(closure, target);
      const b = emitClosure(closure, target);
      expect(a.map((f) => f.path)).toEqual(b.map((f) => f.path));
      a.forEach((f, i) =>
        expect(Buffer.from(f.contents).equals(Buffer.from(b[i]?.contents ?? ""))).toBe(true),
      );
    }
  }, 600_000);

  it("ts: one module, the roots exported, the others not", async () => {
    const [file] = CLOSURE_BACKENDS.ts.lower(CLOSURE);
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

  it("wasm-gc and jvm lower one atom, from its contract's types; a closure of more is refused", async () => {
    const graph = liftAtom("function inc(x) { return x + 1; }");
    const signature = { inputs: ["number"], output: "number" };
    const one: GraphClosure = { atoms: [{ name: "inc", graph, signature }], exports: ["inc"] };
    const [wasm] = emitClosure(one, "wasm-gc");
    expect(
      Buffer.from(wasm?.contents ?? "").equals(Buffer.from(emitWasmGc(graph, signature).bytes)),
    ).toBe(true);
    const f = (await instantiateWasmGc(emitWasmGc(graph, signature))) as (x: number) => number;
    expect(f(41)).toBe(42);
    const classes = emitClosure(one, "jvm");
    const m = emitJvm(graph, signature);
    expect(classes.map((c) => c.path)).toEqual(
      [...m.classes.keys()].sort().map((c) => `closure/${c}.class`),
    );
    if (jdkAvailable()) expect(runJvm(m, [[41]])).toEqual([42]);
    for (const target of ["wasm-gc", "jvm"] as const)
      expect(() => emitClosure(CLOSURE, target)).toThrow(ClosureEmitError);
    expect(() =>
      emitClosure({ atoms: [{ name: "inc", graph }], exports: ["inc"] }, "wasm-gc"),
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
});
