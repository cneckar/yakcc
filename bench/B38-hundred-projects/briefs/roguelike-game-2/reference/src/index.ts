const nat = (n: number) => Number.isInteger(n) && n >= 0;

type Stack = { id: string; quantity: number };
export function addToInventory(inventory: Stack[], item: Stack, rules: { maxStack: number; maxSlots: number }) {
  const { maxStack, maxSlots } = rules;
  if (!nat(item.quantity) || !nat(maxSlots) || !nat(maxStack) || maxStack < 1) throw new RangeError("bad quantity or rules");
  let left = item.quantity;
  const out = inventory.map((s) => {
    if (s.id !== item.id) return { ...s };
    const add = Math.max(0, Math.min(left, maxStack - s.quantity));
    left -= add;
    return { id: s.id, quantity: s.quantity + add };
  });
  while (left > 0 && out.length < maxSlots) {
    const q = Math.min(left, maxStack);
    out.push({ id: item.id, quantity: q });
    left -= q;
  }
  return { inventory: out, leftover: left };
}

type Stats = { attack: number; defense: number; maxHp: number };
type Gear = Partial<Stats> & { slot: "weapon" | "armor" | "ring" };
export function effectiveStats(base: Stats, equipment: Gear[]): Stats {
  const free = { weapon: 1, armor: 1, ring: 2 };
  let { attack, defense, maxHp } = base;
  for (const g of equipment) {
    if (--free[g.slot] < 0) throw new Error("slot overfilled");
    attack += g.attack ?? 0;
    defense += g.defense ?? 0;
    maxHp += g.maxHp ?? 0;
  }
  return { attack: Math.max(0, attack), defense: Math.max(0, defense), maxHp: Math.max(1, maxHp) };
}

type Status = { kind: "poison" | "regen" | "haste"; power: number; turns: number };
export function tickStatuses(actor: { hp: number; maxHp: number; statuses: Status[] }) {
  let hp = actor.hp;
  for (const s of actor.statuses) {
    if (s.kind === "poison") hp -= s.power;
    if (s.kind === "regen") hp = Math.min(actor.maxHp, hp + s.power);
    if (hp <= 0) return { hp: 0, statuses: [] as Status[], died: true };
  }
  const statuses = actor.statuses.map((s) => ({ ...s, turns: s.turns - 1 })).filter((s) => s.turns > 0);
  return { hp, statuses, died: false };
}

type Actor = { id: string; speed: number; energy: number };
export function turnOrder(actors: Actor[], count: number) {
  if (!nat(count) || actors.some((a) => !nat(a.speed) || a.speed < 1) || (count > 0 && actors.length === 0))
    throw new RangeError("bad input");
  const list = actors.map((a) => ({ ...a }));
  const order: string[] = [];
  while (order.length < count) {
    const best = list.reduce((b, a) => (a.energy > b.energy ? a : b));
    if (best.energy >= 100) {
      best.energy -= 100;
      order.push(best.id);
    } else for (const a of list) a.energy += a.speed;
  }
  return { order, actors: list };
}

export function gainExperience(hero: { level: number; xp: number; hp: number; maxHp: number }, amount: number) {
  if (!nat(amount)) throw new RangeError("bad amount");
  let { level, xp, hp, maxHp } = hero;
  xp += amount;
  let levelsGained = 0;
  while (level < 20 && xp >= 50 * level) {
    xp -= 50 * level;
    level++;
    levelsGained++;
    hp += 5;
    maxHp += 5;
  }
  if (level >= 20) xp = 0;
  return { level, xp, hp, maxHp, levelsGained };
}

export function displayName(
  item: { kind: "potion" | "scroll"; type: string; quantity: number },
  knowledge: { appearances: Record<string, string>; identified: string[] },
): string {
  const { kind, type, quantity } = item;
  if (!nat(quantity) || quantity < 1) throw new RangeError("bad quantity");
  const noun = quantity > 1 ? `${kind}s` : kind;
  let phrase = `${noun} of ${type}`;
  if (!knowledge.identified.includes(type)) {
    if (!Object.hasOwn(knowledge.appearances, type)) throw new Error("no appearance");
    const look = knowledge.appearances[type];
    phrase = kind === "potion" ? `${look} ${noun}` : `${noun} labelled ${look}`;
  }
  if (quantity > 1) return `${quantity} ${phrase}`;
  return `${/^[aeiou]/i.test(phrase) ? "an" : "a"} ${phrase}`;
}

type Entry = { name: string; score: number; turns: number };
export function recordRun(
  table: Entry[],
  run: { name: string; depth: number; gold: number; kills: number; turns: number; won: boolean },
  limit: number,
) {
  if (!nat(limit)) throw new RangeError("bad limit");
  const score = run.depth * 100 + run.gold + run.kills * 10 + (run.won ? 1000 : 0);
  const entry = { name: run.name, score, turns: run.turns };
  let i = table.findIndex((e) => score > e.score || (score === e.score && run.turns < e.turns));
  if (i < 0) i = table.length;
  const next = [...table.slice(0, i), entry, ...table.slice(i)].slice(0, limit);
  return { table: next.map((e) => ({ ...e })), rank: i < limit ? i + 1 : null };
}
