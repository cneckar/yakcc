export type Image = { width: number; height: number; data: number[] };
export type History<T> = { past: T[]; present: T; future: T[]; limit: number };

const clamp = (v: number) => Math.min(255, Math.max(0, v));

function build(width: number, height: number, src: Image, at: (x: number, y: number) => [number, number]): Image {
  const data: number[] = [];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [sx, sy] = at(x, y);
      const i = (sy * src.width + sx) * 4;
      data.push(src.data[i], src.data[i + 1], src.data[i + 2], src.data[i + 3]);
    }
  return { width, height, data };
}

function mapRgb(image: Image, f: (rgb: number[]) => number[]): Image {
  const data = Array.from(image.data);
  for (let i = 0; i < data.length; i += 4) {
    const out = f([data[i], data[i + 1], data[i + 2]]);
    for (let c = 0; c < 3; c++) data[i + c] = Math.round(out[c]);
  }
  return { width: image.width, height: image.height, data };
}

export function cropImage(image: Image, rect: { x: number; y: number; width: number; height: number }): Image {
  if (!(rect.width > 0 && rect.height > 0)) throw new RangeError("empty crop");
  const l = Math.max(0, Math.floor(rect.x));
  const t = Math.max(0, Math.floor(rect.y));
  const r = Math.min(image.width, Math.ceil(rect.x + rect.width));
  const b = Math.min(image.height, Math.ceil(rect.y + rect.height));
  if (r <= l || b <= t) throw new RangeError("crop outside image");
  return build(r - l, b - t, image, (x, y) => [x + l, y + t]);
}

export function orientImage(
  image: Image,
  options: { rotate?: number; flipHorizontal?: boolean; flipVertical?: boolean },
): Image {
  const { rotate = 0, flipHorizontal, flipVertical } = options;
  if (!Number.isInteger(rotate / 90)) throw new RangeError("bad rotation");
  let out = build(image.width, image.height, image, (x, y) => [x, y]);
  for (let n = (((rotate / 90) % 4) + 4) % 4; n > 0; n--) {
    const s = out;
    out = build(s.height, s.width, s, (x, y) => [y, s.height - 1 - x]);
  }
  const s = out;
  return build(s.width, s.height, s, (x, y) => [
    flipHorizontal ? s.width - 1 - x : x,
    flipVertical ? s.height - 1 - y : y,
  ]);
}

export function adjustImage(
  image: Image,
  adj: { brightness?: number; contrast?: number; saturation?: number },
): Image {
  const { brightness = 0, contrast = 0, saturation = 0 } = adj;
  for (const v of [brightness, contrast, saturation])
    if (!(v >= -100 && v <= 100)) throw new RangeError("adjustment out of range");
  return mapRgb(image, (rgb) => {
    const b = rgb.map((v) => clamp(v + (brightness * 255) / 100));
    const c = b.map((v) => clamp(((v - 128) * (100 + contrast)) / 100 + 128));
    const l = (299 * c[0] + 587 * c[1] + 114 * c[2]) / 1000;
    return c.map((v) => clamp(l + ((v - l) * (100 + saturation)) / 100));
  });
}

export function applyFilter(image: Image, name: string, intensity = 1): Image {
  const filters: Record<string, (p: number[]) => number[]> = {
    grayscale: ([r, g, b]) => {
      const l = (299 * r + 587 * g + 114 * b) / 1000;
      return [l, l, l];
    },
    sepia: ([r, g, b]) => [
      (393 * r + 769 * g + 189 * b) / 1000,
      (349 * r + 686 * g + 168 * b) / 1000,
      (272 * r + 534 * g + 131 * b) / 1000,
    ],
    invert: (p) => p.map((v) => 255 - v),
  };
  if (!Object.hasOwn(filters, name)) throw new Error("unknown filter");
  if (!(intensity >= 0 && intensity <= 1)) throw new RangeError("bad intensity");
  return mapRgb(image, (p) => filters[name](p).map((v, i) => p[i] + (clamp(v) - p[i]) * intensity));
}

export function convolve(image: Image, kernel: number[][], divisor?: number): Image {
  const n = kernel.length;
  if (n % 2 !== 1 || kernel.some((row) => row.length !== n)) throw new RangeError("bad kernel");
  const d = divisor ?? (kernel.flat().reduce((a, b) => a + b, 0) || 1);
  if (d === 0) throw new RangeError("zero divisor");
  const h = (n - 1) / 2;
  const { width, height } = image;
  const data = Array.from(image.data);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let j = 0; j < n; j++)
          for (let i = 0; i < n; i++) {
            const sx = Math.min(width - 1, Math.max(0, x + i - h));
            const sy = Math.min(height - 1, Math.max(0, y + j - h));
            sum += kernel[j][i] * image.data[(sy * width + sx) * 4 + c];
          }
        data[(y * width + x) * 4 + c] = Math.round(clamp(sum / d));
      }
  return { width, height, data };
}

export function fitDimensions(width: number, height: number, limits: { maxWidth?: number; maxHeight?: number }) {
  const { maxWidth, maxHeight } = limits;
  for (const v of [width, height, maxWidth ?? 1, maxHeight ?? 1])
    if (!Number.isInteger(v) || v <= 0) throw new RangeError("bad size");
  const sw = (maxWidth ?? Infinity) / width;
  const sh = (maxHeight ?? Infinity) / height;
  if (sw >= 1 && sh >= 1) return { width, height };
  if (sw <= sh) return { width: maxWidth!, height: Math.max(1, Math.round((height * maxWidth!) / width)) };
  return { width: Math.max(1, Math.round((width * maxHeight!) / height)), height: maxHeight! };
}

export function createHistory<T>(initial: T, limit = 50): History<T> {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("bad limit");
  return { past: [], present: initial, future: [], limit };
}

export function pushEdit<T>(h: History<T>, state: T): History<T> {
  if (Object.is(h.present, state)) return h;
  const past = [...h.past, h.present];
  return { past: past.slice(Math.max(0, past.length - h.limit)), present: state, future: [], limit: h.limit };
}

export function undoEdit<T>(h: History<T>): History<T> {
  if (h.past.length === 0) return h;
  const present = h.past[h.past.length - 1];
  return { past: h.past.slice(0, -1), present, future: [h.present, ...h.future], limit: h.limit };
}

export function redoEdit<T>(h: History<T>): History<T> {
  if (h.future.length === 0) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), limit: h.limit };
}
