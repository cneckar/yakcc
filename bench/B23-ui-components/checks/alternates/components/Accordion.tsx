// Alternate: collapsed panels are unmounted; headers wrap in role="heading" divs; arrows don't wrap.
import { useState, type ReactNode } from "react";

export function Accordion({ items, allowMultiple = false }: { items: { id: string; title: string; content: ReactNode }[]; allowMultiple?: boolean }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setOpen((o) => (allowMultiple ? { ...o, [id]: !o[id] } : { [id]: !o[id] }));
  const headers = () => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-acc-header]"));
  const focusAt = (i: number) => headers()[i]?.focus();
  return (
    <div>
      {items.map((it) => (
        <div key={it.id}>
          <div role="heading" aria-level={3}>
            <button
              data-acc-header
              id={`h-${it.id}`}
              aria-expanded={!!open[it.id]}
              onClick={() => toggle(it.id)}
              onKeyDown={(e) => {
                const all = headers();
                const i = all.indexOf(e.currentTarget);
                if (e.key === "ArrowDown") { e.preventDefault(); focusAt(Math.min(i + 1, all.length - 1)); }
                if (e.key === "ArrowUp") { e.preventDefault(); focusAt(Math.max(i - 1, 0)); }
                if (e.key === "Home") { e.preventDefault(); focusAt(0); }
                if (e.key === "End") { e.preventDefault(); focusAt(all.length - 1); }
              }}
            >
              {it.title}
            </button>
          </div>
          {open[it.id] && <div role="region" aria-labelledby={`h-${it.id}`}>{it.content}</div>}
        </div>
      ))}
    </div>
  );
}
