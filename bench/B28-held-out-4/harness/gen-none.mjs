// SPDX-License-Identifier: Apache-2.0
// Set 4's none tasks: nothing in the pack does them. Cases are the reference solution's answers.
//   node bench/B28-held-out-4/harness/gen-none.mjs <repo with built packages> <out.json>
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
const [REPO, OUT] = process.argv.slice(2);
const { transpile } = await import(
  pathToFileURL(`${REPO}/bench/B11-reuse-economics/harness/lib.mjs`).href
);

const none = [
  {
    id: "run-length",
    size: "small",
    spec: 'Write `export function solve(text: string): string` that run-length encodes `text`: each maximal run of the same character becomes the run\'s length followed by the character, so `"aaabcc"` becomes `"3a1b2c"`. Characters are UTF-16 code units; the empty string gives `""`.',
    referenceScratch:
      "export function solve(text: string) { let out = ''; for (let i = 0; i < text.length; ) { let j = i; while (j < text.length && text[j] === text[i]) j++; out += String(j - i) + text[i]; i = j; } return out; }",
    inputs: [
      [""],
      ["a"],
      ["aaabcc"],
      ["abc"],
      ["aaaaaaaaaaaa"],
      ["aabbaa"],
      ["  x  "],
      ["1112"],
      ["zzzzzzzzzzzzzzzzzzzzy"],
      ["AaAa"],
    ],
  },
  {
    id: "brackets-balanced",
    size: "small",
    spec: "Write `export function solve(text: string): boolean` that tells whether the brackets `()`, `[]` and `{}` in `text` are balanced: every closing bracket closes the most recent unclosed opening bracket of the same kind, and none is left open at the end. Every other character is ignored.",
    referenceScratch:
      "export function solve(text: string) { const pair: Record<string, string> = { ')': '(', ']': '[', '}': '{' }; const st: string[] = []; for (const ch of text) { if (ch === '(' || ch === '[' || ch === '{') st.push(ch); else if (ch in pair) { if (st.pop() !== pair[ch]) return false; } } return st.length === 0; }",
    inputs: [
      [""],
      ["()"],
      ["([]{})"],
      ["(]"],
      ["(("],
      ["))"],
      ["a(b[c]d)e"],
      ["{[()()]}"],
      ["{[(])}"],
      ["f(x) = [1, {2}]"],
      ["]["],
    ],
  },
  {
    id: "spiral-order",
    size: "medium",
    spec: "Write `export function solve(grid: number[][]): number[]` that lists a rectangular grid's values in clockwise spiral order: along the top row left to right, down the right column, along the bottom row right to left, up the left column, then the same for the grid inside, until every value is listed once. An empty grid, or one whose rows are empty, gives `[]`.",
    referenceScratch:
      "export function solve(grid: number[][]) { const out: number[] = []; if (grid.length === 0 || grid[0].length === 0) return out; let top = 0, bottom = grid.length - 1, left = 0, right = grid[0].length - 1; while (top <= bottom && left <= right) { for (let c = left; c <= right; c++) out.push(grid[top][c]); for (let r = top + 1; r <= bottom; r++) out.push(grid[r][right]); if (top < bottom) for (let c = right - 1; c >= left; c--) out.push(grid[bottom][c]); if (left < right) for (let r = bottom - 1; r > top; r--) out.push(grid[r][left]); top++; bottom--; left++; right--; } return out; }",
    inputs: [
      [[]],
      [[[]]],
      [[[1]]],
      [[[1, 2, 3]]],
      [[[1], [2], [3]]],
      [
        [
          [1, 2],
          [3, 4],
        ],
      ],
      [
        [
          [1, 2, 3],
          [4, 5, 6],
          [7, 8, 9],
        ],
      ],
      [
        [
          [1, 2, 3, 4],
          [5, 6, 7, 8],
          [9, 10, 11, 12],
        ],
      ],
      [
        [
          [1, 2],
          [3, 4],
          [5, 6],
          [7, 8],
        ],
      ],
      [
        [
          [1, 2, 3, 4, 5],
          [6, 7, 8, 9, 10],
          [11, 12, 13, 14, 15],
          [16, 17, 18, 19, 20],
          [21, 22, 23, 24, 25],
        ],
      ],
    ],
  },
  {
    id: "next-permutation",
    size: "medium",
    spec: "Write `export function solve(values: number[]): number[]` that returns the next permutation of `values` in lexicographic order, as a new array: find the rightmost position `i` with `values[i] < values[i + 1]`, swap `values[i]` with the rightmost later value greater than it, then reverse everything after position `i`. When there is no such `i` (the values never increase), return them sorted ascending. Values may repeat; the input is not changed.",
    referenceScratch:
      "export function solve(values: number[]) { const a = values.slice(); let i = a.length - 2; while (i >= 0 && a[i] >= a[i + 1]) i--; if (i >= 0) { let j = a.length - 1; while (a[j] <= a[i]) j--; [a[i], a[j]] = [a[j], a[i]]; } let l = i + 1, r = a.length - 1; while (l < r) { [a[l], a[r]] = [a[r], a[l]]; l++; r--; } return a; }",
    inputs: [
      [[]],
      [[1]],
      [[1, 2, 3]],
      [[3, 2, 1]],
      [[1, 1, 5]],
      [[1, 3, 2]],
      [[2, 3, 1]],
      [[1, 5, 1]],
      [[5, 4, 7, 5, 3, 2]],
      [[1, 2, 2, 3, 3]],
      [[0, 0, 0]],
      [[4, 1, 3, 2]],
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
