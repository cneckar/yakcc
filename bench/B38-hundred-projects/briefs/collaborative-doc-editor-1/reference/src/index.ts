export type Op =
  | { type: "insert"; pos: number; text: string }
  | { type: "delete"; pos: number; length: number };
export type Selection = { anchor: number; head: number };
export type MarkType = "bold" | "italic" | "underline";
export type Mark = { type: MarkType; start: number; end: number };
export type Segment = { text: string; marks: MarkType[] };

const isIndex = (n: number) => Number.isInteger(n) && n >= 0;
const size = (op: Op) => (op.type === "insert" ? op.text.length : op.length);

function check(text: string, op: Op): void {
  if (!isIndex(op.pos) || op.pos > text.length) throw new RangeError("bad pos");
  if (op.type === "delete" && (!isIndex(op.length) || op.pos + op.length > text.length))
    throw new RangeError("bad length");
}

export function applyOp(text: string, op: Op): string {
  check(text, op);
  return op.type === "insert"
    ? text.slice(0, op.pos) + op.text + text.slice(op.pos)
    : text.slice(0, op.pos) + text.slice(op.pos + op.length);
}

export function invertOp(text: string, op: Op): Op {
  check(text, op);
  return op.type === "insert"
    ? { type: "delete", pos: op.pos, length: op.text.length }
    : { type: "insert", pos: op.pos, text: text.slice(op.pos, op.pos + op.length) };
}

const afterDelete = (p: number, at: number, n: number) => (p <= at ? p : Math.max(at, p - n));

export function transformOp(op: Op, against: Op, opHasPriority: boolean): Op[] {
  if (size(op) === 0) return [];
  if (size(against) === 0) return [{ ...op }];
  const n = size(against);
  const q = against.pos;
  if (op.type === "insert") {
    if (against.type === "delete") return [{ ...op, pos: afterDelete(op.pos, q, n) }];
    const move = q < op.pos || (q === op.pos && !opHasPriority);
    return [{ ...op, pos: op.pos + (move ? n : 0) }];
  }
  const end = op.pos + op.length;
  if (against.type === "insert") {
    if (q <= op.pos) return [{ ...op, pos: op.pos + n }];
    if (q >= end) return [{ ...op }];
    return [
      { type: "delete", pos: op.pos, length: q - op.pos },
      { type: "delete", pos: op.pos + n, length: end - q },
    ];
  }
  const pos = afterDelete(op.pos, q, n);
  const length = afterDelete(end, q, n) - pos;
  return length ? [{ type: "delete", pos, length }] : [];
}

export function transformSelection(selection: Selection, op: Op, isOwn: boolean): Selection {
  const move = (p: number) => {
    if (op.type === "delete") return afterDelete(p, op.pos, op.length);
    return op.pos < p || (op.pos === p && isOwn) ? p + op.text.length : p;
  };
  return { anchor: move(selection.anchor), head: move(selection.head) };
}

function normalize(marks: Mark[]): Mark[] {
  const sorted = marks
    .filter((m) => m.end > m.start)
    .map((m) => ({ ...m }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.start - b.start);
  const out: Mark[] = [];
  for (const m of sorted) {
    const last = out[out.length - 1];
    if (last && last.type === m.type && m.start <= last.end) last.end = Math.max(last.end, m.end);
    else out.push(m);
  }
  return out.sort((a, b) => a.start - b.start || a.type.localeCompare(b.type));
}

export function toggleMark(marks: Mark[], type: MarkType, start: number, end: number): Mark[] {
  if (!isIndex(start) || !isIndex(end) || start > end) throw new RangeError("bad range");
  const list = normalize(marks);
  if (start === end) return list;
  const covered = list.some((m) => m.type === type && m.start <= start && m.end >= end);
  if (!covered) return normalize([...list, { type, start, end }]);
  return normalize(
    list.flatMap((m) =>
      m.type !== type
        ? [m]
        : [
            { type, start: m.start, end: Math.min(m.end, start) },
            { type, start: Math.max(m.start, end), end: m.end },
          ],
    ),
  );
}

export function adjustMarks(marks: Mark[], op: Op): Mark[] {
  const list = normalize(marks);
  if (size(op) === 0) return list;
  return normalize(
    list.map((m) => {
      if (op.type === "delete")
        return { ...m, start: afterDelete(m.start, op.pos, op.length), end: afterDelete(m.end, op.pos, op.length) };
      const n = op.text.length;
      if (op.pos <= m.start) return { ...m, start: m.start + n, end: m.end + n };
      return op.pos <= m.end ? { ...m, end: m.end + n } : m;
    }),
  );
}

export function toSegments(text: string, marks: Mark[]): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < text.length; i++) {
    const types = [...new Set(marks.filter((m) => m.start <= i && i < m.end).map((m) => m.type))].sort();
    const last = out[out.length - 1];
    if (last && last.marks.join() === types.join()) last.text += text[i];
    else out.push({ text: text[i]!, marks: types });
  }
  return out;
}
