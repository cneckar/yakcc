// SPDX-License-Identifier: Apache-2.0
// Bindings for the native Node-library tests (#1331, #1361 P2): test stand-ins for those lane:c
// shaves from node/src (#1367) until they land. The runtime's own come from the runtime.
// A binding not shaved yet is its load-time surface, Node v22.23.5's on Linux: its constants as
// Node's, each function and class one that refuses when called (ERR_NOT_SUPPORTED, naming it), so
// a module reading the binding at load loads, and a run reaching a member says which it is.
const F = { refuse: "function" };
const C = (methods) => ({ refuse: "class", methods });
function surface(name, build) {
  const refuse = (what) => () => {
    const e = new Error(`${what}: this binding is not in the native runtime yet (#1367)`);
    e.code = "ERR_NOT_SUPPORTED";
    throw e;
  };
  const made = (v, path) => {
    if (v === F) return refuse(path);
    if (v !== null && typeof v === "object" && v.refuse === "class") {
      const k = class {
        constructor() {
          refuse(`new ${path}`)();
        }
      };
      Object.defineProperty(k, "name", { value: path.slice(path.lastIndexOf(".") + 1) });
      for (const m of v.methods) k.prototype[m] = refuse(`${path}.prototype.${m}`);
      return k;
    }
    if (v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
      const o = {};
      for (const k of Object.keys(v)) o[k] = made(v[k], `${path}.${k}`);
      return o;
    }
    return v;
  };
  return made(build({ F, C }), name);
}
// node_buffer.cc (simdutf, nbytes): Buffer's encoding, decoding, search and copy, over bytes.
const bufferBinding = (() => {
  // string_decoder's encodings, as numbered (node's enum encoding).
  const ENCODINGS = ["ascii", "utf8", "base64", "utf16le", "latin1", "hex", "buffer", "base64url"];
  const bytesOf = (v) =>
    v instanceof Uint8Array
      ? v
      : ArrayBuffer.isView(v)
        ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
        : new Uint8Array(v);
  const outOfRange = (name) => {
    const e = new RangeError(`The value of "${name}" is out of range.`);
    e.code = "ERR_OUT_OF_RANGE";
    return e;
  };
  const outOfBounds = (name) => {
    const e = new RangeError(`"${name}" is outside of buffer bounds`);
    e.code = "ERR_BUFFER_OUT_OF_BOUNDS";
    return e;
  };
  // A string from char codes, a chunk at a time (no argument list too long).
  const fromCodes = (codes, n) => {
    let s = "";
    for (let i = 0; i < n; i += 8192)
      s += String.fromCharCode.apply(null, codes.subarray(i, Math.min(n, i + 8192)));
    return s;
  };
  const utf8Length = (s) => {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) {
          n += 4;
          i++;
        } else n += 3;
      } else n += 3;
    }
    return n;
  };
  // UTF-8 written whole characters at a time, a lone surrogate as U+FFFD (V8's WriteUtf8 with
  // REPLACE_INVALID_UTF8), or with `wtf8` as itself (node's Utf8Value, a search's and a fill's).
  const utf8Write = (buf, s, offset, max, wtf8) => {
    let at = offset;
    const end = offset + max;
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdfff) {
        const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff) {
          if (at + 4 > end) break;
          const cp = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
          buf[at++] = 0xf0 | (cp >> 18);
          buf[at++] = 0x80 | ((cp >> 12) & 0x3f);
          buf[at++] = 0x80 | ((cp >> 6) & 0x3f);
          buf[at++] = 0x80 | (cp & 0x3f);
          i++;
          continue;
        }
        if (!wtf8) c = 0xfffd;
      }
      if (c < 0x80) {
        if (at + 1 > end) break;
        buf[at++] = c;
      } else if (c < 0x800) {
        if (at + 2 > end) break;
        buf[at++] = 0xc0 | (c >> 6);
        buf[at++] = 0x80 | (c & 0x3f);
      } else {
        if (at + 3 > end) break;
        buf[at++] = 0xe0 | (c >> 12);
        buf[at++] = 0x80 | ((c >> 6) & 0x3f);
        buf[at++] = 0x80 | (c & 0x3f);
      }
    }
    return at - offset;
  };
  // UTF-8 read as the WHATWG decoder reads it: each maximal ill-formed subpart one U+FFFD.
  const utf8Slice = (b, start, end) => {
    const out = new Uint16Array(end - start);
    let n = 0;
    let s = "";
    const flush = () => {
      s += fromCodes(out, n);
      n = 0;
    };
    for (let i = start; i < end; ) {
      if (n > out.length - 2) flush();
      const a = b[i];
      if (a < 0x80) {
        out[n++] = a;
        i++;
        continue;
      }
      let need = 0;
      let cp = 0;
      let lo = 0x80;
      let hi = 0xbf;
      if (a >= 0xc2 && a <= 0xdf) {
        need = 1;
        cp = a & 0x1f;
      } else if (a >= 0xe0 && a <= 0xef) {
        need = 2;
        cp = a & 0xf;
        if (a === 0xe0) lo = 0xa0;
        if (a === 0xed) hi = 0x9f;
      } else if (a >= 0xf0 && a <= 0xf4) {
        need = 3;
        cp = a & 0x7;
        if (a === 0xf0) lo = 0x90;
        if (a === 0xf4) hi = 0x8f;
      } else {
        out[n++] = 0xfffd;
        i++;
        continue;
      }
      let j = i + 1;
      let ok = true;
      for (let k = 0; k < need; k++, j++) {
        const c = j < end ? b[j] : -1;
        if (c < lo || c > hi) {
          ok = false;
          break;
        }
        lo = 0x80;
        hi = 0xbf;
        cp = (cp << 6) | (c & 0x3f);
      }
      if (!ok) {
        out[n++] = 0xfffd;
        i = j;
        continue;
      }
      if (cp >= 0x10000) {
        cp -= 0x10000;
        out[n++] = 0xd800 + (cp >> 10);
        out[n++] = 0xdc00 + (cp & 0x3ff);
      } else out[n++] = cp;
      i = j;
    }
    flush();
    return s;
  };
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  // nbytes' unbase64_table: either alphabet's character's value; -1 otherwise.
  const UNBASE64 = new Int8Array(256).fill(-1);
  for (let i = 0; i < 64; i++) {
    UNBASE64[B64.charCodeAt(i)] = i;
    UNBASE64[B64URL.charCodeAt(i)] = i;
  }
  const base64Slice = (b, start, end, alphabet, pad) => {
    let s = "";
    let i = start;
    for (; i + 2 < end; i += 3) {
      const v = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
      s +=
        alphabet[v >> 18] + alphabet[(v >> 12) & 63] + alphabet[(v >> 6) & 63] + alphabet[v & 63];
    }
    if (end - i === 1) {
      const v = b[i] << 16;
      s += alphabet[v >> 18] + alphabet[(v >> 12) & 63] + (pad ? "==" : "");
    } else if (end - i === 2) {
      const v = (b[i] << 16) | (b[i + 1] << 8);
      s +=
        alphabet[v >> 18] + alphabet[(v >> 12) & 63] + alphabet[(v >> 6) & 63] + (pad ? "=" : "");
    }
    return s;
  };
  // Base64 decoded as nbytes' Base64Decode (the decoder Node falls back to, and the forgiving
  // decoder's result where that one succeeds): both alphabets, groups of four at once, a group
  // with another character read one by one, skipping it, until '=' or the end; each character's
  // low byte read.
  const base64Write = (buf, s, offset, max) => {
    const srclen = s.length;
    let size = srclen;
    if (size >= 2 && s.charCodeAt(size - 1) === 61) {
      size--;
      if (s.charCodeAt(size - 1) === 61) size--;
    }
    const decoded =
      srclen < 2 ? 0 : size > 1 ? Math.floor(size / 4) * 3 + (((size % 4) + 1) >> 1) : 0;
    const available = Math.min(max, decoded);
    const maxK = available - (available % 3);
    let maxI = srclen - (srclen % 4);
    let i = 0;
    let k = 0;
    let lo = 0;
    const legal = () => {
      for (;;) {
        const c = s.charCodeAt(i) & 0xff;
        lo = UNBASE64[c] & 0xff;
        i++;
        if (lo < 64) return true;
        if (c === 61 || i >= srclen) return false;
      }
    };
    const slow = () => {
      if (!legal()) return false;
      if (i >= srclen || k >= max) return false;
      let hi = lo;
      if (!legal()) return false;
      buf[offset + k++] = ((hi & 0x3f) << 2) | ((lo & 0x30) >> 4);
      if (i >= srclen || k >= max) return false;
      hi = lo;
      if (!legal()) return false;
      buf[offset + k++] = ((hi & 0x0f) << 4) | ((lo & 0x3c) >> 2);
      if (i >= srclen || k >= max) return false;
      hi = lo;
      if (!legal()) return false;
      buf[offset + k++] = ((hi & 0x03) << 6) | (lo & 0x3f);
      return !(i >= srclen || k >= max);
    };
    while (i < maxI && k < maxK) {
      const a = UNBASE64[s.charCodeAt(i) & 0xff] & 0xff;
      const b = UNBASE64[s.charCodeAt(i + 1) & 0xff] & 0xff;
      const c = UNBASE64[s.charCodeAt(i + 2) & 0xff] & 0xff;
      const d = UNBASE64[s.charCodeAt(i + 3) & 0xff] & 0xff;
      if ((a | b | c | d) & 0x80) {
        if (!slow()) return k;
        maxI = i + (srclen - i) - ((srclen - i) % 4);
      } else {
        buf[offset + k] = (a << 2) | (b >> 4);
        buf[offset + k + 1] = ((b & 0x0f) << 4) | (c >> 2);
        buf[offset + k + 2] = ((c & 0x03) << 6) | d;
        i += 4;
        k += 3;
      }
    }
    if (i < srclen && k < max) slow();
    return k;
  };
  const HEX = "0123456789abcdef";
  const hexValue = (code) => {
    const c = code & 0xff;
    return c >= 48 && c <= 57
      ? c - 48
      : c >= 97 && c <= 102
        ? c - 87
        : c >= 65 && c <= 70
          ? c - 55
          : -1;
  };
  const sliceOf = (decode) =>
    function (start, end) {
      const b = bytesOf(this);
      const s = start === undefined ? 0 : start;
      let e = end === undefined ? b.length : end;
      if (e < s) e = s;
      if (s > b.length || e > b.length) throw new RangeError("Index out of range");
      return decode(b, s, e);
    };
  // A search's or a fill's string as bytes (node's Utf8Value, TwoByteValue, StringBytes::Write):
  // a lone surrogate as itself in a search, as U+FFFD in a fill.
  const encode = (s, encoding, wtf8 = true) => {
    const name = ENCODINGS[encoding];
    if (name === "utf8" || name === "buffer") {
      const b = new Uint8Array(utf8Length(s));
      utf8Write(b, s, 0, b.length, wtf8);
      return b;
    }
    if (name === "utf16le") {
      const b = new Uint8Array(s.length * 2);
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        b[2 * i] = c & 0xff;
        b[2 * i + 1] = c >> 8;
      }
      return b;
    }
    if (name === "hex") {
      const b = new Uint8Array(s.length >> 1);
      return b.subarray(0, hexWriteTo(b, s, 0, b.length));
    }
    if (name === "base64" || name === "base64url") {
      const b = new Uint8Array(Math.ceil((s.length * 3) / 4));
      return b.subarray(0, base64Write(b, s, 0, b.length));
    }
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
    return b;
  };
  const hexWriteTo = (buf, s, offset, max) => {
    let i = 0;
    for (; i < max && 2 * i + 1 < s.length; i++) {
      const h = hexValue(s.charCodeAt(2 * i));
      const l = hexValue(s.charCodeAt(2 * i + 1));
      if (h < 0 || l < 0) break;
      buf[offset + i] = (h << 4) | l;
    }
    return i;
  };
  // The written range's checks, as node_buffer.cc's StringWrite.
  const writeOf = (write) => (buf, s, offset, length) => {
    const b = bytesOf(buf);
    const o = offset === undefined ? 0 : offset;
    if (o > b.length) throw outOfBounds("offset");
    let max = length === undefined ? b.length - o : length;
    max = Math.min(b.length - o, max);
    if (max === 0) return 0;
    return write(b, String(s), o, max);
  };
  const latin1Write = (b, s, o, max) => {
    const n = Math.min(max, s.length);
    for (let i = 0; i < n; i++) b[o + i] = s.charCodeAt(i) & 0xff;
    return n;
  };
  const ucs2Write = (b, s, o, max) => {
    const n = Math.min(max >> 1, s.length);
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i);
      b[o + 2 * i] = c & 0xff;
      b[o + 2 * i + 1] = c >> 8;
    }
    return 2 * n;
  };
  // node's ParseEncoding: a name's encoding, UTF-8 when it names none.
  const encodingOf = (e) => {
    const n = typeof e === "string" ? e.toLowerCase() : "";
    if (n === "ucs2" || n === "ucs-2" || n === "utf16le" || n === "utf-16le") return "utf16le";
    if (n === "latin1" || n === "binary") return "latin1";
    if (n === "ascii" || n === "base64" || n === "base64url" || n === "hex" || n === "buffer")
      return n;
    return "utf8";
  };
  const WRITES = {
    ascii: latin1Write,
    latin1: latin1Write,
    buffer: latin1Write,
    hex: (b, s, o, max) => hexWriteTo(b, s, o, max),
    base64: (b, s, o, max) => base64Write(b, s, o, max),
    base64url: (b, s, o, max) => base64Write(b, s, o, max),
  };
  const method = (f) =>
    function (s, offset, length) {
      return f(this, s, offset, length);
    };
  // node_buffer.cc's IndexOfOffset: where a search starts, or -1.
  const indexOfOffset = (length, offset, needle, forward) => {
    if (offset < 0) {
      if (offset + length >= 0) return length + offset;
      if (forward || needle === 0) return 0;
      return -1;
    }
    if (offset + needle <= length) return offset;
    if (needle === 0) return length;
    if (forward) return -1;
    return length - 1;
  };
  const search = (hay, needle, offset, forward, step) => {
    const n = needle.length;
    const last = hay.length - n;
    const matches = (i) => {
      for (let k = 0; k < n; k++) if (hay[i + k] !== needle[k]) return false;
      return true;
    };
    if (forward) {
      for (let i = offset; i <= last; i += step) if (matches(i)) return i;
    } else {
      for (let i = Math.min(offset, last); i >= 0; i -= step) if (matches(i)) return i;
    }
    return -1;
  };
  const indexOfBytes = (buf, needle, byteOffset, encoding, forward) => {
    const hay = bytesOf(buf);
    const offset = indexOfOffset(hay.length, Math.trunc(byteOffset), needle.length, forward);
    if (needle.length === 0) return offset;
    if (hay.length === 0 || offset <= -1) return -1;
    if ((forward && needle.length + offset > hay.length) || needle.length > hay.length) return -1;
    if (ENCODINGS[encoding] === "utf16le") {
      if (hay.length < 2 || needle.length < 2) return -1;
      // In 16-bit units (node_buffer.cc's): not found is the units' end, which for an odd
      // haystack is its last even index.
      const units = hay.length >> 1;
      const r = search(
        hay.subarray(0, units * 2),
        needle.subarray(0, needle.length & ~1),
        offset - (offset & 1),
        forward,
        2,
      );
      const at = r < 0 ? units * 2 : r;
      return at === hay.length ? -1 : at;
    }
    return search(hay, needle, offset, forward, 1);
  };
  const compareBytes = (a, b) => {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
  };
  const swap = (size) => (buf) => {
    const b = bytesOf(buf);
    for (let i = 0; i + size <= b.length; i += size)
      for (let k = 0; k < size >> 1; k++) {
        const t = b[i + k];
        b[i + k] = b[i + size - 1 - k];
        b[i + size - 1 - k] = t;
      }
    return buf;
  };
  const isUtf8 = (b) => {
    for (let i = 0; i < b.length; ) {
      const a = b[i];
      if (a < 0x80) {
        i++;
        continue;
      }
      let need = 0;
      let lo = 0x80;
      let hi = 0xbf;
      if (a >= 0xc2 && a <= 0xdf) need = 1;
      else if (a >= 0xe0 && a <= 0xef) {
        need = 2;
        if (a === 0xe0) lo = 0xa0;
        if (a === 0xed) hi = 0x9f;
      } else if (a >= 0xf0 && a <= 0xf4) {
        need = 3;
        if (a === 0xf0) lo = 0x90;
        if (a === 0xf4) hi = 0x8f;
      } else return false;
      for (let k = 1; k <= need; k++) {
        const c = i + k < b.length ? b[i + k] : -1;
        if (c < lo || c > hi) return false;
        lo = 0x80;
        hi = 0xbf;
      }
      i += need + 1;
    }
    return true;
  };
  const isSpace = (c) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
  return {
    kMaxLength: 2 ** 53 - 1,
    kStringMaxLength: 2 ** 29 - 24,
    createUnsafeArrayBuffer: (size) => new ArrayBuffer(size),
    byteLengthUtf8: (s) => utf8Length(String(s)),
    asciiSlice: sliceOf((b, s, e) => {
      const c = new Uint8Array(e - s);
      for (let i = s; i < e; i++) c[i - s] = b[i] & 0x7f;
      return fromCodes(c, c.length);
    }),
    latin1Slice: sliceOf((b, s, e) => fromCodes(b.subarray(s, e), e - s)),
    utf8Slice: sliceOf(utf8Slice),
    ucs2Slice: sliceOf((b, s, e) => {
      const n = (e - s) >> 1;
      const c = new Uint16Array(n);
      for (let i = 0; i < n; i++) c[i] = b[s + 2 * i] | (b[s + 2 * i + 1] << 8);
      return fromCodes(c, n);
    }),
    hexSlice: sliceOf((b, s, e) => {
      let r = "";
      for (let i = s; i < e; i++) r += HEX[b[i] >> 4] + HEX[b[i] & 15];
      return r;
    }),
    base64Slice: sliceOf((b, s, e) => base64Slice(b, s, e, B64, true)),
    base64urlSlice: sliceOf((b, s, e) => base64Slice(b, s, e, B64URL, false)),
    asciiWriteStatic: writeOf(latin1Write),
    latin1WriteStatic: writeOf(latin1Write),
    utf8WriteStatic: writeOf((b, s, o, max) => utf8Write(b, s, o, max, false)),
    base64Write: method(writeOf(base64Write)),
    base64urlWrite: method(writeOf(base64Write)),
    hexWrite: method(writeOf(hexWriteTo)),
    ucs2Write: method(writeOf(ucs2Write)),
    copy: (source, target, targetStart, sourceStart, nb) => {
      const s = bytesOf(source);
      bytesOf(target).set(s.subarray(sourceStart, sourceStart + nb), targetStart);
      return nb;
    },
    copyArrayBuffer: (destination, destinationOffset, source, sourceOffset, bytes) => {
      new Uint8Array(destination, destinationOffset, bytes).set(
        new Uint8Array(source, sourceOffset, bytes),
      );
    },
    compare: (a, b) => compareBytes(bytesOf(a), bytesOf(b)),
    compareOffset: (source, target, targetStart, sourceStart, targetEnd, sourceEnd) => {
      const s = bytesOf(source);
      const t = bytesOf(target);
      if (sourceStart > s.length) throw outOfRange("sourceStart");
      if (targetStart > t.length) throw outOfRange("targetStart");
      // Compared up to the source's end; the lengths compared as given (node_buffer.cc's).
      const n = Math.min(sourceEnd - sourceStart, targetEnd - targetStart, s.length - sourceStart);
      for (let i = 0; i < n; i++) {
        const a = s[sourceStart + i];
        const b = t[targetStart + i];
        if (a !== b) return a < b ? -1 : 1;
      }
      const la = sourceEnd - sourceStart;
      const lb = targetEnd - targetStart;
      return la > lb ? 1 : la < lb ? -1 : 0;
    },
    // node_buffer.cc's Fill: the value's bytes written at the start (a string's in its encoding,
    // up to the range), then repeated to the end; -1 when there are none, -2 out of range.
    fill: (buf, value, offset, end, encoding) => {
      const b = bytesOf(buf);
      const start = offset === undefined ? 0 : offset;
      const last = end === undefined ? 0 : end;
      if (start > last || last > b.length) return -2;
      const length = last - start;
      let n;
      if (ArrayBuffer.isView(value)) {
        const v = bytesOf(value);
        n = v.length;
        b.set(v.subarray(0, Math.min(n, length)), start);
      } else if (typeof value !== "string") {
        b.fill((value >>> 0) & 255, start, last);
        return undefined;
      } else {
        const name = encodingOf(encoding);
        if (name === "utf8" || name === "utf16le") {
          const v = encode(value, ENCODINGS.indexOf(name), false);
          n = v.length;
          b.set(v.subarray(0, Math.min(n, length)), start);
        } else n = length === 0 ? 0 : (WRITES[name] ?? latin1Write)(b, value, start, length);
      }
      if (n >= length) return undefined;
      if (n === 0) return -1;
      for (let i = start + n; i < last; i++) b[i] = b[start + ((i - start) % n)];
      return undefined;
    },
    indexOfString: (buf, s, byteOffset, encoding, forward) =>
      indexOfBytes(buf, encode(s, encoding), byteOffset, encoding, forward),
    indexOfBuffer: (buf, val, byteOffset, encoding, forward) =>
      indexOfBytes(buf, bytesOf(val), byteOffset, encoding, forward),
    indexOfNumber: (buf, num, byteOffset, forward) => {
      const b = bytesOf(buf);
      const offset = indexOfOffset(b.length, Math.trunc(byteOffset), 1, forward);
      if (offset <= -1 || b.length === 0) return -1;
      const v = num & 255;
      if (forward) return b.indexOf(v, offset);
      return b.lastIndexOf(v, offset);
    },
    swap16: swap(2),
    swap32: swap(4),
    swap64: swap(8),
    isUtf8: (v) => isUtf8(bytesOf(v)),
    isAscii: (v) => bytesOf(v).every((c) => c < 0x80),
    btoa: (s) => {
      const b = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c > 0xff) return -1;
        b[i] = c;
      }
      return base64Slice(b, 0, b.length, B64, true);
    },
    atob: (s) => {
      // The forgiving-base64 decode: ASCII whitespace removed, at most two '=' ending a length
      // that is a multiple of four.
      let t = "";
      for (let i = 0; i < s.length; i++) if (!isSpace(s.charCodeAt(i))) t += s[i];
      if (t.length % 4 === 0) {
        if (t.endsWith("==")) t = t.slice(0, -2);
        else if (t.endsWith("=")) t = t.slice(0, -1);
      }
      for (let i = 0; i < t.length; i++) if (B64.indexOf(t[i]) < 0) return -2;
      if (t.length % 4 === 1) return -1;
      const b = new Uint8Array(Math.floor((t.length * 3) / 4));
      const n = base64Write(b, t, 0, b.length);
      return fromCodes(b, n);
    },
  };
})();
// The operating system through the system-call leaf (#1365, layer 0), as libuv calls it on Linux:
// x86-64's numbers (the leaf's), a call's result negative errno on failure.
const SYS = {
  read: 0,
  write: 1,
  close: 3,
  pread64: 17,
  pwrite64: 18,
  uname: 63,
  getcwd: 79,
  sysinfo: 99,
  getuid: 102,
  getgid: 104,
  geteuid: 107,
  getegid: 108,
  getdents64: 217,
  openat: 257,
  mkdirat: 258,
  readlinkat: 267,
  faccessat: 269,
  getrandom: 318,
  statx: 332,
  clock_gettime: 228,
  chdir: 80,
  umask: 95,
};
const syscall = (nr, a = 0, b = 0, c = 0, d = 0, e = 0) =>
  Number(__yk_syscall(BigInt(nr), BigInt(a), BigInt(b), BigInt(c), BigInt(d), BigInt(e), 0n));
