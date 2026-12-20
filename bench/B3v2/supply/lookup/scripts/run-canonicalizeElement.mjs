// canonicalizeElement (next-ai-draw-io #890) vs xml-c14n@0.0.6 exclusive C14N (wrapper: 3 lines).
// No tests. Call site: edit-gate.ts:72, inside contentFingerprint(), whose result is only compared with
// `!==` against another fingerprint (checkEditGate). So besides raw output we compare the caller-visible
// verdict "same fingerprint?" on pairs. Inputs: draw.io <root> subtrees built from the re-serialisations
// the file's own doc comments list (attribute order, pretty-printed whitespace) plus real edits.
// Stub: the reference takes a DOM Element; @xmldom/xmldom supplies it (attributes, childNodes, nodeType, tagName).
import { DOMParser } from "@xmldom/xmldom";
import c14nFactory from "xml-c14n";
const S = new URL("..", import.meta.url).pathname;
const { canonicalizeElement } = await import(S + "ref/canonicalizeElement.ts");
const canon = c14nFactory().createCanonicaliser("http://www.w3.org/2001/10/xml-exc-c14n#");
const cand = (el) =>
  new Promise((res, rej) => canon.canonicalise(el, (e, r) => (e ? rej(e) : res(r))));

const root = (s) => new DOMParser().parseFromString(s, "text/xml").documentElement;
const A =
  '<root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Hello" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="10" y="20" width="120" height="60" as="geometry"/></mxCell></root>';
const A_reordered =
  '<root><mxCell id="0"/><mxCell parent="0" id="1"/><mxCell parent="1" vertex="1" style="rounded=1;" value="Hello" id="2"><mxGeometry as="geometry" height="60" width="120" y="20" x="10"/></mxCell></root>';
const A_pretty = `<root>\n  <mxCell id="0" />\n  <mxCell id="1" parent="0" />\n  <mxCell id="2" value="Hello" style="rounded=1;" vertex="1" parent="1">\n    <mxGeometry x="10" y="20" width="120" height="60" as="geometry" />\n  </mxCell>\n</root>`;
const A_moved = A.replace('x="10"', 'x="200"');
const A_relabel = A.replace('value="Hello"', 'value="World"');
const A_extra = A.replace("</root>", '<mxCell id="3" value="" edge="1" parent="1"/></root>');
const T =
  '<root><mxCell id="2"><Array as="points"><mxPoint x="1"/></Array></mxCell><UserObject label="x" id="9">note</UserObject></root>';
const T_pretty =
  '<root>\n<mxCell id="2">\n <Array as="points"><mxPoint x="1"/></Array>\n</mxCell>\n<UserObject id="9" label="x">  note  </UserObject>\n</root>';
const docs = { A, A_reordered, A_pretty, A_moved, A_relabel, A_extra, T, T_pretty };
const pairs = [
  ["A", "A_reordered"],
  ["A", "A_pretty"],
  ["A_reordered", "A_pretty"],
  ["A", "A_moved"],
  ["A", "A_relabel"],
  ["A", "A_extra"],
  ["A_pretty", "A_moved"],
  ["T", "T_pretty"],
];
const r = {},
  c = {};
for (const [k, s] of Object.entries(docs)) {
  r[k] = canonicalizeElement(root(s));
  c[k] = await cand(root(s));
}
let raw = 0;
for (const k in docs) if (r[k] === c[k]) raw++;
let verdict = 0;
for (const [x, y] of pairs) {
  const vr = r[x] === r[y],
    vc = c[x] === c[y];
  if (vr === vc) verdict++;
  else console.log("DIFF verdict", x, y, "ref same?", vr, "c14n same?", vc);
}
console.log("sample ref :", r.T);
console.log("sample c14n:", JSON.stringify(c.T));
console.log(
  `canonicalizeElement: raw output ${raw}/${Object.keys(docs).length} same; equality verdicts ${verdict}/${pairs.length} same`,
);
