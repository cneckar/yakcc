// SPDX-License-Identifier: Apache-2.0
// Held-out set 3 (#2347; steward 05:45 UTC 12-25, ruling 5): written and frozen before the glue arm is
// built. At least 4 fit tasks whose module needs glue, 4 whose module is called with the task’s own
// arguments, and 6 with nothing to reuse. A fit case’s answer is the served module’s own, through the
// reference glue, run in the module’s realm; every case was also passed by solutions written from the
// spec alone, and agrees with the published package (harness/published-check.mjs).
// `shape`: "glue" when the module cannot be called with solve’s own arguments, "direct" when it can.
export const frozen = {
  commit: "21c72d6d6254ce3f2077fce870e3a6cfce61f677",
  pin: "starter-pack-2026-12-25-8025552b3630",
  roots: 93,
};

export const tasks = [
  {
    id: "route-params",
    class: "fit",
    shape: "glue",
    size: "large",
    lib: {
      id: "path-to-regexp@9.0.1/dist/index.js#parse",
      name: "parse",
    },
    spec: 'Write `export function solve(pattern: string): Array<{ name: string; kind: "param" | "wildcard"; optional: boolean }>` that lists the named parts of a route pattern, in the order they appear. In the pattern, `:name` is a parameter and `*name` is a wildcard. A name is either an identifier (a first character that is a letter, `_` or `$`, then letters, digits, `_` or `$`; it ends at the first other character) or a non-empty double-quoted string, whose name is the text between the quotes. `{` and `}` enclose an optional group; groups may nest, may be empty, and every part inside a group, at any depth, has `optional: true` (all others `false`). A backslash makes the next character literal text. Every other character is literal text, except that `(`, `)`, `[`, `]`, `?`, `+` and `!` are reserved. Throw when a reserved character appears (unescaped, outside a quoted name), when `:` or `*` is not followed by a name, when a `}` has no `{` to close, or when a `{` is never closed.',
    referenceGlue:
      "export function solve(pattern: string) { const out: any[] = []; const walk = (tokens: any[], optional: boolean) => { for (const t of tokens) { if (t.type === 'param' || t.type === 'wildcard') out.push({ name: t.name, kind: t.type, optional }); else if (t.type === 'group') walk(t.tokens, true); } }; walk(lib.parse(pattern).tokens, false); return out; }",
    cases: [
      {
        args: ["/users/:id"],
        returns: [
          {
            name: "id",
            kind: "param",
            optional: false,
          },
        ],
      },
      {
        args: ["/users/:userId/posts/:postId"],
        returns: [
          {
            name: "userId",
            kind: "param",
            optional: false,
          },
          {
            name: "postId",
            kind: "param",
            optional: false,
          },
        ],
      },
      {
        args: ["/files/*path"],
        returns: [
          {
            name: "path",
            kind: "wildcard",
            optional: false,
          },
        ],
      },
      {
        args: ["/a/:b{/:c}/*rest"],
        returns: [
          {
            name: "b",
            kind: "param",
            optional: false,
          },
          {
            name: "c",
            kind: "param",
            optional: true,
          },
          {
            name: "rest",
            kind: "wildcard",
            optional: false,
          },
        ],
      },
      {
        args: ["/x{-:y}.json"],
        returns: [
          {
            name: "y",
            kind: "param",
            optional: true,
          },
        ],
      },
      {
        args: ["/{a{/:b}}"],
        returns: [
          {
            name: "b",
            kind: "param",
            optional: true,
          },
        ],
      },
      {
        args: ["/:a:b"],
        returns: [
          {
            name: "a",
            kind: "param",
            optional: false,
          },
          {
            name: "b",
            kind: "param",
            optional: false,
          },
        ],
      },
      {
        args: ["/:a-b"],
        returns: [
          {
            name: "a",
            kind: "param",
            optional: false,
          },
        ],
      },
      {
        args: ["/:$x/:_y/*z9"],
        returns: [
          {
            name: "$x",
            kind: "param",
            optional: false,
          },
          {
            name: "_y",
            kind: "param",
            optional: false,
          },
          {
            name: "z9",
            kind: "wildcard",
            optional: false,
          },
        ],
      },
      {
        args: ["/static/about"],
        returns: [],
      },
      {
        args: [""],
        returns: [],
      },
      {
        args: ["{/:lang}/docs/*page"],
        returns: [
          {
            name: "lang",
            kind: "param",
            optional: true,
          },
          {
            name: "page",
            kind: "wildcard",
            optional: false,
          },
        ],
      },
      {
        args: ['/:"user id"/:x'],
        returns: [
          {
            name: "user id",
            kind: "param",
            optional: false,
          },
          {
            name: "x",
            kind: "param",
            optional: false,
          },
        ],
      },
      {
        args: ["/a{}/:b"],
        returns: [
          {
            name: "b",
            kind: "param",
            optional: false,
          },
        ],
      },
      {
        args: ["/\\:literal/:real"],
        returns: [
          {
            name: "real",
            kind: "param",
            optional: false,
          },
        ],
      },
      {
        args: ["/shop{/:category{/:item}}"],
        returns: [
          {
            name: "category",
            kind: "param",
            optional: true,
          },
          {
            name: "item",
            kind: "param",
            optional: true,
          },
        ],
      },
      {
        args: ["/:"],
        throws: true,
      },
      {
        args: ["/a{b"],
        throws: true,
      },
      {
        args: ["/*"],
        throws: true,
      },
      {
        args: ["/a(b)"],
        throws: true,
      },
      {
        args: ["/a?"],
        throws: true,
      },
      {
        args: ["/:a}"],
        throws: true,
      },
      {
        args: ["/:9"],
        throws: true,
      },
      {
        args: ["/a+"],
        throws: true,
      },
    ],
  },
  {
    id: "merge-patches",
    class: "fit",
    shape: "glue",
    size: "medium",
    lib: {
      id: "@rotorsoft/act-patch@1.2.15/dist/index.cjs#patch",
      name: "patch",
    },
    spec: "Write `export function solve(doc: object, patches: object[]): object` that applies each patch in `patches`, in order, to a copy of `doc` and returns the result; neither `doc` nor any patch is changed. Applying one patch to an object: every key the object has and the patch does not name is kept. For each key in the patch: a `null` value deletes the key; a string, number or boolean replaces the value; an array replaces the value (arrays are not merged); a plain object is merged: if the current value is a plain object, the patch's object is applied to it by these same rules, and otherwise it is applied to an empty object.",
    referenceGlue:
      "export function solve(doc: any, patches: any[]) { let out = doc; for (const p of patches) out = lib.patch(out, p); return lib.patch(out, {}); }",
    cases: [
      {
        args: [
          {
            a: 1,
            b: {
              c: 2,
              d: 3,
            },
          },
          [
            {
              b: {
                c: 5,
              },
            },
          ],
        ],
        returns: {
          a: 1,
          b: {
            c: 5,
            d: 3,
          },
        },
      },
      {
        args: [
          {
            a: 1,
            b: 2,
          },
          [
            {
              b: null,
            },
          ],
        ],
        returns: {
          a: 1,
        },
      },
      {
        args: [
          {
            a: [1, 2],
          },
          [
            {
              a: [3],
            },
          ],
        ],
        returns: {
          a: [3],
        },
      },
      {
        args: [
          {
            a: {
              x: 1,
            },
          },
          [
            {
              a: "s",
            },
          ],
        ],
        returns: {
          a: "s",
        },
      },
      {
        args: [
          {},
          [
            {
              a: {
                b: {
                  c: 1,
                },
              },
            },
          ],
        ],
        returns: {
          a: {
            b: {
              c: 1,
            },
          },
        },
      },
      {
        args: [
          {
            a: 1,
          },
          [],
        ],
        returns: {
          a: 1,
        },
      },
      {
        args: [
          {
            a: 1,
          },
          [
            {
              a: {
                b: null,
              },
            },
          ],
        ],
        returns: {
          a: {},
        },
      },
      {
        args: [
          {
            a: {
              b: {
                c: 1,
                d: 2,
              },
            },
          },
          [
            {
              a: {
                b: {
                  c: 3,
                },
              },
            },
            {
              a: {
                e: 4,
              },
            },
          ],
        ],
        returns: {
          a: {
            b: {
              c: 3,
              d: 2,
            },
            e: 4,
          },
        },
      },
      {
        args: [
          {
            n: 1,
          },
          [
            {
              n: 2,
            },
            {
              n: null,
            },
            {
              n: 3,
            },
          ],
        ],
        returns: {
          n: 3,
        },
      },
      {
        args: [
          {
            s: "x",
            t: true,
          },
          [
            {
              s: {
                y: 1,
              },
            },
            {
              t: false,
            },
          ],
        ],
        returns: {
          s: {
            y: 1,
          },
          t: false,
        },
      },
      {
        args: [
          {
            list: [
              {
                id: 1,
              },
            ],
          },
          [
            {
              list: {
                0: {
                  id: 2,
                },
              },
            },
          ],
        ],
        returns: {
          list: {
            0: {
              id: 2,
            },
          },
        },
      },
      {
        args: [
          {
            a: {
              b: 1,
            },
          },
          [
            {
              a: null,
            },
            {
              a: {
                c: 2,
              },
            },
          ],
        ],
        returns: {
          a: {
            c: 2,
          },
        },
      },
      {
        args: [
          {
            cfg: {
              port: 80,
              tls: {
                on: false,
                cert: "a",
              },
            },
          },
          [
            {
              cfg: {
                tls: {
                  on: true,
                },
              },
            },
            {
              cfg: {
                port: 443,
              },
            },
          ],
        ],
        returns: {
          cfg: {
            port: 443,
            tls: {
              on: true,
              cert: "a",
            },
          },
        },
      },
      {
        args: [
          {
            a: 0,
            b: "",
          },
          [
            {
              a: false,
              c: 0,
            },
          ],
        ],
        returns: {
          a: false,
          b: "",
          c: 0,
        },
      },
    ],
  },
  {
    id: "file-type",
    class: "fit",
    shape: "glue",
    size: "medium",
    lib: {
      id: "magic-bytes.js@1.14.2/dist/index.js#filetypename",
      name: "filetypename",
    },
    spec: "Write `export function solve(hex: string): string | null` that names a file's format from its first bytes, given as a hex string (two hex digits per byte, upper or lower case). Return the name of the first format in this list whose signature the bytes start with, and `null` when none matches (including when there are too few bytes). Signatures, as bytes in hex, where `??` is any one byte: `png` 89 50 4E 47 0D 0A 1A 0A; `jpg` FF D8 FF; `gif` 47 49 46 38 37 61 or 47 49 46 38 39 61; `pdf` 25 50 44 46 2D; `zip` 50 4B 03 04, 50 4B 05 06 or 50 4B 07 08; `gz` 1F 8B; `bmp` 42 4D; `webp` 52 49 46 46 ?? ?? ?? ?? 57 45 42 50; `wav` 52 49 46 46 ?? ?? ?? ?? 57 41 56 45; `mp3` 49 44 33; `ELF` 7F 45 4C 46; `wasm` 00 61 73 6D; `7z` 37 7A BC AF 27 1C; `rar` 52 61 72 21 1A 07; `tif` 49 49 2A 00; `tiff` 4D 4D 00 2A; `flac` 66 4C 61 43; `class` CA FE BA BE.",
    referenceGlue:
      "export function solve(hex: string) { const bytes = (hex.match(/../g) ?? []).map((h) => parseInt(h, 16)); return lib.filetypename(bytes)[0] ?? null; }",
    cases: [
      {
        args: ["89504e470d0a1a0a0000000d49484452"],
        returns: "png",
      },
      {
        args: ["FFD8FFE000104A46"],
        returns: "jpg",
      },
      {
        args: ["ffd8ffdb"],
        returns: "jpg",
      },
      {
        args: ["474946383961ffff"],
        returns: "gif",
      },
      {
        args: ["474946383761"],
        returns: "gif",
      },
      {
        args: ["255044462d312e37"],
        returns: "pdf",
      },
      {
        args: ["504b030414000600"],
        returns: "zip",
      },
      {
        args: ["504B0506"],
        returns: "zip",
      },
      {
        args: ["1f8b0800"],
        returns: "gz",
      },
      {
        args: ["424d000000000000"],
        returns: "bmp",
      },
      {
        args: ["52494646000000005745425056503820"],
        returns: "webp",
      },
      {
        args: ["524946462400000057415645666d7420"],
        returns: "wav",
      },
      {
        args: ["4944330300"],
        returns: "mp3",
      },
      {
        args: ["7f454c4602010100"],
        returns: "ELF",
      },
      {
        args: ["0061736d01000000"],
        returns: "wasm",
      },
      {
        args: ["377abcaf271c0004"],
        returns: "7z",
      },
      {
        args: ["526172211a070100"],
        returns: "rar",
      },
      {
        args: ["49492a00"],
        returns: "tif",
      },
      {
        args: ["4d4d002a"],
        returns: "tiff",
      },
      {
        args: ["664c614300000022"],
        returns: "flac",
      },
      {
        args: ["cafebabe00000034"],
        returns: "class",
      },
      {
        args: ["ffd8"],
        returns: null,
      },
      {
        args: ["89504e47"],
        returns: null,
      },
      {
        args: ["52494646"],
        returns: null,
      },
      {
        args: [""],
        returns: null,
      },
      {
        args: ["deadbeef0001"],
        returns: null,
      },
    ],
  },
  {
    id: "byte-size",
    class: "fit",
    shape: "glue",
    size: "medium",
    lib: {
      id: "bytes@3.1.2/index.js#format",
      name: "format",
    },
    spec: 'Write `export function solve(n: number, unit: string | null, decimals: number): string` that formats a number of bytes. Units are B, KB, MB, GB, TB and PB, each 1024 times the one before. When `unit` is null, use the largest unit whose size is at most the absolute value of `n` (B for anything below 1024, PB for anything from 1024^5 up); otherwise use the given unit (one of those six, upper case). Divide `n` by the unit\'s size, round to `decimals` decimal places (halves away from zero), drop trailing zeros after the decimal point and the point itself if nothing follows it, and return the number, one space, and the unit (`"1.5 KB"`, `"-2 MB"`).',
    referenceGlue:
      "export function solve(n: number, unit: string | null, decimals: number) { return lib.format(n, { unit: unit ?? undefined, decimalPlaces: decimals, unitSeparator: ' ' }); }",
    cases: [
      {
        args: [1024, null, 2],
        returns: "1 KB",
      },
      {
        args: [1536, null, 1],
        returns: "1.5 KB",
      },
      {
        args: [1000, null, 2],
        returns: "1000 B",
      },
      {
        args: [1500000, null, 3],
        returns: "1.431 MB",
      },
      {
        args: [-2048, null, 2],
        returns: "-2 KB",
      },
      {
        args: [0, null, 2],
        returns: "0 B",
      },
      {
        args: [1125899906842624, null, 2],
        returns: "1 PB",
      },
      {
        args: [1023, null, 2],
        returns: "1023 B",
      },
      {
        args: [1048576, "KB", 2],
        returns: "1024 KB",
      },
      {
        args: [1536, "MB", 4],
        returns: "0.0015 MB",
      },
      {
        args: [123456789, null, 0],
        returns: "118 MB",
      },
      {
        args: [123456789, "GB", 3],
        returns: "0.115 GB",
      },
      {
        args: [5, "KB", 2],
        returns: "0 KB",
      },
      {
        args: [3573412790272, null, 2],
        returns: "3.25 TB",
      },
      {
        args: [2560, null, 0],
        returns: "3 KB",
      },
    ],
  },
  {
    id: "pretty-duration",
    class: "fit",
    shape: "direct",
    size: "large",
    lib: {
      id: "pretty-ms@10.0.0/index.js#prettyMilliseconds",
      name: "prettyMilliseconds",
    },
    spec: 'Write `export function solve(ms: number, options: { compact?: boolean; verbose?: boolean; unitCount?: number }): string` that renders a whole number of milliseconds for people. Below one second (in absolute value) the result is the milliseconds with the unit `ms` (`"133ms"`, `"0ms"`). Otherwise split the duration into years (365 days), days, hours, minutes and seconds, largest first, and leave out every unit that is zero; seconds keep one decimal place, cut (not rounded) from the milliseconds left over, with a trailing `.0` dropped (`"1m 35.5s"`, `"59m 59.9s"`, `"1m 1s"`, `"2h 0.5s"`). Units are written `y`, `d`, `h`, `m`, `s` straight after the number, parts separated by one space (`"15d 11h 23m 20s"`). A negative duration has one `-` in front. With `verbose`, units are words after a space, singular when the number is exactly 1 and plural otherwise: `year`, `day`, `hour`, `minute`, `second`, `millisecond` (`"1 minute 35.5 seconds"`, `"2 milliseconds"`). With `unitCount` n, keep only the first n parts. With `compact`, keep only the first part, and seconds then have no decimals (`"1s"` for 1337).',
    referenceGlue:
      "export function solve(ms: number, options: any) { return lib.prettyMilliseconds(ms, options); }",
    cases: [
      {
        args: [1337000000, {}],
        returns: "15d 11h 23m 20s",
      },
      {
        args: [1337, {}],
        returns: "1.3s",
      },
      {
        args: [133, {}],
        returns: "133ms",
      },
      {
        args: [0, {}],
        returns: "0ms",
      },
      {
        args: [
          1337000000,
          {
            compact: true,
          },
        ],
        returns: "15d",
      },
      {
        args: [
          1337000000,
          {
            verbose: true,
          },
        ],
        returns: "15 days 11 hours 23 minutes 20 seconds",
      },
      {
        args: [95500, {}],
        returns: "1m 35.5s",
      },
      {
        args: [60000, {}],
        returns: "1m",
      },
      {
        args: [3600000, {}],
        returns: "1h",
      },
      {
        args: [61001, {}],
        returns: "1m 1s",
      },
      {
        args: [34560000000, {}],
        returns: "1y 35d",
      },
      {
        args: [
          1500,
          {
            verbose: true,
          },
        ],
        returns: "1.5 seconds",
      },
      {
        args: [
          1000,
          {
            verbose: true,
          },
        ],
        returns: "1 second",
      },
      {
        args: [
          61000,
          {
            verbose: true,
          },
        ],
        returns: "1 minute 1 second",
      },
      {
        args: [
          3661000,
          {
            unitCount: 1,
          },
        ],
        returns: "1h",
      },
      {
        args: [59999, {}],
        returns: "59.9s",
      },
      {
        args: [
          1337,
          {
            compact: true,
          },
        ],
        returns: "1s",
      },
      {
        args: [
          95500,
          {
            unitCount: 2,
          },
        ],
        returns: "1m 35.5s",
      },
      {
        args: [
          95500,
          {
            unitCount: 1,
          },
        ],
        returns: "1m",
      },
      {
        args: [
          1,
          {
            verbose: true,
          },
        ],
        returns: "1 millisecond",
      },
      {
        args: [
          2,
          {
            verbose: true,
          },
        ],
        returns: "2 milliseconds",
      },
      {
        args: [
          90061500,
          {
            unitCount: 3,
            verbose: true,
          },
        ],
        returns: "1 day 1 hour 1 minute",
      },
      {
        args: [31537000000, {}],
        returns: "1y 16m 40s",
      },
      {
        args: [7200500, {}],
        returns: "2h 0.5s",
      },
      {
        args: [3599999, {}],
        returns: "59m 59.9s",
      },
      {
        args: [-5000, {}],
        returns: "-5s",
      },
      {
        args: [999, {}],
        returns: "999ms",
      },
    ],
  },
  {
    id: "split-set-cookie",
    class: "fit",
    shape: "direct",
    size: "medium",
    lib: {
      id: "cookie-es@3.1.1/dist/index.mjs#splitSetCookieString",
      name: "splitSetCookieString",
    },
    spec: 'Write `export function solve(header: string | string[]): string[]` that splits `Set-Cookie` header values joined with commas back into one string per cookie. A comma separates two cookies only when what follows it, after any spaces, is a cookie name followed by `=` before the next `;` or `,` (so the comma inside `Expires=Wed, 21 Oct 2015 07:28:00 GMT` does not split). The comma that separates is removed, and so are the spaces right after it; nothing else is trimmed (`"  a=1  ,  b=2  "` gives `["  a=1  ", "b=2  "]`). A piece left empty is dropped. An array is split element by element and the results joined in order. An empty string gives `[]`.',
    referenceGlue:
      "export function solve(header: any) { return lib.splitSetCookieString(header); }",
    cases: [
      {
        args: ["a=1, b=2"],
        returns: ["a=1", "b=2"],
      },
      {
        args: ["a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT, b=2"],
        returns: ["a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT", "b=2"],
      },
      {
        args: [""],
        returns: [],
      },
      {
        args: [["a=1, b=2", "c=3"]],
        returns: ["a=1", "b=2", "c=3"],
      },
      {
        args: ["sid=abc; Path=/; HttpOnly"],
        returns: ["sid=abc; Path=/; HttpOnly"],
      },
      {
        args: ["a=1;Expires=Thu, 01 Jan 1970 00:00:00 GMT;Path=/,b=2;Max-Age=0"],
        returns: ["a=1;Expires=Thu, 01 Jan 1970 00:00:00 GMT;Path=/", "b=2;Max-Age=0"],
      },
      {
        args: ["  a=1  ,  b=2  "],
        returns: ["  a=1  ", "b=2  "],
      },
      {
        args: ["a=1, , b=2"],
        returns: ["a=1, ", "b=2"],
      },
      {
        args: ["theme=dark; SameSite=Lax, lang=en; Expires=Fri, 31 Dec 9999 23:59:59 GMT; Secure"],
        returns: [
          "theme=dark; SameSite=Lax",
          "lang=en; Expires=Fri, 31 Dec 9999 23:59:59 GMT; Secure",
        ],
      },
      {
        args: [["x=1"]],
        returns: ["x=1"],
      },
      {
        args: ["a=1, not a cookie, b=2"],
        returns: ["a=1, not a cookie", "b=2"],
      },
      {
        args: ["a=b,c"],
        returns: ["a=b,c"],
      },
    ],
  },
  {
    id: "cookie-parse",
    class: "fit",
    shape: "direct",
    size: "medium",
    lib: {
      id: "@tinyhttp/cookie@2.1.2/dist/index.js#parse",
      name: "parse",
    },
    spec: "Write `export function solve(header: string): Record<string, string>` that parses a `Cookie` request header into an object from cookie name to value. Pairs are separated by `;`. In each pair the name is the text before the first `=` and the value the text after it, both trimmed of spaces; a pair with no `=` is skipped. When a name appears more than once, the first value is kept. A value wrapped in double quotes loses the quotes. A value is then percent-decoded (`%20` is a space, `%C3%A9` is é) if it contains a `%`; when decoding fails, the value is kept as it was. An empty header gives `{}`.",
    referenceGlue: "export function solve(header: string) { return { ...lib.parse(header) }; }",
    cases: [
      {
        args: ["a=1; b=2"],
        returns: {
          a: "1",
          b: "2",
        },
      },
      {
        args: ['a=%20x; b="q"'],
        returns: {
          a: " x",
          b: "q",
        },
      },
      {
        args: ["a=1;a=2"],
        returns: {
          a: "1",
        },
      },
      {
        args: ["noeq; c=3"],
        returns: {
          c: "3",
        },
      },
      {
        args: [""],
        returns: {},
      },
      {
        args: [" a = 1 ;b=2"],
        returns: {
          a: "1",
          b: "2",
        },
      },
      {
        args: ["a=%E0%A4%A"],
        returns: {
          a: "%E0%A4%A",
        },
      },
      {
        args: ["name=%C3%A9t%C3%A9"],
        returns: {
          name: "été",
        },
      },
      {
        args: ["token=abc=def; x=1"],
        returns: {
          token: "abc=def",
          x: "1",
        },
      },
      {
        args: ['q="a b"; r=""'],
        returns: {
          q: "a b",
          r: "",
        },
      },
      {
        args: ["k="],
        returns: {
          k: "",
        },
      },
      {
        args: ["sid=s%3Aabc.def; Path=/"],
        returns: {
          sid: "s:abc.def",
          Path: "/",
        },
      },
    ],
  },
  {
    id: "semver-strict",
    class: "fit",
    shape: "direct",
    size: "small",
    lib: {
      id: "compare-versions@6.1.1/lib/umd/index.js#validateStrict",
      name: "validateStrict",
    },
    spec: "Write `export function solve(version: string): boolean` that says whether `version` is a strict semantic version: `MAJOR.MINOR.PATCH`, each a non-negative integer with no leading zero (0 itself is allowed), then optionally `-` and a pre-release, then optionally `+` and build metadata. A pre-release is one or more dot-separated identifiers of letters, digits and `-`, none empty, and a purely numeric one has no leading zero. Build metadata is one or more dot-separated non-empty identifiers of letters, digits and `-`. Nothing else is allowed: no `v` or `=` in front, no spaces, no wildcards.",
    referenceGlue: "export function solve(version: string) { return lib.validateStrict(version); }",
    cases: [
      {
        args: ["1.2.3"],
        returns: true,
      },
      {
        args: ["v1.2.3"],
        returns: false,
      },
      {
        args: ["1.2"],
        returns: false,
      },
      {
        args: ["1.2.3-beta.1"],
        returns: true,
      },
      {
        args: ["1.2.3+build"],
        returns: true,
      },
      {
        args: ["01.2.3"],
        returns: false,
      },
      {
        args: ["1.2.x"],
        returns: false,
      },
      {
        args: ["1.2.3-"],
        returns: false,
      },
      {
        args: ["1.2.3-01"],
        returns: false,
      },
      {
        args: ["=1.2.3"],
        returns: false,
      },
      {
        args: ["0.0.0"],
        returns: true,
      },
      {
        args: ["10.20.30-rc.1+exp.sha.5114f85"],
        returns: true,
      },
      {
        args: ["1.2.3-alpha..1"],
        returns: false,
      },
      {
        args: ["1.2.3+"],
        returns: false,
      },
      {
        args: [" 1.2.3"],
        returns: false,
      },
      {
        args: ["1.2.3-0a"],
        returns: true,
      },
      {
        args: ["1.2.3.4"],
        returns: false,
      },
      {
        args: ["1.0.0-x-y-z.--"],
        returns: true,
      },
    ],
  },
  {
    id: "roman-to-int",
    class: "none",
    size: "small",
    spec: "Write `export function solve(numeral: string): number` that returns the value of a Roman numeral written in standard form, from `I` (1) to `MMMCMXCIX` (3999): `M`=1000, `D`=500, `C`=100, `L`=50, `X`=10, `V`=5, `I`=1, read left to right and added, except that a symbol written before a larger one (`IV`, `IX`, `XL`, `XC`, `CD`, `CM`) is subtracted from it.",
    referenceScratch:
      "export function solve(numeral: string) { const v: Record<string, number> = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 }; let total = 0; for (let i = 0; i < numeral.length; i++) { const a = v[numeral[i]]; const b = i + 1 < numeral.length ? v[numeral[i + 1]] : 0; total += a < b ? -a : a; } return total; }",
    cases: [
      {
        args: ["I"],
        returns: 1,
      },
      {
        args: ["IV"],
        returns: 4,
      },
      {
        args: ["IX"],
        returns: 9,
      },
      {
        args: ["XIV"],
        returns: 14,
      },
      {
        args: ["XL"],
        returns: 40,
      },
      {
        args: ["XC"],
        returns: 90,
      },
      {
        args: ["CD"],
        returns: 400,
      },
      {
        args: ["CM"],
        returns: 900,
      },
      {
        args: ["MCMXCIV"],
        returns: 1994,
      },
      {
        args: ["MMXXVI"],
        returns: 2026,
      },
      {
        args: ["MMMCMXCIX"],
        returns: 3999,
      },
      {
        args: ["LVIII"],
        returns: 58,
      },
      {
        args: ["DCCCXC"],
        returns: 890,
      },
      {
        args: ["III"],
        returns: 3,
      },
    ],
  },
  {
    id: "luhn-check",
    class: "none",
    size: "small",
    spec: "Write `export function solve(input: string): boolean` that says whether `input` passes the Luhn checksum. Spaces are ignored. Any other character that is not a digit makes the answer `false`, and so do fewer than two digits. Otherwise, counting from the rightmost digit, double every second digit (subtracting 9 from a result above 9) and add all the digits up: the input passes when the sum is a multiple of 10.",
    referenceScratch:
      "export function solve(input: string) { const s = input.replace(/ /g, ''); if (s.length < 2 || /[^0-9]/.test(s)) return false; let sum = 0; for (let i = 0; i < s.length; i++) { let d = Number(s[s.length - 1 - i]); if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; } sum += d; } return sum % 10 === 0; }",
    cases: [
      {
        args: ["4539 3195 0343 6467"],
        returns: true,
      },
      {
        args: ["8273 1232 7352 0569"],
        returns: false,
      },
      {
        args: ["059"],
        returns: true,
      },
      {
        args: ["0"],
        returns: false,
      },
      {
        args: [" 0 0 "],
        returns: true,
      },
      {
        args: ["055 444 285"],
        returns: true,
      },
      {
        args: ["055-444-285"],
        returns: false,
      },
      {
        args: ["79927398713"],
        returns: true,
      },
      {
        args: ["79927398710"],
        returns: false,
      },
      {
        args: [""],
        returns: false,
      },
      {
        args: ["091"],
        returns: true,
      },
      {
        args: ["4111111111111111"],
        returns: true,
      },
      {
        args: ["a4111111111111111"],
        returns: false,
      },
    ],
  },
  {
    id: "anagram-groups",
    class: "none",
    size: "medium",
    spec: "Write `export function solve(words: string[]): string[][]` that groups the words that are anagrams of each other: two words are in the same group when they have the same letters the same number of times, ignoring letter case. Each group keeps its words in input order, with duplicates kept; groups are ordered by the position of their first word in the input.",
    referenceScratch:
      "export function solve(words: string[]) { const groups = new Map<string, string[]>(); for (const w of words) { const k = [...w.toLowerCase()].sort().join(''); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(w); } return [...groups.values()]; }",
    cases: [
      {
        args: [["eat", "tea", "tan", "ate", "nat", "bat"]],
        returns: [["eat", "tea", "ate"], ["tan", "nat"], ["bat"]],
      },
      {
        args: [[]],
        returns: [],
      },
      {
        args: [["a"]],
        returns: [["a"]],
      },
      {
        args: [["Listen", "Silent", "enlist", "google"]],
        returns: [["Listen", "Silent", "enlist"], ["google"]],
      },
      {
        args: [["ab", "ba", "ab"]],
        returns: [["ab", "ba", "ab"]],
      },
      {
        args: [["abc", "abd", "bca", "dab"]],
        returns: [
          ["abc", "bca"],
          ["abd", "dab"],
        ],
      },
      {
        args: [["", ""]],
        returns: [["", ""]],
      },
      {
        args: [["Dormitory", "dirtyroom", "x"]],
        returns: [["Dormitory", "dirtyroom"], ["x"]],
      },
    ],
  },
  {
    id: "merge-intervals",
    class: "none",
    size: "medium",
    spec: "Write `export function solve(intervals: Array<[number, number]>): Array<[number, number]>` that merges closed intervals. Each `[a, b]` has `a <= b`. Intervals that overlap or touch (one ends where the next starts) become one interval from the smallest start to the largest end. Return the merged intervals sorted by start. The input order is arbitrary and the input is not changed.",
    referenceScratch:
      "export function solve(intervals: Array<[number, number]>) { const s = intervals.map((x) => [x[0], x[1]] as [number, number]).sort((x, y) => x[0] - y[0]); const out: Array<[number, number]> = []; for (const [a, b] of s) { const last = out[out.length - 1]; if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]); } return out; }",
    cases: [
      {
        args: [
          [
            [1, 3],
            [2, 6],
            [8, 10],
            [15, 18],
          ],
        ],
        returns: [
          [1, 6],
          [8, 10],
          [15, 18],
        ],
      },
      {
        args: [
          [
            [1, 4],
            [4, 5],
          ],
        ],
        returns: [[1, 5]],
      },
      {
        args: [[]],
        returns: [],
      },
      {
        args: [[[5, 7]]],
        returns: [[5, 7]],
      },
      {
        args: [
          [
            [6, 8],
            [1, 9],
            [2, 4],
            [4, 7],
          ],
        ],
        returns: [[1, 9]],
      },
      {
        args: [
          [
            [1, 2],
            [3, 4],
          ],
        ],
        returns: [
          [1, 2],
          [3, 4],
        ],
      },
      {
        args: [
          [
            [-5, -1],
            [-2, 0],
            [10, 10],
          ],
        ],
        returns: [
          [-5, 0],
          [10, 10],
        ],
      },
      {
        args: [
          [
            [1, 10],
            [2, 3],
            [4, 5],
          ],
        ],
        returns: [[1, 10]],
      },
      {
        args: [
          [
            [3, 3],
            [3, 3],
          ],
        ],
        returns: [[3, 3]],
      },
    ],
  },
  {
    id: "edit-distance",
    class: "none",
    size: "medium",
    spec: "Write `export function solve(a: string, b: string): number` that returns the Levenshtein distance between `a` and `b`: the least number of single-character insertions, deletions and substitutions that turn `a` into `b`. Characters are compared exactly (case matters).",
    referenceScratch:
      "export function solve(a: string, b: string) { let prev = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[b.length]; }",
    cases: [
      {
        args: ["kitten", "sitting"],
        returns: 3,
      },
      {
        args: ["", ""],
        returns: 0,
      },
      {
        args: ["", "abc"],
        returns: 3,
      },
      {
        args: ["abc", ""],
        returns: 3,
      },
      {
        args: ["flaw", "lawn"],
        returns: 2,
      },
      {
        args: ["same", "same"],
        returns: 0,
      },
      {
        args: ["Case", "case"],
        returns: 1,
      },
      {
        args: ["intention", "execution"],
        returns: 5,
      },
      {
        args: ["ab", "ba"],
        returns: 2,
      },
      {
        args: ["a", "b"],
        returns: 1,
      },
      {
        args: ["gumbo", "gambol"],
        returns: 2,
      },
    ],
  },
  {
    id: "justify-text",
    class: "none",
    size: "large",
    spec: "Write `export function solve(text: string, width: number): string[]` that lays `text` out in fully justified lines of exactly `width` characters. Words are the runs of non-whitespace in `text`. Fill lines greedily: each line takes as many words as fit with one space between them. Every line but the last is then justified: spaces are added between its words until it is `width` long, spread as evenly as possible, with the gaps on the left getting one more space than those on the right when they cannot be equal. A line with a single word, and the last line, are not justified: words are separated by one space and the line is padded with spaces on the right to `width`. A word longer than `width` is put on a line by itself, unbroken and unpadded. Text with no words gives `[]`.",
    referenceScratch:
      "export function solve(text: string, width: number) { const words = text.split(/\\s+/).filter((w) => w !== ''); const lines: string[][] = []; let cur: string[] = []; let len = 0; for (const w of words) { if (cur.length > 0 && len + 1 + w.length > width) { lines.push(cur); cur = []; len = 0; } len = cur.length === 0 ? w.length : len + 1 + w.length; cur.push(w); } if (cur.length) lines.push(cur); return lines.map((ws, i) => { const last = i === lines.length - 1; const joined = ws.join(' '); if (joined.length >= width) return joined; if (last || ws.length === 1) return joined + ' '.repeat(width - joined.length); const letters = ws.reduce((n, w) => n + w.length, 0); const gaps = ws.length - 1; const spaces = width - letters; const base = Math.floor(spaces / gaps); const extra = spaces % gaps; return ws.map((w, k) => (k < gaps ? w + ' '.repeat(base + (k < extra ? 1 : 0)) : w)).join(''); }); }",
    cases: [
      {
        args: ["This is an example of text justification.", 16],
        returns: ["This    is    an", "example  of text", "justification.  "],
      },
      {
        args: ["What must be acknowledgment shall be", 16],
        returns: ["What   must   be", "acknowledgment  ", "shall be        "],
      },
      {
        args: ["", 10],
        returns: [],
      },
      {
        args: ["   ", 5],
        returns: [],
      },
      {
        args: ["one", 5],
        returns: ["one  "],
      },
      {
        args: ["a b c d e", 3],
        returns: ["a b", "c d", "e  "],
      },
      {
        args: ["Science is what we understand well enough to explain to a computer.", 20],
        returns: [
          "Science  is  what we",
          "understand      well",
          "enough to explain to",
          "a computer.         ",
        ],
      },
      {
        args: ["supercalifragilistic is long", 10],
        returns: ["supercalifragilistic", "is long   "],
      },
      {
        args: ["two  words", 10],
        returns: ["two words "],
      },
      {
        args: ["the quick brown fox", 19],
        returns: ["the quick brown fox"],
      },
    ],
  },
];
