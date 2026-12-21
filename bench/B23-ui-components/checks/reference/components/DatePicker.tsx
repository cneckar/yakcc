import { useEffect, useId, useRef, useState } from "react";

export interface DatePickerProps {
  label: string;
  value: string | null;
  onChange: (date: string) => void;
  defaultMonth?: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d ?? 1); };
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d: Date, n: number) => {
  const t = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  return new Date(t.getFullYear(), t.getMonth(), Math.min(d.getDate(), last));
};

export function DatePicker({ label, value, onChange, defaultMonth }: DatePickerProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const initial = () => (value ? parse(value) : defaultMonth ? parse(defaultMonth) : new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [focus, setFocus] = useState<Date>(initial);
  const toggle = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLTableElement>(null);

  useEffect(() => {
    if (open) grid.current?.querySelector<HTMLButtonElement>(`[data-date="${iso(focus)}"]`)?.focus();
  }, [open, focus]);

  const close = () => { setOpen(false); toggle.current?.focus(); };
  const pick = (d: Date) => { onChange(iso(d)); close(); };

  const year = focus.getFullYear();
  const month = focus.getMonth();
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (Date | null)[] = [...Array(first.getDay()).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => new Date(year, month, i + 1))];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
  const caption = `${MONTHS[month]} ${year}`;

  return (
    <div>
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => { if (!open) setFocus(initial()); setOpen(!open); }}
      >
        {label}{value ? `: ${value}` : ""}
      </button>
      {open && (
        <div role="dialog" aria-label={label} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); close(); } }}>
          <button type="button" onClick={() => setFocus(addMonths(focus, -1))}>Previous month</button>
          <span id={`${id}-cap`} aria-live="polite">{caption}</span>
          <button type="button" onClick={() => setFocus(addMonths(focus, 1))}>Next month</button>
          <table
            ref={grid}
            role="grid"
            aria-labelledby={`${id}-cap`}
            onKeyDown={(e) => {
              const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
              if (e.key in moves) { e.preventDefault(); setFocus(addDays(focus, moves[e.key])); }
              else if (e.key === "PageUp") { e.preventDefault(); setFocus(addMonths(focus, -1)); }
              else if (e.key === "PageDown") { e.preventDefault(); setFocus(addMonths(focus, 1)); }
            }}
          >
            <thead>
              <tr>{WEEKDAYS.map((d) => <th key={d} role="columnheader" scope="col">{d}</th>)}</tr>
            </thead>
            <tbody>
              {weeks.map((week, w) => (
                <tr key={w}>
                  {week.map((d, i) =>
                    d ? (
                      <td key={i} role="gridcell" aria-selected={value === iso(d)}>
                        <button
                          type="button"
                          data-date={iso(d)}
                          tabIndex={iso(d) === iso(focus) ? 0 : -1}
                          aria-label={`${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`}
                          onClick={() => pick(d)}
                          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(d); } }}
                        >
                          {d.getDate()}
                        </button>
                      </td>
                    ) : (
                      <td key={i} />
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
