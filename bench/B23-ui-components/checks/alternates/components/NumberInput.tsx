// Alternate: reports every valid keystroke as it is typed, and clamps on blur / Enter.
import { useId, useState } from "react";

export function NumberInput({ label, value, min, max, step = 1, onChange }: {
  label: string; value: number; min?: number; max?: number; step?: number; onChange: (v: number) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n));
  const change = (n: number) => { setDraft(null); onChange(clamp(n)); };
  const commit = () => {
    if (draft === null) return;
    const n = parseFloat(draft);
    setDraft(null);
    if (!Number.isNaN(n) && clamp(n) !== value) onChange(clamp(n));
  };
  return (
    <span>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        role="spinbutton"
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        value={draft ?? String(value)}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = parseFloat(e.target.value);
          if (!Number.isNaN(n)) onChange(n);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") { e.preventDefault(); change(value + step); }
          if (e.key === "ArrowDown") { e.preventDefault(); change(value - step); }
          if (e.key === "Enter") commit();
        }}
      />
      <button onClick={() => change(value + step)} disabled={max !== undefined && value >= max}>Increase</button>
      <button onClick={() => change(value - step)} disabled={min !== undefined && value <= min}>Decrease</button>
    </span>
  );
}
