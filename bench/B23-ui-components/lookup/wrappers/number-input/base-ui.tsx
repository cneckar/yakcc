//# source: @base-ui/react@1.10.0
//# result: 0/3 passed, 13 wrapper lines (run with run-wrapper.mjs, 12-21); failing: is a labelled spinbutton with value attributes; steps with buttons and arrow keys, clamped, disabling at the bounds; commits a typed value on blur, clamped to the range
import { NumberField as N } from "@base-ui/react/number-field";
type Props = { label: string; value: number; min?: number; max?: number; step?: number; onChange: (value: number) => void };
export function NumberInput({ label, value, min, max, step = 1, onChange }: Props) {
  return (
    <N.Root value={value} min={min} max={max} step={step} onValueChange={(v) => v !== null && onChange(v)}>
      <N.Group>
        <N.Decrement aria-label="Decrease">-</N.Decrement>
        <N.Input aria-label={label} />
        <N.Increment aria-label="Increase">+</N.Increment>
      </N.Group>
    </N.Root>
  );
}
