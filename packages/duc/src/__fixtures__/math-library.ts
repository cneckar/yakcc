// SPDX-License-Identifier: Apache-2.0
/**
 * Shave `Math`'s atom library (DEC-DUC-OPERATIONS-AS-ATOMS-001, DEC-DUC-MATH-APPROXIMATED-001,
 * #1362, #1332). `scripts/shave-math.ts` runs this and writes `src/atoms/math.ts`; a test checks
 * `math.ts` is what this gives. Needs clang.
 *
 * - **20 of the 21 implementation-approximated operations** (`Math.exp` … `Math.cbrt`): CORE-MATH's
 *   correctly rounded binary64 functions (`vendor/core-math`), raised by the C front end, each
 *   `cr_<fn>` named `<fn>`, with what it calls from the C library shaved from musl.
 * - **`Math.pow` (and `**`)**: still V8 12.4's `ieee754.cc` (fdlibm), shaved, with its kernels and
 *   musl's `scalbn`. C's `pow` differs from ECMAScript's on two special cases (`1 ** NaN` and
 *   `(±1) ** ±Infinity` are NaN in ECMAScript, 1 in C99), and V8's fdlibm computes ECMAScript's;
 *   CORE-MATH's `cr_pow` computes C's. It moves to CORE-MATH once a source of ECMAScript's special
 *   cases over C's `pow` is vendored (#1332).
 * - **musl's `floor`, `ceil`, `trunc`, `fabs` and `sqrt`**, whose C meaning on doubles is `Math`'s.
 *
 * CORE-MATH is compiled in the Math library's C environment (`src/atoms/core-math-env`): its one
 * use of the C library's output, a report of a worst case its proofs exclude before `exit(1)`,
 * prints nothing and traps (a store to address 0) instead of ending a process. Its errno writes are
 * off (CORE_MATH_SUPPORT_ERRNO is not defined), as ECMAScript has no errno. So the library has no
 * state, no system calls and no memory of its own beyond constant data.
 */
import { fileURLToPath } from "node:url";
import {
  MUSL_MATH,
  MUSL_MATH_ARGS,
  type ShavedAtomSource,
  shavedAtom,
  withConstants,
} from "../atoms/shave-math.js";
import { type StaticDef, shaveCUnit } from "../raise-c.js";
import { raise } from "../raise.js";
import { shaveMusl } from "./c-musl.js";
import { CORE_MATH_FUNCTIONS, coreMathArgs, coreMathFile } from "./core-math.js";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

/** The Math library's C environment: headers that precede the C library's for CORE-MATH. */
export const CORE_MATH_ENV = here("../atoms/core-math-env");

/** CORE-MATH's compiler arguments in the Math library's C environment. */
export const mathLibraryArgs = (fn: string): string[] => [
  `-I${CORE_MATH_ENV}`,
  ...coreMathArgs(fn),
];

/** The operations whose atoms are CORE-MATH's: every approximated one but `pow` (see above). */
export const CORE_MATH_OPERATIONS: readonly string[] = CORE_MATH_FUNCTIONS.filter(
  (f) => f !== "pow",
);

