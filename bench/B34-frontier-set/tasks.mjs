// SPDX-License-Identifier: Apache-2.0
// Item 1's set (#2876; the rule accepted by the steward, 01:26 UTC 01-01): one fit task per candidate in
// candidates.mjs, in candidate order, each written by a fresh subagent given only its root's published package
// and harness/drawing-rule.md (README). Four candidates give no task (harness/make-tasks.mjs says why).
// `candidate` is the task's place in candidate order (the frontier arm's "first eight hard"); `readable` is
// the pack's own flag for its module (machine-shaped against readable, beside the bars).
export const frozen = {
  commit: "0467a59a903da2ae3f3e1fb697656b8092900d9f",
  pin: "starter-pack-2026-12-31-c78ddb0ab248",
  roots: 252,
};

export const tasks = [
  {
    id: "ipv4-to-mapped-ipv6-bytes",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@chainsafe/is-ip@2.1.0/lib/parse.js#parseIPv4Mapped",
      name: "parseIPv4Mapped",
    },
    spec: 'Write `export function solve(input: string): Uint8Array | undefined` that converts an IPv4 address in dotted-decimal text into the 16 bytes of its IPv4-mapped IPv6 address (RFC 4291, section 2.5.5.2: `::ffff:a.b.c.d`).\n\nThe input must be exactly four decimal parts separated by single dots, each 0 to 255 with one to three ASCII digits and no leading zero (a part of `0` alone is fine); nothing else is allowed anywhere, not even surrounding whitespace, and IPv6 text is not accepted. For any input that is not such an address, return `undefined` instead of throwing.\n\nExamples:\n- `solve("192.168.1.10")` returns the 16 bytes `[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 192, 168, 1, 10]`\n- `solve("10.0.0.01")` returns `undefined`\n- `solve("256.1.1.1")` returns `undefined`\n- `solve("::ffff:1.2.3.4")` returns `undefined`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.parseIPv4Mapped as any)(...a); }",
    cases: [
      {
        args: ["192.168.1.10"],
        returns: {
          $bytes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 192, 168, 1, 10],
        },
      },
      {
        args: ["10.0.0.01"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["256.1.1.1"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["::ffff:1.2.3.4"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["0.0.0.0"],
        returns: {
          $bytes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 0, 0, 0, 0],
        },
      },
      {
        args: ["255.255.255.255"],
        returns: {
          $bytes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255],
        },
      },
      {
        args: ["127.0.0.1"],
        returns: {
          $bytes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 127, 0, 0, 1],
        },
      },
      {
        args: ["1.2.3"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["1.2.3.4.5"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: [" 1.2.3.4"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["1.2.3.4 "],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: [""],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["1.2.3.0x1"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["00.1.2.3"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["8.8.4.4"],
        returns: {
          $bytes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 8, 8, 4, 4],
        },
      },
      {
        args: ["1..2.3"],
        returns: {
          $type: "undefined",
        },
      },
    ],
    candidate: 3,
    readable: false,
  },
  {
    id: "per-character-digit-spans",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "ip-address@10.7.7/dist/v6/helpers.js#spanAll",
      name: "spanAll",
    },
    spec: 'Write `export function solve(s: string, offset?: number): string` that renders a string as HTML with one span per character, for highlighting the digits of an address.\n\nSplit `s` into UTF-16 code units. For the code unit at index i, with C its HTML-escaped form, output `<span class="digit value-C position-P">BODY</span>`, where P is i + offset (offset defaults to 0). BODY is C, except that a `0` character has BODY `<span class="zero">0</span>`. Escaping replaces only these five characters: `&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`, `"` → `&quot;`, `\'` → `&#39;`; every other character is kept as it is. Concatenate the spans with no separator; an empty string gives `""`.\n\nExamples:\n- `solve("2001")` returns `"<span class=\\"digit value-2 position-0\\">2</span><span class=\\"digit value-0 position-1\\"><span class=\\"zero\\">0</span></span><span class=\\"digit value-0 position-2\\"><span class=\\"zero\\">0</span></span><span class=\\"digit value-1 position-3\\">1</span>"`\n- `solve("a<", 7)` returns `"<span class=\\"digit value-a position-7\\">a</span><span class=\\"digit value-&lt; position-8\\">&lt;</span>"`\n- `solve("\'\\"&>")` returns `"<span class=\\"digit value-&#39; position-0\\">&#39;</span><span class=\\"digit value-&quot; position-1\\">&quot;</span><span class=\\"digit value-&amp; position-2\\">&amp;</span><span class=\\"digit value-&gt; position-3\\">&gt;</span>"`\n- `solve("")` returns `""`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.spanAll as any)(...a); }",
    cases: [
      {
        args: ["2001"],
        returns:
          '<span class="digit value-2 position-0">2</span><span class="digit value-0 position-1"><span class="zero">0</span></span><span class="digit value-0 position-2"><span class="zero">0</span></span><span class="digit value-1 position-3">1</span>',
      },
      {
        args: ["a<", 7],
        returns:
          '<span class="digit value-a position-7">a</span><span class="digit value-&lt; position-8">&lt;</span>',
      },
      {
        args: ["'\"&>"],
        returns:
          '<span class="digit value-&#39; position-0">&#39;</span><span class="digit value-&quot; position-1">&quot;</span><span class="digit value-&amp; position-2">&amp;</span><span class="digit value-&gt; position-3">&gt;</span>',
      },
      {
        args: [""],
        returns: "",
      },
      {
        args: ["0"],
        returns: '<span class="digit value-0 position-0"><span class="zero">0</span></span>',
      },
      {
        args: ["00", 2],
        returns:
          '<span class="digit value-0 position-2"><span class="zero">0</span></span><span class="digit value-0 position-3"><span class="zero">0</span></span>',
      },
      {
        args: ["fe80", 0],
        returns:
          '<span class="digit value-f position-0">f</span><span class="digit value-e position-1">e</span><span class="digit value-8 position-2">8</span><span class="digit value-0 position-3"><span class="zero">0</span></span>',
      },
      {
        args: ["a:b", 3],
        returns:
          '<span class="digit value-a position-3">a</span><span class="digit value-: position-4">:</span><span class="digit value-b position-5">b</span>',
      },
      {
        args: ["::1", 10],
        returns:
          '<span class="digit value-: position-10">:</span><span class="digit value-: position-11">:</span><span class="digit value-1 position-12">1</span>',
      },
      {
        args: ["A0z", 100],
        returns:
          '<span class="digit value-A position-100">A</span><span class="digit value-0 position-101"><span class="zero">0</span></span><span class="digit value-z position-102">z</span>',
      },
      {
        args: ["10.0"],
        returns:
          '<span class="digit value-1 position-0">1</span><span class="digit value-0 position-1"><span class="zero">0</span></span><span class="digit value-. position-2">.</span><span class="digit value-0 position-3"><span class="zero">0</span></span>',
      },
      {
        args: ["<0>", 1],
        returns:
          '<span class="digit value-&lt; position-1">&lt;</span><span class="digit value-0 position-2"><span class="zero">0</span></span><span class="digit value-&gt; position-3">&gt;</span>',
      },
    ],
    candidate: 4,
    readable: true,
  },
  {
    id: "duration-text-to-milliseconds",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "parse-duration-ms@0.1.0/index.js#parseDuration",
      name: "parseDuration",
    },
    spec: 'Write `export function solve(input: unknown): number | undefined` that converts a human-written duration such as `"2 days 5 hours"` into a total number of milliseconds.\n\n- If `input` is not a string, throw a `TypeError`.\n- The string (case-insensitive, surrounding whitespace ignored) must consist entirely of one or more terms; each term is a number immediately or after whitespace followed by a unit, and terms may be separated by whitespace or written back to back (`"1h30m"`). Anything else (empty or whitespace-only text, a number without a unit, an unknown word, stray text) returns `undefined`.\n- A number is an optional `+` or `-` sign followed by digits, digits with a fractional part (`1.5`), or a leading-dot fraction (`.5`); a trailing dot (`1.`) is not a number.\n- Units: nanoseconds `ns`, `nsec`, `nsecs`, `nanosecond`, `nanoseconds` (1e-6 ms); milliseconds `ms`, `msec`, `msecs`, `millisecond`, `milliseconds`; seconds `s`, `sec`, `secs`, `second`, `seconds`; minutes `m`, `min`, `mins`, `minute`, `minutes`; hours `h`, `hr`, `hrs`, `hour`, `hours`; days `d`, `day`, `days`; weeks `w`, `week`, `weeks`.\n- The result is the plain sum of every term\'s value times its unit in milliseconds (computed as `number * msPerUnit` and added up in order): signed terms add or subtract, a repeated unit is simply added again, and nothing is rounded, so nanoseconds give fractional milliseconds.\n\nExamples:\n- `solve("2 days 5 hours 30 minutes")` returns `192600000`\n- `solve("1h -30m")` returns `1800000`\n- `solve("1.5 HOURS")` returns `5400000`\n- `solve("5")` returns `undefined`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.parseDuration as any)(...a); }",
    cases: [
      {
        args: ["2 days 5 hours 30 minutes"],
        returns: 192600000,
      },
      {
        args: ["1h -30m"],
        returns: 1800000,
      },
      {
        args: ["1.5 HOURS"],
        returns: 5400000,
      },
      {
        args: ["5"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["1h30m"],
        returns: 5400000,
      },
      {
        args: ["500ms"],
        returns: 500,
      },
      {
        args: ["  2w  "],
        returns: 1209600000,
      },
      {
        args: ["90 secs"],
        returns: 90000,
      },
      {
        args: [""],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: [".5m"],
        returns: 30000,
      },
      {
        args: ["1m 1m"],
        returns: 120000,
      },
      {
        args: ["1500ns"],
        returns: 0.0015,
      },
      {
        args: ["+3 d"],
        returns: 259200000,
      },
      {
        args: ["10 minutes ago"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["1.h"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: [5],
        throws: true,
      },
    ],
    candidate: 5,
    readable: true,
  },
  {
    id: "fnv1a-64-utf16-lanes",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "fnv1a-64@0.1.2/dist/index.mjs#fnv1a64",
      name: "fnv1a64",
    },
    spec: 'Write `export function solve(str: string): { high: number; low: number }` that computes the 64-bit FNV-1a hash of `str` and returns it split into two unsigned 32-bit integers: `high` is the most-significant 32 bits and `low` the least-significant 32 bits.\n\nThe hash runs over the string\'s UTF-16 code units (as `charCodeAt` gives them), not over UTF-8 bytes: each code unit (0 to 65535) is one step, XORed whole into the hash in place of an octet. A character outside the Basic Multilingual Plane is two code units, so two steps. For ASCII text this is exactly standard FNV-1a-64. The empty string gives the offset basis.\n\nExamples:\n- `solve("")` returns `{ high: 3421674724, low: 2216829733 }`\n- `solve("a")` returns `{ high: 2942557260, low: 2248273036 }`\n- `solve("hello world")` returns `{ high: 2006607335, low: 37540583 }`\n- `solve("日本語")` returns `{ high: 3378817479, low: 2388383278 }`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.fnv1a64 as any)(...a); }",
    cases: [
      {
        args: [""],
        returns: {
          high: 3421674724,
          low: 2216829733,
        },
      },
      {
        args: ["a"],
        returns: {
          high: 2942557260,
          low: 2248273036,
        },
      },
      {
        args: ["hello world"],
        returns: {
          high: 2006607335,
          low: 37540583,
        },
      },
      {
        args: ["日本語"],
        returns: {
          high: 3378817479,
          low: 2388383278,
        },
      },
      {
        args: ["é"],
        returns: {
          high: 2942592076,
          low: 2248332196,
        },
      },
      {
        args: ["foobar"],
        returns: {
          high: 2241085809,
          low: 4147734504,
        },
      },
      {
        args: ["Hello World"],
        returns: {
          high: 1029234407,
          low: 760089639,
        },
      },
      {
        args: ["\u0000"],
        returns: {
          high: 2942549324,
          low: 2248259551,
        },
      },
      {
        args: ["😀"],
        returns: {
          high: 3856947722,
          low: 605784280,
        },
      },
      {
        args: ["ab"],
        returns: {
          high: 144458759,
          low: 3041237098,
        },
      },
      {
        args: ["ba"],
        returns: {
          high: 145109767,
          low: 3041775628,
        },
      },
      {
        args: ["The quick brown fox jumps over the lazy dog"],
        returns: {
          high: 4093229045,
          low: 3890508048,
        },
      },
      {
        args: ["￿"],
        returns: {
          high: 2954719820,
          low: 2268939886,
        },
      },
      {
        args: ["a\u0000b"],
        returns: {
          high: 3855784217,
          low: 69625522,
        },
      },
    ],
    candidate: 6,
    readable: true,
  },
  {
    id: "base64-to-base64url-text",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "base64-url@3.0.1/dist/index.cjs#escape",
      name: "escape",
    },
    spec: 'Write `export function solve(input: string): string` that rewrites a standard Base64 string (RFC 4648 section 4 alphabet) into the unpadded Base64url form (RFC 4648 section 5 alphabet). It is a plain text transform with no validation: every `+` becomes `-`, every `/` becomes `_`, every `=` is removed wherever it appears (not only at the end), and every other character, valid Base64 or not, is kept unchanged. Throw if the argument is not a string.\n\nExamples:\n- `solve("+/8=")` returns `"-_8"`\n- `solve("a+b=c=")` returns `"a-bc"`\n- `solve("Hi there!\\n")` returns `"Hi there!\\n"`\n- `solve(42)` throws',
    referenceGlue: "export function solve(...a: any[]) { return (lib.escape as any)(...a); }",
    cases: [
      {
        args: ["+/8="],
        returns: "-_8",
      },
      {
        args: ["a+b=c="],
        returns: "a-bc",
      },
      {
        args: ["Hi there!\n"],
        returns: "Hi there!\n",
      },
      {
        args: [42],
        throws: true,
      },
      {
        args: [""],
        returns: "",
      },
      {
        args: ["Zm9vYmFy"],
        returns: "Zm9vYmFy",
      },
      {
        args: ["Zm9vYg=="],
        returns: "Zm9vYg",
      },
      {
        args: ["//++/w=="],
        returns: "__--_w",
      },
      {
        args: ["a-b_c"],
        returns: "a-b_c",
      },
      {
        args: ["=="],
        returns: "",
      },
      {
        args: ["PDw/Pz8+Pg=="],
        returns: "PDw_Pz8-Pg",
      },
      {
        args: ["=+=/="],
        returns: "-_",
      },
      {
        args: ["ÿ+é/"],
        returns: "ÿ-é_",
      },
      {
        args: [null],
        throws: true,
      },
    ],
    candidate: 7,
    readable: true,
  },
  {
    id: "expand-cron-field",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@asifrazartu/cron-expression-parser@0.1.0/src/cron-date.ts#expand",
      name: "expand",
    },
    spec: 'Write `export function solve(field: string, min: number, max: number): string` that expands one field of a standard five-field crontab expression into the values it selects, for a field whose allowed values run from `min` to `max`.\n\nInputs are always valid and use only these forms: `*`, `*/n`, `a/n`, `a-b`, a comma list of plain numbers, or a single number. Choices beside the crontab syntax:\n- The result is the values as decimal numbers joined by single spaces.\n- A step form runs from its start up to `max`; for `*/n` the start is `min`, for `a/n` it is `a`.\n- A comma list keeps its items in the order written (not sorted).\n- A single number is returned as written.\n\nExamples:\n- `solve("*", 0, 6)` returns `"0 1 2 3 4 5 6"`\n- `solve("*/5", 1, 12)` returns `"1 6 11"`\n- `solve("15,1,8", 1, 31)` returns `"15 1 8"`\n- `solve("1-5", 0, 6)` returns `"1 2 3 4 5"`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.expand as any)(...a); }",
    cases: [
      {
        args: ["*", 0, 6],
        returns: "0 1 2 3 4 5 6",
      },
      {
        args: ["*/5", 1, 12],
        returns: "1 6 11",
      },
      {
        args: ["15,1,8", 1, 31],
        returns: "15 1 8",
      },
      {
        args: ["1-5", 0, 6],
        returns: "1 2 3 4 5",
      },
      {
        args: ["*/15", 0, 59],
        returns: "0 15 30 45",
      },
      {
        args: ["7", 0, 59],
        returns: "7",
      },
      {
        args: ["10/20", 0, 59],
        returns: "10 30 50",
      },
      {
        args: ["*", 1, 12],
        returns: "1 2 3 4 5 6 7 8 9 10 11 12",
      },
      {
        args: ["3/4", 1, 31],
        returns: "3 7 11 15 19 23 27 31",
      },
      {
        args: ["9-17", 0, 23],
        returns: "9 10 11 12 13 14 15 16 17",
      },
      {
        args: ["0,30", 0, 59],
        returns: "0 30",
      },
      {
        args: ["*/10", 0, 9],
        returns: "0",
      },
      {
        args: ["4", 1, 7],
        returns: "4",
      },
      {
        args: ["2-2", 1, 7],
        returns: "2",
      },
    ],
    candidate: 8,
    readable: true,
  },
  {
    id: "finish-streaming-xxh64-state",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "pure-xxhash@0.1.0/src/xxh64-stream.ts#xxh64DigestPair",
      name: "xxh64DigestPair",
    },
    spec: "Write `export function solve(state: { seedHigh: number; seedLow: number; length: number; lanes: number[]; pending: Uint8Array }): { high: number; low: number }` that finishes a streaming XXH64 (xxHash's 64-bit hash) computation from its saved state and returns the final hash, as XXH64_digest does.\n\nThe state: `seedHigh` and `seedLow` are the 64-bit seed's high and low 32 bits as signed int32; `length` is the total number of bytes hashed so far; `lanes` is the four accumulators v1–v4 after every whole 32-byte stripe so far, as eight signed int32s in the order v1 high, v1 low, v2 high, v2 low, …, v4 low (for `length` under 32 they are still the seed-initialised values, and the digest uses the seed instead, as XXH64 does); `pending` is the 0–31 bytes after the last whole stripe, which are the tail to be mixed in. Return the 64-bit hash as two unsigned 32-bit numbers `high` and `low` (the hash is high × 2^32 + low). The state is not changed.\n\nExamples:\n- `solve({ seedHigh: 0, seedLow: 0, length: 0, lanes: [1625958382, -1379879466, -1028477379, 668265295, 0, 0, 1640531534, 2048144761], pending: new Uint8Array([]) })` returns `{ high: 4014398263, low: 1373170073 }`\n- `solve({ seedHigh: 1, seedLow: 5, length: 11, lanes: [1625958383, -1379879461, -1028477378, 668265300, 1, 5, 1640531535, 2048144766], pending: new Uint8Array([104, 101, 108, 108, 111, 32, 119, 111, 114, 108, 100]) })` returns `{ high: 1532074506, low: 2512363809 }`\n- `solve({ seedHigh: 0, seedLow: 0, length: 40, lanes: [1226132208, 697142469, -1202914984, 1463604499, -232649248, 215186558, 942127840, 1507174159], pending: new Uint8Array([167, 180, 193, 206, 219, 232, 245, 2]) })` returns `{ high: 3299023337, low: 1322812815 }`\n- `solve({ seedHigh: -1, seedLow: -1, length: 4, lanes: [1625958382, -1379879467, -1028477379, 668265294, -1, -1, 1640531534, 2048144760], pending: new Uint8Array([7, 18, 29, 40]) })` returns `{ high: 1388445294, low: 3969854173 }`",
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.xxh64DigestPair as any)(...a); }",
    cases: [
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 0,
            length: 0,
            lanes: [1625958382, -1379879466, -1028477379, 668265295, 0, 0, 1640531534, 2048144761],
            pending: {
              $bytes: [],
            },
          },
        ],
        returns: {
          high: 4014398263,
          low: 1373170073,
        },
      },
      {
        args: [
          {
            seedHigh: 1,
            seedLow: 5,
            length: 11,
            lanes: [1625958383, -1379879461, -1028477378, 668265300, 1, 5, 1640531535, 2048144766],
            pending: {
              $bytes: [104, 101, 108, 108, 111, 32, 119, 111, 114, 108, 100],
            },
          },
        ],
        returns: {
          high: 1532074506,
          low: 2512363809,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 0,
            length: 40,
            lanes: [
              1226132208, 697142469, -1202914984, 1463604499, -232649248, 215186558, 942127840,
              1507174159,
            ],
            pending: {
              $bytes: [167, 180, 193, 206, 219, 232, 245, 2],
            },
          },
        ],
        returns: {
          high: 3299023337,
          low: 1322812815,
        },
      },
      {
        args: [
          {
            seedHigh: -1,
            seedLow: -1,
            length: 4,
            lanes: [
              1625958382, -1379879467, -1028477379, 668265294, -1, -1, 1640531534, 2048144760,
            ],
            pending: {
              $bytes: [7, 18, 29, 40],
            },
          },
        ],
        returns: {
          high: 1388445294,
          low: 3969854173,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 0,
            length: 3,
            lanes: [1625958382, -1379879466, -1028477379, 668265295, 0, 0, 1640531534, 2048144761],
            pending: {
              $bytes: [97, 98, 99],
            },
          },
        ],
        returns: {
          high: 1153182965,
          low: 2910259609,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 0,
            length: 32,
            lanes: [
              740133451, -1887062941, -2122843510, 322611609, 1276242497, -529135643, -1586734464,
              1680538907,
            ],
            pending: {
              $bytes: [],
            },
          },
        ],
        returns: {
          high: 2272194125,
          low: 2239725534,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 0,
            length: 1,
            lanes: [1625958382, -1379879466, -1028477379, 668265295, 0, 0, 1640531534, 2048144761],
            pending: {
              $bytes: [97],
            },
          },
        ],
        returns: {
          high: 3528377585,
          low: 2844552795,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 42,
            length: 8,
            lanes: [1625958382, -1379879424, -1028477379, 668265337, 0, 42, 1640531534, 2048144803],
            pending: {
              $bytes: [7, 36, 65, 94, 123, 152, 181, 210],
            },
          },
        ],
        returns: {
          high: 4292110008,
          low: 4236235780,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 7,
            length: 31,
            lanes: [1625958382, -1379879459, -1028477379, 668265302, 0, 7, 1640531534, 2048144768],
            pending: {
              $bytes: [
                7, 12, 17, 22, 27, 32, 37, 42, 47, 52, 57, 62, 67, 72, 77, 82, 87, 92, 97, 102, 107,
                112, 117, 122, 127, 132, 137, 142, 147, 152, 157,
              ],
            },
          },
        ],
        returns: {
          high: 2497920555,
          low: 2235613005,
        },
      },
      {
        args: [
          {
            seedHigh: -1640531535,
            seedLow: -2048144761,
            length: 64,
            lanes: [
              -2015119052, -1918751265, 1328575634, -671069102, -188287226, -1625063890,
              -1171902169, -704965642,
            ],
            pending: {
              $bytes: [],
            },
          },
        ],
        returns: {
          high: 1257615039,
          low: 167745376,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 123456789,
            length: 77,
            lanes: [
              389328697, -529077245, 104185791, -1423213831, -1636615636, 217483583, 771475943,
              1551656180,
            ],
            pending: {
              $bytes: [199, 230, 5, 36, 67, 98, 129, 160, 191, 222, 253, 28, 59],
            },
          },
        ],
        returns: {
          high: 3311145258,
          low: 2785561670,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 0,
            length: 1000,
            lanes: [
              1630404410, -1633932766, -789299976, -813343273, 1915472360, -956813422, -498033837,
              1472836365,
            ],
            pending: {
              $bytes: [103, 204, 49, 150, 251, 96, 197, 42],
            },
          },
        ],
        returns: {
          high: 3545648376,
          low: 1027468564,
        },
      },
      {
        args: [
          {
            seedHigh: 0,
            seedLow: 0,
            length: 43,
            lanes: [
              469328338, -1892019043, 198281890, -296906721, -1719208548, -989962120, 2046297237,
              -864109450,
            ],
            pending: {
              $bytes: [104, 101, 32, 108, 97, 122, 121, 32, 100, 111, 103],
            },
          },
        ],
        returns: {
          high: 186920246,
          low: 534409660,
        },
      },
    ],
    candidate: 9,
    readable: false,
  },
  {
    id: "check-time-based-uuid-string",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "is-uuid@1.0.2/lib/is-uuid.js#v1",
      name: "v1",
    },
    spec: 'Write `export function solve(s: string): boolean` that returns whether `s` is a version 1 (time-based) UUID of the RFC 4122 variant, written in RFC 4122\'s string form (32 hex digits grouped 8-4-4-4-12 with hyphens).\n\nOwn choices: hex letters may be upper, lower or mixed case; only that bare form counts, so braces, a `urn:uuid:` prefix, missing hyphens and any leading or trailing whitespace or newline make the answer `false`; the nil UUID is `false`.\n\nExamples:\n- `solve("857b3f0a-a777-11e5-bf7f-feff819cdc9f")` returns `true`\n- `solve("857B3F0A-A777-11E5-BF7F-FEFF819CDC9F")` returns `true`\n- `solve("c51c80c2-66a1-442a-91e2-4f55b4256a72")` returns `false`\n- `solve("857b3f0a-a777-11e5-cf7f-feff819cdc9f")` returns `false`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.v1 as any)(...a); }",
    cases: [
      {
        args: ["857b3f0a-a777-11e5-bf7f-feff819cdc9f"],
        returns: true,
      },
      {
        args: ["857B3F0A-A777-11E5-BF7F-FEFF819CDC9F"],
        returns: true,
      },
      {
        args: ["c51c80c2-66a1-442a-91e2-4f55b4256a72"],
        returns: false,
      },
      {
        args: ["857b3f0a-a777-11e5-cf7f-feff819cdc9f"],
        returns: false,
      },
      {
        args: ["{857b3f0a-a777-11e5-bf7f-feff819cdc9f}"],
        returns: false,
      },
      {
        args: ["857b3f0a-a777-11e5-7f7f-feff819cdc9f"],
        returns: false,
      },
      {
        args: ["urn:uuid:857b3f0a-a777-11e5-bf7f-feff819cdc9f"],
        returns: false,
      },
      {
        args: ["857b3f0a-a777-11e5-bf7f-feff819cdc9f\n"],
        returns: false,
      },
      {
        args: [" 857b3f0a-a777-11e5-bf7f-feff819cdc9f"],
        returns: false,
      },
      {
        args: ["857b3f0aa77711e5bf7ffeff819cdc9f"],
        returns: false,
      },
      {
        args: ["00000000-0000-0000-0000-000000000000"],
        returns: false,
      },
      {
        args: ["857b3f0a-a777-11e5-Af7f-feFF819cdc9f"],
        returns: true,
      },
      {
        args: ["857b3f0g-a777-11e5-bf7f-feff819cdc9f"],
        returns: false,
      },
      {
        args: ["857b3f0a-a777-11e5-9f7f-feff819cdc9"],
        returns: false,
      },
      {
        args: ["9a7b330a-a736-21e5-af7f-feaf819cdc9f"],
        returns: false,
      },
      {
        args: [""],
        returns: false,
      },
    ],
    candidate: 10,
    readable: true,
  },
  {
    id: "normalize-semver-string",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "semver-ts@1.0.3/dist/index.cjs#clean",
      name: "clean",
    },
    spec: 'Write `export function solve(version: string): string | null` that normalizes a version string to a strict Semantic Versioning 2.0.0 version.\n\nFirst trim surrounding whitespace, then remove every leading `=` and lowercase `v` character (any number, in any order). What remains must be a valid SemVer 2.0.0 version exactly; otherwise return `null`. Beyond the standard: reject (return `null`) a major, minor or patch number greater than `Number.MAX_SAFE_INTEGER`, and return `major.minor.patch` plus `-prerelease` if present, with any build metadata dropped.\n\nExamples:\n- `solve("  =v1.2.3  ")` returns `"1.2.3"`\n- `solve("v1.2.3-beta.1+build.5")` returns `"1.2.3-beta.1"`\n- `solve("01.2.3")` returns `null`\n- `solve("9007199254740992.0.0")` returns `null`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.clean as any)(...a); }",
    cases: [
      {
        args: ["  =v1.2.3  "],
        returns: "1.2.3",
      },
      {
        args: ["v1.2.3-beta.1+build.5"],
        returns: "1.2.3-beta.1",
      },
      {
        args: ["01.2.3"],
        returns: null,
      },
      {
        args: ["9007199254740992.0.0"],
        returns: null,
      },
      {
        args: ["1.2"],
        returns: null,
      },
      {
        args: ["vv==v1.0.0"],
        returns: "1.0.0",
      },
      {
        args: ["1.0.0-alpha-1.x"],
        returns: "1.0.0-alpha-1.x",
      },
      {
        args: ["1.0.0-01"],
        returns: null,
      },
      {
        args: ["1.0.0+20130313144700"],
        returns: "1.0.0",
      },
      {
        args: ["9007199254740991.0.0"],
        returns: "9007199254740991.0.0",
      },
      {
        args: ["V1.2.3"],
        returns: null,
      },
      {
        args: ["1.2.3-"],
        returns: null,
      },
      {
        args: ["\t2.0.0-rc.1\n"],
        returns: "2.0.0-rc.1",
      },
      {
        args: ["1.2.3.4"],
        returns: null,
      },
      {
        args: ["1.2.3-0.3.7"],
        returns: "1.2.3-0.3.7",
      },
    ],
    candidate: 11,
    readable: false,
  },
  {
    id: "base64-encode-bytes-or-text",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "b64web@1.1.0/lib/b64web.js#encode",
      name: "encode",
    },
    spec: 'Write `export function solve(data: string | Uint8Array, opts?: { urlsafe?: boolean; nopadding?: boolean }): string` that encodes `data` as Base64 (RFC 4648, section 4), with `=` padding by default. A string is first converted to its UTF-8 bytes. With `urlsafe: true`, use the URL- and filename-safe alphabet (RFC 4648, section 5) instead; padding is still kept. With `nopadding: true`, leave out all `=` padding. Either option may be combined with the other, and a missing `opts` or a missing/false option means the default. Empty input gives `""`.\n\nExamples:\n- `solve("héllo ✓")` returns `"aMOpbGxvIOKckw=="`\n- `solve(new Uint8Array([248, 255, 255, 255]), { urlsafe: true })` returns `"-P___w=="`\n- `solve("foob", { nopadding: true })` returns `"Zm9vYg"`\n- `solve(new Uint8Array([251, 255, 191]), { urlsafe: true, nopadding: true })` returns `"-_-_"`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.encode as any)(...a); }",
    cases: [
      {
        args: ["héllo ✓"],
        returns: "aMOpbGxvIOKckw==",
      },
      {
        args: [
          {
            $bytes: [248, 255, 255, 255],
          },
          {
            urlsafe: true,
          },
        ],
        returns: "-P___w==",
      },
      {
        args: [
          "foob",
          {
            nopadding: true,
          },
        ],
        returns: "Zm9vYg",
      },
      {
        args: [
          {
            $bytes: [251, 255, 191],
          },
          {
            urlsafe: true,
            nopadding: true,
          },
        ],
        returns: "-_-_",
      },
      {
        args: [""],
        returns: "",
      },
      {
        args: [
          {
            $bytes: [],
          },
        ],
        returns: "",
      },
      {
        args: ["foobar"],
        returns: "Zm9vYmFy",
      },
      {
        args: [
          {
            $bytes: [0, 1, 2, 3, 4],
          },
        ],
        returns: "AAECAwQ=",
      },
      {
        args: [
          {
            $bytes: [251, 239, 190],
          },
          {},
        ],
        returns: "++++",
      },
      {
        args: [
          "😁 💣!",
          {
            urlsafe: true,
            nopadding: true,
          },
        ],
        returns: "8J-YgSDwn5KjIQ",
      },
      {
        args: [
          {
            $bytes: [255, 254],
          },
          {
            urlsafe: false,
            nopadding: false,
          },
        ],
        returns: "//4=",
      },
      {
        args: [
          "fo",
          {
            nopadding: true,
          },
        ],
        returns: "Zm8",
      },
      {
        args: [
          {
            $bytes: [63, 255, 254, 62],
          },
        ],
        returns: "P//+Pg==",
      },
    ],
    candidate: 12,
    readable: true,
  },
  {
    id: "json-keys-missing-from-other",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "rfc6902@6.0.0/diff.js#subtract",
      name: "subtract",
    },
    spec: 'Write `export function solve(a: Record<string, any>, b: Record<string, any>): string[]` that lists the keys present in object `a` but not present in object `b`, judged the way JSON serialization sees keys: a key is present in an object only if it is an own property of that object and its value is not `undefined` (a `null`, `0`, `false` or `""` value still counts as present). The values themselves are never compared. Return the keys in the order JavaScript enumerates `a`\'s own keys (integer-like keys first in ascending numeric order, then the other keys in insertion order).\n\nExamples:\n- `solve({ a: 1, b: 2, c: 3 }, { b: 9 })` returns `["a", "c"]`\n- `solve({ a: undefined, b: 1 }, {})` returns `["b"]`\n- `solve({ a: 1, b: 2 }, { a: undefined })` returns `["a", "b"]`\n- `solve({ b: 1, "2": 1, a: 1, "1": 1 }, {})` returns `["1", "2", "b", "a"]`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.subtract as any)(...a); }",
    cases: [
      {
        args: [
          {
            a: 1,
            b: 2,
            c: 3,
          },
          {
            b: 9,
          },
        ],
        returns: ["a", "c"],
      },
      {
        args: [
          {
            a: {
              $type: "undefined",
            },
            b: 1,
          },
          {},
        ],
        returns: ["b"],
      },
      {
        args: [
          {
            a: 1,
            b: 2,
          },
          {
            a: {
              $type: "undefined",
            },
          },
        ],
        returns: ["a", "b"],
      },
      {
        args: [
          {
            1: 1,
            2: 1,
            b: 1,
            a: 1,
          },
          {},
        ],
        returns: ["1", "2", "b", "a"],
      },
      {
        args: [
          {
            a: null,
            b: 0,
          },
          {},
        ],
        returns: ["a", "b"],
      },
      {
        args: [
          {
            a: 1,
            b: 2,
          },
          {
            a: null,
            b: false,
          },
        ],
        returns: [],
      },
      {
        args: [
          {},
          {
            a: 1,
          },
        ],
        returns: [],
      },
      {
        args: [
          {
            x: 0,
            y: false,
            z: "",
          },
          {
            y: "",
            w: 1,
          },
        ],
        returns: ["x", "z"],
      },
      {
        args: [
          {
            9: 1,
            10: 1,
            "-1": 1,
            "01": 1,
            k: 1,
          },
          {
            9: 1,
          },
        ],
        returns: ["10", "-1", "01", "k"],
      },
      {
        args: [
          {
            a: {
              b: 1,
            },
            c: [1],
          },
          {
            a: {},
          },
        ],
        returns: ["c"],
      },
      {
        args: [
          {
            p: 1,
            q: 2,
          },
          {
            p: 1,
            q: 2,
          },
        ],
        returns: [],
      },
      {
        args: [
          {
            "": 1,
            "a b": 2,
          },
          {
            "a b": {
              $type: "undefined",
            },
          },
        ],
        returns: ["", "a b"],
      },
    ],
    candidate: 13,
    readable: false,
  },
  {
    id: "email-dedup-key",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@magikmaker/email-validator@0.1.0/dist/canonical-CV9twNO3.cjs#canonicalEmailKey",
      name: "canonicalEmailKey",
    },
    spec: 'Write `export function solve(email: string): string` that returns a de-duplication key for an email address, so that variants of one mailbox give the same key.\n\nFirst trim surrounding whitespace and lowercase the whole string. If it has no `@`, return it as it is now. Otherwise split it at the last `@` into local part and domain, and choose by the domain (exact match, no subdomains):\n- Tuta (`tuta.com`, `tuta.io`, `tutanota.com`, `tutanota.de`, `tutamail.com`, `keemail.me`): return `local@domain` unchanged.\n- Gmail (`gmail.com`, `googlemail.com`): drop the plus tag (everything from the first `+` in the local part, which may leave it empty), then remove every `.` from the local part (other characters stay), and use `gmail.com` as the domain.\n- Proton (`proton.me`, `protonmail.com`, `protonmail.ch`, `pm.me`): drop the plus tag, then remove every `.`, `_` and `-` from the local part; the domain stays as it is.\n- Any other domain: drop the plus tag only; dots and the domain stay.\n\nReturn `local@domain`.\n\nExamples:\n- `solve("  Anna.Lund+promo@GoogleMail.com ")` returns `"annalund@gmail.com"`\n- `solve("j.doe-x_y+news@protonmail.ch")` returns `"jdoexy@protonmail.ch"`\n- `solve("First.Last+tag@Tutanota.de")` returns `"first.last+tag@tutanota.de"`\n- `solve("No.At.Sign+x ")` returns `"no.at.sign+x"`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.canonicalEmailKey as any)(...a); }",
    cases: [
      {
        args: ["  Anna.Lund+promo@GoogleMail.com "],
        returns: "annalund@gmail.com",
      },
      {
        args: ["j.doe-x_y+news@protonmail.ch"],
        returns: "jdoexy@protonmail.ch",
      },
      {
        args: ["First.Last+tag@Tutanota.de"],
        returns: "first.last+tag@tutanota.de",
      },
      {
        args: ["No.At.Sign+x "],
        returns: "no.at.sign+x",
      },
      {
        args: ["a.b+c+d@Example.ORG"],
        returns: "a.b@example.org",
      },
      {
        args: ["Mr.Smith+work@hotmail.com"],
        returns: "mr.smith@hotmail.com",
      },
      {
        args: ["x.y_z@pm.me"],
        returns: "xyz@pm.me",
      },
      {
        args: ['"odd@name"+t@gmail.com'],
        returns: '"odd@name"@gmail.com',
      },
      {
        args: ["+only@gmail.com"],
        returns: "@gmail.com",
      },
      {
        args: ["ma.ry+1@keemail.me"],
        returns: "ma.ry+1@keemail.me",
      },
      {
        args: ["a-b.c+x@gmail.com"],
        returns: "a-bc@gmail.com",
      },
      {
        args: ["a_b.c-d+q@Proton.Me"],
        returns: "abcd@proton.me",
      },
      {
        args: ["P.Q+r@tuta.io"],
        returns: "p.q+r@tuta.io",
      },
      {
        args: ["plain@sub.gmail.com"],
        returns: "plain@sub.gmail.com",
      },
    ],
    candidate: 14,
    readable: true,
  },
  {
    id: "parse-byte-size-string",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@tkh44/bytes@1.0.1/dist/index.js#parse",
      name: "parse",
    },
    spec: 'Write `export function solve(text: string): number | undefined` that turns a human-written data size such as "1.5 KB" into a number of bytes, using binary multiples (1 KB = 1024 bytes, then MB, GB, TB, PB each 1024 times the previous).\n\nThe whole string, compared case-insensitively, must be: an optional `-`, then a decimal number made of digits with at most one `.` that must be followed by at least one digit (a leading `.` as in `.5` is allowed; `1.`, a `+` sign, exponents and thousands separators are not), then zero or more spaces, then an optional unit. Units: `b`, `byte`, `bytes` (or no unit) mean bytes; `k`, `kb`, `kilo`, `kilobyte`, `kilobytes`; likewise `m`/`mb`/`mega`/`megabyte`/`megabytes`, `g`/`gb`/`giga`/`gigabyte`/`gigabytes`, `t`/`tb`/`tera`/`terabyte`/`terabytes`, `p`/`pb`/`peta`/`petabyte`/`petabytes`. Nothing else may appear, not even leading or trailing spaces. Return the number times the unit\'s multiplier (no rounding), or `undefined` if the string does not match.\n\nExamples:\n- `solve("1.5 KB")` returns `1536`\n- `solve("2 gigabytes")` returns `2147483648`\n- `solve(".5 mb")` returns `524288`\n- `solve("1 MB foo")` returns `undefined`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.parse as any)(...a); }",
    cases: [
      {
        args: ["1.5 KB"],
        returns: 1536,
      },
      {
        args: ["2 gigabytes"],
        returns: 2147483648,
      },
      {
        args: [".5 mb"],
        returns: 524288,
      },
      {
        args: ["1 MB foo"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["10"],
        returns: 10,
      },
      {
        args: ["512b"],
        returns: 512,
      },
      {
        args: ["-3kb"],
        returns: -3072,
      },
      {
        args: ["4 Kilo"],
        returns: 4096,
      },
      {
        args: ["2TB"],
        returns: 2199023255552,
      },
      {
        args: ["1petabyte"],
        returns: 1125899906842624,
      },
      {
        args: ["7 bytes"],
        returns: 7,
      },
      {
        args: ["1  GB"],
        returns: 1073741824,
      },
      {
        args: ["3 k"],
        returns: 3072,
      },
      {
        args: ["1."],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: [" 1kb"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["1e3"],
        returns: {
          $type: "undefined",
        },
      },
    ],
    candidate: 15,
    readable: true,
  },
  {
    id: "byte-size-convert-both-ways",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "bytes@3.1.2/index.js#bytes",
      name: "bytes",
    },
    spec: 'Write `export function solve(value: unknown): string | number | null` that converts between byte counts and human-readable sizes, using binary units: B = 1, KB = 1024, MB = 1024^2, GB = 1024^3, TB = 1024^4, PB = 1024^5.\n\n- A number is formatted: pick the largest unit whose size is at most the absolute value (B below 1024, PB caps), divide, round to at most 2 decimal places and drop trailing zeros (and a bare trailing point), then append the unit in upper case with no space. A negative number keeps its minus sign. A non-finite number gives `null`.\n- A string is parsed: if the whole string is an optional `+`/`-` sign, digits with an optional `.digits` fraction, any number of spaces, then one of `kb`, `mb`, `gb`, `tb`, `pb` (any letter case), the result is that value times the unit, rounded down (toward negative infinity, so `"-1.3kb"` gives -1332). Any other string is read as a base-10 integer from its start, as `parseInt(s, 10)` does (so `"1.5"` gives 1 and `"5b"` gives 5), and gives `null` if no integer can be read.\n- Any other type of value gives `null`.\n\nExamples:\n- `solve(1024)` returns `"1KB"`\n- `solve(-1572864)` returns `"-1.5MB"`\n- `solve("1.5 mb")` returns `1572864`\n- `solve("12abc")` returns `12`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.bytes as any)(...a); }",
    cases: [
      {
        args: [1024],
        returns: "1KB",
      },
      {
        args: [-1572864],
        returns: "-1.5MB",
      },
      {
        args: ["1.5 mb"],
        returns: 1572864,
      },
      {
        args: ["12abc"],
        returns: 12,
      },
      {
        args: [0],
        returns: "0B",
      },
      {
        args: [1000],
        returns: "1000B",
      },
      {
        args: [1023.5],
        returns: "1023.5B",
      },
      {
        args: [1234567],
        returns: "1.18MB",
      },
      {
        args: [3377699720527872000],
        returns: "3000PB",
      },
      {
        args: ["10KB"],
        returns: 10240,
      },
      {
        args: ["-1.3kb"],
        returns: -1332,
      },
      {
        args: ["1.5"],
        returns: 1,
      },
      {
        args: ["5b"],
        returns: 5,
      },
      {
        args: ["abc"],
        returns: null,
      },
      {
        args: ["+2TB"],
        returns: 2199023255552,
      },
      {
        args: [null],
        returns: null,
      },
    ],
    candidate: 16,
    readable: true,
  },
  {
    id: "utf8-text-to-unpadded-base64url",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@lp-labs/base64url-text-codec@0.1.0/dist/cjs/index.js#encodeBase64Url",
      name: "encodeBase64Url",
    },
    spec: 'Write `export function solve(text: string): string` that encodes the text as UTF-8 and returns those bytes in base64url (RFC 4648, section 5) without `=` padding.\n\nThe function\'s own choices: a lone (unpaired) surrogate is encoded as U+FFFD, as `TextEncoder` does; the empty string gives `""`; if the argument is not a string, throw a `TypeError`.\n\nExamples:\n- `solve("Hello, 世界")` returns `"SGVsbG8sIOS4lueVjA"`\n- `solve("??>")` returns `"Pz8-"`\n- `solve("\\uD800")` returns `"77-9"`\n- `solve(123)` throws a `TypeError`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.encodeBase64Url as any)(...a); }",
    cases: [
      {
        args: ["Hello, 世界"],
        returns: "SGVsbG8sIOS4lueVjA",
      },
      {
        args: ["??>"],
        returns: "Pz8-",
      },
      {
        args: ["\ud800"],
        returns: "77-9",
      },
      {
        args: [123],
        throws: true,
      },
      {
        args: [""],
        returns: "",
      },
      {
        args: ["f"],
        returns: "Zg",
      },
      {
        args: ["fo"],
        returns: "Zm8",
      },
      {
        args: ["foo"],
        returns: "Zm9v",
      },
      {
        args: ["???"],
        returns: "Pz8_",
      },
      {
        args: ["😀"],
        returns: "8J-YgA",
      },
      {
        args: ["a\udc00b"],
        returns: "Ye-_vWI",
      },
      {
        args: ["café au lait"],
        returns: "Y2Fmw6kgYXUgbGFpdA",
      },
      {
        args: ["\u0000"],
        returns: "AA",
      },
      {
        args: [null],
        throws: true,
      },
    ],
    candidate: 17,
    readable: true,
  },
  {
    id: "check-uuid-string-by-version",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "lil-uuid@0.1.1/uuid.js#isUUID",
      name: "isUUID",
    },
    spec: 'Write `export function solve(str: string, version?: number): boolean` that tells whether `str` is, in its entirety, a UUID in the RFC 4122 string form (8-4-4-4-12 hex digits with hyphens; no braces, no `urn:uuid:` prefix, no surrounding text), with hex digits accepted in either case.\n\nThe function\'s own choices:\n- With no `version` (or `0`), any hex digits in that layout pass: neither the version digit nor the variant is checked.\n- With `version` 3, the version digit must be `3`; the variant is not checked.\n- With `version` 4 or 5, the version digit must match and the variant must be the RFC 4122 one (first digit of the fourth group is 8, 9, a or b).\n- Any other `version` gives `false`.\n\nExamples:\n- `solve("f47ac10b-58cc-4372-c567-0e02b2c3d479")` returns `true`\n- `solve("a3bb189e-8bf9-3888-1912-ace4e6543002", 3)` returns `true`\n- `solve("f47ac10b-58cc-4372-c567-0e02b2c3d479", 4)` returns `false`\n- `solve("f47ac10b-58cc-1372-a567-0e02b2c3d479", 1)` returns `false`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.isUUID as any)(...a); }",
    cases: [
      {
        args: ["f47ac10b-58cc-4372-c567-0e02b2c3d479"],
        returns: true,
      },
      {
        args: ["a3bb189e-8bf9-3888-1912-ace4e6543002", 3],
        returns: true,
      },
      {
        args: ["f47ac10b-58cc-4372-c567-0e02b2c3d479", 4],
        returns: false,
      },
      {
        args: ["f47ac10b-58cc-1372-a567-0e02b2c3d479", 1],
        returns: false,
      },
      {
        args: ["f47ac10b-58cc-4372-a567-0e02b2c3d479"],
        returns: true,
      },
      {
        args: ["f47ac10b-58cc-4372-a567-0e02b2c3d479", 5],
        returns: false,
      },
      {
        args: ["a3bb189e-8bf9-3888-1912-ace4e6543002", 4],
        returns: false,
      },
      {
        args: ["zzzzzzzz-58cc-4372-a567-0e02b2c3d479"],
        returns: false,
      },
      {
        args: ["F47AC10B-58CC-4372-A567-0E02B2C3D479", 4],
        returns: true,
      },
      {
        args: ["00000000-0000-0000-0000-000000000000"],
        returns: true,
      },
      {
        args: ["886313e1-3b8a-5372-9b90-0c9aee199e5d", 5],
        returns: true,
      },
      {
        args: ["886313e1-3b8a-5372-9b90-0c9aee199e5d", 4],
        returns: false,
      },
      {
        args: ["f47ac10b58cc4372a5670e02b2c3d479"],
        returns: false,
      },
      {
        args: ["{f47ac10b-58cc-4372-a567-0e02b2c3d479}"],
        returns: false,
      },
      {
        args: ["f47ac10b-58cc-4372-a567-0e02b2c3d479", 1],
        returns: false,
      },
      {
        args: ["", 4],
        returns: false,
      },
    ],
    candidate: 18,
    readable: false,
  },
  {
    id: "duration-object-to-milliseconds",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@sindresorhus/to-milliseconds@2.0.0/index.js#toMilliseconds",
      name: "toMilliseconds",
    },
    spec: 'Write `export function solve(duration: object): number` that converts a duration object to a total number of milliseconds. The object\'s own keys may be any of `days`, `hours`, `minutes`, `seconds`, `milliseconds`, `microseconds` and `nanoseconds` (exact, case-sensitive names), each present at most once; the result is the sum of every value converted to milliseconds (a day is 24 hours; microseconds and nanoseconds give fractional milliseconds, not rounded). Values may be negative or fractional, and an empty object gives `0`. Throw if any value is not of type `number` (including `null`), or if any key is not one of the seven names.\n\nExamples:\n- `solve({ days: 15, hours: 11, minutes: 23, seconds: 20, milliseconds: 1 })` returns `1337000001`\n- `solve({ microseconds: 1500, nanoseconds: 250000 })` returns `1.75`\n- `solve({ seconds: 1, weeks: 2 })` throws\n- `solve({ minutes: "5" })` throws',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.toMilliseconds as any)(...a); }",
    cases: [
      {
        args: [
          {
            days: 15,
            hours: 11,
            minutes: 23,
            seconds: 20,
            milliseconds: 1,
          },
        ],
        returns: 1337000001,
      },
      {
        args: [
          {
            microseconds: 1500,
            nanoseconds: 250000,
          },
        ],
        returns: 1.75,
      },
      {
        args: [
          {
            seconds: 1,
            weeks: 2,
          },
        ],
        throws: true,
      },
      {
        args: [
          {
            minutes: "5",
          },
        ],
        throws: true,
      },
      {
        args: [{}],
        returns: 0,
      },
      {
        args: [
          {
            minutes: 2,
          },
        ],
        returns: 120000,
      },
      {
        args: [
          {
            hours: -1,
            minutes: 30,
          },
        ],
        returns: -1800000,
      },
      {
        args: [
          {
            days: 0.5,
          },
        ],
        returns: 43200000,
      },
      {
        args: [
          {
            nanoseconds: 3000000,
          },
        ],
        returns: 3,
      },
      {
        args: [
          {
            milliseconds: 250,
            microseconds: 500,
          },
        ],
        returns: 250.5,
      },
      {
        args: [
          {
            seconds: 2,
            minutes: 1,
            hours: 1,
            days: 1,
          },
        ],
        returns: 90062000,
      },
      {
        args: [
          {
            hours: null,
          },
        ],
        throws: true,
      },
      {
        args: [
          {
            Seconds: 1,
          },
        ],
        throws: true,
      },
      {
        args: [
          {
            seconds: 2.5,
            milliseconds: -500,
          },
        ],
        returns: 2000,
      },
    ],
    candidate: 19,
    readable: false,
  },
  {
    id: "semver-string-validity-check",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "semver-parser@4.2.2/modules/semver.js#isValidSemVer",
      name: "isValidSemVer",
    },
    spec: 'Write `export function solve(version: string, strict?: boolean): boolean` that returns whether `version` is a valid Semantic Versioning 2.0.0 version string (the full `MAJOR.MINOR.PATCH[-pre-release][+build]` form of semver.org).\n\nChoices beside the standard:\n- Unless `strict` is `true` (it defaults to `false`), a single leading `v` or `V` is allowed before the version; with `strict` true no prefix is allowed.\n- The whole string must match: no trimming, no surrounding whitespace.\n- If `version` is not a string, throw a `TypeError`.\n\nExamples:\n- `solve("1.0.0-alpha.1+build.001")` returns `true`\n- `solve("v1.2.3")` returns `true`\n- `solve("v1.2.3", true)` returns `false`\n- `solve("1.02.3")` returns `false`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.isValidSemVer as any)(...a); }",
    cases: [
      {
        args: ["1.0.0-alpha.1+build.001"],
        returns: true,
      },
      {
        args: ["v1.2.3"],
        returns: true,
      },
      {
        args: ["v1.2.3", true],
        returns: false,
      },
      {
        args: ["1.02.3"],
        returns: false,
      },
      {
        args: ["V2.0.0"],
        returns: true,
      },
      {
        args: ["1.0.0-01"],
        returns: false,
      },
      {
        args: ["1.0.0-0a.x-y"],
        returns: true,
      },
      {
        args: ["1.2"],
        returns: false,
      },
      {
        args: ["1.0.0+"],
        returns: false,
      },
      {
        args: ["1.0.0-alpha..1"],
        returns: false,
      },
      {
        args: ["1.0.0-RC.1+Exp.SHA.5114f85"],
        returns: true,
      },
      {
        args: [" 1.2.3"],
        returns: false,
      },
      {
        args: ["1.2.3", true],
        returns: true,
      },
      {
        args: ["vv1.2.3"],
        returns: false,
      },
      {
        args: ["1.0.0-alpha_1"],
        returns: false,
      },
      {
        args: [42],
        throws: true,
      },
    ],
    candidate: 20,
    readable: true,
  },
  {
    id: "uuid-v6-to-v1-string",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "uuid@14.0.3/dist-node/v6ToV1.js#v6ToV1",
      name: "v6ToV1",
    },
    spec: 'Write `export function solve(uuid: string): string` that converts a version 6 UUID string to the version 1 UUID with the same timestamp, clock sequence and node, as RFC 9562 defines the two layouts.\n\nYour own choices beside the RFC:\n- Input must be in the canonical 8-4-4-4-12 hyphenated hex form (any letter case, no braces); its version digit must be 1-8 and its variant digit (first of the fourth group) must be 8, 9, a or b, except that the nil UUID (all 0) and the max UUID (all f) are also accepted. Anything else throws a TypeError.\n- The input\'s version digit is not checked to be 6: it is ignored, and the input is read as if it were a v6 layout.\n- The output\'s version digit is always 1 (this applies to nil and max too); the last two groups (variant, clock sequence, node) are copied unchanged. Output is lowercase.\n\nExamples:\n- `solve("1ef22c49-2f62-6d9e-97e9-325096b39f47")` returns `"92f62d9e-22c4-11ef-97e9-325096b39f47"`\n- `solve("1EF22C49-2F62-6D9E-97E9-325096B39F47")` returns `"92f62d9e-22c4-11ef-97e9-325096b39f47"`\n- `solve("00000000-0000-0000-0000-000000000000")` returns `"00000000-0000-1000-0000-000000000000"`\n- `solve("1ef22c49-2f62-6d9e-c7e9-325096b39f47")` throws',
    referenceGlue: "export function solve(...a: any[]) { return (lib.v6ToV1 as any)(...a); }",
    cases: [
      {
        args: ["1ef22c49-2f62-6d9e-97e9-325096b39f47"],
        returns: "92f62d9e-22c4-11ef-97e9-325096b39f47",
      },
      {
        args: ["1EF22C49-2F62-6D9E-97E9-325096B39F47"],
        returns: "92f62d9e-22c4-11ef-97e9-325096b39f47",
      },
      {
        args: ["00000000-0000-0000-0000-000000000000"],
        returns: "00000000-0000-1000-0000-000000000000",
      },
      {
        args: ["1ef22c49-2f62-6d9e-c7e9-325096b39f47"],
        throws: true,
      },
      {
        args: ["ffffffff-ffff-ffff-ffff-ffffffffffff"],
        returns: "ffffffff-ffff-1fff-ffff-ffffffffffff",
      },
      {
        args: ["01234567-89ab-6cde-8f01-23456789abcd"],
        returns: "789abcde-3456-1012-8f01-23456789abcd",
      },
      {
        args: ["1d4a0f3b-7c21-6e58-b2d4-0a1b2c3d4e5f"],
        returns: "b7c21e58-a0f3-11d4-b2d4-0a1b2c3d4e5f",
      },
      {
        args: ["1ef22c49-2f62-4d9e-97e9-325096b39f47"],
        returns: "92f62d9e-22c4-11ef-97e9-325096b39f47",
      },
      {
        args: ["not-a-uuid"],
        throws: true,
      },
      {
        args: ["1ef22c49-2f62-6d9e-77e9-325096b39f47"],
        throws: true,
      },
      {
        args: ["1ef22c49-2f62-9d9e-97e9-325096b39f47"],
        throws: true,
      },
      {
        args: ["1ef22c492f626d9e97e9325096b39f47"],
        throws: true,
      },
      {
        args: ["1ef22c49-2f62-6d9e-97e9-325096b39f4"],
        throws: true,
      },
      {
        args: ["{1ef22c49-2f62-6d9e-97e9-325096b39f47}"],
        throws: true,
      },
    ],
    candidate: 23,
    readable: true,
  },
  {
    id: "parse-crontab-schedule",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "posix-cron-parser@1.0.0/dist/index.js#parseCron",
      name: "parseCron",
    },
    spec: 'Write `export function solve(expression: string): object` that parses a cron schedule: the standard five-field crontab time specification (POSIX crontab, minute hour day-of-month month day-of-week) with the usual Vixie-cron extensions: `*`, lists, ranges, `/n` steps on `*` or on a range, case-insensitive three-letter English month and weekday names (also as range ends), 0 or 7 for Sunday, and the macros `@yearly`, `@annually`, `@monthly`, `@weekly`, `@daily`, `@midnight`, `@hourly` (matched case-insensitively, standing for their usual five-field equivalents).\n\nYour own choices:\n- The expression is trimmed and fields are split on runs of whitespace. Day-of-month and month are not checked against each other (`29 feb` is fine).\n- On success return `{ minute, hour, dayOfMonth, month, dayOfWeek, expression, isValid: true }` (no `error` key). Each field is `{ raw, values, min, max }`: `raw` is the field text exactly as written (for a macro, the text of its five-field equivalent, e.g. `"0"`, `"*"`), `values` the matching numbers ascending without duplicates, `min`/`max` the field bounds 0-59, 0-23, 1-31, 1-12 and 0-7 (weekday bounds stay 0-7, but a 7 in `values` is replaced by 0). `expression` is the input string unchanged (untrimmed).\n- On failure return the same keys with every field `{ raw: "", values: [], min: 0, max: 0 }`, `expression` unchanged, `isValid: false`, and `error` set to one of: `"Cron expression must have exactly 5 fields"` (also for an empty string); `"Invalid step: N"` for a step of 0; `"Invalid value: X"` for a non-numeric list item X (its text before any step, as written; lowercased in the month and weekday fields); `"Value out of range: X (expected MIN-MAX)"` when a value or range X lies outside the field\'s bounds or a range\'s start exceeds its end.\n\nExamples:\n- `solve("*/15 9-17 * * 1-5")` returns `{"minute":{"raw":"*/15","values":[0,15,30,45],"min":0,"max":59},"hour":{"raw":"9-17","values":[9,10,11,12,13,14,15,16,17],"min":0,"max":23},"dayOfMonth":{"raw":"*","values":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31],"min":1,"max":31},"month":{"raw":"*","values":[1,2,3,4,5,6,7,8,9,10,11,12],"min":1,"max":12},"dayOfWeek":{"raw":"1-5","values":[1,2,3,4,5],"min":0,"max":7},"expression":"*/15 9-17 * * 1-5","isValid":true}`\n- `solve("@weekly")` returns `{"minute":{"raw":"0","values":[0],"min":0,"max":59},"hour":{"raw":"0","values":[0],"min":0,"max":23},"dayOfMonth":{"raw":"*","values":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31],"min":1,"max":31},"month":{"raw":"*","values":[1,2,3,4,5,6,7,8,9,10,11,12],"min":1,"max":12},"dayOfWeek":{"raw":"0","values":[0],"min":0,"max":7},"expression":"@weekly","isValid":true}`\n- `solve("0 12 * JAN,Jul sun,7")` returns `{"minute":{"raw":"0","values":[0],"min":0,"max":59},"hour":{"raw":"12","values":[12],"min":0,"max":23},"dayOfMonth":{"raw":"*","values":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31],"min":1,"max":31},"month":{"raw":"JAN,Jul","values":[1,7],"min":1,"max":12},"dayOfWeek":{"raw":"sun,7","values":[0],"min":0,"max":7},"expression":"0 12 * JAN,Jul sun,7","isValid":true}`\n- `solve("60 * * * *")` returns `{"minute":{"raw":"","values":[],"min":0,"max":0},"hour":{"raw":"","values":[],"min":0,"max":0},"dayOfMonth":{"raw":"","values":[],"min":0,"max":0},"month":{"raw":"","values":[],"min":0,"max":0},"dayOfWeek":{"raw":"","values":[],"min":0,"max":0},"expression":"60 * * * *","isValid":false,"error":"Value out of range: 60 (expected 0-59)"}`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.parseCron as any)(...a); }",
    cases: [
      {
        args: ["*/15 9-17 * * 1-5"],
        returns: {
          minute: {
            raw: "*/15",
            values: [0, 15, 30, 45],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "9-17",
            values: [9, 10, 11, 12, 13, 14, 15, 16, 17],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "*",
            values: [
              1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              25, 26, 27, 28, 29, 30, 31,
            ],
            min: 1,
            max: 31,
          },
          month: {
            raw: "*",
            values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "1-5",
            values: [1, 2, 3, 4, 5],
            min: 0,
            max: 7,
          },
          expression: "*/15 9-17 * * 1-5",
          isValid: true,
        },
      },
      {
        args: ["@weekly"],
        returns: {
          minute: {
            raw: "0",
            values: [0],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "0",
            values: [0],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "*",
            values: [
              1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              25, 26, 27, 28, 29, 30, 31,
            ],
            min: 1,
            max: 31,
          },
          month: {
            raw: "*",
            values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "0",
            values: [0],
            min: 0,
            max: 7,
          },
          expression: "@weekly",
          isValid: true,
        },
      },
      {
        args: ["0 12 * JAN,Jul sun,7"],
        returns: {
          minute: {
            raw: "0",
            values: [0],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "12",
            values: [12],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "*",
            values: [
              1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              25, 26, 27, 28, 29, 30, 31,
            ],
            min: 1,
            max: 31,
          },
          month: {
            raw: "JAN,Jul",
            values: [1, 7],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "sun,7",
            values: [0],
            min: 0,
            max: 7,
          },
          expression: "0 12 * JAN,Jul sun,7",
          isValid: true,
        },
      },
      {
        args: ["60 * * * *"],
        returns: {
          minute: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          hour: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfMonth: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          month: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfWeek: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          expression: "60 * * * *",
          isValid: false,
          error: "Value out of range: 60 (expected 0-59)",
        },
      },
      {
        args: ["  5 4 * * *  "],
        returns: {
          minute: {
            raw: "5",
            values: [5],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "4",
            values: [4],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "*",
            values: [
              1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              25, 26, 27, 28, 29, 30, 31,
            ],
            min: 1,
            max: 31,
          },
          month: {
            raw: "*",
            values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "*",
            values: [0, 1, 2, 3, 4, 5, 6],
            min: 0,
            max: 7,
          },
          expression: "  5 4 * * *  ",
          isValid: true,
        },
      },
      {
        args: ["0 0 1,15 * 5-7"],
        returns: {
          minute: {
            raw: "0",
            values: [0],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "0",
            values: [0],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "1,15",
            values: [1, 15],
            min: 1,
            max: 31,
          },
          month: {
            raw: "*",
            values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "5-7",
            values: [0, 5, 6],
            min: 0,
            max: 7,
          },
          expression: "0 0 1,15 * 5-7",
          isValid: true,
        },
      },
      {
        args: ["* * * *"],
        returns: {
          minute: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          hour: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfMonth: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          month: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfWeek: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          expression: "* * * *",
          isValid: false,
          error: "Cron expression must have exactly 5 fields",
        },
      },
      {
        args: ["*/0 * * * *"],
        returns: {
          minute: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          hour: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfMonth: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          month: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfWeek: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          expression: "*/0 * * * *",
          isValid: false,
          error: "Invalid step: 0",
        },
      },
      {
        args: ["@Daily"],
        returns: {
          minute: {
            raw: "0",
            values: [0],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "0",
            values: [0],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "*",
            values: [
              1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              25, 26, 27, 28, 29, 30, 31,
            ],
            min: 1,
            max: 31,
          },
          month: {
            raw: "*",
            values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "*",
            values: [0, 1, 2, 3, 4, 5, 6],
            min: 0,
            max: 7,
          },
          expression: "@Daily",
          isValid: true,
        },
      },
      {
        args: ["0 0 * * 1-7/2"],
        returns: {
          minute: {
            raw: "0",
            values: [0],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "0",
            values: [0],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "*",
            values: [
              1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              25, 26, 27, 28, 29, 30, 31,
            ],
            min: 1,
            max: 31,
          },
          month: {
            raw: "*",
            values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "1-7/2",
            values: [0, 1, 3, 5],
            min: 0,
            max: 7,
          },
          expression: "0 0 * * 1-7/2",
          isValid: true,
        },
      },
      {
        args: ["30 2 29 feb *"],
        returns: {
          minute: {
            raw: "30",
            values: [30],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "2",
            values: [2],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "29",
            values: [29],
            min: 1,
            max: 31,
          },
          month: {
            raw: "feb",
            values: [2],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "*",
            values: [0, 1, 2, 3, 4, 5, 6],
            min: 0,
            max: 7,
          },
          expression: "30 2 29 feb *",
          isValid: true,
        },
      },
      {
        args: ["0 22-2 * * *"],
        returns: {
          minute: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          hour: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfMonth: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          month: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfWeek: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          expression: "0 22-2 * * *",
          isValid: false,
          error: "Value out of range: 22-2 (expected 0-23)",
        },
      },
      {
        args: ["0\t9 * * mon-FRI"],
        returns: {
          minute: {
            raw: "0",
            values: [0],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "9",
            values: [9],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "*",
            values: [
              1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              25, 26, 27, 28, 29, 30, 31,
            ],
            min: 1,
            max: 31,
          },
          month: {
            raw: "*",
            values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "mon-FRI",
            values: [1, 2, 3, 4, 5],
            min: 0,
            max: 7,
          },
          expression: "0\t9 * * mon-FRI",
          isValid: true,
        },
      },
      {
        args: [""],
        returns: {
          minute: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          hour: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfMonth: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          month: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfWeek: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          expression: "",
          isValid: false,
          error: "Cron expression must have exactly 5 fields",
        },
      },
      {
        args: ["30,5,15,5 * * * *"],
        returns: {
          minute: {
            raw: "30,5,15,5",
            values: [5, 15, 30],
            min: 0,
            max: 59,
          },
          hour: {
            raw: "*",
            values: [
              0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
            ],
            min: 0,
            max: 23,
          },
          dayOfMonth: {
            raw: "*",
            values: [
              1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              25, 26, 27, 28, 29, 30, 31,
            ],
            min: 1,
            max: 31,
          },
          month: {
            raw: "*",
            values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            min: 1,
            max: 12,
          },
          dayOfWeek: {
            raw: "*",
            values: [0, 1, 2, 3, 4, 5, 6],
            min: 0,
            max: 7,
          },
          expression: "30,5,15,5 * * * *",
          isValid: true,
        },
      },
      {
        args: ["0 0 L * *"],
        returns: {
          minute: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          hour: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfMonth: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          month: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          dayOfWeek: {
            raw: "",
            values: [],
            min: 0,
            max: 0,
          },
          expression: "0 0 L * *",
          isValid: false,
          error: "Invalid value: L",
        },
      },
    ],
    candidate: 24,
    readable: false,
  },
];
