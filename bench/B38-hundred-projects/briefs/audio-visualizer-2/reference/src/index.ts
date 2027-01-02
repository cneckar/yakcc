export interface Column { min: number; max: number }
export interface Peak { value: number; hold: number }
export interface Particle { x: number; y: number; vx: number; vy: number; age: number; life: number }

export function waveformColumns(samples: number[], columns: number): Column[] {
  if (!Number.isInteger(columns) || columns <= 0) throw new RangeError("columns");
  const n = samples.length;
  return Array.from({ length: columns }, (_, i) => {
    if (n === 0) return { min: 0, max: 0 };
    const start = Math.floor((i * n) / columns);
    const end = Math.max(start + 1, Math.floor(((i + 1) * n) / columns));
    let min = Infinity, max = -Infinity;
    for (let j = start; j < end; j++) {
      min = Math.min(min, samples[j]);
      max = Math.max(max, samples[j]);
    }
    return { min, max };
  });
}

export function findTrigger(samples: number[], level: number, hysteresis: number): number {
  if (hysteresis < 0) throw new RangeError("hysteresis");
  let armed = false;
  for (let i = 0; i < samples.length; i++) {
    if (armed && samples[i] >= level) return i;
    if (samples[i] < level - hysteresis) armed = true;
  }
  return -1;
}

export function autoGain(levels: number[], decay: number, floor: number): number[] {
  if (!(decay > 0 && decay <= 1) || !(floor > 0)) throw new RangeError("decay/floor");
  let ref = floor;
  return levels.map((raw) => {
    const x = Math.max(0, raw);
    ref = Math.max(x, ref * decay, floor);
    return x / ref;
  });
}

export function updatePeaks(state: Peak[], levels: number[], dt: number, holdTime: number, fallRate: number): Peak[] {
  if (dt < 0) throw new RangeError("dt");
  return levels.map((level, i) => {
    const prev = state[i] ?? { value: 0, hold: 0 };
    if (level >= prev.value) return { value: level, hold: holdTime };
    const remaining = prev.hold - dt;
    if (remaining >= 0) return { value: prev.value, hold: remaining };
    return { value: Math.max(level, prev.value + fallRate * remaining), hold: 0 };
  });
}

export function estimateTempo(onsets: number[], minBpm: number, maxBpm: number): number | null {
  if (!(minBpm > 0) || !(maxBpm >= 2 * minBpm)) throw new RangeError("bpm range");
  const values: number[] = [];
  for (let i = 1; i < onsets.length; i++) {
    const d = onsets[i] - onsets[i - 1];
    if (d <= 0) continue;
    let bpm = 60 / d;
    while (bpm < minBpm) bpm *= 2;
    while (bpm > maxBpm) bpm /= 2;
    values.push(bpm);
  }
  if (values.length === 0) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  return Math.round(median * 10) / 10;
}

export function sampleGradient(stops: { at: number; color: string }[], t: number): string {
  if (stops.length === 0 || stops.some((s) => !/^#[0-9a-fA-F]{6}$/.test(s.color))) throw new RangeError("stops");
  const sorted = [...stops].sort((a, b) => a.at - b.at);
  let i = -1;
  while (i + 1 < sorted.length && sorted[i + 1].at <= t) i++;
  if (i < 0) return sorted[0].color.toLowerCase();
  const a = sorted[i], b = sorted[i + 1];
  if (!b) return a.color.toLowerCase();
  const f = (t - a.at) / (b.at - a.at);
  const hex = [1, 3, 5].map((k) => {
    const from = parseInt(a.color.slice(k, k + 2), 16);
    const to = parseInt(b.color.slice(k, k + 2), 16);
    return Math.round(from + (to - from) * f).toString(16).padStart(2, "0");
  });
  return "#" + hex.join("");
}

export function stepParticles(particles: Particle[], dt: number, options: { gravity: number; drag: number }): Particle[] {
  if (dt < 0) throw new RangeError("dt");
  const damp = Math.max(0, 1 - options.drag * dt);
  return particles.flatMap((p) => {
    const age = p.age + dt;
    if (age >= p.life) return [];
    const vx = p.vx * damp;
    const vy = (p.vy + options.gravity * dt) * damp;
    return [{ x: p.x + vx * dt, y: p.y + vy * dt, vx, vy, age, life: p.life }];
  });
}
