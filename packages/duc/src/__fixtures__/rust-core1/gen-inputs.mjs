// SPDX-License-Identifier: Apache-2.0
// The inputs of raise-llvm.test.ts (#1517), the same each run: a xorshift generator.

let s = 0x2545f4914f6cdd1dn;
const rnd = () => {
  s ^= s << 13n;
  s &= (1n << 64n) - 1n;
  s ^= s >> 7n;
  s ^= s << 17n;
  s &= (1n << 64n) - 1n;
  return s;
};
const r = (n) => Number(rnd() % BigInt(n));
const out = [];
const words = ["a", "bb", "héllo", "  ", "\t", "\n", "x y", "日本語", "😀😀", "z", " ", " ", "end"];
for (let i = 0; i < 120; i++) {
  let bytes;
  if (i % 10 === 9) bytes = Buffer.from([0xff, 0x61, 0xc3, r(256)]);
  else
    bytes = Buffer.from(
      Array.from({ length: r(12) }, () => words[r(words.length)]).join(r(2) ? " " : ""),
      "utf8",
    );
  out.push(`W ${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join(" ")}`);
}
for (let i = 0; i < 80; i++) {
  const n = r(i < 40 ? 12 : 300);
  out.push(
    `S ${n} ${Array.from({ length: n }, () => (i % 3 === 0 ? r(5) : Number(rnd() & 0xffffffffn))).join(" ")}`,
  );
}
for (let i = 0; i < 80; i++)
  out.push(
    `M ${rnd()} ${i % 4 === 0 ? r(10) : rnd()} ${i % 7 === 0 ? 0 : i % 2 ? rnd() : BigInt(r(1000))}`,
  );
const dbl = (x) => {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(x);
  return b.readBigUInt64LE().toString(16);
};
const ds = [
  0,
  -0,
  1.5,
  -2.25,
  3.25,
  1e10,
  -1e-7,
  123456.789,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  0.005,
  2.675,
];
for (let i = 0; i < 80; i++) {
  const a = i % 5 === 0 ? -(rnd() >> 1n) : rnd() >> BigInt(r(64));
  out.push(
    `F ${BigInt.asIntN(64, a)} ${Number(rnd() & 0xffffffffn)} ${dbl(i < 13 ? ds[i] : Number(BigInt.asIntN(64, rnd())) / 2 ** r(80))} ${i % 6 === 0 ? r(12) : 200}`,
  );
}
process.stdout.write(`${out.join("\n")}\n`);
