// SPDX-License-Identifier: Apache-2.0
// Solutions written from each fit task's spec alone, without the module (node's zlib for CRC-32, Buffer
// for base64): every case must pass, or the spec does not say enough.
//   node bench/B28-held-out-4/harness/spec-check.mjs
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { crc32 } from "node:zlib";

const S = {
  "crc32-latin1": (s) => crc32(Buffer.from(s, "latin1")),
  fnv1a32: (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  },
  "base64url-utf8": (s) =>
    Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
  "uuid-v1-to-v6": (u) => {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(u) &&
      !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(u) &&
      !/^f{8}-f{4}-f{4}-f{4}-f{12}$/i.test(u)
    )
      throw new Error("bad");
    const h = u.toLowerCase();
    const ts = h.slice(15, 18) + h.slice(9, 13) + h.slice(0, 8);
    return `${ts.slice(0, 8)}-${ts.slice(8, 12)}-6${ts.slice(12)}-${h.slice(19)}`;
  },
  "duration-to-ms": (s) => {
    const m = /^(-?\d*\.?\d+) *([a-z]*)$/i.exec(s);
    const n = Number.parseFloat(m[1]);
    const u = m[2].toLowerCase();
    const U = {
      "": 1,
      ms: 1,
      msec: 1,
      msecs: 1,
      millisecond: 1,
      milliseconds: 1,
      s: 1e3,
      sec: 1e3,
      secs: 1e3,
      second: 1e3,
      seconds: 1e3,
      m: 6e4,
      min: 6e4,
      mins: 6e4,
      minute: 6e4,
      minutes: 6e4,
      h: 36e5,
      hr: 36e5,
      hrs: 36e5,
      hour: 36e5,
      hours: 36e5,
      d: 864e5,
      day: 864e5,
      days: 864e5,
      w: 6048e5,
      wk: 6048e5,
      wks: 6048e5,
      week: 6048e5,
      weeks: 6048e5,
      y: 864e5 * 365.25,
      yr: 864e5 * 365.25,
      yrs: 864e5 * 365.25,
      year: 864e5 * 365.25,
      years: 864e5 * 365.25,
    };
    return u === "w" || u.startsWith("w") ? n * 864e5 * 7 : n * U[u];
  },
  "ms-to-parts": (ms) => ({
    days: Math.floor(ms / 864e5),
    hours: Math.floor(ms / 36e5) % 24,
    minutes: Math.floor(ms / 6e4) % 60,
    seconds: Math.floor(ms / 1e3) % 60,
    milliseconds: ms % 1000,
    microseconds: 0,
    nanoseconds: 0,
  }),
  "clock-duration": (ms) => {
    const a = Math.trunc(Math.abs(ms));
    const s = ms <= -1000 ? "-" : "";
    const d = Math.floor(a / 864e5);
    const h = Math.floor(a / 36e5) % 24;
    const m = Math.floor(a / 6e4) % 60;
    const x = Math.floor(a / 1e3) % 60;
    const p = (v) => String(v).padStart(2, "0");
    return d
      ? `${s}${d}:${p(h)}:${p(m)}:${p(x)}`
      : h
        ? `${s}${h}:${p(m)}:${p(x)}`
        : `${s}${m}:${p(x)}`;
  },
};
const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
let bad = 0;
let n = 0;
for (const t of tasks.filter((x) => x.class === "fit")) {
  for (const c of t.cases) {
    n++;
    let got;
    let threw = false;
    try {
      got = S[t.id](...c.args);
    } catch {
      threw = true;
    }
    const ok = c.throws ? threw : !threw && isDeepStrictEqual(got, c.returns);
    if (!ok) {
      bad++;
      console.log(`DIFFERS ${t.id} ${JSON.stringify(c)}: ${threw ? "threw" : JSON.stringify(got)}`);
    }
  }
}
console.log(`${n - bad} of ${n} cases pass from the specs alone`);
process.exit(bad ? 1 : 0);
