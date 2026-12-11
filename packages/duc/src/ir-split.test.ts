// SPDX-License-Identifier: Apache-2.0
// A whole program's module split into parts (ir-split.ts, #1361 P2): each part assembles by
// itself, and the parts compiled and linked run as the module whole does.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { splitIrFile } from "./ir-split.js";

const has = (tool: string): boolean =>
  spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0;
const canRun = process.platform === "linux" && process.arch === "x64" && has("llc") && has("cc");

/** Shared and unshared globals and constants, an inlined helper, a linkonce one, a constructor. */
const MODULE = `; a program's modules
source_filename = "modules"

%pair = type { i64, i64 }
@ext = external global [4 x i64]
@llvm.global_ctors = appending global [1 x { i32, ptr, ptr }] [{ i32, ptr, ptr } { i32 65535, ptr @init, ptr null }]
@.str0 = private unnamed_addr constant [6 x i8] c"hello\\00"
@.str1 = private unnamed_addr constant [3 x i8] c"ab\\00"
@counter = internal global i64 0
@pairs = internal global [2 x %pair] zeroinitializer
@table = internal global [2 x ptr] [ptr @.str0, ptr @.str1]

define internal void @init() {
  store i64 100, ptr @counter
  ret void
}

define internal i64 @twice(i64 %x) alwaysinline {
  %r = add i64 %x, %x
  ret i64 %r
}

define linkonce_odr i64 @shared.helper(i64 %x) {
  %r = mul i64 %x, 3
  ret i64 %r
}

define internal i64 @first(ptr %p, i64 %n) {
  %c = load i64, ptr @counter
  %t = call i64 @twice(i64 %n)
  %s = add i64 %c, %t
  %b = load i8, ptr @.str0
  %w = zext i8 %b to i64
  %r = add i64 %s, %w
  ret i64 %r
}

define internal i64 @second(i64 %n) {
  %a = call i64 @first(ptr null, i64 %n)
  %h = call i64 @shared.helper(i64 %a)
  %t = call i64 @twice(i64 %h)
  %p = getelementptr [2 x ptr], ptr @table, i64 0, i64 1
  %q = load ptr, ptr %p
  %b = load i8, ptr %q
  %w = zext i8 %b to i64
  %f = getelementptr [2 x %pair], ptr @pairs, i64 0, i64 1, i32 1
  store i64 %w, ptr %f
  %r = add i64 %t, %w
  ret i64 %r
}

define i64 @program_main(i64 %n) {
  %a = call i64 @second(i64 %n)
  %c = load i64, ptr @counter
  %f = getelementptr [2 x %pair], ptr @pairs, i64 0, i64 1, i32 1
  %g = load i64, ptr %f
  %s = add i64 %a, %c
  %r = add i64 %s, %g
  ret i64 %r
}
`;

const MAIN = `#include <stdio.h>
long ext[4];
long program_main(long);
int main(void) { printf("%ld\\n", program_main(5)); return 0; }
`;

function build(dir: string, files: readonly string[], name: string): string {
  const objects = files.map((f, k) => {
    const o = join(dir, `${name}${k}.o`);
    execFileSync("llc", ["-filetype=obj", "-relocation-model=pic", "-o", o, f]);
    return o;
  });
  writeFileSync(join(dir, "main.c"), MAIN);
  const exe = join(dir, name);
  execFileSync("cc", ["-o", exe, join(dir, "main.c"), ...objects]);
  return execFileSync(exe, { encoding: "utf8" });
}

describe.skipIf(!canRun)("a whole program's module split into parts (#1361 P2)", () => {
  it("each part assembles; the parts linked run as the whole", () => {
    const dir = mkdtempSync(join(tmpdir(), "ir-split-"));
    try {
      const file = join(dir, "m.ll");
      writeFileSync(file, MODULE);
      const whole = build(dir, [file], "whole");
      // A part a function: every shared definition made hidden and declared where it is named.
      const { files } = splitIrFile(file, dir, 1);
      expect(files.length).toBeGreaterThan(2);
      const texts = files.map((f) => readFileSync(f, "utf8"));
      // The constructor list in the first part only; the linkonce helper wherever it may be named.
      expect(texts.filter((t) => t.includes("@llvm.global_ctors =")).length).toBe(1);
      expect(texts.every((t) => t.includes("define linkonce_odr i64 @shared.helper"))).toBe(true);
      // The inlined helper copied, internal, into each part naming it; never declared.
      expect(texts.filter((t) => t.includes("define internal i64 @twice")).length).toBe(2);
      expect(texts.some((t) => t.includes("declare hidden i64 @twice"))).toBe(false);
      // A function named from another part: hidden there, declared here.
      expect(texts.some((t) => t.includes("define hidden i64 @first(ptr %p, i64 %n)"))).toBe(true);
      expect(texts.some((t) => t.includes("declare hidden i64 @first(ptr, i64)"))).toBe(true);
      expect(texts.some((t) => t.includes("@pairs = external hidden global [2 x %pair]"))).toBe(
        true,
      );
      expect(build(dir, files, "split")).toBe(whole);
      // counter 100 (the constructor), "h" 104, "a" 97: ((100 + 10 + 104) * 3) * 2 + 97, + 100 + 97.
      expect(whole).toBe("1578\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a group's functions in its own part, whatever its size; the rest in the parts after (#1681)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ir-split-"));
    try {
      const file = join(dir, "m.ll");
      writeFileSync(file, MODULE);
      const whole = build(dir, [file], "whole");
      // @first and @program_main together in group 1, @second alone in group 0; @init in no group.
      const of = (name: string): number | undefined =>
        name === "second" ? 0 : name === "first" || name === "program_main" ? 1 : undefined;
      const { files } = splitIrFile(file, dir, 1 << 30, 30, { of, groups: 2 });
      expect(files.length).toBe(3);
      const texts = files.map((f) => readFileSync(f, "utf8"));
      // (The always-inlined helper is copied into each part naming it, as without groups.)
      const defines = (t: string): string[] =>
        [...t.matchAll(/^define (?!linkonce_odr)[^@]*@([\w.]+)\(/gm)]
          .map((m) => m[1] as string)
          .filter((n) => n !== "twice");
      expect(defines(texts[0] as string)).toEqual(["second"]);
      expect(defines(texts[1] as string)).toEqual(["first", "program_main"]);
      expect(defines(texts[2] as string)).toEqual(["init"]);
      expect(build(dir, files, "grouped")).toBe(whole);
      // A group the caller did not count is refused, not put somewhere.
      expect(() => splitIrFile(file, dir, 1 << 30, 30, { of: () => 2, groups: 2 })).toThrow(
        /group 2 is not one of 2/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