const cString = (s) => {
  const bytes = new Uint8Array(bufferBinding.byteLengthUtf8(s));
  bufferBinding.utf8WriteStatic(bytes, s, 0, bytes.length);
  const p = __ykAlloc(bytes.length + 1, 1);
  for (let i = 0; i < bytes.length; i++) __ykStore8(p + i, bytes[i]);
  return p;
};
const bytesAt = (p, n) => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = __ykLoad8(p + i);
  return b;
};
const stringAt = (p, max) => {
  let n = 0;
  while (n < max && __ykLoad8(p + n) !== 0) n++;
  return bufferBinding.utf8Slice.call(bytesAt(p, n), 0, n);
};
/** A file's text (a /proc file's, read to its end), or undefined when it cannot be opened. */
const readText = (path) => {
  const name = cString(path);
  const fd = syscall(SYS.openat, -100, name, 0x80000 /* O_RDONLY | O_CLOEXEC */);
  __ykFree(name);
  if (fd < 0) return undefined;
  const size = 65536;
  const chunk = __ykAlloc(size, 1);
  const parts = [];
  for (;;) {
    const n = syscall(SYS.read, fd, chunk, size);
    if (n <= 0) break;
    parts.push(bytesAt(chunk, n));
  }
  __ykFree(chunk);
  syscall(SYS.close, fd);
  let length = 0;
  for (const p of parts) length += p.length;
  const all = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return bufferBinding.utf8Slice.call(all, 0, length);
};
/** The bytes filled from getrandom(2); an error when the kernel gives none. */
const randomFill = (bytes) => {
  const size = Math.min(bytes.length, 65536);
  const p = __ykAlloc(Math.max(size, 1), 8);
  try {
    for (let at = 0; at < bytes.length; ) {
      const n = syscall(SYS.getrandom, p, Math.min(size, bytes.length - at), 0);
      if (n === -4) continue; // EINTR
      if (n <= 0) return new Error(`getrandom failed (${n})`);
      bytes.set(bytesAt(p, n), at);
      at += n;
    }
    return undefined;
  } finally {
    __ykFree(p);
  }
};
/** uname(2)'s fields: sysname, nodename, release, version, machine (65 bytes each). */
const uname = () => {
  const p = __ykAlloc(65 * 6, 8);
  const r = syscall(SYS.uname, p);
  const fields = r < 0 ? undefined : [0, 1, 2, 3, 4].map((k) => stringAt(p + 65 * k, 65));
  __ykFree(p);
  return fields;
};
/** A failure as libuv's: the context Node's os functions throw from (ERR_SYSTEM_ERROR). */
const failed = (ctx, syscallName, errno) => {
  const codes = { 1: "EPERM", 2: "ENOENT", 12: "ENOMEM", 13: "EACCES", 38: "ENOSYS" };
  ctx.errno = -errno;
  ctx.code = codes[errno] ?? `E${errno}`;
  ctx.message = codes[errno] ?? "unknown error";
  ctx.syscall = syscallName;
  return undefined;
};
const meminfo = (key) => {
  const text = readText("/proc/meminfo") ?? "";
  const m = new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(text);
  return m === null ? 0 : Number(m[1]) * 1024;
};
/** uv_os_homedir: HOME when set, else the user's passwd entry's directory. */
const homeDirectory = () => {
  const home = process.env.HOME;
  if (home !== undefined && home !== "") return home;
  const uid = syscall(SYS.getuid);
  for (const line of (readText("/etc/passwd") ?? "").split("\n")) {
    const f = line.split(":");
    if (f.length >= 7 && Number(f[2]) === uid) return f[5];
  }
  return undefined;
};
/** uv_os_tmpdir: TMPDIR, TMP, TEMP or TEMPDIR, else /tmp; a trailing slash dropped. */
const tmpDirectory = () => {
  for (const name of ["TMPDIR", "TMP", "TEMP", "TEMPDIR"]) {
    const v = process.env[name];
    if (v !== undefined && v !== "") return v.length > 1 && v.endsWith("/") ? v.slice(0, -1) : v;
  }
  return "/tmp";
};
// node_file.cc over the system-call leaf, as libuv's synchronous calls make them (#1365).
const UV_ERRORS = [
  [-7, "E2BIG", "argument list too long"],
  [-13, "EACCES", "permission denied"],
  [-98, "EADDRINUSE", "address already in use"],
  [-99, "EADDRNOTAVAIL", "address not available"],
  [-97, "EAFNOSUPPORT", "address family not supported"],
  [-11, "EAGAIN", "resource temporarily unavailable"],
  [-3000, "EAI_ADDRFAMILY", "address family not supported"],
  [-3001, "EAI_AGAIN", "temporary failure"],
  [-3002, "EAI_BADFLAGS", "bad ai_flags value"],
  [-3013, "EAI_BADHINTS", "invalid value for hints"],
  [-3003, "EAI_CANCELED", "request canceled"],
  [-3004, "EAI_FAIL", "permanent failure"],
  [-3005, "EAI_FAMILY", "ai_family not supported"],
  [-3006, "EAI_MEMORY", "out of memory"],
  [-3007, "EAI_NODATA", "no address"],
  [-3008, "EAI_NONAME", "unknown node or service"],
  [-3009, "EAI_OVERFLOW", "argument buffer overflow"],
  [-3014, "EAI_PROTOCOL", "resolved protocol is unknown"],
  [-3010, "EAI_SERVICE", "service not available for socket type"],
  [-3011, "EAI_SOCKTYPE", "socket type not supported"],
  [-114, "EALREADY", "connection already in progress"],
  [-9, "EBADF", "bad file descriptor"],
  [-16, "EBUSY", "resource busy or locked"],
  [-125, "ECANCELED", "operation canceled"],
  [-4080, "ECHARSET", "invalid Unicode character"],
  [-103, "ECONNABORTED", "software caused connection abort"],
  [-111, "ECONNREFUSED", "connection refused"],
  [-104, "ECONNRESET", "connection reset by peer"],
  [-89, "EDESTADDRREQ", "destination address required"],
  [-17, "EEXIST", "file already exists"],
  [-14, "EFAULT", "bad address in system call argument"],
  [-27, "EFBIG", "file too large"],
  [-113, "EHOSTUNREACH", "host is unreachable"],
  [-4, "EINTR", "interrupted system call"],
  [-22, "EINVAL", "invalid argument"],
  [-5, "EIO", "i/o error"],
  [-106, "EISCONN", "socket is already connected"],
  [-21, "EISDIR", "illegal operation on a directory"],
  [-40, "ELOOP", "too many symbolic links encountered"],
  [-24, "EMFILE", "too many open files"],
  [-90, "EMSGSIZE", "message too long"],
  [-36, "ENAMETOOLONG", "name too long"],
  [-100, "ENETDOWN", "network is down"],
  [-101, "ENETUNREACH", "network is unreachable"],
  [-23, "ENFILE", "file table overflow"],
  [-105, "ENOBUFS", "no buffer space available"],
  [-19, "ENODEV", "no such device"],
  [-2, "ENOENT", "no such file or directory"],
  [-12, "ENOMEM", "not enough memory"],
  [-64, "ENONET", "machine is not on the network"],
  [-92, "ENOPROTOOPT", "protocol not available"],
  [-28, "ENOSPC", "no space left on device"],
  [-38, "ENOSYS", "function not implemented"],
  [-107, "ENOTCONN", "socket is not connected"],
  [-20, "ENOTDIR", "not a directory"],
  [-39, "ENOTEMPTY", "directory not empty"],
  [-88, "ENOTSOCK", "socket operation on non-socket"],
  [-95, "ENOTSUP", "operation not supported on socket"],
  [-75, "EOVERFLOW", "value too large for defined data type"],
  [-1, "EPERM", "operation not permitted"],
  [-32, "EPIPE", "broken pipe"],
  [-71, "EPROTO", "protocol error"],
  [-93, "EPROTONOSUPPORT", "protocol not supported"],
  [-91, "EPROTOTYPE", "protocol wrong type for socket"],
  [-34, "ERANGE", "result too large"],
  [-30, "EROFS", "read-only file system"],
  [-108, "ESHUTDOWN", "cannot send after transport endpoint shutdown"],
  [-29, "ESPIPE", "invalid seek"],
  [-3, "ESRCH", "no such process"],
  [-110, "ETIMEDOUT", "connection timed out"],
  [-26, "ETXTBSY", "text file is busy"],
  [-18, "EXDEV", "cross-device link not permitted"],
  [-4094, "UNKNOWN", "unknown error"],
  [-4095, "EOF", "end of file"],
  [-6, "ENXIO", "no such device or address"],
  [-31, "EMLINK", "too many links"],
  [-112, "EHOSTDOWN", "host is down"],
  [-121, "EREMOTEIO", "remote I/O error"],
  [-25, "ENOTTY", "inappropriate ioctl for device"],
  [-4028, "EFTYPE", "inappropriate file type or format"],
  [-84, "EILSEQ", "illegal byte sequence"],
  [-94, "ESOCKTNOSUPPORT", "socket type not supported"],
  [-61, "ENODATA", "no data available"],
  [-49, "EUNATCH", "protocol driver not attached"],
  [-8, "ENOEXEC", "exec format error"],
];
/** libuv's errors on Linux: errno (negative), name, message (uv_err_name, uv_strerror). */
const uvErrors = new Map(UV_ERRORS.map(([errno, name, message]) => [errno, [name, message]]));
/** A failed call as Node's UVException: `CODE: message, syscall 'path' -> 'dest'`. */
const uvException = (errno, syscallName, path, dest) => {
  const [code, message] = uvErrors.get(errno) ?? ["UNKNOWN", "unknown error"];
  let text = `${code}: ${message}, ${syscallName}`;
  if (path !== undefined) text += ` '${path}'`;
  if (dest !== undefined) text += ` -> '${dest}'`;
  const e = new Error(text);
  e.errno = errno;
  e.code = code;
  e.syscall = syscallName;
  if (path !== undefined) e.path = path;
  if (dest !== undefined) e.dest = dest;
  return e;
};
/** A path's bytes as a C string (a Buffer's own bytes, a string's UTF-8), freed after `f`. */
const withPath = (path, f) => {
  const p =
    typeof path === "string"
      ? cString(path)
      : (() => {
          const b = path instanceof Uint8Array ? path : new Uint8Array(path);
          const q = __ykAlloc(b.length + 1, 1);
          for (let i = 0; i < b.length; i++) __ykStore8(q + i, b[i]);
          return q;
        })();
  try {
    return f(p);
  } finally {
    __ykFree(p);
  }
};
const pathText = (path) =>
  typeof path === "string" ? path : bufferBinding.utf8Slice.call(path, 0, path.length);
