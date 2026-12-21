//# source: @base-ui/react@1.10.0
//# result: 3/3 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
import { RadioGroup } from "@base-ui/react/radio-group";
import { Radio } from "@base-ui/react/radio";
type Props = { label: string; value: number; max?: number; onChange: (value: number) => void };
export function StarRating({ label, value, max = 5, onChange }: Props) {
  return (
    <RadioGroup aria-label={label} value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      {Array.from({ length: max }, (_, i) => (
        <Radio.Root key={i} value={String(i + 1)} aria-label={i === 0 ? "1 star" : `${i + 1} stars`} />
      ))}
    </RadioGroup>
  );
}