/** Every atom of `Math`, by name, and the refusals (none expected). */
export function shaveMathAtoms(): {
  readonly atoms: ReadonlyMap<string, ShavedAtomSource>;
  readonly refused: ReadonlyMap<string, string>;
} {
  const musl = here("../../vendor/musl/");
  const atoms = new Map<string, ShavedAtomSource>();
  const refused = new Map<string, string>();
  const add = (name: string, a: ShavedAtomSource, from: string): void => {
    const had = atoms.get(name);
    if (had !== undefined && had.source !== a.source) {
      refused.set(name, `defined differently by ${from} and an earlier unit`);
      return;
    }
    atoms.set(name, shavedAtom(a));
  };
  // musl's: scalbn (fdlibm pow's callee), the functions whose C meaning on doubles is Math's, and
  // sqrt's table.
  const musls = ["scalbn", "__math_invalid", ...MUSL_MATH].map((f) =>
    shaveCUnit(`${musl}src/math/${f}.c`, [f], MUSL_MATH_ARGS(musl), "clang"),
  );
  const tables = shaveCUnit(
    `${musl}src/math/sqrt_data.c`,
    [],
    MUSL_MATH_ARGS(musl),
    "clang",
    "sqrt_data",
    ["__rsqrt_tab"],
  );
  const muslStatics = new Map([...musls.flatMap((u) => [...u.statics]), ...tables.statics]);
  for (const u of [...musls, tables]) {
    for (const [k, r] of u.refused) refused.set(k, r);
    for (const [k, a] of u.atoms)
      add(k, { ...a, source: withConstants(a.source, muslStatics) }, "musl");
  }
  // V8's fdlibm pow, with the atoms of ieee754.cc it reaches.
  const v8 = here("../../vendor/v8/");
  const ieee754 = shaveCUnit(
    `${v8}src/base/ieee754.cc`,
    ["ieee754::", "__kernel", "__ieee754"],
    ["-std=c++20", `-I${v8}`, `-I${v8}include`],
  );
  for (const [k, r] of ieee754.refused) refused.set(`ieee754: ${k}`, r);
  const fromV8 = new Set<string>();
  const v8todo = ["pow"];
  while (v8todo.length > 0) {
    const name = v8todo.pop() as string;
    const a = ieee754.atoms.get(name);
    if (a === undefined || fromV8.has(name)) continue;
    fromV8.add(name);
    add(name, a, "ieee754.cc");
    // (A unit's externals do not list its own functions: the calls in the source do.)
    for (const m of a.source.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) v8todo.push(m[1] as string);
  }
  // CORE-MATH's, each with its musl closure.
  for (const fn of CORE_MATH_OPERATIONS) {
    const r = raise({ kind: "c", files: [coreMathFile(fn)], args: mathLibraryArgs(fn) });
    for (const x of r.refused) refused.set(`${fn}: ${x.name}`, x.reason.split("\n")[0] ?? x.reason);
    const closure = shaveMusl(r.externals);
    for (const x of closure.refused) refused.set(`${fn}: ${x}`, "musl refused");
    for (const x of closure.missing) refused.set(`${fn}: ${x}`, "not found in musl");
    const statics = new Map<string, StaticDef>(r.statics);
    for (const u of closure.units)
      for (const [k, d] of u.statics) if (!statics.has(k)) statics.set(k, d);
    const rename = (source: string): string =>
      source.replace(new RegExp(`\\bcr_${fn}\\b`, "g"), fn);
    for (const f of r.functions)
      add(
        rename(f.name),
        {
          source: withConstants(rename(f.typescript), statics),
          externals: [...new Set(f.links.map(rename))].sort(),
        },
        `core-math ${fn}`,
      );
    for (const [k, a] of closure.atoms)
      add(k, { ...a, source: withConstants(a.source, statics) }, `musl for ${fn}`);
  }
  // A read of a static that is not constant data is state the library cannot have.
  for (const [k, a] of atoms)
    if (/__ykStatic\(/.test(a.source)) refused.set(k, "reads a static that is not constant data");
  // The library is what the operations and musl's Math functions reach.
  const reach = new Set<string>();
  const todo: string[] = [...CORE_MATH_OPERATIONS, "pow", ...MUSL_MATH];
  while (todo.length > 0) {
    const name = todo.pop() as string;
    if (reach.has(name)) continue;
    const a = atoms.get(name);
    if (a === undefined) {
      refused.set(name, "no atom of that name");
      continue;
    }
    reach.add(name);
    for (const m of a.source.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      const callee = m[1] as string;
      if (callee !== "f" && atoms.has(callee) && !reach.has(callee)) todo.push(callee);
    }
  }
  return {
    atoms: new Map(
      [...atoms].filter(([k]) => reach.has(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
    refused,
  };
}
