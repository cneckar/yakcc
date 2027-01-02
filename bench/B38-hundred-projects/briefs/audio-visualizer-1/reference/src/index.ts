export type Particle = { x: number; y: number; vx: number; vy: number; life: number };
export type ParticleOptions = { gravity: { x: number; y: number }; drag: number; width: number; height: number; restitution: number };
export type BeatOptions = { historySize: number; sensitivity: number; minEnergy: number; refractory: number };
export type Stop = { at: number; color: string };

function fail(message: string): never {
  throw new RangeError(message);
}

export function magnitudeSpectrum(samples: readonly number[]): number[] {
  const n = samples.length;
  if (n < 2 || !Number.isInteger(Math.log2(n))) fail("length");
  const w = samples.map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const sum = w.reduce((a, b) => a + b, 0);
  return Array.from({ length: n / 2 + 1 }, (_, k) => {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const a = (-2 * Math.PI * k * i) / n;
      re += samples[i] * w[i] * Math.cos(a);
      im += samples[i] * w[i] * Math.sin(a);
    }
    return ((k === 0 || k === n / 2 ? 1 : 2) * Math.hypot(re, im)) / sum;
  });
}

export function bandLevels(magnitudes: readonly number[], sampleRate: number, edges: readonly number[]): number[] {
  const m = magnitudes.length;
  if (m < 2 || !(sampleRate > 0) || edges.length < 2) fail("input");
  if (edges.some((e, i) => e < 0 || (i > 0 && e <= edges[i - 1]))) fail("edges");
  return edges.slice(1).map((hi, j) => {
    const values = magnitudes.filter((_, i) => {
      const f = (i * sampleRate) / (2 * (m - 1));
      return f >= edges[j] && (f < hi || (j === edges.length - 2 && f === hi));
    });
    return values.length ? Math.sqrt(values.reduce((a, v) => a + v * v, 0) / values.length) : 0;
  });
}

export function normalizeLevel(amplitude: number, floorDb: number): number {
  if (!Number.isFinite(floorDb) || floorDb >= 0) fail("floorDb");
  if (!(amplitude > 0)) return 0;
  return Math.min(1, Math.max(0, 1 - (20 * Math.log10(amplitude)) / floorDb));
}

export function smoothLevels(previous: readonly number[], current: readonly number[], dt: number, attack: number, release: number): number[] {
  if (dt < 0 || attack < 0 || release < 0) fail("negative");
  if (previous.length === 0) return [...current];
  if (previous.length !== current.length) fail("length");
  return current.map((c, i) => {
    const p = previous[i];
    if (dt === 0) return p;
    const tau = c > p ? attack : release;
    return tau === 0 ? c : c + (p - c) * Math.exp(-dt / tau);
  });
}

export function detectBeats(energies: readonly number[], options: BeatOptions): number[] {
  const { historySize: h, sensitivity, minEnergy, refractory } = options;
  if (!Number.isInteger(h) || h < 1 || !Number.isInteger(refractory) || refractory < 0) fail("options");
  const out: number[] = [];
  for (let i = h; i < energies.length; i++) {
    const mean = energies.slice(i - h, i).reduce((a, b) => a + b, 0) / h;
    const last = out.at(-1);
    if (energies[i] >= minEnergy && energies[i] > sensitivity * mean && (last === undefined || i - last > refractory)) out.push(i);
  }
  return out;
}

export function estimateTempo(beatTimes: readonly number[], minBpm: number, maxBpm: number): number | null {
  if (!(minBpm > 0) || !(maxBpm >= 2 * minBpm)) fail("range");
  if (beatTimes.length < 2) return null;
  const d = beatTimes.slice(1).map((t, i) => t - beatTimes[i]);
  if (d.some((x) => !(x > 0))) fail("order");
  d.sort((a, b) => a - b);
  const mid = d.length >> 1;
  let bpm = 60 / (d.length % 2 ? d[mid] : (d[mid - 1] + d[mid]) / 2);
  while (bpm < minBpm) bpm *= 2;
  while (bpm > maxBpm) bpm /= 2;
  return Math.round(bpm * 10) / 10;
}

function bounce(p: number, v: number, max: number, restitution: number): [number, number] {
  if (p < 0) {
    p = -p;
    v = -v * restitution;
  } else if (p > max) {
    p = 2 * max - p;
    v = -v * restitution;
  }
  return [Math.min(max, Math.max(0, p)), v];
}

export function stepParticles(particles: readonly Particle[], dt: number, o: ParticleOptions): Particle[] {
  if (dt < 0) fail("dt");
  const damp = Math.max(0, 1 - o.drag * dt);
  return particles.filter((q) => q.life - dt > 0).map((q) => {
    const vx = (q.vx + o.gravity.x * dt) * damp;
    const vy = (q.vy + o.gravity.y * dt) * damp;
    const [x, bx] = bounce(q.x + vx * dt, vx, o.width, o.restitution);
    const [y, by] = bounce(q.y + vy * dt, vy, o.height, o.restitution);
    return { x, y, vx: bx, vy: by, life: q.life - dt };
  });
}

export function sampleGradient(stops: readonly Stop[], t: number): string {
  if (!stops.length || stops.some((s) => !/^#[0-9a-f]{6}$/i.test(s.color))) fail("stops");
  const s = [...stops].sort((a, b) => a.at - b.at);
  if (t < s[0].at) return s[0].color.toLowerCase();
  let i = s.length - 1;
  while (s[i].at > t) i--;
  const a = s[i], b = s[i + 1];
  if (a.at === t || !b) return a.color.toLowerCase();
  const f = (t - a.at) / (b.at - a.at);
  return "#" + [1, 3, 5].map((k) => {
    const x = parseInt(a.color.slice(k, k + 2), 16), y = parseInt(b.color.slice(k, k + 2), 16);
    return Math.round(x + (y - x) * f).toString(16).padStart(2, "0");
  }).join("");
}
