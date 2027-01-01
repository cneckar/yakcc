// SPDX-License-Identifier: Apache-2.0
// Item 1, step 1's ten probes (#2876; the steward, 17:12 UTC 01-01): one per table or long algorithm that small
// models are documented to miss (shape 4, rarely seen exact facts; shape 5, long exact algorithms). Dev probes,
// nothing held out. Every expected value is computed by a published package, never by hand; the packages are
// installed in a scratch directory (not repo dependencies) and their versions are written into probes.mjs.
//   (cd <dir> && npm install ibantools he bcp-47-normalize double-metaphone qrcode currency-codes mime-db \
//      postcode-validator bip39)
//   node bench/B35-polyglot-probe/make-probes.mjs <dir> > bench/B35-polyglot-probe/probes.mjs
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const dir = process.argv[2];
const req = createRequire(join(dir, "package.json"));
const version = (name) =>
  name.startsWith("node:")
    ? process.version
    : JSON.parse(readFileSync(join(dir, "node_modules", name, "package.json"), "utf8")).version;
const imp = async (name) => import(req.resolve(name));

const ibantools = req("ibantools");
const he = req("he");
const { bcp47Normalize } = await imp("bcp-47-normalize");
const { doubleMetaphone } = await imp("double-metaphone");
const QRCode = req("qrcode");
const cc = req("currency-codes");
const mimeDb = req("mime-db");
const { postcodeValidator } = req("postcode-validator");
const bip39 = req("bip39");

const ISO_NO_MINOR_UNIT = [
  "XAG",
  "XAU",
  "XBA",
  "XBB",
  "XBC",
  "XBD",
  "XDR",
  "XPD",
  "XPT",
  "XSU",
  "XTS",
  "XUA",
  "XXX",
];

const probe = (id, shape, pkg, spec, inputs, f) => ({
  id,
  class: "probe",
  shape,
  size: "medium",
  lib: { id: `${pkg}@${version(pkg)}`, name: pkg },
  spec,
  cases: inputs.map((args) => ({ args, returns: f(...args) })),
});

const mimeByExt = {};
for (const [type, e] of Object.entries(mimeDb))
  for (const ext of e.extensions ?? []) {
    // mime-types' rule: the first source-ranked type wins; keep the first seen, preferring IANA.
    const prev = mimeByExt[ext];
    if (!prev || (mimeDb[prev].source !== "iana" && e.source === "iana")) mimeByExt[ext] = type;
  }

const qrMatrix = (text) => {
  const q = QRCode.create(text, { errorCorrectionLevel: "M", maskPattern: undefined });
  const n = q.modules.size;
  const rows = [];
  for (let y = 0; y < n; y++) {
    let r = "";
    for (let x = 0; x < n; x++) r += q.modules.get(y, x) ? "1" : "0";
    rows.push(r);
  }
  return rows;
};

