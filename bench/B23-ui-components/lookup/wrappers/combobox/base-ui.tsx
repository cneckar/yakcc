//# source: @base-ui/react@1.10.0
//# result: 2/2 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: none
import { Combobox as C } from "@base-ui/react/combobox";
type Props = { label: string; options: string[]; onSelect: (option: string) => void };
export function Combobox({ label, options, onSelect }: Props) {
  return (
    <C.Root items={options} onValueChange={(v) => v && onSelect(v as string)}>
      <label>{label}<C.Input /></label>
      <C.Portal><C.Positioner><C.Popup>
        <C.List>{(item: string) => <C.Item key={item} value={item}>{item}</C.Item>}</C.List>
      </C.Popup></C.Positioner></C.Portal>
    </C.Root>
  );
}
