import { pathToFileURL } from "node:url";
const E = process.argv[2];
const m = await import(
  pathToFileURL(`${E}/cookie-es_dist_index.mjs_parseSetCookie/closure.ts`).href
);
const ck = m.parseSetCookie ?? Object.values(m).find((v) => typeof v === "function");
const s = (x) => {
  const r = ck(x);
  return JSON.stringify({
    ...r,
    expires: r.expires instanceof Date ? r.expires.toISOString() : r.expires,
  });
};
console.log(s("a=b; Expires=Wed, 21 Oct 2015 07:28:00"));
console.log(s("a=b; Expires=Wed, 21 Oct 2015 07:28:00 GMT"));
console.log(s("a=b; Expires=Fri, 01 Jan 2100 00:00:00 GMT"));
