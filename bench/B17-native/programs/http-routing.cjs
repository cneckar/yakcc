// SPDX-License-Identifier: Apache-2.0
// B17 http-routing (#1660): <routes> routes (default 5000) of one to six segments, words from a
// vocabulary of 64 or a parameter, generated from xorshift32 seeded 0xDEADBEEF, put in a trie;
// then <lookups> paths (default 1000000), each a route with its parameters filled in and one in
// eight with a segment changed, matched: a static segment before a parameter, backtracking. Prints
// the paths matched, the sum of their route ids, and the length of the parameters they captured.
let x = 0xdeadbeef | 0;
function next() {
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const vocabulary = [];
for (let i = 0; i < 64; i++) {
  let w = "";
  for (let k = 2 + (next() % 7); k > 0; k--) w += LETTERS[next() % 26];
  vocabulary.push(w);
}
const PARAM = ":";

function node() {
  return { children: new Map(), param: null, route: -1 };
}
const root = node();
const routes = [];
const nRoutes = Number(process.argv[2] ?? 5000);
for (let id = 0; id < nRoutes; id++) {
  const segments = [];
  for (let k = 1 + (next() % 6); k > 0; k--)
    segments.push(next() % 4 === 0 ? PARAM : vocabulary[next() % 64]);
  routes.push(segments);
  let n = root;
  for (const s of segments) {
    if (s === PARAM) {
      if (n.param === null) n.param = node();
      n = n.param;
    } else {
      let c = n.children.get(s);
      if (c === undefined) {
        c = node();
        n.children.set(s, c);
      }
      n = c;
    }
  }
  if (n.route < 0) n.route = id;
}

let captured = 0;
function match(n, segments, i) {
  if (i === segments.length) return n.route;
  const c = n.children.get(segments[i]);
  if (c !== undefined) {
    const r = match(c, segments, i + 1);
    if (r >= 0) return r;
  }
  if (n.param !== null) {
    const r = match(n.param, segments, i + 1);
    if (r >= 0) {
      captured += segments[i].length;
      return r;
    }
  }
  return -1;
}

const lookups = Number(process.argv[3] ?? 1000000);
let matched = 0;
let ids = 0;
for (let q = 0; q < lookups; q++) {
  const route = routes[next() % routes.length];
  let path = "";
  for (const s of route) path += `/${s === PARAM ? `v${next() % 100000}` : s}`;
  if (next() % 8 === 0) path += "/zz";
  const r = match(root, path.slice(1).split("/"), 0);
  if (r >= 0) {
    matched++;
    ids += r;
  }
}
console.log(`${matched} ${ids} ${captured}`);
