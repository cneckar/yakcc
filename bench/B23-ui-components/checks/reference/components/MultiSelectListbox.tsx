import { useId, useState } from "react";

export interface MultiSelectListboxProps {
  label: string;
  options: { value: string; label: string }[];
  selected: string[];
  onChange: (selected: string[]) => void;
}

export function MultiSelectListbox({ label, options, selected, onChange }: MultiSelectListboxProps) {
  const id = useId();
  const [active, setActive] = useState(0);
  const ordered = (set: Set<string>) => options.map((o) => o.value).filter((v) => set.has(v));
  const toggle = (v: string) => {
    const s = new Set(selected);
    if (s.has(v)) s.delete(v); else s.add(v);
    onChange(ordered(s));
  };

  return (
    <ul
      role="listbox"
      aria-label={label}
      aria-multiselectable="true"
      tabIndex={0}
      aria-activedescendant={options.length ? `${id}-${active}` : undefined}
      onFocus={() => setActive(0)}
      onKeyDown={(e) => {
        const n = options.length;
        if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, n - 1)); }
        else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
        else if (e.key === "Home") { e.preventDefault(); setActive(0); }
        else if (e.key === "End") { e.preventDefault(); setActive(n - 1); }
        else if (e.key === " ") { e.preventDefault(); toggle(options[active].value); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") { e.preventDefault(); onChange(options.map((o) => o.value)); }
      }}
    >
      {options.map((o, i) => (
        <li
          key={o.value}
          id={`${id}-${i}`}
          role="option"
          aria-selected={selected.includes(o.value)}
          data-active={i === active || undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { setActive(i); toggle(o.value); }}
        >
          {o.label}
        </li>
      ))}
    </ul>
  );
}
