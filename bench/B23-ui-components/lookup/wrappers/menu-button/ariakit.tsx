//# source: @ariakit/react@0.4.44
//# result: 0/2 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: opens with a click, focuses the first item, and selects by click; is driven fully by keyboard
import { Menu, MenuButton as Trigger, MenuItem, MenuProvider } from "@ariakit/react";
type Props = { label: string; items: { id: string; label: string }[]; onSelect: (id: string) => void };
export function MenuButton({ label, items, onSelect }: Props) {
  return (
    <MenuProvider focusLoop>
      <Trigger>{label}</Trigger>
      <Menu>
        {items.map((i) => <MenuItem key={i.id} onClick={() => onSelect(i.id)}>{i.label}</MenuItem>)}
      </Menu>
    </MenuProvider>
  );
}
