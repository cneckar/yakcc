// SPDX-License-Identifier: Apache-2.0
// The C memory model's system calls (createCSystem): what a raised program's `syscall` gets back.
import { describe, expect, it } from "vitest";
import { createCMemory, createCSystem } from "./raise-c.js";

describe("createCSystem's mmap", () => {
  const system = createCSystem(createCMemory());
  const mmap = (length: bigint): bigint =>
    system.leaves.__yk_syscall(9n, 0n, length, 3n, 0x4022n, -1n, 0n) as bigint;

  it("maps whole pages, as the kernel does", () => {
    const a = mmap(10n);
    expect(a > 0n).toBe(true);
    expect(a % 4096n).toBe(0n);
  });

  it("answers ENOMEM for a mapping larger than the host gives, as the kernel does (#2150)", () => {
    // yk.c's collector asks for 64 GiB first, MAP_NORESERVE, and takes the first size mapped.
    expect(mmap(1n << 36n)).toBe(-12n);
    // The next, smaller ask is still answered.
    expect(mmap(1n << 20n) > 0n).toBe(true);
  });
});
