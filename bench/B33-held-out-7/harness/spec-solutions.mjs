// SPDX-License-Identifier: Apache-2.0
// Set 7's solutions written from each task's spec alone (harness/spec-check.mjs): by a fresh subagent that read
// only the 16 specs and their four examples (one file), without the packages, the reference solutions, the
// cases or this harness. Kept as it wrote them.
function semverCore(str, optional) {
  const s = str.trim();
  const re = optional
    ? /^v?(0|[1-9]\d*)(?:\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?)?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
    : /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
  const m = re.exec(s);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2] === undefined ? 0 : m[2]);
  const patch = Number(m[3] === undefined ? 0 : m[3]);
  if (
    optional &&
    (major > Number.MAX_SAFE_INTEGER ||
      minor > Number.MAX_SAFE_INTEGER ||
      patch > Number.MAX_SAFE_INTEGER)
  )
    return null;
  const prerelease = [];
  if (m[4] !== undefined) {
    for (const id of m[4].split(".")) {
      if (/^\d+$/.test(id)) {
        if (id.length > 1 && id[0] === "0") return null;
        prerelease.push(Number(id));
      } else prerelease.push(id);
    }
  }
  const build = m[5] !== undefined ? m[5].split(".") : [];
  let version = `${major}.${minor}.${patch}`;
  if (prerelease.length) version += `-${prerelease.join(".")}`;
  const fullVersion = build.length ? `${version}+${build.join(".")}` : version;
  return { version, fullVersion, major, minor, patch, prerelease, build };
}

function parseHunks(text, decode) {
  if (text === "") return [];
  const lines = text.split("\n");
  const out = [];
  const hdr = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/;
  let i = 0;
  const side = (a, b) => {
    const n = Number.parseInt(a, 10);
    if (b === undefined) return [n - 1, 1];
    if (decode ? b === "0" : Number.parseInt(b, 10) === 0) return [n, 0];
    return [n - 1, Number.parseInt(b, 10)];
  };
  while (i < lines.length) {
    const m = hdr.exec(lines[i]);
    if (!m) throw new Error(`Invalid patch header: ${lines[i]}`);
    const [start1, length1] = side(m[1], m[2]);
    const [start2, length2] = side(m[3], m[4]);
    const diffs = [];
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (line === "") {
        i++;
        continue;
      }
      const c = line[0];
      if (c === "@") break;
      let rest = line.substring(1);
      if (decode) {
        try {
          rest = decodeURI(rest);
        } catch (e) {
          throw new Error(`Illegal escape: ${line}`);
        }
      }
      if (c === "-") diffs.push([-1, rest]);
      else if (c === "+") diffs.push([1, rest]);
      else if (c === " ") diffs.push([0, rest]);
      else throw new Error(`Invalid patch line: ${line}`);
      i++;
    }
    out.push(
      decode
        ? { diffs, start1, start2, length1, length2 }
        : { start1, length1, start2, length2, diffs },
    );
  }
  return out;
}

function punycodeEncode(input) {
  const base = 36;
  const tMin = 1;
  const tMax = 26;
  const skew = 38;
  const damp = 700;
  const cps = Array.from(input).map((c) => c.codePointAt(0));
  let output = "";
  for (const c of cps) if (c < 0x80) output += String.fromCharCode(c);
  const b = output.length;
  let h = b;
  if (b > 0) output += "-";
  let n = 128;
  let delta = 0;
  let bias = 72;
  const digit = (d) => String.fromCharCode(d < 26 ? 97 + d : 22 + d);
  const adapt = (delta, numPoints, first) => {
    // biome-ignore lint/style/noParameterAssign: kept as the blind solver wrote it (spec-check.mjs)
    delta = first ? Math.floor(delta / damp) : delta >> 1;
    // biome-ignore lint/style/noParameterAssign: kept as the blind solver wrote it (spec-check.mjs)
    delta += Math.floor(delta / numPoints);
    let k = 0;
    while (delta > ((base - tMin) * tMax) >> 1) {
      // biome-ignore lint/style/noParameterAssign: kept as the blind solver wrote it (spec-check.mjs)
      delta = Math.floor(delta / (base - tMin));
      k += base;
    }
    return k + Math.floor(((base - tMin + 1) * delta) / (delta + skew));
  };
  while (h < cps.length) {
    let m = Number.POSITIVE_INFINITY;
    for (const c of cps) if (c >= n && c < m) m = c;
    delta += (m - n) * (h + 1);
    n = m;
    for (const c of cps) {
      if (c < n) delta++;
      if (c === n) {
        let q = delta;
        for (let k = base; ; k += base) {
          const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
          if (q < t) break;
          output += digit(t + ((q - t) % (base - t)));
          q = Math.floor((q - t) / (base - t));
        }
        output += digit(q);
        bias = adapt(delta, h + 1, h === b);
        delta = 0;
        h++;
      }
    }
    delta++;
    n++;
  }
  return output;
}

