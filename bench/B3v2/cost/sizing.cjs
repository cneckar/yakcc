// Half-width of the 95% interval for 94 tasks, k sessions per arm, true ratio 1.
// Task-level plain costs from run 2's plain rows (log scale); within-task SD of log$ 0.36 (run 2, 65 df).
const fs = require("node:fs");
const rows = fs
  .readFileSync("results/run2/claude-haiku-5-5.jsonl", "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
const base = rows.filter((r) => r.arm === "plain" && r.dollars > 0).map((r) => Math.log(r.dollars));
let s = 1;
const rnd = () => {
  s = (s * 1103515245 + 12345) % 2147483648;
  return s / 2147483648;
};
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const med = (a) => {
  const b = [...a].sort((x, y) => x - y);
  const m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
};
const q = (a, p) => {
  const b = [...a].sort((x, y) => x - y);
  return b[Math.floor(p * (b.length - 1))];
};
for (const k of [2, 3]) {
  const sumR = [];
  const geoR = [];
  for (let sim = 0; sim < 4000; sim++) {
    let sp = 0;
    let sy = 0;
    let lg = 0;
    for (let t = 0; t < 94; t++) {
      const mu = base[Math.floor(rnd() * base.length)];
      const p = med(Array.from({ length: k }, () => Math.exp(mu + 0.36 * gauss())));
      const y = med(Array.from({ length: k }, () => Math.exp(mu + 0.36 * gauss())));
      sp += p;
      sy += y;
      lg += Math.log(y / p);
    }
    sumR.push(sy / sp);
    geoR.push(Math.exp(lg / 94));
  }
  const hw = (a) => ((q(a, 0.975) - q(a, 0.025)) / 2).toFixed(3);
  console.log(
    `k=${k}: sessions ${94 * 2 * k}, sum/sum half-width ${hw(sumR)}, geometric mean half-width ${hw(geoR)}`,
  );
}
