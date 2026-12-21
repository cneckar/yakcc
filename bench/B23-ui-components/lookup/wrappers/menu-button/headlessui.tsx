//# source: @headlessui/react@2.2.10
//# result: 0/2 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: opens with a click, focuses the first item, and selects by click; is driven fully by keyboard
import { Menu, MenuButton as Trigger, MenuItem, MenuItems } from "@headlessui/react";
type Props = { label: string; items: { id: string; label: string }[]; onSelect: (id: string) => void };
export function MenuButton({ label, items, onSelect }: Props) {
  return (
    <Menu>
      <Trigger>{label}</Trigger>
      <MenuItems>
        {items.map((i) => <MenuItem key={i.id}><button onClick={() => onSelect(i.id)}>{i.label}</button></MenuItem>)}
      </MenuItems>
    </Menu>
  );
}