function isPlainObject(v) {
  if (v === null || typeof v !== "object") return false;
  if (Object.prototype.toString.call(v) !== "[object Object]") return false;
  const p = Object.getPrototypeOf(v);
  return p === null || p === Object.prototype;
}

export const solutions = {
  "parse-semantic-version": function solve(ver) {
    return semverCore(ver, false);
  },

  "extract-normalized-version-from-text": function solve(text) {
    const m = /(\d+)(?:\.(\d+)(?:\.(\d+))?)?/.exec(text);
    if (!m) return null;
    const parts = [m[1], m[2], m[3]];
    for (const p of parts) if (p !== undefined && p.length > 1 && p[0] === "0") return null;
    return parts.map((p) => (p === undefined ? "0" : p)).join(".");
  },

  "parse-text-patch-hunks": function solve(text) {
    return parseHunks(text, true);
  },

  "encode-lines-as-chars-for-diff": function solve(text1, text2) {
    const lineArray = [""];
    const index = new Map();
    const enc = (text) => {
      let chars = "";
      let start = 0;
      while (start < text.length) {
        let end = text.indexOf("\n", start);
        if (end === -1) end = text.length - 1;
        const line = text.substring(start, end + 1);
        start = end + 1;
        let idx = index.get(line);
        if (idx === undefined) {
          idx = lineArray.length;
          lineArray.push(line);
          index.set(line, idx);
        }
        chars += String.fromCharCode(idx);
      }
      return chars;
    };
    const chars1 = enc(text1);
    const chars2 = enc(text2);
    return { chars1, chars2, lineArray };
  },

  "deep-merge-config-objects": function solve(base, override, options) {
    if (!isPlainObject(base) || !isPlainObject(override))
      throw new TypeError("base and override must be plain objects");
    const strat = options == null || options.arrays === undefined ? "replace" : options.arrays;
    if (strat !== "replace" && strat !== "concat" && strat !== "union")
      throw new RangeError(`Unknown arrays strategy: ${String(strat)}`);
    const BAD = new Set(["__proto__", "constructor", "prototype"]);
    const clone = (v) => {
      if (isPlainObject(v)) {
        const o = {};
        for (const k of Object.keys(v)) if (!BAD.has(k)) o[k] = clone(v[k]);
        return o;
      }
      if (Array.isArray(v)) return v.slice();
      return v;
    };
    const merge = (b, o) => {
      const r = {};
      for (const k of Object.keys(b)) if (!BAD.has(k)) r[k] = clone(b[k]);
      for (const k of Object.keys(o)) {
        if (BAD.has(k)) continue;
        const ov = o[k];
        if (ov === undefined) continue;
        const bv = r[k];
        if (isPlainObject(bv) && isPlainObject(ov)) r[k] = merge(bv, ov);
        else if (Array.isArray(bv) && Array.isArray(ov)) {
          if (strat === "replace") r[k] = ov.slice();
          else if (strat === "concat") r[k] = bv.concat(ov);
          else r[k] = Array.from(new Set(bv.concat(ov)));
        } else r[k] = clone(ov);
      }
      return r;
    };
    return merge(base, override);
  },

  "describe-cron-schedule-in-english": function solve(expression) {
    const INVALID = "Invalid expression";
    if (typeof expression !== "string") return INVALID;
    let e = expression.trim();
    const aliases = {
      "@yearly": "0 0 1 1 *",
      "@annually": "0 0 1 1 *",
      "@monthly": "0 0 1 * *",
      "@weekly": "0 0 * * 0",
      "@daily": "0 0 * * *",
      "@midnight": "0 0 * * *",
      "@hourly": "0 * * * *",
    };
    const al = aliases[e.toLowerCase()];
    if (al) e = al;
    const f = e.split(/\s+/);
    if (f.length !== 5) return INVALID;
    const MON = [
      "jan",
      "feb",
      "mar",
      "apr",
      "may",
      "jun",
      "jul",
      "aug",
      "sep",
      "oct",
      "nov",
      "dec",
    ];
    const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    const specs = [
      [0, 59, null],
      [0, 23, null],
      [1, 31, null],
      [1, 12, MON, 1],
      [0, 7, DOW, 0],
    ];
    const val = (t, sp) => {
      if (/^\d+$/.test(t)) return Number(t);
      if (sp[2]) {
        const i = sp[2].indexOf(t.toLowerCase());
        if (i >= 0) return i + sp[3];
      }
      return Number.NaN;
    };
    const inb = (n, sp) => Number.isInteger(n) && n >= sp[0] && n <= sp[1];
    for (let i = 0; i < 5; i++) {
      const sp = specs[i];
      for (const item of f[i].split(",")) {
        const parts = item.split("/");
        if (parts.length > 2) return INVALID;
        const [rng, step] = parts;
        if (step !== undefined) {
          if (!/^\d+$/.test(step)) return INVALID;
          const s = Number(step);
          if (s < 1 || s > sp[1]) return INVALID;
        }
        if (rng === "*") continue;
        const ab = rng.split("-");
        if (ab.length === 1) {
          if (!inb(val(ab[0], sp), sp)) return INVALID;
        } else if (ab.length === 2) {
          const a = val(ab[0], sp);
          const b = val(ab[1], sp);
          if (!inb(a, sp) || !inb(b, sp) || a > b) return INVALID;
        } else return INVALID;
      }
    }
    const [mi, hr, dom, mon, dow] = f;
    const num = (t) => /^\d+$/.test(t);
    const star = (t) => t === "*";
    const pad = (t) => (t.length < 2 ? "0".repeat(2 - t.length) + t : t);
    const rest3 = star(dom) && star(mon) && star(dow);
    const restH = star(hr) && rest3;
    if (star(mi) && restH) return "Every minute";
    if (mi.startsWith("*/") && restH) return `Every ${mi.slice(2)} minutes`;
    if (mi === "0" && restH) return "Every hour, at minute 0";
    if (mi === "0" && hr === "0" && rest3) return "Every day at midnight (00:00)";
    if (mi === "0" && hr === "0" && dom === "1" && star(mon) && star(dow))
      return "At midnight on the 1st of every month";
    if (mi === "0" && hr === "0" && star(dom) && star(mon) && dow === "0")
      return "At midnight every Sunday";
    if (mi === "0" && hr.startsWith("*/") && rest3)
      return `Every ${hr.slice(2)} hours, at minute 0`;
    if (num(mi) && num(hr) && rest3) return `At ${pad(hr)}:${pad(mi)}, every day`;
    if (
      num(mi) &&
      num(hr) &&
      star(dom) &&
      star(mon) &&
      (dow === "1-5" || dow.toLowerCase() === "mon-fri")
    )
      return `At ${pad(hr)}:${pad(mi)}, Monday through Friday`;
    if (num(mi) && num(hr) && star(dom) && star(mon) && (dow === "0,6" || dow === "6,0"))
      return `At ${pad(hr)}:${pad(mi)}, Saturday and Sunday`;
    if (mi.startsWith("*/") && num(hr) && rest3)
      return `Every ${mi.slice(2)} minutes during hour ${pad(hr)}`;
    if (num(mi) && restH) return `At minute ${mi} of every hour`;
    if (num(mi) && num(hr) && num(dom) && star(mon) && star(dow))
      return `At ${pad(hr)}:${pad(mi)} on day ${dom} of every month`;
    return `Runs at minute ${mi}, hour ${hr}, day ${dom}, month ${mon}, weekday ${dow}`;
  },

  "domain-to-ascii-punycode": function solve(domain) {
    let d = domain.trim().toLowerCase();
    if (d.endsWith(".")) d = d.slice(0, -1);
    if (d === "" || /[\s\/?#@:\\\[\]]/.test(d)) return null;
    try {
      return new URL(`http://${d}`).hostname;
    } catch (e) {
      return null;
    }
  },

  "validate-email-address-with-ip-literals": function solve(email) {
    const s = email.trim();
    const re =
      /^(?:[^<>()\[\]\\.,;:\s@"]+(?:\.[^<>()\[\]\\.,;:\s@"]+)*|"[\s\S]+")@(?:\[(\d+)\.(\d+)\.(\d+)\.(\d+)\]|(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})$/;
    const m = re.exec(s);
    if (!m) return false;
    if (m[1] !== undefined) {
      for (let i = 1; i <= 4; i++) if (Number(m[i]) > 255) return false;
    }
    return true;
  },

  "utf8-encode-string-strict": function solve(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        const d = i + 1 < str.length ? str.charCodeAt(i + 1) : -1;
        if (d < 0xdc00 || d > 0xdfff) throw new Error(`Lone high surrogate at index ${i}`);
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        throw new Error(`Lone low surrogate at index ${i}`);
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else
        out.push(
          0xf0 | (c >> 18),
          0x80 | ((c >> 12) & 63),
          0x80 | ((c >> 6) & 63),
          0x80 | (c & 63),
        );
    }
    return new Uint8Array(out);
  },

  "format-bytes-as-uuid-string": function solve(bytes, offset) {
    if (bytes && !(typeof bytes.length === "number") && Array.isArray(bytes.$bytes))
      // biome-ignore lint/style/noParameterAssign: kept as the blind solver wrote it (spec-check.mjs)
      bytes = bytes.$bytes;
    const o = offset === undefined ? 0 : offset;
    let s = "";
    for (let i = 0; i < 16; i++) {
      s += (bytes[o + i] & 255).toString(16).padStart(2, "0");
      if (i === 3 || i === 5 || i === 7 || i === 9) s += "-";
    }
    return s;
  },

  "parse-semver-with-optional-minor-patch": function solve(text) {
    return semverCore(text, true);
  },

  "parse-literal-char-patch-hunks": function solve(text) {
    return parseHunks(text, false);
  },

  "apply-json-merge-patch": function solve(doc, patch) {
    const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    const apply = (d, p) => {
      const r = isObj(d) ? Object.assign({}, d) : {};
      for (const k of Object.keys(p)) {
        const v = p[k];
        if (v === null) delete r[k];
        else if (isObj(v)) r[k] = apply(isObj(r[k]) ? r[k] : {}, v);
        else r[k] = v;
      }
      return r;
    };
    return apply(doc, patch);
  },

  "uniform-cron-sentence": function solve(expr) {
    const [mi, hr, dom, mon, dow] = expr.split(" ");
    const num = (t) => /^\d+$/.test(t);
    const star = (t) => t === "*";
    const pad = (t) => (t.length < 2 ? `0${t}` : t);
    const rest3 = star(dom) && star(mon) && star(dow);
    if (star(mi) && star(hr) && rest3) return "Every minute";
    const st = /^\*\/(\d+)$/.exec(mi);
    if (st && star(hr) && rest3) return `Every ${st[1]} minutes`;
    if (num(mi) && star(hr) && rest3) return `At minute ${mi} of every hour`;
    if (num(mi) && num(hr) && rest3) return `At ${pad(hr)}:${pad(mi)}, every day`;
    if (num(mi) && num(hr) && num(dom) && star(mon) && star(dow))
      return `At ${pad(hr)}:${pad(mi)} on day ${dom} of every month`;
    if (num(mi) && num(hr) && star(dom) && star(mon) && dow === "1-5")
      return `At ${pad(hr)}:${pad(mi)}, Monday through Friday`;
    return `Runs at minute ${mi}, hour ${hr}, day ${dom}, month ${mon}, weekday ${dow}`;
  },

  "email-domain-to-dns-ascii": function solve(domain) {
    let d = domain.trim().toLowerCase();
    if (d.endsWith(".")) d = d.slice(0, -1);
    const labels = d
      .split(".")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the solver's non-ASCII test, kept as the blind solver wrote it (spec-check.mjs)
      .map((l) => (/[^\x00-\x7f]/.test(l) ? `xn--${punycodeEncode(l)}` : l));
    for (const l of labels) {
      if (l.length < 1 || l.length > 63) return null;
      if (!/^[a-z0-9-]+$/.test(l)) return null;
      if (l[0] === "-" || l[l.length - 1] === "-") return null;
    }
    if (!/[a-z]/.test(labels[labels.length - 1])) return null;
    const out = labels.join(".");
    if (out.length > 253) return null;
    return out;
  },

  "strict-hostname-email-check": function solve(s) {
    return /^[A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/.test(
      s,
    );
  },
};

export const S = solutions;
