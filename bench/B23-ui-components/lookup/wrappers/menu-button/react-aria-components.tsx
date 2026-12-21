//# source: react-aria-components@1.23.0
//# result: 0/2 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: opens with a click, focuses the first item, and selects by click; is driven fully by keyboard
import { Button, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
type Props = { label: string; items: { id: string; label: string }[]; onSelect: (id: string) => void };
export function MenuButton({ label, items, onSelect }: Props) {
  return (
    <MenuTrigger>
      <Button>{label}</Button>
      <Popover>
        <Menu shouldFocusWrap onAction={(key) => onSelect(String(key))}>
          {items.map((i) => <MenuItem key={i.id} id={i.id}>{i.label}</MenuItem>)}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