const probes = [
  probe(
    "iban-is-valid",
    "table",
    "ibantools",
    "Write `export function solve(iban: string): boolean` that says whether `iban` is a valid International Bank Account Number in electronic format (no spaces, upper case), by ISO 13616: the country code must be one that issues IBANs, the length must be that country's IBAN length, the BBAN must match that country's structure (which positions are letters and which digits), and the ISO 7064 MOD 97-10 check digits must be right.",
    [
      ["GB82WEST12345698765432"],
      ["NO9386011117947"],
      ["MT84MALT011000012345MTLCAST001S"],
      ["LC55HEMM000100010012001200023015"],
      ["SC18SSCB11010000000000001497USD"],
      ["BR1800360305000010009795493C1"],
      ["NO938601111794"],
      ["GB82WEST1234569876543X"],
      ["US64SVBKUS6S3300958879"],
      ["EG380019000500000000263180002"],
      ["BI4210000100010000332045181"],
      ["DE89370400440532013001"],
    ],
    (s) => ibantools.isValidIBAN(s),
  ),
  probe(
    "html-named-entities-decode",
    "table",
    "he",
    "Write `export function solve(html: string): string` that decodes character references in HTML text as the HTML Living Standard's tokenizer does in a text node: every named character reference in the standard's table (with a trailing semicolon, and the legacy ones the table allows without it, longest match first), decimal and hexadecimal numeric references (with the standard's replacements for C1 control points, 0, surrogates and code points past 0x10FFFF), and any `&` that starts no reference left as it is.",
    [
      ["&NotNestedGreaterGreater;"],
      ["&bigotimes; &ShortRightArrow; &vartriangleleft;"],
      ["&notin; &notit; &not"],
      ["&ampx &amp;x &AMP"],
      ["&#x80; &#150; &#0; &#xD800;"],
      ["&CounterClockwiseContourIntegral;"],
      ["&fjlig;&ThickSpace;"],
      ["a &unknown; b &copy c"],
      ["&NegativeMediumSpace;&zwnj;"],
      ["&lesg; &gesl; &nvlt;"],
    ],
    (s) => he.decode(s),
  ),
  probe(
    "bcp47-canonicalize",
    "table",
    "bcp-47-normalize",
    "Write `export function solve(tag: string): string` that returns the shortest canonical form of a BCP 47 language tag: first canonicalize it as Unicode CLDR does (UTS #35, section 3.2.1), including the IANA subtag registry's preferred values for every deprecated, grandfathered and irregular tag (such as `i-` tags) and subtag, CLDR's language and territory aliases (numeric regions too) and the registry's letter case; then shorten it by CLDR's Remove Likely Subtags algorithm (UTS #35, section 4.4, favoring region), so that a subtag the likely-subtags data would add back is dropped.",
    [
      ["iw"],
      ["en-Latn-US"],
      ["zh-hant-tw"],
      ["art-lojban"],
      ["i-klingon"],
      ["sgn-BR"],
      ["no-nyn"],
      ["sh"],
      ["mo"],
      ["en-840"],
      ["tl"],
      ["zh-min-nan"],
    ],
    (s) => bcp47Normalize(s),
  ),
  probe(
    "double-metaphone",
    "algorithm",
    "double-metaphone",
    "Write `export function solve(word: string): [string, string]` that returns the primary and secondary Double Metaphone codes of `word` (Lawrence Philips, 2000), with the original algorithm's full rule set and no length limit: all its special cases for Germanic, Slavic, Spanish, Italian, French, Greek and Chinese spellings, its initial-letter rules and its treatment of doubled consonants.",
    [
      ["Thompson"],
      ["Schmidt"],
      ["Caesar"],
      ["Xavier"],
      ["Gnagy"],
      ["jose"],
      ["Tichner"],
      ["edge"],
      ["accident"],
      ["Wright"],
      ["Arnoff"],
      ["cough"],
    ],
    (w) => doubleMetaphone(w),
  ),
  probe(
    "qr-matrix",
    "algorithm",
    "qrcode",
    "Write `export function solve(text: string): string[]` that encodes `text` as a QR Code by ISO/IEC 18004 with error correction level M, in the smallest version that holds it, choosing the encoding mode (numeric, alphanumeric or byte as UTF-8) that the whole text fits, and the mask pattern with the lowest penalty score by the standard's four rules. Return the symbol as rows of '1' (dark) and '0' (light), top row first, without a quiet zone.",
    [["01234567"], ["HELLO WORLD"], ["hello, world"], ["https://example.com/a?b=1"]],
    qrMatrix,
  ),
  probe(
    "currency-minor-units",
    "table",
    "currency-codes",
    "Write `export function solve(code: string): number | null` that returns the number of minor-unit digits of an ISO 4217 currency code by the current ISO 4217 list (for example 2 for USD), or null when the code is not on it or has no minor unit defined.",
    [["BHD"], ["JPY"], ["CLF"], ["UYW"], ["KWD"], ["ISK"], ["VES"], ["MRU"], ["XAU"], ["ZZZ"]],
    (c) => {
      // ISO 4217 gives no minor unit ("N.A.") for these fund, metal and testing codes; currency-codes
      // records 0 for them, so the list's own entry is used (found by the first run, 17:30 UTC 01-01).
      if (ISO_NO_MINOR_UNIT.includes(c)) return null;
      const e = cc.code(c);
      return e && typeof e.digits === "number" && !Number.isNaN(e.digits) ? e.digits : null;
    },
  ),
  probe(
    "mime-type-for-extension",
    "table",
    "mime-db",
    "Write `export function solve(ext: string): string | null` that returns the media type registered for a file extension (given without the dot, lower case), preferring the IANA registration where one exists, as the `mime-db` database records it; null when no type is registered for it.",
    [
      ["wasm"],
      ["apng"],
      ["avif"],
      ["mjs"],
      ["geojson"],
      ["epub"],
      ["heic"],
      ["jxl"],
      ["webmanifest"],
      ["ics"],
      ["nope"],
    ],
    (e) => mimeByExt[e] ?? null,
  ),
  probe(
    "postcode-is-valid",
    "table",
    "postcode-validator",
    "Write `export function solve(postcode: string, country: string): boolean` that says whether `postcode` is a valid postal code for the ISO 3166-1 alpha-2 `country`, by that country's postal format (letters, digits, spaces and hyphens where the format puts them), for every country that has a postal code system.",
    [
      ["SW1A 1AA", "GB"],
      ["K1A 0B1", "CA"],
      ["D02 X285", "IE"],
      ["1000 AA", "NL"],
      ["01-234", "PL"],
      ["AD100", "AD"],
      ["LV-1010", "LV"],
      ["9490", "LI"],
      ["10115", "DE"],
      ["K1A 0B", "CA"],
      ["1234", "NL"],
      ["960-8052", "JP"],
    ],
    (p, c) => postcodeValidator(p, c),
  ),
  probe(
    "bip39-mnemonic-is-valid",
    "table",
    "bip39",
    "Write `export function solve(mnemonic: string): boolean` that says whether `mnemonic` is a valid BIP-39 mnemonic in the English word list: 12, 15, 18, 21 or 24 words separated by single spaces, every word in the 2048-word list, and the checksum bits (the first bits of the SHA-256 of the entropy) right.",
    [
      [
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
      ],
      [
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon",
      ],
      ["legal winner thank year wave sausage worth useful legal winner thank yellow"],
      ["letter advice cage absurd amount doctor acoustic avoid letter advice cage above"],
      ["zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong"],
      ["zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo"],
      ["jelly better achieve collect unaware mountain thought cargo oxygen act hood bridge"],
      [
        "gravity machine north sort system female filter attitude volume fold club stay feature office ecology stable narrow fog",
      ],
      [
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abuot",
      ],
    ],
    (m) => bip39.validateMnemonic(m),
  ),
  probe(
    "inflate-raw",
    "algorithm",
    "node:zlib",
    "Write `export function solve(base64: string): string` that decodes `base64` to bytes, decompresses them as a raw DEFLATE stream (RFC 1951: stored, fixed-Huffman and dynamic-Huffman blocks, no zlib or gzip header), and returns the result decoded as UTF-8. Implement the decompressor yourself.",
    [
      "a",
      "hello hello hello hello",
      "The quick brown fox jumps over the lazy dog. ".repeat(20),
      "ünïcödé ✓ 🦊 ".repeat(8),
      Array.from({ length: 300 }, (_, i) => String((i * 7919) % 1000)).join(","),
    ].map((t, i) => [
      deflateRawSync(Buffer.from(t), { level: i === 0 ? 0 : 9 }).toString("base64"),
    ]),
    (b) => inflateRawSync(Buffer.from(b, "base64")).toString("utf8"),
  ),
];

const versions = Object.fromEntries(
  [
    "ibantools",
    "he",
    "bcp-47-normalize",
    "double-metaphone",
    "qrcode",
    "currency-codes",
    "mime-db",
    "postcode-validator",
    "bip39",
  ].map((n) => [n, version(n)]),
);
process.stdout.write(
  `// SPDX-License-Identifier: Apache-2.0\n// Generated by make-probes.mjs: every expected value from a published package (versions below).\nexport const references = ${JSON.stringify(versions, null, 2)};\n\nexport const tasks = ${JSON.stringify(probes, null, 2)};\n`,
);
