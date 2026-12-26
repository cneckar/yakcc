// Cost run A's lookups, machine check off vs on (#2346, steward 21:40 12-24 item 2).
import { readFileSync } from "node:fs";
const rows = readFileSync(process.argv[2], "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const by = new Map();
for (const r of rows) {
  const k = `${r.task}|${r.k}`;
  const o = by.get(k) ?? {};
  o[r.arm] = r;
  by.set(k, o);
}
const per = {};
const changed = [];
const caveats = [];
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const p95 = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)];
};
for (const [k, o] of by) {
  if (!o.off || !o.on) continue;
  for (const name of [o.off.repo, "all"]) {
    per[name] ??= {
      n: 0,
      same: 0,
      reuseOff: 0,
      reuseOn: 0,
      caveated: 0,
      off: [],
      on: [],
    };
    const p = per[name];
    p.n++;
    if (o.off.reuse) p.reuseOff++;
    if (o.on.reuse) p.reuseOn++;
    if (o.off.kind === o.on.kind && o.off.reuse === o.on.reuse) p.same++;
    if (o.on.reads?.length) p.caveated++;
    p.off.push(o.off.ms);
    p.on.push(o.on.ms);
  }
  if (!(o.off.kind === o.on.kind && o.off.reuse === o.on.reuse))
    changed.push(
      `${k}: ${o.off.kind} ${o.off.reuse ?? ""} -> ${o.on.kind} ${o.on.reuse ?? ""} ${o.on.machine ?? ""}`,
    );
  if (o.on.reads?.length)
    caveats.push(`${k}: ${o.on.reuse} reads ${[].concat(o.on.reads).join(", ")}`);
}
console.log(
  "| repository | lookups | same | reuses off → on | caveated | median ms off → on | p95 ms off → on |\n|---|---:|---:|---|---:|---|---|",
);
for (const [r, p] of Object.entries(per))
  console.log(
    `| ${r} | ${p.n} | ${p.same} | ${p.reuseOff} → ${p.reuseOn} | ${p.caveated} | ${med(p.off)} → ${med(p.on)} | ${p95(p.off)} → ${p95(p.on)} |`,
  );
console.log("\nchanged:", changed.length ? `\n${changed.join("\n")}` : "none");
console.log("caveats:", caveats.length ? `\n${caveats.join("\n")}` : "none");
