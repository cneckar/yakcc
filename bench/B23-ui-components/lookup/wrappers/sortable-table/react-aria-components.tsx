//# source: react-aria-components@1.23.0
//# NOTE: the sort state and the row comparison below are the wrapper's own behaviour (not allowed); kept only to show which check steps the library itself fails.
//# result: 0/3 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: renders a table named by its caption with rows in the given order; sorts numbers ascending then descending and reports it; sorts strings alphabetically with the keyboard
import { useState } from "react";
import { Cell, Column, Row, Table, TableBody, TableHeader, type SortDescriptor } from "react-aria-components";
type Props = { caption: string; columns: { key: string; label: string; sortable?: boolean }[]; rows: Record<string, string | number>[]; onSortChange?: (key: string, d: "ascending" | "descending") => void };
export function SortableTable({ caption, columns, rows, onSortChange }: Props) {
  const [sort, setSort] = useState<SortDescriptor>();
  const k = sort?.column as string, dir = sort?.direction === "descending" ? -1 : 1;
  const sorted = k ? [...rows].sort((a, b) => (a[k] < b[k] ? -dir : a[k] > b[k] ? dir : 0)) : rows;
  return (
    <Table aria-label={caption} sortDescriptor={sort} onSortChange={(s) => { setSort(s); onSortChange?.(String(s.column), s.direction); }}>
      <TableHeader>{columns.map((c) => <Column key={c.key} id={c.key} isRowHeader={c === columns[0]} allowsSorting={c.sortable}>{c.label}</Column>)}</TableHeader>
      <TableBody>{sorted.map((r, i) => <Row key={i}>{columns.map((c) => <Cell key={c.key}>{r[c.key]}</Cell>)}</Row>)}</TableBody>
    </Table>
  );
}
