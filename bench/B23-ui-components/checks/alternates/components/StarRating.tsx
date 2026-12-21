// Alternate: custom role="radio" buttons with a roving tabindex.
import { useRef } from "react";

export function StarRating({ label, value, max = 5, onChange }: { label: string; value: number; max?: number; onChange: (v: number) => void }) {
  const refs = useRef<(HTMLSpanElement | null)[]>([]);
  const move = (to: number) => {
    const v = Math.min(max, Math.max(1, to));
    onChange(v);
    refs.current[v - 1]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label}>
      {Array.from({ length: max }, (_, i) => {
        const n = i + 1;
        const tabbable = value === 0 ? n === 1 : n === value;
        return (
          <span
            key={n}
            ref={(el) => { refs.current[i] = el; }}
            role="radio"
            aria-checked={n === value}
            aria-label={n === 1 ? "1 star" : `${n} stars`}
            tabIndex={tabbable ? 0 : -1}
            onClick={() => move(n)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); move(value + 1); }
              if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); move(value - 1); }
            }}
          >
            {n <= value ? "★" : "☆"}
          </span>
        );
      })}
    </div>
  );
}
