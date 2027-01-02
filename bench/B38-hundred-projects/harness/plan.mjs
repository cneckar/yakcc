// SPDX-License-Identifier: Apache-2.0
// The run's plan (#2793), drawn from one seed stated before anything runs: sha256("2793:" + the
// sha256 of briefs/MANIFEST.json). Nothing here is chosen after seeing a session.
//   - the split: 30 of the 100 types held out, 70 to learn from;
//   - the waves: 4 of 50. Each type's two briefs fall in different waves. The held-out types' briefs
//     fall only in waves 3 and 4 (one in each). Of the 70 learning types, 30 have one brief in wave 1
//     and one in wave 2, and 40 have one in wave 1 or 2 and one in wave 3 or 4 (20 each way), which is
//     the only way to fill four waves of 50 under those rules with no learning type in both late waves;
//   - the `plain` arm: 30 of the 200 briefs; the stronger model: 15 of the 200;
//   - the dry run: 10 briefs of the learning types, run on a copy of the registry that is then thrown away.
//   node plan.mjs <bench dir> > plan.json
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const bench = process.argv[2];
const manifestText = readFileSync(join(bench, "briefs", "MANIFEST.json"), "utf8");
const manifest = JSON.parse(manifestText);
const manifestSha = createHash("sha256").update(manifestText).digest("hex");
const seed = createHash("sha256").update(`2793:${manifestSha}`).digest("hex");

// A stream of numbers in [0, 1) from the seed: sha256(seed + ":" + counter), 48 bits at a time.
let counter = 0;
const next = () => {
  const h = createHash("sha256").update(`${seed}:${counter++}`).digest();
  return h.readUIntBE(0, 6) / 2 ** 48;
};
const shuffle = (xs) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const types = [...new Set(manifest.briefs.map((b) => b.type))].sort();
if (types.length !== 100) throw new Error(`expected 100 types, found ${types.length}`);
const order = shuffle(types);
const heldOut = new Set(order.slice(0, 30));
const learning = order.slice(30);
const waves = { 1: [], 2: [], 3: [], 4: [] };
const put = (type, a, b) => {
  const [first, second] = next() < 0.5 ? [1, 2] : [2, 1];
  waves[a].push(`${type}-${first}`);
  waves[b].push(`${type}-${second}`);
};
for (const t of order.slice(0, 30)) put(t, 3, 4);
learning.slice(0, 30).forEach((t) => put(t, 1, 2));
learning.slice(30).forEach((t, i) => put(t, i % 2 === 0 ? 1 : 2, i < 20 ? 3 : 4));
for (const w of [1, 2, 3, 4]) {
  waves[w] = shuffle(waves[w]);
  if (waves[w].length !== 50) throw new Error(`wave ${w} has ${waves[w].length}`);
}
const all = Object.values(waves).flat();
const plain = shuffle(all).slice(0, 30).sort();
const stronger = shuffle(all).slice(0, 15).sort();
const dryRun = shuffle(all.filter((b) => !heldOut.has(b.replace(/-[12]$/, "")))).slice(0, 10);

process.stdout.write(
  `${JSON.stringify(
    { manifestSha, seed, heldOut: [...heldOut].sort(), learning: learning.sort(), waves, plain, stronger, dryRun },
    null,
    1,
  )}\n`,
);
