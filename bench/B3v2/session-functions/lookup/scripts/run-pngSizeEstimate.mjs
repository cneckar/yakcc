// Row 19: session pngSizeEstimate vs the real PNG byte size from pngjs@7 (npm, outside corpus).
// Agree = estimate within ±10% of the real encoded size. Inputs: synthetic RGBA of the kinds the tests use.
import { createRequire } from "node:module";
const require = createRequire("/tmp/b3v2-lookup/B/png/package.json");
const { PNG } = require("pngjs");
function pngSizeEstimate(pixels, width) {
  const stride = width * 4; const counts = new Uint32Array(256);
  for (let i = 0; i < pixels.length; i++) { const above = i >= stride ? pixels[i - stride] : 0; counts[(pixels[i] - above) & 255]++; }
  let bits = 0, inRun = false;
  for (let i = 0; i < pixels.length; i++) { const above = i >= stride ? pixels[i - stride] : 0; const r = (pixels[i] - above) & 255;
    if (r === 0 && inRun) continue; bits += Math.log2(pixels.length / counts[r]); inRun = r === 0; }
  return bits / 8;
}
// wrapper: 5 lines
function realPng(pixels, width) {
  const png = new PNG({ width, height: pixels.length / 4 / width });
  png.data = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.length);
  return PNG.sync.write(png).length;
}
const xs = (s) => { s = (s ^ (s << 13)) >>> 0; s = (s ^ (s >>> 17)) >>> 0; return (s ^ (s << 5)) >>> 0; };
const rgba = (w, h, f) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < d.length; i += 4) { const v = f(i / 4, w); d[i] = v; d[i + 1] = (v * 3) & 255; d[i + 2] = v; d[i + 3] = 255; } return d; };
let seed = 1; const rnd = () => (seed = xs(seed)) >>> 24;
const cases = {
  flat200: rgba(200, 200, () => 90),
  noise200: rgba(200, 200, rnd),
  noise100: rgba(100, 100, rnd),
  vgrad: rgba(200, 200, (i, w) => Math.floor(i / w) % 256),
  hgrad: rgba(200, 200, (i, w) => (i % w) % 256),
  stripes: rgba(300, 100, (i, w) => ((i % w) >> 3) & 1 ? 255 : 0),
  checker: rgba(256, 256, (i, w) => (((i % w) >> 4) ^ (Math.floor(i / w) >> 4)) & 1 ? 240 : 20),
  lowNoise: rgba(200, 200, (i) => 128 + (rnd() & 7)),
  screenshotLike: rgba(400, 300, (i, w) => { const x = i % w, y = Math.floor(i / w); return (y % 20 < 2 || (x > 50 && x < 60)) ? 30 : 250; }),
  radial: rgba(200, 200, (i, w) => { const x = i % w - 100, y = Math.floor(i / w) - 100; return Math.floor(Math.sqrt(x * x + y * y)) & 255; }),
};
let agree = 0, n = 0;
for (const [name, px] of Object.entries(cases)) {
  n++; const w = name === "stripes" ? 300 : name === "checker" ? 256 : name === "noise100" ? 100 : name === "screenshotLike" ? 400 : 200;
  const est = pngSizeEstimate(px, w);
  const real = realPng(px, w); const ok = Math.abs(est - real) <= 0.1 * real; if (ok) agree++;
  console.log(name.padEnd(15), "estimate", Math.round(est), "real", real, ok ? "ok" : "DIFF");
}
console.log(`agree ${agree}/${n}`);
