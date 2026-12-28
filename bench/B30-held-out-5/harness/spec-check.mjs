// SPDX-License-Identifier: Apache-2.0
// Solutions written from each task's spec alone, without the module or the reference solution: every case
// must pass, or the spec does not say enough (fit tasks), or the reference is wrong (none tasks). SHA-1 and
// MD5 come from node's crypto; XXH32 and XXH64 are written here from Yann Collet's specification; the TLD
// list is IANA's published file (`tlds-alpha-by-domain.txt`), passed as the one argument.
//   node bench/B30-held-out-5/harness/spec-check.mjs <tlds-alpha-by-domain.txt>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");
const { taggedEqual } = await import(
  pathToFileURL(join(repo, "bench/B12-need-to-code/harness/sandbox.mjs")).href
);
const TLDS = new Set(
  readFileSync(process.argv[2], "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => l.trim().toLowerCase()),
);

const dec = (v) => {
  if (Array.isArray(v)) return v.map(dec);
  if (v === null || typeof v !== "object") return v;
  if ("$bytes" in v) return Uint8Array.from(v.$bytes);
  if ("$bigint" in v) return BigInt(v.$bigint);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]));
};
const enc = (v) => {
  if (v === undefined) return { $type: "undefined" };
  if (typeof v === "bigint") return { $bigint: String(v) };
  if (v instanceof Uint8Array) return { $bytes: [...v] };
  if (Array.isArray(v)) return v.map(enc);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]));
};

