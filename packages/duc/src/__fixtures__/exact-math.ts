// SPDX-License-Identifier: Apache-2.0
// An exact oracle for the implementation-approximated Math functions (DEC-DUC-MATH-APPROXIMATED-001):
// each evaluated with big integers to about 400 bits, then rounded to the nearest double, ties to
// even. No engine and no floating-point arithmetic is involved. A value whose distance from a
// rounding midpoint is below the evaluation's error bound is reported undecided rather than
// guessed. The arguments are finite and in each function's domain; the special values (NaN,
// infinities, zeros, the domain's edges) are ECMA-262's and are tested separately.

/** A binary float of unbounded exponent: m * 2^e. */
interface Big {
  readonly m: bigint;
  readonly e: number;
}

let PREC = 400;

const bitLength = (x: bigint): number => (x < 0n ? -x : x).toString(2).length;

/** Kept to PREC bits (truncated: an error below 2^-PREC relative). */
function norm(m: bigint, e: number): Big {
  if (m === 0n) return { m: 0n, e: 0 };
  const extra = bitLength(m) - PREC;
  return extra > 0 ? { m: m >> BigInt(extra), e: e + extra } : { m, e };
}

const ZERO: Big = { m: 0n, e: 0 };
const big = (n: bigint | number): Big => norm(BigInt(n), 0);

export function fromDouble(d: number): Big {
  if (!Number.isFinite(d)) throw new Error(`not finite: ${d}`);
  if (d === 0) return ZERO;
  const v = new DataView(new ArrayBuffer(8));
  v.setFloat64(0, d);
  const bits = v.getBigUint64(0);
  const sign = bits >> 63n === 1n ? -1n : 1n;
  const exp = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & 0xfffffffffffffn;
  return exp === 0 ? norm(sign * frac, -1074) : norm(sign * (frac | 0x10000000000000n), exp - 1075);
}

const neg = (a: Big): Big => ({ m: -a.m, e: a.e });
const abs = (a: Big): Big => ({ m: a.m < 0n ? -a.m : a.m, e: a.e });
const ldexp = (a: Big, k: number): Big => ({ m: a.m, e: a.e + k });
const sign = (a: Big): number => (a.m > 0n ? 1 : a.m < 0n ? -1 : 0);

