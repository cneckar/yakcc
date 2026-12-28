// SPDX-License-Identifier: Apache-2.0
// Set 4's none tasks: nothing in the pack does them, and none was a task of sets 1-3 (12-28 00:40: the first
// version repeated three of set 2's; they were replaced before any session ran on the set).
// Cases are the reference solution's answers.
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
    id: "pascal-row",
    size: "small",
    spec: "Write `export function solve(n: number): number[]` that returns row `n` of Pascal's triangle, counting from row 0 (`[1]`): row `n` has `n + 1` entries, the first and last are 1, and each other entry is the sum of the two entries above it in row `n - 1`. `n` is a whole number from 0 to 30.",
    referenceScratch:
      "export function solve(n: number) { let row = [1]; for (let i = 0; i < n; i++) { const next = [1]; for (let j = 1; j < row.length; j++) next.push(row[j - 1] + row[j]); next.push(1); row = next; } return row; }",
    inputs: [[0], [1], [2], [3], [4], [5], [6], [10], [15], [20], [30]],
  },
  {
    id: "max-subarray",
    size: "small",
    spec: "Write `export function solve(values: number[]): number` that returns the largest sum of a non-empty run of consecutive values in `values`, which has at least one value. With every value negative, it is the largest single value.",
    referenceScratch:
      "export function solve(values: number[]) { let best = values[0]; let cur = values[0]; for (let i = 1; i < values.length; i++) { cur = Math.max(values[i], cur + values[i]); best = Math.max(best, cur); } return best; }",
    inputs: [
      [[1]],
      [[-1]],
      [[-2, 1, -3, 4, -1, 2, 1, -5, 4]],
      [[5, 4, -1, 7, 8]],
      [[-3, -2, -5]],
      [[0, 0, 0]],
      [[2, -1, 2]],
      [[1, 2, 3, 4]],
      [[-1, 3, -1, 3, -10, 4]],
      [[100, -101, 100]],
    ],
  },
  {
    id: "zigzag-rows",
    size: "medium",
    spec: "Write `export function solve(text: string, rows: number): string` that writes `text` in a zigzag over `rows` rows and reads it row by row. The characters go down the rows from the first to the last, then diagonally back up to the first, then down again, and so on; the result is all of row 1's characters in order, then row 2's, and so on. With `rows` equal to 1, or not less than the length of `text`, the result is `text`. `rows` is at least 1.",
    referenceScratch:
      "export function solve(text: string, rows: number) { if (rows === 1 || rows >= text.length) return text; const r: string[] = Array(rows).fill(''); let i = 0; let step = 1; for (const ch of text) { r[i] += ch; if (i === 0) step = 1; else if (i === rows - 1) step = -1; i += step; } return r.join(''); }",
    inputs: [
      ["PAYPALISHIRING", 3],
      ["PAYPALISHIRING", 4],
      ["AB", 1],
      ["ABCD", 2],
      ["ABCDE", 5],
      ["A", 3],
      ["", 2],
      ["ABCDEFGHIJ", 3],
      ["0123456789", 4],
      ["hello world", 2],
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
