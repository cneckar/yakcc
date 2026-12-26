// Scores the machine-check replay: decisions under the switch off and on, and lookup time.
import { readFileSync, readdirSync } from "node:fs";
const dir = new URL(".", import.meta.url).pathname;
const L = readdirSync(dir)
  .filter((f) => /^replay\.\d+\.jsonl$/.test(f))
  .flatMap((f) =>
    readFileSync(dir + f, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l)),
  );
const by = new Map();
for (const r of L) {
  if (!by.has(r.i)) by.set(r.i, {});
  by.get(r.i)[r.sw] = r;
}
const pairs = [...by.values()].filter((p) => p.on && p.off);
const timeCut = (r) => r.kind === "unread" && /time budget/.test(r.head);
const cls = { same: 0, machine: [], timing: [], other: [] };
for (const p of pairs) {
  const { on, off } = p;
  if (on.kind === off.kind && on.reuse === off.reuse) {
    cls.same++;
    continue;
  }
  const line = `${on.src}: ${off.kind} ${off.reuse ?? ""} -> ${on.kind} ${on.reuse ?? ""} | ${on.head.slice(0, 160)}`;
  if (/depend on the machine/.test(on.head)) cls.machine.push(line);
  else if (timeCut(on) || timeCut(off)) cls.timing.push(line);
  else cls.other.push(line);
}
const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const msOn = pairs.map((p) => p.on.ms);
const msOff = pairs.map((p) => p.off.ms);
const reusesOff = pairs.filter((p) => p.off.kind === "reuse").length;
const reusesOn = pairs.filter((p) => p.on.kind === "reuse").length;
console.log(
  `pairs ${pairs.length} (B18 ${pairs.filter((p) => p.on.src.startsWith("B18")).length}, B16 ${pairs.filter((p) => p.on.src.startsWith("B16")).length})`,
);
console.log(
  `same ${cls.same}; machine ${cls.machine.length}; timing ${cls.timing.length}; other ${cls.other.length}`,
);
console.log(`reuse answers: off ${reusesOff}, on ${reusesOn}`);
console.log(
  `p50 off ${q(msOff, 0.5)} on ${q(msOn, 0.5)}; p95 off ${q(msOff, 0.95)} on ${q(msOn, 0.95)} (${((q(msOn, 0.95) / q(msOff, 0.95) - 1) * 100).toFixed(1)}%)`,
);
console.log(`caveats naming reads (on): ${pairs.filter((p) => p.on.reads).length}`);
for (const k of ["machine", "timing", "other"]) {
  console.log(`\n## ${k}`);
  for (const l of cls[k]) console.log(l);
}