// ---- XXH32 and XXH64, from the specification ----
const P32 = [2654435761, 2246822519, 3266489917, 668265263, 374761393];
const rotl32 = (x, r) => ((x << r) | (x >>> (32 - r))) >>> 0;
function xxh32(b, seed) {
  const u32 = (i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
  const round = (acc, lane) =>
    Math.imul(rotl32((acc + Math.imul(lane, P32[1])) >>> 0, 13), P32[0]) >>> 0;
  let i = 0;
  let h;
  if (b.length >= 16) {
    let v1 = (seed + P32[0] + P32[1]) >>> 0;
    let v2 = (seed + P32[1]) >>> 0;
    let v3 = seed >>> 0;
    let v4 = (seed - P32[0]) >>> 0;
    for (; i + 16 <= b.length; i += 16) {
      v1 = round(v1, u32(i));
      v2 = round(v2, u32(i + 4));
      v3 = round(v3, u32(i + 8));
      v4 = round(v4, u32(i + 12));
    }
    h = (rotl32(v1, 1) + rotl32(v2, 7) + rotl32(v3, 12) + rotl32(v4, 18)) >>> 0;
  } else h = (seed + P32[4]) >>> 0;
  h = (h + b.length) >>> 0;
  for (; i + 4 <= b.length; i += 4)
    h = Math.imul(rotl32((h + Math.imul(u32(i), P32[2])) >>> 0, 17), P32[3]) >>> 0;
  for (; i < b.length; i++)
    h = Math.imul(rotl32((h + Math.imul(b[i], P32[4])) >>> 0, 11), P32[0]) >>> 0;
  h = Math.imul(h ^ (h >>> 15), P32[1]) >>> 0;
  h = Math.imul(h ^ (h >>> 13), P32[2]) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}
const M64 = (1n << 64n) - 1n;
const P64 = [
  11400714785074694791n,
  14029467366897019727n,
  1609587929392839161n,
  9650029242287828579n,
  2870177450012600261n,
];
const rotl64 = (x, r) => ((x << BigInt(r)) | (x >> BigInt(64 - r))) & M64;
function xxh64(b, seed) {
  const u64 = (i) => {
    let x = 0n;
    for (let k = 7; k >= 0; k--) x = (x << 8n) | BigInt(b[i + k]);
    return x;
  };
  const u32 = (i) => BigInt((b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0);
  const round = (acc, lane) => (rotl64((acc + lane * P64[1]) & M64, 31) * P64[0]) & M64;
  const merge = (h, v) => (((h ^ round(0n, v)) * P64[0]) & M64) + P64[3];
  let i = 0;
  let h;
  if (b.length >= 32) {
    let v = [(seed + P64[0] + P64[1]) & M64, (seed + P64[1]) & M64, seed, (seed - P64[0]) & M64];
    for (; i + 32 <= b.length; i += 32) v = v.map((x, k) => round(x, u64(i + 8 * k)));
    h = (rotl64(v[0], 1) + rotl64(v[1], 7) + rotl64(v[2], 12) + rotl64(v[3], 18)) & M64;
    for (const x of v) h = merge(h, x) & M64;
  } else h = (seed + P64[4]) & M64;
  h = (h + BigInt(b.length)) & M64;
  for (; i + 8 <= b.length; i += 8)
    h = (((rotl64(h ^ round(0n, u64(i)), 27) * P64[0]) & M64) + P64[3]) & M64;
  if (i + 4 <= b.length) {
    h = (((rotl64(h ^ ((u32(i) * P64[0]) & M64), 23) * P64[1]) & M64) + P64[2]) & M64;
    i += 4;
  }
  for (; i < b.length; i++) h = (rotl64(h ^ ((BigInt(b[i]) * P64[4]) & M64), 11) * P64[0]) & M64;
  h = ((h ^ (h >> 33n)) * P64[1]) & M64;
  h = ((h ^ (h >> 29n)) * P64[2]) & M64;
  return h ^ (h >> 32n);
}

const isObj = (v) => v !== null && typeof v === "object";
function detailed(a, b) {
  const out = { added: {}, deleted: {}, updated: {} };
  for (const k of Object.keys(b)) {
    if (!(k in a)) out.added[k] = b[k];
    else if (isObj(a[k]) && isObj(b[k])) {
      const d = detailed(a[k], b[k]);
      for (const p of ["added", "deleted", "updated"])
        if (Object.keys(d[p]).length) out[p][k] = d[p];
    } else if (a[k] !== b[k]) out.updated[k] = b[k];
  }
  for (const k of Object.keys(a)) if (!(k in b)) out.deleted[k] = undefined;
  return out;
}

const S = {
  "sha1-digest": (d) => new Uint8Array(createHash("sha1").update(d).digest()),
  "md5-digest": (d) => new Uint8Array(createHash("md5").update(d).digest()),
  "xxh64-bytes": xxh64,
  "xxh32-text": (s, seed) => xxh32(Buffer.from(s, "utf8"), seed),
  "email-tld-check": (email) => {
    const bad = (reason) => ({ valid: false, reason });
    const e = email.trim();
    if (!e) return bad("Email must be a non-empty string");
    if (e.length > 254) return bad("Email address is too long");
    const at = e.lastIndexOf("@");
    if (at <= 0) return bad("Email address must contain @");
    const local = e.slice(0, at);
    const domain = e.slice(at + 1);
    if (
      local.length > 64 ||
      local.startsWith(".") ||
      local.endsWith(".") ||
      local.includes("..") ||
      !/^[A-Za-z0-9._%+-]+$/.test(local)
    )
      return bad("Invalid characters or format in local part (before @)");
    const labels = domain.split(".");
    if (
      !domain ||
      domain.length > 253 ||
      labels.length < 2 ||
      !labels.every((l) => l.length <= 63 && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(l))
    )
      return bad("Invalid domain format");
    const tld = labels.at(-1).toLowerCase();
    return TLDS.has(tld) ? { valid: true } : bad(`"${tld}" is not a recognized TLD`);
  },
  "object-detailed-diff": detailed,
  "slug-german": (t) =>
    t
      .replace(/[äÄ]/g, "ae")
      .replace(/[öÖ]/g, "oe")
      .replace(/[üÜ]/g, "ue")
      .replace(/ß/g, "ss")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "-")
      .replace(/^-|-$/g, ""),
  "unified-patch-text": (p) => {
    const o = [];
    if (p.oldFileName === p.newFileName) o.push(`Index: ${p.oldFileName}`);
    o.push("=".repeat(67));
    o.push(`--- ${p.oldFileName}${p.oldHeader ? `\t${p.oldHeader}` : ""}`);
    o.push(`+++ ${p.newFileName}${p.newHeader ? `\t${p.newHeader}` : ""}`);
    for (const h of p.hunks)
      o.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines);
    return o.map((l) => `${l}\n`).join("");
  },
  "set-cookie-header": (n, v, o) => {
    const p = [`${encodeURIComponent(n)}=${encodeURIComponent(v)}`];
    if (o.path) p.push(`Path=${o.path}`);
    if (o.domain) p.push(`Domain=${o.domain}`);
    if (o.maxAge !== undefined) p.push(`Max-Age=${o.maxAge}`);
    if (o.httpOnly === true) p.push("HttpOnly");
    if (o.secure === true) p.push("Secure");
    if (o.sameSite !== undefined) p.push(`SameSite=${o.sameSite}`);
    return p.join("; ");
  },
  "uuid-version": (u) => {
    const ok =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(u) ||
      /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(u) ||
      /^f{8}-f{4}-f{4}-f{4}-f{12}$/i.test(u);
    if (!ok) throw new Error("Invalid UUID");
    return Number.parseInt(u[14], 16);
  },
  "truncate-suffix": (t, max, ell) => {
    const c = [...t];
    if (c.length <= max) return t;
    const k = [...ell].length;
    return k > max ? ell : c.slice(0, max - k).join("") + ell;
  },
  "dedent-block": (t) => {
    const lines = t.split("\n");
    while (lines.length && /^[ \t]*$/.test(lines[0]) && lines.length > 1) lines.shift();
    while (lines.length > 1 && /^[ \t]*$/.test(lines.at(-1))) lines.pop();
    if (lines.length === 1 && /^[ \t]*$/.test(lines[0])) return "";
    const ind = lines.filter((l) => /[^ \t]/.test(l)).map((l) => /^[ \t]*/.exec(l)[0].length);
    const n = Math.min(...ind);
    const body = lines.join("\n");
    if (!ind.length || n === 0) return body;
    return lines.map((l) => (/^[ \t]*/.exec(l)[0].length >= n ? l.slice(n) : l)).join("\n");
  },
  // ---- none tasks: written apart from the reference solutions ----
  "cron-field-values": (f, min, max) => {
    const vals = [];
    for (const part of f.split(",")) {
      const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
      const lo = m[1] === "*" ? min : +m[2];
      const hi = m[1] === "*" ? max : m[3] !== undefined ? +m[3] : lo;
      for (let v = lo; v <= hi; v += m[4] ? +m[4] : 1) if (!vals.includes(v)) vals.push(v);
    }
    return vals.sort((a, b) => a - b).join(" ");
  },
  "slug-ascii": (t) =>
    t
      .replace(/ß/g, "ss")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .join("-"),
  "truncate-words": (t, max, ell) => {
    if (t.length <= max) return t;
    const w = t.split(" ");
    for (let n = w.length; n > 0; n--) {
      const s = w.slice(0, n).join(" ");
      if (s.length + ell.length <= max) return s + ell;
    }
    return ell;
  },
  "gmail-only-key": (e) => {
    const [l, d] = e.trim().toLowerCase().split("@");
    if (d !== "gmail.com" && d !== "googlemail.com") return `${l}@${d}`;
    return `${l.split("+")[0].split(".").join("")}@gmail.com`;
  },
  "iso-weekday": (year, month, d) => {
    // Zeller's congruence: 0 = Saturday; January and February count as months 13 and 14 of the year before.
    const m = month < 3 ? month + 12 : month;
    const y = month < 3 ? year - 1 : year;
    const k = y % 100;
    const j = Math.floor(y / 100);
    const h =
      (d + Math.floor((13 * (m + 1)) / 5) + k + Math.floor(k / 4) + Math.floor(j / 4) + 5 * j) % 7;
    return ((h + 5) % 7) + 1;
  },
  "soundex-code": (name) => {
    const code = (c) =>
      ({
        b: 1,
        f: 1,
        p: 1,
        v: 1,
        c: 2,
        g: 2,
        j: 2,
        k: 2,
        q: 2,
        s: 2,
        x: 2,
        z: 2,
        d: 3,
        t: 3,
        l: 4,
        m: 5,
        n: 5,
        r: 6,
      })[c] ?? 0;
    const s = name.toLowerCase();
    let out = s[0].toUpperCase();
    let prev = code(s[0]);
    for (const c of s.slice(1)) {
      if ("hw".includes(c)) continue;
      const d = code(c);
      if (d && d !== prev) out += d;
      prev = d;
    }
    return `${out}000`.slice(0, 4);
  },
};

const bench = resolve(here, "..");
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
let bad = 0;
let n = 0;
for (const t of tasks) {
  if (!S[t.id]) {
    bad++;
    console.log(`NO SOLUTION for ${t.id}`);
    continue;
  }
  for (const c of t.cases) {
    n++;
    let got;
    let threw = false;
    try {
      got = enc(S[t.id](...dec(c.args)));
    } catch {
      threw = true;
    }
    const ok = c.throws ? threw : !threw && taggedEqual(got, c.returns);
    if (!ok) {
      bad++;
      console.log(
        `DIFFERS ${t.id} ${JSON.stringify(c).slice(0, 200)}: ${threw ? "threw" : JSON.stringify(got).slice(0, 200)}`,
      );
    }
  }
}
console.log(`${n - bad} of ${n} cases pass from the specs alone`);
process.exit(bad ? 1 : 0);
