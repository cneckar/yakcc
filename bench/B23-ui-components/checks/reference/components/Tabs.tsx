import { useId, useRef, useState, type ReactNode } from "react";

export interface TabsProps {
  label: string;
  tabs: { id: string; label: string; content: ReactNode }[];
  defaultSelectedId?: string;
  onChange?: (id: string) => void;
}

export function Tabs({ label, tabs, defaultSelectedId, onChange }: TabsProps) {
  const base = useId();
  const [selected, setSelected] = useState(defaultSelectedId ?? tabs[0]?.id);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const select = (i: number, focus: boolean) => {
    const id = tabs[i].id;
    if (focus) refs.current[i]?.focus();
    if (id !== selected) {
      setSelected(id);
      onChange?.(id);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const n = tabs.length;
    const target = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (target === undefined) return;
    e.preventDefault();
    select(target, true);
  };

  const current = tabs.find((t) => t.id === selected);
  return (
    <div>
      <div role="tablist" aria-label={label}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="tab"
            id={`${base}-tab-${t.id}`}
            aria-selected={t.id === selected}
            aria-controls={`${base}-panel-${t.id}`}
            tabIndex={t.id === selected ? 0 : -1}
            onClick={() => select(i, false)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {current && (
        <div role="tabpanel" id={`${base}-panel-${current.id}`} aria-labelledby={`${base}-tab-${current.id}`} tabIndex={0}>
          {current.content}
        </div>
      )}
    </div>
  );
}
