// SPDX-License-Identifier: Apache-2.0
// Set 8's solutions written from each task's spec alone (harness/spec-check.mjs): by a fresh subagent that read
// only the 16 specs and their four examples (one file), without the packages, the reference solutions, the
// cases or this harness. Kept as it wrote them.
// helpers
function groupThrees(str, sep) {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    if (i > 0 && (str.length - i) % 3 === 0) out += sep;
    out += str[i];
  }
  return out;
}
function mod97(numStr) {
  let r = 0;
  for (let i = 0; i < numStr.length; i++) r = (r * 10 + (numStr.charCodeAt(i) - 48)) % 97;
  return r;
}
function ibanMod97Ok(s) {
  const rearr = s.slice(4) + s.slice(0, 4);
  let digits = "";
  for (const ch of rearr) {
    if (ch >= "A" && ch <= "Z") digits += String(ch.charCodeAt(0) - 55);
    else digits += ch;
  }
  return mod97(digits) === 1;
}
function matchBlocks(rest, blocks) {
  // blocks: [count, kind] kind: 'n' digits, 'a' letters, 'c' alnum
  const total = blocks.reduce((a, b) => a + b[0], 0);
  if (rest.length !== total) return null;
  const res = [];
  let pos = 0;
  for (const [n, k] of blocks) {
    const part = rest.slice(pos, pos + n);
    const re = k === "n" ? /^[0-9]+$/ : k === "a" ? /^[A-Z]+$/ : /^[0-9A-Z]+$/;
    if (!re.test(part)) return null;
    res.push(part);
    pos += n;
  }
  return res;
}
const IBAN_LAYOUTS = {
  DE: [[8, "n"], [10, "n"]],
  GB: [[4, "a"], [6, "n"], [8, "n"]],
  BE: [[3, "n"], [7, "n"], [2, "n"]],
  FR: [[5, "n"], [5, "n"], [11, "c"], [2, "n"]],
  NL: [[4, "a"], [10, "n"]],
  ES: [[4, "n"], [4, "n"], [1, "n"], [1, "n"], [10, "n"]],
  IT: [[1, "a"], [5, "n"], [5, "n"], [12, "c"]],
};
function belgianCheck10(d) {
  return 97 - (Number(d.slice(0, 8)) % 97) === Number(d.slice(8));
}
function groupPhone(d) {
  let sizes;
  if (d.startsWith("444") && d.length <= 7) sizes = [3, 2, 2];
  else { d = d.slice(0, 10); sizes = [3, 3, 2, 2]; }
  const parts = [];
  let pos = 0;
  for (const s of sizes) {
    if (pos >= d.length) break;
    parts.push(d.slice(pos, pos + s));
    pos += s;
  }
  return parts.join(" ");
}
const MOBILE = [
  { iso2: "GB", iso3: "GBR", code: "44", lens: [10], starts: ["7"] },
  { iso2: "HK", iso3: "HKG", code: "852", lens: [8], starts: ["4", "5", "6", "70", "71", "72", "73", "81", "82", "83", "84", "85", "86", "87", "88", "89", "9"] },
  { iso2: "IN", iso3: "IND", code: "91", lens: [10], starts: ["6", "7", "8", "9"] },
  { iso2: "AU", iso3: "AUS", code: "61", lens: [9], starts: ["4"] },
  { iso2: "DE", iso3: "DEU", code: "49", lens: [10, 11], starts: ["15", "16", "17"] },
  { iso2: "FR", iso3: "FRA", code: "33", lens: [9], starts: ["6", "7"] },
  { iso2: "SG", iso3: "SGP", code: "65", lens: [8], starts: ["8", "9"] },
  { iso2: "JP", iso3: "JPN", code: "81", lens: [10], starts: ["70", "80", "90"] },
];
function nationalOk(c, nat) {
  return c.lens.includes(nat.length) && c.starts.some((s) => nat.startsWith(s));
}
function mobileResult(c, nat) {
  return { isValid: true, phoneNumber: "+" + c.code + nat, countryIso2: c.iso2, countryIso3: c.iso3, countryCode: "+" + c.code };
}
const MOBILE_INVALID = () => ({ isValid: false, phoneNumber: null, countryIso2: null, countryIso3: null, countryCode: null });
function nanpOk(d10) {
  const npa = d10.slice(0, 3), nxx = d10.slice(3, 6), st = d10.slice(6);
  if (npa[0] < "2" || nxx[0] < "2") return false;
  if (npa.endsWith("11")) return false;
  if (npa.endsWith("00") && npa !== "800") return false;
  const tollFree = ["800", "888", "877", "866", "855", "844", "833"];
  if (nxx.endsWith("11") && !tollFree.includes(npa)) return false;
  if (nxx === "555" && st !== "1212" && st !== "4334") return false;
  return true;
}
function nanpDigits(digits) {
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits[0] === "1") return digits.slice(1);
  return null;
}

