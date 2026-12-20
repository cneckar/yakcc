// detectCharset (next-ai-draw-io #878) vs html-encoding-sniffer@7.0.0 (4-line wrapper).
// No tests exist. Inputs are built from the one call site (app/api/parse-url/route.ts:101):
// `detectCharset(response.headers.get("content-type"), await response.arrayBuffer())` on an arbitrary
// user-supplied web page, and the result is only used as `new TextDecoder(charset)`. So each input is a
// (Content-Type header | null, HTML bytes) pair of the kinds that fetch can return; they are synthetic.
// Compared: (a) the raw returned string, (b) `new TextDecoder(result).encoding`, which is all the caller sees.
import sniff from "html-encoding-sniffer";
const S = new URL("..", import.meta.url).pathname;
const { detectCharset } = await import(S + "ref/detectCharset.ts");

const cand = (contentType, buffer) => {
  const label = contentType?.match(/charset=([^;]+)/i)?.[1]?.trim();
  return sniff(new Uint8Array(buffer), {
    transportLayerEncodingLabel: label,
    defaultEncoding: "UTF-8",
    maxPrescanBytes: 4096,
  }).toLowerCase();
};

const enc = (s) => new TextEncoder().encode(s).buffer;
const page = (head) =>
  enc(`<!doctype html><html><head>${head}<title>t</title></head><body>héllo</body></html>`);
const pad = "<!-- " + "x".repeat(1500) + " -->";
const inputs = [
  ["header utf-8 + meta utf-8", "text/html; charset=utf-8", page('<meta charset="utf-8">')],
  ["header UTF-8 uppercase", "text/html; charset=UTF-8", page("")],
  ["header ISO-8859-1", "text/html; charset=ISO-8859-1", page("")],
  ["header windows-1251", "text/html;charset=windows-1251", page("")],
  ["header Shift_JIS", "text/html; charset=Shift_JIS", page("")],
  ["header with trailing param", "text/html; charset=utf-8; foo=bar", page("")],
  ["no charset in header, meta charset shift_jis", "text/html", page('<meta charset="shift_jis">')],
  [
    "no charset, meta http-equiv gb2312",
    "text/html",
    page('<meta http-equiv="Content-Type" content="text/html; charset=gb2312">'),
  ],
  ["no charset, unquoted meta charset=euc-kr", "text/html", page("<meta charset=euc-kr>")],
  ["no header at all, no meta", null, page("")],
  ["header without charset, no meta", "text/html", page("")],
  [
    "header charset wins over meta",
    "text/html; charset=utf-8",
    page('<meta charset="iso-8859-1">'),
  ],
  ["quoted header charset", 'text/html; charset="utf-8"', page("")],
  ["quoted header charset + meta big5", 'text/html; charset="big5"', page('<meta charset="big5">')],
  [
    "unknown header label, meta windows-1252",
    "text/html; charset=bogus",
    page('<meta charset="windows-1252">'),
  ],
  ["meta after 1500 bytes of head", "text/html", page(pad + '<meta charset="koi8-r">')],
  ["meta charset utf-16 (mis-declared)", "text/html", page('<meta charset="utf-16">')],
  [
    "UTF-8 BOM, header says iso-8859-1",
    "text/html; charset=iso-8859-1",
    new Uint8Array([0xef, 0xbb, 0xbf, ...new Uint8Array(page(""))]).buffer,
  ],
];
const run = (f, a, b) => {
  try {
    return f(a, b);
  } catch (e) {
    return "THREW " + e.message;
  }
};
let raw = 0,
  eff = 0;
for (const [label, ct, buf] of inputs) {
  const r = run(detectCharset, ct, buf),
    c = run(cand, ct, buf);
  const er = new TextDecoder(r).encoding,
    ec = new TextDecoder(c).encoding;
  if (r === c) raw++;
  if (er === ec) eff++;
  console.log(
    er === ec ? "same" : "DIFF",
    (r === c ? "" : "(raw differs)").padEnd(14),
    label,
    "|",
    r,
    "->",
    er,
    "|",
    c,
    "->",
    ec,
  );
}
console.log(
  `detectCharset: raw ${raw}/${inputs.length} same; decoder encoding ${eff}/${inputs.length} same`,
);
