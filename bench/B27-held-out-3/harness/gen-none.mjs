// SPDX-License-Identifier: Apache-2.0
// Set 3's none tasks: nothing in the pack does them. Cases are the reference solution's answers.
//   node bench/B27-held-out-3/harness/gen-none.mjs <repo with built packages> <out.json>
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
const [REPO, OUT] = process.argv.slice(2);
const { transpile } = await import(
  pathToFileURL(`${REPO}/bench/B11-reuse-economics/harness/lib.mjs`).href
);

const none = [
  {
    id: "roman-to-int",
    size: "small",
    spec: "Write `export function solve(numeral: string): number` that returns the value of a Roman numeral written in standard form, from `I` (1) to `MMMCMXCIX` (3999): `M`=1000, `D`=500, `C`=100, `L`=50, `X`=10, `V`=5, `I`=1, read left to right and added, except that a symbol written before a larger one (`IV`, `IX`, `XL`, `XC`, `CD`, `CM`) is subtracted from it.",
    referenceScratch:
      "export function solve(numeral: string) { const v: Record<string, number> = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 }; let total = 0; for (let i = 0; i < numeral.length; i++) { const a = v[numeral[i]]; const b = i + 1 < numeral.length ? v[numeral[i + 1]] : 0; total += a < b ? -a : a; } return total; }",
    inputs: [
      ["I"],
      ["IV"],
      ["IX"],
      ["XIV"],
      ["XL"],
      ["XC"],
      ["CD"],
      ["CM"],
      ["MCMXCIV"],
      ["MMXXVI"],
      ["MMMCMXCIX"],
      ["LVIII"],
      ["DCCCXC"],
      ["III"],
    ],
  },
  {
    id: "luhn-check",
    size: "small",
    spec: "Write `export function solve(input: string): boolean` that says whether `input` passes the Luhn checksum. Spaces are ignored. Any other character that is not a digit makes the answer `false`, and so do fewer than two digits. Otherwise, counting from the rightmost digit, double every second digit (subtracting 9 from a result above 9) and add all the digits up: the input passes when the sum is a multiple of 10.",
    referenceScratch:
      "export function solve(input: string) { const s = input.replace(/ /g, ''); if (s.length < 2 || /[^0-9]/.test(s)) return false; let sum = 0; for (let i = 0; i < s.length; i++) { let d = Number(s[s.length - 1 - i]); if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; } sum += d; } return sum % 10 === 0; }",
    inputs: [
      ["4539 3195 0343 6467"],
      ["8273 1232 7352 0569"],
      ["059"],
      ["0"],
      [" 0 0 "],
      ["055 444 285"],
      ["055-444-285"],
      ["79927398713"],
      ["79927398710"],
      [""],
      ["091"],
      ["4111111111111111"],
      ["a4111111111111111"],
    ],
  },
  {
    id: "anagram-groups",
    size: "medium",
    spec: "Write `export function solve(words: string[]): string[][]` that groups the words that are anagrams of each other: two words are in the same group when they have the same letters the same number of times, ignoring letter case. Each group keeps its words in input order, with duplicates kept; groups are ordered by the position of their first word in the input.",
    referenceScratch:
      "export function solve(words: string[]) { const groups = new Map<string, string[]>(); for (const w of words) { const k = [...w.toLowerCase()].sort().join(''); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(w); } return [...groups.values()]; }",
    inputs: [
      [["eat", "tea", "tan", "ate", "nat", "bat"]],
      [[]],
      [["a"]],
      [["Listen", "Silent", "enlist", "google"]],
      [["ab", "ba", "ab"]],
      [["abc", "abd", "bca", "dab"]],
      [["", ""]],
      [["Dormitory", "dirtyroom", "x"]],
    ],
  },
  {
    id: "merge-intervals",
    size: "medium",
    spec: "Write `export function solve(intervals: Array<[number, number]>): Array<[number, number]>` that merges closed intervals. Each `[a, b]` has `a <= b`. Intervals that overlap or touch (one ends where the next starts) become one interval from the smallest start to the largest end. Return the merged intervals sorted by start. The input order is arbitrary and the input is not changed.",
    referenceScratch:
      "export function solve(intervals: Array<[number, number]>) { const s = intervals.map((x) => [x[0], x[1]] as [number, number]).sort((x, y) => x[0] - y[0]); const out: Array<[number, number]> = []; for (const [a, b] of s) { const last = out[out.length - 1]; if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]); } return out; }",
    inputs: [
      [
        [
          [1, 3],
          [2, 6],
          [8, 10],
          [15, 18],
        ],
      ],
      [
        [
          [1, 4],
          [4, 5],
        ],
      ],
      [[]],
      [[[5, 7]]],
      [
        [
          [6, 8],
          [1, 9],
          [2, 4],
          [4, 7],
        ],
      ],
      [
        [
          [1, 2],
          [3, 4],
        ],
      ],
      [
        [
          [-5, -1],
          [-2, 0],
          [10, 10],
        ],
      ],
      [
        [
          [1, 10],
          [2, 3],
          [4, 5],
        ],
      ],
      [
        [
          [3, 3],
          [3, 3],
        ],
      ],
    ],
  },
  {
    id: "edit-distance",
    size: "medium",
    spec: "Write `export function solve(a: string, b: string): number` that returns the Levenshtein distance between `a` and `b`: the least number of single-character insertions, deletions and substitutions that turn `a` into `b`. Characters are compared exactly (case matters).",
    referenceScratch:
      "export function solve(a: string, b: string) { let prev = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[b.length]; }",
    inputs: [
      ["kitten", "sitting"],
      ["", ""],
      ["", "abc"],
      ["abc", ""],
      ["flaw", "lawn"],
      ["same", "same"],
      ["Case", "case"],
      ["intention", "execution"],
      ["ab", "ba"],
      ["a", "b"],
      ["gumbo", "gambol"],
    ],
  },
  {
    id: "justify-text",
    size: "large",
    spec: "Write `export function solve(text: string, width: number): string[]` that lays `text` out in fully justified lines of exactly `width` characters. Words are the runs of non-whitespace in `text`. Fill lines greedily: each line takes as many words as fit with one space between them. Every line but the last is then justified: spaces are added between its words until it is `width` long, spread as evenly as possible, with the gaps on the left getting one more space than those on the right when they cannot be equal. A line with a single word, and the last line, are not justified: words are separated by one space and the line is padded with spaces on the right to `width`. A word longer than `width` is put on a line by itself, unbroken and unpadded. Text with no words gives `[]`.",
    referenceScratch:
      "export function solve(text: string, width: number) { const words = text.split(/\\s+/).filter((w) => w !== ''); const lines: string[][] = []; let cur: string[] = []; let len = 0; for (const w of words) { if (cur.length > 0 && len + 1 + w.length > width) { lines.push(cur); cur = []; len = 0; } len = cur.length === 0 ? w.length : len + 1 + w.length; cur.push(w); } if (cur.length) lines.push(cur); return lines.map((ws, i) => { const last = i === lines.length - 1; const joined = ws.join(' '); if (joined.length >= width) return joined; if (last || ws.length === 1) return joined + ' '.repeat(width - joined.length); const letters = ws.reduce((n, w) => n + w.length, 0); const gaps = ws.length - 1; const spaces = width - letters; const base = Math.floor(spaces / gaps); const extra = spaces % gaps; return ws.map((w, k) => (k < gaps ? w + ' '.repeat(base + (k < extra ? 1 : 0)) : w)).join(''); }); }",
    inputs: [
      ["This is an example of text justification.", 16],
      ["What must be acknowledgment shall be", 16],
      ["", 10],
      ["   ", 5],
      ["one", 5],
      ["a b c d e", 3],
      ["Science is what we understand well enough to explain to a computer.", 20],
      ["supercalifragilistic is long", 10],
      ["two  words", 10],
      ["the quick brown fox", 19],
    ],
  },
];

for (const t of none) {
  const ctx = vm.createContext({});
  vm.runInContext(
    `(function(){ var module = { exports: {} }; var exports = module.exports; ${transpile(t.referenceScratch)}\n; globalThis.__solve = module.exports.solve; })()`,
    ctx,
  );
  t.cases = t.inputs.map((args) => {
    ctx.__a = JSON.stringify(args);
    return {
      args,
      returns: JSON.parse(
        vm.runInContext("JSON.stringify(__solve.apply(undefined, JSON.parse(__a)))", ctx),
      ),
    };
  });
}
const out = none.map(({ id, size, spec, referenceScratch, cases }) => ({
  id,
  class: "none",
  size,
  spec,
  referenceScratch,
  cases,
}));
writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(out.map((t) => `${t.id} ${t.cases.length} cases`).join("\n"));
