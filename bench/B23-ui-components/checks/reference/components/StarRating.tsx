import { useId } from "react";

export interface StarRatingProps {
  label: string;
  value: number;
  max?: number;
  onChange: (value: number) => void;
}

export function StarRating({ label, value, max = 5, onChange }: StarRatingProps) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label}>
      {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
        <label key={n}>
          <input
            type="radio"
            name={name}
            value={n}
            checked={n === value}
            onChange={() => onChange(n)}
            aria-label={`${n} ${n === 1 ? "star" : "stars"}`}
            style={{ position: "absolute", opacity: 0 }}
          />
          <span aria-hidden="true">{n <= value ? "★" : "☆"}</span>
        </label>
      ))}
    </div>
  );
}
