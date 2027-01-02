export type Card = {
  id: string; columnId: string; position: number; title: string;
  assignee: string | null; labels: string[]; version: number;
};
export type BoardEvent =
  | { type: "created"; card: Card }
  | { type: "updated"; id: string; version: number;
      changes: Partial<Pick<Card, "columnId" | "position" | "title" | "assignee" | "labels">> }
  | { type: "deleted"; id: string; version: number };

const STEP = 1024;

export function sortColumn(cards: Card[], columnId: string): Card[] {
  return cards
    .filter((c) => c.columnId === columnId)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function positionForIndex(positions: number[], index: number): number | null {
  const n = positions.length;
  if (!Number.isInteger(index) || index < 0 || index > n) throw new RangeError("bad index");
  if (n === 0) return STEP;
  if (index === 0) return positions[0]! - STEP;
  if (index === n) return positions[n - 1]! + STEP;
  const lo = positions[index - 1]!;
  const hi = positions[index]!;
  const mid = (lo + hi) / 2;
  return mid > lo && mid < hi ? mid : null;
}

export function moveCard(cards: Card[], cardId: string, toColumnId: string, toIndex: number): Card[] {
  const card = cards.find((c) => c.id === cardId);
  if (!card) throw new Error("unknown card");
  if (!Number.isInteger(toIndex) || toIndex < 0) throw new RangeError("bad index");
  const column = sortColumn(cards, toColumnId);
  const others = column.filter((c) => c.id !== cardId);
  const index = Math.min(toIndex, others.length);
  if (card.columnId === toColumnId && column.findIndex((c) => c.id === cardId) === index) {
    return cards.slice();
  }
  const position = positionForIndex(others.map((c) => c.position), index);
  const moved = { ...card, columnId: toColumnId, version: card.version + 1 };
  const changed = new Map<string, Card>();
  if (position === null) {
    const order = [...others.slice(0, index), moved, ...others.slice(index)];
    order.forEach((c, i) => changed.set(c.id, { ...c, position: (i + 1) * STEP }));
  } else {
    changed.set(cardId, { ...moved, position });
  }
  return cards.map((c) => changed.get(c.id) ?? c);
}

export function dropIndex(
  rects: { id: string; top: number; height: number }[], pointerY: number, draggedId: string,
): number {
  return rects.filter((r) => r.id !== draggedId && r.top + r.height / 2 < pointerY).length;
}

export function applyEvents(cards: Card[], events: BoardEvent[]): Card[] {
  const result = cards.slice();
  for (const e of events) {
    const id = e.type === "created" ? e.card.id : e.id;
    const i = result.findIndex((c) => c.id === id);
    const current = result[i];
    if (e.type === "created") {
      if (!current) result.push(e.card);
      else if (e.card.version > current.version) result[i] = e.card;
    } else if (current && e.version > current.version) {
      if (e.type === "deleted") result.splice(i, 1);
      else result[i] = { ...current, ...e.changes, version: e.version };
    }
  }
  return result;
}

export function filterCards(
  cards: Card[], query: { text?: string; assignee?: string | null; labels?: string[] },
): Card[] {
  const terms = (query.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return cards.filter((c) =>
    terms.every((t) => c.title.toLowerCase().includes(t)) &&
    (query.assignee === undefined || c.assignee === query.assignee) &&
    (query.labels ?? []).every((l) => c.labels.includes(l)));
}

export function columnSummaries(columns: { id: string; limit: number | null }[], cards: Card[]) {
  return columns.map(({ id, limit }) => {
    const count = cards.filter((c) => c.columnId === id).length;
    const status: "ok" | "full" | "over" =
      limit === null || count < limit ? "ok" : count === limit ? "full" : "over";
    return { columnId: id, count, limit, status };
  });
}
