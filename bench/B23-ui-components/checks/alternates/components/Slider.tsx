// Alternate: the thumb is a span inside a track, named with aria-label, rounding to the step grid.
export function Slider({ label, min, max, step = 1, value, onChange }: { label: string; min: number; max: number; step?: number; value: number; onChange: (v: number) => void }) {
  const commit = (v: number) => {
    const snapped = Math.round((v - min) / step) * step + min;
    const clamped = Math.min(max, Math.max(min, snapped));
    onChange(clamped);
  };
  return (
    <span className="track">
      <span role="slider" aria-label={label} tabIndex={0} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
        onKeyDown={(e) => {
          const d = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step }[e.key];
          if (d !== undefined) { e.preventDefault(); commit(value + d); }
          else if (e.key === "Home") { e.preventDefault(); commit(min); }
          else if (e.key === "End") { e.preventDefault(); commit(max); }
        }} />
    </span>
  );
}
