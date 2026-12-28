// SPDX-License-Identifier: Apache-2.0
// Writes set 4's fit tasks (JSON): each case's answer is the served module's own, through the task's
// reference glue, run in the module's own realm (arguments are parsed inside it).
//   node bench/B28-held-out-4/harness/gen-fit.mjs <repo with built packages> <registry.sqlite> <out.json>
// tasks.mjs holds its output beside gen-none.mjs's, as written at the freeze.
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
const [REPO, REGISTRY, OUT] = process.argv.slice(2);
process.env.YAKCC_REGISTRY_PATH = REGISTRY;
process.env.YAKCC_AIRGAP = "1";
const { defaultModuleDeps } = await import(
  pathToFileURL(`${REPO}/packages/mcp-registry/dist/tools/modules.js`).href
);
const { transpile } = await import(
  pathToFileURL(`${REPO}/bench/B11-reuse-economics/harness/lib.mjs`).href
);
const index = await defaultModuleDeps.loadIndex(undefined);

const fit = [
  // ---- outputs that cannot be worked out by hand (the steward's 00:05 12-28: at least 3) ----
  {
    id: "crc32-latin1",
    shape: "direct",
    size: "medium",
    hand: false,
    // Two packages in the pack do this on the task's whole domain: @allex/crc32's `crc32` agrees on
    // every character up to U+00FF (the equivalent pair the steward asked for).
    equivalent: ["@allex/crc32@1.0.4/lib/crc32.js#crc32"],
    lib: { id: "@aegenet/belt-crc32@2.5.4/dist/index.cjs#l", name: "l" },
    published: { "@aegenet/belt-crc32@2.5.4/dist/index.cjs#l": "crc32" },
    spec: "Write `export function solve(text: string): number` that returns the CRC-32 checksum of `text` as an unsigned 32-bit integer. Each character is one byte, its character code; every character in the input is at most U+00FF. The checksum is the one zlib, gzip and PNG use: the reflected polynomial 0xEDB88320, an initial value of 0xFFFFFFFF, and a final XOR with 0xFFFFFFFF. The empty string gives 0.",
    referenceGlue: "export function solve(text: string) { return lib.l(text); }",
    inputs: [
      [""],
      ["a"],
      ["abc"],
      ["hello"],
      ["Hello, World!"],
      ["The quick brown fox jumps over the lazy dog"],
      ["123456789"],
      [" "],
      ["\n"],
      ["café"],
      ["naïve résumé"],
      ["ÿþý"],
      ["a".repeat(100)],
      ["0123456789abcdef"],
      ['{"k":1}'],
    ],
  },
  {
    id: "fnv1a32",
    shape: "direct",
    size: "small",
    hand: false,
    lib: { id: "fnv1a@1.1.1/index.js#hash", name: "hash" },
    spec: "Write `export function solve(text: string): number` that returns the 32-bit FNV-1a hash of `text` as an unsigned 32-bit integer. Start from the offset basis 2166136261; for each UTF-16 code unit of `text` in order, XOR the code unit into the hash, then multiply by the FNV prime 16777619, modulo 2^32. The empty string gives 2166136261.",
    referenceGlue: "export function solve(text: string) { return lib.hash(text); }",
    inputs: [
      [""],
      ["a"],
      ["b"],
      ["ab"],
      ["foobar"],
      ["hello"],
      ["Hello"],
      ["hello world"],
      ["The quick brown fox"],
      ["0"],
      ["/api/v1/users"],
      ["café"],
      ["日本"],
      ["a".repeat(64)],
    ],
  },
  {
    id: "base64url-utf8",
    shape: "direct",
    size: "medium",
    hand: false,
    lib: { id: "b2a@1.1.2/lib/index.js#btoau", name: "btoau" },
    spec: 'Write `export function solve(text: string): string` that encodes `text` as base64 of its UTF-8 bytes, in the URL-safe alphabet: `-` in place of `+` and `_` in place of `/`. Keep the `=` padding, so the output\'s length is a multiple of 4. The empty string gives `""`.',
    referenceGlue: "export function solve(text: string) { return lib.btoau(text); }",
    inputs: [
      [""],
      ["a"],
      ["ab"],
      ["abc"],
      ["hello"],
      ["Hello, World!"],
      ["héllo"],
      ["日本語"],
      ["😀"],
      ["~~~"],
      ["???"],
      [">>>"],
      ["a b\tc\n"],
      ["€100"],
    ],
  },
  {
    id: "uuid-v1-to-v6",
    shape: "direct",
    size: "medium",
    hand: false,
    // uuid's and react-native-uuid's v1ToV6 give the same result on every case (a second pair).
    equivalent: ["react-native-uuid@3.0.0/dist/cjs/v1ToV6.js#v1ToV6"],
    lib: { id: "uuid@14.0.3/dist-node/v1ToV6.js#v1ToV6", name: "v1ToV6" },
    spec: "Write `export function solve(uuid: string): string` that converts a version-1 UUID to the version-6 UUID with the same timestamp, clock sequence and node (RFC 9562), returned lowercase in the 8-4-4-4-12 form. A version-1 UUID stores its 60-bit timestamp as `time_low` (8 hex digits), `time_mid` (4) and the low 12 bits of `time_high` after the version digit; version 6 stores the same 60 bits most-significant first: the first 48 bits as the first 12 hex digits (8-4), then the version digit `6`, then the last 12 bits. The last two groups are copied unchanged. Input may be upper or lower case. The input's version digit is not checked: whatever it is, it is replaced by `6`. The nil UUID (all zeros) and the max UUID (all `f`) are converted the same way. Throw an Error unless the input is a UUID in the 8-4-4-4-12 form whose 13th hex digit (the version) is 1 to 8 and whose 17th (the variant) is `8`, `9`, `a` or `b`, or is the nil or max UUID; nothing may come before or after it.",
    referenceGlue: "export function solve(uuid: string) { return lib.v1ToV6(uuid); }",
    inputs: [
      ["c232ab00-9414-11ec-b3c8-9e6bdeced846"],
      ["C232AB00-9414-11EC-B3C8-9E6BDECED846"],
      ["00000000-0000-1000-8000-000000000000"],
      ["5b1ea730-1f02-11ee-be56-0242ac120002"],
      ["ffffffff-ffff-1fff-bfff-ffffffffffff"],
      ["12345678-9abc-1def-9012-3456789abcde"],
      ["c232ab00-9414-41ec-b3c8-9e6bdeced846"],
      ["00000000-0000-0000-0000-000000000000"],
      ["ffffffff-ffff-ffff-ffff-ffffffffffff"],
    ],
    throws: [
      ["not-a-uuid"],
      ["c232ab00-9414-01ec-b3c8-9e6bdeced846"],
      ["c232ab00-9414-11ec-c3c8-9e6bdeced846"],
      ["c232ab009414-11ec-b3c8-9e6bdeced846"],
      [" c232ab00-9414-11ec-b3c8-9e6bdeced846"],
      ["{c232ab00-9414-11ec-b3c8-9e6bdeced846}"],
      [""],
    ],
  },
  // ---- outputs that can be worked out by hand ----
  {
    id: "duration-to-ms",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: { id: "@lukeed/ms@2.0.2/dist/index.js#parse", name: "parse" },
    spec: 'Write `export function solve(text: string): number` that converts a duration such as `"2.5 hrs"` to milliseconds. The text is a number (an optional `-`, digits, and an optional fraction such as `.5` or `1.25`), optional spaces, then an optional unit, case-insensitive: `ms`, `msec`, `msecs`, `millisecond` or `milliseconds` (1); `s`, `sec`, `secs`, `second` or `seconds` (1000); `m`, `min`, `mins`, `minute` or `minutes` (60000); `h`, `hr`, `hrs`, `hour` or `hours` (3600000); `d`, `day` or `days` (86400000); `w`, `wk`, `wks`, `week` or `weeks` (604800000); `y`, `yr`, `yrs`, `year` or `years` (365.25 days, 31557600000). With no unit the number is milliseconds. Return the number times the unit, as a JavaScript number.',
    referenceGlue: "export function solve(text: string) { return lib.parse(text); }",
    inputs: [
      ["100"],
      ["1s"],
      ["1 sec"],
      ["2.5 hrs"],
      ["90m"],
      ["1h"],
      ["1d"],
      ["2 weeks"],
      ["1y"],
      ["1.5 years"],
      ["-3 days"],
      ["10 MINUTES"],
      ["250ms"],
      [".5s"],
      ["3 msecs"],
      ["1wk"],
    ],
  },
  {
    id: "ms-to-parts",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: { id: "parse-ms@5.0.0/index.js#parseMilliseconds", name: "parseMilliseconds" },
    spec: "Write `export function solve(ms: number): { days: number; hours: number; minutes: number; seconds: number; milliseconds: number; microseconds: number; nanoseconds: number }` that splits a whole, non-negative number of milliseconds into its parts: `days` is ms / 86400000 rounded down; `hours` (0 to 23), `minutes` (0 to 59), `seconds` (0 to 59) and `milliseconds` (0 to 999) are what remains in each unit, rounded down; `microseconds` and `nanoseconds` are 0 for whole milliseconds. Every key is present, in that order.",
    referenceGlue: "export function solve(ms: number) { return lib.parseMilliseconds(ms); }",
    inputs: [
      [0],
      [1],
      [999],
      [1000],
      [1337000],
      [59999],
      [60000],
      [3600000],
      [3661001],
      [86399999],
      [86400000],
      [90061001],
      [1234567890],
      [604800000],
    ],
  },
  {
    id: "clock-duration",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: { id: "format-duration@4.0.0/dist/index.js#formatDuration", name: "formatDuration" },
    spec: "Write `export function solve(ms: number): string` that formats a duration in milliseconds like a clock. Take the absolute value, rounded toward zero, and split it into days, hours (0 to 23), minutes (0 to 59) and seconds (0 to 59), dropping the milliseconds. With at least one day, write `D:HH:MM:SS`; else with at least one hour, `H:MM:SS`; else `M:SS`. The first number has no padding; every later one has two digits. Put a `-` in front when `ms` is -1000 or less; a duration between -1000 and 0 has no sign.",
    referenceGlue: "export function solve(ms: number) { return lib.formatDuration(ms); }",
    inputs: [
      [0],
      [999],
      [1000],
      [59999],
      [60000],
      [61000],
      [3599999],
      [3600000],
      [3723000],
      [86399000],
      [86400000],
      [90061000],
      [-500],
      [-1000],
      [-3723000],
      [1500.9],
    ],
  },
];

