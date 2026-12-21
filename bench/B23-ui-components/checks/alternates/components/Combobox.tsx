// Alternate: ArrowDown on a closed list opens it and activates the first option at once.
import { useId, useState } from "react";

export function Combobox({ label, options, onSelect }: { label: string; options: string[]; onSelect: (o: string) => void }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const shown = options.filter((o) => o.toLowerCase().includes(query.toLowerCase()));
  const choose = (o: string) => { onSelect(o); setQuery(o); setOpen(false); setActive(null); };
  return (
    <>
      <label id={`${id}l`}>{label}</label>
      <input
        role="combobox"
        aria-labelledby={`${id}l`}
        aria-expanded={open ? "true" : "false"}
        aria-controls={`${id}lb`}
        aria-activedescendant={active === null ? "" : `${id}o${active}`}
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(null); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((a) => (a === null ? 0 : (a + 1) % shown.length));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => (a === null ? shown.length - 1 : (a - 1 + shown.length) % shown.length));
          } else if (e.key === "Enter" && open && active !== null) {
            e.preventDefault();
            choose(shown[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
            setActive(null);
          }
        }}
      />
      <ul role="listbox" id={`${id}lb`} aria-labelledby={`${id}l`} hidden={!open}>
        {shown.map((o, i) => (
          <li key={o} id={`${id}o${i}`} role="option" aria-selected={active === i} onPointerDown={(e) => e.preventDefault()} onClick={() => choose(o)}>
            {o}
          </li>
        ))}
      </ul>
    </>
  );
}