const COUNTRIES_VAT = {
  BE: { name: "Belgium", isoCode: { short: "BE", long: "BEL", numeric: "056" } },
  AT: { name: "Austria", isoCode: { short: "AT", long: "AUT", numeric: "040" } },
  DE: { name: "Germany", isoCode: { short: "DE", long: "DEU", numeric: "276" } },
};

const solutions = {
  "split-iban-into-national-account-blocks": function solve(iban, separator) {
    if (typeof iban !== "string") throw new TypeError("iban must be a string");
    const sep = separator === undefined ? " " : separator;
    const s = iban.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    const cc = s.slice(0, 2);
    const layout = Object.prototype.hasOwnProperty.call(IBAN_LAYOUTS, cc) ? IBAN_LAYOUTS[cc] : null;
    if (!layout) throw new Error("Unknown IBAN country: " + cc);
    if (s.length < 4) return undefined;
    const blocks = matchBlocks(s.slice(4), layout);
    return blocks ? blocks.join(sep) : undefined;
  },

  "eu-vat-number-check": function solve(vat) {
    const cleaned = String(vat).toUpperCase().replace(/[\s\-./]/g, "");
    if (cleaned === "") return { value: undefined, isValid: false, isValidFormat: false, isSupportedCountry: false, country: undefined };
    const prefix = cleaned.slice(0, 2);
    const country = Object.prototype.hasOwnProperty.call(COUNTRIES_VAT, prefix) ? COUNTRIES_VAT[prefix] : undefined;
    if (!country) return { value: cleaned, isValid: false, isValidFormat: false, isSupportedCountry: false, country: undefined };
    let value = cleaned, isValid = false, isValidFormat = false;
    if (prefix === "BE") {
      const d = cleaned.slice(2);
      if (/^[01]\d{9}$/.test(d)) { isValidFormat = true; isValid = belgianCheck10(d); }
      else if (/^\d{9}$/.test(d)) {
        isValidFormat = true;
        for (const p of ["0", "1"]) {
          if (belgianCheck10(p + d)) { isValid = true; value = "BE" + p + d; break; }
        }
      }
    } else if (prefix === "AT") {
      if (/^ATU\d{8}$/.test(cleaned)) {
        isValidFormat = true;
        const d = cleaned.slice(3).split("").map(Number);
        const w = [1, 2, 1, 2, 1, 2, 1];
        let S = 0;
        for (let i = 0; i < 7; i++) { let p = d[i] * w[i]; if (p > 9) p = Math.floor(p / 10) + (p % 10); S += p; }
        let c = 10 - ((S + 4) % 10); if (c === 10) c = 0;
        isValid = c === d[7];
      }
    } else if (prefix === "DE") {
      if (/^DE[1-9]\d{8}$/.test(cleaned)) {
        isValidFormat = true;
        const d = cleaned.slice(2).split("").map(Number);
        let p = 10;
        for (let i = 0; i < 8; i++) { let s = (d[i] + p) % 10; if (s === 0) s = 10; p = (2 * s) % 11; }
        let c = 11 - p; if (c === 10) c = 0;
        isValid = c === d[8];
      }
    }
    return { value, isValid, isValidFormat, isSupportedCountry: true, country };
  },

  "format-money-turkish-notation": function solve(minor, options) {
    const o = options || {};
    const currency = o.currency === undefined ? "TRY" : o.currency;
    const fraction = o.fraction === undefined ? true : o.fraction;
    const sign = o.sign === undefined ? "negative" : o.sign;
    const symbols = { TRY: "₺", USD: "$", EUR: "€", GBP: "£" };
    if (!Object.prototype.hasOwnProperty.call(symbols, currency)) throw new RangeError("bad currency");
    if (fraction !== true && fraction !== false && fraction !== "auto") throw new RangeError("bad fraction");
    if (sign !== "negative" && sign !== "always") throw new RangeError("bad sign");
    let v;
    if (typeof minor === "bigint") v = minor;
    else if (typeof minor === "number" && Number.isSafeInteger(minor)) v = BigInt(minor);
    else throw new RangeError("minor must be a safe integer or bigint");
    const neg = v < 0n;
    const abs = neg ? -v : v;
    const showFrac = fraction === true || (fraction === "auto" && abs % 100n !== 0n);
    let body, isZero;
    if (showFrac) {
      const whole = abs / 100n, frac = abs % 100n;
      body = groupThrees(whole.toString(), ".") + "," + frac.toString().padStart(2, "0");
      isZero = abs === 0n;
    } else {
      const whole = (abs + 50n) / 100n;
      body = groupThrees(whole.toString(), ".");
      isZero = whole === 0n;
    }
    let sg = "";
    if (!isZero) { if (neg) sg = "\u2212"; else if (sign === "always") sg = "+"; }
    return sg + (o.symbol === false ? "" : symbols[currency]) + body;
  },

  "mask-turkish-phone-while-typing": function solve(value) {
    if (typeof value !== "string") return "";
    const t = value.replace(/^\s+/, "");
    if (t.startsWith("+")) {
      const digits = t.replace(/\D/g, "");
      if (digits.startsWith("90")) {
        const nat = groupPhone(digits.slice(2));
        return nat ? "+90 " + nat : "+90";
      }
      return "+" + t.slice(1).replace(/[^\d\s]/g, "").replace(/\s+/g, " ");
    }
    const d = t.replace(/\D/g, "");
    if (d === "") return "";
    if (d[0] === "0") return "0" + groupPhone(d.slice(1));
    if (d.startsWith("90") && d.length > 10) return "+90 " + groupPhone(d.slice(2));
    return groupPhone(d);
  },

  "normalize-mobile-number-e164": function solve(input, options) {
    const t = String(input).trim();
    const hasPlus = t.startsWith("+");
    let digits = t.replace(/\D/g, "");
    if (options && options.country !== undefined && options.country !== null) {
      const code = String(options.country).toUpperCase();
      const c = MOBILE.find((x) => x.iso2 === code || x.iso3 === code);
      if (!c) return MOBILE_INVALID();
      digits = digits.replace(/^0+/, "");
      if (!hasPlus && c.lens.includes(digits.length)) digits = c.code + digits;
      if (!digits.startsWith(c.code)) return MOBILE_INVALID();
      const nat = digits.slice(c.code.length);
      return nationalOk(c, nat) ? mobileResult(c, nat) : MOBILE_INVALID();
    }
    for (const c of MOBILE) {
      if (digits.startsWith(c.code)) {
        const nat = digits.slice(c.code.length);
        if (nationalOk(c, nat)) return mobileResult(c, nat);
      }
    }
    for (const c of MOBILE) {
      if (digits.startsWith(c.code)) {
        const nat = digits.slice(c.code.length + 1);
        if (nationalOk(c, nat)) return mobileResult(c, nat);
      }
    }
    return MOBILE_INVALID();
  },

  "nanp-phone-number-validity": function solve(phoneNumber) {
    const d = nanpDigits(String(phoneNumber).replace(/[^0-9]/g, ""));
    return d !== null && nanpOk(d);
  },

  "escape-text-for-html": function solve(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  },

  "utc-date-fields-to-epoch-ms": function solve(t) {
    const d = new Date(0);
    d.setUTCFullYear(t.year, t.month, t.day);
    d.setUTCHours(t.hour, t.minute, t.second, 0);
    return d.getTime();
  },

  "count-words-latin-and-cjk": function solve(text) {
    const s = String(text);
    const latin = s.match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g) || [];
    const cjk = s.match(/[\u4E00-\u9FFF]/g) || [];
    return latin.length + cjk.length;
  },

  "append-empty-ini-section": function solve(sections, name) {
    if (!Array.isArray(sections)) throw new TypeError("sections must be an array");
    sections.push({ section: name, blocks: [] });
    return { section: name, blocks: [] };
  },

  "verified-iban-to-national-account-blocks": function solve(iban) {
    const s = String(iban).replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    const layouts = { DE: IBAN_LAYOUTS.DE, GB: IBAN_LAYOUTS.GB, NL: IBAN_LAYOUTS.NL, BE: IBAN_LAYOUTS.BE };
    const cc = s.slice(0, 2);
    if (!Object.prototype.hasOwnProperty.call(layouts, cc)) return null;
    if (!/^\d\d$/.test(s.slice(2, 4))) return null;
    const blocks = matchBlocks(s.slice(4), layouts[cc]);
    if (!blocks) return null;
    if (!ibanMod97Ok(s)) return null;
    return blocks.join(" ");
  },

  "normalize-belgian-vat-number": function solve(input) {
    let s = String(input).replace(/[ .\-]/g, "").toUpperCase();
    if (s.startsWith("BE")) s = s.slice(2);
    if (/^\d{9}$/.test(s)) s = "0" + s;
    if (!/^[01]\d{9}$/.test(s)) return null;
    return belgianCheck10(s) ? "BE" + s : null;
  },

  "format-kurus-as-tl-suffix": function solve(kurus) {
    const neg = kurus < 0;
    const abs = Math.abs(kurus);
    const whole = Math.floor(abs / 100), frac = abs % 100;
    return (neg ? "-" : "") + groupThrees(String(whole), ".") + "," + String(frac).padStart(2, "0") + " TL";
  },

  "us-phone-e164-with-extension": function solve(input) {
    if (typeof input !== "string") return null;
    let s = input.trim();
    let ext = null;
    const m = s.match(/^(.*?) *(?:ext\.?|x) *(\d{1,6})$/i);
    if (m) { s = m[1]; ext = m[2]; }
    if (!/^\+?[0-9 .\-()]*$/.test(s)) return null;
    const digits = s.replace(/\D/g, "");
    let d10;
    if (s.startsWith("+")) {
      if (digits.length === 11 && digits[0] === "1") d10 = digits.slice(1); else return null;
    } else d10 = nanpDigits(digits);
    if (!d10) return null;
    if (d10[0] === "0" || d10[0] === "1") return null;
    return "+1" + d10 + (ext !== null ? ";ext=" + ext : "");
  },

  "strict-nanp-phone-field-check": function solve(s) {
    if (typeof s !== "string") return false;
    if (!/^\+?[0-9 .\-()]*$/.test(s)) return false;
    const d = nanpDigits(s.replace(/\D/g, ""));
    return d !== null && nanpOk(d);
  },

  "html-escape-keep-existing-entities": function solve(s) {
    return String(s)
      .replace(/&(?![A-Za-z][A-Za-z0-9]*;|#[0-9]+;|#[xX][0-9A-Fa-f]+;)/g, "&amp;")
      .replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  },
};

export const S = solutions;
