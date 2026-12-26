// Targeted inputs for the roots the static mark names, on the emitted atoms.
import { pathToFileURL } from "node:url";
const E = process.argv[2];
const load = async (dir, name) => {
  const m = await import(pathToFileURL(`${E}/${dir}/closure.ts`).href);
  return m[name] ?? Object.values(m).find((v) => typeof v === "function");
};
const show = (f) => {
  try {
    return JSON.stringify(f());
  } catch (e) {
    return `threw ${e?.name}`;
  }
};
const out = {};
const pb = await load("pretty-bytes_index.js_prettyBytes", "prettyBytes");
out.prettyBytes_default = show(() => pb(1234567));
out.prettyBytes_localeTrue = show(() => pb(1234567, { locale: true }));
out.prettyBytes_localeDe = show(() => pb(1234567, { locale: "de" }));
const ck = await load("cookie-es_dist_index.mjs_parseSetCookie", "parseSetCookie");
out.parseSetCookie_maxAge = show(() => ck("a=b; Max-Age=60"));
out.parseSetCookie_plain = show(() => ck("a=b; Path=/"));
const iso = await load("iso8601-duration_lib_index.js_parse", "parse");
out.iso_parse = show(() => iso("P1Y2M3DT4H5M6S"));
const sl = await load("_justrelate_slugify_dist_index.cjs_slugify", "slugify");
out.slugify = show(() => sl("Straße Ärger İstanbul"));
const tk = await load("diff_libcjs_diff_line.js_tokenize", "tokenize");
out.tokenize = show(() => tk("a\nb\n", {}));
console.log(JSON.stringify(out));