const AT_FDCWD = -100;
const AT_SYMLINK_NOFOLLOW = 0x100;
const AT_EMPTY_PATH = 0x1000;
const STATX_BASIC_AND_BTIME = 0xfff;
// glibc's makedev: the major's and minor's bits interleaved (disjoint, so added).
const makedev = (major, minor) =>
  (major & 0xfffff000) * 2 ** 32 +
  (major & 0xfff) * 256 +
  (minor & 0xffffff00) * 4096 +
  (minor & 0xff);
/** statx(2) of a path (or a descriptor, with an empty path), into Node's 18 stat fields. */
const statx = (dirfd, path, flags) => {
  const buf = __ykAlloc(256, 8);
  try {
    const r = withPath(path, (p) =>
      syscall(SYS.statx, dirfd, p, flags, STATX_BASIC_AND_BTIME, buf),
    );
    if (r < 0) return r;
    const u32 = (o) => __ykLoad32(buf + o) >>> 0;
    const u64 = (o) => Number(__ykLoad64(buf + o));
    const time = (o) => [Number(__ykLoad64(buf + o)), u32(o + 8)];
    const [as, an] = time(64);
    const [bs, bn] = time(80);
    const [cs, cn] = time(96);
    const [ms, mn] = time(112);
    // node_file.h's FillStatsArray order: dev, mode, nlink, uid, gid, rdev, blksize, ino, size,
    // blocks, then atime, mtime, ctime and birthtime, each seconds and nanoseconds.
    return [
      makedev(u32(136), u32(140)),
      __ykLoad16(buf + 28) & 0xffff,
      u32(16),
      u32(20),
      u32(24),
      makedev(u32(128), u32(132)),
      u32(4),
      u64(32),
      u64(40),
      u64(48),
      as,
      an,
      ms,
      mn,
      cs,
      cn,
      bs,
      bn,
    ];
  } finally {
    __ykFree(buf);
  }
};
const kUsePromises = Symbol("fs_use_promises_symbol");
const fsBinding = { statValues: new Float64Array(36), bigintStatValues: new BigInt64Array(36) };
const statResult = (fields, useBigint) => {
  if (useBigint) {
    const out = fsBinding.bigintStatValues;
    for (let i = 0; i < 18; i++) out[i] = BigInt(fields[i]);
    return out;
  }
  const out = fsBinding.statValues;
  for (let i = 0; i < 18; i++) out[i] = fields[i];
  return out;
};
/** A path stat'ed (fs.stat, fs.lstat): undefined for a missing entry when `throwIfNoEntry` is false. */
const statPath = (name, flags) => (path, useBigint, _req, throwIfNoEntry) => {
  const r = statx(AT_FDCWD, path, flags);
  if (typeof r === "number") {
    if (throwIfNoEntry === false && (r === -2 || r === -20)) return undefined;
    throw uvException(r, name, pathText(path));
  }
  return statResult(r, useBigint);
};
const readlinkAt = (path) => {
  const size = 4096;
  const buf = __ykAlloc(size, 1);
  try {
    const n = withPath(path, (p) => syscall(SYS.readlinkat, AT_FDCWD, p, buf, size));
    return n < 0 ? n : bytesAt(buf, n);
  } finally {
    __ykFree(buf);
  }
};
const encoded = (bytes, encoding) =>
  encoding === "buffer" ? Buffer.from(bytes) : bufferBinding.utf8Slice.call(bytes, 0, bytes.length);
const openPath = (path, flags, mode) => {
  const fd = withPath(path, (p) => syscall(SYS.openat, AT_FDCWD, p, flags | 0x80000, mode));
  if (fd < 0) throw uvException(fd, "open", pathText(path));
  return fd;
};
const readAll = (fd) => {
  const size = 65536;
  const chunk = __ykAlloc(size, 1);
  const parts = [];
  let length = 0;
  try {
    for (;;) {
      const n = syscall(SYS.read, fd, chunk, size);
      if (n === -4) continue;
      if (n < 0) return n;
      if (n === 0) break;
      parts.push(bytesAt(chunk, n));
      length += n;
    }
  } finally {
    __ykFree(chunk);
  }
  const all = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
};
/** Bytes written from `bytes` at `position` (or the descriptor's offset when it is null or -1). */
const writeAll = (fd, bytes, position) => {
  const p = __ykAlloc(Math.max(bytes.length, 1), 1);
  try {
    for (let i = 0; i < bytes.length; i++) __ykStore8(p + i, bytes[i]);
    const at = typeof position === "number" && position >= 0 ? position : -1;
    return at < 0
      ? syscall(SYS.write, fd, p, bytes.length)
      : syscall(SYS.pwrite64, fd, p, bytes.length, at);
  } finally {
    __ykFree(p);
  }
};
/**
 * A call with a request (an FSReqCallback, or kUsePromises) done at once, its result delivered as
 * node_file.cc's request delivers it: the callback's oncomplete(err) or oncomplete(null, value) once
 * the caller's code has run, or a promise. (A stat's values copied: the shared array is the next
 * call's.)
 */
const withRequest =
  (f, at) =>
  (...args) => {
    const req = args[at];
    if (req === undefined) return f(...args);
    let value;
    let err;
    try {
      value = f(...args);
      if (value instanceof Float64Array || value instanceof BigInt64Array)
        value = value.slice(0, 18);
    } catch (e) {
      err = e;
    }
    if (req === kUsePromises)
      return err !== undefined ? Promise.reject(err) : Promise.resolve(value);
    queueMicrotask(() =>
      err !== undefined
        ? req.oncomplete(err)
        : value === undefined
          ? req.oncomplete(null)
          : req.oncomplete(null, value),
    );
    return undefined;
  };
const DIRENT_TYPES = { 1: 4, 2: 6, 4: 2, 6: 7, 8: 1, 10: 3, 12: 5 };
Object.assign(fsBinding, {
  stat: statPath("stat", 0),
  lstat: statPath("lstat", AT_SYMLINK_NOFOLLOW),
  fstat: (fd, useBigint, _req, shouldNotThrow) => {
    const r = statx(fd, "", AT_EMPTY_PATH);
    if (typeof r === "number") {
      if (shouldNotThrow) return undefined;
      throw uvException(r, "fstat");
    }
    return statResult(r, useBigint);
  },
  readlink: (path, encoding) => {
    const r = readlinkAt(path);
    if (typeof r === "number") throw uvException(r, "readlink", pathText(path));
    return encoded(r, encoding);
  },
  // realpath(3) as musl's: the path opened (O_PATH), its descriptor's link in /proc read.
  realpath: (path, encoding) => {
    const fd = withPath(path, (p) => syscall(SYS.openat, AT_FDCWD, p, 0x200000 | 0x80000, 0));
    if (fd < 0) throw uvException(fd, "realpath", pathText(path));
    const r = readlinkAt(`/proc/self/fd/${fd}`);
    syscall(SYS.close, fd);
    if (typeof r === "number") throw uvException(r, "realpath", pathText(path));
    return encoded(r, encoding);
  },
  access: (path, mode) => {
    const r = withPath(path, (p) => syscall(SYS.faccessat, AT_FDCWD, p, mode, 0));
    if (r < 0) throw uvException(r, "access", pathText(path));
  },
  existsSync: (path) => withPath(path, (p) => syscall(SYS.faccessat, AT_FDCWD, p, 0, 0)) === 0,
  internalModuleStat: (path) => {
    const r = statx(AT_FDCWD, path, 0);
    if (typeof r === "number") return r;
    return (r[1] & 0o170000) === 0o040000 ? 1 : 0;
  },
  open: (path, flags, mode) => openPath(path, flags, mode),
  close: (fd) => {
    const r = syscall(SYS.close, fd);
    if (r < 0) throw uvException(r, "close");
  },
  read: (fd, buffer, offset, length, position) => {
    const p = __ykAlloc(Math.max(length, 1), 1);
    try {
      const at =
        typeof position === "bigint"
          ? Number(position)
          : typeof position === "number"
            ? position
            : -1;
      const n = at < 0 ? syscall(SYS.read, fd, p, length) : syscall(SYS.pread64, fd, p, length, at);
      if (n < 0) throw uvException(n, "read");
      const view = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      view.set(bytesAt(p, n), offset);
      return n;
    } finally {
      __ykFree(p);
    }
  },
  readFileUtf8: (path, flags) => {
    const fd = typeof path === "number" ? path : openPath(path, flags, 0o666);
    try {
      const r = readAll(fd);
      if (typeof r === "number") throw uvException(r, "read");
      return bufferBinding.utf8Slice.call(r, 0, r.length);
    } finally {
      if (typeof path !== "number") syscall(SYS.close, fd);
    }
  },
  readdir: (path, encoding, withFileTypes) => {
    const fd = withPath(path, (p) => syscall(SYS.openat, AT_FDCWD, p, 0x10000 | 0x80000, 0));
    if (fd < 0) throw uvException(fd, "scandir", pathText(path));
    const size = 32768;
    const buf = __ykAlloc(size, 8);
    const names = [];
    const types = [];
    try {
      for (;;) {
        const n = syscall(SYS.getdents64, fd, buf, size);
        if (n < 0) throw uvException(n, "scandir", pathText(path));
        if (n === 0) break;
        for (let at = 0; at < n; ) {
          const reclen = __ykLoad16(buf + at + 16) & 0xffff;
          const type = __ykLoad8(buf + at + 18);
          let end = at + 19;
          while (__ykLoad8(buf + end) !== 0) end++;
          const bytes = bytesAt(buf + at + 19, end - at - 19);
          const name = bufferBinding.latin1Slice.call(bytes, 0, bytes.length);
          if (name !== "." && name !== "..") {
            names.push(encoded(bytes, encoding));
            types.push(DIRENT_TYPES[type] ?? 0);
          }
          at += reclen;
        }
      }
    } finally {
      __ykFree(buf);
      syscall(SYS.close, fd);
    }
    return withFileTypes ? [names, types] : names;
  },
  mkdir: (path, mode, recursive) => {
    const make = (p) => withPath(p, (q) => syscall(SYS.mkdirat, AT_FDCWD, q, mode));
    if (!recursive) {
      const r = make(path);
      if (r < 0) throw uvException(r, "mkdir", pathText(path));
      return undefined;
    }
    // mkdirp: each missing ancestor made, the first made returned.
    const text = pathText(path);
    const parts = text.split("/");
    let first;
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join("/");
      if (p === "") continue;
      const r = make(p);
      if (r === 0) first ??= p;
      else if (r !== -17) throw uvException(r, "mkdir", text);
    }
    const st = statx(AT_FDCWD, text, 0);
    if (typeof st === "number" || (st[1] & 0o170000) !== 0o040000)
      throw uvException(-17, "mkdir", text);
    return first;
  },
  writeBuffer: (fd, buffer, offset, length, position, _req, ctx) => {
    const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
    const n = writeAll(fd, bytes, position);
    if (n < 0) {
      if (ctx === undefined) throw uvException(n, "write");
      ctx.errno = n;
      ctx.syscall = "write";
      return undefined;
    }
    return n;
  },
  writeString: (fd, string, position, encoding, _req, ctx) => {
    const name = encodingOf(encoding);
    const bytes =
      name === "utf8" || name === "buffer"
        ? (() => {
            const b = new Uint8Array(bufferBinding.byteLengthUtf8(string));
            bufferBinding.utf8WriteStatic(b, string, 0, b.length);
            return b;
          })()
        : Buffer.from(string, name);
    const n = writeAll(fd, bytes, position);
    if (n < 0) {
      if (ctx === undefined) throw uvException(n, "write");
      ctx.errno = n;
      ctx.syscall = "write";
      return undefined;
    }
    return n;
  },
  writeFileUtf8: (path, data, flags, mode) => {
    const fd = typeof path === "number" ? path : openPath(path, flags, mode);
    try {
      const b = new Uint8Array(bufferBinding.byteLengthUtf8(data));
      bufferBinding.utf8WriteStatic(b, data, 0, b.length);
      for (let at = 0; at < b.length; ) {
        const n = writeAll(fd, b.subarray(at), -1);
        if (n < 0) throw uvException(n, "write");
        at += n;
      }
    } finally {
      if (typeof path !== "number") syscall(SYS.close, fd);
    }
  },
});
for (const [name, at] of [
  ["stat", 2],
  ["lstat", 2],
  ["fstat", 2],
  ["readlink", 2],
  ["realpath", 2],
  ["access", 2],
  ["open", 3],
  ["close", 1],
  ["read", 5],
  ["readdir", 3],
  ["mkdir", 3],
  ["writeBuffer", 5],
  ["writeString", 4],
])
  fsBinding[name] = withRequest(fsBinding[name], at);
