//# source: @base-ui/react@1.10.0
//# result: 2/3 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: works with the keyboard
import { ListboxPreview as L } from "@base-ui/react/listbox";
type Option = { value: string; label: string };
type Props = { label: string; options: Option[]; selected: string[]; onChange: (selected: string[]) => void };
export function MultiSelectListbox({ label, options, selected, onChange }: Props) {
  const inOrder = (v: unknown) => options.map((o) => o.value).filter((x) => (v as string[]).includes(x));
  return (
    <L.Root multiple value={selected} onValueChange={(v) => onChange(inOrder(v))}>
      <L.Label>{label}</L.Label>
      <L.List>{options.map((o) => <L.Item key={o.value} value={o.value}>{o.label}</L.Item>)}</L.List>
    </L.Root>
  );
}
