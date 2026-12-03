// SPDX-License-Identifier: Apache-2.0
/**
 * Shave `Math`'s atom library (DEC-DUC-OPERATIONS-AS-ATOMS-001, DEC-DUC-MATH-APPROXIMATED-001,
 * #1362, #1332). `scripts/shave-math.ts` runs this and writes `src/atoms/math.ts`; a test checks
 * `math.ts` is what this gives. Needs clang.
 *
 * - **The 21 implementation-approximated operations** (`Math.exp` … `Math.pow`): CORE-MATH's
 *   correctly rounded binary64 functions (`vendor/core-math`), raised by the C front end, each
 *   `cr_<fn>` named `<fn>`, with what it calls from the C library shaved from musl.
 * - **`Math.pow` (and `**`)** is QuickJS's `js_pow` (`vendor/quickjs`), ECMAScript's `**` over C's
 *   `pow`, with its `pow` linked to CORE-MATH's `cr_pow` (kept under that name). C99's `pow` gives 1
 *   for `1 ** NaN` and `(±1) ** ±Infinity`, where ECMAScript gives NaN; `js_pow` makes those NaN.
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
  // musl's: the functions whose C meaning on doubles is Math's, and sqrt's table.
  const musls = ["__math_invalid", ...MUSL_MATH].map((f) =>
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
  // ECMAScript's `**` over C's pow: QuickJS's js_pow, its `pow` CORE-MATH's `cr_pow`.
  const qjs = here("../../vendor/quickjs/");
  const quickjs = shaveCUnit(
    `${qjs}quickjs.c`,
    ["js_pow"],
    [`-I${qjs}`, "-D_GNU_SOURCE", '-DCONFIG_VERSION="2025-04-26"'],
    "clang",
    "quickjs",
  );
  for (const [k, r] of quickjs.refused) refused.set(`quickjs: ${k}`, r);
  const jsPow = quickjs.atoms.get("js_pow");
  if (jsPow === undefined) refused.set("pow", "QuickJS's js_pow did not raise");
  else {
    const toCrPow = (x: string): string => x.replace(/\bpow\b/g, "cr_pow");
    add(
      "pow",
      {
        source: toCrPow(jsPow.source),
        externals: [...new Set(jsPow.externals.map(toCrPow))].sort(),
      },
      "quickjs.c",
    );
  }
  // CORE-MATH's, each with its musl closure.
  for (const fn of CORE_MATH_FUNCTIONS) {
    const r = raise({ kind: "c", files: [coreMathFile(fn)], args: mathLibraryArgs(fn) });
    for (const x of r.refused) refused.set(`${fn}: ${x.name}`, x.reason.split("\n")[0] ?? x.reason);
    const closure = shaveMusl(r.externals);
    for (const x of closure.refused) refused.set(`${fn}: ${x}`, "musl refused");
    for (const x of closure.missing) refused.set(`${fn}: ${x}`, "not found in musl");
    const statics = new Map<string, StaticDef>(r.statics);
    for (const u of closure.units)
      for (const [k, d] of u.statics) if (!statics.has(k)) statics.set(k, d);
    // Each `cr_<fn>` is named `<fn>`, the atom its operation references; but `pow`'s operation is
    // js_pow, which calls `cr_pow` under its own name.
    const rename = (source: string): string =>
      fn === "pow" ? source : source.replace(new RegExp(`\\bcr_${fn}\\b`, "g"), fn);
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
  const todo: string[] = [...CORE_MATH_FUNCTIONS, ...MUSL_MATH];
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

/** The most characters a generated part holds (biome refuses a file over 1 MiB). */
const PART = 400_000;

/**
 * `src/atoms/math.ts` and its parts (`math-<n>.ts`): the library's atoms, split so that each file
 * stays under the formatter's size limit. Each file, with its name.
 */
export function mathLibrarySource(
  atoms: ReadonlyMap<string, ShavedAtomSource>,
): [string, string][] {
  const head = `// SPDX-License-Identifier: Apache-2.0
// GENERATED by scripts/shave-math.ts from vendor/core-math/src/binary64 (CORE-MATH 4531625f; the
// 21 implementation-approximated operations, correctly rounded), vendor/quickjs/quickjs.c (js_pow:
// ECMAScript's ** over cr_pow), what they call from musl, and
// vendor/musl/src/math/{floor,ceil,trunc,fabs,sqrt,sqrt_data,__math_invalid}.c (musl 1.2.5).
// Do not edit: shave again. (#1362, #1332)`;
  const parts: string[][] = [[]];
  let size = 0;
  for (const [name, a] of atoms) {
    const line = `  ${JSON.stringify(name)}: { source: ${JSON.stringify(a.source)}, externals: ${JSON.stringify(a.externals)} },`;
    if (size + line.length > PART && (parts[parts.length - 1] ?? []).length > 0) {
      parts.push([]);
      size = 0;
    }
    parts[parts.length - 1]?.push(line);
    size += line.length + 1;
  }
  const files: [string, string][] = parts.map((lines, i) => [
    `math-${i}.ts`,
    `${head}
import type { ShavedAtomSource } from "./shave-math.js";

/** Part ${i} of MATH_ATOM_SOURCES (\`math.ts\`). */
export const PART_${i}: Readonly<Record<string, ShavedAtomSource>> = {
${lines.join("\n")}
};
`,
  ]);
  files.push([
    "math.ts",
    `${head}
${parts.map((_, i) => `import { PART_${i} } from "./math-${i}.js";`).join("\n")}
import type { ShavedAtomSource } from "./shave-math.js";

/** \`Math\`'s atoms, shaved: the TypeScript the lifter reads, by name. */
export const MATH_ATOM_SOURCES: Readonly<Record<string, ShavedAtomSource>> = {
${parts.map((_, i) => `  ...PART_${i},`).join("\n")}
};
`,
  ]);
  return files;
}
