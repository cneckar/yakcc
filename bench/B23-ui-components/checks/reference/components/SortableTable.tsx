import { useMemo, useState } from "react";

type Direction = "ascending" | "descending";
export interface SortableTableProps {
  caption: string;
  columns: { key: string; label: string; sortable?: boolean }[];
  rows: Record<string, string | number>[];
  onSortChange?: (key: string, direction: Direction) => void;
}

export function SortableTable({ caption, columns, rows, onSortChange }: SortableTableProps) {
  const [sort, setSort] = useState<{ key: string; direction: Direction } | null>(null);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const factor = sort.direction === "ascending" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      const cmp = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { sensitivity: "base" });
      return cmp * factor;
    });
  }, [rows, sort]);

  const toggle = (key: string) => {
    const direction: Direction = sort?.key === key && sort.direction === "ascending" ? "descending" : "ascending";
    setSort({ key, direction });
    onSortChange?.(key, direction);
  };

  return (
    <table>
      <caption>{caption}</caption>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.key} scope="col" aria-sort={c.sortable ? (sort?.key === c.key ? sort.direction : "none") : undefined}>
              {c.sortable ? (
                <button type="button" onClick={() => toggle(c.key)}>
                  {c.label}
                  <span aria-hidden="true">{sort?.key === c.key ? (sort.direction === "ascending" ? " ▲" : " ▼") : ""}</span>
                </button>
              ) : (
                c.label
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sorted.map((row, i) => (
          <tr key={i}>
            {columns.map((c) => (
              <td key={c.key}>{row[c.key]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
