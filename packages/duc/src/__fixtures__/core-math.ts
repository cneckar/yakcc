// SPDX-License-Identifier: Apache-2.0
// CORE-MATH's correctly rounded binary64 functions (vendor/core-math), raised by the C front end
// with what they call from the C library shaved from musl (#1332, DEC-DUC-MATH-APPROXIMATED-001).
import { fileURLToPath } from "node:url";
import type { RaiseResult } from "../raise.js";
import { raise } from "../raise.js";
import { MUSL_ARGS, shaveMusl, withMuslInit } from "./c-musl.js";

export const CORE_MATH = fileURLToPath(new URL("../../vendor/core-math/", import.meta.url));

/** The functions ECMA-262 21.3.2 leaves implementation-approximated, each `cr_<name>`. */
export const CORE_MATH_FUNCTIONS = [
  "exp",
  "expm1",
  "log",
  "log1p",
  "log2",
  "log10",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "sinh",
  "cosh",
  "tanh",
  "asinh",
  "acosh",
  "atanh",
  "cbrt",
  "pow",
] as const;

export const coreMathFile = (fn: string): string => `${CORE_MATH}src/binary64/${fn}/${fn}.c`;

/**
 * CORE-MATH compiled as on a target with no SIMD extensions and no floating-point environment
 * (rounding to nearest, no exception flags), which is ECMAScript's: against musl's headers, the
 * x86 feature macros undefined, so it takes its portable C paths (`__builtin_round` for
 * roundeven, `fegetround` and `feraiseexcept` for the environment). musl's generic fenv.c is
 * that environment's: to nearest, and no flags.
 */
export const coreMathArgs = (fn: string): string[] => [
  ...MUSL_ARGS,
  "-std=c11",
  "-U__x86_64__",
  "-U__SSE2__",
  "-U__SSE4_1__",
  "-U__AVX__",
  "-U__FMA__",
  `-I${CORE_MATH}src/binary64/${fn}`,
];

/**
 * A CORE-MATH function raised, with the musl closure it calls (fma, copysign, round, the fenv
 * stubs) added to the result as functions of it, so every name it links is an atom or a leaf.
 */
export function raiseCoreMath(fn: string): { result: RaiseResult; muslRefused: string[] } {
  const r = raise({ kind: "c", files: [coreMathFile(fn)], args: coreMathArgs(fn) });
  const closure = withMuslInit(shaveMusl(r.externals));
  const statics = new Map(r.statics);
  for (const u of closure.units)
    for (const [k, d] of u.statics) if (!statics.has(k)) statics.set(k, d);
  const own = new Set(r.functions.map((f) => f.name));
  const functions = [
    ...r.functions,
    ...[...closure.atoms]
      .filter(([name]) => !own.has(name))
      .map(([name, a]) => ({ name, typescript: a.source, links: [...a.externals] })),
  ];
  const names = new Set(functions.map((f) => f.name));
  const externals = [...new Set(functions.flatMap((f) => f.links))]
    .filter((x) => !names.has(x))
    .sort();
  return {
    result: { ...r, functions, statics, externals },
    muslRefused: [...closure.refused, ...closure.missing.map((m) => `${m}: not found`)],
  };
}
