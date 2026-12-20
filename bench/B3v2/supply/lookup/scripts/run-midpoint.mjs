// midpoint (excalidraw #11258) vs fractional-indexing@3.2.0 generateKeyBetween (+3-line wrapper).
// Inputs: the (a, b, digits) actually passed at midpoint's 4 call sites (index.ts:234/250/258/267),
// captured by driving excalidraw's own generateKeyBetween/generateNKeysBetween (upstream file at the
// merge commit, call-site lines rewritten to log their arguments) over key sequences listed below.
import fs from "node:fs";
const S = new URL("..", import.meta.url).pathname;
const src = fs.readFileSync(S + "upstream/excalidraw-fi-index.ts", "utf8").split("\n");
for (const n of [234, 250, 258, 267]) src[n - 1] = src[n - 1].replace("midpoint(", `__log(${n}, `);
src.push(
  "export const __calls: any[] = []; export const __sites: any = {}; function __log(site: number, a: string, b: any, d: string) { __sites[site] = (__sites[site] ?? 0) + 1; __calls.push([a, b, d]); return midpoint(a, b, d); }",
);
fs.writeFileSync(S + "upstream/instrumented.ts", src.join("\n"));
const X = await import(S + "upstream/instrumented.ts");
const { midpoint } = await import(S + "ref/midpoint.ts");
const { generateKeyBetween } = await import("fi3");

// wrapper (3 lines): fraction a/b -> keys under integer part "a<d0>"; b==null -> bound "a<d1>"
const cand = (a, b, digits) =>
  generateKeyBetween(
    `a${digits[0]}${a}`,
    b == null ? `a${digits[1]}` : `a${digits[0]}${b}`,
    digits,
  ).slice(2);

const B10 = "0123456789";
// drive the call sites
const drive = (digits) => {
  const g = (a, b) => X.generateKeyBetween(a, b, digits);
  const keys = [g(null, null)];
  for (let i = 0; i < 6; i++) keys.push(g(keys.at(-1), null)); // append
  for (let i = 0; i < 6; i++) keys.splice(1, 0, g(keys[0], keys[1])); // repeated insert after first
  for (let i = 0; i < 6; i++) keys.splice(keys.length - 1, 0, g(keys.at(-2), keys.at(-1))); // insert before last
  X.generateNKeysBetween(keys[0], keys[1], 7, digits);
  X.generateNKeysBetween(keys[3], keys[4], 5, digits);
  const zMax = "z" + digits.at(-1).repeat(26);
  g(zMax, null);
  g(zMax + digits[5], null); // largest integer -> call site 250
  const aMin = "A" + digits[0].repeat(26);
  g(null, aMin + digits[1]);
  g(null, aMin + digits[3] + digits[7]); // smallest integer -> call site 234
  const a1 = "a" + digits[1];
  g("a" + digits[0], a1);
  g("a" + digits[0] + digits[5], a1);
  g("a" + digits[0] + digits.at(-1), a1); // 267
};
drive(X.BASE_62_DIGITS);
// base 10 is not driven: excalidraw's validateOrderKey rejects the head letter unless it is in `digits`, so callers only use BASE_62.
const seen = new Set();
const inputs = [];
for (const c of X.__calls) {
  const k = JSON.stringify(c);
  if (!seen.has(k)) {
    seen.add(k);
    inputs.push(c);
  }
}
const run = (f, args) => {
  try {
    return { v: f(...args) };
  } catch (e) {
    return { threw: true };
  }
};
let same = 0;
const diffs = [];
for (const args of inputs) {
  const r = run(midpoint, args),
    c = run(cand, args);
  if (JSON.stringify(r) === JSON.stringify(c)) same++;
  else diffs.push({ args, r, c });
}
console.log(
  JSON.stringify(
    {
      name: "midpoint",
      callsPerSite: X.__sites,
      inputs: inputs.length,
      same,
      diffs: diffs.slice(0, 5),
      sample: inputs.slice(0, 6).map((a) => [a[0], a[1], a[2].length]),
    },
    null,
    1,
  ),
);
