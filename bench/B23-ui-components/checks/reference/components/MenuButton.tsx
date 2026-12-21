import { useEffect, useId, useRef, useState } from "react";

export interface MenuButtonProps {
  label: string;
  items: { id: string; label: string }[];
  onSelect: (id: string) => void;
}

export function MenuButton({ label, items, onSelect }: MenuButtonProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [focusIndex, setFocusIndex] = useState(0);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);

  useEffect(() => {
    if (open) itemRefs.current[focusIndex]?.focus();
  }, [open, focusIndex]);

  const openAt = (i: number) => { setFocusIndex(i); setOpen(true); };
  const close = () => { setOpen(false); buttonRef.current?.focus(); };
  const choose = (itemId: string) => { onSelect(itemId); close(); };

  return (
    <div>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={`${id}-menu`}
        onClick={() => (open ? setOpen(false) : openAt(0))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); openAt(0); }
        }}
      >
        {label}
      </button>
      {open && (
        <ul
          role="menu"
          id={`${id}-menu`}
          aria-label={label}
          onKeyDown={(e) => {
            const n = items.length;
            const moves: Record<string, number> = { ArrowDown: (focusIndex + 1) % n, ArrowUp: (focusIndex - 1 + n) % n, Home: 0, End: n - 1 };
            if (e.key in moves) { e.preventDefault(); setFocusIndex(moves[e.key]); }
            else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(items[focusIndex].id); }
            else if (e.key === "Escape") { e.preventDefault(); close(); }
            else if (e.key === "Tab") setOpen(false);
          }}
        >
          {items.map((it, i) => (
            <li
              key={it.id}
              ref={(el) => { itemRefs.current[i] = el; }}
              role="menuitem"
              tabIndex={-1}
              onClick={() => choose(it.id)}
            >
              {it.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
