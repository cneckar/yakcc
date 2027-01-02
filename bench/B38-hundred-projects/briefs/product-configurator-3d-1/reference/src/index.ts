export type Part = { visible: boolean; color: string };
export type Choice = {
  id: string; price: number;
  requires?: Record<string, string[]>;
  parts?: Record<string, Partial<Part>>;
};
export type Option = { id: string; default: string; choices: Choice[] };
export type Product = { basePrice: number; options: Option[] };
export type Selection = Record<string, string>;
export type Orbit = { yaw: number; pitch: number; distance: number };
type Vec = [number, number, number];

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const unmet = (c: Choice, s: Selection) =>
  Object.entries(c.requires ?? {}).filter(([o, ids]) => !has(s, o) || !ids.includes(s[o])).map(([o]) => o);

export function resolveSelection(product: Product, requested: Selection) {
  const selection: Selection = {};
  const changed: string[] = [];
  for (const o of product.options) {
    const ok = o.choices.filter(c => unmet(c, selection).length === 0);
    const asked = has(requested, o.id) ? requested[o.id] : undefined;
    const pick = ok.find(c => c.id === asked) ?? ok.find(c => c.id === o.default) ?? ok[0];
    if (pick) selection[o.id] = pick.id;
    if (asked !== undefined && asked !== pick?.id) changed.push(o.id);
  }
  return { selection, changed };
}

export function getAvailability(product: Product, selection: Selection, optionId: string) {
  const option = product.options.find(o => o.id === optionId);
  if (!option) throw new RangeError("unknown option");
  const order = product.options.map(o => o.id);
  return option.choices.map(c => {
    const missing = unmet(c, selection).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return { id: c.id, available: missing.length === 0, missing };
  });
}

const chosen = (product: Product, selection: Selection) => {
  const s = resolveSelection(product, selection).selection;
  return product.options.flatMap(o => o.choices.filter(c => has(s, o.id) && c.id === s[o.id]));
};

export function priceSelection(product: Product, selection: Selection, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 1) throw new RangeError("quantity");
  const unit = Math.max(0, chosen(product, selection).reduce((t, c) => t + c.price, product.basePrice));
  const subtotal = unit * quantity;
  const percent = quantity >= 50 ? 10 : quantity >= 10 ? 5 : 0;
  const discount = Math.round((subtotal * percent) / 100);
  return { unit, subtotal, discount, total: subtotal - discount };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function applyOrbit(
  state: Orbit,
  input: { dx?: number; dy?: number; wheel?: number },
  limits: { minDistance: number; maxDistance: number },
): Orbit {
  const { minDistance, maxDistance } = limits;
  if (minDistance <= 0 || minDistance > maxDistance) throw new RangeError("limits");
  const { dx = 0, dy = 0, wheel = 0 } = input;
  return {
    yaw: (((state.yaw - dx * 0.5) % 360) + 360) % 360,
    pitch: clamp(state.pitch + dy * 0.5, -85, 85),
    distance: clamp(state.distance * 1.1 ** wheel, minDistance, maxDistance),
  };
}

const rad = (d: number) => (d * Math.PI) / 180;

export function orbitToPosition({ yaw, pitch, distance }: Orbit, target: Vec): Vec {
  const flat = distance * Math.cos(rad(pitch));
  return [
    target[0] + flat * Math.sin(rad(yaw)),
    target[1] + distance * Math.sin(rad(pitch)),
    target[2] + flat * Math.cos(rad(yaw)),
  ];
}

export function fitCameraDistance(box: { min: Vec; max: Vec }, fovYDeg: number, aspect: number, margin = 1): number {
  const size = box.max.map((v, i) => v - box.min[i]);
  if (size.some(v => v < 0) || !(fovYDeg > 0 && fovYDeg < 180) || !(aspect > 0) || !(margin > 0))
    throw new RangeError("fit");
  const v = rad(fovYDeg) / 2;
  const h = Math.atan(Math.tan(v) * aspect);
  return ((Math.hypot(...size) / 2) * margin) / Math.sin(Math.min(v, h));
}

export function encodeSelection(product: Product, selection: Selection): string {
  return product.options
    .filter(o => has(selection, o.id) && selection[o.id] !== o.default && o.choices.some(c => c.id === selection[o.id]))
    .map(o => `${o.id}:${selection[o.id]}`)
    .join(";");
}

export function decodeSelection(product: Product, code: string): Selection {
  const requested: Selection = {};
  for (const segment of code.replace(/^#/, "").split(";")) {
    const bits = segment.split(":");
    if (bits.length !== 2) continue;
    const option = product.options.find(o => o.id === bits[0]);
    if (option?.choices.some(c => c.id === bits[1])) requested[bits[0]] = bits[1];
  }
  return resolveSelection(product, requested).selection;
}

function normalColor(c: string): string {
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) throw new RangeError("color");
  const hex = c.slice(1).toLowerCase();
  return "#" + (hex.length === 3 ? [...hex].map(x => x + x).join("") : hex);
}

export function buildScene(product: Product, baseParts: Record<string, Part>, selection: Selection) {
  const scene: Record<string, Part> = {};
  for (const [name, p] of Object.entries(baseParts)) scene[name] = { visible: p.visible, color: normalColor(p.color) };
  for (const choice of chosen(product, selection)) {
    for (const [name, patch] of Object.entries(choice.parts ?? {})) {
      if (!has(scene, name)) continue;
      if (patch.visible !== undefined) scene[name].visible = patch.visible;
      if (patch.color !== undefined) scene[name].color = normalColor(patch.color);
    }
  }
  return scene;
}
