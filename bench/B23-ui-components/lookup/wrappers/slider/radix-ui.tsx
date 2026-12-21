//# source: radix-ui@1.9.1
//# result: 0/2 passed, 10 wrapper lines (run with run-wrapper.mjs, 12-21); failing: exposes role, name and value attributes; changes by step with arrows and jumps with Home and End, staying in range
import { Slider as S } from "radix-ui";
type Props = { label: string; min: number; max: number; step?: number; value: number; onChange: (value: number) => void };
export function Slider({ label, min, max, step = 1, value, onChange }: Props) {
  return (
    <S.Root min={min} max={max} step={step} value={[value]} onValueChange={([v]) => onChange(v)}>
      <S.Track><S.Range /></S.Track>
      <S.Thumb aria-label={label} />
    </S.Root>
  );
}
