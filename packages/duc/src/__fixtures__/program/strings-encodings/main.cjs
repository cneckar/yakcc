// SPDX-License-Identifier: Apache-2.0
// Strings made while the program runs, Latin-1 ones (one-byte, V8's SeqOneByteString) and others
// (two-byte), through the operations that read them: each line must be what Node prints (#1563).
"use strict";
const out = [];
const show = (label, v) =>
  out.push(`${label}: ${typeof v === "string" ? JSON.stringify(v) : String(v)}`);

const word = ["caf", String.fromCharCode(233)].join(""); // "café", made at run time
const pi = `${String.fromCharCode(960)}r${"²"}`; // "πr²", two-byte
const ascii = "abc".repeat(3);
const latin = `${word}-${String.fromCharCode(255)}`;
show("word", word);
show("pi", pi);
show("lengths", [word.length, pi.length, ascii.length, latin.length].join(","));

// Units, read inline (s[i]) and by the runtime (charCodeAt, codePointAt).
let sum = 0;
for (let i = 0; i < latin.length; i++) sum += latin.charCodeAt(i);
show("charCodeAt sum", sum);
let chars = "";
for (let i = 0; i < latin.length; i++) chars += latin[i];
show("indexed", chars);
show("codePointAt", [word.codePointAt(3), pi.codePointAt(0), latin.codePointAt(5)].join(","));

// Joined: one-byte with one-byte, one-byte with two-byte.
const joined = word + pi;
show("joined", joined);
show("joined units", [...joined].map((c) => c.charCodeAt(0)).join(","));
let long = "";
for (let i = 0; i < 200; i++) long += i % 2 === 0 ? word : "x";
show("rope length", long.length);
show("rope slice", long.slice(195, 210));
show("rope char", long.charCodeAt(3));

// Searched and compared across encodings.
show(
  "includes",
  [joined.includes(String.fromCharCode(233)), joined.includes("πr"), ascii.includes("ca")].join(
    ",",
  ),
);
show(
  "indexOf",
  [joined.indexOf("π"), latin.indexOf(String.fromCharCode(255)), joined.lastIndexOf("a")].join(","),
);
show("startsWith", [joined.startsWith(word), latin.endsWith("ÿ")].join(","));
show("equal", [word === "café", `${word}` === `caf${"é"}`, word < pi, "caf" < word].join(","));
show("sorted", [pi, word, ascii, latin, "Zed"].sort().join("|"));

// Sliced, split, padded, replaced.
show("slice", [word.slice(1), latin.substring(2, 6), pi.slice(-2)].join("|"));
show("split", JSON.stringify(latin.split("-")));
show("chars", JSON.stringify(Array.from(word)));
show("pad", `${word.padStart(8, "·")}|${word.padEnd(7, "*")}`);
show(
  "replace",
  latin.replace(/[à-ÿ]/g, (c) => `<${c.charCodeAt(0)}>`),
);
show("match", JSON.stringify(`${word} ${word}s ${pi}`.match(/cafés?/g)));
show("regexp i", /CAFÉ/i.test(word));
show("trim", JSON.stringify(`  ${word}\t`.trim()));

// Case.
show("upper", [word.toUpperCase(), "straße".toUpperCase(), pi.toUpperCase()].join("|"));
show("lower", ["CAFÉ".toLowerCase(), latin.toLowerCase()].join("|"));

// Numbers, dates, BigInts and JSON from strings made at run time.
const digits = ["3", ".", "25", "e", "1"].join("");
show(
  "Number",
  [
    Number(digits),
    Number(` ${digits} `),
    Number.parseFloat(`${digits}xyz`),
    Number.parseInt(`0x${"ff"}`),
  ].join(","),
);
show("BigInt", BigInt(["123456789", "012345678", "901234567890"].join("")) * 2n);
show("Date.parse", Date.parse(["2020-01-02", "T03:04:05Z"].join("")));
const json = JSON.parse(`{"${word}": [1, "${latin}", "\\u03c0"], "n": ${digits}}`);
show("JSON.parse", JSON.stringify(json));
show("JSON key", json[word][1] === latin);

// Keys: a key made at run time finds the property a literal made, and the other way round.
const o = { café: 1, abc: 2, "πr²": 3 };
const made = {};
made[word] = "w";
made[pi] = "p";
// biome-ignore lint/complexity/useLiteralKeys: a computed read of a literal non-ASCII key, as written
show("keys", [o[word], o[ascii.slice(0, 3)], o[pi], made["café"], made["πr²"]].join(","));
const m = new Map([[word, 1]]);
m.set("café", 2);
show("map", `${m.size} ${m.get(word)}`);
const counts = {};
for (const w of `${word} ${ascii} ${word} ${pi}`.split(" ")) counts[w] = (counts[w] || 0) + 1;
show("counts", JSON.stringify(counts));
show("encodeURIComponent", encodeURIComponent(joined));
show(
  "decodeURIComponent",
  decodeURIComponent("caf%C3%A9%20%CF%80") === `${word} ${String.fromCharCode(960)}`,
);

console.log(out.join("\n"));

// A table by code point (canonicalize's escapes): an object of 8 keys or more read by a number,
// the key's digits found by the hash its one-byte string has.
const ESC = {};
for (let i = 0; i < 32; i++) ESC[i] = `\\u${i.toString(16).padStart(4, "0")}`;
ESC[34] = '\\"';
ESC[92] = "\\\\";
let escaped = "";
for (const c of 'a"b\\c\nd') escaped += ESC[c.charCodeAt(0)] ?? c;
console.log(escaped, ESC[34], ESC["92"], ESC[200]);
