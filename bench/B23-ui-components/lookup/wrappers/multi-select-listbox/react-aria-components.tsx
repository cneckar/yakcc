//# source: react-aria-components@1.23.0
//# result: 2/3 passed, 11 wrapper lines (run with run-wrapper.mjs, 12-21); failing: works with the keyboard
import { ListBox, ListBoxItem, type Selection } from "react-aria-components";
type Option = { value: string; label: string };
type Props = { label: string; options: Option[]; selected: string[]; onChange: (selected: string[]) => void };
export function MultiSelectListbox({ label, options, selected, onChange }: Props) {
  const inOrder = (keys: Selection) => options.map((o) => o.value).filter((v) => keys === "all" || keys.has(v));
  return (
    <ListBox aria-label={label} selectionMode="multiple" selectedKeys={selected} onSelectionChange={(k) => onChange(inOrder(k))}>
      {options.map((o) => <ListBoxItem key={o.value} id={o.value}>{o.label}</ListBoxItem>)}
    </ListBox>
  );
}
