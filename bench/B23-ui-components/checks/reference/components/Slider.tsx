import { useId, useRef } from "react";

export interface SliderProps {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
}

export function Slider({ label, min, max, step = 1, value, onChange }: SliderProps) {
  const labelId = useId();
  const track = useRef<HTMLDivElement>(null);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const set = (v: number) => {
    const c = clamp(v);
    if (c !== value) onChange(c);
  };
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;

  const fromPointer = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width === 0) return;
    const raw = min + ((clientX - r.left) / r.width) * (max - min);
    set(Math.round((raw - min) / step) * step + min);
  };

  return (
    <div>
      <span id={labelId}>{label}</span>
      <div ref={track} style={{ position: "relative", height: 8 }} onPointerDown={(e) => fromPointer(e.clientX)}>
        <div
          role="slider"
          tabIndex={0}
          aria-labelledby={labelId}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          style={{ position: "absolute", left: `${pct}%` }}
          onKeyDown={(e) => {
            const map: Record<string, number> = {
              ArrowRight: value + step,
              ArrowUp: value + step,
              ArrowLeft: value - step,
              ArrowDown: value - step,
              Home: min,
              End: max,
            };
            if (e.key in map) {
              e.preventDefault();
              set(map[e.key]);
            }
          }}
        />
      </div>
    </div>
  );
}
