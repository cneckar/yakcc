//# source: @base-ui/react@1.10.0
//# result: 0/2 passed, 12 wrapper lines (run with run-wrapper.mjs, 12-21); failing: opens with a click, focuses the first item, and selects by click; is driven fully by keyboard
import { Menu as M } from "@base-ui/react/menu";
type Props = { label: string; items: { id: string; label: string }[]; onSelect: (id: string) => void };
export function MenuButton({ label, items, onSelect }: Props) {
  return (
    <M.Root>
      <M.Trigger>{label}</M.Trigger>
      <M.Portal><M.Positioner><M.Popup>
        {items.map((i) => <M.Item key={i.id} onClick={() => onSelect(i.id)}>{i.label}</M.Item>)}
      </M.Popup></M.Positioner></M.Portal>
    </M.Root>
  );
}
