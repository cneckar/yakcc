// SPDX-License-Identifier: Apache-2.0
/**
 * What `Math`'s atom library is made of (DEC-DUC-OPERATIONS-AS-ATOMS-001, #1362, #1332): the shape
 * of a shaved atom, musl's functions whose C meaning is `Math`'s, and the rewrite of an atom's
 * reads of constant statics into constant data. The shave itself needs clang and the vendored C,
 * so it is `__fixtures__/math-library.ts`, run by `scripts/shave-math.ts` and the tests.
 */
import type { StaticDef } from "../raise-c.js";

/** musl's functions whose C meaning on doubles is `Math`'s: Math.floor, ceil, trunc, abs, sqrt. */
export const MUSL_MATH = ["floor", "ceil", "trunc", "fabs", "sqrt"] as const;
/** musl's own include order (its internal headers: libm.h's FORCE_EVAL, sqrt's table). */
export const MUSL_MATH_ARGS = (musl: string): string[] => [
  "-std=c11",
  "-nostdinc",
  "-ffreestanding",
  "-D_XOPEN_SOURCE=700",
  "-mlong-double-64",
  `-I${musl}yakcc`,
  `-I${musl}arch/x86_64`,
  `-I${musl}arch/generic`,
  `-I${musl}src/include`,
  `-I${musl}src/internal`,
  `-I${musl}obj/include`,
  `-I${musl}include`,
];

/** A shaved atom: the TypeScript the lifter reads, and the externals it references. */
export interface ShavedAtomSource {
  readonly source: string;
  readonly externals: readonly string[];
}

/**
 * A shaved atom as a generated library holds it: its source and externals, without what a front
 * end adds for its own evidence (a raised function's C signature).
 */
export const shavedAtom = (a: ShavedAtomSource): ShavedAtomSource => ({
  source: a.source,
  externals: a.externals,
});

/** A static of values alone, as its bytes (little-endian), or undefined. */
function constantBytes(def: StaticDef): number[] | undefined {
  if (def.at !== undefined) return undefined;
  const bytes = new DataView(new ArrayBuffer(Math.max(def.size, 1)));
  const SIZE: Record<string, number> = {
    i8: 1,
    u8: 1,
    i16: 2,
    u16: 2,
    i32: 4,
    u32: 4,
    i64: 8,
    u64: 8,
    f32: 4,
    f64: 8,
  };
  for (const item of def.init) {
    if (!("value" in item)) return undefined;
    const n = SIZE[item.kind];
    if (n === undefined || item.offset + n > def.size) return undefined;
    const v = item.value;
    if (item.kind === "f64") bytes.setFloat64(item.offset, Number(v), true);
    else if (item.kind === "f32") bytes.setFloat32(item.offset, Number(v), true);
    else if (n === 8) bytes.setBigUint64(item.offset, BigInt.asUintN(64, BigInt(v)), true);
    else if (n === 4) bytes.setUint32(item.offset, Number(v) >>> 0, true);
    else if (n === 2) bytes.setUint16(item.offset, Number(v) & 0xffff, true);
    else bytes.setUint8(item.offset, Number(v) & 0xff);
  }
  return [...new Uint8Array(bytes.buffer).slice(0, def.size)];
}

/**
 * An atom's reads of constant statics (a table of values, C's `const` data) as the constants
 * themselves: `__ykStatic("key")` the address of the bytes, `__ykData("u8", [..])`, in the atom.
 */
export function withConstants(source: string, statics: ReadonlyMap<string, StaticDef>): string {
  return source.replace(/__ykStatic\("([^"]+)"\)/g, (call, key: string) => {
    const def = statics.get(key);
    const bytes = def === undefined ? undefined : constantBytes(def);
    return bytes === undefined ? call : `__ykData("u8", [${bytes.join(", ")}])`;
  });
}
