// Alternate: plain comparison operators, aria-sort only on sortable headers, stable sort.
import { useState } from "react";

export function SortableTable({ caption, columns, rows, onSortChange }: {
  caption: string; columns: { key: string; label: string; sortable?: boolean }[]; rows: Record<string, string | number>[];
  onSortChange?: (key: string, direction: "ascending" | "descending") => void;
}) {
  const [by, setBy] = useState<string | null>(null);
  const [asc, setAsc] = useState(true);
  const view = by === null ? rows : rows.slice().sort((a, b) => (a[by] < b[by] ? -1 : a[by] > b[by] ? 1 : 0) * (asc ? 1 : -1));
  return (
    <table>
      <caption>{caption}</caption>
      <thead><tr>
        {columns.map((c) => c.sortable ? (
          <th key={c.key} aria-sort={by === c.key ? (asc ? "ascending" : "descending") : "none"}>
            <button onClick={() => {
              const nextAsc = by === c.key ? !asc : true;
              setBy(c.key); setAsc(nextAsc); onSortChange?.(c.key, nextAsc ? "ascending" : "descending");
            }}>{c.label}</button>
          </th>
        ) : <th key={c.key}>{c.label}</th>)}
      </tr></thead>
      <tbody>{view.map((r, i) => <tr key={i}>{columns.map((c) => <td key={c.key}>{String(r[c.key])}</td>)}</tr>)}</tbody>
    </table>
  );
}
