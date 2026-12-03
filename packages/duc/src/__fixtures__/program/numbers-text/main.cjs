// SPDX-License-Identifier: Apache-2.0
// Numbers and dates as text, natively with no C library: JSON.parse's and parseFloat's numbers,
// a RangeError's number, and every Date string form, around year 0 and the range's ends (#1516).
const out = [];
const t = (g) => {
  try {
    return g();
  } catch (e) {
    return `${e.name}: ${e.message}`;
  }
};
out.push(
  JSON.stringify(
    JSON.parse(
      "[1, -0, 1.5e300, 2.2250738585072014e-308, 0.1, 123456789012345678901234567890, -1e-400, 5e-324, 1E5, 0.30000000000000004]",
    ),
  ),
);
out.push(String(1 / JSON.parse("-0")));
out.push(
  JSON.stringify(
    [
      "  3.25abc",
      "-.5e1x",
      "Infinityx",
      "-Infinity",
      "+1e1000",
      "e5",
      "",
      ".",
      "0x10",
      "1e",
      "  \n 7",
      "1.7976931348623157e309",
      "9007199254740993",
    ].map(Number.parseFloat),
  ),
);
out.push(
  t(() => [1, 2].with(5, 0)),
  t(() => [1, 2].with(-3.5, 0)),
  t(() => [1].with(1e21, 0)),
);
for (const ms of [0, 1700000000123, -62198755200000, 253402300799999, 8.64e15, -8.64e15, -1]) {
  const d = new Date(ms);
  out.push(d.toISOString(), d.toUTCString(), String(d), d.toDateString(), d.toTimeString());
}
console.log(out.join("\n"));
