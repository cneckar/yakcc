// SPDX-License-Identifier: Apache-2.0
// The inputs of raise-llvm-std.test.ts (#1517), the same each run: a xorshift generator.
let s = 0x9e3779b97f4a7c15n;
const rnd = () => {
  s ^= s << 13n;
  s &= (1n << 64n) - 1n;
  s ^= s >> 7n;
  s ^= s << 17n;
  s &= (1n << 64n) - 1n;
  return s;
};
const r = (n) => Number(rnd() % BigInt(n));
const words = [
  "Apple",
  "apple",
  "BB",
  "bb",
  "héllo",
  "HÉLLO",
  "ß",
  "İstanbul",
  "ǅ",
  "Σίσυφος",
  "日本語",
  "😀",
  "x",
  "end",
  "End",
];
const out = [];
for (let i = 0; i < 150; i++) {
  const bytes =
    i % 25 === 24
      ? Buffer.from([0x61, 0xff, 0x62])
      : Buffer.from(
          Array.from({ length: r(14) }, () => words[r(words.length)]).join(
            [" ", "\t", "  ", "\n"][r(4)],
          ),
          "utf8",
        );
  out.push(`W ${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join(" ")}`);
}
process.stdout.write(`${out.join("\n")}\n`);
