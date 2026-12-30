// SPDX-License-Identifier: Apache-2.0
// Set 6's solutions written from each task's spec alone (harness/spec-check.mjs): by a subagent that read only
// the specs and their four examples, without the modules, the reference solutions, the cases or this harness.
// Reference solutions written from specs.md alone.

function parseIPv4(s) {
  const p = s.split(".");
  if (p.length !== 4) return null;
  const out = [];
  for (const x of p) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(x)) return null;
    const n = Number(x);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

function parseIPv6(s) {
  const first = s.indexOf("::");
  if (first !== -1 && s.indexOf("::", first + 1) !== -1) return null;
  const parseTokens = (str, allowV4Last) => {
    if (str === "") return [];
    const toks = str.split(":");
    const groups = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (allowV4Last && i === toks.length - 1 && t.includes(".")) {
        const v4 = parseIPv4(t);
        if (!v4) return null;
        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(t)) return null;
        groups.push(Number.parseInt(t, 16));
      }
    }
    return groups;
  };
  let groups;
  if (first === -1) {
    groups = parseTokens(s, true);
    if (!groups || groups.length !== 8 || s === "") return null;
  } else {
    const left = s.slice(0, first);
    const right = s.slice(first + 2);
    const L = parseTokens(left, false);
    const R = parseTokens(right, true);
    if (!L || !R) return null;
    const n = L.length + R.length;
    if (n > 7) return null; // :: must stand for at least one group
    groups = [...L, ...new Array(8 - n).fill(0), ...R];
  }
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    out[2 * i] = g >> 8;
    out[2 * i + 1] = g & 255;
  });
  return out;
}

function semverParts(v) {
  const i = v.indexOf("-");
  if (i === -1) return v.split(".");
  return [...v.slice(0, i).split("."), ...v.slice(i + 1).split(".")];
}
function semverPrefix(v) {
  return v[0] === "^" || v[0] === "~" ? v[0] : "";
}
function semverChange(from, to) {
  const pf = semverParts(from);
  const pt = semverParts(to);
  if (from === to) return { change: null, diff: [pf, []] };
  const a = semverPrefix(from);
  const b = semverPrefix(to);
  if (a !== b) {
    const inner = semverChange(from.slice(a.length), to.slice(b.length));
    return { change: inner.change, diff: [[], pt] };
  }
  const len = Math.max(pf.length, pt.length);
  const unstable = pf[0] === "0" || pt[0] === "0" || pf.length > 3 || pt.length > 3;
  for (let i = 0; i < len; i++) {
    if (pf[i] !== pt[i]) {
      let change;
      if (unstable) change = "unknown";
      else change = i === 0 ? "breaking" : i === 1 ? "feature" : i === 2 ? "fix" : "unknown";
      return { change, diff: [pf.slice(0, i), pt.slice(i)] };
    }
  }
  return { change: "unknown", diff: [pf, []] };
}

function span(b, e) {
  return e > b ? [b, e] : null;
}

function urlPatternSplit(source) {
  const res = { protocol: null, hostname: null, port: null, pathname: null, search: null };
  let end = source.length;
  const q = source.indexOf("?");
  if (q !== -1) {
    res.search = span(q + 1, source.length);
    end = q;
  }
  const rest = source.slice(0, end);
  const sep = rest.indexOf("://");
  const slash = rest.indexOf("/");
  if (sep === -1 || (slash !== -1 && slash < sep)) {
    const b = rest.startsWith("/") ? 1 : 0;
    res.pathname = span(b, end);
    return res;
  }
  res.protocol = span(0, sep);
  const hb = sep + 3;
  let he = rest.indexOf("/", hb);
  if (he === -1) he = end;
  else res.pathname = span(he + 1, end);
  const host = rest.slice(hb, he);
  const c = host.lastIndexOf(":");
  if (c !== -1 && /^[0-9]+$/.test(host.slice(c + 1))) {
    res.port = span(hb + c + 1, he);
    res.hostname = span(hb, hb + c);
  } else {
    res.hostname = span(hb, he);
  }
  return res;
}

function reverseOne(p) {
  const swapAB = (n) => {
    if (!p.isGit || typeof n !== "string") return n;
    if (n.startsWith("a/")) return `b/${n.slice(2)}`;
    if (n.startsWith("b/")) return `a/${n.slice(2)}`;
    return n;
  };
  const flip = (l) =>
    l.startsWith("-") ? `+${l.slice(1)}` : l.startsWith("+") ? `-${l.slice(1)}` : l;
  const r = {
    ...p,
    oldFileName: swapAB(p.newFileName),
    newFileName: swapAB(p.oldFileName),
    oldHeader: p.newHeader,
    newHeader: p.oldHeader,
    oldMode: p.newMode,
    newMode: p.oldMode,
    isCreate: p.isDelete,
    isDelete: p.isCreate,
    hunks: p.hunks.map((h) => ({
      oldLines: h.newLines,
      oldStart: h.newStart,
      newLines: h.oldLines,
      newStart: h.oldStart,
      lines: h.lines.map(flip),
    })),
  };
  if (p.isCopy === true) {
    r.newFileName = "/dev/null";
    r.newHeader = undefined;
    r.isDelete = true;
    r.hunks = [];
    // biome-ignore lint/performance/noDelete: the spec removes the key, which differs from an undefined value
    delete r.isCreate;
    // biome-ignore lint/performance/noDelete: the spec removes the key, which differs from an undefined value
    delete r.isCopy;
    // biome-ignore lint/performance/noDelete: the spec removes the key, which differs from an undefined value
    delete r.isRename;
  }
  return r;
}

