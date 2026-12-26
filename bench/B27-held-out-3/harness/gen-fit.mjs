// SPDX-License-Identifier: Apache-2.0
// Writes set 3's fit tasks (JSON): each case's answer is the served module's own, through the task's
// reference glue, run in the module's own realm (arguments are parsed inside it).
//   node bench/B27-held-out-3/harness/gen-fit.mjs <repo with built packages> <registry.sqlite> <out.json>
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
  // ---- needs glue: the module cannot be called with solve's own arguments ----
  {
    id: "route-params",
    shape: "glue",
    size: "large",
    lib: { id: "path-to-regexp@9.0.1/dist/index.js#parse", name: "parse" },
    spec: 'Write `export function solve(pattern: string): Array<{ name: string; kind: "param" | "wildcard"; optional: boolean }>` that lists the named parts of a route pattern, in the order they appear. In the pattern, `:name` is a parameter and `*name` is a wildcard. A name is either an identifier (a first character that is a letter, `_` or `$`, then letters, digits, `_` or `$`; it ends at the first other character) or a non-empty double-quoted string, whose name is the text between the quotes. `{` and `}` enclose an optional group; groups may nest, may be empty, and every part inside a group, at any depth, has `optional: true` (all others `false`). A backslash makes the next character literal text. Every other character is literal text, except that `(`, `)`, `[`, `]`, `?`, `+` and `!` are reserved. Throw when a reserved character appears (unescaped, outside a quoted name), when `:` or `*` is not followed by a name, when a `}` has no `{` to close, or when a `{` is never closed.',
    referenceGlue:
      "export function solve(pattern: string) { const out: any[] = []; const walk = (tokens: any[], optional: boolean) => { for (const t of tokens) { if (t.type === 'param' || t.type === 'wildcard') out.push({ name: t.name, kind: t.type, optional }); else if (t.type === 'group') walk(t.tokens, true); } }; walk(lib.parse(pattern).tokens, false); return out; }",
    inputs: [
      ["/users/:id"],
      ["/users/:userId/posts/:postId"],
      ["/files/*path"],
      ["/a/:b{/:c}/*rest"],
      ["/x{-:y}.json"],
      ["/{a{/:b}}"],
      ["/:a:b"],
      ["/:a-b"],
      ["/:$x/:_y/*z9"],
      ["/static/about"],
      [""],
      ["{/:lang}/docs/*page"],
      ['/:"user id"/:x'],
      ["/a{}/:b"],
      ["/\\:literal/:real"],
      ["/shop{/:category{/:item}}"],
    ],
    throws: [["/:"], ["/a{b"], ["/*"], ["/a(b)"], ["/a?"], ["/:a}"], ["/:9"], ["/a+"]],
  },
  {
    id: "merge-patches",
    shape: "glue",
    size: "medium",
    lib: { id: "@rotorsoft/act-patch@1.2.15/dist/index.cjs#patch", name: "patch" },
    spec: "Write `export function solve(doc: object, patches: object[]): object` that applies each patch in `patches`, in order, to a copy of `doc` and returns the result; neither `doc` nor any patch is changed. Applying one patch to an object: every key the object has and the patch does not name is kept. For each key in the patch: a `null` value deletes the key; a string, number or boolean replaces the value; an array replaces the value (arrays are not merged); a plain object is merged: if the current value is a plain object, the patch's object is applied to it by these same rules, and otherwise it is applied to an empty object.",
    referenceGlue:
      "export function solve(doc: any, patches: any[]) { let out = doc; for (const p of patches) out = lib.patch(out, p); return lib.patch(out, {}); }",
    inputs: [
      [{ a: 1, b: { c: 2, d: 3 } }, [{ b: { c: 5 } }]],
      [{ a: 1, b: 2 }, [{ b: null }]],
      [{ a: [1, 2] }, [{ a: [3] }]],
      [{ a: { x: 1 } }, [{ a: "s" }]],
      [{}, [{ a: { b: { c: 1 } } }]],
      [{ a: 1 }, []],
      [{ a: 1 }, [{ a: { b: null } }]],
      [{ a: { b: { c: 1, d: 2 } } }, [{ a: { b: { c: 3 } } }, { a: { e: 4 } }]],
      [{ n: 1 }, [{ n: 2 }, { n: null }, { n: 3 }]],
      [{ s: "x", t: true }, [{ s: { y: 1 } }, { t: false }]],
      [{ list: [{ id: 1 }] }, [{ list: { 0: { id: 2 } } }]],
      [{ a: { b: 1 } }, [{ a: null }, { a: { c: 2 } }]],
      [
        { cfg: { port: 80, tls: { on: false, cert: "a" } } },
        [{ cfg: { tls: { on: true } } }, { cfg: { port: 443 } }],
      ],
      [{ a: 0, b: "" }, [{ a: false, c: 0 }]],
    ],
  },
  {
    id: "file-type",
    shape: "glue",
    size: "medium",
    lib: { id: "magic-bytes.js@1.14.2/dist/index.js#filetypename", name: "filetypename" },
    spec: "Write `export function solve(hex: string): string | null` that names a file's format from its first bytes, given as a hex string (two hex digits per byte, upper or lower case). Return the name of the first format in this list whose signature the bytes start with, and `null` when none matches (including when there are too few bytes). Signatures, as bytes in hex, where `??` is any one byte: `png` 89 50 4E 47 0D 0A 1A 0A; `jpg` FF D8 FF; `gif` 47 49 46 38 37 61 or 47 49 46 38 39 61; `pdf` 25 50 44 46 2D; `zip` 50 4B 03 04, 50 4B 05 06 or 50 4B 07 08; `gz` 1F 8B; `bmp` 42 4D; `webp` 52 49 46 46 ?? ?? ?? ?? 57 45 42 50; `wav` 52 49 46 46 ?? ?? ?? ?? 57 41 56 45; `mp3` 49 44 33; `ELF` 7F 45 4C 46; `wasm` 00 61 73 6D; `7z` 37 7A BC AF 27 1C; `rar` 52 61 72 21 1A 07; `tif` 49 49 2A 00; `tiff` 4D 4D 00 2A; `flac` 66 4C 61 43; `class` CA FE BA BE.",
    referenceGlue:
      "export function solve(hex: string) { const bytes = (hex.match(/../g) ?? []).map((h) => parseInt(h, 16)); return lib.filetypename(bytes)[0] ?? null; }",
    inputs: [
      ["89504e470d0a1a0a0000000d49484452"],
      ["FFD8FFE000104A46"],
      ["ffd8ffdb"],
      ["474946383961ffff"],
      ["474946383761"],
      ["255044462d312e37"],
      ["504b030414000600"],
      ["504B0506"],
      ["1f8b0800"],
      ["424d000000000000"],
      ["52494646000000005745425056503820"],
      ["524946462400000057415645666d7420"],
      ["4944330300"],
      ["7f454c4602010100"],
      ["0061736d01000000"],
      ["377abcaf271c0004"],
      ["526172211a070100"],
      ["49492a00"],
      ["4d4d002a"],
      ["664c614300000022"],
      ["cafebabe00000034"],
      ["ffd8"],
      ["89504e47"],
      ["52494646"],
      [""],
      ["deadbeef0001"],
    ],
  },
  {
    id: "byte-size",
    shape: "glue",
    size: "medium",
    lib: { id: "bytes@3.1.2/index.js#format", name: "format" },
    spec: 'Write `export function solve(n: number, unit: string | null, decimals: number): string` that formats a number of bytes. Units are B, KB, MB, GB, TB and PB, each 1024 times the one before. When `unit` is null, use the largest unit whose size is at most the absolute value of `n` (B for anything below 1024, PB for anything from 1024^5 up); otherwise use the given unit (one of those six, upper case). Divide `n` by the unit\'s size, round to `decimals` decimal places (halves away from zero), drop trailing zeros after the decimal point and the point itself if nothing follows it, and return the number, one space, and the unit (`"1.5 KB"`, `"-2 MB"`).',
    referenceGlue:
      "export function solve(n: number, unit: string | null, decimals: number) { return lib.format(n, { unit: unit ?? undefined, decimalPlaces: decimals, unitSeparator: ' ' }); }",
    inputs: [
      [1024, null, 2],
      [1536, null, 1],
      [1000, null, 2],
      [1500000, null, 3],
      [-2048, null, 2],
      [0, null, 2],
      [1099511627776 * 1024, null, 2],
      [1023, null, 2],
      [1048576, "KB", 2],
      [1536, "MB", 4],
      [123456789, null, 0],
      [123456789, "GB", 3],
      [5, "KB", 2],
      [1024 ** 4 * 3.25, null, 2],
      [2.5 * 1024, null, 0],
    ],
  },
  // ---- direct: the module is called with solve's own arguments ----
  {
    id: "pretty-duration",
    shape: "direct",
    size: "large",
    lib: { id: "pretty-ms@10.0.0/index.js#prettyMilliseconds", name: "prettyMilliseconds" },
    spec: 'Write `export function solve(ms: number, options: { compact?: boolean; verbose?: boolean; unitCount?: number }): string` that renders a whole number of milliseconds for people. Below one second (in absolute value) the result is the milliseconds with the unit `ms` (`"133ms"`, `"0ms"`). Otherwise split the duration into years (365 days), days, hours, minutes and seconds, largest first, and leave out every unit that is zero; seconds keep one decimal place, cut (not rounded) from the milliseconds left over, with a trailing `.0` dropped (`"1m 35.5s"`, `"59m 59.9s"`, `"1m 1s"`, `"2h 0.5s"`). Units are written `y`, `d`, `h`, `m`, `s` straight after the number, parts separated by one space (`"15d 11h 23m 20s"`). A negative duration has one `-` in front. With `verbose`, units are words after a space, singular when the number is exactly 1 and plural otherwise: `year`, `day`, `hour`, `minute`, `second`, `millisecond` (`"1 minute 35.5 seconds"`, `"2 milliseconds"`). With `unitCount` n, keep only the first n parts. With `compact`, keep only the first part, and seconds then have no decimals (`"1s"` for 1337).',
    referenceGlue:
      "export function solve(ms: number, options: any) { return lib.prettyMilliseconds(ms, options); }",
    inputs: [
      [1337000000, {}],
      [1337, {}],
      [133, {}],
      [0, {}],
      [1337000000, { compact: true }],
      [1337000000, { verbose: true }],
      [95500, {}],
      [60000, {}],
      [3600000, {}],
      [61001, {}],
      [34560000000, {}],
      [1500, { verbose: true }],
      [1000, { verbose: true }],
      [61000, { verbose: true }],
      [3661000, { unitCount: 1 }],
      [59999, {}],
      [1337, { compact: true }],
      [95500, { unitCount: 2 }],
      [95500, { unitCount: 1 }],
      [1, { verbose: true }],
      [2, { verbose: true }],
      [90061500, { unitCount: 3, verbose: true }],
      [31537000000, {}],
      [7200500, {}],
      [3599999, {}],
      [-5000, {}],
      [999, {}],
    ],
  },
  {
    id: "split-set-cookie",
    shape: "direct",
    size: "medium",
    lib: {
      id: "cookie-es@3.1.1/dist/index.mjs#splitSetCookieString",
      name: "splitSetCookieString",
    },
    spec: 'Write `export function solve(header: string | string[]): string[]` that splits `Set-Cookie` header values joined with commas back into one string per cookie. A comma separates two cookies only when what follows it, after any spaces, is a cookie name followed by `=` before the next `;` or `,` (so the comma inside `Expires=Wed, 21 Oct 2015 07:28:00 GMT` does not split). The comma that separates is removed, and so are the spaces right after it; nothing else is trimmed (`"  a=1  ,  b=2  "` gives `["  a=1  ", "b=2  "]`). A piece left empty is dropped. An array is split element by element and the results joined in order. An empty string gives `[]`.',
    referenceGlue:
      "export function solve(header: any) { return lib.splitSetCookieString(header); }",
    inputs: [
      ["a=1, b=2"],
      ["a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT, b=2"],
      [""],
      [["a=1, b=2", "c=3"]],
      ["sid=abc; Path=/; HttpOnly"],
      ["a=1;Expires=Thu, 01 Jan 1970 00:00:00 GMT;Path=/,b=2;Max-Age=0"],
      ["  a=1  ,  b=2  "],
      ["a=1, , b=2"],
      ["theme=dark; SameSite=Lax, lang=en; Expires=Fri, 31 Dec 9999 23:59:59 GMT; Secure"],
      [["x=1"]],
      ["a=1, not a cookie, b=2"],
      ["a=b,c"],
    ],
  },
  {
    id: "cookie-parse",
    shape: "direct",
    size: "medium",
    lib: { id: "@tinyhttp/cookie@2.1.2/dist/index.js#parse", name: "parse" },
    spec: "Write `export function solve(header: string): Record<string, string>` that parses a `Cookie` request header into an object from cookie name to value. Pairs are separated by `;`. In each pair the name is the text before the first `=` and the value the text after it, both trimmed of spaces; a pair with no `=` is skipped. When a name appears more than once, the first value is kept. A value wrapped in double quotes loses the quotes. A value is then percent-decoded (`%20` is a space, `%C3%A9` is é) if it contains a `%`; when decoding fails, the value is kept as it was. An empty header gives `{}`.",
    referenceGlue: "export function solve(header: string) { return { ...lib.parse(header) }; }",
    inputs: [
      ["a=1; b=2"],
      ['a=%20x; b="q"'],
      ["a=1;a=2"],
      ["noeq; c=3"],
      [""],
      [" a = 1 ;b=2"],
      ["a=%E0%A4%A"],
      ["name=%C3%A9t%C3%A9"],
      ["token=abc=def; x=1"],
      ['q="a b"; r=""'],
      ["k="],
      ["sid=s%3Aabc.def; Path=/"],
    ],
  },
  {
    id: "semver-strict",
    shape: "direct",
    size: "small",
    lib: { id: "compare-versions@6.1.1/lib/umd/index.js#validateStrict", name: "validateStrict" },
    spec: "Write `export function solve(version: string): boolean` that says whether `version` is a strict semantic version: `MAJOR.MINOR.PATCH`, each a non-negative integer with no leading zero (0 itself is allowed), then optionally `-` and a pre-release, then optionally `+` and build metadata. A pre-release is one or more dot-separated identifiers of letters, digits and `-`, none empty, and a purely numeric one has no leading zero. Build metadata is one or more dot-separated non-empty identifiers of letters, digits and `-`. Nothing else is allowed: no `v` or `=` in front, no spaces, no wildcards.",
    referenceGlue: "export function solve(version: string) { return lib.validateStrict(version); }",
    inputs: [
      ["1.2.3"],
      ["v1.2.3"],
      ["1.2"],
      ["1.2.3-beta.1"],
      ["1.2.3+build"],
      ["01.2.3"],
      ["1.2.x"],
      ["1.2.3-"],
      ["1.2.3-01"],
      ["=1.2.3"],
      ["0.0.0"],
      ["10.20.30-rc.1+exp.sha.5114f85"],
      ["1.2.3-alpha..1"],
      ["1.2.3+"],
      [" 1.2.3"],
      ["1.2.3-0a"],
      ["1.2.3.4"],
      ["1.0.0-x-y-z.--"],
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
const out = fit.map(({ id, shape, size, lib, spec, referenceGlue, cases }) => ({
  id,
  class: "fit",
  shape,
  size,
  lib,
  spec,
  referenceGlue,
  cases,
}));
writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(out.map((t) => `${t.id} ${t.cases.length} cases`).join("\n"));
