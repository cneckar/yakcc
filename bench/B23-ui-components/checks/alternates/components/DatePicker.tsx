// Alternate: the gridcells themselves take focus, carry visually hidden full dates,
// the month label comes from Intl, and days from neighbouring months fill the weeks.
import { useEffect, useRef, useState } from "react";

const toIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fromIso = (s: string) => { const [y, m, d = 1] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const sameMonth = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
const srOnly = { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" } as const;

export function DatePicker({ label, value, onChange, defaultMonth }: { label: string; value: string | null; onChange: (d: string) => void; defaultMonth?: string }) {
  const [open, setOpen] = useState(false);
  const start = () => (value ? fromIso(value) : defaultMonth ? fromIso(defaultMonth) : new Date());
  const [focused, setFocused] = useState(start);
  const btn = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) gridRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [open, focused]);
  const first = new Date(focused.getFullYear(), focused.getMonth(), 1);
  const gridStart = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
  const days = Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
  const title = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(first);
  const long = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const finish = (d?: Date) => { if (d) onChange(toIso(d)); setOpen(false); btn.current?.focus(); };
  const shift = (days: number) => setFocused((f) => new Date(f.getFullYear(), f.getMonth(), f.getDate() + days));
  const shiftMonth = (n: number) => setFocused((f) => new Date(f.getFullYear(), f.getMonth() + n, 1));
  return (
    <div>
      <button ref={btn} aria-expanded={open} onClick={() => { setFocused(start()); setOpen((o) => !o); }}>
        {value ? `${label} (${value})` : label}
      </button>
      {open && (
        <div role="dialog" aria-modal="false" aria-label={`Choose ${label}`} onKeyDown={(e) => { if (e.key === "Escape") finish(); }}>
          <button aria-label="Previous month" onClick={() => shiftMonth(-1)}>‹</button>
          <strong>{title}</strong>
          <button aria-label="Next month" onClick={() => shiftMonth(1)}>›</button>
          <div ref={gridRef} role="grid" aria-label={title}>
            <div role="row">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <span role="columnheader" key={d}>{d}</span>)}
            </div>
            {Array.from({ length: 6 }, (_, w) => (
              <div role="row" key={w}>
                {days.slice(w * 7, w * 7 + 7).map((d) => (
                  <span
                    key={toIso(d)}
                    role="gridcell"
                    aria-selected={value === toIso(d) ? "true" : undefined}
                    tabIndex={toIso(d) === toIso(focused) ? 0 : -1}
                    style={{ opacity: sameMonth(d, first) ? 1 : 0.4 }}
                    onClick={() => finish(d)}
                    onKeyDown={(e) => {
                      const k: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
                      if (k[e.key]) { e.preventDefault(); shift(k[e.key]); }
                      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); finish(d); }
                    }}
                  >
                    <span aria-hidden="true">{d.getDate()}</span>
                    <span style={srOnly}>{long.format(d)}</span>
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
