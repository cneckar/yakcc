// SPDX-License-Identifier: Apache-2.0
// Held-out set 2 (#2347): written 12-25 after lane:core posted "frozen at 5e616a0d, pin
// starter-pack-2026-12-25-8025552b3630, 93 roots" on #2346, and before any session ran on it.
// B25's shape. Class is set from the pin's bench/starter-pack/admitted.json (at 8025552b) and is never
// changed. Fit cases are the named module's own answers, from the bundle the product serves with the
// reference glue; each fit spec was also checked with an independent from-scratch solution. None tasks
// each carry a reference solution that passes all their cases. Left out: set 1's tasks and roots, the
// README's examples, and every root or task idea an earlier benchmark used.
export const frozen = {
  commit: "5e616a0daa49dcd00d13ef50b2bfe7ac37635c20",
  pin: "starter-pack-2026-12-25-8025552b3630",
  roots: 93,
};

export const tasks = [
  {
    id: "lru-ops",
    class: "fit",
    size: "large",
    // Retired (steward 12-25 18:45 on #1667): `createLRU` left the pack at the 200-root fill
    // (cneckar/yakcc#2648). Its rows stay in the record and are scored; the checks against today's
    // pin skip it.
    retired: "createLRU left the pack at the 200-root fill (#2648)",
    lib: {
      id: "lru.min@1.1.5/lib/index.js#createLRU",
      name: "createLRU",
    },
    spec: 'Write `export function solve(max: number, ops: Array<[string, string | number, number?]>): { results: Array<number | boolean | null>; keys: string[] }` that runs a least-recently-used cache holding at most `max` entries and applies `ops` in order. `["set", key, value]` stores `value` under `key` (replacing any old value) and makes `key` the most recently used; storing a new key while the cache is full first removes the least recently used entry. `["get", key]` gives the value or `null` and makes `key` the most recently used. `["peek", key]` gives the value or `null` without changing recency. `["has", key]` gives `true` or `false` without changing recency. `["delete", key]` removes the entry and gives `true`, or `false` if there was none. `["resize", n]` changes the capacity to `n`, removing least recently used entries until at most `n` remain. `results` holds what each get, peek, has and delete gave, in order; `keys` is the keys left in the cache at the end, sorted ascending. If `max` is not a positive integer, throw.',
    referenceGlue:
      "export function solve(max: number, ops: any[]) { const c: any = lib.createLRU({ max }); const results: any[] = []; for (const [op, k, v] of ops) { if (op === 'set') c.set(k, v); else if (op === 'get') results.push(c.get(k) ?? null); else if (op === 'peek') results.push(c.peek(k) ?? null); else if (op === 'has') results.push(c.has(k)); else if (op === 'delete') results.push(c.delete(k)); else if (op === 'resize') c.resize(k); } return { results, keys: [...c.keys()].sort() }; }",
    cases: [
      {
        args: [
          2,
          [
            ["set", "a", 1],
            ["set", "b", 2],
            ["set", "c", 3],
            ["get", "a"],
            ["get", "b"],
          ],
        ],
        returns: {
          results: [null, 2],
          keys: ["b", "c"],
        },
      },
      {
        args: [
          2,
          [
            ["set", "a", 1],
            ["set", "b", 2],
            ["get", "a"],
            ["set", "c", 3],
            ["has", "b"],
            ["get", "a"],
          ],
        ],
        returns: {
          results: [1, false, 1],
          keys: ["a", "c"],
        },
      },
      {
        args: [
          2,
          [
            ["set", "a", 1],
            ["set", "b", 2],
            ["peek", "a"],
            ["set", "c", 3],
            ["has", "a"],
          ],
        ],
        returns: {
          results: [1, false],
          keys: ["b", "c"],
        },
      },
      {
        args: [
          3,
          [
            ["set", "a", 1],
            ["set", "b", 2],
            ["set", "a", 10],
            ["set", "c", 3],
            ["set", "d", 4],
            ["get", "a"],
            ["get", "b"],
          ],
        ],
        returns: {
          results: [10, null],
          keys: ["a", "c", "d"],
        },
      },
      {
        args: [
          3,
          [
            ["set", "a", 1],
            ["delete", "a"],
            ["delete", "a"],
            ["set", "b", 2],
            ["get", "a"],
          ],
        ],
        returns: {
          results: [true, false, null],
          keys: ["b"],
        },
      },
      {
        args: [
          4,
          [
            ["set", "a", 1],
            ["set", "b", 2],
            ["set", "c", 3],
            ["set", "d", 4],
            ["resize", 2],
            ["get", "c"],
            ["get", "a"],
          ],
        ],
        returns: {
          results: [3, null],
          keys: ["c", "d"],
        },
      },
      {
        args: [
          1,
          [
            ["set", "x", 1],
            ["set", "y", 2],
            ["get", "x"],
            ["get", "y"],
          ],
        ],
        returns: {
          results: [null, 2],
          keys: ["y"],
        },
      },
      {
        args: [
          3,
          [
            ["set", "a", 1],
            ["set", "b", 2],
            ["set", "c", 3],
            ["get", "a"],
            ["set", "d", 4],
            ["set", "e", 5],
            ["has", "a"],
            ["has", "b"],
          ],
        ],
        returns: {
          results: [1, true, false],
          keys: ["a", "d", "e"],
        },
      },
      {
        args: [
          2,
          [
            ["set", "a", 1],
            ["set", "b", 2],
            ["resize", 3],
            ["set", "c", 3],
            ["get", "a"],
            ["get", "b"],
            ["get", "c"],
          ],
        ],
        returns: {
          results: [1, 2, 3],
          keys: ["a", "b", "c"],
        },
      },
      {
        args: [0, [["set", "a", 1]]],
        throws: true,
      },
    ],
  },
  {
    id: "brace-expand",
    class: "fit",
    size: "large",
    lib: {
      id: "glob-to-regex.js@1.3.1/lib/index.js#expandBraces",
      name: "expandBraces",
    },
    spec: "Write `export function solve(pattern: string): string[]` that expands shell-style braces in `pattern`. `{a,b,c}` gives each alternative in order; an alternative may be empty and may itself contain braces. `{1..3}` and `{3..1}` give the integers from the first to the last, inclusive, counting up or down; `{a..c}` and `{c..a}` do the same for single letters. Several groups give every combination, left to right, the leftmost group varying slowest. A brace pair with neither a comma nor a range inside (such as `{x}` or `{}`) stays as literal text. A pattern with no group to expand gives `[pattern]`.",
    referenceGlue: "export function solve(pattern: string) { return lib.expandBraces(pattern); }",
    cases: [
      {
        args: ["a{b,c}d"],
        returns: ["abd", "acd"],
      },
      {
        args: ["{x,y,z}"],
        returns: ["x", "y", "z"],
      },
      {
        args: ["file.{js,ts}"],
        returns: ["file.js", "file.ts"],
      },
      {
        args: ["{a,b}{1,2}"],
        returns: ["a1", "a2", "b1", "b2"],
      },
      {
        args: ["a{b,c{d,e}}f"],
        returns: ["abf", "acdf", "acef"],
      },
      {
        args: ["no-braces"],
        returns: ["no-braces"],
      },
      {
        args: ["{1..3}"],
        returns: ["1", "2", "3"],
      },
      {
        args: ["{3..1}"],
        returns: ["3", "2", "1"],
      },
      {
        args: ["v{1..10}"],
        returns: ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9", "v10"],
      },
      {
        args: ["{c..a}"],
        returns: ["c", "b", "a"],
      },
      {
        args: ["a{,b}c"],
        returns: ["ac", "abc"],
      },
      {
        args: ["{single}"],
        returns: ["{single}"],
      },
      {
        args: ["src/{lib,test}/**/*.{js,mjs}"],
        returns: ["src/lib/**/*.js", "src/lib/**/*.mjs", "src/test/**/*.js", "src/test/**/*.mjs"],
      },
      {
        args: ["a{b}c{d,e}"],
        returns: ["a{b}cd", "a{b}ce"],
      },
      {
        args: ["{a,{b,c}}"],
        returns: ["a", "b", "c"],
      },
    ],
  },
  {
    id: "scc-groups",
    class: "fit",
    size: "large",
    lib: {
      id: "@pnpm/deps.graph-sequencer@1101.0.1/lib/index.js#computeStronglyConnectedComponents",
      name: "computeStronglyConnectedComponents",
    },
    spec: "Write `export function solve(n: number, edges: Array<[number, number]>): number[][]` that returns the strongly connected components of the directed graph with nodes `0..n-1` and an edge from `a` to `b` for each `[a, b]` in `edges`. Two nodes are in the same component when each can reach the other. Every node is in exactly one component (a node on no cycle is a component by itself). Sort the nodes inside each component ascending, and sort the components by their smallest node.",
    referenceGlue:
      "export function solve(n: number, edges: number[][]) { const adj: number[][] = Array.from({ length: n }, () => []); for (const [a, b] of edges) adj[a].push(b); const r = lib.computeStronglyConnectedComponents(adj, new Array(n).fill(false)); const groups = new Map<number, number[]>(); r.componentOf.forEach((c: number, v: number) => { if (!groups.has(c)) groups.set(c, []); groups.get(c)!.push(v); }); return [...groups.values()].map((g) => g.sort((x, y) => x - y)).sort((a, b) => a[0] - b[0]); }",
    cases: [
      {
        args: [
          3,
          [
            [0, 1],
            [1, 2],
            [2, 0],
          ],
        ],
        returns: [[0, 1, 2]],
      },
      {
        args: [
          4,
          [
            [0, 1],
            [1, 2],
            [2, 3],
          ],
        ],
        returns: [[0], [1], [2], [3]],
      },
      {
        args: [
          5,
          [
            [0, 1],
            [1, 0],
            [2, 3],
            [3, 4],
            [4, 2],
            [1, 2],
          ],
        ],
        returns: [
          [0, 1],
          [2, 3, 4],
        ],
      },
      {
        args: [1, []],
        returns: [[0]],
      },
      {
        args: [3, [[0, 0]]],
        returns: [[0], [1], [2]],
      },
      {
        args: [
          6,
          [
            [0, 1],
            [1, 2],
            [2, 0],
            [3, 4],
            [4, 5],
            [5, 3],
            [2, 3],
          ],
        ],
        returns: [
          [0, 1, 2],
          [3, 4, 5],
        ],
      },
      {
        args: [0, []],
        returns: [],
      },
      {
        args: [
          4,
          [
            [1, 0],
            [2, 1],
            [3, 2],
            [0, 3],
          ],
        ],
        returns: [[0, 1, 2, 3]],
      },
      {
        args: [
          7,
          [
            [0, 1],
            [1, 2],
            [2, 3],
            [3, 1],
            [4, 5],
            [5, 6],
            [6, 4],
            [6, 0],
          ],
        ],
        returns: [[0], [1, 2, 3], [4, 5, 6]],
      },
      {
        args: [
          5,
          [
            [4, 3],
            [3, 4],
            [2, 1],
            [1, 2],
            [0, 4],
          ],
        ],
        returns: [[0], [1, 2], [3, 4]],
      },
    ],
  },
  {
    id: "route-match",
    class: "fit",
    size: "medium",
    lib: {
      id: "node-match-path@0.6.3/lib/cjs.js#match",
      name: "match",
    },
    spec: "Write `export function solve(pattern: string, url: string): { matches: boolean; params: Record<string, string> | null }` that matches a URL path against a route pattern. In the pattern, `:name` (a letter or `_`, then letters, digits or `_`) matches one or more characters other than `/` and captures them as `params[name]`; `*` matches any run of characters, `/` included; every other character matches itself (`.` and `?` are literal). The match ignores letter case, must cover the whole `url`, and allows one extra `/` at the end of `url`. `params` is the object of captures when the url matches and the pattern has at least one `:name`; otherwise it is `null`.",
    referenceGlue:
      "export function solve(pattern: string, url: string) { const r = lib.match(pattern, url); return { matches: r.matches, params: r.params ? { ...r.params } : null }; }",
    cases: [
      {
        args: ["/users/:id", "/users/42"],
        returns: {
          matches: true,
          params: {
            id: "42",
          },
        },
      },
      {
        args: ["/users/:id", "/users/42/"],
        returns: {
          matches: true,
          params: {
            id: "42",
          },
        },
      },
      {
        args: ["/users/:id", "/users"],
        returns: {
          matches: false,
          params: null,
        },
      },
      {
        args: ["/users/:id/posts/:postId", "/users/7/posts/abc"],
        returns: {
          matches: true,
          params: {
            id: "7",
            postId: "abc",
          },
        },
      },
      {
        args: ["/files/*", "/files/a/b/c.txt"],
        returns: {
          matches: true,
          params: null,
        },
      },
      {
        args: ["/users/:id", "/Users/42"],
        returns: {
          matches: true,
          params: {
            id: "42",
          },
        },
      },
      {
        args: ["/a.b/:x", "/a.b/1"],
        returns: {
          matches: true,
          params: {
            x: "1",
          },
        },
      },
      {
        args: ["/a.b/:x", "/aXb/1"],
        returns: {
          matches: false,
          params: null,
        },
      },
      {
        args: ["/users/:id", "/users/42/extra"],
        returns: {
          matches: false,
          params: null,
        },
      },
      {
        args: ["/items/:id.json", "/items/5.json"],
        returns: {
          matches: true,
          params: {
            id: "5",
          },
        },
      },
      {
        args: ["/", "/"],
        returns: {
          matches: true,
          params: null,
        },
      },
      {
        args: ["/about", "/contact"],
        returns: {
          matches: false,
          params: null,
        },
      },
    ],
  },
  {
    id: "gitignore-glob",
    class: "fit",
    size: "medium",
    lib: {
      id: "@humanwhocodes/gitignore-to-minimatch@1.0.2/dist/gitignore-to-minimatch.cjs#gitignoreToMinimatch",
      name: "gitignoreToMinimatch",
    },
    spec: 'Write `export function solve(pattern: string): string` that turns one .gitignore pattern into a minimatch glob by these rules, in order. An empty pattern gives `""`. A leading `!` is taken off first and put back on the result at the end. Then a leading `/` is taken off; the pattern is then anchored. If what remains starts with `*`: put `**/` in front unless it starts with `**`, and change nothing else. Otherwise: put `**/` in front if the pattern is not anchored and contains no `/`, or if it ends with `/`. Then, unless it ends with `*` or `?`, or ends with a file extension (a `.` followed by one or more lowercase letters, digits, `_` or `-`), make sure it ends with `/` and append `**`.',
    referenceGlue:
      "export function solve(pattern: string) { return lib.gitignoreToMinimatch(pattern); }",
    cases: [
      {
        args: ["*.log"],
        returns: "**/*.log",
      },
      {
        args: ["node_modules"],
        returns: "**/node_modules/**",
      },
      {
        args: ["node_modules/"],
        returns: "**/node_modules/**",
      },
      {
        args: ["/build"],
        returns: "build/**",
      },
      {
        args: ["/dist/"],
        returns: "**/dist/**",
      },
      {
        args: ["docs/*.md"],
        returns: "docs/*.md",
      },
      {
        args: ["!important.log"],
        returns: "!**/important.log",
      },
      {
        args: ["**/temp"],
        returns: "**/temp",
      },
      {
        args: ["src/generated"],
        returns: "src/generated/**",
      },
      {
        args: ["/foo.txt"],
        returns: "foo.txt",
      },
      {
        args: ["!/cache"],
        returns: "!cache/**",
      },
      {
        args: ["file?"],
        returns: "**/file?",
      },
      {
        args: ["lib/**/test"],
        returns: "lib/**/test/**",
      },
      {
        args: [""],
        returns: "",
      },
      {
        args: ["!logs/"],
        returns: "!**/logs/**",
      },
    ],
  },
  {
    id: "line-tokens",
    class: "fit",
    size: "medium",
    lib: {
      id: "diff@9.0.0/libcjs/diff/line.js#tokenize",
      name: "tokenize",
    },
    spec: 'Write `export function solve(text: string, options: { newlineIsToken?: boolean; stripTrailingCr?: boolean }): string[]` that splits `text` into line tokens. By default each line is one token that keeps its line ending (`"\\n"` or `"\\r\\n"`), and a last line with no line ending is a token if it is not empty; empty `text` gives `[]`. With `stripTrailingCr`, every `"\\r\\n"` is first turned into `"\\n"`. With `newlineIsToken`, each line instead gives its content (possibly empty) and then its line ending as two tokens, and a last line with no line ending gives its content if it is not empty.',
    referenceGlue:
      "export function solve(text: string, options: any) { return lib.tokenize(text, options); }",
    cases: [
      {
        args: ["a\nb\nc", {}],
        returns: ["a\n", "b\n", "c"],
      },
      {
        args: ["a\nb\n", {}],
        returns: ["a\n", "b\n"],
      },
      {
        args: ["a\r\nb\r\n", {}],
        returns: ["a\r\n", "b\r\n"],
      },
      {
        args: [
          "a\r\nb\r\n",
          {
            stripTrailingCr: true,
          },
        ],
        returns: ["a\n", "b\n"],
      },
      {
        args: [
          "a\nb\n",
          {
            newlineIsToken: true,
          },
        ],
        returns: ["a", "\n", "b", "\n"],
      },
      {
        args: ["", {}],
        returns: [],
      },
      {
        args: ["\n\n", {}],
        returns: ["\n", "\n"],
      },
      {
        args: ["x", {}],
        returns: ["x"],
      },
      {
        args: [
          "a\n\nb",
          {
            newlineIsToken: true,
          },
        ],
        returns: ["a", "\n", "", "\n", "b"],
      },
      {
        args: [
          "a\r\nb",
          {
            newlineIsToken: true,
            stripTrailingCr: true,
          },
        ],
        returns: ["a", "\n", "b"],
      },
      {
        args: ["one\ntwo\r\nthree", {}],
        returns: ["one\n", "two\r\n", "three"],
      },
    ],
  },
  {
    id: "rle-encode",
    class: "none",
    size: "small",
    spec: 'Write `export function solve(text: string): string` that run-length encodes `text`: each maximal run of the same character becomes the run\'s length in decimal followed by the character (a run of one is written `1x`). Empty `text` gives `""`.',
    referenceScratch:
      "export function solve(text: string) { let out = ''; for (let i = 0; i < text.length; ) { let j = i; while (j < text.length && text[j] === text[i]) j++; out += String(j - i) + text[i]; i = j; } return out; }",
    cases: [
      {
        args: ["aaabcc"],
        returns: "3a1b2c",
      },
      {
        args: [""],
        returns: "",
      },
      {
        args: ["x"],
        returns: "1x",
      },
      {
        args: ["aaaaaaaaaaaa"],
        returns: "12a",
      },
      {
        args: ["abab"],
        returns: "1a1b1a1b",
      },
      {
        args: ["  !!"],
        returns: "2 2!",
      },
      {
        args: ["AAaa"],
        returns: "2A2a",
      },
    ],
  },
  {
    id: "balanced-brackets",
    class: "none",
    size: "small",
    spec: "Write `export function solve(text: string): boolean` that returns true when the brackets `()`, `[]` and `{}` in `text` are balanced: every opening bracket is closed by the matching kind, in the right order. Other characters are ignored. Text with no brackets is balanced.",
    referenceScratch:
      "export function solve(text: string) { const pair: Record<string, string> = { ')': '(', ']': '[', '}': '{' }; const st: string[] = []; for (const ch of text) { if (ch === '(' || ch === '[' || ch === '{') st.push(ch); else if (ch in pair) { if (st.pop() !== pair[ch]) return false; } } return st.length === 0; }",
    cases: [
      {
        args: ["([]{})"],
        returns: true,
      },
      {
        args: ["([)]"],
        returns: false,
      },
      {
        args: [""],
        returns: true,
      },
      {
        args: ["no brackets"],
        returns: true,
      },
      {
        args: ["(("],
        returns: false,
      },
      {
        args: ["())"],
        returns: false,
      },
      {
        args: ["f(a[1], {b: 2})"],
        returns: true,
      },
      {
        args: ["}{"],
        returns: false,
      },
    ],
  },
  {
    id: "caesar-shift",
    class: "none",
    size: "small",
    spec: "Write `export function solve(text: string, shift: number): string` that shifts every ASCII letter in `text` by `shift` places in the alphabet, wrapping around from `z` to `a`, and keeps its case. `shift` is an integer and may be negative or larger than 26. Every other character is unchanged.",
    referenceScratch:
      "export function solve(text: string, shift: number) { const k = ((shift % 26) + 26) % 26; return text.replace(/[A-Za-z]/g, (c) => { const base = c <= 'Z' ? 65 : 97; return String.fromCharCode(((c.charCodeAt(0) - base + k) % 26) + base); }); }",
    cases: [
      {
        args: ["abc", 1],
        returns: "bcd",
      },
      {
        args: ["xyz", 3],
        returns: "abc",
      },
      {
        args: ["Hello, World!", 13],
        returns: "Uryyb, Jbeyq!",
      },
      {
        args: ["abc", -1],
        returns: "zab",
      },
      {
        args: ["Zebra", 52],
        returns: "Zebra",
      },
      {
        args: ["Zebra", 27],
        returns: "Afcsb",
      },
      {
        args: ["", 5],
        returns: "",
      },
      {
        args: ["ñ 1", 4],
        returns: "ñ 1",
      },
    ],
  },
  {
    id: "base32-encode",
    class: "none",
    size: "medium",
    spec: 'Write `export function solve(text: string): string` that returns the RFC 4648 base32 encoding (alphabet `A`–`Z` then `2`–`7`, padded with `=` to a multiple of 8 characters) of the UTF-8 bytes of `text`. Empty `text` gives `""`.',
    referenceScratch:
      "export function solve(text: string) { const bytes: number[] = []; for (const ch of text) { let c = ch.codePointAt(0)!; if (c < 0x80) bytes.push(c); else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63)); else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); } const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let out = '', bits = 0, val = 0; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } val &= (1 << bits) - 1; } if (bits > 0) out += A[(val << (5 - bits)) & 31]; while (out.length % 8) out += '='; return out; }",
    cases: [
      {
        args: [""],
        returns: "",
      },
      {
        args: ["f"],
        returns: "MY======",
      },
      {
        args: ["fo"],
        returns: "MZXQ====",
      },
      {
        args: ["foo"],
        returns: "MZXW6===",
      },
      {
        args: ["foob"],
        returns: "MZXW6YQ=",
      },
      {
        args: ["fooba"],
        returns: "MZXW6YTB",
      },
      {
        args: ["foobar"],
        returns: "MZXW6YTBOI======",
      },
      {
        args: ["é"],
        returns: "YOUQ====",
      },
      {
        args: ["€"],
        returns: "4KBKY===",
      },
    ],
  },
  {
    id: "spiral-order",
    class: "none",
    size: "medium",
    spec: "Write `export function solve(matrix: number[][]): number[]` that returns the elements of the rectangular `matrix` in clockwise spiral order: along the top row left to right, down the right column, along the bottom row right to left, up the left column, then the same for the remaining inner rectangle, until every element is taken once. An empty matrix (`[]` or `[[]]`) gives `[]`.",
    referenceScratch:
      "export function solve(matrix: number[][]) { const out: number[] = []; if (!matrix.length || !matrix[0].length) return out; let top = 0, bottom = matrix.length - 1, left = 0, right = matrix[0].length - 1; while (top <= bottom && left <= right) { for (let j = left; j <= right; j++) out.push(matrix[top][j]); for (let i = top + 1; i <= bottom; i++) out.push(matrix[i][right]); if (top < bottom) for (let j = right - 1; j >= left; j--) out.push(matrix[bottom][j]); if (left < right) for (let i = bottom - 1; i > top; i--) out.push(matrix[i][left]); top++; bottom--; left++; right--; } return out; }",
    cases: [
      {
        args: [
          [
            [1, 2, 3],
            [4, 5, 6],
            [7, 8, 9],
          ],
        ],
        returns: [1, 2, 3, 6, 9, 8, 7, 4, 5],
      },
      {
        args: [
          [
            [1, 2, 3, 4],
            [5, 6, 7, 8],
            [9, 10, 11, 12],
          ],
        ],
        returns: [1, 2, 3, 4, 8, 12, 11, 10, 9, 5, 6, 7],
      },
      {
        args: [[]],
        returns: [],
      },
      {
        args: [[[]]],
        returns: [],
      },
      {
        args: [[[7]]],
        returns: [7],
      },
      {
        args: [[[1, 2, 3]]],
        returns: [1, 2, 3],
      },
      {
        args: [[[1], [2], [3]]],
        returns: [1, 2, 3],
      },
      {
        args: [
          [
            [1, 2],
            [3, 4],
            [5, 6],
          ],
        ],
        returns: [1, 2, 4, 6, 5, 3],
      },
    ],
  },
  {
    id: "calc-expression",
    class: "none",
    size: "large",
    spec: "Write `export function solve(expr: string): number` that evaluates an arithmetic expression: non-negative decimal numbers (such as `3`, `0.5`, `12.25`), the binary operators `+ - * /`, unary minus, and parentheses, with spaces allowed anywhere between tokens. `*` and `/` bind tighter than `+` and `-`; operators of the same level apply left to right; unary minus binds tighter than every binary operator. Division by zero, an empty expression or any malformed input throws.",
    referenceScratch:
      "export function solve(expr: string) { const toks = expr.match(/\\d+(?:\\.\\d+)?|[-+*/()]|\\S/g) ?? []; let i = 0; const peek = () => toks[i]; const take = () => toks[i++]; const primary = (): number => { const t = take(); if (t === undefined) throw new Error('end'); if (t === '-') return -primary(); if (t === '(') { const v = sum(); if (take() !== ')') throw new Error(')'); return v; } if (/^\\d/.test(t)) return Number(t); throw new Error('token ' + t); }; const product = (): number => { let v = primary(); while (peek() === '*' || peek() === '/') { const op = take(); const r = primary(); if (op === '/') { if (r === 0) throw new Error('div0'); v /= r; } else v *= r; } return v; }; const sum = (): number => { let v = product(); while (peek() === '+' || peek() === '-') { const op = take(); const r = product(); v = op === '+' ? v + r : v - r; } return v; }; const v = sum(); if (i !== toks.length) throw new Error('trailing'); return v; }",
    cases: [
      {
        args: ["1 + 2 * 3"],
        returns: 7,
      },
      {
        args: ["(1 + 2) * 3"],
        returns: 9,
      },
      {
        args: ["10 - 4 - 3"],
        returns: 3,
      },
      {
        args: ["8 / 4 / 2"],
        returns: 1,
      },
      {
        args: ["-3 * -2"],
        returns: 6,
      },
      {
        args: ["-(2 + 3)"],
        returns: -5,
      },
      {
        args: ["0.5 + 0.25"],
        returns: 0.75,
      },
      {
        args: [" 2*(3+(4-1))/3 "],
        returns: 4,
      },
      {
        args: ["1 / 0"],
        throws: true,
      },
      {
        args: [""],
        throws: true,
      },
      {
        args: ["2 +"],
        throws: true,
      },
      {
        args: ["(1 + 2"],
        throws: true,
      },
      {
        args: ["3 4"],
        throws: true,
      },
    ],
  },
];
