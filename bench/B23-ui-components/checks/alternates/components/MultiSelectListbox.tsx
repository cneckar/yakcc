// Alternate: DOM focus moves onto the options (roving tabindex) instead of aria-activedescendant.
import { useRef, useState } from "react";

export function MultiSelectListbox({ label, options, selected, onChange }: {
  label: string; options: { value: string; label: string }[]; selected: string[]; onChange: (s: string[]) => void;
}) {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const go = (i: number) => { const j = Math.max(0, Math.min(options.length - 1, i)); setActive(j); refs.current[j]?.focus(); };
  const toggle = (v: string) => {
    const next = selected.includes(v) ? selected.filter((s) => s !== v) : [...selected, v];
    onChange(options.map((o) => o.value).filter((x) => next.includes(x)));
  };
  return (
    <div role="listbox" aria-label={label} aria-multiselectable="true" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setActive(0); }}>
      {options.map((o, i) => (
        <div
          key={o.value}
          ref={(el) => { refs.current[i] = el; }}
          role="option"
          aria-selected={selected.includes(o.value) ? "true" : "false"}
          tabIndex={i === active ? 0 : -1}
          onClick={() => { go(i); toggle(o.value); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); go(i + 1); }
            else if (e.key === "ArrowUp") { e.preventDefault(); go(i - 1); }
            else if (e.key === "Home") { e.preventDefault(); go(0); }
            else if (e.key === "End") { e.preventDefault(); go(options.length - 1); }
            else if (e.key === " ") { e.preventDefault(); toggle(o.value); }
            else if (e.key === "a" && e.ctrlKey) { e.preventDefault(); onChange(options.map((x) => x.value)); }
          }}
        >
          {o.label}
        </div>
      ))}
    </div>
  );
}