export const S = {
  "ip-address-bytes": (input, mapIPv4ToIPv6) => {
    let s = input;
    const z = s.indexOf("%");
    if (z !== -1) s = s.slice(0, z);
    if (s.length > 45) return undefined;
    const v4 = parseIPv4(s);
    if (v4) {
      if (mapIPv4ToIPv6 === true) {
        const out = new Uint8Array(16);
        out[10] = 0xff;
        out[11] = 0xff;
        out.set(v4, 12);
        return out;
      }
      return Uint8Array.from(v4);
    }
    const v6 = parseIPv6(s);
    return v6 ?? undefined;
  },

  "semver-change": (from, to) => semverChange(from, to),

  "url-pattern-split": (source) => urlPatternSplit(source),

  "patch-reverse": (patch) =>
    Array.isArray(patch) ? patch.map(reverseOne).reverse() : reverseOne(patch),

  "csv-formula-guard": (value) =>
    value.length > 0 && "=+-@\t\r\uFF1D\uFF0B\uFF0D\uFF20".includes(value[0]) ? `'${value}` : value,

  "regexp-literal-parse": (text) => {
    if (!text.startsWith("/")) return null;
    for (let i = text.length - 1; i >= 2; i--) {
      if (text[i] === "/" && /^[guimysd]*$/.test(text.slice(i + 1))) {
        return { source: text.slice(1, i), flagString: text.slice(i + 1) };
      }
    }
    return null;
  },

  "xml-change-markup": (changes) =>
    changes
      .map((c) => {
        const v = c.value
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
        if (c.added === true) return `<ins>${v}</ins>`;
        if (c.removed === true) return `<del>${v}</del>`;
        return v;
      })
      .join(""),

  "json-pointer-escape": (token) => token.replace(/~/g, "~0").replace(/\//g, "~1"),

  "ini-strip-comment": (value) => {
    const m = value.search(/[#;]/);
    if (m === -1) return value;
    return value.slice(0, m).trimEnd();
  },

  "ini-unquote": (value) => {
    if (
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('"') && value.endsWith('"'))
    )
      return value.slice(1, -1);
    return value;
  },

  "ini-number": (value) => {
    if (value !== "" && /^[+\-.0-9]/.test(value) && !Number.isNaN(Number(value)))
      return Number(value);
    return value;
  },

  "email-strip-comment": (text) => {
    let t = text.replace(/^\([^)]*\)/, "");
    t = t.replace(/\([^)]*\)$/, "");
    return t;
  },

  "si-byte-size": (text) => {
    const m = /^([0-9]+(?:\.[0-9]+)?)(?: ?(b|kb|mb|gb|tb))?$/i.exec(text);
    if (!m) return null;
    const mult = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12 }[(m[2] || "b").toLowerCase()];
    return Math.floor(Number(m[1]) * mult);
  },

  "semver-change-zero": (from, to) => {
    if (from === to) return null;
    const parse = (v) => {
      const i = v.indexOf("-");
      const core = i === -1 ? v : v.slice(0, i);
      const pre = i === -1 ? null : v.slice(i + 1);
      const [ma, mi, pa] = core.split(".");
      return { ma, mi, pa, pre };
    };
    const a = parse(from);
    const b = parse(to);
    if (a.ma !== b.ma) return "breaking";
    if (a.mi !== b.mi) return "feature";
    if (a.pa !== b.pa) return "fix";
    return "prerelease";
  },

  "url-host-userinfo": (url) => {
    const nz = (s) => (s === "" || s == null ? null : s);
    const sep = url.indexOf("://");
    if (sep === -1)
      return { protocol: null, userinfo: null, hostname: null, port: null, path: url, query: null };
    const protocol = url.slice(0, sep);
    const ab = sep + 3;
    let ae = url.length;
    for (let i = ab; i < url.length; i++)
      if (url[i] === "/" || url[i] === "?") {
        ae = i;
        break;
      }
    let auth = url.slice(ab, ae);
    let userinfo = null;
    const at = auth.lastIndexOf("@");
    if (at !== -1) {
      userinfo = auth.slice(0, at);
      auth = auth.slice(at + 1);
    }
    let port = null;
    let hostname = auth;
    const c = auth.lastIndexOf(":");
    if (c !== -1 && /^[0-9]+$/.test(auth.slice(c + 1))) {
      port = auth.slice(c + 1);
      hostname = auth.slice(0, c);
    }
    const after = url.slice(ae);
    const q = after.indexOf("?");
    const path = q === -1 ? after : after.slice(0, q);
    const query = q === -1 ? null : after.slice(q + 1);
    return {
      protocol: nz(protocol),
      userinfo: nz(userinfo),
      hostname: nz(hostname),
      port: nz(port),
      path,
      query: nz(query),
    };
  },

  "csv-formula-guard-ws": (value) => {
    if (value.startsWith("\t") || value.startsWith("\r")) return `'${value}`;
    const m = /[^ \t\r\n]/.exec(value);
    if (m && "=+-@".includes(m[0])) return `'${value}`;
    return value;
  },

  "email-comments-anywhere": (address) => address.replace(/\([^()]*\)/g, ""),

  "isbn10-valid": (isbn) => {
    const s = isbn.replace(/-/g, "");
    if (!/^[0-9]{9}[0-9Xx]$/.test(s)) return false;
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      const v = s[i] === "X" || s[i] === "x" ? 10 : Number(s[i]);
      sum += v * (10 - i);
    }
    return sum % 11 === 0;
  },
};
