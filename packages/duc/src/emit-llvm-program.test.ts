// SPDX-License-Identifier: Apache-2.0
/**
 * Programs, natively (#1333, #1361): an entry module and every module it imports, ECMAScript
 * modules linked (live bindings, re-exports, `export *`, evaluation order), lowered, linked with the
 * runtime, and called. The interim acceptance's program: @yakcc/contracts' canonicalize and
 * contract id, with BLAKE3 from @noble/hashes, from their sources; its results must be Node's.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { canonicalizeText } from "../../contracts/src/canonicalize.js";
import { contractId } from "../../contracts/src/contract-id.js";
import {
  C_PRELUDE,
  canRun,
  decode,
  encode,
  harnessRuntime,
  linkHarness,
  same,
} from "./__fixtures__/native-harness.js";
import { buildProgram } from "./build.js";
import { emitNativeModules } from "./emit-llvm-boxed.js";
import { compileObject } from "./native.js";
import { programRecord } from "./program.js";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));
const work = mkdtempSync(join(tmpdir(), "yakcc-program-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const HARNESS = `${C_PRELUDE}typedef uint64_t yk;
yk yk_read(FILE *); void yk_write(FILE *, yk);
yk yk_call_method(yk, const char *, uint64_t, uint64_t, const yk *);
extern yk ENTRY(void);
int main(void) {
  yk exports = ENTRY();
  char member[128]; unsigned argc;
  while (h_word(member, sizeof member) && h_uint(&argc)) {
    yk argv[8];
    for (unsigned i = 0; i < argc; i++) argv[i] = yk_read(stdin);
    yk_write(stdout, yk_call_method(exports, member, strlen(member), argc, argv));
    fputc('\\n', stdout); fflush(stdout);
  }
  return 0;
}
`;

/** A program built natively; a runner of (export, arguments) calls. */
function nativeProgram(
  name: string,
  entry: string,
): (calls: readonly [string, unknown[]][]) => unknown[] {
  const program = programRecord(entry, here("../../.."));
  const { ir, symbols } = emitNativeModules(program.modules);
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "p.o"), compileObject({ ir, symbol: "", params: [], result: "i64" }));
  writeFileSync(join(dir, "yk.o"), harnessRuntime());
  writeFileSync(join(dir, "h.c"), HARNESS);
  const cc = linkHarness(dir, [`-DENTRY=${symbols[program.entry]}`, "h.c", "p.o", "yk.o"]);
  if (cc.status !== 0) throw new Error(cc.stderr.toString());
  return (calls) => {
    const input = calls.map(([m, a]) => `${m} ${a.length} ${a.map(encode).join(" ")}`).join("\n");
    const run = spawnSync(join(dir, "run"), [], { input: `${input}\n`, maxBuffer: 1 << 26 });
    const got = run.stdout
      .toString()
      .split("\n")
      .filter((l) => l !== "")
      .map(decode);
    if (got.length !== calls.length)
      throw new Error(`ran ${got.length} of ${calls.length}: ${run.stderr.toString()}`);
    return got;
  };
}

const spec = fc.record({
  inputs: fc.array(
    fc.record({
      name: fc.string({ minLength: 1, maxLength: 16 }),
      type: fc.string({ minLength: 1, maxLength: 32 }),
    }),
    { maxLength: 3 },
  ),
  outputs: fc.array(
    fc.record({
      name: fc.string({ minLength: 1, maxLength: 16 }),
      type: fc.string({ minLength: 1, maxLength: 32 }),
    }),
    { maxLength: 3 },
  ),
  behavior: fc.string({ minLength: 1, maxLength: 200 }),
  guarantees: fc.array(
    fc.record({
      id: fc.string({ minLength: 1, maxLength: 16 }),
      description: fc.string({ minLength: 1, maxLength: 100 }),
    }),
    { maxLength: 3 },
  ),
  errorConditions: fc.array(
    fc.record({ description: fc.string({ minLength: 1, maxLength: 100 }) }),
    { maxLength: 2 },
  ),
  nonFunctional: fc.record({
    purity: fc.constantFrom("pure", "io"),
    threadSafety: fc.constantFrom("safe", "unsafe"),
  }),
  propertyTests: fc.array(
    fc.record({
      id: fc.string({ minLength: 1, maxLength: 16 }),
      description: fc.string({ minLength: 1, maxLength: 100 }),
    }),
    { maxLength: 2 },
  ),
});