function add(a: Big, b: Big): Big {
  if (a.m === 0n) return b;
  if (b.m === 0n) return a;
  // (One far below the other's last bit: the larger, to PREC bits.)
  const top = (x: Big): number => x.e + bitLength(x.m);
  if (top(a) - top(b) > PREC + 8) return a;
  if (top(b) - top(a) > PREC + 8) return b;
  const e = Math.min(a.e, b.e);
  return norm((a.m << BigInt(a.e - e)) + (b.m << BigInt(b.e - e)), e);
}
const sub = (a: Big, b: Big): Big => add(a, neg(b));
const mul = (a: Big, b: Big): Big => norm(a.m * b.m, a.e + b.e);
function div(a: Big, b: Big): Big {
  if (b.m === 0n) throw new Error("division by zero");
  const s = PREC + bitLength(b.m) + 2;
  return norm((a.m << BigInt(s)) / b.m, a.e - b.e - s);
}
function cmp(a: Big, b: Big): number {
  return sign(sub(a, b));
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(bitLength(n) / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}
function sqrt(a: Big): Big {
  if (a.m < 0n) throw new Error("sqrt of a negative");
  if (a.m === 0n) return ZERO;
  let s = 2 * PREC + 4 - bitLength(a.m);
  if ((a.e - s) % 2 !== 0) s++;
  return norm(isqrt(a.m << BigInt(s)), (a.e - s) / 2);
}
function icbrt(n: bigint): bigint {
  let x = 1n << BigInt(Math.ceil(bitLength(n) / 3));
  for (;;) {
    const y = (2n * x + n / (x * x)) / 3n;
    if (y >= x) return x;
    x = y;
  }
}
function cbrt(a: Big): Big {
  if (a.m === 0n) return ZERO;
  const m = a.m < 0n ? -a.m : a.m;
  let s = 3 * PREC + 6 - bitLength(m);
  while ((((a.e - s) % 3) + 3) % 3 !== 0) s++;
  const r = norm(icbrt(m << BigInt(s)), (a.e - s) / 3);
  return a.m < 0n ? neg(r) : r;
}

/** Σ terms until one is below 2^-(PREC+16) of the sum's leading bit. */
function series(first: Big, next: (term: Big, n: number) => Big): Big {
  let sum = first;
  let term = first;
  for (let n = 1; n < 10000; n++) {
    term = next(term, n);
    if (term.m === 0n) break;
    sum = add(sum, term);
    if (term.e + bitLength(term.m) < sum.e + bitLength(sum.m) - PREC - 16) break;
  }
  return sum;
}

/** atanh(u) = u + u^3/3 + u^5/5 + …, |u| < 1. */
function atanhSeries(u: Big): Big {
  const u2 = mul(u, u);
  let power = u;
  return series(u, (_t, n) => {
    power = mul(power, u2);
    return div(power, big(2 * n + 1));
  });
}
/** atan(u) = u - u^3/3 + u^5/5 - …, |u| small. */
function atanSeries(u: Big): Big {
  const u2 = neg(mul(u, u));
  let power = u;
  return series(u, (_t, n) => {
    power = mul(power, u2);
    return div(power, big(2 * n + 1));
  });
}

const cache = new Map<string, Big>();
function constant(name: string, prec: number, make: () => Big): Big {
  const key = `${name}:${prec}`;
  let c = cache.get(key);
  if (c === undefined) {
    const was = PREC;
    PREC = prec;
    c = make();
    PREC = was;
    cache.set(key, c);
  }
  return c;
}
const LN2 = (): Big => constant("ln2", PREC + 64, () => ldexp(atanhSeries(div(big(1), big(3))), 1));
const PI = (prec: number): Big =>
  constant("pi", prec, () =>
    sub(ldexp(atanSeries(div(big(1), big(5))), 4), ldexp(atanSeries(div(big(1), big(239))), 2)),
  );

function expBig(x: Big): Big {
  if (x.m === 0n) return big(1);
  const ln2 = LN2();
  const k = BigInt(Math.round(toApprox(x) / Math.LN2));
  const r = sub(x, mul(big(k), ln2));
  const s = 16;
  const rs = ldexp(r, -s);
  let y = series(big(1), (t, n) => div(mul(t, rs), big(n)));
  for (let i = 0; i < s; i++) y = mul(y, y);
  return ldexp(y, Number(k));
}
function expm1Big(x: Big): Big {
  if (Math.abs(toApprox(x)) < 0.5) return series(x, (t, n) => div(mul(t, x), big(n + 1)));
  return sub(expBig(x), big(1));
}
function logBig(x: Big): Big {
  if (x.m <= 0n) throw new Error("log of a non-positive");
  // x = m * 2^e, m in [sqrt(1/2), sqrt(2)).
  let e = x.e + bitLength(x.m) - 1;
  let m = ldexp(x, -e);
  if (cmp(m, fromDouble(Math.SQRT2)) >= 0) {
    m = ldexp(m, -1);
    e++;
  }
  const u = div(sub(m, big(1)), add(m, big(1)));
  return add(mul(big(e), LN2()), ldexp(atanhSeries(u), 1));
}
function log1pBig(x: Big): Big {
  if (Math.abs(toApprox(x)) < 0.25) return ldexp(atanhSeries(div(x, add(big(2), x))), 1);
  return logBig(add(big(1), x));
}
function atanBig(x: Big): Big {
  if (x.m === 0n) return ZERO;
  if (cmp(abs(x), big(1)) > 0) {
    const r = sub(ldexp(PI(PREC + 64), -1), atanBig(div(big(1), abs(x))));
    return x.m < 0n ? neg(r) : r;
  }
  // atan(x) = 2 atan(x / (1 + sqrt(1 + x^2))), twice: |x| <= tan(pi/16).
  let y = x;
  for (let i = 0; i < 2; i++) y = div(y, add(big(1), sqrt(add(big(1), mul(y, y)))));
  return ldexp(atanSeries(y), 2);
}
function asinBig(x: Big): Big {
  const a = abs(x);
  let r: Big;
  if (cmp(a, ldexp(big(1), -1)) <= 0) r = atanBig(div(a, sqrt(sub(big(1), mul(a, a)))));
  else {
    // asin(a) = pi/2 - 2 asin(sqrt((1 - a) / 2)).
    const t = sqrt(ldexp(sub(big(1), a), -1));
    const inner = t.m === 0n ? ZERO : atanBig(div(t, sqrt(sub(big(1), mul(t, t)))));
    r = sub(ldexp(PI(PREC + 64), -1), ldexp(inner, 1));
  }
  return x.m < 0n ? neg(r) : r;
}
function acosBig(x: Big): Big {
  if (cmp(x, big(-1)) === 0) return PI(PREC + 64);
  return ldexp(atanBig(sqrt(div(sub(big(1), x), add(big(1), x)))), 1);
}
/** sin and cos of x, reduced by a multiple of pi/2 with pi to 1600 bits. */
function sinCos(x: Big): { sin: Big; cos: Big } {
  const was = PREC;
  PREC = 1600;
  const halfPi = ldexp(PI(1600), -1);
  const q = div(x, halfPi);
  // (The nearest integer to q.)
  const qi = q.e >= 0 ? q.m << BigInt(q.e) : (q.m + (1n << BigInt(-q.e - 1))) >> BigInt(-q.e);
  const r = sub(x, mul(norm(qi, 0), halfPi));
  PREC = was;
  const rr = norm(r.m, r.e);
  const r2 = neg(mul(rr, rr));
  const s = rr.m === 0n ? ZERO : series(rr, (t, n) => div(mul(t, r2), big(2 * n * (2 * n + 1))));
  const c = series(big(1), (t, n) => div(mul(t, r2), big((2 * n - 1) * 2 * n)));
  switch (Number(((qi % 4n) + 4n) % 4n)) {
    case 0:
      return { sin: s, cos: c };
    case 1:
      return { sin: c, cos: neg(s) };
    case 2:
      return { sin: neg(s), cos: neg(c) };
    default:
      return { sin: neg(c), cos: s };
  }
}

function toApprox(a: Big): number {
  if (a.m === 0n) return 0;
  const L = bitLength(a.m);
  const top = Number(a.m >> BigInt(Math.max(0, L - 60)));
  return top * 2 ** (a.e + Math.max(0, L - 60));
}

/**
 * The double nearest a, ties to even (subnormals and overflow as IEEE 754 has them), or
 * undecided when a is within its error bound of a midpoint.
 */
export function round(a: Big, margin = 80): number | "undecided" {
  if (a.m === 0n) return 0;
  const s = a.m < 0n ? -1 : 1;
  const m = a.m < 0n ? -a.m : a.m;
  const L = bitLength(m);
  const E = a.e + L - 1; // the leading bit's exponent
  if (E > 1023) return s * Number.POSITIVE_INFINITY;
  // (The bits kept: 53, or down to 2^-1074 for a subnormal.)
  const lsb = Math.max(E - 52, -1074);
  const shift = lsb - a.e;
  if (shift <= 0) return s * Number(m) * 2 ** a.e; // exact
  const q = m >> BigInt(shift);
  const rem = m - (q << BigInt(shift));
  const half = 1n << BigInt(shift - 1);
  // (The evaluation's error: below 2^(L - PREC + margin) in units of m's last bit.)
  const bound = L - PREC + margin;
  const d = rem > half ? rem - half : half - rem;
  if (bound >= 0 && d <= 1n << BigInt(bound)) return "undecided";
  const up = rem > half || (rem === half && (q & 1n) === 1n);
  const r = up ? q + 1n : q;
  return s * Number(r) * 2 ** lsb;
}

/** The correctly rounded value of a Math function at finite arguments in its domain. */
export function exact(fn: string, x: number, y = 0): number | "undecided" | "domain" {
  const X = (): Big => fromDouble(x);
  // (A zero argument, ±0, is a special case of each: ECMA-262's, tested with the others.)
  if (x === 0 || (fn === "atan2" && y === 0)) return "domain";
  switch (fn) {
    case "exp":
      if (x > 710) return Number.POSITIVE_INFINITY;
      if (x < -746) return 0;
      return round(expBig(X()));
    case "expm1":
      if (x > 710) return Number.POSITIVE_INFINITY;
      if (x < -50) return -1;
      return round(expm1Big(X()));
    case "log":
      return x > 0 ? round(logBig(X())) : "domain";
    case "log2":
      return x > 0 ? round(div(logBig(X()), LN2())) : "domain";
    case "log10":
      return x > 0 ? round(div(logBig(X()), logBig(big(10)))) : "domain";
    case "log1p":
      return x > -1 ? round(log1pBig(X())) : "domain";
    case "sin":
      return round(sinCos(X()).sin);
    case "cos":
      return round(sinCos(X()).cos);
    case "tan": {
      const { sin, cos } = sinCos(X());
      return round(div(sin, cos));
    }
    case "asin":
      return Math.abs(x) <= 1 ? round(asinBig(X())) : "domain";
    case "acos":
      return Math.abs(x) <= 1 ? round(acosBig(X())) : "domain";
    case "atan":
      return round(atanBig(X()));
    case "atan2": {
      const a = atanBig(abs(div(fromDouble(x), fromDouble(y))));
      const r = y > 0 ? a : sub(PI(PREC + 64), a);
      return round(x < 0 ? neg(r) : r);
    }
    case "sinh": {
      if (Math.abs(x) < 1) {
        const x2 = mul(X(), X());
        return round(series(X(), (t, n) => div(mul(t, x2), big(2 * n * (2 * n + 1)))));
      }
      if (Math.abs(x) > 711) return x > 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
      return round(ldexp(sub(expBig(X()), expBig(neg(X()))), -1));
    }
    case "cosh":
      if (Math.abs(x) > 711) return Number.POSITIVE_INFINITY;
      return round(ldexp(add(expBig(X()), expBig(neg(X()))), -1));
    case "tanh": {
      if (Math.abs(x) > 400) return x > 0 ? 1 : -1;
      const e = expm1Big(ldexp(X(), 1));
      return round(div(e, add(e, big(2))));
    }
    case "asinh": {
      const a = abs(X());
      const r = log1pBig(add(a, div(mul(a, a), add(big(1), sqrt(add(big(1), mul(a, a)))))));
      return round(x < 0 ? neg(r) : r);
    }
    case "acosh": {
      if (x < 1) return "domain";
      const t = sub(X(), big(1));
      return round(log1pBig(add(t, sqrt(mul(t, add(X(), big(1)))))));
    }
    case "atanh": {
      if (Math.abs(x) >= 1) return "domain";
      if (Math.abs(x) < 0.5) return round(atanhSeries(X()));
      return round(ldexp(logBig(div(add(big(1), X()), sub(big(1), X()))), -1));
    }
    case "cbrt":
      return round(cbrt(X()));
    case "pow": {
      // (x > 0: a negative base and the zeros are the special cases.)
      if (!(x > 0)) return "domain";
      if (y === 0) return 1;
      const t = mul(fromDouble(y), logBig(X()));
      if (toApprox(t) > 800) return Number.POSITIVE_INFINITY;
      if (toApprox(t) < -800) return 0;
      return round(expBig(t));
    }
    default:
      throw new Error(`no oracle for ${fn}`);
  }
}
