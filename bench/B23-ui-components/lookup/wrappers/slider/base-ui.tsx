//# source: @base-ui/react@1.10.0
//# result: 1/2 passed, 9 wrapper lines (run with run-wrapper.mjs, 12-21); failing: exposes role, name and value attributes
import { Slider as S } from "@base-ui/react/slider";
type Props = { label: string; min: number; max: number; step?: number; value: number; onChange: (value: number) => void };
export function Slider({ label, min, max, step = 1, value, onChange }: Props) {
  return (
    <S.Root min={min} max={max} step={step} value={value} onValueChange={(v) => onChange(v as number)}>
      <S.Control><S.Track><S.Indicator /><S.Thumb aria-label={label} /></S.Track></S.Control>
    </S.Root>
  );
}
