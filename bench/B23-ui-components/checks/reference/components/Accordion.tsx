import { useId, useRef, useState, type ReactNode } from "react";

export interface AccordionProps {
  items: { id: string; title: string; content: ReactNode }[];
  allowMultiple?: boolean;
}

export function Accordion({ items, allowMultiple = false }: AccordionProps) {
  const base = useId();
  const [open, setOpen] = useState<string[]>([]);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const toggle = (id: string) =>
    setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : allowMultiple ? [...o, id] : [id]));

  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const n = items.length;
    const target = { ArrowDown: (i + 1) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (target === undefined) return;
    e.preventDefault();
    refs.current[target]?.focus();
  };

  return (
    <div>
      {items.map((item, i) => {
        const expanded = open.includes(item.id);
        return (
          <div key={item.id}>
            <h3>
              <button
                ref={(el) => { refs.current[i] = el; }}
                type="button"
                id={`${base}-h-${item.id}`}
                aria-expanded={expanded}
                aria-controls={`${base}-p-${item.id}`}
                onClick={() => toggle(item.id)}
                onKeyDown={(e) => onKeyDown(e, i)}
              >
                {item.title}
              </button>
            </h3>
            <div role="region" id={`${base}-p-${item.id}`} aria-labelledby={`${base}-h-${item.id}`} hidden={!expanded}>
              {item.content}
            </div>
          </div>
        );
      })}
    </div>
  );
}
