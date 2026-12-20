// SPDX-License-Identifier: Apache-2.0
/**
 * The end of a program's code (#2215): a program large enough to be compiled in parts (native.ts's
 * compileInParts) still ends with its sentinel, `yk_frame_end`, after every one of its functions.
 * The runtime's stack traces take a return address past it for no frame of the program's, so a
 * sentinel in the middle drops every frame of the code after it (a module's top level, #2215).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canRun } from "./__fixtures__/native-harness.js";
import { compileObject } from "./native.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-frame-end-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const hasSplit = spawnSync("llvm-split", ["--version"]).status === 0;

describe.skipIf(!canRun("x86_64-linux") || !hasSplit)(
  "a program's end, compiled in parts (#2215)",
  () => {
    it("the sentinel follows every function of the program, the lowering's weak one in a part or not", () => {
      // Enough functions that the optimized bitcode is compiled in parts, the lowering's own weak
      // sentinel among them in the middle, as emitLlvmProgram writes it.
      const n = 20_000;
      const fn = (i: number): string =>
        `define i64 @m0_f${i}(i64 %x) noinline {\n  %a = mul i64 %x, ${i + 3}\n  %b = xor i64 %a, ${i * 7 + 1}\n  %c = add i64 %b, %x\n  ret i64 %c\n}`;
      const fns = Array.from({ length: n }, (_, i) => fn(i));
      const ir = [
        ...fns.slice(0, n / 2),
        "define weak void @yk_frame_end() noinline {\n  ret void\n}",
        ...fns.slice(n / 2),
        `@yk_tab = constant [${n} x ptr] [${fns.map((_, i) => `ptr @m0_f${i}`).join(", ")}]`,
        "@yk_frame_end_ptr = constant ptr @yk_frame_end",
      ].join("\n");
      writeFileSync(
        join(work, "p.o"),
        compileObject({ ir, symbol: "", params: [], result: "i64" }, { target: "x86_64-linux" }),
      );
      writeFileSync(
        join(work, "main.c"),
        "extern void *yk_tab[]; extern void *yk_frame_end_ptr;\nint main(void) { return yk_tab[0] != 0 && yk_frame_end_ptr != 0 ? 0 : 1; }\n",
      );
      // Linked as build.ts links a program.
      execFileSync(
        "clang",
        ["-fuse-ld=lld", "-Wl,--gc-sections", "-Wl,--icf=safe", "main.c", "p.o", "-o", "exe"],
        { cwd: work, stdio: ["ignore", "ignore", "ignore"] },
      );
      const syms = execFileSync("nm", ["-n", "exe"], { cwd: work, encoding: "utf8" }).split("\n");
      const end = syms.findIndex((l) => / T yk_frame_end$/.test(l));
      expect(end).toBeGreaterThan(0);
      expect(syms.slice(0, end).filter((l) => / [tT] m0_f/.test(l)).length).toBe(n);
      expect(syms.slice(end + 1).filter((l) => / [tT] m0_f/.test(l))).toEqual([]);
    }, 600_000);
  },
);