/** clock_gettime(2): a clock's seconds and nanoseconds. */
const clockTime = (clock) => {
  const ts = __ykAlloc(16, 8);
  try {
    syscall(SYS.clock_gettime, clock, ts);
    return [Number(__ykLoad64(ts)), Number(__ykLoad64(ts + 8))];
  } finally {
    __ykFree(ts);
  }
};
const CLOCK_MONOTONIC = 1;
const started = clockTime(CLOCK_MONOTONIC);
const hrtimeBuffer = new Uint32Array(3);
// node_perf.cc's milestones: the time origin as a wall-clock timestamp (microseconds) and on the
// monotonic clock (nanoseconds), the start's.
const milestones = new Float64Array(8);
{
  const [ws, wns] = clockTime(0 /* CLOCK_REALTIME */);
  milestones[0] = ws * 1e6 + wns / 1e3;
  milestones[1] = started[0] * 1e9 + started[1];
  milestones[3] = milestones[1];
}
const processMethods = {
  hrtimeBuffer,
  // [seconds' high 32 bits, low 32 bits, nanoseconds], as Node's hrtime writes them.
  hrtime: () => {
    const [s, ns] = clockTime(CLOCK_MONOTONIC);
    hrtimeBuffer[0] = Math.floor(s / 2 ** 32);
    hrtimeBuffer[1] = s >>> 0;
    hrtimeBuffer[2] = ns;
  },
  // The nanoseconds as one 64-bit word over the buffer's first two words.
  hrtimeBigInt: () => {
    const [s, ns] = clockTime(CLOCK_MONOTONIC);
    new BigUint64Array(hrtimeBuffer.buffer, 0, 1)[0] = BigInt(s) * 1000000000n + BigInt(ns);
  },
  uptime: () => {
    const [s, ns] = clockTime(CLOCK_MONOTONIC);
    return s - started[0] + (ns - started[1]) / 1e9;
  },
  cwd: () => {
    const size = 4096;
    const p = __ykAlloc(size, 1);
    try {
      const n = syscall(SYS.getcwd, p, size);
      if (n < 0) throw uvException(n, "uv_cwd");
      return stringAt(p, size);
    } finally {
      __ykFree(p);
    }
  },
  chdir: (directory) => {
    const r = withPath(directory, (p) => syscall(SYS.chdir, p));
    if (r < 0) throw uvException(r, "chdir", directory);
  },
  // umask(mask) sets it and gives the old; with no mask, reads it (set and set back), as Node's.
  umask: (mask) => {
    const old = syscall(SYS.umask, mask === undefined ? 0 : mask);
    if (mask === undefined) syscall(SYS.umask, old);
    return old;
  },
};
// node_url.cc's binding: its functions node-url.cpp's (ada, shaved from C++ over musl), required
// at the first call; a URL's components in urlComponents, as Node's.
let nodeUrl;
const urlNative = () => {
  if (nodeUrl === undefined) {
    nodeUrl = require("yakcc:node-url");
    nodeUrl.yk_musl_init();
  }
  return nodeUrl;
};
const urlComponents = new Uint32Array(9);
const utf8Of = (s) => {
  const b = new Uint8Array(bufferBinding.byteLengthUtf8(s));
  bufferBinding.utf8WriteStatic(b, s, 0, b.length);
  return b;
};
const placed = (bytes) => {
  const p = __ykAlloc(bytes.length + 1, 1);
  for (let i = 0; i < bytes.length; i++) __ykStore8(p + i, bytes[i]);
  return p;
};
/**
 * A node-url.cpp call over strings: each its bytes and length (-1 for a string not given), then
 * the output buffer and its size (and the components' words when `comps`); the result's string,
 * or its negative status.
 */
