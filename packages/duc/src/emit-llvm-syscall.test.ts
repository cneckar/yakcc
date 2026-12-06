// SPDX-License-Identifier: Apache-2.0
/**
 * The system-call leaf and the thread pointer natively (#1365 layer 0, #1361 P1, #1516): the system
 * module's, in LLVM, over the machine's memory:
 * - anonymous mmap, mprotect, munmap and clock_gettime are the kernel's, on the program's own
 *   pointers;
 * - brk gives 0 (refused: the C library's allocator owns the break);
 * - write and writev write the bytes at their pointers to the host's descriptor, after the C
 *   library's buffered output; exit ends the program with its status;
 * - fork, execve, pipe2, dup3, wait4 and kill make, feed and end a child process;
 * - a call with no number on the target gives -ENOSYS;
 * - __yk_tp is a zeroed 4 KiB block whose first word is its own address.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canRun, harness } from "./__fixtures__/native-harness.js";
import { buildProgram } from "./build.js";
import { emitLlvmBoxed } from "./emit-llvm-boxed.js";
import { liftAtom } from "./lift.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-syscall-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!canRun("x86_64-linux"))("the system-call leaf, natively (#1365)", () => {
  it("mmap, brk, munmap, clock_gettime, getpid, ENOSYS and the thread pointer", () => {
    const source = `export function f(k) {
      const m = __yk_syscall(9n, 0n, BigInt(5000 + k), 3n, 34n, -1n, 0n);
      const at = Number(m);
      __ykStore32(at + 8188, 7);
      const ts = __ykAlloc(16, 8);
      const clock = __yk_syscall(228n, 0n, BigInt(ts), 0n, 0n, 0n, 0n);
      const tp = __yk_tp();
      return [
        m > 0n && at % 4096 === 0, __ykLoad32(at + 8188), __ykLoad32(at + 8184),
        __yk_syscall(12n, 0n, 0n, 0n, 0n, 0n, 0n),
        __yk_syscall(11n, m, 8192n, 0n, 0n, 0n, 0n),
        clock, __ykLoad64(ts) > 1700000000n, __ykLoad64(ts + 8) < 1000000000n,
        __yk_syscall(39n, 0n, 0n, 0n, 0n, 0n, 0n) > 0n, __yk_syscall(999n, 0n, 0n, 0n, 0n, 0n, 0n),
        __yk_syscall(1n, 2n, BigInt(ts), 0n, 0n, 0n, 0n),
        tp === __ykLoad64(Number(tp)), __ykLoad64(Number(tp) + 4088), tp === __yk_tp(),
      ];
    }`;
    const run = harness(emitLlvmBoxed(liftAtom(source)), work);
    const { results, stderr } = run([[0], [3000]]);
    expect(results.length, stderr).toBe(2);
    for (const r of results)
      expect(r).toEqual([true, 7, 0, 0n, 0n, 0n, true, true, true, -38n, 0n, true, 0n, true]);
  }, 300_000);

  it("uname, getrandom, openat and read, getuid: the operating system's own (Node's os and crypto bindings)", () => {
    const source = `export function f(k) {
      const u = __ykAlloc(390, 8);
      const named = __yk_syscall(63n, BigInt(u), 0n, 0n, 0n, 0n, 0n);
      let sys = "";
      for (let i = 0; i < 65 && __ykLoad8(u + i) !== 0; i++) sys += String.fromCharCode(__ykLoad8(u + i));
      const r = __ykAlloc(64, 8);
      const got = __yk_syscall(318n, BigInt(r), BigInt(16 + k), 0n, 0n, 0n, 0n);
      let nonzero = 0;
      for (let i = 0; i < 16 + k; i++) if (__ykLoad8(r + i) !== 0) nonzero++;
      const path = __ykAlloc(16, 1);
      const name = "/proc/self/stat";
      for (let i = 0; i < name.length; i++) __ykStore8(path + i, name.charCodeAt(i));
      const fd = __yk_syscall(257n, -100n, BigInt(path), 524288n, 0n, 0n, 0n);
      const read = __yk_syscall(0n, fd, BigInt(r), 8n, 0n, 0n, 0n);
      const closed = __yk_syscall(3n, fd, 0n, 0n, 0n, 0n, 0n);
      return [named, sys, got, nonzero > 4, fd > 2n, read, closed, __yk_syscall(102n, 0n, 0n, 0n, 0n, 0n, 0n) >= 0n];
    }`;
    const run = harness(emitLlvmBoxed(liftAtom(source)), work);
    const { results, stderr } = run([[0], [7]]);
    expect(results, stderr).toEqual([
      [0n, "Linux", 16n, true, true, 8n, 0n, true],
      [0n, "Linux", 23n, true, true, 8n, 0n, true],
    ]);
  }, 300_000);

  it("mprotect: a mapping made without access is made writable (musl's mallocng's meta areas)", () => {
    const source = `export function f(k) {
      const m = __yk_syscall(9n, 0n, 8192n, 0n, 34n, -1n, 0n);
      const at = Number(m);
      const r = __yk_syscall(10n, m + 4096n, 4096n, 3n, 0n, 0n, 0n);
      __ykStore64(at + 4096 + 8 * k, 42n);
      return [r, __ykLoad64(at + 4096 + 8 * k), __yk_syscall(11n, m, 8192n, 0n, 0n, 0n, 0n)];
    }`;
    const run = harness(emitLlvmBoxed(liftAtom(source)), work);
    const { results, stderr } = run([[0], [9]]);
    expect(results, stderr).toEqual([
      [0n, 42n, 0n],
      [0n, 42n, 0n],
    ]);
  }, 300_000);

  it("fork, execve, pipe2, dup3, wait4 and kill: a child process (Node's child_process, through libuv's uv_spawn)", () => {
    const source = `export function f(k) {
      const str = (s) => {
        const p = __ykAlloc(s.length + 1, 1);
        for (let i = 0; i < s.length; i++) __ykStore8(p + i, s.charCodeAt(i));
        __ykStore8(p + s.length, 0);
        return p;
      };
      const argv = (a, b, c) => {
        const v = __ykAlloc(32, 8);
        __ykStore64(v, BigInt(str(a)));
        __ykStore64(v + 8, BigInt(str(b)));
        __ykStore64(v + 16, BigInt(str(c)));
        __ykStore64(v + 24, 0n);
        return v;
      };
      const sh = BigInt(str("/bin/sh"));
      const fds = __ykAlloc(8, 4);
      const piped = __yk_syscall(293n, BigInt(fds), 524288n, 0n, 0n, 0n, 0n);
      const rfd = BigInt(__ykLoad32(fds));
      const wfd = BigInt(__ykLoad32(fds + 4));
      const args = BigInt(argv("sh", "-c", "echo hi " + k + "; exit " + (3 + k)));
      const pid = __yk_syscall(57n, 0n, 0n, 0n, 0n, 0n, 0n);
      if (pid === 0n) {
        __yk_syscall(292n, wfd, 1n, 0n, 0n, 0n, 0n);
        __yk_syscall(59n, sh, args, 0n, 0n, 0n, 0n);
        __yk_syscall(60n, 127n, 0n, 0n, 0n, 0n, 0n);
      }
      __yk_syscall(3n, wfd, 0n, 0n, 0n, 0n, 0n);
      const buf = __ykAlloc(64, 1);
      let got = "";
      let n = __yk_syscall(0n, rfd, BigInt(buf), 64n, 0n, 0n, 0n);
      while (n > 0n) {
        for (let i = 0; i < Number(n); i++) got += String.fromCharCode(__ykLoad8(buf + i));
        n = __yk_syscall(0n, rfd, BigInt(buf), 64n, 0n, 0n, 0n);
      }
      __yk_syscall(3n, rfd, 0n, 0n, 0n, 0n, 0n);
      const status = __ykAlloc(8, 4);
      const waited = __yk_syscall(61n, pid, BigInt(status), 0n, 0n, 0n, 0n);
      const code = (__ykLoad32(status) >> 8) & 255;
      const sleeper = BigInt(argv("sh", "-c", "exec sleep 30"));
      const pid2 = __yk_syscall(57n, 0n, 0n, 0n, 0n, 0n, 0n);
      if (pid2 === 0n) {
        __yk_syscall(59n, sh, sleeper, 0n, 0n, 0n, 0n);
        __yk_syscall(60n, 127n, 0n, 0n, 0n, 0n, 0n);
      }
      const killed = __yk_syscall(62n, pid2, 9n, 0n, 0n, 0n, 0n);
      const waited2 = __yk_syscall(61n, pid2, BigInt(status), 0n, 0n, 0n, 0n);
      return [piped, pid > 0n, got, waited === pid, code, killed, waited2 === pid2, __ykLoad32(status) & 127];
    }`;
    const run = harness(emitLlvmBoxed(liftAtom(source)), work);
    const { results, stderr } = run([[0], [4]]);
    expect(results, stderr).toEqual([
      [0n, true, "hi 0\n", true, 3, 0n, true, 9],
      [0n, true, "hi 4\n", true, 7, 0n, true, 9],
    ]);
  }, 300_000);

  it("write and writev put C's bytes on the descriptor; exit ends the program with its status", () => {
    const entry = join(work, "hello.js");
    writeFileSync(
      entry,
      `const text = [104, 105, 10, 121, 111, 10];
const buf = __ykAlloc(32, 16);
for (let i = 0; i < text.length; i++) __ykStore8(buf + i, text[i]);
__yk_syscall(1n, 1n, BigInt(buf), 3n, 0n, 0n, 0n);
const iov = __ykAlloc(32, 16);
__ykStore64(iov, BigInt(buf + 3));
__ykStore64(iov + 8, 2n);
__ykStore64(iov + 16, BigInt(buf + 5));
__ykStore64(iov + 24, 1n);
__yk_syscall(20n, 1n, BigInt(iov), 2n, 0n, 0n, 0n);
__yk_syscall(231n, 7n, 0n, 0n, 0n, 0n, 0n);
console.log("not reached");
`,
    );
    const exe = join(work, "hello");
    buildProgram(entry, exe, { root: work });
    const r = spawnSync(exe, [], { encoding: "utf8" });
    expect(r.stdout).toBe("hi\nyo\n");
    expect(r.status).toBe(7);
  }, 300_000);
});
