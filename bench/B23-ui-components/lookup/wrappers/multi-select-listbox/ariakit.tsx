//# source: @ariakit/react@0.4.44
//# result: 2/3 passed, 13 wrapper lines (run with run-wrapper.mjs, 12-21); failing: works with the keyboard
import { SelectItem, SelectList, SelectProvider } from "@ariakit/react";
type Option = { value: string; label: string };
type Props = { label: string; options: Option[]; selected: string[]; onChange: (selected: string[]) => void };
export function MultiSelectListbox({ label, options, selected, onChange }: Props) {
  const inOrder = (v: string[]) => options.map((o) => o.value).filter((x) => v.includes(x));
  return (
    <SelectProvider open defaultActiveId={options[0]?.value} value={selected} setValue={(v) => onChange(inOrder(v))}>
      <SelectList aria-label={label}>
        {options.map((o) => <SelectItem key={o.value} id={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectList>
    </SelectProvider>
  );
}
