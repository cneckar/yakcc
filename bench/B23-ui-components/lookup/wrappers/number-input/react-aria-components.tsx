//# source: react-aria-components@1.23.0
//# result: 0/3 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: is a labelled spinbutton with value attributes; steps with buttons and arrow keys, clamped, disabling at the bounds; commits a typed value on blur, clamped to the range
import { Button, Group, Input, Label, NumberField } from "react-aria-components";
type Props = { label: string; value: number; min?: number; max?: number; step?: number; onChange: (value: number) => void };
export function NumberInput({ label, value, min, max, step = 1, onChange }: Props) {
  return (
    <NumberField value={value} minValue={min} maxValue={max} step={step} onChange={onChange}>
      <Label>{label}</Label>
      <Group>
        <Button slot="decrement" aria-label="Decrease">-</Button>
        <Input />
        <Button slot="increment" aria-label="Increase">+</Button>
      </Group>
    </NumberField>
  );
}
