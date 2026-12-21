//# source: react-aria-components@1.23.0
//# result: 0/2 passed, 9 wrapper lines (run with run-wrapper.mjs, 12-21); failing: exposes role, name and value attributes; changes by step with arrows and jumps with Home and End, staying in range
import { Slider as S, SliderThumb, SliderTrack } from "react-aria-components";
type Props = { label: string; min: number; max: number; step?: number; value: number; onChange: (value: number) => void };
export function Slider({ label, min, max, step = 1, value, onChange }: Props) {
  return (
    <S aria-label={label} minValue={min} maxValue={max} step={step} value={value} onChange={(v) => onChange(v as number)}>
      <SliderTrack><SliderThumb /></SliderTrack>
    </S>
  );
}
