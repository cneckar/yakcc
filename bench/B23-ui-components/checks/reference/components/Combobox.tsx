import { useId, useState } from "react";

export interface ComboboxProps {
  label: string;
  options: string[];
  onSelect: (option: string) => void;
}

export function Combobox({ label, options, onSelect }: ComboboxProps) {
  const id = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const filtered = options.filter((o) => o.toLowerCase().includes(text.toLowerCase()));
  const optId = (i: number) => `${id}-opt-${i}`;

  const select = (o: string) => {
    onSelect(o);
    setText(o);
    setOpen(false);
    setActive(-1);
  };

  return (
    <div>
      <label htmlFor={`${id}-input`}>{label}</label>
      <input
        id={`${id}-input`}
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? optId(active) : undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (!open) { setOpen(true); setActive(-1); return; }
            setActive((a) => Math.min(a + 1, filtered.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (open) setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            if (open && active >= 0 && filtered[active] !== undefined) {
              e.preventDefault();
              select(filtered[active]);
            }
          } else if (e.key === "Escape") {
            setOpen(false);
            setActive(-1);
          }
        }}
        onBlur={() => setOpen(false)}
      />
      {open && filtered.length > 0 && (
        <ul id={`${id}-list`} role="listbox" aria-label={label}>
          {filtered.map((o, i) => (
            <li
              key={o}
              id={optId(i)}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => select(o)}
            >
              {o}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
