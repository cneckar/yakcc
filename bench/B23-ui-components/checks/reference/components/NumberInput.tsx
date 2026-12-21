import { useEffect, useId, useState } from "react";

export interface NumberInputProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
}

export function NumberInput({ label, value, min, max, step = 1, onChange }: NumberInputProps) {
  const id = useId();
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);

  const clamp = (v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
  const set = (v: number) => {
    const c = clamp(v);
    setText(String(c));
    if (c !== value) onChange(c);
  };
  const commit = () => {
    const n = Number(text.trim());
    if (text.trim() === "" || Number.isNaN(n)) setText(String(value));
    else set(n);
  };

  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <button type="button" aria-label="Decrease" disabled={min !== undefined && value <= min} onClick={() => set(value - step)}>−</button>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        role="spinbutton"
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") { e.preventDefault(); set(value + step); }
          else if (e.key === "ArrowDown") { e.preventDefault(); set(value - step); }
          else if (e.key === "Enter") { e.preventDefault(); commit(); }
        }}
      />
      <button type="button" aria-label="Increase" disabled={max !== undefined && value >= max} onClick={() => set(value + step)}>+</button>
    </div>
  );
}