describe.skipIf(!canRun("x86_64-linux"))("programs, natively (#1333)", () => {
  it("ECMAScript modules: live bindings, renames, re-exports, export *, namespaces, defaults, order, a cycle", async () => {
    const entry = here("./__fixtures__/program/esm/entry.ts");
    const run = nativeProgram("esm", entry);
    // The reference: Node's own linking of the same modules.
    const ref = (await import("./__fixtures__/program/esm/entry.js")) as unknown as {
      probe: (k: number) => unknown;
      increment: (k: number) => void;
    };
    const calls: [string, unknown[]][] = [
      ["probe", [3]],
      ["probe", [4]],
      ["increment", [5]],
      ["probe", [0]],
    ];
    const got = run(calls);
    const want = calls.map(([m, a]) =>
      (ref as unknown as Record<string, (...x: unknown[]) => unknown>)[m]?.(...a),
    );
    expect(got.map((g, i) => same(g, want[i]) || [calls[i], g, want[i]])).toEqual(
      calls.map(() => true),
    );
  }, 600_000);

  it("a direct call of its own module's declaration does not test the binding for its closure; one through an import, which a cycle can leave unset, does (#1369)", () => {
    const program = programRecord(here("./__fixtures__/program/esm/entry.ts"), here("../../.."));
    const { ir } = emitNativeModules(program.modules);
    const body = (moduleEnd: string, name: string): string => {
      const i = program.modules.findIndex((m) => m.id.endsWith(moduleEnd));
      const k = program.modules[i]?.statements.findIndex((s) => s.declares[0] === name) ?? -1;
      // Its definition and its variants' (`.num`, `.int`, …), each to its end.
      const head = new RegExp(`^define [^\\n]*@m${i}_s${k}[.(]`, "gm");
      const parts = [...ir.matchAll(head)].map((m) =>
        ir.slice(m.index, ir.indexOf("\n}\n", m.index)),
      );
      expect(parts.length, `${moduleEnd} ${name}`).toBeGreaterThan(0);
      return parts.join("\n");
    };
    // (The closure test: the binding's tag compared with a closure's, 65533.)
    expect(body("esm/entry.ts", "sooner")).not.toContain(", 65533");
    expect(body("esm/cycle-a.ts", "even")).toContain(", 65533");
    // A function that calls itself reads an element inline (its array test, `getarr`), as a loop
    // does; one that does not, with no loop, calls the runtime's read (#1369).
    expect(body("esm/entry.ts", "firstLong")).toContain("getarr");
    expect(body("esm/entry.ts", "firstLongOf")).not.toContain("getarr");
  });

  it("record results: a function's object literal read by key without being made (#1369)", async () => {
    const run = nativeProgram("records", here("./__fixtures__/program/records/entry.ts"));
    const calls: [string, unknown[]][] = [
      ["sums", [0]],
      ["sums", [500]],
      ["mixed", [3, 4]],
      ["mixed", ["a", 2]],
      ["mixed", [null, undefined]],
      ["hashLoop", [0, 50]],
      ["hashLoop", [4294967295, 50]],
      ["hashLoop", [-5, 9]],
      ["hashLoop", [2 ** 40, 9]],
      ["hashLoop", [1.5, 9]],
      ["hashLoop", ["q", 9]],
      ["hashLoop", [Number.NaN, 3]],
      ["hashLoop", [-0, 3]],
      [
        "stepAll",
        [[1, 4294967295, -3, 2 ** 31, -(2 ** 31) - 1, 1.5, "z", Number.NaN, -0, null, 7]],
      ],
      ["rounds", [[1, 4294967295, -3, 2 ** 31, 1.5, "z", Number.NaN, -0, null, 7, "12"], 5]],
      ["rounds", [[3, 9, 2 ** 40], "3"]],
      ["named", [21]],
      ["views", [7]],
      ["views", [-123456]],
    ];
    const got = run(calls);
    const ref = (await import("./__fixtures__/program/records/entry.js")) as unknown as Record<
      string,
      (...x: unknown[]) => unknown
    >;
    const want = calls.map(([m, a]) => ref[m]?.(...a));
    expect(got.map((g, i) => same(g, want[i]) || [calls[i], g, want[i]])).toEqual(
      calls.map(() => true),
    );
  }, 600_000);

  it("CommonJS modules: required by path, an optional dependency that does not resolve (#1370)", () => {
    const run = nativeProgram("cjs", here("./__fixtures__/program/cjs/entry.cjs"));
    const ref = createRequire(import.meta.url)("./__fixtures__/program/cjs/entry.cjs") as {
      probe: (n: number) => unknown;
    };
    const calls: [string, unknown[]][] = [
      ["probe", [3]],
      ["probe", [10]],
    ];
    const got = run(calls);
    const want = calls.map(([, a]) => ref.probe(a[0] as number));
    expect(got.map((g, i) => same(g, want[i]) || [calls[i], g, want[i]])).toEqual(
      calls.map(() => true),
    );
  }, 600_000);

  it("import(): a module loaded in a job, its namespace the promise's; a missing one rejects (#1370)", () => {
    const entry = here("./__fixtures__/program/dynamic/entry.js");
    const exe = join(work, "dynamic-run");
    buildProgram(entry, exe, { root: here("../../..") });
    const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
    expect(native.stderr).toBe("");
    expect(native.stdout).toBe(node.stdout);
  }, 600_000);

  it("recursion without end through direct calls, on the main stack and a generator's: V8's RangeError, caught, and the program goes on (#1961)", () => {
    const entry = here("./__fixtures__/program/recursion/entry.js");
    const exe = join(work, "recursion-run");
    buildProgram(entry, exe, { root: here("../../..") });
    const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
    expect([native.status, native.stderr]).toEqual([0, ""]);
    expect(native.stdout).toBe(node.stdout);
  }, 600_000);

  it("JSON modules, imported with { type: \"json\" } and required: Node's value, one object (packages/cli's package.json, #1370)", () => {
    const entry = here("./__fixtures__/program/json/entry.js");
    const exe = join(work, "json-run");
    buildProgram(entry, exe, { root: here("../../..") });
    const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
    expect(native.stderr).toBe("");
    expect(native.stdout).toBe(node.stdout);
  }, 600_000);

  it("module bindings that shadow platform globals, read and written in a class, a method and nested functions (Node's esm/hooks.js `let MessageChannel`, #1370)", () => {
    const entry = here("./__fixtures__/program/shadow/entry.js");
    const exe = join(work, "shadow-run");
    buildProgram(entry, exe, { root: here("../../..") });
    const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
    expect(native.stderr).toBe("");
    expect(native.stdout).toBe(node.stdout);
  }, 600_000);

  it("module arrays read and written in numeric loops, guarded on entry to the loop: int32 and uint32 elements, then a double, a string, -0, a hole, a shorter or sealed array, an element past 2^32, a binding the loop assigns (#2025)", () => {
    const entry = here("./__fixtures__/program/guarded-arrays/entry.js");
    const exe = join(work, "guarded-arrays-run");
    buildProgram(entry, exe, { root: here("../../..") });
    const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
    expect(native.stderr).toBe("");
    expect(native.stdout).toBe(node.stdout);
  }, 600_000);

  it("module bindings a numeric loop assigns, an int32 bound and a typed array written at the counter, guarded on entry to the loop: the array's kind, length and offset, the binding's and bound's values, a call that changes the binding (#2025)", () => {
    const entry = here("./__fixtures__/program/module-loops/entry.js");
    const exe = join(work, "module-loops-run");
    buildProgram(entry, exe, { root: here("../../..") });
    const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
    expect(native.stderr).toBe("");
    expect(native.stdout).toBe(node.stdout);
  }, 600_000);

  it("promise rejections: handled ones end nothing; one nothing handles ends the program, exit 1; an async try's jobs (#1361 P2)", () => {
    for (const name of ["handled", "unhandled", "try-order"]) {
      const entry = here(`./__fixtures__/program/rejections/${name}.js`);
      const exe = join(work, `rejections-${name}`);
      buildProgram(entry, exe, { root: here("../../..") });
      const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
      const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
      expect(native.stdout).toBe(node.stdout);
      expect(native.status).toBe(node.status);
      // Node prints the error's stack (frames the runtime does not keep): its name and message.
      if (name === "unhandled") expect(native.stderr).toBe("Uncaught RangeError: nobody listens\n");
      else expect(native.stderr).toBe("");
    }
  }, 600_000);

  it("top-level await: an awaiting module and its importers evaluated asynchronously, in order; import() waits (#1361 P2)", () => {
    const entry = here("./__fixtures__/program/tla/entry.mjs");
    const exe = join(work, "tla-run");
    buildProgram(entry, exe, { root: here("../../..") });
    const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
    expect(native.stderr).toBe("");
    expect(native.stdout).toBe(node.stdout);
    expect(native.status).toBe(0);
  }, 600_000);

  it("zod 4 (yakcc's closure): its ECMAScript build, schemas built, parsed and refused as Node's (#1368, #1361 P2)", () => {
    const entry = here("./__fixtures__/program/zod/entry.mjs");
    const exe = join(work, "zod-run");
    const built = buildProgram(entry, exe, { root: here("../../..") });
    // An import resolves a package's exports as Node's ESM does (the import condition): zod's
    // ECMAScript build, its locales' anonymous default exports among it; not its CommonJS one.
    expect(built.modules.some((m) => m.endsWith("/zod/index.js"))).toBe(true);
    expect(built.modules.some((m) => m.endsWith(".cjs"))).toBe(false);
    expect(built.modules.some((m) => /\/zod\/v4\/locales\/\w+\.js$/.test(m))).toBe(true);
    const native = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
    const node = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 60_000 });
    expect(native.stderr).toBe("");
    expect(native.stdout).toBe(node.stdout);
    expect(native.status).toBe(0);
  }, 1_200_000);

  it("@yakcc/contracts' canonicalize and contract id (BLAKE3 from @noble/hashes), from their sources, equal Node's", () => {
    const run = nativeProgram("contract-id", here("./__fixtures__/program/contract-id-entry.ts"));
    const specs = fc.sample(spec, { numRuns: 100, seed: 1333 });
    const calls: [string, unknown[]][] = specs.flatMap((s) => [
      ["textOf", [s]] as [string, unknown[]],
      ["idOf", [s]] as [string, unknown[]],
    ]);
    const got = run(calls);
    const bad: string[] = [];
    specs.forEach((s, i) => {
      const t = canonicalizeText(s as never);
      const id = contractId(s as never);
      if (!same(got[2 * i], t) && bad.length < 3)
        bad.push(`text: ${JSON.stringify(got[2 * i])} vs ${JSON.stringify(t)}`);
      if (!same(got[2 * i + 1], id) && bad.length < 3)
        bad.push(`id: ${JSON.stringify(got[2 * i + 1])} vs ${id}`);
    });
    expect(bad).toEqual([]);
  }, 600_000);

  it("yakcc build --native: the acceptance command, built into an executable, prints what Node does", () => {
    const exe = join(work, "bin", "contract-id");
    const built = buildProgram(here("./__fixtures__/program/contract-id-cli.ts"), exe, {
      root: here("../../.."),
    });
    expect(built.modules.some((m) => m.endsWith("@noble/hashes/blake3.js"))).toBe(true);
    const specs = fc.sample(spec, { numRuns: 40, seed: 1361 });
    const run = spawnSync(
      exe,
      specs.map((s) => JSON.stringify(s)),
      { maxBuffer: 1 << 24 },
    );
    expect(run.stderr.toString()).toBe("");
    expect(run.status).toBe(0);
    const want = specs.map(
      (s) => `${contractId(s as never)} ${canonicalizeText(s as never).length}`,
    );
    expect(run.stdout.toString().split("\n").slice(0, -1)).toEqual(want);
    // No argument: the usage on stderr, exit code 2; malformed JSON: an uncaught SyntaxError, exit 1.
    const none = spawnSync(exe, []);
    expect([none.status, none.stdout.toString(), none.stderr.toString()]).toEqual([
      2,
      "",
      "usage: contract-id <spec.json>...\n",
    ]);
    const bad = spawnSync(exe, ["{not json"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr.toString()).toMatch(/SyntaxError/);
  }, 600_000);

  it("numbers and dates as text with no C library: V8's conversions, shaved, print what Node does (#1516)", () => {
    const entry = here("./__fixtures__/program/numbers-text/main.cjs");
    const exe = join(work, "bin", "numbers-text");
    buildProgram(entry, exe, { root: here("../../.."), noLibc: true });
    const run = spawnSync(exe, [], { maxBuffer: 1 << 24 });
    const node = spawnSync(process.execPath, [entry], { maxBuffer: 1 << 24 });
    expect([run.status, run.stderr.toString()]).toEqual([0, ""]);
    expect(run.stdout.toString()).toBe(node.stdout.toString());
  }, 600_000);

  it("strings made while it runs, one-byte (Latin-1) and two-byte, through what reads them, print what Node does (#1563)", () => {
    const entry = here("./__fixtures__/program/strings-encodings/main.cjs");
    const node = spawnSync(process.execPath, [entry], { maxBuffer: 1 << 24 });
    for (const noLibc of [false, true]) {
      const exe = join(work, "bin", `strings-encodings${noLibc ? "-nolibc" : ""}`);
      buildProgram(entry, exe, { root: here("../../.."), noLibc });
      const run = spawnSync(exe, [], { maxBuffer: 1 << 24 });
      expect([run.status, run.stderr.toString()]).toEqual([0, ""]);
      expect(run.stdout.toString()).toBe(node.stdout.toString());
    }
  }, 1_200_000);

  // #2153 Step B: no C library became the default on Linux only because nothing a program reaches
  // differs between the two builds. Name resolution and locale are what a C library would bring
  // (getaddrinfo, setlocale); each runs both ways and gives the same lines. Whether those lines are
  // Node's is not this test's: dns is refused (no module), and the locale methods are #2315.
  for (const fixture of ["dns-lookup", "locale"])
    it(`${fixture}: the same with and without a C library (#2153 Step B)`, () => {
      const entry = here(`./__fixtures__/program/${fixture}/main.cjs`);
      const runs = [false, true].map((noLibc) => {
        const exe = join(work, "bin", `${fixture}${noLibc ? "-nolibc" : "-libc"}`);
        buildProgram(entry, exe, { root: here("../../.."), noLibc });
        const run = spawnSync(exe, [], { maxBuffer: 1 << 24 });
        return [run.status, run.stdout.toString(), run.stderr.toString()];
      });
      expect(runs[0]?.[0]).toBe(0);
      expect(runs[1]).toEqual(runs[0]);
      // (One line an operation: none is lost to a crash in either build.)
      expect(String(runs[0]?.[1]).split("\n").length).toBe(
        (readFileSync(entry, "utf8").match(/^line\(/gm) ?? []).length + 1,
      );
      if (fixture === "locale")
        // A locale method with no locale data refuses, not answers (#2315).
        for (const l of String(runs[0]?.[1]).trim().split("\n"))
          if (/^(Number|Date|Array) toLocale/.test(l)) expect(l).toMatch(/ threw .*toLocale/);
      if (fixture === "dns-lookup")
        // Refused, not answered: there is no dns module in a native program.
        for (const l of String(runs[0]?.[1]).trim().split("\n")) expect(l).toMatch(/ threw .*dns/);
    }, 1_200_000);

  it("yakcc build --native with no C library: the acceptance command, static on system calls alone, prints what Node does", () => {
    const exe = join(work, "bin", "contract-id-nolibc");
    buildProgram(here("./__fixtures__/program/contract-id-cli.ts"), exe, {
      root: here("../../.."),
      noLibc: true,
    });
    // Static, no interpreter, and none of a C library's symbols.
    const headers = spawnSync("readelf", ["-lW", exe]).stdout.toString();
    expect(headers).not.toMatch(/INTERP|DYNAMIC/);
    // The runtime atoms' own symbols (ykv8.*) are shaved code, musl's allocator among them
    // (ykv8.m0.b.__libc_free is the binding of its atom); a C library's are anything else.
    const symbols = spawnSync("nm", [exe])
      .stdout.toString()
      .split("\n")
      .filter((l) => !/ ykv8\./.test(l))
      .join("\n");
    expect(symbols).toMatch(/ _start$/m);
    expect(symbols).not.toMatch(/__libc_start_main|GLIBC|__libc_/);
    const specs = fc.sample(spec, { numRuns: 40, seed: 1370 });
    const run = spawnSync(
      exe,
      specs.map((s) => JSON.stringify(s)),
      { maxBuffer: 1 << 24 },
    );
    expect([run.status, run.stderr.toString()]).toEqual([0, ""]);
    const want = specs.map(
      (s) => `${contractId(s as never)} ${canonicalizeText(s as never).length}`,
    );
    expect(run.stdout.toString().split("\n").slice(0, -1)).toEqual(want);
    const none = spawnSync(exe, []);
    expect([none.status, none.stdout.toString(), none.stderr.toString()]).toEqual([
      2,
      "",
      "usage: contract-id <spec.json>...\n",
    ]);
    const bad = spawnSync(exe, ["{not json"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr.toString()).toMatch(/SyntaxError/);
  }, 600_000);

  // #1333's acceptance: the same command on AArch64, ARMv7 and RISC-V (run under QEMU).
  for (const [target, qemu] of [
    ["aarch64-linux", "qemu-aarch64"],
    ["arm-linux", "qemu-arm"],
    ["riscv64-linux", "qemu-riscv64"],
  ] as const)
    it.skipIf(!canRun(target))(
      `yakcc build --native --target ${target}: the acceptance command prints what Node does`,
      () => {
        const exe = join(work, "bin", `contract-id-${target}`);
        buildProgram(here("./__fixtures__/program/contract-id-cli.ts"), exe, {
          root: here("../../.."),
          target,
        });
        const specs = fc.sample(spec, { numRuns: 12, seed: 1369 });
        const run = spawnSync(qemu, [exe, ...specs.map((s) => JSON.stringify(s))], {
          maxBuffer: 1 << 24,
        });
        expect([run.status, run.stderr.toString()]).toEqual([0, ""]);
        const want = specs.map(
          (s) => `${contractId(s as never)} ${canonicalizeText(s as never).length}`,
        );
        expect(run.stdout.toString().split("\n").slice(0, -1)).toEqual(want);
        // With no C library: static on the target's system calls alone, the same output.
        const bare = join(work, "bin", `contract-id-${target}-nolibc`);
        buildProgram(here("./__fixtures__/program/contract-id-cli.ts"), bare, {
          root: here("../../.."),
          target,
          noLibc: true,
        });
        expect(spawnSync("readelf", ["-lW", bare]).stdout.toString()).not.toMatch(/INTERP|DYNAMIC/);
        const nolibc = spawnSync(qemu, [bare, ...specs.map((s) => JSON.stringify(s))], {
          maxBuffer: 1 << 24,
        });
        expect([nolibc.status, nolibc.stderr.toString()]).toEqual([0, ""]);
        expect(nolibc.stdout.toString().split("\n").slice(0, -1)).toEqual(want);
      },
      // (The first build for a target compiles the runtime's atoms, once, cached.)
      3_600_000,
    );
});
