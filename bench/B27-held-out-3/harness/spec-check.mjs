// SPDX-License-Identifier: Apache-2.0
// Solutions written from each fit task's spec alone, without the module: every case must pass, or the
// spec does not say enough.
//   node bench/B27-held-out-3/harness/spec-check.mjs
import { isDeepStrictEqual } from "node:util";

const S = {
  "route-params"(pattern) {
    const out = [];
    let depth = 0;
    let i = 0;
    const idStart = /[A-Za-z_$]/;
    const idCont = /[A-Za-z0-9_$]/;
    while (i < pattern.length) {
      const c = pattern[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if ("()[]?+!".includes(c)) throw new TypeError(`reserved ${c}`);
      if (c === "{") {
        depth++;
        i++;
        continue;
      }
      if (c === "}") {
        if (depth === 0) throw new TypeError("unmatched }");
        depth--;
        i++;
        continue;
      }
      if (c === ":" || c === "*") {
        i++;
        let name = "";
        if (pattern[i] === '"') {
          i++;
          while (i < pattern.length && pattern[i] !== '"') {
            if (pattern[i] === "\\") i++;
            name += pattern[i];
            i++;
          }
          if (pattern[i] !== '"') throw new TypeError("unclosed quote");
          i++;
        } else if (i < pattern.length && idStart.test(pattern[i])) {
          while (i < pattern.length && idCont.test(pattern[i])) name += pattern[i++];
        }
        if (name === "") throw new TypeError("missing name");
        out.push({ name, kind: c === ":" ? "param" : "wildcard", optional: depth > 0 });
        continue;
      }
      i++;
    }
    if (depth > 0) throw new TypeError("unclosed {");
    return out;
  },
  "merge-patches"(doc, patches) {
    const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    const apply = (obj, p) => {
      const o = { ...obj };
      for (const [k, v] of Object.entries(p)) {
        if (v === null) delete o[k];
        else if (plain(v)) o[k] = apply(plain(o[k]) ? o[k] : {}, v);
        else o[k] = v;
      }
      return o;
    };
    return patches.reduce(apply, structuredClone(doc));
  },
  "file-type"(hex) {
    const sigs = [
      ["png", ["89504E470D0A1A0A"]],
      ["jpg", ["FFD8FF"]],
      ["gif", ["474946383761", "474946383961"]],
      ["pdf", ["255044462D"]],
      ["zip", ["504B0304", "504B0506", "504B0708"]],
      ["gz", ["1F8B"]],
      ["bmp", ["424D"]],
      ["webp", ["52494646????????57454250"]],
      ["wav", ["52494646????????57415645"]],
      ["mp3", ["494433"]],
      ["ELF", ["7F454C46"]],
      ["wasm", ["0061736D"]],
      ["7z", ["377ABCAF271C"]],
      ["rar", ["526172211A07"]],
      ["tif", ["49492A00"]],
      ["tiff", ["4D4D002A"]],
      ["flac", ["664C6143"]],
      ["class", ["CAFEBABE"]],
    ];
    const h = hex.toUpperCase();
    for (const [name, list] of sigs)
      for (const s of list) {
        if (h.length < s.length) continue;
        let ok = true;
        for (let i = 0; i < s.length; i++)
          if (s[i] !== "?" && s[i] !== h[i]) {
            ok = false;
            break;
          }
        if (ok) return name;
      }
    return null;
  },
  "byte-size"(n, unit, decimals) {
    if (!Number.isFinite(n)) return null;
    const units = ["B", "KB", "MB", "GB", "TB", "PB"];
    let u = unit;
    if (u === null) {
      u = "B";
      for (let i = 5; i >= 0; i--)
        if (Math.abs(n) >= 1024 ** i) {
          u = units[i];
          break;
        }
    }
    const v = n / 1024 ** units.indexOf(u);
    const f = 10 ** decimals;
    const r = (Math.sign(v) * Math.round(Math.abs(v) * f)) / f;
    let s = r.toFixed(decimals);
    if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
    if (s === "-0") s = "0";
    return `${s} ${u}`;
  },
  "pretty-duration"(ms, o) {
    const neg = ms < 0;
    const a = Math.abs(ms);
    const word = (n, w, short) => (o.verbose ? `${n} ${w}${n === 1 ? "" : "s"}` : `${n}${short}`);
    let parts;
    if (a < 1000) parts = [word(a, "millisecond", "ms")];
    else {
      const y = Math.floor(a / 31536000000);
      const d = Math.floor((a % 31536000000) / 86400000);
      const h = Math.floor((a % 86400000) / 3600000);
      const m = Math.floor((a % 3600000) / 60000);
      const restMs = a % 60000;
      parts = [];
      if (y) parts.push(word(y, "year", "y"));
      if (d) parts.push(word(d, "day", "d"));
      if (h) parts.push(word(h, "hour", "h"));
      if (m) parts.push(word(m, "minute", "m"));
      if (restMs) {
        const tenths = Math.floor(restMs / 100);
        const sec = o.compact ? Math.floor(restMs / 1000) : tenths / 10;
        if (sec) parts.push(word(sec, "second", "s"));
      }
      if (o.compact) parts = parts.slice(0, 1);
      if (o.unitCount) parts = parts.slice(0, o.unitCount);
    }
    return (neg ? "-" : "") + parts.join(" ");
  },
  "split-set-cookie"(header) {
    if (Array.isArray(header)) return header.flatMap((h) => S["split-set-cookie"](h));
    const out = [];
    let start = 0;
    for (let i = 0; i < header.length; i++) {
      if (header[i] !== ",") continue;
      const rest = header.slice(i + 1);
      const m = /^(\s*)[^=;,\s][^=;,]*=/.exec(rest);
      if (m) {
        out.push(header.slice(start, i));
        start = i + 1 + m[1].length;
      }
    }
    out.push(header.slice(start));
    return out.filter((s) => s !== "");
  },
  "cookie-parse"(header) {
    const out = {};
    for (const pair of header.split(";")) {
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const k = pair.slice(0, eq).trim();
      let v = pair.slice(eq + 1).trim();
      if (k in out) continue;
      if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') v = v.slice(1, -1);
      if (v.includes("%")) {
        try {
          v = decodeURIComponent(v);
        } catch {}
      }
      out[k] = v;
    }
    return out;
  },
  "semver-strict"(v) {
    const num = "(0|[1-9]\\d*)";
    const pre = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
    const re = new RegExp(
      `^${num}\\.${num}\\.${num}(?:-${pre}(?:\\.${pre})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
    );
    return re.test(v);
  },
};

const { tasks } = await import(new URL("../tasks.mjs", import.meta.url).href);
const fit = tasks.filter((t) => t.class === "fit");
const revive = (v) =>
  v === "__NaN" ? Number.NaN : v === "__Infinity" ? Number.POSITIVE_INFINITY : v;
let bad = 0;
for (const t of fit) {
  let ok = 0;
  for (const c of t.cases) {
    const args = c.args.map(revive);
    let r;
    let threw = false;
    try {
      r = S[t.id](...structuredClone(args));
    } catch {
      threw = true;
    }
    const pass = c.throws ? threw : !threw && isDeepStrictEqual(r, c.returns);
    if (pass) ok++;
    else {
      bad++;
      console.log(
        `  ${t.id}: ${JSON.stringify(c.args)} want ${c.throws ? "throw" : JSON.stringify(c.returns)} got ${threw ? "throw" : JSON.stringify(r)}`,
      );
    }
  }
  console.log(`${t.id} ${ok}/${t.cases.length}`);
}
process.exitCode = bad ? 1 : 0;
