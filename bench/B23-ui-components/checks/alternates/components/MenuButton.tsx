// Alternate: the menu listens on document for keys; items are buttons with role="menuitem".
import { useEffect, useRef, useState } from "react";

export function MenuButton({ label, items, onSelect }: { label: string; items: { id: string; label: string }[]; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const itemEls = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  useEffect(() => { if (open) itemEls()[0]?.focus(); }, [open]);
  const done = (id?: string) => { setOpen(false); btn.current?.focus(); if (id) onSelect(id); };
  return (
    <>
      <button ref={btn} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}>
        {label}
      </button>
      {open && (
        <div ref={menu} role="menu" onKeyDown={(e) => {
          const els = itemEls();
          const i = els.indexOf(document.activeElement as HTMLElement);
          const to = (j: number) => { e.preventDefault(); els[(j + els.length) % els.length].focus(); };
          if (e.key === "ArrowDown") to(i + 1);
          else if (e.key === "ArrowUp") to(i - 1);
          else if (e.key === "Home") to(0);
          else if (e.key === "End") to(els.length - 1);
          else if (e.key === "Escape") { e.preventDefault(); done(); }
          else if (e.key === "Enter") { e.preventDefault(); done(items[i]?.id); }
        }}>
          {items.map((it) => (
            <button key={it.id} role="menuitem" tabIndex={-1} onClick={() => done(it.id)}>{it.label}</button>
          ))}
        </div>
      )}
    </>
  );
}