const urlCall = (f, strings, flags, comps) => {
  const args = [];
  const blocks = [];
  for (const s of strings) {
    if (typeof s === "string") {
      const b = utf8Of(s);
      const p = placed(b);
      blocks.push(p);
      args.push(p, b.length);
    } else args.push(0, -1);
  }
  const words = comps ? __ykAlloc(36, 4) : 0;
  let r = urlOnce(f, args.concat(flags), comps, words, 1024);
  if (r.n > 1024) r = urlOnce(f, args.concat(flags), comps, words, r.n);
  for (const p of blocks) __ykFree(p);
  if (comps) __ykFree(words);
  return r.n < 0 ? r.n : r.text;
};
/** One call with an output buffer of `cap` bytes: its status, and its string when it fit. */
const urlOnce = (f, args, comps, words, cap) => {
  const out = __ykAlloc(cap, 1);
  const n = f.apply(undefined, comps ? args.concat([out, cap, words]) : args.concat([out, cap]));
  let text;
  if (n >= 0 && n <= cap) {
    if (comps) for (let i = 0; i < 9; i++) urlComponents[i] = __ykLoad32(words + 4 * i) >>> 0;
    text = bufferBinding.utf8Slice.call(bytesAt(out, n), 0, n);
  }
  __ykFree(out);
  return { n, text };
};
// node_modules.cc's binding: package.json files read and parsed once each (its package_configs_),
// their fields as its PackageConfig serializes them: [name, main, type, imports, exports, path]
// (imports and exports as JSON text when an object or array, as package_json_reader parses them).
const packageConfigs = new Map();
const invalidPackageConfig = (path, context) => {
  const e = new Error(
    context?.base !== undefined
      ? `Invalid package config ${path} while importing "${context.specifier}" from ${fileUrlPath(context.base)}.`
      : `Invalid package config ${path}.`,
  );
  e.code = "ERR_INVALID_PACKAGE_CONFIG";
  return e;
};
const packageConfigOf = (path, context) => {
  if (packageConfigs.has(path)) return packageConfigs.get(path);
  const text = readText(path);
  if (text === undefined) return undefined;
  let json;
  try {
    json = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw invalidPackageConfig(path, context);
  }
  if (json === null || typeof json !== "object" || Array.isArray(json))
    throw invalidPackageConfig(path, context);
  const config = [undefined, undefined, "none", undefined, undefined, path];
  for (const key of Object.keys(json)) {
    const value = json[key];
    if (key === "name") {
      if (typeof value !== "string") throw invalidPackageConfig(path, context);
      config[0] = value;
    } else if (key === "main") {
      if (typeof value === "string") config[1] = value;
    } else if (key === "exports" || key === "imports") {
      const at = key === "imports" ? 3 : 4;
      if (typeof value === "string") config[at] = value;
      else if (value !== null && typeof value === "object") config[at] = JSON.stringify(value);
    } else if (key === "type") {
      if (typeof value !== "string") throw invalidPackageConfig(path, context);
      if (value === "commonjs" || value === "module") config[2] = value;
    }
  }
  packageConfigs.set(path, config);
  return config;
};
/** url::FileURLToPath (POSIX): a file URL's pathname, percent-decoded; an encoded "/" refused. */
const fileUrlPath = (href) => {
  const m = /^file:\/\/[^/?#]*(\/[^?#]*)/i.exec(href);
  if (m === null || /%2f/i.test(m[1])) throw invalidUrl(href);
  return decodeURIComponent(m[1]);
};
const modulesBinding = {
  readPackageJSON: (path, isESM, base, specifier) => {
    const config = packageConfigOf(path, isESM ? { base, specifier } : undefined);
    return config === undefined ? undefined : [...config];
  },
  getNearestParentPackageJSONType: (path) => {
    let dir = path;
    for (;;) {
      const parent =
        dir.endsWith("/") && dir.length > 1
          ? dir.slice(0, -1)
          : dir.slice(0, Math.max(dir.lastIndexOf("/"), 1));
      if (parent === dir || parent === "/") return undefined;
      dir = parent;
      if (dir.endsWith("/node_modules")) return undefined;
      const config = packageConfigOf(`${dir}/package.json`);
      if (config !== undefined) return config[2];
    }
  },
  getPackageScopeConfig: (resolved) => packageScope(resolved, false),
  getPackageType: (resolved) => packageScope(resolved, true),
};
/** node_modules.cc's GetPackageScopeConfig: the nearest package.json up from a file URL's. */
const packageScope = (resolved, onlyType) => {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(resolved)) throw invalidUrl(resolved);
  let dir = fileUrlPath(resolved);
  dir = dir.slice(0, dir.lastIndexOf("/"));
  for (;;) {
    const candidate = `${dir}/package.json`;
    if (candidate.endsWith("/node_modules/package.json")) return onlyType ? undefined : candidate;
    const config = packageConfigOf(candidate, { specifier: resolved });
    if (config !== undefined) return onlyType ? config[2] : [...config];
    if (dir === "") return onlyType ? undefined : candidate;
    dir = dir.slice(0, dir.lastIndexOf("/"));
  }
};
/** node_url.cc's ThrowInvalidURL: ERR_INVALID_URL, its input (and base) on it. */
const invalidUrl = (input, base) => {
  const e = new TypeError("Invalid URL");
  e.code = "ERR_INVALID_URL";
  e.input = input;
  if (base !== undefined) e.base = base;
  return e;
};
const urlBinding = {
  urlComponents,
  parse: (input, base, raiseException) => {
    const href = urlCall(
      (i, n, b, bn, out, cap, w) => urlNative().yk_url_parse(i, n, b, bn, out, cap, w),
      [input, typeof base === "string" ? base : undefined],
      [],
      true,
    );
    if (typeof href === "string") return href;
    if (raiseException) throw invalidUrl(input, typeof base === "string" ? base : undefined);
    return undefined;
  },
  canParse: (input, base) => {
    const strings = [input, typeof base === "string" ? base : undefined].map((s) =>
      typeof s === "string" ? utf8Of(s) : undefined,
    );
    const blocks = strings.map((b) => (b === undefined ? 0 : placed(b)));
    try {
      return (
        urlNative().yk_url_can_parse(
          blocks[0],
          strings[0].length,
          blocks[1],
          strings[1] === undefined ? -1 : strings[1].length,
        ) === 1
      );
    } finally {
      for (const p of blocks) if (p !== 0) __ykFree(p);
    }
  },
  update: (href, action, value) => {
    const r = urlCall(
      (h, hn, v, vn, a, out, cap, w) => urlNative().yk_url_update(h, hn, a, v, vn, out, cap, w),
      [href, value],
      [action],
      true,
    );
    return typeof r === "string" ? r : false;
  },
  pathToFileURL: (input, windows, hostname) => {
    const r = urlCall(
      (i, n, h, hn, win, out, cap, w) =>
        urlNative().yk_url_path_to_file(i, n, win, h, hn, out, cap, w),
      [input, windows && hostname !== undefined ? hostname : undefined],
      [windows ? 1 : 0],
      true,
    );
    if (r === -3) throw invalidUrl(input, hostname);
    if (typeof r !== "string") throw invalidUrl(input);
    return r;
  },
  domainToASCII: (input) =>
    input === ""
      ? ""
      : urlCall(
          (i, n, u, out, cap) => urlNative().yk_url_domain(i, n, u, out, cap),
          [input],
          [0],
          false,
        ),
  domainToUnicode: (input) =>
    input === ""
      ? ""
      : urlCall(
          (i, n, u, out, cap) => urlNative().yk_url_domain(i, n, u, out, cap),
          [input],
          [1],
          false,
        ),
  getOrigin: (input) => {
    const r = urlCall(
      (i, n, out, cap) => urlNative().yk_url_origin(i, n, out, cap),
      [input],
      [],
      false,
    );
    if (typeof r !== "string") {
      const e = new TypeError("Invalid URL");
      e.code = "ERR_INVALID_URL";
      throw e;
    }
    return r;
  },
  format: (href, hash, unicode, search, auth) =>
    urlCall(
      (h, hn, flags, out, cap) => urlNative().yk_url_format(h, hn, flags, out, cap),
      [href],
      [(hash ? 1 : 0) | (unicode ? 2 : 0) | (search ? 4 : 0) | (auth ? 8 : 0)],
      false,
    ),
};
/** The members of the bindings above that are not given yet: their load-time surfaces (#1367). */
const MISSING = {
  util: () => ({
    privateSymbols: {
      arrow_message_private_symbol: Symbol("node:arrowMessage"),
      contextify_context_private_symbol: Symbol("node:contextify:context"),
      decorated_private_symbol: Symbol("node:decorated"),
      transfer_mode_private_symbol: Symbol("node:transfer_mode"),
      host_defined_option_symbol: Symbol("node:host_defined_option_symbol"),
      js_transferable_wrapper_private_symbol: Symbol("node:js_transferable_wrapper"),
      entry_point_module_private_symbol: Symbol("node:entry_point_module"),
      entry_point_promise_private_symbol: Symbol("node:entry_point_promise"),
      module_source_private_symbol: Symbol("node:module_source"),
      module_export_names_private_symbol: Symbol("node:module_export_names"),
      module_circular_visited_private_symbol: Symbol("node:module_circular_visited"),
      module_export_private_symbol: Symbol("node:module_export"),
      module_first_parent_private_symbol: Symbol("node:module_first_parent"),
      module_last_parent_private_symbol: Symbol("node:module_last_parent"),
      napi_type_tag: Symbol("node:napi:type_tag"),
      napi_wrapper: Symbol("node:napi:wrapper"),
      untransferable_object_private_symbol: Symbol("node:untransferableObject"),
      exit_info_private_symbol: Symbol("node:exit_info_private_symbol"),
      promise_trace_id: Symbol("node:promise_trace_id"),
      source_map_data_private_symbol: Symbol("node:source_map_data_private_symbol"),
    },
    isInsideNodeModules: F,
    getPromiseDetails: F,
    getProxyDetails: F,
    getCallerLocation: F,
    previewEntries: F,
    getOwnNonIndexProperties: F,
    getConstructorName: F,
    getExternalValue: F,
    getCallSites: F,
    parseEnv: F,
    arrayBufferViewHasBuffer: F,
    shouldAbortOnUncaughtToggle: new Uint32Array(1),
    isArrayBuffer: F,
    isArrayBufferView: F,
    isAsyncFunction: F,
    isDataView: F,
    isDate: F,
    isExternal: F,
    isMap: F,
    isMapIterator: F,
    isNativeError: F,
    isPromise: F,
    isRegExp: F,
    isSet: F,
    isSetIterator: F,
    isTypedArray: F,
    isUint8Array: F,
    isAnyArrayBuffer: F,
  }),
  process_methods: () => ({
    _debugProcess: F,
    abort: F,
    causeSegfault: F,
    memoryUsage: F,
    constrainedMemory: F,
    availableMemory: F,
    rss: F,
    cpuUsage: F,
    threadCpuUsage: F,
    resourceUsage: F,
    _debugEnd: F,
    _getActiveRequests: F,
    _getActiveHandles: F,
    getActiveResourcesInfo: F,
    _kill: F,
    _rawDebug: F,
    dlopen: F,
    reallyExit: F,
    execve: F,
    patchProcessObject: F,
    loadEnvFile: F,
    setEmitWarningSync: F,
    resetStdioForTesting: F,
  }),
  fs: () => ({
    getFormatOfExtensionlessFile: F,
    openFileHandle: F,
    readBuffers: F,
    fdatasync: F,
    fsync: F,
    rename: F,
    ftruncate: F,
    rmdir: F,
    statfs: F,
    link: F,
    symlink: F,
    unlink: F,
    writeBuffers: F,
    copyFile: F,
    chmod: F,
    fchmod: F,
    chown: F,
    fchown: F,
    lchown: F,
    utimes: F,
    futimes: F,
    lutimes: F,
    mkdtemp: F,
    cpSyncCheckPaths: F,
    cpSyncOverrideFile: F,
    cpSyncCopyDir: F,
    StatWatcher: C(["start"]),
    legacyMainResolve: F,
    FileHandle: C([
      "close",
      "releaseFD",
      "readStart",
      "readStop",
      "shutdown",
      "useUserBuffer",
      "writev",
      "writeBuffer",
      "writeAsciiString",
      "writeUtf8String",
      "writeUcs2String",
      "writeLatin1String",
    ]),
  }),
  messaging: () => ({
    MessageChannel: C([]),
    MessagePort: C(["postMessage", "start"]),
    exposeLazyDOMExceptionProperty: F,
    stopMessagePort: F,
    drainMessagePort: F,
    receiveMessageOnPort: F,
    moveMessagePortToContext: F,
    setDeserializerCreateObjectFunction: F,
    broadcastChannel: F,
    DOMException: C([]),
  }),
  performance: () => ({
    Histogram: C([
      "add",
      "countBigInt",
      "exceedsBigInt",
      "minBigInt",
      "maxBigInt",
      "percentileBigInt",
      "percentiles",
      "percentilesBigInt",
    ]),
    setupObservers: F,
    installGarbageCollectionTracking: F,
    removeGarbageCollectionTracking: F,
    notify: F,
    loopIdleTime: F,
    createELDHistogram: F,
    markBootstrapComplete: F,
    uvMetricsInfo: F,
    observerCounts: new Uint32Array(5),
  }),
  timers: () => ({ setupTimers: F }),
  url: () => ({
    domainToASCII: F,
    domainToUnicode: F,
    format: F,
    getOrigin: F,
    parse: F,
    pathToFileURL: F,
    update: F,
    canParse: F,
    urlComponents: new Uint32Array(9),
  }),
  string_decoder: () => ({
    kIncompleteCharactersStart: 0,
    kIncompleteCharactersEnd: 4,
    kMissingBytes: 4,
    kBufferedBytes: 5,
    kEncodingField: 6,
    kNumFields: 7,
    kSize: 7,
    decode: F,
    flush: F,
  }),
  options: () => ({
    envSettings: { kAllowedInEnvvar: 0, kDisallowedInEnvvar: 1 },
    types: {
      kNoOp: 0,
      kV8Option: 1,
      kBoolean: 2,
      kInteger: 3,
      kUInteger: 4,
      kString: 5,
      kHostPort: 6,
      kStringList: 7,
    },
  }),
};
module.exports = {
  // node_constants.cc's tables (os, fs, trace), as Node v22 on Linux gives them.
  constants: {
    os: {
      signals: {
        SIGHUP: 1,
        SIGINT: 2,
        SIGQUIT: 3,
        SIGILL: 4,
        SIGTRAP: 5,
        SIGABRT: 6,
        SIGIOT: 6,
        SIGBUS: 7,
        SIGFPE: 8,
        SIGKILL: 9,
        SIGUSR1: 10,
        SIGSEGV: 11,
        SIGUSR2: 12,
        SIGPIPE: 13,
        SIGALRM: 14,
        SIGTERM: 15,
        SIGCHLD: 17,
        SIGSTKFLT: 16,
        SIGCONT: 18,
        SIGSTOP: 19,
        SIGTSTP: 20,
        SIGTTIN: 21,
        SIGTTOU: 22,
        SIGURG: 23,
        SIGXCPU: 24,
        SIGXFSZ: 25,
        SIGVTALRM: 26,
        SIGPROF: 27,
        SIGWINCH: 28,
        SIGIO: 29,
        SIGPOLL: 29,
        SIGPWR: 30,
        SIGSYS: 31,
      },
      errno: {
        E2BIG: 7,
        EACCES: 13,
        EADDRINUSE: 98,
        EADDRNOTAVAIL: 99,
        EAFNOSUPPORT: 97,
        EAGAIN: 11,
        EALREADY: 114,
        EBADF: 9,
        EBADMSG: 74,
        EBUSY: 16,
        ECANCELED: 125,
        ECHILD: 10,
        ECONNABORTED: 103,
        ECONNREFUSED: 111,
        ECONNRESET: 104,
        EDEADLK: 35,
        EDESTADDRREQ: 89,
        EDOM: 33,
        EDQUOT: 122,
        EEXIST: 17,
        EFAULT: 14,
        EFBIG: 27,
        EHOSTUNREACH: 113,
        EIDRM: 43,
        EILSEQ: 84,
        EINPROGRESS: 115,
        EINTR: 4,
        EINVAL: 22,
        EIO: 5,
        EISCONN: 106,
        EISDIR: 21,
        ELOOP: 40,
        EMFILE: 24,
        EMLINK: 31,
        EMSGSIZE: 90,
        EMULTIHOP: 72,
        ENAMETOOLONG: 36,
        ENETDOWN: 100,
        ENETRESET: 102,
        ENETUNREACH: 101,
        ENFILE: 23,
        ENOBUFS: 105,
        ENODATA: 61,
        ENODEV: 19,
        ENOENT: 2,
        ENOEXEC: 8,
        ENOLCK: 37,
        ENOLINK: 67,
        ENOMEM: 12,
        ENOMSG: 42,
        ENOPROTOOPT: 92,
        ENOSPC: 28,
        ENOSR: 63,
        ENOSTR: 60,
        ENOSYS: 38,
        ENOTCONN: 107,
        ENOTDIR: 20,
        ENOTEMPTY: 39,
        ENOTSOCK: 88,
        ENOTSUP: 95,
        ENOTTY: 25,
        ENXIO: 6,
        EOPNOTSUPP: 95,
        EOVERFLOW: 75,
        EPERM: 1,
        EPIPE: 32,
        EPROTO: 71,
        EPROTONOSUPPORT: 93,
        EPROTOTYPE: 91,
        ERANGE: 34,
        EROFS: 30,
        ESPIPE: 29,
        ESRCH: 3,
        ESTALE: 116,
        ETIME: 62,
        ETIMEDOUT: 110,
        ETXTBSY: 26,
        EWOULDBLOCK: 11,
        EXDEV: 18,
      },
      priority: {
        PRIORITY_LOW: 19,
        PRIORITY_BELOW_NORMAL: 10,
        PRIORITY_NORMAL: 0,
        PRIORITY_ABOVE_NORMAL: -7,
        PRIORITY_HIGH: -14,
        PRIORITY_HIGHEST: -20,
      },
      dlopen: { RTLD_LAZY: 1, RTLD_NOW: 2, RTLD_GLOBAL: 256, RTLD_LOCAL: 0, RTLD_DEEPBIND: 8 },
      UV_UDP_REUSEADDR: 4,
    },
    fs: {
      UV_FS_SYMLINK_DIR: 1,
      UV_FS_SYMLINK_JUNCTION: 2,
      O_RDONLY: 0,
      O_WRONLY: 1,
      O_RDWR: 2,
      UV_DIRENT_UNKNOWN: 0,
      UV_DIRENT_FILE: 1,
      UV_DIRENT_DIR: 2,
      UV_DIRENT_LINK: 3,
      UV_DIRENT_FIFO: 4,
      UV_DIRENT_SOCKET: 5,
      UV_DIRENT_CHAR: 6,
      UV_DIRENT_BLOCK: 7,
      S_IFMT: 61440,
      S_IFREG: 32768,
      S_IFDIR: 16384,
      S_IFCHR: 8192,
      S_IFBLK: 24576,
      S_IFIFO: 4096,
      S_IFLNK: 40960,
      S_IFSOCK: 49152,
      O_CREAT: 64,
      O_EXCL: 128,
      UV_FS_O_FILEMAP: 0,
      O_NOCTTY: 256,
      O_TRUNC: 512,
      O_APPEND: 1024,
      O_DIRECTORY: 65536,
      O_NOATIME: 262144,
      O_NOFOLLOW: 131072,
      O_SYNC: 1052672,
      O_DSYNC: 4096,
      O_DIRECT: 16384,
      O_NONBLOCK: 2048,
      S_IRWXU: 448,
      S_IRUSR: 256,
      S_IWUSR: 128,
      S_IXUSR: 64,
      S_IRWXG: 56,
      S_IRGRP: 32,
      S_IWGRP: 16,
      S_IXGRP: 8,
      S_IRWXO: 7,
      S_IROTH: 4,
      S_IWOTH: 2,
      S_IXOTH: 1,
      F_OK: 0,
      R_OK: 4,
      W_OK: 2,
      X_OK: 1,
      UV_FS_COPYFILE_EXCL: 1,
      COPYFILE_EXCL: 1,
      UV_FS_COPYFILE_FICLONE: 2,
      COPYFILE_FICLONE: 2,
      UV_FS_COPYFILE_FICLONE_FORCE: 4,
      COPYFILE_FICLONE_FORCE: 4,
    },
    trace: {
      TRACE_EVENT_PHASE_BEGIN: 66,
      TRACE_EVENT_PHASE_END: 69,
      TRACE_EVENT_PHASE_COMPLETE: 88,
      TRACE_EVENT_PHASE_INSTANT: 73,
      TRACE_EVENT_PHASE_ASYNC_BEGIN: 83,
      TRACE_EVENT_PHASE_ASYNC_STEP_INTO: 84,
      TRACE_EVENT_PHASE_ASYNC_STEP_PAST: 112,
      TRACE_EVENT_PHASE_ASYNC_END: 70,
      TRACE_EVENT_PHASE_NESTABLE_ASYNC_BEGIN: 98,
      TRACE_EVENT_PHASE_NESTABLE_ASYNC_END: 101,
      TRACE_EVENT_PHASE_NESTABLE_ASYNC_INSTANT: 110,
      TRACE_EVENT_PHASE_FLOW_BEGIN: 115,
      TRACE_EVENT_PHASE_FLOW_STEP: 116,
      TRACE_EVENT_PHASE_FLOW_END: 102,
      TRACE_EVENT_PHASE_METADATA: 77,
      TRACE_EVENT_PHASE_COUNTER: 67,
      TRACE_EVENT_PHASE_SAMPLE: 80,
      TRACE_EVENT_PHASE_CREATE_OBJECT: 78,
      TRACE_EVENT_PHASE_SNAPSHOT_OBJECT: 79,
      TRACE_EVENT_PHASE_DELETE_OBJECT: 68,
      TRACE_EVENT_PHASE_MEMORY_DUMP: 118,
      TRACE_EVENT_PHASE_MARK: 82,
      TRACE_EVENT_PHASE_CLOCK_SYNC: 99,
      TRACE_EVENT_PHASE_ENTER_CONTEXT: 40,
      TRACE_EVENT_PHASE_LEAVE_CONTEXT: 41,
      TRACE_EVENT_PHASE_LINK_IDS: 61,
    },
    // crypto's (OpenSSL 3.5.9's), zlib's and internal's, as Node v22.23.5 on Linux gives them.
    crypto: {
      OPENSSL_VERSION_NUMBER: 810549392,
      SSL_OP_ALL: 2147485776,
      SSL_OP_ALLOW_NO_DHE_KEX: 1024,
      SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION: 262144,
      SSL_OP_CIPHER_SERVER_PREFERENCE: 4194304,
      SSL_OP_CISCO_ANYCONNECT: 32768,
      SSL_OP_COOKIE_EXCHANGE: 8192,
      SSL_OP_CRYPTOPRO_TLSEXT_BUG: 2147483648,
      SSL_OP_DONT_INSERT_EMPTY_FRAGMENTS: 2048,
      SSL_OP_LEGACY_SERVER_CONNECT: 4,
      SSL_OP_NO_COMPRESSION: 131072,
      SSL_OP_NO_ENCRYPT_THEN_MAC: 524288,
      SSL_OP_NO_QUERY_MTU: 4096,
      SSL_OP_NO_RENEGOTIATION: 1073741824,
      SSL_OP_NO_SESSION_RESUMPTION_ON_RENEGOTIATION: 65536,
      SSL_OP_NO_SSLv2: 0,
      SSL_OP_NO_SSLv3: 33554432,
      SSL_OP_NO_TICKET: 16384,
      SSL_OP_NO_TLSv1: 67108864,
      SSL_OP_NO_TLSv1_1: 268435456,
      SSL_OP_NO_TLSv1_2: 134217728,
      SSL_OP_NO_TLSv1_3: 536870912,
      SSL_OP_PRIORITIZE_CHACHA: 2097152,
      SSL_OP_TLS_ROLLBACK_BUG: 8388608,
      ENGINE_METHOD_RSA: 1,
      ENGINE_METHOD_DSA: 2,
      ENGINE_METHOD_DH: 4,
      ENGINE_METHOD_RAND: 8,
      ENGINE_METHOD_EC: 2048,
      ENGINE_METHOD_CIPHERS: 64,
      ENGINE_METHOD_DIGESTS: 128,
      ENGINE_METHOD_PKEY_METHS: 512,
      ENGINE_METHOD_PKEY_ASN1_METHS: 1024,
      ENGINE_METHOD_ALL: 65535,
      ENGINE_METHOD_NONE: 0,
      DH_CHECK_P_NOT_SAFE_PRIME: 2,
      DH_CHECK_P_NOT_PRIME: 1,
      DH_UNABLE_TO_CHECK_GENERATOR: 4,
      DH_NOT_SUITABLE_GENERATOR: 8,
      RSA_PKCS1_PADDING: 1,
      RSA_NO_PADDING: 3,
      RSA_PKCS1_OAEP_PADDING: 4,
      RSA_X931_PADDING: 5,
      RSA_PKCS1_PSS_PADDING: 6,
      RSA_PSS_SALTLEN_DIGEST: -1,
      RSA_PSS_SALTLEN_MAX_SIGN: -2,
      RSA_PSS_SALTLEN_AUTO: -2,
      defaultCoreCipherList:
        "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA",
      TLS1_VERSION: 769,
      TLS1_1_VERSION: 770,
      TLS1_2_VERSION: 771,
      TLS1_3_VERSION: 772,
      POINT_CONVERSION_COMPRESSED: 2,
      POINT_CONVERSION_UNCOMPRESSED: 4,
      POINT_CONVERSION_HYBRID: 6,
      defaultCipherList:
        "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA",
    },
    zlib: {
      Z_NO_FLUSH: 0,
      Z_PARTIAL_FLUSH: 1,
      Z_SYNC_FLUSH: 2,
      Z_FULL_FLUSH: 3,
      Z_FINISH: 4,
      Z_BLOCK: 5,
      Z_OK: 0,
      Z_STREAM_END: 1,
      Z_NEED_DICT: 2,
      Z_ERRNO: -1,
      Z_STREAM_ERROR: -2,
      Z_DATA_ERROR: -3,
      Z_MEM_ERROR: -4,
      Z_BUF_ERROR: -5,
      Z_VERSION_ERROR: -6,
      Z_NO_COMPRESSION: 0,
      Z_BEST_SPEED: 1,
      Z_BEST_COMPRESSION: 9,
      Z_DEFAULT_COMPRESSION: -1,
      Z_FILTERED: 1,
      Z_HUFFMAN_ONLY: 2,
      Z_RLE: 3,
      Z_FIXED: 4,
      Z_DEFAULT_STRATEGY: 0,
      ZLIB_VERNUM: 4880,
      DEFLATE: 1,
      INFLATE: 2,
      GZIP: 3,
      GUNZIP: 4,
      DEFLATERAW: 5,
      INFLATERAW: 6,
      UNZIP: 7,
      BROTLI_DECODE: 8,
      BROTLI_ENCODE: 9,
      ZSTD_DECOMPRESS: 11,
      ZSTD_COMPRESS: 10,
      Z_MIN_WINDOWBITS: 8,
      Z_MAX_WINDOWBITS: 15,
      Z_DEFAULT_WINDOWBITS: 15,
      Z_MIN_CHUNK: 64,
      Z_MAX_CHUNK: null,
      Z_DEFAULT_CHUNK: 16384,
      Z_MIN_MEMLEVEL: 1,
      Z_MAX_MEMLEVEL: 9,
      Z_DEFAULT_MEMLEVEL: 8,
      Z_MIN_LEVEL: -1,
      Z_MAX_LEVEL: 9,
      Z_DEFAULT_LEVEL: -1,
      BROTLI_OPERATION_PROCESS: 0,
      BROTLI_OPERATION_FLUSH: 1,
      BROTLI_OPERATION_FINISH: 2,
      BROTLI_OPERATION_EMIT_METADATA: 3,
      BROTLI_PARAM_MODE: 0,
      BROTLI_MODE_GENERIC: 0,
      BROTLI_MODE_TEXT: 1,
      BROTLI_MODE_FONT: 2,
      BROTLI_DEFAULT_MODE: 0,
      BROTLI_PARAM_QUALITY: 1,
      BROTLI_MIN_QUALITY: 0,
      BROTLI_MAX_QUALITY: 11,
      BROTLI_DEFAULT_QUALITY: 11,
      BROTLI_PARAM_LGWIN: 2,
      BROTLI_MIN_WINDOW_BITS: 10,
      BROTLI_MAX_WINDOW_BITS: 24,
      BROTLI_LARGE_MAX_WINDOW_BITS: 30,
      BROTLI_DEFAULT_WINDOW: 22,
      BROTLI_PARAM_LGBLOCK: 3,
      BROTLI_MIN_INPUT_BLOCK_BITS: 16,
      BROTLI_MAX_INPUT_BLOCK_BITS: 24,
      BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING: 4,
      BROTLI_PARAM_SIZE_HINT: 5,
      BROTLI_PARAM_LARGE_WINDOW: 6,
      BROTLI_PARAM_NPOSTFIX: 7,
      BROTLI_PARAM_NDIRECT: 8,
      BROTLI_DECODER_RESULT_ERROR: 0,
      BROTLI_DECODER_RESULT_SUCCESS: 1,
      BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT: 2,
      BROTLI_DECODER_RESULT_NEEDS_MORE_OUTPUT: 3,
      BROTLI_DECODER_PARAM_DISABLE_RING_BUFFER_REALLOCATION: 0,
      BROTLI_DECODER_PARAM_LARGE_WINDOW: 1,
      BROTLI_DECODER_NO_ERROR: 0,
      BROTLI_DECODER_SUCCESS: 1,
      BROTLI_DECODER_NEEDS_MORE_INPUT: 2,
      BROTLI_DECODER_NEEDS_MORE_OUTPUT: 3,
      BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_NIBBLE: -1,
      BROTLI_DECODER_ERROR_FORMAT_RESERVED: -2,
      BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_META_NIBBLE: -3,
      BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_ALPHABET: -4,
      BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_SAME: -5,
      BROTLI_DECODER_ERROR_FORMAT_CL_SPACE: -6,
      BROTLI_DECODER_ERROR_FORMAT_HUFFMAN_SPACE: -7,
      BROTLI_DECODER_ERROR_FORMAT_CONTEXT_MAP_REPEAT: -8,
      BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_1: -9,
      BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_2: -10,
      BROTLI_DECODER_ERROR_FORMAT_TRANSFORM: -11,
      BROTLI_DECODER_ERROR_FORMAT_DICTIONARY: -12,
      BROTLI_DECODER_ERROR_FORMAT_WINDOW_BITS: -13,
      BROTLI_DECODER_ERROR_FORMAT_PADDING_1: -14,
      BROTLI_DECODER_ERROR_FORMAT_PADDING_2: -15,
      BROTLI_DECODER_ERROR_FORMAT_DISTANCE: -16,
      BROTLI_DECODER_ERROR_FORMAT_BLOCK_SWITCH: -17,
      BROTLI_DECODER_ERROR_DICTIONARY_NOT_SET: -19,
      BROTLI_DECODER_ERROR_INVALID_ARGUMENTS: -20,
      BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MODES: -21,
      BROTLI_DECODER_ERROR_ALLOC_TREE_GROUPS: -22,
      BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MAP: -25,
      BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_1: -26,
      BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_2: -27,
      BROTLI_DECODER_ERROR_ALLOC_BLOCK_TYPE_TREES: -30,
      BROTLI_DECODER_ERROR_UNREACHABLE: -31,
      ZSTD_e_continue: 0,
      ZSTD_e_flush: 1,
      ZSTD_e_end: 2,
      ZSTD_fast: 1,
      ZSTD_dfast: 2,
      ZSTD_greedy: 3,
      ZSTD_lazy: 4,
      ZSTD_lazy2: 5,
      ZSTD_btlazy2: 6,
      ZSTD_btopt: 7,
      ZSTD_btultra: 8,
      ZSTD_btultra2: 9,
      ZSTD_c_compressionLevel: 100,
      ZSTD_c_windowLog: 101,
      ZSTD_c_hashLog: 102,
      ZSTD_c_chainLog: 103,
      ZSTD_c_searchLog: 104,
      ZSTD_c_minMatch: 105,
      ZSTD_c_targetLength: 106,
      ZSTD_c_strategy: 107,
      ZSTD_c_enableLongDistanceMatching: 160,
      ZSTD_c_ldmHashLog: 161,
      ZSTD_c_ldmMinMatch: 162,
      ZSTD_c_ldmBucketSizeLog: 163,
      ZSTD_c_ldmHashRateLog: 164,
      ZSTD_c_contentSizeFlag: 200,
      ZSTD_c_checksumFlag: 201,
      ZSTD_c_dictIDFlag: 202,
      ZSTD_c_nbWorkers: 400,
      ZSTD_c_jobSize: 401,
      ZSTD_c_overlapLog: 402,
      ZSTD_d_windowLogMax: 100,
      ZSTD_CLEVEL_DEFAULT: 3,
      ZSTD_error_no_error: 0,
      ZSTD_error_GENERIC: 1,
      ZSTD_error_prefix_unknown: 10,
      ZSTD_error_version_unsupported: 12,
      ZSTD_error_frameParameter_unsupported: 14,
      ZSTD_error_frameParameter_windowTooLarge: 16,
      ZSTD_error_corruption_detected: 20,
      ZSTD_error_checksum_wrong: 22,
      ZSTD_error_literals_headerWrong: 24,
      ZSTD_error_dictionary_corrupted: 30,
      ZSTD_error_dictionary_wrong: 32,
      ZSTD_error_dictionaryCreation_failed: 34,
      ZSTD_error_parameter_unsupported: 40,
      ZSTD_error_parameter_combination_unsupported: 41,
      ZSTD_error_parameter_outOfBound: 42,
      ZSTD_error_tableLog_tooLarge: 44,
      ZSTD_error_maxSymbolValue_tooLarge: 46,
      ZSTD_error_maxSymbolValue_tooSmall: 48,
      ZSTD_error_stabilityCondition_notRespected: 50,
      ZSTD_error_stage_wrong: 60,
      ZSTD_error_init_missing: 62,
      ZSTD_error_memory_allocation: 64,
      ZSTD_error_workSpace_tooSmall: 66,
      ZSTD_error_dstSize_tooSmall: 70,
      ZSTD_error_srcSize_wrong: 72,
      ZSTD_error_dstBuffer_null: 74,
      ZSTD_error_noForwardProgress_destFull: 80,
      ZSTD_error_noForwardProgress_inputEmpty: 82,
    },
    internal: {
      EXTENSIONLESS_FORMAT_JAVASCRIPT: 0,
      EXTENSIONLESS_FORMAT_WASM: 1,
    },
  },
  util: {
    constants: { kPending: 0, kFulfilled: 1, kRejected: 2 },
    guessHandleType: () => "UNKNOWN",
    sleep: () => {},
  },
  // node_buffer.cc (simdutf, nbytes): Buffer's encoding, decoding, search and copy, over bytes.
  buffer: bufferBinding,
  // node_process_methods.cc over the system-call leaf: the working directory, the file mode mask,
  // the monotonic clock (into hrtimeBuffer, as Node's), the process's uptime.
  process_methods: processMethods,
  // fs (node_file.cc): its calls over the system-call leaf (above); what fs.js reads at load.
  fs: Object.assign(fsBinding, {
    FSReqCallback: class FSReqCallback {},
    statFsValues: new Float64Array(7),
    bigintStatFsValues: new BigInt64Array(7),
    kUsePromises,
    kFsStatsFieldsNumber: 18,
  }),
  // node_messaging.cc's structuredClone (V8's serializer): plain data's, for the ports' tests.
  messaging: {
    structuredClone: function clone(v) {
      if (typeof v !== "object" || v === null) return v;
      if (Array.isArray(v)) return v.map(clone);
      if (v instanceof Map) return new Map([...v].map(([k, x]) => [clone(k), clone(x)]));
      if (v instanceof Set) return new Set([...v].map(clone));
      if (v instanceof Date) return new Date(v.getTime());
      const o = {};
      for (const k of Object.keys(v)) o[k] = clone(v[k]);
      return o;
    },
  },
  // performance (node_perf.cc's clock): what perf/utils reads at load, its milestones unset.
  performance: {
    constants: {
      NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN_TIMESTAMP: 0,
      NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN: 1,
      NODE_PERFORMANCE_MILESTONE_ENVIRONMENT: 2,
      NODE_PERFORMANCE_MILESTONE_NODE_START: 3,
      NODE_PERFORMANCE_MILESTONE_V8_START: 4,
      NODE_PERFORMANCE_MILESTONE_LOOP_START: 5,
      NODE_PERFORMANCE_MILESTONE_LOOP_EXIT: 6,
      NODE_PERFORMANCE_MILESTONE_BOOTSTRAP_COMPLETE: 7,
    },
    milestones,
    // node_perf.cc's clock: milliseconds since the time origin (the monotonic clock at start).
    now: () => {
      const [s, ns] = clockTime(CLOCK_MONOTONIC);
      return (s * 1e9 + ns - milestones[1]) / 1e6;
    },
    // Observers' entries come from the runtime's events (GC, the loop); this one has none to give.
    setupObservers: () => {},
    installGarbageCollectionTracking: () => {},
    removeGarbageCollectionTracking: () => {},
    markBootstrapComplete: () => {
      const [s, ns] = clockTime(CLOCK_MONOTONIC);
      milestones[7] = s * 1e9 + ns;
    },
  },
  // timers (libuv's loop): what timers and internal/timers read at load; scheduling is lane:c's.
  timers: {
    immediateInfo: new Uint32Array(3),
    timeoutInfo: new Int32Array(1),
    toggleTimerRef: () => {},
    toggleImmediateRef: () => {},
    getLibuvNow: () => 0,
    scheduleTimer: () => {},
  },
  // node_blob.cc: memory-resident blobs (a handle over its bytes, read as one chunk), the
  // blob: URL store; file-backed blobs are fs's (lane:c's, #1365), so none is readable here.
  blob: (() => {
    const handleOf = (bytes) => ({
      bytes,
      slice: (start, end) => handleOf(bytes.slice(start, end)),
      getReader: () => {
        let done = false;
        return {
          // bob::Status: 1 a chunk follows (CONTINUE), 0 the end (EOS).
          pull: (callback) => {
            if (done) return callback(0, undefined);
            done = true;
            return callback(
              1,
              bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            );
          },
        };
      },
    });
    const bytesOf = (source) =>
      source instanceof Uint8Array
        ? source
        : ArrayBuffer.isView(source)
          ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
          : source instanceof ArrayBuffer
            ? new Uint8Array(source)
            : source.bytes;
    const concatBytes = (parts, length) => {
      const out = new Uint8Array(length);
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.byteLength;
      }
      return out;
    };
    const store = new Map();
    return {
      createBlob: (sources, length) => handleOf(concatBytes(sources.map(bytesOf), length)),
      createBlobFromFilePath: () => undefined,
      concat: (buffers) => {
        const parts = buffers.map(bytesOf);
        return concatBytes(
          parts,
          parts.reduce((n, p) => n + p.byteLength, 0),
        ).buffer;
      },
      storeDataObject: (id, handle, length, type) => {
        store.set(id, [handle, length, type]);
      },
      getDataObject: (id) => store.get(id),
      revokeObjectURL: (url) => {
        const m = /^blob:nodedata:(.*)$/.exec(url);
        if (m) store.delete(m[1]);
      },
    };
  })(),
  // node_url.cc over ada, shaved (yakcc:node-url, __fixtures__/cxx/node-url.cpp).
  url: urlBinding,
  // string_decoder: its encodings as numbered (node's enum encoding, encodingsMap's numbers).
  string_decoder: {
    encodings: ["ascii", "utf8", "base64", "utf16le", "latin1", "hex", "buffer", "base64url"],
  },
  // node_options.cc's values for a run with no flags: Node v22.23.5's defaults.
  options: {
    getCLIOptionsValues: () => ({
      "--abort-on-uncaught-exception": false,
      "--addons": true,
      "--allow-addons": false,
      "--allow-child-process": false,
      "--allow-fs-read": [],
      "--allow-fs-write": [],
      "--allow-wasi": false,
      "--allow-worker": false,
      "--build-snapshot": false,
      "--build-snapshot-config": "",
      "--check": false,
      "--completion-bash": false,
      "--conditions": [],
      "--cpu-prof": false,
      "--cpu-prof-dir": "",
      "--cpu-prof-interval": 1000,
      "--cpu-prof-name": "",
      "--debug": false,
      "--debug-arraybuffer-allocations": false,
      "--debug-brk": false,
      "--deprecation": true,
      "--diagnostic-dir": "",
      "--disable-proto": "",
      "--disable-sigusr1": false,
      "--disable-warning": [],
      "--disable-wasm-trap-handler": false,
      "--dns-result-order": "",
      "--enable-fips": false,
      "--enable-source-maps": false,
      "--entry-url": false,
      "--env-file": "",
      "--env-file-if-exists": "",
      "--eval": "",
      "--experimental-addon-modules": false,
      "--experimental-async-context-frame": false,
      "--experimental-config-file": "",
      "--experimental-default-config-file": false,
      "--experimental-default-type": "",
      "--experimental-detect-module": true,
      "--experimental-eventsource": false,
      "--experimental-fetch": true,
      "--experimental-global-customevent": true,
      "--experimental-global-navigator": true,
      "--experimental-global-webcrypto": true,
      "--experimental-import-meta-resolve": false,
      "--experimental-inspector-network-resource": false,
      "--experimental-loader": [],
      "--experimental-network-inspection": false,
      "--experimental-print-required-tla": false,
      "--experimental-repl-await": true,
      "--experimental-require-module": true,
      "--experimental-sea-config": "",
      "--experimental-shadow-realm": false,
      "--experimental-sqlite": true,
      "--experimental-strip-types": true,
      "--experimental-test-coverage": false,
      "--experimental-test-isolation": "process",
      "--experimental-test-module-mocks": false,
      "--experimental-transform-types": false,
      "--experimental-vm-modules": false,
      "--experimental-websocket": true,
      "--experimental-webstorage": false,
      "--experimental-worker-inspection": false,
      "--expose-internals": false,
      "--extra-info-on-fatal-exception": true,
      "--force-async-hooks-checks": true,
      "--force-context-aware": false,
      "--force-fips": false,
      "--force-node-api-uncaught-exceptions-policy": false,
      "--frozen-intrinsics": false,
      "--global-search-paths": true,
      "--heap-prof": false,
      "--heap-prof-dir": "",
      "--heap-prof-interval": 524288,
      "--heap-prof-name": "",
      "--heapsnapshot-near-heap-limit": 0,
      "--heapsnapshot-signal": "",
      "--help": false,
      "--icu-data-dir": "",
      "--import": [],
      "--input-type": "",
      "--insecure-http-parser": false,
      "--inspect": false,
      "--inspect-brk": false,
      "--inspect-brk-node": false,
      "--inspect-port": { host: "127.0.0.1", port: 9229 },
      "--inspect-publish-uid": "stderr,http",
      "--inspect-wait": false,
      "--interactive": false,
      "--localstorage-file": "",
      "--max-http-header-size": 16384,
      "--max-old-space-size-percentage": "",
      "--network-family-autoselection": true,
      "--network-family-autoselection-attempt-timeout": 250,
      "--no-addons": false,
      "--no-allow-addons": true,
      "--no-allow-child-process": true,
      "--no-allow-wasi": true,
      "--no-allow-worker": true,
      "--no-build-snapshot": true,
      "--no-check": true,
      "--no-completion-bash": true,
      "--no-cpu-prof": true,
      "--no-debug": true,
      "--no-debug-arraybuffer-allocations": true,
      "--no-debug-brk": true,
      "--no-deprecation": false,
      "--no-disable-sigusr1": true,
      "--no-disable-wasm-trap-handler": true,
      "--no-enable-fips": true,
      "--no-enable-source-maps": true,
      "--no-entry-url": true,
      "--no-experimental-addon-modules": true,
      "--no-experimental-async-context-frame": true,
      "--no-experimental-default-config-file": true,
      "--no-experimental-detect-module": false,
      "--no-experimental-eventsource": true,
      "--no-experimental-fetch": false,
      "--no-experimental-global-customevent": false,
      "--no-experimental-global-navigator": false,
      "--no-experimental-global-webcrypto": false,
      "--no-experimental-import-meta-resolve": true,
      "--no-experimental-inspector-network-resource": true,
      "--no-experimental-network-inspection": true,
      "--no-experimental-print-required-tla": true,
      "--no-experimental-repl-await": false,
      "--no-experimental-require-module": false,
      "--no-experimental-shadow-realm": true,
      "--no-experimental-sqlite": false,
      "--no-experimental-strip-types": false,
      "--no-experimental-test-coverage": true,
      "--no-experimental-test-module-mocks": true,
      "--no-experimental-transform-types": true,
      "--no-experimental-vm-modules": true,
      "--no-experimental-websocket": false,
      "--no-experimental-webstorage": true,
      "--no-experimental-worker-inspection": true,
      "--no-expose-internals": false,
      "--no-extra-info-on-fatal-exception": false,
      "--no-force-async-hooks-checks": false,
      "--no-force-context-aware": true,
      "--no-force-fips": true,
      "--no-force-node-api-uncaught-exceptions-policy": true,
      "--no-frozen-intrinsics": true,
      "--no-global-search-paths": false,
      "--no-heap-prof": true,
      "--no-help": true,
      "--no-insecure-http-parser": true,
      "--no-inspect": true,
      "--no-inspect-brk": true,
      "--no-inspect-brk-node": true,
      "--no-inspect-wait": true,
      "--no-interactive": true,
      "--no-network-family-autoselection": false,
      "--no-node-snapshot": false,
      "--no-openssl-legacy-provider": true,
      "--no-openssl-shared-config": true,
      "--no-pending-deprecation": true,
      "--no-permission": true,
      "--no-preserve-symlinks": true,
      "--no-preserve-symlinks-main": true,
      "--no-print": true,
      "--no-prof-process": true,
      "--no-report-compact": true,
      "--no-report-exclude-env": true,
      "--no-report-exclude-network": true,
      "--no-report-on-fatalerror": true,
      "--no-report-on-signal": true,
      "--no-report-uncaught-exception": true,
      "--no-test": true,
      "--no-test-force-exit": true,
      "--no-test-only": true,
      "--no-test-udp-no-try-send": true,
      "--no-test-update-snapshots": true,
      "--no-throw-deprecation": true,
      "--no-tls-max-v1.2": true,
      "--no-tls-max-v1.3": true,
      "--no-tls-min-v1.0": true,
      "--no-tls-min-v1.1": true,
      "--no-tls-min-v1.2": true,
      "--no-tls-min-v1.3": true,
      "--no-trace-atomics-wait": true,
      "--no-trace-deprecation": true,
      "--no-trace-env": true,
      "--no-trace-env-js-stack": true,
      "--no-trace-env-native-stack": true,
      "--no-trace-exit": true,
      "--no-trace-promises": true,
      "--no-trace-sigint": true,
      "--no-trace-sync-io": true,
      "--no-trace-tls": true,
      "--no-trace-uncaught": true,
      "--no-trace-warnings": true,
      "--no-track-heap-objects": true,
      "--no-use-bundled-ca": true,
      "--no-use-env-proxy": true,
      "--no-use-openssl-ca": false,
      "--no-use-system-ca": true,
      "--no-v8-options": true,
      "--no-verify-base-objects": true,
      "--no-version": true,
      "--no-warnings": false,
      "--no-watch": true,
      "--no-watch-preserve-output": true,
      "--no-zero-fill-buffers": true,
      "--node-snapshot": true,
      "--nohas_env_file_string]": true,
      "--nohas_eval_string]": true,
      "--nossl_openssl_cert_store]": false,
      "--openssl-config": "",
      "--openssl-legacy-provider": false,
      "--openssl-shared-config": false,
      "--pending-deprecation": false,
      "--permission": false,
      "--preserve-symlinks": false,
      "--preserve-symlinks-main": false,
      "--print": false,
      "--prof-process": false,
      "--redirect-warnings": "",
      "--report-compact": false,
      "--report-dir": "",
      "--report-exclude-env": false,
      "--report-exclude-network": false,
      "--report-filename": "",
      "--report-on-fatalerror": false,
      "--report-on-signal": false,
      "--report-signal": "SIGUSR2",
      "--report-uncaught-exception": false,
      "--require": [],
      "--run": "",
      "--secure-heap": 0,
      "--secure-heap-min": 2,
      "--security-revert": [],
      "--snapshot-blob": "",
      "--stack-trace-limit": 10,
      "--test": false,
      "--test-concurrency": 0,
      "--test-coverage-branches": 0,
      "--test-coverage-exclude": [],
      "--test-coverage-functions": 0,
      "--test-coverage-include": [],
      "--test-coverage-lines": 0,
      "--test-force-exit": false,
      "--test-name-pattern": [],
      "--test-only": false,
      "--test-reporter": [],
      "--test-reporter-destination": [],
      "--test-shard": "",
      "--test-skip-pattern": [],
      "--test-timeout": 0,
      "--test-udp-no-try-send": false,
      "--test-update-snapshots": false,
      "--throw-deprecation": false,
      "--title": "",
      "--tls-cipher-list":
        "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA",
      "--tls-keylog": "",
      "--tls-max-v1.2": false,
      "--tls-max-v1.3": false,
      "--tls-min-v1.0": false,
      "--tls-min-v1.1": false,
      "--tls-min-v1.2": false,
      "--tls-min-v1.3": false,
      "--trace-atomics-wait": false,
      "--trace-deprecation": false,
      "--trace-env": false,
      "--trace-env-js-stack": false,
      "--trace-env-native-stack": false,
      "--trace-event-categories": "",
      "--trace-event-file-pattern": "node_trace.${rotation}.log",
      "--trace-exit": false,
      "--trace-promises": false,
      "--trace-require-module": "",
      "--trace-sigint": false,
      "--trace-sync-io": false,
      "--trace-tls": false,
      "--trace-uncaught": false,
      "--trace-warnings": false,
      "--track-heap-objects": false,
      "--unhandled-rejections": "",
      "--use-bundled-ca": false,
      "--use-env-proxy": false,
      "--use-largepages": "off",
      "--use-openssl-ca": true,
      "--use-system-ca": false,
      "--v8-options": false,
      "--v8-pool-size": 4,
      "--verify-base-objects": false,
      "--version": false,
      "--warnings": true,
      "--watch": false,
      "--watch-kill-signal": "SIGTERM",
      "--watch-path": [],
      "--watch-preserve-output": false,
      "--zero-fill-buffers": false,
      "[has_env_file_string]": false,
      "[has_eval_string]": false,
      "[ssl_openssl_cert_store]": true,
    }),
    getCLIOptionsInfo: () => ({ options: new Map(), aliases: new Map() }),
    getEmbedderOptions: () => ({}),
    getEnvOptionsInputType: () => new Map(),
  },
  // Not shaved yet (#1367): load-time surfaces.
  cares_wrap: surface("cares_wrap", () => ({
    getaddrinfo: F,
    getnameinfo: F,
    canonicalizeIP: F,
    convertIpv6StringToBuffer: F,
    strerror: F,
    AF_INET: 2,
    AF_INET6: 10,
    AF_UNSPEC: 0,
    AI_ADDRCONFIG: 32,
    AI_ALL: 16,
    AI_V4MAPPED: 8,
    DNS_ORDER_VERBATIM: 0,
    DNS_ORDER_IPV4_FIRST: 1,
    DNS_ORDER_IPV6_FIRST: 2,
    GetAddrInfoReqWrap: C([]),
    GetNameInfoReqWrap: C([]),
    QueryReqWrap: C([]),
    ChannelWrap: C([
      "getHostByAddr",
      "queryA",
      "queryAny",
      "queryAaaa",
      "queryCaa",
      "queryCname",
      "queryMx",
      "queryNaptr",
      "queryNs",
      "queryPtr",
      "querySrv",
      "querySoa",
      "queryTlsa",
      "queryTxt",
      "getServers",
      "setServers",
      "setLocalAddress",
      "cancel",
    ]),
  })),
  // node_credentials.cc: the environment, the temporary directory and the ids, as libuv's.
  credentials: Object.assign(
    surface("credentials", () => ({
      safeGetenv: F,
      getTempDir: F,
      implementsPosixCredentials: true,
      getuid: F,
      geteuid: F,
      getgid: F,
      getegid: F,
      getgroups: F,
      initgroups: F,
      setegid: F,
      seteuid: F,
      setgid: F,
      setuid: F,
      setgroups: F,
    })),
    {
      safeGetenv: (name) => process.env[name],
      getTempDir: () => tmpDirectory(),
      getuid: () => syscall(SYS.getuid),
      geteuid: () => syscall(SYS.geteuid),
      getgid: () => syscall(SYS.getgid),
      getegid: () => syscall(SYS.getegid),
    },
  ),
  // crypto (#1367, lane:c: node/src/crypto over the shaved OpenSSL): its random bytes now, the
  // kernel's (getrandom, as OpenSSL's seed source is on Linux); the rest its load-time surface.
  crypto: Object.assign(
    surface("crypto", () => ({
      AESCipherJob: C(["run"]),
      kKeyVariantAES_CTR_128: 0,
      kKeyVariantAES_CTR_192: 1,
      kKeyVariantAES_CTR_256: 2,
      kKeyVariantAES_CBC_128: 3,
      kKeyVariantAES_CBC_192: 4,
      kKeyVariantAES_CBC_256: 5,
      kKeyVariantAES_GCM_128: 6,
      kKeyVariantAES_GCM_192: 7,
      kKeyVariantAES_GCM_256: 8,
      kKeyVariantAES_KW_128: 9,
      kKeyVariantAES_KW_192: 10,
      kKeyVariantAES_KW_256: 11,
      CipherBase: C([
        "init",
        "initiv",
        "update",
        "final",
        "setAutoPadding",
        "getAuthTag",
        "setAuthTag",
        "setAAD",
      ]),
      getSSLCiphers: F,
      getCiphers: F,
      publicEncrypt: F,
      privateDecrypt: F,
      privateEncrypt: F,
      publicDecrypt: F,
      getCipherInfo: F,
      kWebCryptoCipherEncrypt: 0,
      kWebCryptoCipherDecrypt: 1,
      DiffieHellman: C([
        "generateKeys",
        "computeSecret",
        "getPrime",
        "getGenerator",
        "getPublicKey",
        "getPrivateKey",
        "setPublicKey",
        "setPrivateKey",
      ]),
      DiffieHellmanGroup: C([
        "generateKeys",
        "computeSecret",
        "getPrime",
        "getGenerator",
        "getPublicKey",
        "getPrivateKey",
        "setPublicKey",
        "setPrivateKey",
      ]),
      statelessDH: F,
      DhKeyPairGenJob: C(["run"]),
      DHKeyExportJob: C(["run"]),
      DHBitsJob: C(["run"]),
      DsaKeyPairGenJob: C(["run"]),
      ECDH: C([
        "generateKeys",
        "computeSecret",
        "getPublicKey",
        "getPrivateKey",
        "setPublicKey",
        "setPrivateKey",
      ]),
      ECDHConvertKey: F,
      getCurves: F,
      ECDHBitsJob: C(["run"]),
      EcKeyPairGenJob: C(["run"]),
      ECKeyExportJob: C(["run"]),
      OPENSSL_EC_NAMED_CURVE: 1,
      OPENSSL_EC_EXPLICIT_CURVE: 0,
      Hash: C(["update", "digest"]),
      getHashes: F,
      getCachedAliases: F,
      oneShotDigest: F,
      HashJob: C(["run"]),
      internalVerifyIntegrity: F,
      HKDFJob: C(["run"]),
      Hmac: C(["init", "update", "digest"]),
      HmacJob: C(["run"]),
      NidKeyPairGenJob: C(["run"]),
      SecretKeyGenJob: C(["run"]),
      KeyObjectHandle: C([
        "init",
        "getSymmetricKeySize",
        "getAsymmetricKeyType",
        "checkEcKeyData",
        "export",
        "exportJwk",
        "initECRaw",
        "initEDRaw",
        "initJwk",
        "keyDetail",
        "equals",
      ]),
      kWebCryptoKeyFormatRaw: 0,
      kWebCryptoKeyFormatPKCS8: 1,
      kWebCryptoKeyFormatSPKI: 2,
      kWebCryptoKeyFormatJWK: 3,
      EVP_PKEY_ED25519: 1087,
      EVP_PKEY_ED448: 1088,
      EVP_PKEY_X25519: 1034,
      EVP_PKEY_X448: 1035,
      kKeyEncodingPKCS1: 0,
      kKeyEncodingPKCS8: 1,
      kKeyEncodingSPKI: 2,
      kKeyEncodingSEC1: 3,
      kKeyFormatDER: 0,
      kKeyFormatPEM: 1,
      kKeyFormatJWK: 2,
      kKeyTypeSecret: 0,
      kKeyTypePublic: 1,
      kKeyTypePrivate: 2,
      kSigEncDER: 0,
      kSigEncP1363: 1,
      // crypto_keys.cc's: the callback given the native class a KeyObject extends (its handle
      // kept by the JavaScript side), its classes returned.
      createNativeKeyObjectClass: (callback) => callback(class NativeKeyObject {}),
      PBKDF2Job: C(["run"]),
      RandomBytesJob: C(["run"]),
      RandomPrimeJob: C(["run"]),
      CheckPrimeJob: C(["run"]),
      RsaKeyPairGenJob: C(["run"]),
      RSAKeyExportJob: C(["run"]),
      RSACipherJob: C(["run"]),
      kKeyVariantRSA_SSA_PKCS1_v1_5: 0,
      kKeyVariantRSA_PSS: 1,
      kKeyVariantRSA_OAEP: 2,
      SecureContext: C([
        "init",
        "setKey",
        "setCert",
        "addCACert",
        "setAllowPartialTrustChain",
        "addCRL",
        "addRootCerts",
        "setCipherSuites",
        "setCiphers",
        "setSigalgs",
        "setECDHCurve",
        "setDHParam",
        "setMaxProto",
        "setMinProto",
        "getMaxProto",
        "getMinProto",
        "setOptions",
        "setSessionIdContext",
        "setSessionTimeout",
        "close",
        "loadPKCS12",
        "setTicketKeys",
        "enableTicketKeyCallback",
        "getTicketKeys",
        "getCertificate",
        "getIssuer",
        "setEngineKey",
        "setClientCertEngine",
      ]),
      getBundledRootCertificates: F,
      getSystemCACertificates: F,
      getExtraCACertificates: F,
      resetRootCertStore: F,
      getUserRootCertificates: F,
      startLoadingCertificatesOffThread: F,
      addBlockedSPKIForTesting: F,
      clearBlockedSPKIsForTesting: F,
      Sign: C(["init", "update", "sign"]),
      SignJob: C(["run"]),
      kSignJobModeSign: 0,
      kSignJobModeVerify: 1,
      RSA_PKCS1_PSS_PADDING: 6,
      certVerifySpkac: F,
      certExportPublicKey: F,
      certExportChallenge: F,
      timingSafeEqual: F,
      setEngine: F,
      getFipsCrypto: F,
      setFipsCrypto: F,
      testFipsCrypto: F,
      kCryptoJobAsync: 0,
      kCryptoJobSync: 1,
      secureBuffer: F,
      secureHeapUsed: F,
      getOpenSSLSecLevelCrypto: F,
      Verify: C(["init", "update", "verify"]),
      parseX509: F,
      X509_CHECK_FLAG_ALWAYS_CHECK_SUBJECT: 1,
      X509_CHECK_FLAG_NEVER_CHECK_SUBJECT: 32,
      X509_CHECK_FLAG_NO_WILDCARDS: 2,
      X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS: 4,
      X509_CHECK_FLAG_MULTI_LABEL_WILDCARDS: 8,
      X509_CHECK_FLAG_SINGLE_LABEL_SUBDOMAINS: 16,
      ScryptJob: C(["run"]),
    })),
    {
      // crypto_random.cc's job: `size` random bytes at `offset` in the buffer, at once (sync) or
      // with `ondone` called once the caller's code has run (async).
      RandomBytesJob: class RandomBytesJob {
        constructor(mode, buffer, offset, size) {
          this.mode = mode;
          this.bytes = ArrayBuffer.isView(buffer)
            ? new Uint8Array(buffer.buffer, buffer.byteOffset + offset, size)
            : new Uint8Array(buffer, offset, size);
        }
        run() {
          const err = randomFill(this.bytes);
          if (this.mode === 1) return [err, undefined];
          queueMicrotask(() =>
            err !== undefined ? this.ondone(err) : this.ondone(undefined, undefined),
          );
          return undefined;
        }
      },
      secureBuffer: (size) => new Uint8Array(size),
    },
  ),
  encoding_binding: surface("encoding_binding", () => ({
    encodeInto: F,
    encodeUtf8String: F,
    decodeUTF8: F,
    toASCII: F,
    toUnicode: F,
    decodeWindows1252: F,
    encodeIntoResults: new Uint32Array(2),
  })),
  fs_dir: surface("fs_dir", () => ({
    opendir: F,
    opendirSync: F,
    DirHandle: C(["read", "close"]),
  })),
  fs_event_wrap: surface("fs_event_wrap", () => ({
    FSEvent: C(["start"]),
  })),
  http_parser: surface("http_parser", () => ({
    HTTPParser: C([
      "close",
      "free",
      "remove",
      "execute",
      "finish",
      "initialize",
      "pause",
      "resume",
      "consume",
      "unconsume",
      "getCurrentBuffer",
    ]),
    ConnectionsList: C(["all", "idle", "active", "expired"]),
    methods: [
      "DELETE",
      "GET",
      "HEAD",
      "POST",
      "PUT",
      "CONNECT",
      "OPTIONS",
      "TRACE",
      "COPY",
      "LOCK",
      "MKCOL",
      "MOVE",
      "PROPFIND",
      "PROPPATCH",
      "SEARCH",
      "UNLOCK",
      "BIND",
      "REBIND",
      "UNBIND",
      "ACL",
      "REPORT",
      "MKACTIVITY",
      "CHECKOUT",
      "MERGE",
      "M-SEARCH",
      "NOTIFY",
      "SUBSCRIBE",
      "UNSUBSCRIBE",
      "PATCH",
      "PURGE",
      "MKCALENDAR",
      "LINK",
      "UNLINK",
      "SOURCE",
      "QUERY",
    ],
    allMethods: [
      "DELETE",
      "GET",
      "HEAD",
      "POST",
      "PUT",
      "CONNECT",
      "OPTIONS",
      "TRACE",
      "COPY",
      "LOCK",
      "MKCOL",
      "MOVE",
      "PROPFIND",
      "PROPPATCH",
      "SEARCH",
      "UNLOCK",
      "BIND",
      "REBIND",
      "UNBIND",
      "ACL",
      "REPORT",
      "MKACTIVITY",
      "CHECKOUT",
      "MERGE",
      "M-SEARCH",
      "NOTIFY",
      "SUBSCRIBE",
      "UNSUBSCRIBE",
      "PATCH",
      "PURGE",
      "MKCALENDAR",
      "LINK",
      "UNLINK",
      "SOURCE",
      "PRI",
      "DESCRIBE",
      "ANNOUNCE",
      "SETUP",
      "PLAY",
      "PAUSE",
      "TEARDOWN",
      "GET_PARAMETER",
      "SET_PARAMETER",
      "REDIRECT",
      "RECORD",
      "FLUSH",
      "QUERY",
    ],
  })),
  icu: surface("icu", () => ({
    getStringWidth: F,
    icuErrName: F,
    transcode: F,
    getConverter: F,
    decode: F,
    hasConverter: F,
  })),
  inspector: surface("inspector", () => ({
    consoleCall: F,
    setConsoleExtensionInstaller: F,
    callAndPauseOnStart: F,
    open: F,
    url: F,
    waitForDebugger: F,
    asyncTaskScheduled: F,
    asyncTaskCanceled: F,
    asyncTaskStarted: F,
    asyncTaskFinished: F,
    registerAsyncHook: F,
    isEnabled: F,
    emitProtocolEvent: F,
    setupNetworkTracking: F,
    putNetworkResource: F,
    console: {
      debug: F,
      error: F,
      info: F,
      log: F,
      warn: F,
      dir: F,
      dirxml: F,
      table: F,
      trace: F,
      group: F,
      groupCollapsed: F,
      groupEnd: F,
      clear: F,
      count: F,
      countReset: F,
      assert: F,
      profile: F,
      profileEnd: F,
      time: F,
      timeLog: F,
      timeEnd: F,
      timeStamp: F,
      context: F,
    },
    Connection: C(["dispatch", "disconnect"]),
    MainThreadConnection: C(["dispatch", "disconnect"]),
  })),
  js_stream: surface("js_stream", () => ({
    JSStream: C([
      "finishWrite",
      "finishShutdown",
      "readBuffer",
      "emitEOF",
      "readStart",
      "readStop",
      "shutdown",
      "useUserBuffer",
      "writev",
      "writeBuffer",
      "writeAsciiString",
      "writeUtf8String",
      "writeUcs2String",
      "writeLatin1String",
    ]),
  })),
  modules: surface("modules", () => ({
    ...modulesBinding,
    enableCompileCache: F,
    getCompileCacheDir: F,
    flushCompileCache: F,
    setLazyPathHelpers: F,
    compileCacheStatus: ["FAILED", "ENABLED", "ALREADY_ENABLED", "DISABLED"],
  })),
  // node_os.cc over libuv's Linux calls: uname, /proc and the user's passwd entry.
  os: Object.assign(
    surface("os", () => ({
      getHostname: F,
      getLoadAvg: F,
      getUptime: F,
      getTotalMem: F,
      getFreeMem: F,
      getCPUs: F,
      getInterfaceAddresses: F,
      getHomeDirectory: F,
      getUserInfo: F,
      setPriority: F,
      getPriority: F,
      getAvailableParallelism: F,
      getOSInformation: F,
      isBigEndian: false,
    })),
    {
      getOSInformation: () => {
        const u = uname() ?? ["Linux", "", "", "", ""];
        return [u[0], u[3], u[2], u[4]];
      },
      getHostname: (ctx) => {
        const u = uname();
        return u === undefined ? failed(ctx, "uv_os_gethostname", 38) : u[1];
      },
      getHomeDirectory: (ctx) => homeDirectory() ?? failed(ctx, "uv_os_homedir", 2),
      getUptime: (ctx) => {
        const text = readText("/proc/uptime");
        return text === undefined ? failed(ctx, "uv_uptime", 2) : Number.parseFloat(text);
      },
      getTotalMem: () => meminfo("MemTotal"),
      getFreeMem: () => meminfo("MemAvailable"),
      getLoadAvg: (out) => {
        const f = (readText("/proc/loadavg") ?? "0 0 0").split(" ");
        for (let i = 0; i < 3; i++) out[i] = Number.parseFloat(f[i] ?? "0");
      },
    },
  ),
  permission: surface("permission", () => ({
    has: F,
  })),
  pipe_wrap: surface("pipe_wrap", () => ({
    Pipe: C(["bind", "listen", "connect", "open", "fchmod"]),
    PipeConnectWrap: C([]),
    constants: {
      SOCKET: 0,
      SERVER: 1,
      IPC: 2,
      UV_READABLE: 1,
      UV_WRITABLE: 2,
    },
  })),
  process_wrap: surface("process_wrap", () => ({
    Process: C(["spawn", "kill"]),
  })),
  profiler: surface("profiler", () => ({
    setCoverageDirectory: F,
    setSourceMapCacheGetter: F,
    takeCoverage: F,
    stopCoverage: F,
    endCoverage: F,
  })),
  spawn_sync: surface("spawn_sync", () => ({
    spawn: F,
  })),
  stream_wrap: surface("stream_wrap", () => ({
    ShutdownWrap: C([]),
    WriteWrap: C([]),
    kReadBytesOrError: 0,
    kArrayBufferOffset: 1,
    kBytesWritten: 2,
    kLastWriteWasAsync: 3,
    streamBaseState: new Int32Array(4),
  })),
  tcp_wrap: surface("tcp_wrap", () => ({
    TCP: C([
      "open",
      "bind",
      "listen",
      "connect",
      "bind6",
      "connect6",
      "getsockname",
      "getpeername",
      "setNoDelay",
      "setKeepAlive",
      "reset",
    ]),
    TCPConnectWrap: C([]),
    constants: {
      SOCKET: 0,
      SERVER: 1,
      UV_TCP_IPV6ONLY: 1,
      UV_TCP_REUSEPORT: 2,
    },
  })),
  tls_wrap: surface("tls_wrap", () => ({
    wrap: F,
    HAVE_SSL_TRACE: 1,
    TLSWrap: C([
      "certCbDone",
      "destroySSL",
      "enableCertCb",
      "enableALPNCb",
      "endParser",
      "enableKeylogCallback",
      "enableSessionCallbacks",
      "enableTrace",
      "getServername",
      "loadSession",
      "newSessionDone",
      "receive",
      "renegotiate",
      "requestOCSP",
      "setALPNProtocols",
      "setKeyCert",
      "setOCSPResponse",
      "setServername",
      "setSession",
      "setVerifyMode",
      "start",
      "writesIssuedByPrevListenerDone",
      "exportKeyingMaterial",
      "isSessionReused",
      "getALPNNegotiatedProtocol",
      "getCertificate",
      "getX509Certificate",
      "getCipher",
      "getEphemeralKeyInfo",
      "getFinished",
      "getPeerCertificate",
      "getPeerX509Certificate",
      "getPeerFinished",
      "getProtocol",
      "getSession",
      "getSharedSigalgs",
      "getTLSTicket",
      "verifyError",
      "setMaxSendFragment",
      "enablePskCallback",
      "setPskIdentityHint",
      "readStart",
      "readStop",
      "shutdown",
      "useUserBuffer",
      "writev",
      "writeBuffer",
      "writeAsciiString",
      "writeUtf8String",
      "writeUcs2String",
      "writeLatin1String",
    ]),
  })),
  tty_wrap: surface("tty_wrap", () => ({
    isTTY: F,
    TTY: C(["getWindowSize", "setRawMode"]),
  })),
  udp_wrap: surface("udp_wrap", () => ({
    UDP: C([
      "recvStart",
      "recvStop",
      "open",
      "bind",
      "connect",
      "send",
      "bind6",
      "connect6",
      "send6",
      "disconnect",
      "getpeername",
      "getsockname",
      "addMembership",
      "dropMembership",
      "addSourceSpecificMembership",
      "dropSourceSpecificMembership",
      "setMulticastInterface",
      "setMulticastTTL",
      "setMulticastLoopback",
      "setBroadcast",
      "setTTL",
      "bufferSize",
      "getSendQueueSize",
      "getSendQueueCount",
    ]),
    SendWrap: C([]),
    constants: {
      UV_UDP_IPV6ONLY: 1,
      UV_UDP_REUSEADDR: 4,
      UV_UDP_REUSEPORT: 64,
    },
  })),
  // uv: libuv's error names and messages (its constants as Node's).
  uv: Object.assign(
    surface("uv", () => ({
      errname: F,
      UV_E2BIG: -7,
      UV_EACCES: -13,
      UV_EADDRINUSE: -98,
      UV_EADDRNOTAVAIL: -99,
      UV_EAFNOSUPPORT: -97,
      UV_EAGAIN: -11,
      UV_EAI_ADDRFAMILY: -3000,
      UV_EAI_AGAIN: -3001,
      UV_EAI_BADFLAGS: -3002,
      UV_EAI_BADHINTS: -3013,
      UV_EAI_CANCELED: -3003,
      UV_EAI_FAIL: -3004,
      UV_EAI_FAMILY: -3005,
      UV_EAI_MEMORY: -3006,
      UV_EAI_NODATA: -3007,
      UV_EAI_NONAME: -3008,
      UV_EAI_OVERFLOW: -3009,
      UV_EAI_PROTOCOL: -3014,
      UV_EAI_SERVICE: -3010,
      UV_EAI_SOCKTYPE: -3011,
      UV_EALREADY: -114,
      UV_EBADF: -9,
      UV_EBUSY: -16,
      UV_ECANCELED: -125,
      UV_ECHARSET: -4080,
      UV_ECONNABORTED: -103,
      UV_ECONNREFUSED: -111,
      UV_ECONNRESET: -104,
      UV_EDESTADDRREQ: -89,
      UV_EEXIST: -17,
      UV_EFAULT: -14,
      UV_EFBIG: -27,
      UV_EHOSTUNREACH: -113,
      UV_EINTR: -4,
      UV_EINVAL: -22,
      UV_EIO: -5,
      UV_EISCONN: -106,
      UV_EISDIR: -21,
      UV_ELOOP: -40,
      UV_EMFILE: -24,
      UV_EMSGSIZE: -90,
      UV_ENAMETOOLONG: -36,
      UV_ENETDOWN: -100,
      UV_ENETUNREACH: -101,
      UV_ENFILE: -23,
      UV_ENOBUFS: -105,
      UV_ENODEV: -19,
      UV_ENOENT: -2,
      UV_ENOMEM: -12,
      UV_ENONET: -64,
      UV_ENOPROTOOPT: -92,
      UV_ENOSPC: -28,
      UV_ENOSYS: -38,
      UV_ENOTCONN: -107,
      UV_ENOTDIR: -20,
      UV_ENOTEMPTY: -39,
      UV_ENOTSOCK: -88,
      UV_ENOTSUP: -95,
      UV_EOVERFLOW: -75,
      UV_EPERM: -1,
      UV_EPIPE: -32,
      UV_EPROTO: -71,
      UV_EPROTONOSUPPORT: -93,
      UV_EPROTOTYPE: -91,
      UV_ERANGE: -34,
      UV_EROFS: -30,
      UV_ESHUTDOWN: -108,
      UV_ESPIPE: -29,
      UV_ESRCH: -3,
      UV_ETIMEDOUT: -110,
      UV_ETXTBSY: -26,
      UV_EXDEV: -18,
      UV_UNKNOWN: -4094,
      UV_EOF: -4095,
      UV_ENXIO: -6,
      UV_EMLINK: -31,
      UV_EHOSTDOWN: -112,
      UV_EREMOTEIO: -121,
      UV_ENOTTY: -25,
      UV_EFTYPE: -4028,
      UV_EILSEQ: -84,
      UV_ESOCKTNOSUPPORT: -94,
      UV_ENODATA: -61,
      UV_EUNATCH: -49,
      UV_ENOEXEC: -8,
      getErrorMap: F,
      getErrorMessage: F,
    })),
    {
      errname: (errno) => uvErrors.get(errno)?.[0] ?? `Unknown system error ${errno}`,
      getErrorMap: () => new Map(uvErrors),
    },
  ),
  zlib: surface("zlib", () => ({
    Zlib: C(["write", "writeSync", "close", "init", "params", "reset"]),
    BrotliEncoder: C(["write", "writeSync", "close", "init", "params", "reset"]),
    BrotliDecoder: C(["write", "writeSync", "close", "init", "params", "reset"]),
    ZstdCompress: C(["write", "writeSync", "close", "init", "params", "reset"]),
    ZstdDecompress: C(["write", "writeSync", "close", "init", "params", "reset"]),
    crc32: F,
    ZLIB_VERSION: "1.3.1",
  })),
};
// Each binding with the members it does not give yet as their surfaces (those it gives, and the
// runtime's, before them).
for (const [name, build] of Object.entries(MISSING))
  module.exports[name] = Object.assign(surface(name, build), module.exports[name]);