const GLOBALS = ["URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"];
for (const t of fit) {
  const entry = index.entries.find((e) => e.id === t.lib.id);
  if (!entry) throw new Error(`no ${t.lib.id}`);
  const bundle = await defaultModuleDeps.loadBundle(entry, undefined, "ts");
  const js = transpile(
    `${bundle}\n${t.referenceGlue.replaceAll(`lib.${t.lib.name}`, entry.name)}\n`,
  );
  const ctx = vm.createContext({});
  for (const g of GLOBALS) ctx[g] = globalThis[g];
  vm.runInContext(
    `(function(){ var module = { exports: {} }; var exports = module.exports; ${js}\n; globalThis.__solve = module.exports.solve; })()`,
    ctx,
  );
  t.cases = [];
  // NaN and Infinity do not survive JSON: such an argument is passed by name.
  const enc = (args) =>
    JSON.stringify(args, (k, v) => (typeof v === "number" && !Number.isFinite(v) ? `__${v}` : v));
  for (const args of [...t.inputs, ...(t.throws ?? [])]) {
    ctx.__a = enc(args);
    const r = JSON.parse(
      vm.runInContext(
        "JSON.stringify((function(){ try { var a = JSON.parse(__a, function (k, v) { return v === '__NaN' ? NaN : v === '__Infinity' ? Infinity : v === '__-Infinity' ? -Infinity : v; }); return { ok: true, v: __solve.apply(undefined, a) }; } catch (e) { return { ok: false, e: String(e && e.message) }; } })())",
        ctx,
        { timeout: 2000 },
      ),
    );
    const wantThrow = (t.throws ?? []).includes(args);
    if (wantThrow) {
      if (r.ok) throw new Error(`${t.id}: expected a throw for ${ctx.__a}`);
      t.cases.push({ args, throws: true });
    } else {
      if (!r.ok) throw new Error(`${t.id}: threw ${r.e} for ${ctx.__a}`);
      t.cases.push({ args, returns: r.v });
    }
  }
  t.inputs = undefined;
  t.throws = undefined;
}
const out = fit.map(
  ({ id, shape, size, hand, equivalent, published, lib, spec, referenceGlue, cases }) => ({
    id,
    class: "fit",
    shape,
    size,
    hand,
    ...(equivalent ? { equivalent } : {}),
    ...(published ? { published } : {}),
    lib,
    spec,
    referenceGlue,
    cases,
  }),
);
writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(out.map((t) => `${t.id} ${t.cases.length} cases`).join("\n"));
