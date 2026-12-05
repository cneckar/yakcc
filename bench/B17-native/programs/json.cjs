// SPDX-License-Identifier: Apache-2.0
// B17 json (#1660): a JSON text of <records> records (default 200000) generated from xorshift32
// seeded 0xDEADBEEF, parsed with JSON.parse, and its numeric leaves summed depth-first. Prints the
// text's length, the number of numeric leaves and their sum to three places.
let x = 0xdeadbeef | 0;
function next() {
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
function word() {
  let s = "";
  for (let k = 3 + (next() % 6); k > 0; k--) s += LETTERS[next() % 26];
  return s;
}
/** A decimal with three places, as text: the same characters on every side. */
function decimal() {
  const v = next() % 2000000;
  const f = String(v % 1000).padStart(3, "0");
  return `${next() % 2 === 0 ? "" : "-"}${Math.floor(v / 1000)}.${f}`;
}
function record(i) {
  // In the text's order: each draw of the generator where its characters go.
  let r = `{"id":${i},"name":"${word()}","score":${decimal()},"tags":[`;
  for (let k = next() % 5, first = true; k > 0; k--, first = false)
    r += `${first ? "" : ","}"${word()}"`;
  r += `],"nested":{"alpha":${next() % 1000},"beta":[`;
  for (let k = 1 + (next() % 6), first = true; k > 0; k--, first = false)
    r += `${first ? "" : ","}${next() % 100000}`;
  r += `],"gamma":{"delta":${decimal()},"ok":${["true", "false", "null"][next() % 3]}}}}`;
  return r;
}

const records = Number(process.argv[2] ?? 200000);
const parts = [];
for (let i = 0; i < records; i++) parts.push(record(i));
const text = `{"records":[${parts.join(",")}],"count":${records}}`;

let leaves = 0;
let sum = 0;
function walk(v) {
  if (typeof v === "number") {
    leaves++;
    sum += v;
  } else if (Array.isArray(v)) {
    for (const e of v) walk(e);
  } else if (v !== null && typeof v === "object") {
    for (const k in v) walk(v[k]);
  }
}
walk(JSON.parse(text));
console.log(`${text.length} ${leaves} ${sum.toFixed(3)}`);
